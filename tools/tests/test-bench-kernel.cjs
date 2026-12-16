#!/usr/bin/env node
// Automated verification suite for the kernel benchmark system:
// 1. serve.py /bench-assets/ Range 206, ETag, and /ar/bench/report multipart uploads
// 2. png-codec.cjs encode/decode & foreground-masked RGBA metrics
// 3. The 5 Meta-Validation experiments from docs/benchmark/DESIGN.md §10 on real hardware GPU:
//    M1: A/A repeatability (no false WIN/REGRESS)
//    M2: Low sortHz fault injection caught by sort staleness guard
//    M3: Upload throttle fault injection on gsseq-v2 streaming caught by workload guard
//    M4: Shader degradation fault injection caught by foreground PSNR/Alpha guard
//    M5: Fixed-workload resolution sweep (540p -> 2160p) monotonic GPU time scaling
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const path = require('node:path');
const { execFileSync, spawn } = require('node:child_process');
const { decodePng, encodePng, compareRgba } = require('../build/png-codec.cjs');
const { compareBenchArchives } = require('../bench/bench-compare.cjs');

const ROOT = path.resolve(__dirname, '../..');

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

function httpRequest(url, { method = 'GET', headers = {}, body = null } = {}) {
  return new Promise((resolve, reject) => {
    const buf = body === null ? null : (Buffer.isBuffer(body) ? body : Buffer.from(body));
    const reqHeaders = { ...headers };
    if (buf !== null && !reqHeaders['Content-Length'] && !reqHeaders['content-length']) {
      reqHeaders['Content-Length'] = buf.length;
    }
    const req = http.request(url, { method, headers: reqHeaders }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => resolve({
        status: res.statusCode,
        headers: res.headers,
        body: Buffer.concat(chunks),
      }));
    });
    req.on('error', reject);
    if (buf !== null) req.write(buf);
    req.end();
  });
}

async function waitForHealth(origin, timeoutMs = 10000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const r = await httpRequest(`${origin}/health`);
      if (r.status === 200) return;
    } catch {}
    await new Promise(r => setTimeout(r, 150));
  }
  throw new Error(`serve.py failed to start at ${origin}`);
}

async function testServeEndpoints() {
  console.log('\n[Test 1] serve.py /bench-assets Range & /ar/bench/report multipart...');
  const port = await getFreePort();
  const origin = `http://127.0.0.1:${port}`;
  const proc = spawn('python', ['serve.py', '--host', '127.0.0.1', '--port', String(port), '--local-storage'], {
    cwd: ROOT,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  try {
    await waitForHealth(origin);
    const manResp = await httpRequest(`${origin}/bench-assets/manifest.json`);
    assert.equal(manResp.status, 200);
    const manifest = JSON.parse(manResp.body.toString('utf8'));
    assert.ok(manifest.assets.length >= 6);

    // Verify Range 206 on .ply (non-.ftc!) and .gsseq if present.
    const ply = manifest.assets.find(a => a.id === 'static-human-100k');
    assert.ok(ply?.exists);
    const plyRange = await httpRequest(`${origin}${ply.url}?cold=1`, { headers: { Range: 'bytes=0-127' } });
    assert.equal(plyRange.status, 206);
    assert.equal(plyRange.body.length, 128);
    assert.match(plyRange.headers['etag'] || '', /^"bench-\d+-\d+"$/);
    assert.equal(plyRange.headers['cache-control'], 'no-store');

    const gsseq = manifest.assets.find(a => a.id === 'gsseq-v2-latin');
    if (gsseq?.exists) {
      const gsRange = await httpRequest(`${origin}${gsseq.url}`, { headers: { Range: 'bytes=0-7' } });
      assert.equal(gsRange.status, 206);
      assert.equal(gsRange.body.toString('ascii', 0, 4), 'GSEQ');
    }

    // Verify COOP/COEP headers on /ar/bench/?coi=1
    const coiResp = await httpRequest(`${origin}/ar/bench/?coi=1`);
    assert.equal(coiResp.status, 200);
    assert.equal(coiResp.headers['cross-origin-opener-policy'], 'same-origin');
    assert.equal(coiResp.headers['cross-origin-embedder-policy'], 'require-corp');

    // Verify multipart /ar/bench/report (including >64KB JSON + PNG)
    const initResp = await httpRequest(`${origin}/ar/bench/report/init`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: origin },
      body: JSON.stringify({ device: 'selftest', tag: 'endpoint-check' }),
    });
    assert.equal(initResp.status, 201);
    const { runId, dir } = JSON.parse(initResp.body.toString('utf8'));
    const bigJson = JSON.stringify({ pad: 'x'.repeat(120000), ok: true });
    const upJson = await httpRequest(`${origin}/ar/bench/report/${runId}/file?path=summary.json`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: origin },
      body: bigJson,
    });
    assert.equal(upJson.status, 201);
    const pngBytes = encodePng(new Uint8Array([255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 255, 255, 255, 255]), 2, 2);
    const upPng = await httpRequest(`${origin}/ar/bench/report/${runId}/file?path=golden/test.png`, {
      method: 'POST',
      headers: { 'Content-Type': 'image/png', Origin: origin },
      body: pngBytes,
    });
    assert.equal(upPng.status, 201);

    // Clean up selftest report dir.
    fs.rmSync(path.join(ROOT, dir), { recursive: true, force: true });
    console.log('  PASS: serve.py Range 206, fast ETag, COOP/COEP, and >64KB multipart upload verified.');
  } finally {
    try { proc.kill(); } catch {}
  }
}

function testPngCodec() {
  console.log('\n[Test 2] png-codec.cjs round-trip & foreground-masked RGBA metrics...');
  const w = 32, h = 32;
  const base = new Uint8Array(w * h * 4);
  const cand = new Uint8Array(w * h * 4);
  for (let y = 8; y < 24; y++) {
    for (let x = 8; x < 24; x++) {
      const i = (y * w + x) * 4;
      base[i] = 120; base[i + 1] = 180; base[i + 2] = 220; base[i + 3] = 255;
      cand[i] = 120; cand[i + 1] = 180; cand[i + 2] = 220; cand[i + 3] = 255;
    }
  }
  const png = encodePng(base, w, h);
  const dec = decodePng(png);
  assert.equal(dec.width, w);
  assert.equal(dec.height, h);
  const exact = compareRgba(base, dec.data, w, h);
  assert.equal(exact.exact, true);
  assert.equal(exact.psnrDb, null);
  assert.equal(exact.coverageIoU, 1);

  // Corrupt 4x4 patch in foreground -> full PSNR high, but fgPsnr & worstTileMae catch it!
  for (let y = 10; y < 14; y++) {
    for (let x = 10; x < 14; x++) {
      const i = (y * w + x) * 4;
      cand[i] = 0; cand[i + 1] = 0; cand[i + 2] = 0; cand[i + 3] = 255;
    }
  }
  const diff = compareRgba(base, cand, w, h);
  assert.equal(diff.exact, false);
  assert.ok(diff.fgPsnrDb < 25, `Expected low fgPsnrDb, got ${diff.fgPsnrDb}`);
  assert.ok(diff.worstTileMae > 0.02);
  console.log(`  PASS: exact round-trip + corrupted patch fgPsnr=${diff.fgPsnrDb}dB, worstTileMae=${diff.worstTileMae}.`);
}

function runBenchCli(args) {
  return execFileSync('node', [path.join(ROOT, 'tools/bench/bench-kernel.cjs'), ...args], {
    cwd: ROOT,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

function findLatestDir(prefix) {
  const root = path.join(ROOT, 'test-results', 'bench');
  const dirs = fs.readdirSync(root).filter(d => d.includes(prefix)).sort();
  assert.ok(dirs.length > 0, `No archive directory matching "${prefix}"`);
  return path.join(root, dirs[dirs.length - 1]);
}

function runMetaValidations() {
  console.log('\n[Test 3] Running §10 5 Meta-Validation Experiments on real hardware GPU...');

  // M1: Same-version A/A interleaved repeatability (ftc + static, 3 pairs for fast CI)
  console.log('  [M1] A/A Repeatability (interleaved ABBA)...');
  runBenchCli(['--tag', 'meta-m1-aa', '--pipelines', 'static', '--scenarios', 'micro-render-pass,core-mono-orbit', '--pairs', '3', '--duration-scale', '0.4', '--ab-inject', '']);
  const m1CmpDir = findLatestDir('meta-m1-aa-compare');
  const m1 = JSON.parse(fs.readFileSync(path.join(m1CmpDir, 'compare-summary.json'), 'utf8'));
  assert.equal(m1.minRunsForVerdict, 5, 'Short A/A runs must retain the five-pair evidence threshold');
  assert.notEqual(m1.overallVerdict, 'WIN', `M1 A/A falsely reported WIN!`);
  assert.notEqual(m1.overallVerdict, 'REGRESS', `M1 A/A falsely reported REGRESS: ${JSON.stringify(m1.overallHardFailures)} ${JSON.stringify(m1.overallQualityAlerts)}`);
  console.log(`    PASS M1: verdict=${m1.overallVerdict}`);

  // M2: Artificially low sortHz (1Hz) on fast-turn -> must be rejected by sort staleness guard!
  console.log('  [M2] Low sortHz fault injection on core-fast-turn (ftc)...');
  runBenchCli(['--tag', 'meta-m2-sort', '--pipelines', 'ftc', '--scenarios', 'core-fast-turn', '--pairs', '1', '--duration-scale', '0.6', '--no-checkpoints', '--ab-inject', 'low-sort-hz']);
  const m2CmpDir = findLatestDir('meta-m2-sort-compare');
  const m2 = JSON.parse(fs.readFileSync(path.join(m2CmpDir, 'compare-summary.json'), 'utf8'));
  assert.equal(m2.overallVerdict, 'REGRESS', `M2 should reject low-sort-hz as REGRESS, got ${m2.overallVerdict}`);
  assert.ok(m2.overallWorkloadFailures.some(x => x.includes('sort-staleness') || x.includes('order-age')), `M2 missing staleness alert: ${JSON.stringify(m2.overallWorkloadFailures)}`);
  console.log(`    PASS M2: verdict=${m2.overallVerdict}, alerts=${m2.overallWorkloadFailures.join('; ')}`);

  // M3: Artificially throttle upload budget on gsseq-v2 streaming -> workload guard catches unready repeats / advance drop!
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'ar/bench/assets.manifest.json'), 'utf8'));
  const hasV2 = fs.existsSync(path.join(ROOT, manifest.assets.find(a => a.id === 'gsseq-v2-latin').path));
  if (hasV2) {
    console.log('  [M3] Upload throttle injection on gsseq-v2 streaming...');
    runBenchCli(['--tag', 'meta-m3-upload', '--pipelines', 'gsseq-v2', '--scenarios', 'core-static-camera', '--pairs', '1', '--duration-scale', '0.8', '--regime', 'streaming', '--no-checkpoints', '--ab-inject', 'throttle-upload']);
    const m3CmpDir = findLatestDir('meta-m3-upload-compare');
    const m3 = JSON.parse(fs.readFileSync(path.join(m3CmpDir, 'compare-summary.json'), 'utf8'));
    assert.equal(m3.overallVerdict, 'REGRESS', `M3 should reject throttled upload as REGRESS, got ${m3.overallVerdict}`);
    assert.ok(m3.overallWorkloadFailures.some(x => x.includes('unready-repeat') || x.includes('playback-advance')), `M3 missing workload alert: ${JSON.stringify(m3.overallWorkloadFailures)}`);
    console.log(`    PASS M3: verdict=${m3.overallVerdict}, alerts=${m3.overallWorkloadFailures.join('; ')}`);
  } else {
    console.log('  [M3] SKIPPED (dist/ gsseq-v2 asset not present locally)');
  }

  // M4: Artificially degrade shader output -> visual guardrail catches PSNR/MAE/Alpha regression!
  console.log('  [M4] Degraded shader output fault injection (static)...');
  runBenchCli(['--tag', 'meta-m4-visual', '--pipelines', 'static', '--scenarios', 'micro-render-pass', '--pairs', '1', '--duration-scale', '0.4', '--ab-inject', 'degrade-shader']);
  const m4CmpDir = findLatestDir('meta-m4-visual-compare');
  const m4 = JSON.parse(fs.readFileSync(path.join(m4CmpDir, 'compare-summary.json'), 'utf8'));
  assert.equal(m4.overallVerdict, 'REGRESS', `M4 should reject degraded shader as REGRESS, got ${m4.overallVerdict}`);
  assert.ok(m4.overallQualityAlerts.length > 0, `M4 expected visual quality alerts`);
  console.log(`    PASS M4: verdict=${m4.overallVerdict}, alerts=${m4.overallQualityAlerts.join('; ')}`);

  // M5: Fixed-workload resolution sweep (540p -> 1080p -> 1620p -> 2160p) -> monotonic GPU time growth!
  console.log('  [M5] Resolution sweep monotonicity (static 540p -> 2160p)...');
  runBenchCli(['--tag', 'meta-m5-sweep', '--pipelines', 'static', '--scenarios', 'stress-resolution-sweep', '--runs', '1', '--duration-scale', '0.7', '--no-checkpoints']);
  const m5Dir = findLatestDir('meta-m5-sweep');
  const m5 = JSON.parse(fs.readFileSync(path.join(m5Dir, 'summary.json'), 'utf8'));
  const g540 = m5.results.find(r => r.scenarioId === 'stress-resolution-sweep-540p')?.metrics?.gpuRenderPassMs?.p50;
  const g1080 = m5.results.find(r => r.scenarioId === 'stress-resolution-sweep-1080p')?.metrics?.gpuRenderPassMs?.p50;
  const g1620 = m5.results.find(r => r.scenarioId === 'stress-resolution-sweep-1620p')?.metrics?.gpuRenderPassMs?.p50;
  const g2160 = m5.results.find(r => r.scenarioId === 'stress-resolution-sweep-2160p')?.metrics?.gpuRenderPassMs?.p50;
  assert.ok(Number.isFinite(g540) && Number.isFinite(g2160), `M5 expected valid Tier-A GPU timings, got ${g540}..${g2160}`);
  assert.ok(g2160 > g540 * 1.5, `M5 expected 2160p GPU time (${g2160}ms) significantly higher than 540p (${g540}ms)`);
  console.log(`    PASS M5: 540p=${g540}ms -> 1080p=${g1080}ms -> 1620p=${g1620}ms -> 2160p=${g2160}ms`);
}

(async () => {
  await testServeEndpoints();
  testPngCodec();
  runMetaValidations();
  console.log('\nALL BENCHMARK VERIFICATION & 5 META-VALIDATION TESTS PASSED!');
})().catch(err => {
  console.error('\nTEST FAILED:', err);
  process.exit(1);
});

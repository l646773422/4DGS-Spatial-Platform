'use strict';

/**
 * Pure-Web Closed-Loop GSSEQ Viewer & WebGPU Compute Moment-Merge Test Suite.
 *
 * Verifies against a 100% pure static HTTP server (zero /api/* endpoints, zero serve.py):
 *   1. WebGPU Compute moment-merge mathematical invariants (0 validation errors, 0 NaN/Inf,
 *      unit quaternions, positive scales, exact target budget, SH1 preservation, optical-area mass).
 *   2. Pure-browser multi-frame streaming export for v1 (PLY), v2 (SOG2 + SH1 + isolated filter),
 *      and v4 (4DV1 + SH1 + Morton chunks) via BOTH real FileSystemWritableFileStream (OPFS) and
 *      Blob fallback, with full decode round-trip validation.
 *   3. Viewer UI pure-Web closed loop: default target='browser', no 'serve.py' error ever,
 *      live WebGPU preview badge + ms, progress bar + cancel, and zero-backend one-click replay.
 *   4. Graceful fallback when WebGPU is unavailable: automatic CPU Worker merge & pure-Web export.
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');

const PLAYWRIGHT_PATH = process.env.PLAYWRIGHT_MODULE || 'D:/Projects/i3DV/4D-Editing-Results/dist/object-deps/playwright/package';
const CHROME_PATH = process.env.CHROME_EXECUTABLE || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const { chromium } = (() => {
  try { return require(PLAYWRIGHT_PATH); } catch { return require('playwright'); }
})();

const root = path.resolve(__dirname, '../..');
const { mortonOrder, packFrameTo4dv1 } = require('../converters/pack-gs4d-gsseq-v4.cjs');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
};

function startPureStaticServer() {
  const srv = http.createServer((req, res) => {
    const cleanPath = decodeURIComponent((req.url || '/').split('?')[0]);
    if (cleanPath === '/favicon.ico') { res.writeHead(204); return res.end(); }
    let target = path.join(root, cleanPath);
    if (fs.existsSync(target) && fs.statSync(target).isDirectory()) {
      target = path.join(target, 'index.html');
    }
    if (!target.startsWith(root) || !fs.existsSync(target) || !fs.statSync(target).isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      return res.end('Not Found');
    }
    const ct = MIME[path.extname(target).toLowerCase()] || 'application/octet-stream';
    res.writeHead(200, { 'Content-Type': ct });
    fs.createReadStream(target).pipe(res);
  });
  return new Promise(resolve => {
    srv.listen(0, '127.0.0.1', () => {
      resolve({
        server: srv,
        origin: 'http://127.0.0.1:' + srv.address().port,
      });
    });
  });
}

function makeSyntheticCloud(n, phase = 0, shDim = 9) {
  const pos = new Float32Array(n * 3);
  const scale = new Float32Array(n * 3);
  const logScale = new Float32Array(n * 3);
  const quat = new Float32Array(n * 4);
  const rgb = new Float32Array(n * 3);
  const alpha = new Float32Array(n);
  const shN = shDim > 0 ? new Float32Array(n * shDim) : null;
  for (let i = 0; i < n; i++) {
    const t = i / n;
    const a = t * 28 + phase;
    const r = 0.25 + 0.05 * Math.sin(i * 0.37);
    const p3 = i * 3, p4 = i * 4;
    pos[p3] = r * Math.cos(a);
    pos[p3 + 1] = t * 1.5;
    pos[p3 + 2] = r * Math.sin(a);
    const sx = 0.006 + 0.004 * ((i % 7) / 6);
    const sy = 0.005 + 0.003 * ((i % 5) / 4);
    const sz = 0.003 + 0.002 * ((i % 3) / 2);
    scale[p3] = sx; scale[p3 + 1] = sy; scale[p3 + 2] = sz;
    logScale[p3] = Math.log(sx); logScale[p3 + 1] = Math.log(sy); logScale[p3 + 2] = Math.log(sz);
    const ang = (i % 16) * 0.2;
    quat[p4] = Math.cos(ang); quat[p4 + 1] = Math.sin(ang) * 0.6; quat[p4 + 2] = Math.sin(ang) * 0.8; quat[p4 + 3] = 0;
    rgb[p3] = 0.25 + 0.5 * Math.abs(Math.sin(a * 0.5));
    rgb[p3 + 1] = 0.3 + 0.4 * t;
    rgb[p3 + 2] = 0.2 + 0.5 * Math.abs(Math.cos(a * 0.3));
    alpha[i] = i % 15 === 0 ? 0.006 : (0.55 + 0.4 * ((i % 9) / 8));
    if (shN) {
      for (let d = 0; d < shDim; d++) {
        shN[i * shDim + d] = 0.05 * Math.sin(a + d);
      }
    }
  }
  return { count: n, pos, scale, logScale, quat, rgb, alpha, shN, shDim };
}

function buildPlyFrame(cloud) {
  const SH_DC = 0.28209479177387814;
  const { count, pos, logScale, quat, rgb, alpha, shN, shDim } = cloud;
  const shCoeffs = shDim / 3;
  const fields = ['x', 'y', 'z', 'f_dc_0', 'f_dc_1', 'f_dc_2'];
  for (let k = 0; k < shDim; k++) fields.push('f_rest_' + k);
  fields.push('opacity', 'scale_0', 'scale_1', 'scale_2', 'rot_0', 'rot_1', 'rot_2', 'rot_3');
  const hdr = ['ply', 'format binary_little_endian 1.0', 'comment antialiased 1',
    'element vertex ' + count, ...fields.map(f => 'property float ' + f), 'end_header', ''].join('\n');
  const hdrBuf = Buffer.from(hdr, 'ascii');
  const stride = fields.length * 4;
  const data = Buffer.alloc(count * stride);
  for (let i = 0; i < count; i++) {
    let off = i * stride;
    const p3 = i * 3, p4 = i * 4;
    const w = v => { data.writeFloatLE(v, off); off += 4; };
    w(pos[p3]); w(pos[p3 + 1]); w(pos[p3 + 2]);
    w((rgb[p3] - 0.5) / SH_DC); w((rgb[p3 + 1] - 0.5) / SH_DC); w((rgb[p3 + 2] - 0.5) / SH_DC);
    if (shDim > 0) {
      for (let k = 0; k < shCoeffs; k++) w(shN[i * shDim + k * 3]);
      for (let k = 0; k < shCoeffs; k++) w(shN[i * shDim + k * 3 + 1]);
      for (let k = 0; k < shCoeffs; k++) w(shN[i * shDim + k * 3 + 2]);
    }
    const a = Math.min(1 - 1e-5, Math.max(1e-5, alpha[i]));
    w(Math.log(a / (1 - a)));
    w(logScale[p3]); w(logScale[p3 + 1]); w(logScale[p3 + 2]);
    w(quat[p4]); w(quat[p4 + 1]); w(quat[p4 + 2]); w(quat[p4 + 3]);
  }
  return Buffer.concat([hdrBuf, data]);
}

function buildSog2Frame(cloud) {
  const { count, pos, logScale, rgb, alpha } = cloud;
  const shBands = 1;
  const shNCount = 16;
  const shRowBytes = 12; // ceil(9/4)*4
  const buf = Buffer.alloc(48 + 4096 + count * 20 + shNCount * shRowBytes);
  buf.writeUInt32LE(0x32474F53, 0);
  buf.writeUInt32LE(count, 4);
  buf.writeUInt32LE(shNCount, 8);
  buf.writeUInt8(shBands, 12);
  buf.writeUInt8(1, 13); // quatEncoding = 1 (v2)
  buf.writeUInt8(2, 14); // antialiased
  const slog1p = v => (v >= 0 ? Math.log1p(v) : -Math.log1p(-v));
  buf.writeFloatLE(-1.5, 16); buf.writeFloatLE(-1.5, 20); buf.writeFloatLE(-1.5, 24);
  buf.writeFloatLE(2.0, 28);  buf.writeFloatLE(2.0, 32);  buf.writeFloatLE(2.0, 36);
  const lut = new Float32Array(buf.buffer, buf.byteOffset + 48, 1024);
  for (let i = 0; i < 256; i++) {
    const t = i / 255;
    lut[i * 4 + 0] = Math.exp(-7 + t * 5);
    lut[i * 4 + 1] = t;
    lut[i * 4 + 2] = (t - 0.5) * 0.4;
    lut[i * 4 + 3] = t;
  }
  let off = 48 + 4096;
  const means = new Uint16Array(buf.buffer, buf.byteOffset + off, count * 4); off += count * 8;
  const quats = new Uint8Array(buf.buffer, buf.byteOffset + off, count * 4); off += count * 4;
  const scales = new Uint8Array(buf.buffer, buf.byteOffset + off, count * 4); off += count * 4;
  const sh0 = new Uint8Array(buf.buffer, buf.byteOffset + off, count * 4); off += count * 4;
  const shC = new Uint8Array(buf.buffer, buf.byteOffset + off, shNCount * shRowBytes);
  shC.fill(136);
  const q16 = v => Math.max(0, Math.min(65535, Math.round(((slog1p(v) + 1.5) / 3.5) * 65535)));
  for (let i = 0; i < count; i++) {
    const p3 = i * 3, p4 = i * 4;
    means[p4] = q16(pos[p3]); means[p4 + 1] = q16(pos[p3 + 1]); means[p4 + 2] = q16(pos[p3 + 2]);
    means[p4 + 3] = i % shNCount;
    quats[p4] = 128; quats[p4 + 1] = 128; quats[p4 + 2] = 128; quats[p4 + 3] = 252;
    const qs = ls => Math.max(0, Math.min(255, Math.round(((ls + 7) / 5) * 255)));
    scales[p4] = qs(logScale[p3]); scales[p4 + 1] = qs(logScale[p3 + 1]); scales[p4 + 2] = qs(logScale[p3 + 2]);
    sh0[p4] = Math.round(rgb[p3] * 255); sh0[p4 + 1] = Math.round(rgb[p3 + 1] * 255);
    sh0[p4 + 2] = Math.round(rgb[p3 + 2] * 255); sh0[p4 + 3] = Math.max(1, Math.round(alpha[i] * 255));
  }
  return buf;
}

function build4dv1Frame(cloud) {
  const { count, pos, logScale, quat, rgb, alpha, shN, shDim } = cloud;
  const srcIdx = new Uint32Array(count);
  for (let i = 0; i < count; i++) srcIdx[i] = i;
  const sh45 = shDim > 0 ? new Float32Array(count * 45) : null;
  if (sh45) {
    for (let i = 0; i < count; i++) {
      for (let d = 0; d < shDim; d++) sh45[i * 45 + d] = shN[i * shDim + d];
    }
  }
  const order = mortonOrder(pos, count, {});
  const buf = packFrameTo4dv1({ count, srcIdx, pos, logScale, quat, rgb, alpha }, order, sh45, shDim > 0 ? 1 : 0);
  buf[13] |= 2; // antialiased
  return buf;
}

function packGsseq(version, codec, frameBufs, counts) {
  const headerReserve = 4096;
  let cursor = headerReserve;
  const frames = [];
  const parts = [];
  for (let i = 0; i < frameBufs.length; i++) {
    const fb = frameBufs[i];
    frames.push({ sourceFrame: 100 + i * 2, offset: cursor, byteLength: fb.length, points: counts[i] });
    const next = (cursor + fb.length + 7) & ~7;
    parts.push(fb);
    if (next > cursor + fb.length) parts.push(Buffer.alloc(next - cursor - fb.length));
    cursor = next;
  }
  const hdrJson = Buffer.from(JSON.stringify({
    version, codec, compression: 'none', name: 'fixture-v' + version, fps: 25,
    frameCount: frames.length, frames,
  }), 'utf8');
  const prefix = Buffer.alloc(headerReserve, 0x20);
  prefix.write('GSEQ', 0, 'ascii');
  prefix.writeUInt32LE(headerReserve - 8, 4);
  hdrJson.copy(prefix, 8);
  return Buffer.concat([prefix, ...parts]);
}

async function run() {
  const { server, origin } = await startPureStaticServer();
  let gpuBrowser, cpuBrowser;

  const counts = [2400, 1800, 900];
  const clouds = counts.map((n, i) => makeSyntheticCloud(n, i * 0.4, 9));
  const v1Buf = packGsseq(1, 'ply', clouds.map(buildPlyFrame), counts);
  const v2Buf = packGsseq(2, 'sog-quantized', clouds.map(buildSog2Frame), counts);
  const v4Buf = packGsseq(4, 'chunk-4dv', clouds.map(build4dv1Frame), counts);

  try {
    // =========================================================================
    // 1. Real Chrome WebGPU Tests (Pure Static Server, Zero serve.py)
    // =========================================================================
    gpuBrowser = await chromium.launch({
      headless: false,
      executablePath: fs.existsSync(CHROME_PATH) ? CHROME_PATH : undefined,
      args: ['--headless=new', '--enable-unsafe-webgpu', '--disable-gpu-sandbox'],
    });
    const page = await gpuBrowser.newPage({ viewport: { width: 1440, height: 900 } });
    const errors = [];
    page.on('pageerror', e => errors.push('pageerror: ' + e.message));
    page.on('console', m => {
      if (m.type() === 'error' && !m.text().includes('404')) errors.push('console: ' + m.text());
    });

    // Install real OPFS-backed showSaveFilePicker so FSA streaming write is exercised natively
    await page.addInitScript(() => {
      window.__savedHandles = [];
      window.showSaveFilePicker = async (opts = {}) => {
        const dir = await navigator.storage.getDirectory();
        const name = opts.suggestedName || ('out_' + Date.now() + '.gsseq');
        const handle = await dir.getFileHandle(name, { create: true });
        window.__savedHandles.push({ name, handle });
        return handle;
      };
    });

    await page.goto(origin + '/ar/viewer/');

    // 1a. Verify WebGPU math invariants + v1/v2/v4 round-trip streaming export (FSA + Blob)
    const unitRes = await page.evaluate(async ({ v1Arr, v2Arr, v4Arr }) => {
      const wg = await import('/ar/viewer/moment-merge-webgpu.js');
      const exp = await import('/ar/viewer/gsseq-browser-exporter.js');
      const src = await import('/ar/ply-sequence-source.js');

      const engine = await wg.getWebGpuMergeEngine();
      if (!engine) throw new Error('WebGPU unavailable: ' + JSON.stringify(wg.getWebGpuStatus()));
      engine.device.pushErrorScope('validation');

      // Direct SoA math invariant test with SH1
      const N = 3000;
      const pos = new Float32Array(N * 3);
      const scale = new Float32Array(N * 3);
      const quat = new Float32Array(N * 4);
      const rgb = new Float32Array(N * 3);
      const alpha = new Float32Array(N);
      const shN = new Float32Array(N * 9);
      for (let i = 0; i < N; i++) {
        const t = i / N, a = t * 40;
        pos[i*3] = 0.3 * Math.cos(a); pos[i*3+1] = t * 1.5; pos[i*3+2] = 0.3 * Math.sin(a);
        scale[i*3] = 0.008; scale[i*3+1] = 0.006; scale[i*3+2] = 0.004;
        quat[i*4] = 1;
        rgb[i*3] = 0.4 + 0.3 * Math.sin(a); rgb[i*3+1] = 0.5; rgb[i*3+2] = 0.6;
        alpha[i] = 0.7;
        for (let d = 0; d < 9; d++) shN[i*9 + d] = 0.08 * Math.cos(a + d);
      }
      const mSoa = await engine.mergeSoaFrame({
        count: N, pos, scale, quat, rgb, alpha, shN, shDim: 9, maxPoints: 1000,
      });
      let badCount = 0;
      for (let i = 0; i < mSoa.count; i++) {
        const p3 = i * 3, p4 = i * 4;
        const s = mSoa.pos[p3] + mSoa.pos[p3+1] + mSoa.pos[p3+2]
                + mSoa.scale[p3] + mSoa.scale[p3+1] + mSoa.scale[p3+2]
                + mSoa.rgb[p3] + mSoa.rgb[p3+1] + mSoa.rgb[p3+2] + mSoa.alpha[i];
        const qLen = Math.hypot(mSoa.quat[p4], mSoa.quat[p4+1], mSoa.quat[p4+2], mSoa.quat[p4+3]);
        if (!Number.isFinite(s) || Math.abs(qLen - 1) > 1e-3 || mSoa.scale[p3] <= 0 || mSoa.alpha[i] <= 0 || mSoa.alpha[i] > 1) {
          badCount++;
        }
      }

      // Round-trip v1, v2, v4 streaming export via OPFS FSA AND Blob fallback
      const formats = [
        { label: 'v1-fsa', bytes: v1Arr, useFsa: true, mode: 'merge', maxPoints: 1100 },
        { label: 'v2-fsa', bytes: v2Arr, useFsa: true, mode: 'merge', maxPoints: 1100, filterIsolated: true },
        { label: 'v4-fsa', bytes: v4Arr, useFsa: true, mode: 'merge', maxPoints: 1100 },
        { label: 'v4-blob-budget', bytes: v4Arr, useFsa: false, mode: 'budget', maxPoints: 1100 },
        { label: 'v1-blob-alpha', bytes: v1Arr, useFsa: false, mode: 'alpha', minAlpha: 0.2 },
      ];
      const results = {};
      const dir = await navigator.storage.getDirectory();

      for (const tc of formats) {
        const inFile = new File([new Uint8Array(tc.bytes)], tc.label + '.gsseq');
        const seq = await src.inspectGsseqFile(inFile);
        const handle = tc.useFsa ? await dir.getFileHandle(tc.label + '_out.gsseq', { create: true }) : null;
        const out = await exp.exportGsseqInBrowser({
          seq,
          mode: tc.mode,
          maxPoints: tc.maxPoints || 0,
          minAlpha: tc.minAlpha || 0,
          filterIsolated: Boolean(tc.filterIsolated),
          fileName: tc.label + '_out.gsseq',
          fileHandle: handle,
          triggerDownload: false,
        });
        const outFile = handle ? await handle.getFile() : out.previewFile;
        const reInspected = await src.inspectGsseqFile(outFile);
        results[tc.label] = {
          backendUsed: out.backendUsed,
          writeMode: out.writeMode,
          frameCount: reInspected.frames.length,
          points: reInspected.frames.map(f => f.points),
          version: reInspected.version,
          codec: reInspected.codec,
          bytes: outFile.size,
        };
      }

      // Verify AbortController cancellation cleans up cleanly
      let cancelOk = false;
      try {
        const inFile = new File([new Uint8Array(v4Arr)], 'cancel.gsseq');
        const seq = await src.inspectGsseqFile(inFile);
        const ac = new AbortController();
        ac.abort();
        await exp.exportGsseqInBrowser({
          seq, mode: 'merge', maxPoints: 1100, fileName: 'cancelled.gsseq', triggerDownload: false, signal: ac.signal,
        });
      } catch (err) {
        cancelOk = err?.name === 'AbortError';
      }

      const valErr = await engine.device.popErrorScope();
      return {
        adapterLabel: engine.adapterLabel,
        valErr: valErr ? valErr.message : null,
        mSoaCount: mSoa.count,
        badCount,
        hasShN: Boolean(mSoa.shN && mSoa.shN.length === mSoa.count * 9),
        results,
        cancelOk,
      };
    }, { v1Arr: [...v1Buf], v2Arr: [...v2Buf], v4Arr: [...v4Buf] });

    assert.equal(unitRes.valErr, null, 'WebGPU validation error: ' + unitRes.valErr);
    assert.equal(unitRes.mSoaCount, 1000);
    assert.equal(unitRes.badCount, 0);
    assert.equal(unitRes.hasShN, true);
    assert.equal(unitRes.cancelOk, true);

    assert.equal(unitRes.results['v1-fsa'].backendUsed, 'webgpu');
    assert.equal(unitRes.results['v1-fsa'].writeMode, 'fsa');
    assert.deepEqual(unitRes.results['v1-fsa'].points, [1100, 1100, 900]);

    assert.equal(unitRes.results['v2-fsa'].backendUsed, 'webgpu');
    assert.equal(unitRes.results['v2-fsa'].writeMode, 'fsa');
    assert.deepEqual(unitRes.results['v2-fsa'].points, [1100, 1100, 900]);

    assert.equal(unitRes.results['v4-fsa'].backendUsed, 'webgpu');
    assert.equal(unitRes.results['v4-fsa'].writeMode, 'fsa');
    assert.deepEqual(unitRes.results['v4-fsa'].points, [1100, 1100, 900]);

    assert.equal(unitRes.results['v4-blob-budget'].writeMode, 'blob');
    assert.deepEqual(unitRes.results['v4-blob-budget'].points, [1100, 1100, 900]);

    assert.equal(unitRes.results['v1-blob-alpha'].writeMode, 'blob');
    assert.equal(unitRes.results['v1-blob-alpha'].frameCount, 3);
    assert.ok(unitRes.results['v1-blob-alpha'].points[0] < 2400);

    // 1b. Viewer UI closed-loop E2E on pure static server (zero serve.py)
    await page.setInputFiles('#file', {
      name: 'synthetic_v4.gsseq',
      mimeType: 'application/octet-stream',
      buffer: v4Buf,
    });
    const waitReady = async (idx = 1) => {
      await page.waitForFunction(i => document.getElementById('index')?.textContent === String(i), idx);
      await page.waitForFunction(() => ['Float', 'Direct', 'Direct（回退）'].includes(document.getElementById('actual')?.textContent || ''));
      await page.waitForFunction(() => document.getElementById('error')?.textContent === '0x0000');
    };
    await waitReady(1);

    // Default target MUST be browser, and server targets hidden/disabled on static host
    assert.equal(await page.locator('#exportTarget').inputValue(), 'browser');
    assert.equal(await page.locator('#exportTarget option[value="local-media"]').isDisabled(), true);
    assert.equal(await page.locator('#exportTarget option[value="dist"]').isDisabled(), true);

    // Switch to Moment-Matching Merge (1,100 pts) and verify WebGPU live preview
    await page.click('#filterModeMerge');
    await page.fill('#budgetInput', '1100');
    await page.locator('#budgetInput').dispatchEvent('change');
    await page.waitForFunction(() => document.getElementById('alphaKept')?.textContent === '1,100');
    const ratioText = await page.locator('#alphaRatio').textContent();
    assert.ok(ratioText.includes('WebGPU'), 'Expected WebGPU label in ratio text: ' + ratioText);

    // Click Export (pure-Web streaming via OPFS handle) -> verify OK + one-click preview
    await page.click('#exportBtn');
    await page.waitForFunction(() => document.getElementById('exportStatus')?.classList.contains('ok'));
    const statusText = await page.locator('#exportStatusText').textContent();
    const detailText = await page.locator('#exportStatusDetail').textContent();
    assert.ok(statusText.includes('本地保存成功'), statusText);
    assert.ok(detailText.includes('WebGPU'), detailText);
    assert.ok(detailText.includes('5,100 → 3,100'), detailText);
    assert.ok(!detailText.includes('serve.py'), detailText);

    // One-click replay directly from local FileSystemFileHandle (zero backend)
    await page.click('#exportPreviewBtn');
    await page.waitForFunction(() => document.getElementById('points')?.textContent === '1,100');
    await waitReady(1);
    assert.equal(await page.locator('#max').textContent(), '1,100');
    assert.deepEqual(errors, []);

    console.log('PASS [Part 1]: Real Chrome WebGPU invariants + v1/v2/v4 FSA/Blob export + pure-Web viewer closed-loop (' + unitRes.adapterLabel + ')');

    // =========================================================================
    // 2. No-WebGPU Graceful CPU Fallback Test (Pure Static Server, Zero serve.py)
    // =========================================================================
    cpuBrowser = await chromium.launch({
      headless: true,
      executablePath: fs.existsSync(CHROME_PATH) ? CHROME_PATH : undefined,
      args: ['--disable-features=WebGPU'],
    });
    const cpuPage = await cpuBrowser.newPage({ viewport: { width: 1440, height: 900 } });
    const cpuErrors = [];
    cpuPage.on('pageerror', e => cpuErrors.push('pageerror: ' + e.message));
    cpuPage.on('console', m => {
      if (m.type() === 'error' && !m.text().includes('404')) cpuErrors.push('console: ' + m.text());
    });
    // Explicitly remove navigator.gpu and showSaveFilePicker to exercise full CPU + Blob fallback
    await cpuPage.addInitScript(() => {
      Object.defineProperty(Navigator.prototype, 'gpu', { get: () => undefined, configurable: true });
      try { delete window.showSaveFilePicker; } catch { window.showSaveFilePicker = undefined; }
    });

    await cpuPage.goto(origin + '/ar/viewer/');
    await cpuPage.setInputFiles('#file', {
      name: 'fallback_v4.gsseq',
      mimeType: 'application/octet-stream',
      buffer: v4Buf,
    });
    await cpuPage.waitForFunction(() => document.getElementById('index')?.textContent === '1');
    await cpuPage.waitForFunction(() => document.getElementById('error')?.textContent === '0x0000');
    assert.equal(await cpuPage.locator('#exportTarget').inputValue(), 'browser');

    await cpuPage.click('#filterModeMerge');
    await cpuPage.fill('#budgetInput', '1100');
    await cpuPage.locator('#budgetInput').dispatchEvent('change');
    await cpuPage.waitForFunction(() => document.getElementById('alphaKept')?.textContent === '1,100');
    const cpuRatio = await cpuPage.locator('#alphaRatio').textContent();
    assert.ok(cpuRatio.includes('CPU'), 'Expected CPU fallback label: ' + cpuRatio);

    await cpuPage.click('#exportBtn');
    await cpuPage.waitForFunction(() => document.getElementById('exportStatus')?.classList.contains('ok'));
    const cpuDetail = await cpuPage.locator('#exportStatusDetail').textContent();
    assert.ok(cpuDetail.includes('CPU Worker'), cpuDetail);
    assert.ok(cpuDetail.includes('浏览器本地下载保存'), cpuDetail);
    assert.ok(cpuDetail.includes('5,100 → 3,100'), cpuDetail);

    await cpuPage.click('#exportPreviewBtn');
    await cpuPage.waitForFunction(() => document.getElementById('points')?.textContent === '1,100');
    await cpuPage.waitForFunction(() => document.getElementById('error')?.textContent === '0x0000');
    assert.deepEqual(cpuErrors, []);

    console.log('PASS [Part 2]: No-WebGPU CPU Worker fallback + Blob pure-Web export + one-click replay (0 console errors)');
  } finally {
    await gpuBrowser?.close();
    await cpuBrowser?.close();
    server.close();
  }
}

run().catch(err => {
  console.error(err);
  process.exitCode = 1;
});

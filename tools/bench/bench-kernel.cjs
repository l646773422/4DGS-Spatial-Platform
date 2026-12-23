#!/usr/bin/env node
// PC CLI runner for the 3DGS / 4DGS kernel benchmark harness.
// Enforces real hardware GPU, checks ar/generated sync, isolates browser contexts for cold starts,
// supports single-archive runs AND interleaved ABBA paired comparisons.
'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const path = require('node:path');
const { execSync, spawn } = require('node:child_process');
const { compareBenchArchives, formatMarkdownReport } = require('./bench-compare.cjs');

const ROOT = path.resolve(__dirname, '../..');
const PLAYWRIGHT_CANDIDATES = [
  process.env.PLAYWRIGHT_MODULE,
  path.join(ROOT, 'dist/object-deps/playwright/package'),
  'playwright',
].filter(Boolean);

function loadPlaywright() {
  for (const mod of PLAYWRIGHT_CANDIDATES) {
    try {
      return require(mod);
    } catch {}
  }
  throw new Error('Playwright module not found. Set PLAYWRIGHT_MODULE or ensure dist/object-deps/playwright exists.');
}

function findChromeExecutable() {
  const candidates = [
    process.env.CHROME_EXECUTABLE,
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  ].filter(Boolean);
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  return undefined;
}

function sha256File(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function checkGeneratedCoreSync() {
  const srcWorker = fs.readFileSync(path.join(ROOT, 'src/worker.js'), 'utf8').replace(/\r\n/g, '\n');
  const genWorker = fs.readFileSync(path.join(ROOT, 'ar/generated/ftc-worker.js'), 'utf8').replace(/\r\n/g, '\n');
  const html = fs.readFileSync(path.join(ROOT, '4D-Editing-Results.html'), 'utf8').replace(/\r\n/g, '\n');
  const start = html.indexOf('class ResidentSequence {');
  const end = html.indexOf('\nreturn {court,configureCourt', start);
  const genCore = fs.readFileSync(path.join(ROOT, 'ar/generated/ftc-core.js'), 'utf8').replace(/\r\n/g, '\n');
  const issues = [];
  if (srcWorker !== genWorker) {
    issues.push('ar/generated/ftc-worker.js is out of sync with src/worker.js (run `python tools/build/build-ar-core.py`)');
  }
  if (start < 0 || end <= start || !genCore.includes(html.slice(start, end))) {
    issues.push('ar/generated/ftc-core.js ResidentSequence is out of sync with 4D-Editing-Results.html (run `python tools/build/build-ar-core.py`)');
  }
  return issues;
}

function collectSourceFingerprints() {
  const files = [
    'ar/gaussian-renderer.js',
    'ar/objects/renderer.js',
    'ar/objects/ply.js',
    'ar/bench/harness.js',
    'ar/bench/features.js',
    'ar/bench/ftc-reference.js',
    'ar/anchor-sequence-player.js',
    'ar/actor.js',
    'ar/generated/ftc-core.js',
    'ar/generated/ftc-worker.js',
    'ar/ply-sequence-player.js',
    'ar/ply-sequence-worker.js',
  ];
  const hashes = {};
  for (const rel of files) {
    const abs = path.join(ROOT, rel);
    if (fs.existsSync(abs)) hashes[rel] = sha256File(abs).slice(0, 16);
  }
  let gitHead = null, gitDirty = null;
  try {
    gitHead = execSync('git rev-parse --short HEAD', { cwd: ROOT, encoding: 'utf8' }).trim();
    gitDirty = execSync('git status --porcelain', { cwd: ROOT, encoding: 'utf8' }).trim().length > 0;
  } catch {}
  return { gitHead, gitDirty, files: hashes };
}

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

function waitForHealth(origin, timeoutMs = 10000) {
  const deadline = Date.now() + timeoutMs;
  return new Promise((resolve, reject) => {
    const tick = () => {
      const req = http.get(`${origin}/health`, res => {
        res.resume();
        if (res.statusCode === 200) resolve();
        else retry();
      });
      req.on('error', retry);
    };
    const retry = () => {
      if (Date.now() > deadline) reject(new Error(`Server at ${origin} did not become healthy within ${timeoutMs}ms`));
      else setTimeout(tick, 150);
    };
    tick();
  });
}

async function startLocalServer() {
  const port = await getFreePort();
  const proc = spawn('python', ['serve.py', '--host', '127.0.0.1', '--port', String(port), '--local-storage'], {
    cwd: ROOT,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stderr = '';
  proc.stderr.on('data', chunk => { stderr += chunk.toString(); });
  const origin = `http://127.0.0.1:${port}`;
  try {
    await waitForHealth(origin);
  } catch (err) {
    try { proc.kill(); } catch {}
    throw new Error(`${err.message}${stderr ? `\nserve.py stderr:\n${stderr}` : ''}`);
  }
  return {
    origin,
    stop: () => {
      try { proc.kill(); } catch {}
    },
  };
}

function median(values) {
  const clean = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (!clean.length) return null;
  const m = Math.floor(clean.length / 2);
  return clean.length % 2 ? clean[m] : (clean[m - 1] + clean[m]) / 2;
}

function aggregateRuns(runs, meta) {
  const first = runs[0];
  const scenarioKeys = [];
  const seen = new Set();
  for (const r of first.results) {
    const k = `${r.pipeline}::${r.scenarioId}`;
    if (!seen.has(k)) {
      seen.add(k);
      scenarioKeys.push({ pipeline: r.pipeline, scenarioId: r.scenarioId });
    }
  }

  const aggregatedResults = [];
  for (const { pipeline, scenarioId } of scenarioKeys) {
    const group = runs.map(run => run.results.find(x => x.pipeline === pipeline && x.scenarioId === scenarioId)).filter(Boolean);
    const sample = group[0];
    if (sample.skipped) {
      aggregatedResults.push(sample);
      continue;
    }
    const aggStat = pathFn => {
      const p50s = group.map(r => pathFn(r)?.p50).filter(Number.isFinite);
      const p95s = group.map(r => pathFn(r)?.p95).filter(Number.isFinite);
      const means = group.map(r => pathFn(r)?.mean).filter(Number.isFinite);
      return {
        runs: p50s.length,
        p50: p50s.length ? +median(p50s).toFixed(4) : null,
        p95: p95s.length ? +median(p95s).toFixed(4) : null,
        mean: means.length ? +median(means).toFixed(4) : null,
        minRunP50: p50s.length ? +Math.min(...p50s).toFixed(4) : null,
        maxRunP50: p50s.length ? +Math.max(...p50s).toFixed(4) : null,
      };
    };

    const { streams, checkpoints, ...baseRest } = sample;
    aggregatedResults.push({
      ...baseRest,
      runCount: group.length,
      metrics: {
        ...sample.metrics,
        frameIntervalMs: aggStat(r => r.metrics.frameIntervalMs),
        cpuFrameMs: aggStat(r => r.metrics.cpuFrameMs),
        gpuRenderPassMs: sample.gpuCapabilityTier === 'A'
          ? aggStat(r => r.metrics.gpuRenderPassMs)
          : sample.metrics.gpuRenderPassMs,
        sortWorkerMs: aggStat(r => r.metrics.sortWorkerMs),
        orderAgeMs: aggStat(r => r.metrics.orderAgeMs),
        sortAngleDeg: aggStat(r => r.metrics.sortAngleDeg),
      },
      checkpoints: (checkpoints || []).map(({ pngDataUrl, ...cpMeta }) => cpMeta),
    });
  }

  // Compute canary thermal drift across start vs end.
  const driftChecks = [];
  let drifted = false;
  for (const pipe of meta.pipelines) {
    const cStart = aggregatedResults.find(r => r.pipeline === pipe && r.scenarioId === 'canary-start' && !r.skipped);
    const cEnd = aggregatedResults.find(r => r.pipeline === pipe && r.scenarioId === 'canary-end' && !r.skipped);
    if (cStart && cEnd) {
      const m0 = cStart.metrics.gpuRenderPassMs?.p50 ?? cStart.metrics.cpuFrameMs?.p50;
      const m1 = cEnd.metrics.gpuRenderPassMs?.p50 ?? cEnd.metrics.cpuFrameMs?.p50;
      if (Number.isFinite(m0) && Number.isFinite(m1) && m0 > 0) {
        const pct = +(((m1 - m0) / m0) * 100).toFixed(2);
        const flag = Math.abs(pct) > 12;
        if (flag) drifted = true;
        driftChecks.push({ pipeline: pipe, startMs: m0, endMs: m1, driftPct: pct, drifted: flag });
      }
    }
  }

  return {
    schemaVersion: 2,
    createdAt: new Date().toISOString(),
    tag: meta.tag,
    runsCount: runs.length,
    sourceFingerprints: meta.sourceFingerprints,
    environment: first.environment,
    options: first.options,
    coldStarts: first.coldStarts,
    containerChecks: first.containerChecks,
    canaryDrift: { drifted, checks: driftChecks },
    glErrors: runs.flatMap(r => r.glErrors || []),
    results: aggregatedResults,
  };
}

function saveArchive(outDir, runs, meta) {
  fs.mkdirSync(path.join(outDir, 'runs'), { recursive: true });
  fs.mkdirSync(path.join(outDir, 'golden'), { recursive: true });

  // Extract PNGs from run 1 and save to golden/ while attaching pngPath to summary & runs.
  const firstRun = runs[0];
  for (const r of firstRun.results) {
    for (const cp of r.checkpoints || []) {
      if (cp.pngDataUrl) {
        const rel = `golden/${r.pipeline}-${r.scenarioId}-${cp.id}.png`;
        const bin = Buffer.from(cp.pngDataUrl.split(',')[1], 'base64');
        fs.writeFileSync(path.join(outDir, rel), bin);
        cp.pngPath = rel;
      }
    }
  }

  const summary = aggregateRuns(runs, meta);
  fs.writeFileSync(path.join(outDir, 'summary.json'), JSON.stringify(summary, null, 2));

  for (let i = 0; i < runs.length; i++) {
    const slimRun = {
      ...runs[i],
      results: runs[i].results.map(r => ({
        ...r,
        checkpoints: (r.checkpoints || []).map(({ pngDataUrl, ...cpMeta }) => cpMeta),
      })),
    };
    fs.writeFileSync(path.join(outDir, 'runs', `run-${i + 1}.json`), JSON.stringify(slimRun));
  }

  return summary;
}

async function runSinglePageExecution(browser, origin, runOpts) {
  const context = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  const pageErrors = [];
  page.on('pageerror', err => pageErrors.push(`pageerror: ${err.message}`));
  page.on('console', msg => {
    if (msg.type() === 'error') pageErrors.push(`console.error: ${msg.text()}`);
  });
  try {
    const url = `${origin}/ar/bench/${runOpts.coi ? '?coi=1' : ''}`;
    await page.goto(url, { waitUntil: 'networkidle' });
    const env = await page.evaluate(() => window.__kernelBench.probeEnv());
    if (!runOpts.allowSoftwareGl && env.gpu.isSoftware) {
      throw new Error(`Refusing software WebGL renderer: ${env.gpu.renderer}. Check GPU flags or pass --allow-software-gl.`);
    }
    if (runOpts.expectGpu && !new RegExp(runOpts.expectGpu, 'i').test(env.gpu.renderer || '')) {
      throw new Error(`GPU mismatch: expected /${runOpts.expectGpu}/i, got "${env.gpu.renderer}"`);
    }
    const report = await page.evaluate(opts => window.__kernelBench.run(opts), {
      tier: runOpts.tier,
      pipelines: runOpts.pipelines,
      scenarioFilter: runOpts.scenarios,
      durationScale: runOpts.durationScale,
      seed: runOpts.seed,
      cold: runOpts.cold,
      gsseqRegime: runOpts.regime,
      injectFault: runOpts.injectFault,
      features: runOpts.features,
      captureCheckpoints: runOpts.captureCheckpoints,
      allowSoftwareGpu: runOpts.allowSoftwareGl,
      autoReport: false,
    });
    report.pageErrors = pageErrors;
    return report;
  } finally {
    await context.close();
  }
}

function parseCliArgs(argv) {
  const opts = {
    tag: 'bench',
    tier: 'standard',
    pipelines: ['ftc', 'gsseq-v2', 'gsseq-v1', 'static'],
    scenarios: null,
    runs: 3,
    durationScale: 1.0,
    seed: 42,
    cold: false,
    regime: 'streaming',
    coi: true,
    uncapped: false,
    headed: false,
    allowSoftwareGl: false,
    expectGpu: null,
    skipGenCheck: false,
    injectFault: null,
    captureCheckpoints: true,
    origin: null,
    compareTo: null,
    abInject: null,
    abOriginB: null,
    abFeature: null,
    features: {},
    pairs: 5,
    primaryMetrics: ['gpuRenderPassMs', 'cpuFrameMs'],
    lossy: false,
    allowPointDrop: false,
    minFgPsnrDb: undefined,
    minFgSsim: undefined,
    maxWorstTileMae: undefined,
    failOnRegress: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--tag') opts.tag = argv[++i];
    else if (a === '--tier') opts.tier = argv[++i];
    else if (a === '--pipelines') opts.pipelines = argv[++i].split(',').map(s => s.trim()).filter(Boolean);
    else if (a === '--scenarios') opts.scenarios = argv[++i].split(',').map(s => s.trim()).filter(Boolean);
    else if (a === '--runs') opts.runs = Math.max(1, Number(argv[++i]) || 1);
    else if (a === '--quick') { opts.runs = 1; opts.tier = 'smoke'; opts.durationScale = 0.5; }
    else if (a === '--duration-scale') opts.durationScale = Math.max(0.1, Number(argv[++i]) || 1.0);
    else if (a === '--seed') opts.seed = Number(argv[++i]) || 42;
    else if (a === '--cold') opts.cold = true;
    else if (a === '--regime') opts.regime = argv[++i];
    else if (a === '--no-coi') opts.coi = false;
    else if (a === '--uncapped') opts.uncapped = true;
    else if (a === '--headed') opts.headed = true;
    else if (a === '--allow-software-gl') opts.allowSoftwareGl = true;
    else if (a === '--expect-gpu') opts.expectGpu = argv[++i];
    else if (a === '--skip-gen-check') opts.skipGenCheck = true;
    else if (a === '--inject') opts.injectFault = argv[++i];
    else if (a === '--no-checkpoints') opts.captureCheckpoints = false;
    else if (a === '--origin') opts.origin = argv[++i];
    else if (a === '--compare') opts.compareTo = argv[++i];
    else if (a === '--ab-inject') opts.abInject = argv[++i];
    else if (a === '--ab-origin-b') opts.abOriginB = argv[++i];
    else if (a === '--ab-feature') opts.abFeature = argv[++i];
    else if (a === '--features') {
      for (const pair of argv[++i].split(',').filter(Boolean)) {
        const [k, v] = pair.split('=');
        if (k) opts.features[k.trim()] = v === 'off' || v === 'false' ? false : (v === 'on' || v === 'true' ? true : v);
      }
    }
    else if (a === '--pairs') opts.pairs = Math.max(1, Number(argv[++i]) || 5);
    else if (a === '--primary') opts.primaryMetrics = argv[++i].split(',').filter(Boolean);
    else if (a === '--lossy') opts.lossy = true;
    else if (a === '--allow-point-drop') opts.allowPointDrop = true;
    else if (a === '--min-psnr') opts.minFgPsnrDb = Number(argv[++i]);
    else if (a === '--min-ssim') opts.minFgSsim = Number(argv[++i]);
    else if (a === '--max-tile-mae') opts.maxWorstTileMae = Number(argv[++i]);
    else if (a === '--fail-on-regress') opts.failOnRegress = true;
  }
  return opts;
}

async function main() {
  const opts = parseCliArgs(process.argv.slice(2));
  if (!opts.skipGenCheck) {
    const syncIssues = checkGeneratedCoreSync();
    if (syncIssues.length) {
      console.error('Generated artifact sync check FAILED:\n  - ' + syncIssues.join('\n  - '));
      process.exit(1);
    }
  }

  const sourceFingerprints = collectSourceFingerprints();
  const server = opts.origin ? { origin: opts.origin, stop() {} } : await startLocalServer();
  const { chromium } = loadPlaywright();
  const chromePath = findChromeExecutable();

  const launchArgs = [
    ...(opts.headed ? [] : ['--headless=new']),
    '--enable-gpu',
    '--use-gl=angle',
    '--use-angle=d3d11',
    '--ignore-gpu-blocklist',
    '--disable-renderer-backgrounding',
    '--disable-background-timer-throttling',
    '--disable-backgrounding-occluded-windows',
    '--enable-precise-memory-info',
    ...(opts.uncapped ? ['--disable-gpu-vsync', '--disable-frame-rate-limit'] : []),
  ];

  const browser = await chromium.launch({
    headless: !opts.headed,
    executablePath: chromePath,
    args: launchArgs,
  });

  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
  const benchRoot = path.join(ROOT, 'test-results', 'bench');
  fs.mkdirSync(benchRoot, { recursive: true });

  const cmpExtra = {};
  if (Number.isFinite(opts.minFgPsnrDb)) cmpExtra.minFgPsnrDb = opts.minFgPsnrDb;
  if (Number.isFinite(opts.minFgSsim)) cmpExtra.minFgSsim = opts.minFgSsim;
  if (Number.isFinite(opts.maxWorstTileMae)) cmpExtra.maxWorstTileMae = opts.maxWorstTileMae;

  try {
    // Interleaved ABBA paired mode (--ab-origin-b, --ab-feature, or --ab-inject)
    if (opts.abOriginB || opts.abInject !== null || opts.abFeature) {
      const originA = server.origin;
      const originB = opts.abOriginB || server.origin;
      const runsA = [];
      const runsB = [];
      for (let p = 0; p < opts.pairs; p++) {
        const order = (p % 2 === 0) ? ['A', 'B'] : ['B', 'A'];
        const pairSeed = opts.seed + p * 17;
        for (const side of order) {
          const isB = side === 'B';
          const sideFeatures = opts.abFeature
            ? { ...opts.features, [opts.abFeature]: isB }
            : opts.features;
          console.log(`[AB pair ${p + 1}/${opts.pairs}] Running ${side}${opts.abFeature ? ` (${opts.abFeature}=${isB ? 'on' : 'off'})` : ''}...`);
          const rep = await runSinglePageExecution(browser, isB ? originB : originA, {
            ...opts,
            seed: pairSeed,
            injectFault: isB ? opts.abInject : null,
            features: sideFeatures,
            captureCheckpoints: p === 0 && opts.captureCheckpoints,
          });
          if (isB) runsB.push(rep);
          else runsA.push(rep);
        }
      }
      const dirA = path.join(benchRoot, `${stamp}-pc-${opts.tag}-A`);
      const dirB = path.join(benchRoot, `${stamp}-pc-${opts.tag}-B`);
      const cmpDir = path.join(benchRoot, `${stamp}-pc-${opts.tag}-compare`);
      saveArchive(dirA, runsA, { tag: `${opts.tag}-A`, pipelines: opts.pipelines, sourceFingerprints });
      saveArchive(dirB, runsB, { tag: `${opts.tag}-B`, pipelines: opts.pipelines, sourceFingerprints });
      const cmp = compareBenchArchives(dirA, dirB, {
        primaryMetrics: opts.primaryMetrics,
        lossy: opts.lossy,
        allowPointDrop: opts.allowPointDrop,
        paired: true,
        minRunsForVerdict: opts.pairs,
        outDir: cmpDir,
        ...cmpExtra,
      });
      console.log('\n' + formatMarkdownReport(cmp));
      console.log(`Saved interleaved A/B report -> ${cmpDir}`);
      if (opts.failOnRegress && (cmp.overallVerdict === 'REGRESS' || cmp.overallVerdict === 'INVALID' || cmp.overallQualityAlerts.length > 0)) {
        process.exitCode = 1;
      }
      return;
    }

    // Standard multi-run single archive mode.
    const runs = [];
    for (let r = 0; r < opts.runs; r++) {
      console.log(`[Run ${r + 1}/${opts.runs}] tier=${opts.tier} pipelines=${opts.pipelines.join(',')}`);
      const rep = await runSinglePageExecution(browser, server.origin, {
        ...opts,
        seed: opts.seed + r * 13,
        captureCheckpoints: r === 0 && opts.captureCheckpoints,
      });
      runs.push(rep);
    }

    const outDir = path.join(benchRoot, `${stamp}-pc-${opts.tag}`);
    const summary = saveArchive(outDir, runs, { tag: opts.tag, pipelines: opts.pipelines, sourceFingerprints });
    console.log(`\nSaved benchmark archive -> ${outDir}`);
    console.log(`GPU: ${summary.environment.gpu.renderer} | Tier: ${summary.results.find(x => !x.skipped)?.gpuCapabilityTier} | GL errors: ${summary.glErrors.length}`);
    for (const r of summary.results) {
      if (r.skipped) {
        console.log(`  [${r.pipeline}] ${r.scenarioId}: SKIPPED (${r.skipped})`);
      } else {
        const gpuP50 = r.metrics.gpuRenderPassMs?.p50;
        const cpuP50 = r.metrics.cpuFrameMs?.p50;
        const sortP50 = r.metrics.sortWorkerMs?.p50;
        const angleP95 = r.metrics.sortAngleDeg?.p95;
        console.log(`  [${r.pipeline}] ${r.scenarioId} (${r.mode}): GPU=${gpuP50 != null ? gpuP50.toFixed(2) + 'ms' : 'n/a'} | CPU=${cpuP50 != null ? cpuP50.toFixed(2) + 'ms' : 'n/a'} | Sort=${sortP50 != null ? sortP50.toFixed(2) + 'ms' : '-'} | Angle95=${angleP95 != null ? angleP95.toFixed(2) + '°' : '-'}`);
      }
    }

    if (opts.compareTo) {
      const cmpDir = path.join(outDir, 'compare');
      const cmp = compareBenchArchives(opts.compareTo, outDir, {
        primaryMetrics: opts.primaryMetrics,
        lossy: opts.lossy,
        outDir: cmpDir,
      });
      console.log('\n' + formatMarkdownReport(cmp));
    }
  } finally {
    await browser.close();
    server.stop();
  }
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});

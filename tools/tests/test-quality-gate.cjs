'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { encodePng, compareRgba } = require('../build/png-codec.cjs');
const { compareBenchArchives } = require('../bench/bench-compare.cjs');
const { summarizeCompare, formatMatrixMarkdown } = require('../bench/bench-quality-gate.cjs');

// 1. Exact image -> fgSsim === 1, exact === true
const W = 64, H = 64;
const base = new Uint8Array(W * H * 4);
for (let y = 8; y < 56; y++) {
  for (let x = 8; x < 56; x++) {
    const i = (y * W + x) * 4;
    base[i] = (x * 4) & 255;
    base[i + 1] = (y * 4) & 255;
    base[i + 2] = ((x + y) * 2) & 255;
    base[i + 3] = 255;
  }
}
const exactCmp = compareRgba(base, base, W, H);
assert.equal(exactCmp.exact, true);
assert.equal(exactCmp.fgSsim, 1);
assert.equal(exactCmp.worstTileMae, 0);

// 2. Local hole (one 16x16 patch knocked out / darkened): global fgPsnr can stay
//    moderate while fgSsim and worstTileMae catch the localized structural defect.
const localHole = new Uint8Array(base);
for (let y = 16; y < 32; y++) {
  for (let x = 16; x < 32; x++) {
    const i = (y * W + x) * 4;
    localHole[i] = 0;
    localHole[i + 1] = 0;
    localHole[i + 2] = 0;
  }
}
const holeCmp = compareRgba(base, localHole, W, H);
assert.equal(holeCmp.exact, false);
assert.ok(holeCmp.fgSsim < 0.96, `expected degraded SSIM, got ${holeCmp.fgSsim}`);
assert.ok(holeCmp.worstTileMae > 0.1, `expected high worstTileMae, got ${holeCmp.worstTileMae}`);

// 3. End-to-end bench-compare + quality-gate catches localized tile regression
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'qgate-'));
try {
  const dirA = path.join(tmp, 'A');
  const dirB = path.join(tmp, 'B');
  fs.mkdirSync(path.join(dirA, 'golden'), { recursive: true });
  fs.mkdirSync(path.join(dirB, 'golden'), { recursive: true });
  fs.writeFileSync(path.join(dirA, 'golden/cp.png'), encodePng(base, W, H));
  fs.writeFileSync(path.join(dirB, 'golden/cp.png'), encodePng(localHole, W, H));

  const makeSummary = (gpuMs, pts) => ({
    environment: { gpu: { renderer: 'TestGPU', isSoftware: false } },
    canaryDrift: { drifted: false },
    results: [{
      pipeline: 'ftc',
      scenarioId: 'core-closeup-overdraw',
      mode: 'A',
      metrics: { gpuRenderPassMs: { p50: gpuMs }, cpuFrameMs: { p50: 0.2 }, sortWorkerMs: { p50: 0.7 } },
      workloadGuard: { meanSubmittedPoints: pts },
      checkpoints: [{ id: 'closeup', settled: true, hardFailures: [], pngPath: 'golden/cp.png' }],
    }],
  });
  fs.writeFileSync(path.join(dirA, 'summary.json'), JSON.stringify(makeSummary(1.0, 100000)));
  fs.writeFileSync(path.join(dirB, 'summary.json'), JSON.stringify(makeSummary(0.8, 95000)));

  const cmp = compareBenchArchives(dirA, dirB, { minRunsForVerdict: 1, minFgPsnrDb: 20, maxWorstTileMae: 0.035 });
  assert.equal(cmp.overallVerdict, 'REGRESS', 'Localized tile defect must fail gate even if PSNR threshold is loose');
  assert.ok(cmp.overallQualityAlerts.some(a => a.includes('tileMae=')), 'Alert must report worst tile MAE');
  const summary = summarizeCompare('local-hole', cmp);
  assert.equal(summary.failed, true);
  assert.equal(summary.rows[0].pointsDeltaPct, -5);
  const md = formatMatrixMarkdown([summary]);
  assert.ok(md.includes('Worst fgSSIM') && md.includes('Worst Tile MAE'));
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
console.log('PASS: quality-perf gate (fgSSIM, worstTileMAE, localized defect rejection, matrix formatting)');

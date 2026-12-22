import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { StressSweepController, buildSweepSchedule } from '../../ar/xr/premiere/stress-sweep.js';
import { PlySequenceController } from '../../ar/ply-sequence-player.js';

const require = createRequire(import.meta.url);
const plotter = require('../bench/plot-pico-curve.cjs');

// 1. Schedule structure: Plan A default (1 warmup + 8 ascend + 1 end-zero = 10 steps) and optional bidirectional (16 steps).
const schedA = buildSweepSchedule();
assert.equal(schedA.length, 10);
assert.equal(schedA[0].phase, 'warmup');
assert.equal(schedA[0].measured, false);
assert.deepEqual(
  schedA.filter(s => s.phase === 'ascend').map(s => s.points),
  [0, 50000, 100000, 150000, 200000, 300000, 400000, 500000]
);
assert.deepEqual(
  schedA.filter(s => s.phase === 'descend').map(s => s.points),
  [0]
);
const schedFull = buildSweepSchedule({ bidirectional: true });
assert.equal(schedFull.length, 16);
assert.deepEqual(
  schedFull.filter(s => s.phase === 'descend').map(s => s.points),
  [400000, 300000, 200000, 150000, 100000, 50000, 0]
);

// 2. Full controller simulation: must wait for actualDrawnPoints === targetPoints before measuring.
const stepEvents = [];
let completedReport = null;
const sweep = new StressSweepController({
  tiers: [50000, 200000],
  framesPerTier: 3,
  warmupSec: 0.2,
  stepSec: 0.3,
  settleSec: 0.1,
  bidirectional: true,
  sceneKind: 'empty',
  shLabel: 'SH3',
  onStepComplete: step => stepEvents.push(step),
  onComplete: rep => { completedReport = rep; },
});

let clockTime = 0;
const scene = {
  stageStatus: 'ready',
  canPerform: true,
  standby: true,
  director: {
    playing: false,
    clock: {
      get time() { return clockTime; },
      seek(v) { clockTime = v; },
      line: { awakenAtSec: 6, freezeAtSec: 16 },
    },
  },
};

let now = 1000;
let stepTicks = 0;
let lastStepIdx = -1;
while (!sweep.done && now < 20000) {
  const cur = sweep.currentStep;
  if (cur.index !== lastStepIdx) { lastStepIdx = cur.index; stepTicks = 0; }
  stepTicks++;

  const out = {
    state: {},
    motions: [{ token: 'a' }],
    stageState: { reveal: 0.5, house: 0.5 },
    entryOpacity: 0,
    actorTime: 0,
  };
  sweep.applyOutput(out, scene, now);
  assert.equal(scene.standby, false);
  assert.ok(clockTime >= 7 && clockTime < 15);
  if (cur.points === 0) {
    assert.equal(out.motions.length, 0);
  } else {
    assert.equal(out.entryOpacity, 1);
    const framePos = out.actorTime * 25;
    assert.ok(framePos >= cur.startFrame && framePos < cur.startFrame + 3);
  }

  // Simulate 3 stale frames on each step before the new tier finishes uploading.
  const actualPts = cur.points === 0 ? 0 : (stepTicks <= 3 ? 999999 : cur.points);
  const dt = cur.points === 200000 ? 25 : 13.8;
  const fakeRenderer = {
    motionFrames: cur.points > 0 ? [{ actor: { renderer: { lastDrawStats: { drawn: true, points: actualPts } } } }] : [],
    diagnosticsSnapshot: () => ({
      ledger: { trackedBytes: 120 * 1048576, actorBytes: 120 * 1048576, stageBytes: 0 },
      motions: [{ sortMs: cur.points / 50000, stats: { holdFrames: 0 } }],
      adaptive: { thermalLock: cur.points === 200000 },
    }),
  };
  sweep.sample(now, 2, scene, fakeRenderer, true, { refreshHz: 72, errors: [] });
  now += dt;
}

assert.equal(sweep.done, true);
assert.ok(completedReport);
assert.equal(completedReport.completedSteps, 6); // 1 warmup + 3 ascend + 2 descend
assert.equal(stepEvents.length, 6);
for (const s of stepEvents.filter(x => x.measured)) {
  assert.equal(s.actualPointsMed, s.targetPoints);
  assert.equal(s.timedOut, false);
  assert.ok(s.frames > 5);
}

// 2b. Verify HUD key stays frozen during sampling and finishHoldSec displays completion before exiting.
let holdDone = false;
const holdSweep = new StressSweepController({
  tiers: [50000],
  framesPerTier: 3,
  warmupSec: 0.05,
  stepSec: 0.05,
  settleSec: 0.02,
  finishHoldSec: 0.2,
  sceneKind: 'empty',
  shLabel: 'SH0',
  onComplete: () => { holdDone = true; },
});
const seenKeys = new Set();
let measKeysForStep1 = new Set();
let sawFinishingHud = false;
let tHold = 1000;
const fakeFrame = { viewerMatrix: [1,0,0,0, 0,1,0,0, 0,0,1,0, 0,1.6,0,1] };
while (!holdSweep.done && tHold < 10000) {
  const cur = holdSweep.currentStep;
  const out = { state: {}, motions: [{ token: 'a' }], stageState: { reveal: 1, house: 1 }, entryOpacity: 1, actorTime: 0 };
  holdSweep.applyOutput(out, scene, tHold, fakeFrame);
  assert.ok(out.panel && out.state.stressHud && out.state.hudKey);
  seenKeys.add(out.state.hudKey);
  if (out.stressStep?.index === 1 && out.stressStep.measuring) measKeysForStep1.add(out.state.hudKey);
  if (out.state.hudKey === 'stress-done') {
    sawFinishingHud = true;
    assert.equal(out.state.stressHud.tone, 'done');
  }
  const fakeRenderer = {
    motionFrames: cur && cur.points > 0 ? [{ actor: { renderer: { lastDrawStats: { drawn: true, points: cur.points } } } }] : [],
    diagnosticsSnapshot: () => ({ ledger: {}, motions: [{ sortMs: 1, stats: { holdFrames: 0 } }], adaptive: {} }),
  };
  holdSweep.sample(tHold, 2, scene, fakeRenderer, true, { refreshHz: 72, errors: [] });
  tHold += 14;
}
assert.equal(holdDone, true);
assert.equal(sawFinishingHud, true);
assert.equal(measKeysForStep1.size, 1, 'hudKey must remain frozen during sampling to prevent texture uploads');
assert.ok(seenKeys.has('s-0-meas') && seenKeys.has('s-1-meas') && seenKeys.has('stress-done'));

// 2c. Regression: nextPrefetchTarget must never skip currentIndex under externalClock or deadlock when high frames fill slots.
const fakePlayer = {
  frameCount: 21,
  fps: 25,
  avgDecodeMs: 500,
  maxDecodedQueue: 2,
  uploadJob: null,
  decodedQueue: new Map(),
  inFlightDecodes: new Map(),
  slots: [12, 13, 14, 15, 16, 17, 18, 19, 20, 11].map((f, i) => ({ slotId: i, frameIndex: f, uploading: false })),
  actor: { playing: true, playbackRate: 1, externalClock: 0.04 },
  findSlotForFrame(idx) { return this.slots.find(s => s.frameIndex === idx) || null; },
};
assert.equal(PlySequenceController.prototype.nextPrefetchTarget.call(fakePlayer, 0, 1), 0, 'externalClock must fetch exact current frame');
fakePlayer.actor.externalClock = null;
fakePlayer.slots = [7, 8, 9, 10, 11, 12, 13, 14, 15, 16].map((f, i) => ({ slotId: i, frameIndex: f, uploading: false }));
assert.equal(PlySequenceController.prototype.nextPrefetchTarget.call(fakePlayer, 0, 1), 0, 'free-running fallback must not deadlock when lead frames are already resident');

// 3. Plotter test: load from temp dir, compute ceilings, render offline SVG HTML.
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pico-curve-test-'));
try {
  fs.writeFileSync(path.join(tmpDir, 'run-empty-sh3.json'), JSON.stringify({
    runId: 'test-run-1',
    errors: [],
    stopReason: 'stress-sweep-complete',
    context: {
      labGroup: 'stress-empty-sh3',
      renderScale: 0.85,
      framebuffer: { width: 4406, height: 2040 },
      measurement: { refreshHz: 72 },
      stressSweep: completedReport,
    },
  }));
  const runs = plotter.loadStressRuns(tmpDir);
  assert.equal(runs.length, 1);
  const series = plotter.summarizeSeries(runs);
  assert.equal(series.length, 1);
  assert.equal(series[0].ceilings.hz72, 50000);
  assert.equal(series[0].ceilings.hz36, 200000);
  const html = plotter.renderHtml(series);
  assert.ok(html.includes('<svg') && html.includes('空场景 · SH3') && html.includes('72 Hz'));
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}

console.log('PASS: stress-sweep schedule, tier-match gating, bidirectional aggregation, and SVG curve plotter');

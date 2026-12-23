import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { PlySequenceController, STALE_DOT } from '../../ar/ply-sequence-player.js';
import { translated } from '../../ar/spatial/math.js';

const require = createRequire(import.meta.url);
const worker = require('../../ar/ply-sequence-worker.js');
const ROOT = path.resolve(import.meta.dirname, '../..');

function makeController({ frameCount = 250, slotCount = 14, fps = 25, reader = null } = {}) {
  const frames = Array.from({ length: frameCount }, (_, index) => ({
    index,
    sourceFrame: 500 + index,
    offset: index * 4096,
    byteLength: 4096,
  }));
  const renderer = {
    drawnFrames: 0,
    sortHz: 24,
    gpuBytes: 0,
    activeResource: null,
    useResident(res) { this.activeResource = res; },
    uploadOrderImmediate(res, order) { res.active = order.length; return 0.1; },
    beginStaticSlotUpload(res, decoded) {
      return { res, decoded, done: false };
    },
    stepStaticSlotUpload(job) {
      job.done = true;
      job.res.active = job.decoded.visibleCount ?? 100;
      return { done: true, stepBytes: 4096, total: 4096 };
    },
    releaseResidents() {},
  };
  const actor = {
    config: {
      sourceRight: [1, 0, 0],
      sourceUp: [0, 1, 0],
      sourceFront: [0, 0, 1],
      pivot: [0, 0, 0],
      referenceHeight: 1.6,
    },
    renderer,
    camera: { back: [0, 0, 1], eye: [0, 1.6, 0] },
    metrics: { ready: true, loading: false },
    time: 0,
    playbackPosition: 0,
    playbackRate: 1,
    playing: true,
    last: null,
    externalClock: 0,
    sortHz: 24,
    runtimeError(err) { throw err; },
  };
  const seq = { fps, frames, codec: 'sog-quantized', reader };
  const ctrl = new PlySequenceController(actor, seq);
  ctrl.decodeWorkers = [{ workerId: 'decode-0', busyCount: 0 }, { workerId: 'decode-1', busyCount: 0 }];
  ctrl.sortEntry = { workerId: 'sort-0', busyCount: 0 };
  ctrl.registerSlotInSortWorker = () => {};
  ctrl.slots = Array.from({ length: slotCount }, (_, slotId) => ({
    slotId,
    frameIndex: slotId,
    lastUsed: 0,
    sortedBack: [0, 0, 1],
    uploading: false,
    uploadGen: 1,
    resource: { active: 100, shCoeffs: 0, sampledGeometry: null },
  }));
  ctrl.activateSlot(ctrl.slots[0]);
  return { actor, ctrl, renderer };
}

test('stale decodedQueue frames behind playhead never deadlock prefetch or evictions', () => {
  const { ctrl } = makeController({ frameCount: 250, slotCount: 14 });
  // Reproduce exact PICO 6bb73a69 deadlock: active=193, currentIdx=199, decodedQueue packed with stale frames
  for (let i = 0; i < 14; i++) ctrl.slots[i].frameIndex = 180 + i;
  ctrl.activateSlot(ctrl.slots[13]); // frame 193
  const fakeDecoded = idx => ({ frameIndex: idx, visibleCount: 100, sortMs: 1 });
  ctrl.decodedQueue.set(189, { decoded: fakeDecoded(189), cameraBack: [0, 0, 1] });
  ctrl.decodedQueue.set(190, { decoded: fakeDecoded(190), cameraBack: [0, 0, 1] });
  ctrl.decodedQueue.set(197, { decoded: fakeDecoded(197), cameraBack: [0, 0, 1] });
  ctrl.decodedQueue.set(198, { decoded: fakeDecoded(198), cameraBack: [0, 0, 1] });

  const dispatched = [];
  ctrl.decodeFrame = idx => {
    dispatched.push(idx);
    return new Promise(() => {});
  };

  ctrl.stepUploads(199, 1);
  // Stale frames older than 198 must be purged; 198 (freshest catch-up) is uploaded immediately
  assert.equal(ctrl.decodedQueue.size, 0, 'all stale frames should be cleared or consumed');
  assert.ok(ctrl.findSlotForFrame(198), 'freshest catch-up frame 198 should upload instead of deadlocking');

  ctrl.pumpPrefetch(199);
  assert.ok(dispatched.includes(199), `prefetch must dispatch frame 199, got ${JSON.stringify(dispatched)}`);
  assert.equal(dispatched.length, 2, 'both decode workers must be active after pruning stale queue');
});

test('external clock activates nearest fresh resident frame instead of freezing on missed exact frame', () => {
  const { actor, ctrl } = makeController({ frameCount: 250, slotCount: 14 });
  const view = new Float32Array(translated(0, -1.6, 0));
  const anchor = { x: 0, y: 0, z: -2.0 };
  ctrl.pumpPrefetch = () => {};
  ctrl.requestNextSort = () => {};

  // Active stuck on frame 15 while catch-up frame 145 just arrived in slot 3, playhead at 150
  ctrl.slots[0].frameIndex = 15;
  ctrl.activateSlot(ctrl.slots[0]);
  for (let i = 1; i < 14; i++) ctrl.slots[i].frameIndex = 1 + i;
  ctrl.slots[3].frameIndex = 145;
  ctrl.slots[3].sortedBack = [0, 0, 1];

  actor.externalClock = 150 / 25;
  actor.time = 150 / 25;
  actor.last = null;
  ctrl.prepareFrame(view, anchor, 1.6, 0, 1000, null, 'upright');
  assert.equal(ctrl.activeSlot.frameIndex, 145, 'must advance to nearest catch-up slot 145 instead of freezing at 15');

  // When playhead advances to 151 and only 145 + older frames exist, never jump backwards
  actor.externalClock = 151 / 25;
  actor.time = 151 / 25;
  actor.last = null;
  ctrl.prepareFrame(view, anchor, 1.6, 0, 1040, null, 'upright');
  assert.equal(ctrl.activeSlot.frameIndex, 145, 'must stay on 145 and never jump backwards');
});

test('slow remote stream leads prefetch ahead and forward seek does not abort in-flight Range fetches', () => {
  let aborts = 0;
  const reader = { abort() { aborts++; } };
  const { actor, ctrl } = makeController({ frameCount: 250, slotCount: 14, reader });
  actor.externalClock = null;
  ctrl.requestNextSort = () => {};
  ctrl.pumpPrefetch = currentIdx => { ctrl.targetFrameHint = currentIdx; };
  ctrl.avgDecodeMs = 400; // 10 frames at 25fps (simulating Wi-Fi Range latency)

  // Current playhead is 50 (not in any slot -> slots hold 0..13)
  const next = ctrl.nextPrefetchTarget(50, 1);
  assert.ok(next >= 58 && next <= 62, `slow stream must lead ahead of playhead 50, got ${next}`);

  // Small forward drift seek (50 -> 54) must NOT abort in-flight Range download
  ctrl.targetFrameHint = 50;
  ctrl.seek(54 / 25);
  assert.equal(aborts, 0, 'small forward seek within prefetch horizon must not abort Range reader');

  // Genuine hard scrub (54 -> 200) MUST abort stale Range download
  ctrl.seek(200 / 25);
  assert.equal(aborts, 1, 'hard scrub far outside horizon must abort stale Range reader');
});

test('warmed 14-slot pool does not spam distant lookahead sorts on minor head sway', async () => {
  const { actor, ctrl } = makeController({ frameCount: 250, slotCount: 14 });
  const view = new Float32Array(translated(0, -1.6, 0));
  const anchor = { x: 0, y: 0, z: -2.0 };
  ctrl.pumpPrefetch = () => {};
  ctrl.stepUploads = () => {};
  ctrl.sortSlot = (slot) => Promise.resolve({
    type: 'sorted',
    slotId: slot.slotId,
    frameIndex: slot.frameIndex,
    order: new Uint32Array(100),
    ms: 3.0,
  });

  // Standing still on frame 0 (like standby before awaken, where PICO previously uploaded 255 lookahead orders)
  actor.playing = false;
  ctrl.prepareFrame(view, anchor, 1.6, 0, 1000, null, 'upright');
  assert.equal(ctrl.initialViewWarmed, true);

  // Simulate 30 frames of natural +/- 8 deg head sway (dot ~ 0.990 < STALE_DOT=0.995, > URGENT_ACTIVE_DOT=0.94)
  for (let i = 1; i <= 30; i++) {
    const yaw = Math.sin(i * 0.4) * (8 * Math.PI / 180);
    ctrl.prepareFrame(view, anchor, 1.6, yaw, 1000 + i * 33, null, 'upright');
    await Promise.resolve();
    await Promise.resolve();
  }
  assert.ok(ctrl.stats.activeOrderUploads > 0, 'active slot must still track head sway');
  assert.equal(
    ctrl.stats.lookaheadOrderUploads,
    0,
    `minor 8 deg sway must not spam distant lookahead uploads (got ${ctrl.stats.lookaheadOrderUploads}, STALE_DOT=${STALE_DOT})`
  );
});

test('SOG2 piecewise-linear LUT decode matches exact Math.exp within 1e-5', () => {
  const latinPath = path.join(ROOT, 'dist', 'LatinSolo_Cropped_v2.gsseq');
  if (!fs.existsSync(latinPath)) return;
  const fd = fs.openSync(latinPath, 'r');
  try {
    const pre = Buffer.alloc(8);
    fs.readSync(fd, pre, 0, 8, 0);
    const hlen = pre.readUInt32LE(4);
    const hbuf = Buffer.alloc(hlen);
    fs.readSync(fd, hbuf, 0, hlen, 8);
    const hdr = JSON.parse(hbuf.toString('utf8'));
    const fr = hdr.frames[180];
    const buf = Buffer.alloc(fr.byteLength);
    fs.readSync(fd, buf, 0, fr.byteLength, fr.offset);
    const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
    const dec = worker.parseSogQuantizedFrame(ab, [0, 0, 1], false, false);
    assert.equal(dec.count, fr.points);
    const [min0, min1, min2] = dec.meansMin;
    const span0 = dec.meansMax[0] - min0;
    const span1 = dec.meansMax[1] - min1;
    const span2 = dec.meansMax[2] - min2;
    const exact = (q, minV, span) => {
      const v = minV + (q / 65535) * span;
      return v >= 0 ? Math.exp(v) - 1 : 1 - Math.exp(-v);
    };
    let maxErr = 0;
    for (let j = 0; j < dec.visibleCount; j += 13) {
      const id = dec.visibleIds[j];
      const p4 = id * 4;
      const p3 = j * 3;
      maxErr = Math.max(
        maxErr,
        Math.abs(dec.sortPositions[p3] - exact(dec.meansLabel[p4], min0, span0)),
        Math.abs(dec.sortPositions[p3 + 1] - exact(dec.meansLabel[p4 + 1], min1, span1)),
        Math.abs(dec.sortPositions[p3 + 2] - exact(dec.meansLabel[p4 + 2], min2, span2)),
      );
    }
    assert.ok(maxErr < 1e-5, `expected LUT maxErr < 1e-5, got ${maxErr}`);
  } finally {
    fs.closeSync(fd);
  }
});

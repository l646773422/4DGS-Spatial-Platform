'use strict';

/**
 * Pure Node Unit Test Suite for the GSSEQ Viewer Cleanup Workbench <-> Moment-Matching Merge <-> Streaming Export Bridge.
 *
 * Covers:
 *   1. CleanupSessionStore read-only bridge API: hasDeletions(), getDeletedCount(),
 *      getTotalDeletedFrames(), zero-overhead null fast path on getFrameState(),
 *      and onMutation() firing strictly on SPLAT_DELETED changes (delete, multi-frame crop, undo, redo, reset).
 *   2. Multi-frame synthetic v1 (PLY), v2 (SOG2), and v4 (4DV1) .gsseq sequences with explicit far-out
 *      floater clusters (x >= 4.0, z >= 4.0) marked SPLAT_DELETED on frames 0 & 1 while frame 2 stays untouched:
 *      - Clean + Moment-Matching Merge (maxPoints = 900):
 *          * 0 residual points in deleted floater zone (x > 2.5 || z > 2.5)
 *          * Every frame output count strictly <= maxPoints
 *          * Frame 2 (unmarked) produces identical count/distribution to baseline no-cleanup merge
 *          * Decoded round-trip via inspectGsseqFile + extractFrameSoa is 100% valid
 *      - Clean-only via exportGsseqInBrowser (maxPoints = 0) and when cleanedCount <= maxPoints:
 *          * Exact lossless surviving counts (zero deleted points, zero extra pruning)
 *      - Clean + Budget / Alpha / filterIsolated pipeline ordering
 */

const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const root = path.resolve(__dirname, '../..');
const { mortonOrder, packFrameTo4dv1 } = require('../converters/pack-gs4d-gsseq-v4.cjs');

const toUrl = rel => pathToFileURL(path.join(root, rel)).href;

/**
 * Build a synthetic Gaussian cloud:
 *   - `coreCount` points tightly clustered around origin (|x|,|z| <= 0.45, y in [0, 1.4])
 *   - `floaterCount` high-opacity points placed far away in [4.5..5.5, 2.0..2.8, 4.5..5.5]
 */
function makeCloudWithFarFloaters(coreCount, floaterCount, phase = 0, shDim = 9) {
  const count = coreCount + floaterCount;
  const pos = new Float32Array(count * 3);
  const scale = new Float32Array(count * 3);
  const logScale = new Float32Array(count * 3);
  const quat = new Float32Array(count * 4);
  const rgb = new Float32Array(count * 3);
  const alpha = new Float32Array(count);
  const shN = shDim > 0 ? new Float32Array(count * shDim) : null;

  for (let i = 0; i < count; i++) {
    const p3 = i * 3, p4 = i * 4;
    if (i < coreCount) {
      const t = i / Math.max(1, coreCount);
      const a = t * 30 + phase;
      const r = 0.25 + 0.08 * Math.sin(i * 0.41);
      pos[p3] = r * Math.cos(a);
      pos[p3 + 1] = t * 1.3;
      pos[p3 + 2] = r * Math.sin(a);
      const sx = 0.008 + 0.003 * ((i % 5) / 4);
      const sy = 0.006 + 0.002 * ((i % 4) / 3);
      const sz = 0.004 + 0.002 * ((i % 3) / 2);
      scale[p3] = sx; scale[p3 + 1] = sy; scale[p3 + 2] = sz;
      logScale[p3] = Math.log(sx); logScale[p3 + 1] = Math.log(sy); logScale[p3 + 2] = Math.log(sz);
      rgb[p3] = 0.3 + 0.4 * Math.abs(Math.sin(a));
      rgb[p3 + 1] = 0.35 + 0.4 * t;
      rgb[p3 + 2] = 0.25 + 0.4 * Math.abs(Math.cos(a));
      alpha[i] = 0.65 + 0.3 * ((i % 7) / 6);
    } else {
      // High-opacity far-out floater cluster: would normally survive merge unless SPLAT_DELETED removes it!
      const k = i - coreCount;
      const u = k / Math.max(1, floaterCount);
      pos[p3] = 4.6 + 0.6 * Math.cos(u * 19 + phase);
      pos[p3 + 1] = 2.2 + 0.4 * u;
      pos[p3 + 2] = 4.6 + 0.6 * Math.sin(u * 19 + phase);
      const sx = 0.012, sy = 0.011, sz = 0.009;
      scale[p3] = sx; scale[p3 + 1] = sy; scale[p3 + 2] = sz;
      logScale[p3] = Math.log(sx); logScale[p3 + 1] = Math.log(sy); logScale[p3 + 2] = Math.log(sz);
      rgb[p3] = 0.95; rgb[p3 + 1] = 0.15; rgb[p3 + 2] = 0.15;
      alpha[i] = 0.92;
    }
    quat[p4] = 1; quat[p4 + 1] = 0; quat[p4 + 2] = 0; quat[p4 + 3] = 0;
    if (shN) {
      for (let d = 0; d < shDim; d++) shN[i * shDim + d] = 0.03 * Math.sin(i + d);
    }
  }
  return { count, coreCount, floaterCount, pos, scale, logScale, quat, rgb, alpha, shN, shDim };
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
    for (let k = 0; k < shCoeffs; k++) w(shN[i * shDim + k * 3]);
    for (let k = 0; k < shCoeffs; k++) w(shN[i * shDim + k * 3 + 1]);
    for (let k = 0; k < shCoeffs; k++) w(shN[i * shDim + k * 3 + 2]);
    const a = Math.min(1 - 1e-5, Math.max(1e-5, alpha[i]));
    w(Math.log(a / (1 - a)));
    w(logScale[p3]); w(logScale[p3 + 1]); w(logScale[p3 + 2]);
    w(quat[p4]); w(quat[p4 + 1]); w(quat[p4 + 2]); w(quat[p4 + 3]);
  }
  return Buffer.concat([hdrBuf, data]);
}

function buildSog2Frame(cloud) {
  const { count, pos, logScale, rgb, alpha } = cloud;
  const shBands = 1, shNCount = 12, shRowBytes = 12;
  const buf = Buffer.alloc(48 + 4096 + count * 20 + shNCount * shRowBytes);
  buf.writeUInt32LE(0x32474F53, 0);
  buf.writeUInt32LE(count, 4);
  buf.writeUInt32LE(shNCount, 8);
  buf.writeUInt8(shBands, 12);
  buf.writeUInt8(1, 13);
  buf.writeUInt8(2, 14);
  const slog1p = v => (v >= 0 ? Math.log1p(v) : -Math.log1p(-v));
  buf.writeFloatLE(-2.5, 16); buf.writeFloatLE(-2.5, 20); buf.writeFloatLE(-2.5, 24);
  buf.writeFloatLE(2.5, 28);  buf.writeFloatLE(2.5, 32);  buf.writeFloatLE(2.5, 36);
  const lut = new Float32Array(buf.buffer, buf.byteOffset + 48, 1024);
  for (let i = 0; i < 256; i++) {
    const t = i / 255;
    lut[i * 4 + 0] = Math.exp(-7 + t * 6);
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
  shC.fill(132);
  const q16 = v => Math.max(0, Math.min(65535, Math.round(((slog1p(v) + 2.5) / 5.0) * 65535)));
  for (let i = 0; i < count; i++) {
    const p3 = i * 3, p4 = i * 4;
    means[p4] = q16(pos[p3]); means[p4 + 1] = q16(pos[p3 + 1]); means[p4 + 2] = q16(pos[p3 + 2]);
    means[p4 + 3] = i % shNCount;
    quats[p4] = 128; quats[p4 + 1] = 128; quats[p4 + 2] = 128; quats[p4 + 3] = 252;
    const qs = ls => Math.max(0, Math.min(255, Math.round(((ls + 7) / 6) * 255)));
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
  const sh45 = new Float32Array(count * 45);
  for (let i = 0; i < count; i++) {
    for (let d = 0; d < shDim; d++) sh45[i * 45 + d] = shN[i * shDim + d];
  }
  const order = mortonOrder(pos, count, {});
  const buf = packFrameTo4dv1({ count, srcIdx, pos, logScale, quat, rgb, alpha }, order, sh45, 1);
  buf[13] |= 2;
  return buf;
}

function packGsseq(version, codec, frameBufs, counts) {
  const headerReserve = 4096;
  let cursor = headerReserve;
  const frames = [];
  const parts = [];
  for (let i = 0; i < frameBufs.length; i++) {
    const fb = frameBufs[i];
    frames.push({ sourceFrame: 20 + i, offset: cursor, byteLength: fb.length, points: counts[i] });
    const next = (cursor + fb.length + 7) & ~7;
    parts.push(fb);
    if (next > cursor + fb.length) parts.push(Buffer.alloc(next - cursor - fb.length));
    cursor = next;
  }
  const hdrJson = Buffer.from(JSON.stringify({
    version, codec, compression: 'none', name: 'bridge-v' + version, fps: 25,
    frameCount: frames.length, frames,
  }), 'utf8');
  const prefix = Buffer.alloc(headerReserve, 0x20);
  prefix.write('GSEQ', 0, 'ascii');
  prefix.writeUInt32LE(headerReserve - 8, 4);
  hdrJson.copy(prefix, 8);
  return Buffer.concat([prefix, ...parts]);
}

function makeFakeFile(buf, name) {
  const u8 = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  return {
    name,
    size: u8.byteLength,
    slice(start = 0, end = u8.byteLength) {
      const sub = u8.slice(start, end);
      return {
        size: sub.byteLength,
        async arrayBuffer() { return sub.buffer.slice(sub.byteOffset, sub.byteOffset + sub.byteLength); },
      };
    },
    async arrayBuffer() { return u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength); },
  };
}

function countPointsInFloaterZone(soa) {
  let n = 0;
  for (let i = 0; i < soa.count; i++) {
    const p3 = i * 3;
    if (soa.pos[p3] > 2.5 || soa.pos[p3 + 2] > 2.5) n++;
  }
  return n;
}

async function run() {
  const stateMod = await import(toUrl('ar/viewer/cleanup/state-store.js'));
  const adapterMod = await import(toUrl('ar/viewer/cleanup/splat-data-adapter.js'));
  const exporterMod = await import(toUrl('ar/viewer/gsseq-browser-exporter.js'));
  const gsseqSrc = await import(toUrl('ar/ply-sequence-source.js'));

  // =========================================================================
  // 1. CleanupSessionStore Read-Only Bridge API & Mutation Notification
  // =========================================================================
  {
    const store = new stateMod.CleanupSessionStore();
    store.reset(3, 1.0);

    const events = [];
    const unsub = store.onMutation(ev => events.push(ev));

    assert.equal(store.hasDeletions(), false);
    assert.equal(store.getDeletedCount(0), 0);
    assert.equal(store.getTotalDeletedFrames(), 0);
    assert.equal(store.getFrameState(0), null);

    // Selection-only mutations MUST NOT trigger deletion mutation or break null fast path!
    const b0 = store.ensureFrame(0, 100);
    store.commitFrameDiff('select', 0, b0.applySelection(i => i < 20, 'set'));
    assert.equal(events.length, 0);
    assert.equal(store.hasDeletions(), false);
    assert.equal(store.getFrameState(0), null, 'Frame with 0 deleted splats must return null for zero-overhead fast path');

    // Lock / Hide only MUST NOT trigger deletion mutation either
    store.commitFrameDiff('hide', 0, b0.hideSelected());
    assert.equal(events.length, 0);
    assert.equal(store.getFrameState(0), null);

    // Deleting splats triggers mutation & exposes Uint8Array state
    store.commitFrameDiff('select-del', 0, b0.applySelection(i => i >= 50 && i < 75, 'set'));
    store.commitFrameDiff('delete', 0, b0.deleteSelected());
    assert.equal(events.length, 1);
    assert.equal(events[0].revision, 1);
    assert.equal(events[0].totalDeleted, 25);
    assert.equal(events[0].editedFrames, 1);
    assert.equal(store.hasDeletions(), true);
    assert.equal(store.getDeletedCount(0), 25);
    assert.equal(store.getTotalDeletedFrames(), 1);
    assert.ok(store.getFrameState(0) instanceof Uint8Array);
    assert.equal(store.getFrameState(1), null);

    // Multi-frame delete triggers mutation with 2 affected frames
    const b1 = store.ensureFrame(1, 80);
    const multiMap = new Map();
    multiMap.set(0, b0.deleteWhere(i => i >= 80));
    multiMap.set(1, b1.deleteWhere(i => i < 10));
    store.commitMultiFrameDiffs('3D Crop Outside (Window)', multiMap);
    assert.equal(events.length, 2);
    assert.equal(store.getDeletedCount(0), 45);
    assert.equal(store.getDeletedCount(1), 10);
    assert.equal(store.getTotalDeletedFrames(), 2);

    // Undo multi-frame delete triggers mutation & restores frame 1 to null fast path
    store.undo();
    assert.equal(events.length, 3);
    assert.equal(events[2].reason, 'undo');
    assert.equal(store.getDeletedCount(0), 25);
    assert.equal(store.getDeletedCount(1), 0);
    assert.equal(store.getFrameState(1), null);

    // Redo triggers mutation back
    store.redo();
    assert.equal(events.length, 4);
    assert.equal(events[3].reason, 'redo');
    assert.equal(store.getDeletedCount(1), 10);
    assert.ok(store.getFrameState(1) instanceof Uint8Array);

    // Reset with active deletions triggers mutation and clears everything
    store.reset(3, 1.0);
    assert.equal(events.length, 5);
    assert.equal(store.hasDeletions(), false);
    assert.equal(store.getTotalDeletedFrames(), 0);

    // Unsubscribe stops notifications
    unsub();
    const b2 = store.ensureFrame(0, 50);
    store.commitFrameDiff('del-after-unsub', 0, b2.deleteWhere(i => i < 5));
    assert.equal(events.length, 5);

    console.log('PASS [1]: CleanupSessionStore bridge API, null fast-path, and SPLAT_DELETED-only mutation events');
  }

  // =========================================================================
  // 2. Multi-Frame v1 PLY / v2 SOG2 / v4 4DV1: Cleanup + Moment-Matching Merge Export
  // =========================================================================
  const frameSpecs = [
    { core: 1400, floaters: 300 }, // Frame 0: 1700 -> delete 300 floaters -> 1400 -> merge to 900
    { core: 750,  floaters: 250 }, // Frame 1: 1000 -> delete 250 floaters -> 750 (<= 900, clean-only path!)
    { core: 1200, floaters: 200 }, // Frame 2: 1400 -> UNMARKED (0 deletions) -> merge to 900 (keeps far floaters as baseline!)
  ];
  const clouds = frameSpecs.map((s, idx) => makeCloudWithFarFloaters(s.core, s.floaters, idx * 0.5, 9));
  const counts = clouds.map(c => c.count);

  const fixtures = [
    { label: 'v1 PLY',  ver: 1, codec: 'ply',           buf: packGsseq(1, 'ply',           clouds.map(buildPlyFrame),  counts) },
    { label: 'v2 SOG2', ver: 2, codec: 'sog-quantized', buf: packGsseq(2, 'sog-quantized', clouds.map(buildSog2Frame), counts) },
    { label: 'v4 4DV1', ver: 4, codec: 'chunk-4dv',     buf: packGsseq(4, 'chunk-4dv',     clouds.map(build4dv1Frame), counts) },
  ];

  for (const fx of fixtures) {
    const fakeFile = makeFakeFile(fx.buf, `test_v${fx.ver}.gsseq`);
    const seq = await gsseqSrc.inspectGsseqFile(fakeFile);

    // Build real CleanupSessionStore by decoding each frame's SoA and marking all far-out floaters (x > 2.5 || z > 2.5)
    // as SPLAT_DELETED on frames 0 and 1, while leaving frame 2 untouched (0 deletions)!
    const store = new stateMod.CleanupSessionStore();
    store.reset(seq.frames.length, 1.0);
    const expectedDeletedPerFrame = [];

    for (let f = 0; f < 2; f++) {
      const fr = seq.frames[f];
      const raw = await fakeFile.slice(fr.offset, fr.offset + fr.byteLength).arrayBuffer();
      const soa = adapterMod.extractFrameSoa(seq.codec, raw);
      const buf = store.ensureFrame(f, soa.count);
      const diff = buf.deleteWhere(i => soa.pos[i * 3] > 2.5 || soa.pos[i * 3 + 2] > 2.5);
      store.commitFrameDiff('delete-floaters', f, diff);
      expectedDeletedPerFrame.push(buf.deleted);
      assert.equal(buf.deleted, frameSpecs[f].floaters, `${fx.label} frame ${f} floater detection mismatch`);
    }
    // Frame 2: only select points (0 deleted) so getFrameState(2) MUST return null!
    const f2Buf = store.ensureFrame(2, seq.frames[2].points);
    store.commitFrameDiff('select-only', 2, f2Buf.applySelection(i => i < 100, 'set'));
    assert.equal(store.getFrameState(2), null);

    // 2a. Combined Cleanup + Moment-Matching Merge (maxPoints = 900)
    const maxPoints = 900;
    const resMerged = await exporterMod.exportGsseqInBrowser({
      seq,
      mode: 'merge',
      maxPoints,
      filterIsolated: false,
      getFrameState: idx => store.getFrameState(idx),
      fileName: `clean_merge_v${fx.ver}.gsseq`,
      triggerDownload: false,
      preferWebGpu: false,
    });

    assert.equal(resMerged.ok, true);
    assert.equal(resMerged.sourceTotalPoints, 1700 + 1000 + 1400);
    assert.equal(resMerged.deletedTotalPoints, 300 + 250);
    assert.equal(resMerged.deletedFrames, 2);
    assert.equal(resMerged.cleanedTotalPoints, 1400 + 750 + 1400);

    // Re-inspect exported .gsseq and decode every frame back to 3D coordinates
    const reSeq = await gsseqSrc.inspectGsseqFile(resMerged.previewFile);
    assert.equal(reSeq.version, fx.ver);
    assert.equal(reSeq.codec, fx.codec);
    assert.equal(reSeq.frames.length, 3);

    // Frame 0: 1700 -> cleaned 1400 -> merged to 900; 0 floaters remaining!
    assert.ok(reSeq.frames[0].points <= maxPoints && reSeq.frames[0].points === 900,
      `${fx.label} f0 expected 900, got ${reSeq.frames[0].points}`);
    // Frame 1: 1000 -> cleaned 750 (<= 900, clean-only lossless path!) -> exact 750; 0 floaters remaining!
    assert.equal(reSeq.frames[1].points, 750, `${fx.label} f1 expected 750, got ${reSeq.frames[1].points}`);
    // Frame 2: untouched (0 deletions) -> merged to 900
    assert.equal(reSeq.frames[2].points, 900, `${fx.label} f2 expected 900, got ${reSeq.frames[2].points}`);

    for (let f = 0; f < 3; f++) {
      const fr = reSeq.frames[f];
      const raw = await resMerged.previewFile.slice(fr.offset, fr.offset + fr.byteLength).arrayBuffer();
      const soa = adapterMod.extractFrameSoa(reSeq.codec, raw);
      assert.equal(soa.count, fr.points);
      const residualFloaters = countPointsInFloaterZone(soa);
      if (f < 2) {
        assert.equal(residualFloaters, 0, `${fx.label} frame ${f} leaked ${residualFloaters} deleted floaters!`);
      } else {
        // Untouched frame 2 still preserves its far cluster (proves non-deleted frame kept original behavior)
        assert.ok(residualFloaters > 0, `${fx.label} untouched frame 2 unexpectedly lost non-deleted far cluster`);
      }
      // Verify finite coordinates & positive scales/alpha
      for (let i = 0; i < soa.count; i++) {
        const p3 = i * 3;
        assert.ok(Number.isFinite(soa.pos[p3] + soa.pos[p3 + 1] + soa.pos[p3 + 2] + soa.alpha[i]));
        assert.ok(soa.scale[p3] > 0 && soa.scale[p3 + 1] > 0 && soa.scale[p3 + 2] > 0);
      }
    }

    // 2b. Verify baseline (no getFrameState) on frame 2 matches exact byte output of unmarked frame 2!
    const resBaselineF2 = await exporterMod.exportGsseqInBrowser({
      seq,
      mode: 'merge',
      maxPoints,
      startFrame: 3,
      endFrame: 3,
      fileName: `baseline_f2_v${fx.ver}.gsseq`,
      triggerDownload: false,
      preferWebGpu: false,
    });
    const baseSeq = await gsseqSrc.inspectGsseqFile(resBaselineF2.previewFile);
    assert.equal(baseSeq.frames[0].points, reSeq.frames[2].points);
    const baseBytes = new Uint8Array(await resBaselineF2.previewFile.slice(baseSeq.frames[0].offset, baseSeq.frames[0].offset + baseSeq.frames[0].byteLength).arrayBuffer());
    const bridgedBytes = new Uint8Array(await resMerged.previewFile.slice(reSeq.frames[2].offset, reSeq.frames[2].offset + reSeq.frames[2].byteLength).arrayBuffer());
    assert.deepEqual(bridgedBytes, baseBytes, `${fx.label} unmarked frame 2 must be byte-identical to baseline!`);

    // 2c. Clean-only (maxPoints = 0) through the unified streaming exporter -> zero extra loss
    const resCleanOnly = await exporterMod.exportGsseqInBrowser({
      seq,
      mode: 'merge',
      maxPoints: 0,
      getFrameState: idx => store.getFrameState(idx),
      fileName: `clean_only_v${fx.ver}.gsseq`,
      triggerDownload: false,
      preferWebGpu: false,
    });
    const reCleanSeq = await gsseqSrc.inspectGsseqFile(resCleanOnly.previewFile);
    assert.deepEqual(reCleanSeq.frames.map(f => f.points), [1400, 750, 1400]);
    for (let f = 0; f < 2; f++) {
      const fr = reCleanSeq.frames[f];
      const raw = await resCleanOnly.previewFile.slice(fr.offset, fr.offset + fr.byteLength).arrayBuffer();
      const soa = adapterMod.extractFrameSoa(reCleanSeq.codec, raw);
      assert.equal(countPointsInFloaterZone(soa), 0, `${fx.label} clean-only frame ${f} leaked deleted floaters`);
    }

    // 2d. Cleanup + Budget mode (maxPoints = 900) + filterIsolated
    const resBudget = await exporterMod.exportGsseqInBrowser({
      seq,
      mode: 'budget',
      maxPoints: 900,
      filterIsolated: true,
      getFrameState: idx => store.getFrameState(idx),
      fileName: `clean_budget_v${fx.ver}.gsseq`,
      triggerDownload: false,
      preferWebGpu: false,
    });
    const reBudgetSeq = await gsseqSrc.inspectGsseqFile(resBudget.previewFile);
    assert.ok(reBudgetSeq.frames.every(f => f.points <= 900));
    for (let f = 0; f < 2; f++) {
      const fr = reBudgetSeq.frames[f];
      const raw = await resBudget.previewFile.slice(fr.offset, fr.offset + fr.byteLength).arrayBuffer();
      const soa = adapterMod.extractFrameSoa(reBudgetSeq.codec, raw);
      assert.equal(countPointsInFloaterZone(soa), 0, `${fx.label} clean+budget frame ${f} leaked deleted floaters`);
    }

    console.log(`PASS [2 - ${fx.label}]: Clean+Merge (${reSeq.frames.map(f => f.points).join('/')}, 0 residual floaters), untouched frame byte-identical, clean-only (${reCleanSeq.frames.map(f => f.points).join('/')}), clean+budget OK`);
  }

  console.log('ALL CLEANUP <-> MERGE <-> STREAMING EXPORT BRIDGE UNIT TESTS PASSED');
}

run().catch(err => {
  console.error(err);
  process.exitCode = 1;
});

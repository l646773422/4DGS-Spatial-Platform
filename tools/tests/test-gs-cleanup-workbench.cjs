'use strict';

/**
 * Unit & Logic Test Suite for 3DGS / 4DGS Cleanup Workbench (Phase 1).
 *
 * Covers:
 *   1. State bitmask (SELECTED/LOCKED/HIDDEN/DELETED), 4 set ops (set/add/remove/intersect),
 *      and LOCKED/HIDDEN/DELETED protection invariants.
 *   2. Sparse EditHistory multi-step Undo/Redo byte-exact restoration + memory efficiency.
 *   3. 2D screen-space selection (Rect, Brush mask, Lasso/Polygon scanline mask).
 *   4. 3D Box & Sphere inverse-matrix selection (rotated + scaled) & fitVolumeToActiveSplats.
 *   5. 1D 6-metric histograms (incl. Log Counts & all/selected/frustum scopes) + 2D Max Scale x Opacity heatmap.
 *   6. 4D Time Scope filtering (FTC1 temporal Gaussian overlap + multi-frame GSSEQ frame window).
 *   7. Pure-Web Clean Export physical deletion & round-trip point-count verification for
 *      .ply (synthetic + real), .ftc (real ar/content/id01/model.ftc), and .gsseq (v1/v2/v4).
 *   8. 400k-point performance benchmark for selection, delete, undo/redo, 3D volume, and 2D heatmap.
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const { pathToFileURL } = require('node:url');

const root = path.resolve(__dirname, '../..');
const { mortonOrder, packFrameTo4dv1 } = require('../converters/pack-gs4d-gsseq-v4.cjs');

const toUrl = rel => pathToFileURL(path.join(root, rel)).href;

function makeSyntheticCloud(n, { withFloaters = false, phase = 0 } = {}) {
  const pos = new Float32Array(n * 3);
  const scale = new Float32Array(n * 3);
  const logScale = new Float32Array(n * 3);
  const quat = new Float32Array(n * 4);
  const rgb = new Float32Array(n * 3);
  const alpha = new Float32Array(n);
  const shN = new Float32Array(n * 9);
  for (let i = 0; i < n; i++) {
    const p3 = i * 3, p4 = i * 4;
    const isFloater = withFloaters && i >= n - Math.floor(n * 0.1);
    if (isFloater) {
      // Large, semi-transparent floater outside core box
      const angle = i * 0.7 + phase;
      pos[p3] = 2.4 * Math.cos(angle);
      pos[p3 + 1] = 1.2 + 0.5 * Math.sin(angle);
      pos[p3 + 2] = 2.4 * Math.sin(angle);
      const sx = 0.25, sy = 0.22, sz = 0.04;
      scale[p3] = sx; scale[p3 + 1] = sy; scale[p3 + 2] = sz;
      logScale[p3] = Math.log(sx); logScale[p3 + 1] = Math.log(sy); logScale[p3 + 2] = Math.log(sz);
      alpha[i] = 0.12;
      rgb[p3] = 0.9; rgb[p3 + 1] = 0.9; rgb[p3 + 2] = 0.9;
    } else {
      const t = i / n;
      const a = t * 24 + phase;
      const r = 0.25 + 0.05 * Math.sin(i * 0.31);
      pos[p3] = r * Math.cos(a);
      pos[p3 + 1] = t * 1.4;
      pos[p3 + 2] = r * Math.sin(a);
      const sx = 0.008 + 0.004 * ((i % 5) / 4);
      const sy = 0.006 + 0.003 * ((i % 3) / 2);
      const sz = 0.003 + 0.002 * ((i % 4) / 3);
      scale[p3] = sx; scale[p3 + 1] = sy; scale[p3 + 2] = sz;
      logScale[p3] = Math.log(sx); logScale[p3 + 1] = Math.log(sy); logScale[p3 + 2] = Math.log(sz);
      alpha[i] = 0.65 + 0.3 * ((i % 7) / 6);
      rgb[p3] = 0.2 + 0.5 * t; rgb[p3 + 1] = 0.3 + 0.4 * Math.abs(Math.sin(a)); rgb[p3 + 2] = 0.25 + 0.4 * t;
    }
    quat[p4] = 1; quat[p4 + 1] = 0; quat[p4 + 2] = 0; quat[p4 + 3] = 0;
    for (let d = 0; d < 9; d++) shN[i * 9 + d] = 0.04 * Math.sin(i + d);
  }
  return { count: n, pos, scale, logScale, quat, rgb, alpha, shN, shDim: 9 };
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
  buf.writeFloatLE(-2.0, 16); buf.writeFloatLE(-2.0, 20); buf.writeFloatLE(-2.0, 24);
  buf.writeFloatLE(2.0, 28);  buf.writeFloatLE(2.0, 32);  buf.writeFloatLE(2.0, 36);
  const lut = new Float32Array(buf.buffer, buf.byteOffset + 48, 1024);
  for (let i = 0; i < 256; i++) {
    const t = i / 255;
    lut[i * 4 + 0] = Math.exp(-7 + t * 7);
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
  shC.fill(140);
  const q16 = v => Math.max(0, Math.min(65535, Math.round(((slog1p(v) + 2.0) / 4.0) * 65535)));
  for (let i = 0; i < count; i++) {
    const p3 = i * 3, p4 = i * 4;
    means[p4] = q16(pos[p3]); means[p4 + 1] = q16(pos[p3 + 1]); means[p4 + 2] = q16(pos[p3 + 2]);
    means[p4 + 3] = i % shNCount;
    quats[p4] = 128; quats[p4 + 1] = 128; quats[p4 + 2] = 128; quats[p4 + 3] = 252;
    const qs = ls => Math.max(0, Math.min(255, Math.round(((ls + 7) / 7) * 255)));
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
    frames.push({ sourceFrame: 10 + i, offset: cursor, byteLength: fb.length, points: counts[i] });
    const next = (cursor + fb.length + 7) & ~7;
    parts.push(fb);
    if (next > cursor + fb.length) parts.push(Buffer.alloc(next - cursor - fb.length));
    cursor = next;
  }
  const hdrJson = Buffer.from(JSON.stringify({
    version, codec, compression: 'none', name: 'cleanup-v' + version, fps: 25,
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

async function run() {
  const stateMod = await import(toUrl('ar/viewer/cleanup/state-store.js'));
  const adapterMod = await import(toUrl('ar/viewer/cleanup/splat-data-adapter.js'));
  const selMod = await import(toUrl('ar/viewer/cleanup/selection-tools.js'));
  const dataMod = await import(toUrl('ar/viewer/cleanup/data-panel.js'));
  const exportMod = await import(toUrl('ar/viewer/cleanup/clean-exporter.js'));
  const wandMod = await import(toUrl('ar/viewer/cleanup/magic-wand.js'));
  const eyeMod = await import(toUrl('ar/viewer/cleanup/eyedropper.js'));
  const gsseqSrc = await import(toUrl('ar/ply-sequence-source.js'));
  const glMod = await import(toUrl('ar/gl-renderer.js'));
  const ftcCore = await import(toUrl('ar/generated/ftc-core.js'));

  // =========================================================================
  // 1. State Bitmask + Set Ops + Protection Rules + Sparse EditHistory
  // =========================================================================
  {
    const store = new stateMod.CleanupSessionStore();
    store.reset(2, 1.0);
    const buf = store.ensureFrame(0, 100);
    const snap0 = buf.data.slice();

    // Set [0..19]
    const d1 = buf.applySelection(i => i < 20, 'set');
    assert.equal(d1.indices.length, 20);
    assert.equal(buf.selected, 20);
    store.commitFrameDiff('set', 0, d1);

    // Lock [0..9] -> select [0..9], lock them, verify they become LOCKED and unselected
    const d2 = buf.applySelection(i => i < 10, 'set');
    store.commitFrameDiff('set-lock', 0, d2);
    const d3 = buf.lockSelected();
    assert.equal(buf.locked, 10);
    assert.equal(buf.selected, 0);
    store.commitFrameDiff('lock', 0, d3);

    // Try selecting all -> LOCKED [0..9] MUST remain unselected and LOCKED!
    const d4 = buf.applySelection(i => i < 30, 'set');
    assert.equal(buf.selected, 20); // only [10..29]
    for (let i = 0; i < 10; i++) assert.equal(buf.data[i], stateMod.SPLAT_LOCKED);
    store.commitFrameDiff('set-30', 0, d4);

    // Add [25..39] via sparse index list (Phase 2 Flood Fill / Eyedropper hook)
    const addIndices = Uint32Array.from({ length: 15 }, (_, k) => 25 + k);
    const d5 = buf.applySelection(addIndices, 'add');
    assert.equal(buf.selected, 30); // [10..39]
    store.commitFrameDiff('add', 0, d5);

    // Remove [10..14]
    const d6 = buf.applySelection(i => i >= 10 && i < 15, 'remove');
    assert.equal(buf.selected, 25); // [15..39]
    store.commitFrameDiff('remove', 0, d6);

    // Intersect [20..49] -> keeps [20..39] (20 pts)
    const d7 = buf.applySelection(i => i >= 20 && i < 50, 'intersect');
    assert.equal(buf.selected, 20);
    store.commitFrameDiff('intersect', 0, d7);

    // Hide [20..24], verify hidden points cannot be re-selected or deleted
    store.commitFrameDiff('set-hide', 0, buf.applySelection(i => i >= 20 && i < 25, 'set'));
    store.commitFrameDiff('hide', 0, buf.hideSelected());
    assert.equal(buf.hidden, 5);
    assert.equal(buf.selected, 0);

    // Select [0..39] -> skips locked [0..9] and hidden [20..24] => selects 25 pts
    store.commitFrameDiff('set-del', 0, buf.applySelection(i => i < 40, 'set'));
    assert.equal(buf.selected, 25);
    store.commitFrameDiff('delete', 0, buf.deleteSelected());
    assert.equal(buf.deleted, 25);
    assert.equal(buf.locked, 10);
    assert.equal(buf.hidden, 5);
    assert.equal(buf.active, 100 - 25 - 5);

    // Sparse history memory should be tiny (only changed bytes, not full snapshots)
    assert.ok(store.history.memoryBytes() > 0 && store.history.memoryBytes() < 8192);
    const snapFinal = buf.data.slice();

    // Multi-step Undo all the way back to byte-for-byte initial state
    const steps = store.history.undoDepth;
    assert.equal(steps, 11);
    for (let s = 0; s < steps; s++) store.undo();
    assert.equal(store.history.canUndo, false);
    assert.equal(store.history.redoDepth, steps);
    assert.deepEqual(buf.data, snap0);
    assert.deepEqual(buf.getCounts(), { total: 100, active: 100, surviving: 100, selected: 0, locked: 0, hidden: 0, deleted: 0 });

    // Multi-step Redo back to byte-for-byte final state
    for (let s = 0; s < steps; s++) store.redo();
    assert.deepEqual(buf.data, snapFinal);
    assert.equal(buf.deleted, 25);
    assert.equal(buf.locked, 10);
    assert.equal(buf.hidden, 5);
    console.log('PASS [1]: State bitmask, 4 set ops, LOCKED/HIDDEN/DELETED guards, and sparse Undo/Redo');
  }

  // =========================================================================
  // 2. 2D Screen-Space Selection (Rect / Brush / Lasso-Polygon)
  // =========================================================================
  {
    const view = glMod.lookAt([0, 0, 4], [0, 0, 0]);
    const proj = glMod.perspective(1.0, 45);
    const mvp = glMod.multiply(proj, view);
    // 5 test points: center (0,0,0), right (1,0,0), left (-1,0,0), top (0,1,0), behind camera (0,0,10)
    const pos = new Float32Array([
      0, 0, 0,
      1.0, 0, 0,
      -1.0, 0, 0,
      0, 1.0, 0,
      0, 0, 10,
    ]);
    const W = 400, H = 400;
    const rectMask = selMod.selectByRectMask(pos, 5, mvp, W, H, { x0: 150, y0: 150, x1: 250, y1: 250 });
    assert.deepEqual([...rectMask], [1, 0, 0, 0, 0]);

    const brush = selMod.rasterizeBrushToMask([{ x: 200, y: 200 }], 30, W, H);
    const brushHit = selMod.selectBy2DMask(pos, 5, mvp, W, H, brush.maskData, brush.maskW, brush.maskH, brush.stride, brush.channelOffset);
    assert.deepEqual([...brushHit], [1, 0, 0, 0, 0]);

    // Triangle covering center + right half
    const poly = selMod.rasterizePolygonToMask([{ x: 190, y: 100 }, { x: 395, y: 200 }, { x: 190, y: 300 }], W, H);
    const polyHit = selMod.selectBy2DMask(pos, 5, mvp, W, H, poly.maskData, poly.maskW, poly.maskH, poly.stride, poly.channelOffset);
    assert.equal(polyHit[0], 1); // center
    assert.equal(polyHit[1], 1); // right
    assert.equal(polyHit[2], 0); // left excluded
    assert.equal(polyHit[4], 0); // behind camera excluded
    console.log('PASS [2]: 2D Rect, Brush, and Polygon/Lasso mask selection');
  }

  // =========================================================================
  // 3. 3D Box & Sphere Volume Selection (with Rotation) + Fit to Subject
  // =========================================================================
  {
    const cloud = makeSyntheticCloud(1000, { withFloaters: true });
    const fit = selMod.fitVolumeToActiveSplats(cloud.pos, cloud.alpha, null, cloud.count, null, 0.1);
    assert.ok(fit.size[0] < 1.5 && fit.size[2] < 1.5, 'Fit volume must ignore outer floaters: ' + fit.size);

    // Rotated 45° around Y Box at origin [size 2x2x2]: point (0.9, 0, 0.9) is at local x=sqrt(2)*0.9=1.27 > 1 -> outside;
    // point (1.2, 0, 0) in rotated 45° box has local coords (0.848, 0, -0.848) -> inside [-1, 1]^3!
    const testPos = new Float32Array([
      0, 0, 0,
      1.2, 0, 0,
      0.9, 0, 0.9,
    ]);
    const rotBox = { type: 'box', visible: true, center: [0, 0, 0], size: [2, 2, 2], radius: 1, rotationDeg: [0, 45, 0] };
    const boxMask = selMod.selectByVolumeMask(testPos, 3, rotBox, null, false);
    assert.deepEqual([...boxMask], [1, 1, 0]);

    const sphere = { type: 'sphere', visible: true, center: [0, 0, 0], size: [2, 2, 2], radius: 1.0, rotationDeg: [0, 0, 0] };
    const sphIn = selMod.selectByVolumeMask(testPos, 3, sphere, null, false);
    const sphOut = selMod.selectByVolumeMask(testPos, 3, sphere, null, true);
    assert.deepEqual([...sphIn], [1, 0, 0]);
    assert.deepEqual([...sphOut], [0, 1, 1]);

    // Crop outside fitted box catches 100% of synthetic outer floaters (100 pts)
    const fitBox = { type: 'box', visible: true, center: fit.center, size: fit.size, radius: fit.radius, rotationDeg: [0, 0, 0] };
    const outside = selMod.selectByVolumeMask(cloud.pos, cloud.count, fitBox, null, true);
    let caughtFloaters = 0;
    for (let i = 900; i < 1000; i++) if (outside[i]) caughtFloaters++;
    assert.equal(caughtFloaters, 100);
    console.log('PASS [3]: 3D rotated Box/Sphere inverse-matrix selection & robust Fit-to-Subject');
  }

  // =========================================================================
  // 4. 1D 6-Metric Histograms (Log Counts & Scopes) + 2D Max Scale x Opacity Heatmap
  // =========================================================================
  {
    const cloud = makeSyntheticCloud(1000, { withFloaters: true });
    const soa = adapterMod.createSoaEnvelope({ codec: 'ply', ...cloud });
    const buf = new stateMod.SplatStateBuffer(1000);
    buf.applySelection(i => i < 200, 'set');

    for (const metricKey of dataMod.METRIC_KEYS) {
      const hAll = dataMod.compute1DHistogram(soa, buf.data, metricKey, { bins: 64, scope: 'all' });
      assert.equal(hAll.totalCount, 1000);
      let binSum = 0;
      for (const c of hAll.counts) binSum += c;
      assert.equal(binSum, 1000);

      const hSel = dataMod.compute1DHistogram(soa, buf.data, metricKey, { bins: 64, scope: 'selected' });
      assert.equal(hSel.totalCount, 200);
    }

    // 1D Opacity range [0, 0.25] should grab all 100 low-opacity floaters cleanly
    const opaMask = dataMod.selectBy1DRangeMask(soa, 'opacity', 0, 0.25);
    let opaHits = 0;
    for (let i = 0; i < 1000; i++) if (opaMask[i]) opaHits++;
    assert.equal(opaHits, 100);

    // 2D Max Scale (log10) x Opacity heatmap
    const hm = dataMod.compute2DScaleOpacityHeatmap(soa, buf.data, { binsX: 64, binsY: 48, scope: 'all' });
    assert.equal(hm.totalCount, 1000);
    let hmSum = 0;
    for (const c of hm.grid) hmSum += c;
    assert.equal(hmSum, 1000);

    // Select large (maxScale >= 0.1 -> log10 >= -1.0) & semi-transparent (opacity <= 0.3)
    const floaterMask = dataMod.selectBy2DHeatmapMask(soa, {
      logScaleMin: -1.0,
      logScaleMax: 1.0,
      opacityMin: 0.0,
      opacityMax: 0.3,
    });
    let hmFloaters = 0;
    for (let i = 0; i < 1000; i++) if (floaterMask[i]) hmFloaters++;
    assert.equal(hmFloaters, 100);
    console.log('PASS [4]: 1D 6-metric histograms (all/selected scopes) + 2D Max Scale x Opacity heatmap');
  }

  // =========================================================================
  // 5. 4D Time Scope Filtering (FTC1 Temporal Support + Multi-Frame GSSEQ Window)
  // =========================================================================
  {
    const ftcSoa = {
      count: 4,
      timeCenter: new Float32Array([0.1, 0.5, 0.9, 0.9]),
      timeSigma:  new Float32Array([0.02, 0.05, 0.02, 0.02]),
      timeGate:   new Float32Array([0.0, 0.0, 0.0, 0.9]), // index 3 is static (gate >= 0.5)
    };
    const mask = stateMod.buildFtcTimeMask(ftcSoa, { mode: 'window', tStart: 0.4, tEnd: 0.6 });
    assert.deepEqual([...mask], [0, 1, 0, 1]);

    const buf = new stateMod.SplatStateBuffer(4);
    buf.applySelection(() => true, 'set', mask);
    assert.equal(buf.selected, 2);
    buf.deleteSelected(mask);
    assert.equal(buf.data[0] & stateMod.SPLAT_DELETED, 0);
    assert.equal(buf.data[1] & stateMod.SPLAT_DELETED, stateMod.SPLAT_DELETED);
    assert.equal(buf.data[2] & stateMod.SPLAT_DELETED, 0);
    assert.equal(buf.data[3] & stateMod.SPLAT_DELETED, stateMod.SPLAT_DELETED);

    // Multi-frame GSSEQ time scope
    const store = new stateMod.CleanupSessionStore();
    store.reset(10, 0.4);
    store.setTimeScope({ mode: 'window', startFrame: 2, endFrame: 5 });
    assert.equal(store.isFrameInScope(1), false);
    assert.equal(store.isFrameInScope(2), true);
    assert.equal(store.isFrameInScope(5), true);
    assert.equal(store.isFrameInScope(6), false);
    assert.deepEqual(store.getTargetFrameRange(10), [2, 5]);
    console.log('PASS [5]: 4D Time Scope filtering for FTC1 temporal windows & multi-frame GSSEQ');
  }

  // =========================================================================
  // 6. Pure-Web Clean Export Round-Trip Verification (.ply / .gsseq v1,v2,v4 / real .ftc)
  // =========================================================================
  {
    const counts = [600, 500, 400];
    const clouds = counts.map((n, idx) => makeSyntheticCloud(n, { withFloaters: true, phase: idx * 0.5 }));
    const delMasks = counts.map(n => {
      const m = new Uint8Array(n);
      // Delete last 20% of each frame
      for (let i = Math.floor(n * 0.8); i < n; i++) m[i] = stateMod.SPLAT_DELETED;
      return m;
    });
    const expectedKept = counts.map(n => Math.floor(n * 0.8)); // [480, 400, 320]

    // 6a. Single-frame .ply Clean Export
    const rawPly = buildPlyFrame(clouds[0]);
    const cleanPly = exportMod.cleanExportPlyBytes(rawPly, delMasks[0]);
    assert.equal(cleanPly.inPoints, 600);
    assert.equal(cleanPly.outPoints, 480);
    assert.equal(cleanPly.deletedPoints, 120);
    const rePly = adapterMod.extractPlySoa(cleanPly.bytes);
    assert.equal(rePly.count, 480);

    // 6b. Multi-frame .gsseq v1 (PLY), v2 (SOG2), v4 (4DV1)
    const gsseqCases = [
      { ver: 1, codec: 'ply', bufs: clouds.map(buildPlyFrame) },
      { ver: 2, codec: 'sog-quantized', bufs: clouds.map(buildSog2Frame) },
      { ver: 4, codec: 'chunk-4dv', bufs: clouds.map(build4dv1Frame) },
    ];
    for (const tc of gsseqCases) {
      const rawGsseq = packGsseq(tc.ver, tc.codec, tc.bufs, counts);
      const inFile = makeFakeFile(rawGsseq, `in_v${tc.ver}.gsseq`);
      const seq = await gsseqSrc.inspectGsseqFile(inFile);
      const res = await exportMod.cleanExportInBrowser({
        seq,
        getFrameState: idx => delMasks[idx],
        fileName: `cleaned_v${tc.ver}.gsseq`,
        triggerDownload: false,
      });
      assert.equal(res.ok, true);
      assert.equal(res.sourceTotalPoints, 1500);
      assert.equal(res.cleanedTotalPoints, 1200);
      assert.equal(res.deletedTotalPoints, 300);
      const reSeq = await gsseqSrc.inspectGsseqFile(res.previewFile);
      assert.equal(reSeq.version, tc.ver);
      assert.equal(reSeq.codec, tc.codec);
      assert.deepEqual(reSeq.frames.map(f => f.points), expectedKept);
      // Verify first frame decodes cleanly back to SoA with exact kept count
      const f0Buf = await res.previewFile.slice(reSeq.frames[0].offset, reSeq.frames[0].offset + reSeq.frames[0].byteLength).arrayBuffer();
      const f0Soa = adapterMod.extractFrameSoa(reSeq.codec, f0Buf);
      assert.equal(f0Soa.count, expectedKept[0]);
    }

    // 6c. Real .ply sample from workspace
    const realPlyPath = path.join(root, 'ar/content/objects/shiba/Shiba.ply');
    if (fs.existsSync(realPlyPath)) {
      const realPlyBytes = new Uint8Array(fs.readFileSync(realPlyPath));
      const realSoa = adapterMod.extractPlySoa(realPlyBytes);
      const delCount = Math.min(500, Math.floor(realSoa.count * 0.1));
      const realMask = new Uint8Array(realSoa.count);
      for (let i = 0; i < delCount; i++) realMask[i] = stateMod.SPLAT_DELETED;
      const cleanedRealPly = exportMod.cleanExportPlyBytes(realPlyBytes, realMask);
      assert.equal(cleanedRealPly.outPoints, realSoa.count - delCount);
      assert.equal(adapterMod.extractPlySoa(cleanedRealPly.bytes).count, realSoa.count - delCount);
    }

    // 6d. Real multi-segment 4D .ftc file (ar/content/id01/model.ftc, with main-checkout fallback for slimmed worktrees)
    const ftcCandidates = [
      path.join(root, 'ar/content/id01/model.ftc'),
      'D:/Projects/i3DV/4D-Editing-Results/ar/content/id01/model.ftc',
    ];
    const realFtcPath = ftcCandidates.find(p => fs.existsSync(p));
    assert.ok(realFtcPath, 'Expected real FTC1 sample at ar/content/id01/model.ftc');
    const ftcRaw = new Uint8Array(fs.readFileSync(realFtcPath));
    const origSeq = ftcCore.inspectFtcSequence(ftcRaw.buffer.slice(ftcRaw.byteOffset, ftcRaw.byteOffset + ftcRaw.byteLength));
    assert.ok(origSeq && origSeq.segments.length >= 2);
    const seg0Slice = ftcRaw.subarray(origSeq.segments[0].byteStart, origSeq.segments[0].byteEnd);
    const seg0Soa = await adapterMod.extractFtcSegmentSoa(seg0Slice, async b => new Uint8Array(zlib.gunzipSync(b)));
    assert.ok(seg0Soa.count > 1000);
    // Delete 250 splats in segment 0 only (leave other segments untouched for fast verbatim copy)
    const seg0Mask = new Uint8Array(seg0Soa.count);
    for (let i = 0; i < 250; i++) seg0Mask[i] = stateMod.SPLAT_DELETED;
    const cleanFtc = await exportMod.cleanExportFtcBytes(
      ftcRaw,
      segIdx => (segIdx === 0 ? seg0Mask : null),
      {
        gzipFn: async b => new Uint8Array(zlib.gzipSync(b, { level: 1 })),
        gunzipFn: async b => new Uint8Array(zlib.gunzipSync(b)),
      }
    );
    assert.equal(cleanFtc.deletedPoints, 250);
    assert.equal(cleanFtc.outPoints, cleanFtc.inPoints - 250);
    // Validate exported FTC1 passes official inspectFtcSequence + inspectLocalFtc!
    const cleanAb = cleanFtc.bytes.buffer.slice(cleanFtc.bytes.byteOffset, cleanFtc.bytes.byteOffset + cleanFtc.bytes.byteLength);
    const reFtcSeq = ftcCore.inspectFtcSequence(cleanAb);
    assert.equal(reFtcSeq.segments.length, origSeq.segments.length);
    const reFtcFile = makeFakeFile(cleanFtc.bytes, 'cleaned.ftc');
    const reLocalMeta = await ftcCore.inspectLocalFtc(reFtcFile);
    assert.equal(reLocalMeta.totalPoints, cleanFtc.outPoints);
    const reSeg0 = await adapterMod.extractFtcSegmentSoa(
      cleanFtc.bytes.subarray(reFtcSeq.segments[0].byteStart, reFtcSeq.segments[0].byteEnd),
      async b => new Uint8Array(zlib.gunzipSync(b))
    );
    assert.equal(reSeg0.count, seg0Soa.count - 250);

    console.log(`PASS [6]: Pure-Web Clean Export round-trip (.ply, .gsseq v1/v2/v4, real FTC1 ${seg0Soa.count} -> ${reSeg0.count})`);
  }

  // =========================================================================
  // 7. 400,000-Splat Performance Benchmark (Selection / Delete / Undo / 3D Box / 2D Heatmap)
  // =========================================================================
  {
    const N = 400000;
    const pos = new Float32Array(N * 3);
    const scale = new Float32Array(N * 3);
    const rgb = new Float32Array(N * 3);
    const alpha = new Float32Array(N);
    for (let i = 0, p3 = 0; i < N; i++, p3 += 3) {
      pos[p3] = ((i % 200) - 100) * 0.01;
      pos[p3 + 1] = ((i % 150) / 150) * 1.6;
      pos[p3 + 2] = (((i / 200) % 200) - 100) * 0.01;
      scale[p3] = 0.008; scale[p3 + 1] = 0.006; scale[p3 + 2] = 0.004;
      rgb[p3] = 0.5; rgb[p3 + 1] = 0.5; rgb[p3 + 2] = 0.5;
      alpha[i] = 0.1 + 0.8 * ((i % 10) / 9);
    }
    const soa = adapterMod.createSoaEnvelope({ codec: 'ply', count: N, pos, scale, rgb, alpha });
    const store = new stateMod.CleanupSessionStore();
    store.reset(1, 1);
    const buf = store.ensureFrame(0, N);

    const tBox0 = performance.now();
    const boxMask = selMod.selectByVolumeMask(pos, N, { type: 'box', center: [0, 0.8, 0], size: [1.0, 1.0, 1.0], radius: 0.8, rotationDeg: [0, 15, 0] });
    const boxMs = performance.now() - tBox0;

    const tSel0 = performance.now();
    const diffSel = buf.applySelection(boxMask, 'set');
    store.commitFrameDiff('400k-select', 0, diffSel);
    const selMs = performance.now() - tSel0;

    const tDel0 = performance.now();
    const diffDel = buf.deleteSelected();
    store.commitFrameDiff('400k-delete', 0, diffDel);
    const delMs = performance.now() - tDel0;

    const tUndo0 = performance.now();
    store.undo();
    const undoMs = performance.now() - tUndo0;

    const tHm0 = performance.now();
    const hm = dataMod.compute2DScaleOpacityHeatmap(soa, buf.data, { binsX: 64, binsY: 48 });
    const hmMs = performance.now() - tHm0;

    assert.equal(hm.totalCount, N);
    assert.ok(boxMs < 100 && selMs < 100 && delMs < 100 && undoMs < 50 && hmMs < 150,
      `400k perf exceeded threshold: box=${boxMs.toFixed(1)}ms sel=${selMs.toFixed(1)}ms del=${delMs.toFixed(1)}ms undo=${undoMs.toFixed(1)}ms hm=${hmMs.toFixed(1)}ms`);
    console.log(`PASS [7]: 400k-splat perf -> 3D Box=${boxMs.toFixed(2)}ms, applySelection=${selMs.toFixed(2)}ms, delete=${delMs.toFixed(2)}ms, undo=${undoMs.toFixed(2)}ms, 2D heatmap=${hmMs.toFixed(2)}ms`);

    // 400k SpatialHashGrid build + localized floater Flood Fill benchmark
    // Place a 500-splat detached floating cluster at x=5.0 so Flood Fill grows cleanly over a realistic floater island
    for (let k = 0; k < 500; k++) {
      const idx = N - 500 + k;
      const p3 = idx * 3;
      pos[p3] = 5.0 + (k % 10) * 0.015;
      pos[p3 + 1] = 1.0 + Math.floor(k / 50) * 0.015;
      pos[p3 + 2] = (Math.floor(k / 10) % 5) * 0.015;
      rgb[p3] = 0.85; rgb[p3 + 1] = 0.85; rgb[p3 + 2] = 0.85;
      alpha[idx] = 0.2;
    }
    const ff400k = wandMod.floodFillFromSeed(soa, null, N - 500, {
      radius: 0.03,
      useColorTolerance: true,
      colorTolerance: 20,
      useOpacityTolerance: true,
      opacityTolerance: 0.2,
    });
    assert.equal(ff400k.count, 500);
    assert.ok(ff400k.elapsedMs < 250, `400k Flood Fill too slow: ${ff400k.elapsedMs.toFixed(1)}ms`);
    console.log(`PASS [7b]: 400k SpatialHashGrid build=${ff400k.gridBuildMs.toFixed(2)}ms + 500-pt floater Flood Fill total=${ff400k.elapsedMs.toFixed(2)}ms`);
  }

  // =========================================================================
  // 8. Phase 2: 3D Flood Fill Magic Wand, Joint Tolerances, Lock/Time Guards & Isolated Islands
  // =========================================================================
  {
    // Build 3 spatial clusters:
    //   - Main subject cluster A (0..199): 200 dense red opaque points around origin
    //   - Floating fog island B (200..229): 30 gray semi-transparent points at x=2.0 (with 5 blue outliers at 225..229)
    //   - Tiny stray speck island C (230..239): 10 points at x=-2.0
    const N = 240;
    const pos = new Float32Array(N * 3);
    const scale = new Float32Array(N * 3);
    const rgb = new Float32Array(N * 3);
    const alpha = new Float32Array(N);
    for (let i = 0; i < N; i++) {
      const p3 = i * 3;
      scale[p3] = scale[p3 + 1] = scale[p3 + 2] = 0.01;
      if (i < 200) {
        pos[p3] = (i % 10) * 0.02;
        pos[p3 + 1] = Math.floor(i / 20) * 0.02;
        pos[p3 + 2] = (Math.floor(i / 10) % 2) * 0.02;
        rgb[p3] = 0.85; rgb[p3 + 1] = 0.15; rgb[p3 + 2] = 0.15;
        alpha[i] = 0.9;
      } else if (i < 230) {
        const k = i - 200;
        pos[p3] = 2.0 + (k % 6) * 0.02;
        pos[p3 + 1] = Math.floor(k / 6) * 0.02;
        pos[p3 + 2] = 0;
        if (i < 225) {
          rgb[p3] = 0.75; rgb[p3 + 1] = 0.75; rgb[p3 + 2] = 0.75;
          alpha[i] = 0.22;
        } else {
          // Different color (vivid blue) & opaque
          rgb[p3] = 0.05; rgb[p3 + 1] = 0.15; rgb[p3 + 2] = 0.95;
          alpha[i] = 0.92;
        }
      } else {
        const k = i - 230;
        pos[p3] = -2.0 + k * 0.015;
        pos[p3 + 1] = 0.5;
        pos[p3 + 2] = 0;
        rgb[p3] = 0.75; rgb[p3 + 1] = 0.75; rgb[p3 + 2] = 0.75;
        alpha[i] = 0.2;
      }
    }
    const soa = adapterMod.createSoaEnvelope({ codec: 'ply', count: N, pos, scale, rgb, alpha });
    const state = new stateMod.SplatStateBuffer(N);

    // 8a. Spatial-only Flood Fill from island B seed 200 -> grabs all 30 pts of island B, 0 from A or C
    const ffSpatial = wandMod.floodFillFromSeed(soa, state.data, 200, {
      radius: 0.035, useColorTolerance: false, useOpacityTolerance: false,
    });
    assert.equal(ffSpatial.count, 30);

    // 8b. Joint Color + Opacity Flood Fill from seed 200 -> grabs only the 25 gray low-alpha pts, excludes the 5 blue opaque pts
    const ffJoint = wandMod.floodFillFromSeed(soa, state.data, 200, {
      radius: 0.035, useColorTolerance: true, colorTolerance: 20, useOpacityTolerance: true, opacityTolerance: 0.2,
    });
    assert.equal(ffJoint.count, 25);

    // 8c. LOCKED protection & 4D Time Scope gating in Flood Fill
    state.data[201] = stateMod.SPLAT_LOCKED;
    state.data[202] = stateMod.SPLAT_DELETED;
    const timeMask = new Uint8Array(N).fill(1);
    timeMask[203] = 0; // outside active 4D time window
    const ffGuarded = wandMod.floodFillFromSeed(soa, state.data, 200, {
      radius: 0.05, useColorTolerance: true, colorTolerance: 20, useOpacityTolerance: true, opacityTolerance: 0.2, timeMask,
    });
    assert.equal(ffGuarded.count, 22);
    assert.ok(!ffGuarded.indices.includes(201));
    assert.ok(!ffGuarded.indices.includes(202));
    assert.ok(!ffGuarded.indices.includes(203));

    // 8d. One-Click Isolated Floating Island Detection (maxIslandSize=40)
    const cleanState = new stateMod.SplatStateBuffer(N);
    const islands = wandMod.findIsolatedIslands(soa, cleanState.data, { radius: 0.04, maxIslandSize: 40 });
    assert.equal(islands.mainComponentSize, 200);
    assert.equal(islands.islandCount, 2);
    assert.equal(islands.totalIslandsPoints, 40); // 30 (island B) + 10 (island C)
    assert.equal(islands.indices.length, 40);
    for (const idx of islands.indices) assert.ok(idx >= 200, 'Main subject cluster A must never be selected as island');

    console.log('PASS [8]: 3D Flood Fill Magic Wand (spatial/color/opacity, Lock/Time guards) & Isolated Island Detection');
  }

  // =========================================================================
  // 9. Phase 2: Color-Tolerance Eyedropper (CIE Lab Delta-E / RGB) + Lock Protection + Undo/Redo
  // =========================================================================
  {
    // Verify CIE Lab conversion sanity
    const whiteLab = eyeMod.rgbToLab(1, 1, 1);
    const blackLab = eyeMod.rgbToLab(0, 0, 0);
    assert.ok(Math.abs(whiteLab[0] - 100) < 0.2);
    assert.ok(Math.abs(blackLab[0] - 0) < 0.2);
    assert.ok(eyeMod.deltaE76(whiteLab, blackLab) > 99);

    // 60 points:
    //   0..29: Subject points (same gray color as fog, locked!)
    //   30..44: Same-color semi-transparent outer fog (15 pts, alpha=0.25, scale=0.05)
    //   45..59: Different vivid green points (15 pts, alpha=0.9)
    const N = 60;
    const pos = new Float32Array(N * 3);
    const scale = new Float32Array(N * 3);
    const rgb = new Float32Array(N * 3);
    const alpha = new Float32Array(N);
    for (let i = 0; i < N; i++) {
      const p3 = i * 3;
      if (i < 30) {
        pos[p3] = 0; pos[p3 + 1] = 0.5; pos[p3 + 2] = 0;
        scale[p3] = scale[p3 + 1] = scale[p3 + 2] = 0.01;
        rgb[p3] = 0.72; rgb[p3 + 1] = 0.70; rgb[p3 + 2] = 0.68;
        alpha[i] = 0.85;
      } else if (i < 45) {
        pos[p3] = 2.0; pos[p3 + 1] = 0.5; pos[p3 + 2] = 0;
        scale[p3] = scale[p3 + 1] = scale[p3 + 2] = 0.05;
        rgb[p3] = 0.73; rgb[p3 + 1] = 0.70; rgb[p3 + 2] = 0.69;
        alpha[i] = 0.25;
      } else {
        pos[p3] = 2.0; pos[p3 + 1] = 1.0; pos[p3 + 2] = 0;
        scale[p3] = scale[p3 + 1] = scale[p3 + 2] = 0.01;
        rgb[p3] = 0.10; rgb[p3 + 1] = 0.85; rgb[p3 + 2] = 0.20;
        alpha[i] = 0.90;
      }
    }
    const soa = adapterMod.createSoaEnvelope({ codec: 'ply', count: N, pos, scale, rgb, alpha });
    const store = new stateMod.CleanupSessionStore();
    store.reset(1, 1);
    const buf = store.ensureFrame(0, N);

    // Lock subject [0..29]
    store.commitFrameDiff('sel-subj', 0, buf.applySelection(i => i < 30, 'set'));
    store.commitFrameDiff('lock-subj', 0, buf.lockSelected());
    assert.equal(buf.locked, 30);

    // Eyedropper sample seed 30 (outer fog) -> Lab tolerance 15 -> must hit ONLY [30..44] (15 pts), 0 subject pts!
    const seed = eyeMod.sampleSplatAttributes(soa, 30);
    assert.equal(seed.index, 30);
    const resLab = eyeMod.selectByEyedropper(soa, buf.data, seed, { colorSpace: 'lab', tolerance: 15 });
    assert.equal(resLab.count, 15);
    for (const idx of resLab.indices) assert.ok(idx >= 30 && idx < 45);

    // Apply selection + delete -> subject stays 100% locked & intact -> Undo restores byte-for-byte
    const snapBefore = buf.data.slice();
    store.commitFrameDiff('eye-sel', 0, buf.applySelection(resLab.indices, 'set'));
    store.commitFrameDiff('eye-del', 0, buf.deleteSelected());
    assert.equal(buf.deleted, 15);
    assert.equal(buf.locked, 30);
    for (let i = 0; i < 30; i++) assert.equal(buf.data[i], stateMod.SPLAT_LOCKED);

    store.undo();
    store.undo();
    assert.deepEqual(buf.data, snapBefore);

    // Also test RGB mode + maxOpacity + minMaxScale + outside-volume
    const unlocked = new Uint8Array(N);
    const box = { type: 'box', visible: true, center: [0, 0.5, 0], size: [1, 1, 1], radius: 0.5, rotationDeg: [0, 0, 0] };
    const resCombo = eyeMod.selectByEyedropper(soa, unlocked, seed, {
      colorSpace: 'rgb',
      tolerance: 0.12,
      useMaxOpacity: true,
      maxOpacity: 0.4,
      useMinScale: true,
      minMaxScale: 0.03,
      spatialScope: 'outside-volume',
      volume: box,
    });
    assert.equal(resCombo.count, 15);
    console.log('PASS [9]: Eyedropper (CIE Lab / RGB + opacity/scale/volume constraints + Lock immunity + Undo)');
  }

  // =========================================================================
  // 10. Phase 2: CPU Ray Picker Fallback (Front-most Depth & Hidden/Deleted Skip)
  // =========================================================================
  {
    const view = glMod.lookAt([0, 0, 4], [0, 0, 0]);
    const proj = glMod.perspective(1.0, 45);
    const mvp = glMod.multiply(proj, view);
    // Two splats aligned along center ray: idx 0 at z=0 (closer), idx 1 at z=-1 (farther)
    const pos = new Float32Array([0, 0, 0, 0, 0, -1]);
    const scale = new Float32Array([0.05, 0.05, 0.05, 0.05, 0.05, 0.05]);
    const alpha = new Float32Array([0.9, 0.9]);
    const st = new Uint8Array([0, 0]);

    assert.equal(wandMod.pickSplatByRayCpu(pos, scale, alpha, st, 2, mvp, 400, 400, 200, 200), 0);
    // Delete front splat 0 -> picker must now skip 0 and hit back splat 1!
    st[0] = stateMod.SPLAT_DELETED;
    assert.equal(wandMod.pickSplatByRayCpu(pos, scale, alpha, st, 2, mvp, 400, 400, 200, 200), 1);
    // Background click misses both
    assert.equal(wandMod.pickSplatByRayCpu(pos, scale, alpha, st, 2, mvp, 400, 400, 10, 10), -1);
    console.log('PASS [10]: CPU ray picker fallback (depth priority + DELETED skip + background miss)');
  }

  console.log('ALL UNIT TESTS PASSED: test-gs-cleanup-workbench.cjs');
}

run().catch(err => {
  console.error(err);
  process.exitCode = 1;
});

'use strict';

/**
 * Browser Web Worker for live Clean-Room Mass-Preserved Moment-Matching Merging
 * in the GSSEQ Asset Viewer.
 *
 * Uses the exact same `moment-merge-core.js` engine as `tools/converters/merge-gaussians.cjs`
 * and outputs float-texture slots compatible with `ARGaussianRenderer.uploadStaticSlot`.
 */

importScripts('./moment-merge-core.js');

const TEX_WIDTH = 1024;
const SH_DC = 0.28209479177387814;
const SH_BAND_COEFFS = [0, 3, 8, 15];
const SOG2_MAGIC = 0x32474F53;
const CHUNK4DV_MAGIC = 0x31564434;
const INV_SQRT2 = Math.SQRT1_2;
const SQRT2 = Math.SQRT2;
const HALF_PI = Math.PI * 0.5;
const MIN_VISIBLE_ALPHA = 1 / 255;
const CELL_ROW = 18;
const CELL_LAYER = CELL_ROW * CELL_ROW;
const SPLAT_DELETED = 8;

function countDeletedFlags(deletedState, count) {
  if (!deletedState) return 0;
  const len = Math.min(count, deletedState.length);
  let del = 0;
  for (let i = 0; i < len; i++) {
    if (deletedState[i] & SPLAT_DELETED) del++;
  }
  return del;
}

const PLY_TYPES = {
  char: [1, 'getInt8'], int8: [1, 'getInt8'],
  uchar: [1, 'getUint8'], uint8: [1, 'getUint8'],
  short: [2, 'getInt16'], int16: [2, 'getInt16'],
  ushort: [2, 'getUint16'], uint16: [2, 'getUint16'],
  int: [4, 'getInt32'], int32: [4, 'getInt32'],
  uint: [4, 'getUint32'], uint32: [4, 'getUint32'],
  float: [4, 'getFloat32'], float32: [4, 'getFloat32'],
  double: [8, 'getFloat64'], float64: [8, 'getFloat64'],
};

const cachedSortData = new Map();
const sortScratch = {};

function sortDepths(ids, positions, count, cameraBack, scratch) {
  if (count <= 0) return new Uint32Array(0);
  const nbx = -(cameraBack?.[0] ?? 0);
  const nby = -(cameraBack?.[1] ?? 0);
  const nbz = -(cameraBack?.[2] ?? 1);
  if (!scratch.depths || scratch.depths.length < count) {
    scratch.depths = new Float32Array(count);
    scratch.buckets = new Uint16Array(count);
  }
  const hist = scratch.hist || (scratch.hist = new Uint32Array(4096));
  const depths = scratch.depths;
  const buckets = scratch.buckets;
  let minD = Infinity, maxD = -Infinity;
  for (let j = 0, p3 = 0; j < count; j++, p3 += 3) {
    const d = nbx * positions[p3] + nby * positions[p3 + 1] + nbz * positions[p3 + 2];
    depths[j] = d;
    if (d < minD) minD = d;
    if (d > maxD) maxD = d;
  }
  const range = maxD - minD;
  if (!(range > 1e-6)) return ids.slice(0, count);
  const scale = 4095 / range;
  hist.fill(0);
  for (let j = 0; j < count; j++) {
    let b = ((depths[j] - minD) * scale) | 0;
    if (b < 0) b = 0; else if (b > 4095) b = 4095;
    buckets[j] = b;
    hist[b]++;
  }
  let sum = 0;
  for (let b = 4095; b >= 0; b--) {
    const n = hist[b];
    hist[b] = sum;
    sum += n;
  }
  const order = new Uint32Array(count);
  for (let j = 0; j < count; j++) {
    order[hist[buckets[j]]++] = ids[j];
  }
  return order;
}

function sigmoid(x) {
  if (x >= 0) return 1 / (1 + Math.exp(-x));
  const e = Math.exp(x);
  return e / (1 + e);
}

function decodeSogQuat(qm0, qm1, qm2, qm3, quatEncoding, out, off) {
  if (quatEncoding === 0) {
    const ax0 = (qm0 - 128) / 127;
    const ax1 = (qm1 - 128) / 127;
    const ax2 = (qm2 - 128) / 127;
    const d = Math.hypot(ax0, ax1, ax2);
    const n = d * HALF_PI;
    const k = d > 1e-6 ? Math.sin(n) / d : HALF_PI;
    const w = Math.cos(n), x = ax0 * k, y = ax1 * k, z = ax2 * k;
    const inv = 1 / (Math.hypot(w, x, y, z) || 1);
    out[off] = w * inv; out[off + 1] = x * inv; out[off + 2] = y * inv; out[off + 3] = z * inv;
    return;
  }
  const t0 = (qm0 / 255 - 0.5) * SQRT2;
  const t1 = (qm1 / 255 - 0.5) * SQRT2;
  const t2 = (qm2 / 255 - 0.5) * SQRT2;
  const d = Math.sqrt(Math.max(0, 1 - (t0 * t0 + t1 * t1 + t2 * t2)));
  const m = qm3 - 252;
  let w, x, y, z;
  if (m === 0) { w = d; x = t0; y = t1; z = t2; }
  else if (m === 1) { w = t0; x = d; y = t1; z = t2; }
  else if (m === 2) { w = t0; x = t1; y = d; z = t2; }
  else { w = t0; x = t1; y = t2; z = d; }
  const inv = 1 / (Math.hypot(w, x, y, z) || 1);
  out[off] = w * inv; out[off + 1] = x * inv; out[off + 2] = y * inv; out[off + 3] = z * inv;
}

function sogCell(labels, p4) {
  return 1 + (labels[p4] >>> 12) + CELL_ROW * (1 + (labels[p4 + 1] >>> 12)) +
    CELL_LAYER * (1 + (labels[p4 + 2] >>> 12));
}

function occupiedSogCells(count, meansLabel, sh0, lut, deletedState = null) {
  const totalCells = CELL_LAYER * CELL_ROW;
  const sizes = new Uint32Array(totalCells);
  const solid = new Uint8Array(totalCells);
  const keep = new Uint8Array(totalCells);
  let visible = 0;
  for (let idx = 0, i = 0; idx < count; idx++, i += 4) {
    if (deletedState && (deletedState[idx] & SPLAT_DELETED)) continue;
    const alpha = lut[sh0[i + 3] * 4 + 3];
    if (!(alpha >= MIN_VISIBLE_ALPHA)) continue;
    const cell = sogCell(meansLabel, i);
    sizes[cell]++;
    visible++;
    if (alpha < 0.15 || solid[cell] >= 12 || ++solid[cell] < 12) continue;
    for (let z = -CELL_LAYER; z <= CELL_LAYER; z += CELL_LAYER) {
      for (let y = -CELL_ROW; y <= CELL_ROW; y += CELL_ROW) {
        const k = cell + z + y;
        keep[k - 1] = keep[k] = keep[k + 1] = 1;
      }
    }
  }
  let rejected = 0;
  for (let i = 0; i < sizes.length; i++) if (!keep[i]) rejected += sizes[i];
  return rejected > 0 && rejected <= visible * 0.005 ? keep : null;
}

function decodePlyBuffer(buffer, deletedState = null) {
  const bytes = new Uint8Array(buffer, 0, Math.min(buffer.byteLength, 16384));
  let scan = '';
  for (let i = 0; i < bytes.length; i++) scan += String.fromCharCode(bytes[i]);
  const endMatch = /^end_header\r?\n/m.exec(scan);
  if (!endMatch) throw new Error('PLY 帧头无效');
  const dataStart = endMatch.index + endMatch[0].length;
  const headerText = scan.slice(0, endMatch.index);
  const antialiased = /^comment\s+antialiased\s+1\b/mi.test(headerText);
  const lines = headerText.split(/\r?\n/);
  let count = 0, inVertex = false, offset = 0;
  const props = new Map();
  for (const line of lines) {
    const t = line.trim();
    if (t.startsWith('element ')) {
      const parts = t.split(/\s+/);
      inVertex = parts[1] === 'vertex';
      if (inVertex) count = Number(parts[2]);
    } else if (inVertex && t.startsWith('property ')) {
      const parts = t.split(/\s+/);
      const spec = PLY_TYPES[parts[1]];
      if (!spec) throw new Error('不支持的 PLY 属性类型: ' + parts[1]);
      props.set(parts[2], { offset, fn: spec[1] });
      offset += spec[0];
    }
  }
  const stride = offset;
  const view = new DataView(buffer);
  const read = (row, p) => p.fn.includes('8') ? view[p.fn](row + p.offset) : view[p.fn](row + p.offset, true);
  const px = props.get('x'), py = props.get('y'), pz = props.get('z');
  const ps0 = props.get('scale_0'), ps1 = props.get('scale_1'), ps2 = props.get('scale_2');
  const pop = props.get('opacity');
  const pdc0 = props.get('f_dc_0'), pdc1 = props.get('f_dc_1'), pdc2 = props.get('f_dc_2');
  const pr0 = props.get('rot_0'), pr1 = props.get('rot_1'), pr2 = props.get('rot_2'), pr3 = props.get('rot_3');
  const shRest = [];
  for (let k = 0; k < 45; k++) {
    const p = props.get('f_rest_' + k);
    if (!p) break;
    shRest.push(p);
  }
  const shDim = [0, 9, 24, 45].includes(shRest.length) ? shRest.length : 0;
  const shCoeffs = shDim / 3;

  const deletedCount = countDeletedFlags(deletedState, count);
  const outCount = count - deletedCount;
  const pos = new Float32Array(outCount * 3);
  const logScale = new Float32Array(outCount * 3);
  const quat = new Float32Array(outCount * 4);
  const rgb = new Float32Array(outCount * 3);
  const alpha = new Float32Array(outCount);
  const shN = shDim > 0 ? new Float32Array(outCount * shDim) : null;

  let dst = 0;
  for (let i = 0; i < count; i++) {
    if (deletedCount > 0 && (deletedState[i] & SPLAT_DELETED)) continue;
    const row = dataStart + i * stride;
    const p3 = dst * 3, p4 = dst * 4;
    pos[p3] = read(row, px); pos[p3 + 1] = read(row, py); pos[p3 + 2] = read(row, pz);
    logScale[p3] = read(row, ps0); logScale[p3 + 1] = read(row, ps1); logScale[p3 + 2] = read(row, ps2);
    alpha[dst] = sigmoid(read(row, pop));
    rgb[p3] = pdc0 ? 0.5 + SH_DC * read(row, pdc0) : 0.5;
    rgb[p3 + 1] = pdc1 ? 0.5 + SH_DC * read(row, pdc1) : 0.5;
    rgb[p3 + 2] = pdc2 ? 0.5 + SH_DC * read(row, pdc2) : 0.5;
    if (pr0 && pr1 && pr2 && pr3) {
      quat[p4] = read(row, pr0); quat[p4 + 1] = read(row, pr1);
      quat[p4 + 2] = read(row, pr2); quat[p4 + 3] = read(row, pr3);
    } else {
      quat[p4] = 1;
    }
    if (shN) {
      const base = dst * shDim;
      for (let k = 0; k < shCoeffs; k++) {
        shN[base + k * 3] = read(row, shRest[k]);
        shN[base + k * 3 + 1] = read(row, shRest[shCoeffs + k]);
        shN[base + k * 3 + 2] = read(row, shRest[shCoeffs * 2 + k]);
      }
    }
    dst++;
  }
  return { count: outCount, origCount: count, deletedCount, pos, logScale, quat, rgb, alpha, shN, shDim, shCoeffs, antialiased };
}

function decodeSog2Buffer(buffer, filterIsolated, deletedState = null) {
  const view = new DataView(buffer);
  if (view.getUint32(0, true) !== SOG2_MAGIC) throw new Error('无效的 SOG2 帧');
  const count = view.getUint32(4, true);
  const shNCount = view.getUint32(8, true);
  const shBands = view.getUint8(12);
  const quatEncoding = view.getUint8(13);
  const flags = view.getUint8(14);
  const shCoeffs = SH_BAND_COEFFS[shBands] ?? 0;
  const hasShN = shCoeffs > 0 && shNCount > 0;
  const shDim = hasShN ? shCoeffs * 3 : 0;
  const rawShStride = hasShN ? Math.ceil(shDim / 4) : 0;
  const shRowBytes = rawShStride * 4;
  const min0 = view.getFloat32(16, true), min1 = view.getFloat32(20, true), min2 = view.getFloat32(24, true);
  const sp0 = view.getFloat32(28, true) - min0;
  const sp1 = view.getFloat32(32, true) - min1;
  const sp2 = view.getFloat32(36, true) - min2;
  const lut = new Float32Array(buffer, 48, 1024);

  let off = 48 + 4096;
  const meansLabel = new Uint16Array(buffer, off, count * 4); off += count * 8;
  const quatMeta = new Uint8Array(buffer, off, count * 4); off += count * 4;
  const scaleIdx = new Uint8Array(buffer, off, count * 4); off += count * 4;
  const sh0Idx = new Uint8Array(buffer, off, count * 4); off += count * 4;
  const shNCentroids = hasShN ? new Uint8Array(buffer, off, shNCount * shRowBytes) : null;

  const deletedCount = countDeletedFlags(deletedState, count);
  const outCount = count - deletedCount;
  const occupied = filterIsolated ? occupiedSogCells(count, meansLabel, sh0Idx, lut, deletedCount > 0 ? deletedState : null) : null;
  const pos = new Float32Array(outCount * 3);
  const scale = new Float32Array(outCount * 3);
  const quat = new Float32Array(outCount * 4);
  const rgb = new Float32Array(outCount * 3);
  const alpha = new Float32Array(outCount);
  const shN = hasShN ? new Float32Array(outCount * shDim) : null;
  const decAxis = (q, lo, sp) => {
    const v = lo + (q / 65535) * sp;
    return v >= 0 ? Math.expm1(v) : -Math.expm1(-v);
  };

  let dst = 0;
  for (let i = 0; i < count; i++) {
    if (deletedCount > 0 && (deletedState[i] & SPLAT_DELETED)) continue;
    const s4 = i * 4, p3 = dst * 3, p4 = dst * 4;
    pos[p3] = decAxis(meansLabel[s4], min0, sp0);
    pos[p3 + 1] = decAxis(meansLabel[s4 + 1], min1, sp1);
    pos[p3 + 2] = decAxis(meansLabel[s4 + 2], min2, sp2);
    scale[p3] = lut[scaleIdx[s4] * 4];
    scale[p3 + 1] = lut[scaleIdx[s4 + 1] * 4];
    scale[p3 + 2] = lut[scaleIdx[s4 + 2] * 4];
    rgb[p3] = lut[sh0Idx[s4] * 4 + 1];
    rgb[p3 + 1] = lut[sh0Idx[s4 + 1] * 4 + 1];
    rgb[p3 + 2] = lut[sh0Idx[s4 + 2] * 4 + 1];
    alpha[dst] = (!occupied || occupied[sogCell(meansLabel, s4)]) ? lut[sh0Idx[s4 + 3] * 4 + 3] : 0;
    decodeSogQuat(quatMeta[s4], quatMeta[s4 + 1], quatMeta[s4 + 2], quatMeta[s4 + 3], quatEncoding, quat, p4);
    if (shN) {
      const label = meansLabel[s4 + 3] + ((flags & 1) ? (quatMeta[s4 + 3] << 16) : 0);
      const srcBase = label * shRowBytes;
      const dstBase = dst * shDim;
      for (let d = 0; d < shDim; d++) {
        shN[dstBase + d] = lut[shNCentroids[srcBase + d] * 4 + 2];
      }
    }
    dst++;
  }
  return { count: outCount, origCount: count, deletedCount, pos, scale, quat, rgb, alpha, shN, shDim, shCoeffs, antialiased: (flags & 2) !== 0 };
}

function decode4dv1Buffer(buffer, deletedState = null) {
  const view = new DataView(buffer);
  if (view.getUint32(0, true) !== CHUNK4DV_MAGIC) throw new Error('无效的 4DV1 帧');
  const count = view.getUint32(4, true);
  const chunkCount = view.getUint32(8, true);
  const shBands = view.getUint8(12);
  const flags = view.getUint8(13);
  const shCoeffs = SH_BAND_COEFFS[shBands] ?? 0;
  const shDim = shCoeffs * 3;
  let off = 32;
  const chunks = new Float32Array(buffer, off, chunkCount * 20); off += chunkCount * 80;
  const packed = new Uint32Array(buffer, off, count * 4); off += count * 16;
  const rawSh = shDim > 0 ? new Uint8Array(buffer, off, count * shDim) : null;

  const deletedCount = countDeletedFlags(deletedState, count);
  const outCount = count - deletedCount;
  const pos = new Float32Array(outCount * 3);
  const logScale = new Float32Array(outCount * 3);
  const quat = new Float32Array(outCount * 4);
  const rgb = new Float32Array(outCount * 3);
  const alpha = new Float32Array(outCount);
  const shN = shDim > 0 ? new Float32Array(outCount * shDim) : null;

  let dst = 0;
  for (let i = 0; i < count; i++) {
    if (deletedCount > 0 && (deletedState[i] & SPLAT_DELETED)) continue;
    const c = (i >>> 8) * 20;
    const s4 = i * 4, p3 = dst * 3, p4 = dst * 4;
    const pw = packed[s4];
    pos[p3] = chunks[c] + (chunks[c + 3] - chunks[c]) * ((pw >>> 21) / 2047);
    pos[p3 + 1] = chunks[c + 1] + (chunks[c + 4] - chunks[c + 1]) * (((pw >>> 11) & 1023) / 1023);
    pos[p3 + 2] = chunks[c + 2] + (chunks[c + 5] - chunks[c + 2]) * ((pw & 2047) / 2047);

    const sw = packed[s4 + 2];
    logScale[p3] = chunks[c + 6] + (chunks[c + 9] - chunks[c + 6]) * ((sw >>> 21) / 2047);
    logScale[p3 + 1] = chunks[c + 7] + (chunks[c + 10] - chunks[c + 7]) * (((sw >>> 11) & 1023) / 1023);
    logScale[p3 + 2] = chunks[c + 8] + (chunks[c + 11] - chunks[c + 8]) * ((sw & 2047) / 2047);

    const rw = packed[s4 + 1];
    const kMax = rw >>> 30;
    const q0 = (((rw >>> 20) & 1023) / 1023 - 0.5) * 2 * INV_SQRT2;
    const q1 = (((rw >>> 10) & 1023) / 1023 - 0.5) * 2 * INV_SQRT2;
    const q2 = ((rw & 1023) / 1023 - 0.5) * 2 * INV_SQRT2;
    const m = Math.sqrt(Math.max(0, 1 - (q0 * q0 + q1 * q1 + q2 * q2)));
    if (kMax === 0) { quat[p4] = m; quat[p4 + 1] = q0; quat[p4 + 2] = q1; quat[p4 + 3] = q2; }
    else if (kMax === 1) { quat[p4] = q0; quat[p4 + 1] = m; quat[p4 + 2] = q1; quat[p4 + 3] = q2; }
    else if (kMax === 2) { quat[p4] = q0; quat[p4 + 1] = q1; quat[p4 + 2] = m; quat[p4 + 3] = q2; }
    else { quat[p4] = q0; quat[p4 + 1] = q1; quat[p4 + 2] = q2; quat[p4 + 3] = m; }

    const cw = packed[s4 + 3];
    rgb[p3] = chunks[c + 12] + (chunks[c + 15] - chunks[c + 12]) * ((cw >>> 24) / 255);
    rgb[p3 + 1] = chunks[c + 13] + (chunks[c + 16] - chunks[c + 13]) * (((cw >>> 16) & 255) / 255);
    rgb[p3 + 2] = chunks[c + 14] + (chunks[c + 17] - chunks[c + 14]) * (((cw >>> 8) & 255) / 255);
    alpha[dst] = (cw & 255) / 255;

    if (shN) {
      const shLo = chunks[c + 18];
      const shSc = (chunks[c + 19] - shLo) / 255;
      const srcBase = i * shDim, dstBase = dst * shDim;
      for (let k = 0; k < shDim; k++) shN[dstBase + k] = shLo + rawSh[srcBase + k] * shSc;
    }
    dst++;
  }
  return { count: outCount, origCount: count, deletedCount, pos, logScale, quat, rgb, alpha, shN, shDim, shCoeffs, antialiased: (flags & 2) !== 0 };
}

self.onmessage = ({ data }) => {
  try {
    if (data.type === 'merge') {
      const { requestId, slotKey, codec, buffer, maxPoints, filterIsolated, deletedState, cameraBack, mergeOpts } = data;
      let decoded;
      if (codec === 'chunk-4dv') decoded = decode4dv1Buffer(buffer, deletedState || null);
      else if (codec === 'sog-quantized') decoded = decodeSog2Buffer(buffer, Boolean(filterIsolated), deletedState || null);
      else decoded = decodePlyBuffer(buffer, deletedState || null);

      if (decoded.count <= 0) {
        throw new Error('清理后剩余 0 个点，无法合并预览');
      }

      const merged = self.MomentMergeCore.mergeGaussiansToBudget({
        ...decoded,
        maxPoints,
        filterIsolated: Boolean(filterIsolated),
        ...(mergeOpts || {}),
      });
      merged.stats = {
        ...merged.stats,
        inputCount: decoded.origCount ?? decoded.count,
        cleanedCount: decoded.count,
        deletedCount: decoded.deletedCount ?? 0,
      };

      const M = merged.count;
      const rows = Math.max(1, Math.ceil(M / TEX_WIDTH));
      const texels = rows * TEX_WIDTH;
      const posOpa = new Float32Array(texels * 4);
      const quat = new Float32Array(texels * 4);
      const scaleSigma = new Float32Array(texels * 4);
      const colorCenter = new Float32Array(texels * 4);
      const shCoeffs = decoded.shCoeffs || 0;
      const shDim = decoded.shDim || 0;
      const shStride = shCoeffs > 0 ? Math.ceil(shDim / 4) : 1;
      const shRows = shCoeffs > 0 ? Math.max(1, Math.ceil((M * shStride) / TEX_WIDTH)) : 1;
      const shData = shCoeffs > 0 ? new Float32Array(shRows * TEX_WIDTH * 4) : new Float32Array(4);

      const visibleIds = new Uint32Array(M);
      const sortPositions = new Float32Array(M * 3);

      for (let i = 0; i < M; i++) {
        const p3 = i * 3, p4 = i * 4;
        posOpa[p4] = merged.pos[p3];
        posOpa[p4 + 1] = merged.pos[p3 + 1];
        posOpa[p4 + 2] = merged.pos[p3 + 2];
        posOpa[p4 + 3] = merged.alpha[i];

        quat[p4] = merged.quat[p4];
        quat[p4 + 1] = merged.quat[p4 + 1];
        quat[p4 + 2] = merged.quat[p4 + 2];
        quat[p4 + 3] = merged.quat[p4 + 3];

        scaleSigma[p4] = merged.scale[p3];
        scaleSigma[p4 + 1] = merged.scale[p3 + 1];
        scaleSigma[p4 + 2] = merged.scale[p3 + 2];

        colorCenter[p4] = merged.rgb[p3];
        colorCenter[p4 + 1] = merged.rgb[p3 + 1];
        colorCenter[p4 + 2] = merged.rgb[p3 + 2];

        visibleIds[i] = i;
        sortPositions[p3] = merged.pos[p3];
        sortPositions[p3 + 1] = merged.pos[p3 + 1];
        sortPositions[p3 + 2] = merged.pos[p3 + 2];

        if (shCoeffs > 0 && merged.shN) {
          const sBase = i * shDim;
          const dBase = i * shStride * 4;
          for (let d = 0; d < shDim; d++) shData[dBase + d] = merged.shN[sBase + d];
        }
      }

      const order = sortDepths(visibleIds, sortPositions, M, cameraBack || [0, 0, 1], sortScratch);

      // Retain sort positions in worker for fast re-sorting on camera orbit
      if (cachedSortData.size >= 4) {
        const firstKey = cachedSortData.keys().next().value;
        cachedSortData.delete(firstKey);
      }
      cachedSortData.set(slotKey, { visibleIds, sortPositions });

      self.postMessage(
        {
          type: 'merged',
          requestId,
          slotKey,
          frame: {
            quantized: false,
            chunk4dv: false,
            halfFloat: false,
            count: M,
            visibleCount: M,
            rows,
            shCoeffs,
            shStride,
            shRows,
            antialiased: decoded.antialiased,
            posOpa,
            quat,
            scaleSigma,
            colorCenter,
            shData,
            order,
          },
          stats: merged.stats,
        },
        [posOpa.buffer, quat.buffer, scaleSigma.buffer, colorCenter.buffer, shData.buffer, order.buffer]
      );
      return;
    }

    if (data.type === 'sort') {
      const { requestId, slotKey, cameraBack } = data;
      const entry = cachedSortData.get(slotKey);
      if (!entry) {
        self.postMessage({ type: 'sort-miss', requestId, slotKey });
        return;
      }
      const order = sortDepths(entry.visibleIds, entry.sortPositions, entry.visibleIds.length, cameraBack, sortScratch);
      self.postMessage({ type: 'sorted', requestId, slotKey, order }, [order.buffer]);
      return;
    }

    if (data.type === 'merge-soa') {
      const { requestId, count, pos, scale, logScale, quat, rgb, alpha, shN, shDim, shStride, shLabels, maxPoints, mergeOpts } = data;
      const merged = self.MomentMergeCore.mergeGaussiansToBudget({
        count,
        pos,
        scale: scale || null,
        logScale: logScale || null,
        quat,
        rgb,
        alpha,
        shN: shN || null,
        shDim: shDim || 0,
        shStride: shStride || 0,
        shLabels: shLabels || null,
        maxPoints,
        ...(mergeOpts || {}),
      });
      const transfer = [
        merged.pos.buffer,
        merged.scale.buffer,
        merged.logScale.buffer,
        merged.quat.buffer,
        merged.rgb.buffer,
        merged.alpha.buffer,
      ];
      if (merged.shN) transfer.push(merged.shN.buffer);
      if (merged.shLabels) transfer.push(merged.shLabels.buffer);
      self.postMessage(
        {
          type: 'merged-soa',
          requestId,
          merged,
        },
        transfer
      );
      return;
    }

    if (data.type === 'clear') {
      cachedSortData.clear();
    }
  } catch (error) {
    self.postMessage({
      type: 'error',
      requestId: data?.requestId,
      slotKey: data?.slotKey,
      message: error?.message || String(error),
    });
  }
};

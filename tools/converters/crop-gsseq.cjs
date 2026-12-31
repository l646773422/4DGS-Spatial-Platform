#!/usr/bin/env node
'use strict';

/**
 * Format-preserving .gsseq (v1 PLY / v2 SOG2 / v4 4DV1) point-cloud cropper.
 *
 * Matches the GSSEQ Asset Viewer's live WebGL2 preview math 1:1:
 *   - mode="budget": Visual-contribution Top-K pruning (`pruneToBudget`), leaving
 *     frames with visibleCount <= maxPoints untouched (0 pruned).
 *   - mode="alpha":  Opacity threshold keeping points with alpha >= max(1/255, minAlpha).
 *   - filterIsolated (SOG2 v2 only): 16^3 dense-neighborhood isolated-speck filter
 *     matching `occupiedSogCells` in `ar/ply-sequence-worker.js`.
 *   - startFrame / endFrame: 1-based inclusive frame range.
 *
 * Writes atomically via temp file + fsync + rename and refuses to overwrite the
 * source file or an existing target unless `overwrite: true` is explicitly passed.
 */

const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Worker, isMainThread, parentPort, workerData } = require('node:worker_threads');
const { mortonOrder, packFrameTo4dv1 } = require('./pack-gs4d-gsseq-v4.cjs');
const { pruneToBudget, compactEvaluatedFrame } = require('./prune-gaussians.cjs');
const { mergeGaussiansToBudget, buildIsolatedOutlierMask } = require('./merge-gaussians.cjs');
const { createGpuSession } = require('./moment-merge-gpu.cjs');

const GSEQ_MAGIC = Buffer.from('GSEQ', 'ascii');
const SOG2_MAGIC = 0x32474F53;
const CHUNK4DV_MAGIC = 0x31564434;
const SH_BAND_COEFFS = [0, 3, 8, 15];
const SH_DC = 0.28209479177387814;
const INV_SQRT2 = Math.SQRT1_2;
const SQRT2 = Math.SQRT2;
const HALF_PI = Math.PI * 0.5;
const MIN_VISIBLE_ALPHA = 1 / 255;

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

const CELL_ROW = 18;
const CELL_LAYER = CELL_ROW * CELL_ROW;

class CropError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'CropError';
    this.code = code;
  }
}

function align8(v) {
  const rem = v % 8;
  return rem === 0 ? v : v + (8 - rem);
}

function readGsseqHeader(fd, fileSize) {
  if (fileSize < 16) throw new CropError('INVALID_INPUT', '源 .gsseq 文件无效或过小。');
  const prefix = Buffer.alloc(8);
  fs.readSync(fd, prefix, 0, 8, 0);
  if (prefix.toString('ascii', 0, 4) !== 'GSEQ') {
    throw new CropError('INVALID_INPUT', '源文件不是有效的 .gsseq 序列包（缺少 GSEQ 文件头）。');
  }
  const headerLen = prefix.readUInt32LE(4);
  if (!Number.isSafeInteger(headerLen) || headerLen < 4 || headerLen > 16 * 1048576 || 8 + headerLen > fileSize) {
    throw new CropError('INVALID_INPUT', '源 .gsseq 文件头长度无效或文件已截断。');
  }
  const raw = Buffer.alloc(headerLen);
  fs.readSync(fd, raw, 0, headerLen, 8);
  let header;
  try {
    header = JSON.parse(raw.toString('utf8'));
  } catch {
    throw new CropError('INVALID_INPUT', '源 .gsseq 文件头 JSON 解析失败。');
  }
  const compression = header?.compression || 'none';
  if (compression !== 'none') {
    throw new CropError('UNSUPPORTED_CODEC', `不支持的 .gsseq 压缩方式: ${compression}`);
  }
  if (!Array.isArray(header?.frames) || !header.frames.length) {
    throw new CropError('INVALID_INPUT', '源 .gsseq 缺少有效帧列表。');
  }
  const dataStart = 8 + headerLen;
  for (let i = 0; i < header.frames.length; i++) {
    const f = header.frames[i];
    if (!Number.isSafeInteger(f?.offset) || f.offset < dataStart ||
        !Number.isSafeInteger(f?.byteLength) || f.byteLength <= 32 ||
        f.offset + f.byteLength > fileSize) {
      throw new CropError('INVALID_INPUT', `源 .gsseq 第 ${i + 1} 帧偏移或长度越界。`);
    }
  }
  return header;
}

function readExact(fd, length, offset) {
  const buf = Buffer.allocUnsafe(length);
  let got = 0;
  while (got < length) {
    const n = fs.readSync(fd, buf, got, length - got, offset + got);
    if (n <= 0) throw new CropError('INVALID_INPUT', '读取源 .gsseq 帧数据时意外到达文件尾。');
    got += n;
  }
  return buf;
}

function readExactArrayBuffer(fd, length, offset) {
  const ab = new ArrayBuffer(length);
  const view = Buffer.from(ab);
  let got = 0;
  while (got < length) {
    const n = fs.readSync(fd, view, got, length - got, offset + got);
    if (n <= 0) throw new CropError('INVALID_INPUT', '读取源 .gsseq 帧数据时意外到达文件尾。');
    got += n;
  }
  return ab;
}

function bufferToStandaloneArrayBuffer(buf) {
  if (buf.byteOffset === 0 && buf.byteLength === buf.buffer.byteLength && !(buf.buffer instanceof SharedArrayBuffer)) {
    return buf.buffer;
  }
  const ab = new ArrayBuffer(buf.byteLength);
  Buffer.from(ab).set(buf);
  return ab;
}

function writeAll(fd, buf, offset) {
  let written = 0;
  while (written < buf.length) {
    written += fs.writeSync(fd, buf, written, buf.length - written, offset + written);
  }
}

function parsePlyMeta(buf) {
  const nl = buf.indexOf(Buffer.from('end_header\n'));
  const crlf = buf.indexOf(Buffer.from('end_header\r\n'));
  const endIdx = nl >= 0 && (crlf < 0 || nl < crlf) ? nl : crlf;
  if (endIdx < 0) throw new CropError('INVALID_INPUT', 'PLY 帧头无效（缺少 end_header）。');
  const eol = endIdx === nl ? '\n' : '\r\n';
  const dataStart = endIdx + (endIdx === nl ? 11 : 12);
  const headerText = buf.subarray(0, endIdx).toString('ascii');
  const lines = headerText.split(/\r?\n/);
  let count = 0;
  let inVertex = false;
  let offset = 0;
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
      if (!spec) throw new CropError('INVALID_INPUT', `不支持的 PLY 属性类型: ${parts[1]}`);
      props.set(parts[2], { offset, fn: spec[1] });
      offset += spec[0];
    }
  }
  const stride = offset;
  if (!Number.isSafeInteger(count) || count <= 0 || stride <= 0 || dataStart + count * stride > buf.length) {
    throw new CropError('INVALID_INPUT', 'PLY 帧顶点数量或数据长度无效。');
  }
  for (const req of ['x', 'y', 'z', 'scale_0', 'scale_1', 'scale_2', 'opacity']) {
    if (!props.has(req)) throw new CropError('INVALID_INPUT', `PLY 帧缺少必要属性: ${req}`);
  }
  return { count, dataStart, stride, props, headerText, eol };
}

function buildUpdatedPlyHeader(headerText, eol, newCount) {
  let updated = headerText.replace(/^element vertex \d+$/m, `element vertex ${newCount}`);
  const tail = eol + 'end_header' + eol;
  let buf = Buffer.from(updated + tail, 'ascii');
  const rem = buf.length % 4;
  if (rem !== 0) {
    const pad = '0'.repeat(4 - rem);
    const alignLine = `comment align ${pad}`;
    if (/^comment align [^\r\n]*$/m.test(updated)) {
      updated = updated.replace(/^comment align [^\r\n]*$/m, line => line + pad);
    } else {
      updated = updated.replace(/^element vertex \d+$/m, match => alignLine + eol + match);
    }
    buf = Buffer.from(updated + tail, 'ascii');
    const rem2 = buf.length % 4;
    if (rem2 !== 0) {
      updated = updated.replace(/^comment align [^\r\n]*$/m, line => line + '0'.repeat(4 - rem2));
      buf = Buffer.from(updated + tail, 'ascii');
    }
  }
  return buf;
}

function readPlyScalar(view, row, prop) {
  return prop.fn.includes('8') ? view[prop.fn](row + prop.offset) : view[prop.fn](row + prop.offset, true);
}

function sigmoid(x) {
  if (x >= 0) return 1 / (1 + Math.exp(-x));
  const e = Math.exp(x);
  return e / (1 + e);
}

function logit(a) {
  const c = Math.min(1 - 1e-5, Math.max(1e-5, a));
  return Math.log(c / (1 - c));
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

function encodeSogQuat(qw, qx, qy, qz, quatEncoding, out, off) {
  const inv = 1 / (Math.hypot(qw, qx, qy, qz) || 1);
  let w = qw * inv, x = qx * inv, y = qy * inv, z = qz * inv;
  if (quatEncoding === 0) {
    if (w < 0) { w = -w; x = -x; y = -y; z = -z; }
    const wc = Math.min(1, Math.max(0, w));
    const n = Math.acos(wc);
    const d = n / HALF_PI;
    const vLen = Math.hypot(x, y, z);
    const s = vLen > 1e-8 ? d / vLen : 0;
    out[off] = Math.max(0, Math.min(255, Math.round(x * s * 127 + 128)));
    out[off + 1] = Math.max(0, Math.min(255, Math.round(y * s * 127 + 128)));
    out[off + 2] = Math.max(0, Math.min(255, Math.round(z * s * 127 + 128)));
    return;
  }
  const a0 = Math.abs(w), a1 = Math.abs(x), a2 = Math.abs(y), a3 = Math.abs(z);
  let m = 0, maxA = a0;
  if (a1 > maxA) { maxA = a1; m = 1; }
  if (a2 > maxA) { maxA = a2; m = 2; }
  if (a3 > maxA) { m = 3; }
  const sign = (m === 0 ? w : m === 1 ? x : m === 2 ? y : z) < 0 ? -1 : 1;
  w *= sign; x *= sign; y *= sign; z *= sign;
  let t0, t1, t2;
  if (m === 0) { t0 = x; t1 = y; t2 = z; }
  else if (m === 1) { t0 = w; t1 = y; t2 = z; }
  else if (m === 2) { t0 = w; t1 = x; t2 = z; }
  else { t0 = w; t1 = x; t2 = y; }
  out[off] = Math.max(0, Math.min(255, Math.round((t0 * INV_SQRT2 + 0.5) * 255)));
  out[off + 1] = Math.max(0, Math.min(255, Math.round((t1 * INV_SQRT2 + 0.5) * 255)));
  out[off + 2] = Math.max(0, Math.min(255, Math.round((t2 * INV_SQRT2 + 0.5) * 255)));
  out[off + 3] = 252 + m;
}

/**
 * Compute per-point keep mask matching viewer GPU shader & worker rules.
 * `eligibleMask` (optional Uint8Array) restricts eligible points before budget/alpha pruning.
 */
function buildCropKeepMask({ count, pos, scale = null, logScale = null, alpha, validMask, mode, maxPoints, minAlpha }) {
  let visibleCount = 0;
  for (let i = 0; i < count; i++) {
    if (validMask[i] && alpha[i] >= MIN_VISIBLE_ALPHA) visibleCount++;
  }

  if (mode === 'alpha') {
    const effAlpha = minAlpha > 0 ? Math.max(MIN_VISIBLE_ALPHA, minAlpha) : 0;
    const keepMask = new Uint8Array(count);
    let kept = 0;
    for (let i = 0; i < count; i++) {
      if (!validMask[i]) continue;
      if (effAlpha > 0 && !(alpha[i] >= effAlpha)) continue;
      keepMask[i] = 1;
      kept++;
    }
    return { keepMask, keptCount: kept, pruned: kept < count, untouched: effAlpha <= 0 && kept === count };
  }

  // mode === 'budget'
  const cap = Math.floor(Number(maxPoints) || 0);
  if (!(cap > 0) || visibleCount <= cap) {
    let kept = 0;
    for (let i = 0; i < count; i++) if (validMask[i]) kept++;
    return { keepMask: validMask, keptCount: kept, pruned: kept < count, untouched: kept === count };
  }

  // Mask out invalid/isolated points by setting alpha = 0 so pruneToBudget excludes them identically.
  let effAlpha = alpha;
  if (visibleCount < count) {
    effAlpha = new Float32Array(count);
    for (let i = 0; i < count; i++) {
      effAlpha[i] = validMask[i] ? alpha[i] : 0;
    }
  }
  const res = pruneToBudget({
    count,
    pos,
    scale,
    logScale,
    alpha: effAlpha,
    maxPoints: cap,
  });
  return {
    keepMask: res.keepMask,
    keptCount: res.keptCount,
    pruned: res.keptCount < count,
    untouched: false,
  };
}

function decodePlyForMerge(raw, opts) {
  const meta = parsePlyMeta(raw);
  const { count, dataStart, stride, props, headerText, eol } = meta;
  const cap = Math.floor(Number(opts.maxPoints) || 0);
  if (!opts.filterIsolated && (!(cap > 0) || count <= cap)) {
    return { untouched: true, count };
  }

  const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  const px = props.get('x'), py = props.get('y'), pz = props.get('z');
  const ps0 = props.get('scale_0'), ps1 = props.get('scale_1'), ps2 = props.get('scale_2');
  const pop = props.get('opacity');
  const pdc0 = props.get('f_dc_0'), pdc1 = props.get('f_dc_1'), pdc2 = props.get('f_dc_2');
  const pr0 = props.get('rot_0'), pr1 = props.get('rot_1'), pr2 = props.get('rot_2'), pr3 = props.get('rot_3');

  const shRestProps = [];
  for (let k = 0; k < 45; k++) {
    const p = props.get(`f_rest_${k}`);
    if (!p) break;
    shRestProps.push(p);
  }
  const shDim = [0, 9, 24, 45].includes(shRestProps.length) ? shRestProps.length : 0;
  const shCoeffs = shDim / 3;

  const pos = new Float32Array(count * 3);
  const logScale = new Float32Array(count * 3);
  const quat = new Float32Array(count * 4);
  const rgb = new Float32Array(count * 3);
  const alpha = new Float32Array(count);
  const shN = shDim > 0 ? new Float32Array(count * shDim) : null;
  let visibleCount = 0;

  for (let i = 0; i < count; i++) {
    const row = dataStart + i * stride;
    const p3 = i * 3, p4 = i * 4;
    pos[p3] = readPlyScalar(view, row, px);
    pos[p3 + 1] = readPlyScalar(view, row, py);
    pos[p3 + 2] = readPlyScalar(view, row, pz);
    logScale[p3] = readPlyScalar(view, row, ps0);
    logScale[p3 + 1] = readPlyScalar(view, row, ps1);
    logScale[p3 + 2] = readPlyScalar(view, row, ps2);
    alpha[i] = sigmoid(readPlyScalar(view, row, pop));
    if (alpha[i] >= MIN_VISIBLE_ALPHA) visibleCount++;
    rgb[p3] = pdc0 ? 0.5 + SH_DC * readPlyScalar(view, row, pdc0) : 0.5;
    rgb[p3 + 1] = pdc1 ? 0.5 + SH_DC * readPlyScalar(view, row, pdc1) : 0.5;
    rgb[p3 + 2] = pdc2 ? 0.5 + SH_DC * readPlyScalar(view, row, pdc2) : 0.5;
    if (pr0 && pr1 && pr2 && pr3) {
      quat[p4] = readPlyScalar(view, row, pr0);
      quat[p4 + 1] = readPlyScalar(view, row, pr1);
      quat[p4 + 2] = readPlyScalar(view, row, pr2);
      quat[p4 + 3] = readPlyScalar(view, row, pr3);
    } else {
      quat[p4] = 1;
    }
    if (shN) {
      // PLY f_rest is channel-major [R0..Rc-1, G0..Gc-1, B0..Bc-1] -> interleaved [R0,G0,B0,...]
      const base = i * shDim;
      for (let k = 0; k < shCoeffs; k++) {
        shN[base + k * 3] = readPlyScalar(view, row, shRestProps[k]);
        shN[base + k * 3 + 1] = readPlyScalar(view, row, shRestProps[shCoeffs + k]);
        shN[base + k * 3 + 2] = readPlyScalar(view, row, shRestProps[shCoeffs * 2 + k]);
      }
    }
  }

  let isoRemoved = 0;
  if (opts.filterIsolated) {
    const iso = buildIsolatedOutlierMask({ count, pos, alpha });
    if (iso) {
      isoRemoved = iso.removed;
      visibleCount = 0;
      for (let i = 0; i < count; i++) {
        if (!iso.keepMask[i]) alpha[i] = 0;
        else if (alpha[i] >= MIN_VISIBLE_ALPHA) visibleCount++;
      }
    }
  }
  if (cap > 0 && visibleCount <= cap && isoRemoved === 0) {
    return { untouched: true, count };
  }
  const effCap = cap > 0 ? cap : visibleCount;
  return { untouched: false, count, cap: effCap, headerText, eol, shDim, shCoeffs, pos, logScale, quat, rgb, alpha, shN };
}

function encodePlyMerged(merged, dec) {
  const { headerText, eol, shDim, shCoeffs } = dec;
  const hasAntialiased = /^comment\s+antialiased\s+1\b/mi.test(headerText);
  const fields = ['x', 'y', 'z', 'f_dc_0', 'f_dc_1', 'f_dc_2'];
  for (let k = 0; k < shDim; k++) fields.push(`f_rest_${k}`);
  fields.push('opacity', 'scale_0', 'scale_1', 'scale_2', 'rot_0', 'rot_1', 'rot_2', 'rot_3');
  const hdrLines = ['ply', 'format binary_little_endian 1.0'];
  if (hasAntialiased) hdrLines.push('comment antialiased 1');
  hdrLines.push(`element vertex ${merged.count}`, ...fields.map(f => `property float ${f}`));
  const hdrBuf = buildUpdatedPlyHeader(hdrLines.join(eol), eol, merged.count);

  const outFloats = fields.length;
  const outStride = outFloats * 4;
  const outBuf = Buffer.allocUnsafe(hdrBuf.length + merged.count * outStride);
  hdrBuf.copy(outBuf, 0);
  const outView = new DataView(outBuf.buffer, outBuf.byteOffset + hdrBuf.length, merged.count * outStride);
  const invDc = 1 / SH_DC;

  for (let i = 0; i < merged.count; i++) {
    let off = i * outStride;
    const p3 = i * 3, p4 = i * 4;
    outView.setFloat32(off, merged.pos[p3], true); off += 4;
    outView.setFloat32(off, merged.pos[p3 + 1], true); off += 4;
    outView.setFloat32(off, merged.pos[p3 + 2], true); off += 4;
    outView.setFloat32(off, (merged.rgb[p3] - 0.5) * invDc, true); off += 4;
    outView.setFloat32(off, (merged.rgb[p3 + 1] - 0.5) * invDc, true); off += 4;
    outView.setFloat32(off, (merged.rgb[p3 + 2] - 0.5) * invDc, true); off += 4;
    if (shDim > 0) {
      const shBase = i * shDim;
      for (let k = 0; k < shCoeffs; k++) { outView.setFloat32(off, merged.shN[shBase + k * 3], true); off += 4; }
      for (let k = 0; k < shCoeffs; k++) { outView.setFloat32(off, merged.shN[shBase + k * 3 + 1], true); off += 4; }
      for (let k = 0; k < shCoeffs; k++) { outView.setFloat32(off, merged.shN[shBase + k * 3 + 2], true); off += 4; }
    }
    outView.setFloat32(off, logit(merged.alpha[i]), true); off += 4;
    outView.setFloat32(off, merged.logScale[p3], true); off += 4;
    outView.setFloat32(off, merged.logScale[p3 + 1], true); off += 4;
    outView.setFloat32(off, merged.logScale[p3 + 2], true); off += 4;
    outView.setFloat32(off, merged.quat[p4], true); off += 4;
    outView.setFloat32(off, merged.quat[p4 + 1], true); off += 4;
    outView.setFloat32(off, merged.quat[p4 + 2], true); off += 4;
    outView.setFloat32(off, merged.quat[p4 + 3], true);
  }
  return outBuf;
}

function mergePlyFrame(raw, opts, frameCtx) {
  const dec = decodePlyForMerge(raw, opts);
  if (dec.untouched) {
    return { frameBuf: raw, inPoints: dec.count, outPoints: dec.count, pruned: false };
  }
  const merged = mergeGaussiansToBudget({
    count: dec.count, pos: dec.pos, logScale: dec.logScale, quat: dec.quat,
    rgb: dec.rgb, alpha: dec.alpha, shN: dec.shN, shDim: dec.shDim,
    maxPoints: dec.cap, ...(opts.mergeOpts || {}),
  });
  if (merged.count <= 0) {
    throw new CropError('EMPTY_CROP', `第 ${frameCtx.frameNumber} 帧合并后剩余 0 个点。`);
  }
  const outBuf = encodePlyMerged(merged, dec);
  return { frameBuf: outBuf, inPoints: dec.count, outPoints: merged.count, pruned: merged.count < dec.count };
}

async function mergePlyFrameGpu(raw, opts, frameCtx, gpuSession) {
  const dec = decodePlyForMerge(raw, opts);
  if (dec.untouched) {
    return { frameBuf: raw, inPoints: dec.count, outPoints: dec.count, pruned: false, gpuStats: null };
  }
  const merged = await gpuSession.mergeSoaFrame({
    count: dec.count, pos: dec.pos, logScale: dec.logScale, quat: dec.quat,
    rgb: dec.rgb, alpha: dec.alpha, shN: dec.shN, shDim: dec.shDim,
    maxPoints: dec.cap, ...(opts.mergeOpts || {}),
  });
  if (merged.count <= 0) {
    throw new CropError('EMPTY_CROP', `第 ${frameCtx.frameNumber} 帧合并后剩余 0 个点。`);
  }
  const outBuf = encodePlyMerged(merged, dec);
  return { frameBuf: outBuf, inPoints: dec.count, outPoints: merged.count, pruned: merged.count < dec.count, gpuStats: merged.stats };
}

function cropPlyFrame(raw, opts, frameCtx) {
  if (opts.mode === 'merge') return mergePlyFrame(raw, opts, frameCtx);
  const meta = parsePlyMeta(raw);
  const { count, dataStart, stride, props, headerText, eol } = meta;

  if (!opts.filterIsolated && opts.mode === 'budget' && !(opts.maxPoints > 0)) {
    return { frameBuf: raw, inPoints: count, outPoints: count, pruned: false };
  }
  if (!opts.filterIsolated && opts.mode === 'alpha' && !(opts.minAlpha > 0)) {
    return { frameBuf: raw, inPoints: count, outPoints: count, pruned: false };
  }

  const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  const px = props.get('x'), py = props.get('y'), pz = props.get('z');
  const ps0 = props.get('scale_0'), ps1 = props.get('scale_1'), ps2 = props.get('scale_2');
  const pop = props.get('opacity');
  const pr0 = props.get('rot_0'), pr1 = props.get('rot_1'), pr2 = props.get('rot_2'), pr3 = props.get('rot_3');

  const pos = new Float32Array(count * 3);
  const logScale = new Float32Array(count * 3);
  const alpha = new Float32Array(count);
  const validMask = new Uint8Array(count);

  for (let i = 0; i < count; i++) {
    const row = dataStart + i * stride;
    const p3 = i * 3;
    const x = readPlyScalar(view, row, px);
    const y = readPlyScalar(view, row, py);
    const z = readPlyScalar(view, row, pz);
    const ls0 = readPlyScalar(view, row, ps0);
    const ls1 = readPlyScalar(view, row, ps1);
    const ls2 = readPlyScalar(view, row, ps2);
    const a = sigmoid(readPlyScalar(view, row, pop));
    let rotOk = true;
    if (pr0 && pr1 && pr2 && pr3) {
      const q0 = readPlyScalar(view, row, pr0);
      const q1 = readPlyScalar(view, row, pr1);
      const q2 = readPlyScalar(view, row, pr2);
      const q3 = readPlyScalar(view, row, pr3);
      rotOk = Math.hypot(q0, q1, q2, q3) > 0;
    }
    pos[p3] = x; pos[p3 + 1] = y; pos[p3 + 2] = z;
    logScale[p3] = ls0; logScale[p3 + 1] = ls1; logScale[p3 + 2] = ls2;
    alpha[i] = a;
    if (rotOk && Number.isFinite(x + y + z + ls0 + ls1 + ls2 + a)) {
      validMask[i] = 1;
    }
  }

  if (opts.filterIsolated) {
    const iso = buildIsolatedOutlierMask({ count, pos, alpha, validMask });
    if (iso) {
      for (let i = 0; i < count; i++) if (!iso.keepMask[i]) validMask[i] = 0;
    }
  }

  const res = buildCropKeepMask({
    count,
    pos,
    logScale,
    alpha,
    validMask,
    mode: opts.mode,
    maxPoints: opts.maxPoints,
    minAlpha: opts.minAlpha,
  });

  if (res.keptCount <= 0) {
    throw new CropError(
      'EMPTY_CROP',
      `第 ${frameCtx.frameNumber} 帧（sourceFrame=${frameCtx.sourceFrame}）裁剪后剩余 0 个点，请调低阈值或放宽裁剪参数。`
    );
  }
  if (res.untouched) {
    return { frameBuf: raw, inPoints: count, outPoints: count, pruned: false };
  }

  const newHdr = buildUpdatedPlyHeader(headerText, eol, res.keptCount);
  const out = Buffer.allocUnsafe(newHdr.length + res.keptCount * stride);
  newHdr.copy(out, 0);
  let dstOff = newHdr.length;
  for (let i = 0; i < count; i++) {
    if (!res.keepMask[i]) continue;
    const srcOff = dataStart + i * stride;
    raw.copy(out, dstOff, srcOff, srcOff + stride);
    dstOff += stride;
  }
  return { frameBuf: out, inPoints: count, outPoints: res.keptCount, pruned: res.keptCount < count };
}

function sogCell(labels, p4) {
  return 1 + (labels[p4] >>> 12) + CELL_ROW * (1 + (labels[p4 + 1] >>> 12)) +
    CELL_LAYER * (1 + (labels[p4 + 2] >>> 12));
}

function occupiedSogCells(count, meansLabel, sh0, lut) {
  const totalCells = CELL_LAYER * CELL_ROW;
  const sizes = new Uint32Array(totalCells);
  const solid = new Uint8Array(totalCells);
  const keep = new Uint8Array(totalCells);
  let visible = 0;
  for (let i = 0; i < count * 4; i += 4) {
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

function decodeSog2ForMerge(raw, opts, frameCtx) {
  if (raw.length < 48) throw new CropError('INVALID_INPUT', 'SOG2 帧长度不足。');
  const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  if (view.getUint32(0, true) !== SOG2_MAGIC) throw new CropError('INVALID_INPUT', '无效的 SOG2 帧头。');
  const count = view.getUint32(4, true);
  const shNCount = view.getUint32(8, true);
  const shBands = view.getUint8(12);
  const quatEncoding = view.getUint8(13);
  const flags = view.getUint8(14);
  const shCoeffs = SH_BAND_COEFFS[shBands];
  if (!(count > 0) || shCoeffs === undefined || (quatEncoding !== 0 && quatEncoding !== 1)) {
    throw new CropError('INVALID_INPUT', 'SOG2 帧头字段无效。');
  }
  const hasShN = shCoeffs > 0 && shNCount > 0;
  const rawShStride = shCoeffs > 0 ? Math.ceil((shCoeffs * 3) / 4) : 0;
  const shRowBytes = rawShStride * 4;
  const expectedBytes = 48 + 4096 + count * 20 + (hasShN ? shNCount * shRowBytes : 0);
  if (raw.length < expectedBytes) throw new CropError('INVALID_INPUT', 'SOG2 帧数据被截断。');

  const cap = Math.floor(Number(opts.maxPoints) || 0);
  if (!(cap > 0) && !opts.filterIsolated) {
    return { untouched: true, count };
  }

  const min0 = view.getFloat32(16, true), min1 = view.getFloat32(20, true), min2 = view.getFloat32(24, true);
  const sp0 = view.getFloat32(28, true) - min0;
  const sp1 = view.getFloat32(32, true) - min1;
  const sp2 = view.getFloat32(36, true) - min2;
  const lut = new Float32Array(raw.buffer, raw.byteOffset + 48, 1024);

  let off = 48 + 4096;
  const meansLabel = new Uint16Array(raw.buffer, raw.byteOffset + off, count * 4); off += count * 8;
  const quatMeta = new Uint8Array(raw.buffer, raw.byteOffset + off, count * 4); off += count * 4;
  const scaleIdx = new Uint8Array(raw.buffer, raw.byteOffset + off, count * 4); off += count * 4;
  const sh0Idx = new Uint8Array(raw.buffer, raw.byteOffset + off, count * 4); off += count * 4;
  const shNCentroids = hasShN ? new Uint8Array(raw.buffer, raw.byteOffset + off, shNCount * shRowBytes) : null;

  const occupied = opts.filterIsolated ? occupiedSogCells(count, meansLabel, sh0Idx, lut) : null;
  const pos = new Float32Array(count * 3);
  const scale = new Float32Array(count * 3);
  const quat = new Float32Array(count * 4);
  const rgb = new Float32Array(count * 3);
  const alpha = new Float32Array(count);
  const shLabels = hasShN ? new Uint32Array(count) : null;
  const decAxis = (q, lo, sp) => {
    const v = lo + (q / 65535) * sp;
    return v >= 0 ? Math.expm1(v) : -Math.expm1(-v);
  };

  let visibleCount = 0;
  for (let i = 0; i < count; i++) {
    const p3 = i * 3, p4 = i * 4;
    pos[p3] = decAxis(meansLabel[p4], min0, sp0);
    pos[p3 + 1] = decAxis(meansLabel[p4 + 1], min1, sp1);
    pos[p3 + 2] = decAxis(meansLabel[p4 + 2], min2, sp2);
    scale[p3] = lut[scaleIdx[p4] * 4];
    scale[p3 + 1] = lut[scaleIdx[p4 + 1] * 4];
    scale[p3 + 2] = lut[scaleIdx[p4 + 2] * 4];
    rgb[p3] = lut[sh0Idx[p4] * 4 + 1];
    rgb[p3 + 1] = lut[sh0Idx[p4 + 1] * 4 + 1];
    rgb[p3 + 2] = lut[sh0Idx[p4 + 2] * 4 + 1];
    const ok = !occupied || occupied[sogCell(meansLabel, p4)];
    const a = ok ? lut[sh0Idx[p4 + 3] * 4 + 3] : 0;
    alpha[i] = a;
    if (a >= MIN_VISIBLE_ALPHA) visibleCount++;
    decodeSogQuat(quatMeta[p4], quatMeta[p4 + 1], quatMeta[p4 + 2], quatMeta[p4 + 3], quatEncoding, quat, p4);
    if (shLabels) {
      shLabels[i] = meansLabel[p4 + 3] + ((flags & 1) ? (quatMeta[p4 + 3] << 16) : 0);
    }
  }

  let isoRemoved = 0;
  if (opts.filterIsolated) {
    const iso = buildIsolatedOutlierMask({ count, pos, alpha });
    if (iso) {
      isoRemoved = iso.removed;
      visibleCount = 0;
      for (let i = 0; i < count; i++) {
        if (!iso.keepMask[i]) alpha[i] = 0;
        else if (alpha[i] >= MIN_VISIBLE_ALPHA) visibleCount++;
      }
    }
  }

  if (cap > 0 && visibleCount <= cap && !occupied && isoRemoved === 0) {
    return { untouched: true, count };
  }
  const effCap = cap > 0 ? cap : visibleCount;
  if (effCap <= 0) {
    throw new CropError('EMPTY_CROP', `第 ${frameCtx.frameNumber} 帧合并后剩余 0 个点。`);
  }
  return {
    untouched: false, raw, count, effCap, hasShN, shNCount, shRowBytes,
    quatEncoding, flags, lut, shNCentroids, pos, scale, quat, rgb, alpha, shLabels,
  };
}

function encodeSog2Merged(merged, dec) {
  const { raw, hasShN, shNCount, shRowBytes, quatEncoding, flags, lut, shNCentroids } = dec;
  const M = merged.count;
  let newShNCount = 0;
  let labelRemap = null;
  let usedOldLabels = null;
  if (hasShN) {
    labelRemap = new Int32Array(shNCount).fill(-1);
    usedOldLabels = [];
    for (let i = 0; i < M; i++) {
      const oldLabel = merged.shLabels[i];
      if (oldLabel >= shNCount) {
        throw new CropError('INVALID_INPUT', `SOG2 SH 码本索引越界 (${oldLabel} >= ${shNCount})。`);
      }
      if (labelRemap[oldLabel] === -1) {
        labelRemap[oldLabel] = newShNCount++;
        usedOldLabels.push(oldLabel);
      }
    }
  }

  const newFlags = (flags & ~1) | ((hasShN && newShNCount > 65535 && quatEncoding === 0) ? 1 : 0);
  const shBytes = hasShN ? newShNCount * shRowBytes : 0;
  const outBuf = Buffer.allocUnsafe(48 + 4096 + M * 20 + shBytes);
  raw.copy(outBuf, 0, 0, 48 + 4096);
  const outView = new DataView(outBuf.buffer, outBuf.byteOffset, outBuf.byteLength);
  outView.setUint32(4, M, true);
  outView.setUint32(8, hasShN ? newShNCount : 0, true);
  outView.setUint8(14, newFlags);

  const slog1p = v => (v >= 0 ? Math.log1p(v) : -Math.log1p(-v));
  let mMin0 = Infinity, mMin1 = Infinity, mMin2 = Infinity;
  let mMax0 = -Infinity, mMax1 = -Infinity, mMax2 = -Infinity;
  let sMin = Infinity, sMax = -Infinity;
  let cMin = Infinity, cMax = -Infinity;
  for (let i = 0; i < M; i++) {
    const p3 = i * 3;
    const lx = slog1p(merged.pos[p3]), ly = slog1p(merged.pos[p3 + 1]), lz = slog1p(merged.pos[p3 + 2]);
    if (lx < mMin0) mMin0 = lx; if (lx > mMax0) mMax0 = lx;
    if (ly < mMin1) mMin1 = ly; if (ly > mMax1) mMax1 = ly;
    if (lz < mMin2) mMin2 = lz; if (lz > mMax2) mMax2 = lz;
    for (let k = 0; k < 3; k++) {
      const ls = merged.logScale[p3 + k];
      if (ls < sMin) sMin = ls; if (ls > sMax) sMax = ls;
      const cv = merged.rgb[p3 + k];
      if (cv < cMin) cMin = cv; if (cv > cMax) cMax = cv;
    }
  }
  if (!(mMax0 > mMin0)) mMax0 = mMin0 + 1e-6;
  if (!(mMax1 > mMin1)) mMax1 = mMin1 + 1e-6;
  if (!(mMax2 > mMin2)) mMax2 = mMin2 + 1e-6;
  sMin = Math.max(-14, sMin);
  if (!(sMax > sMin)) sMax = sMin + 1e-6;
  if (!(cMax > cMin)) cMax = cMin + 1e-6;

  outView.setFloat32(16, mMin0, true); outView.setFloat32(20, mMin1, true); outView.setFloat32(24, mMin2, true);
  outView.setFloat32(28, mMax0, true); outView.setFloat32(32, mMax1, true); outView.setFloat32(36, mMax2, true);

  const outLut = new Float32Array(outBuf.buffer, outBuf.byteOffset + 48, 1024);
  for (let i = 0; i < 256; i++) {
    const t = i / 255;
    outLut[i * 4 + 0] = Math.exp(sMin + t * (sMax - sMin));
    outLut[i * 4 + 1] = cMin + t * (cMax - cMin);
    outLut[i * 4 + 2] = lut[i * 4 + 2];
    outLut[i * 4 + 3] = t;
  }

  let outOff = 48 + 4096;
  const outMeansLabel = new Uint16Array(outBuf.buffer, outBuf.byteOffset + outOff, M * 4); outOff += M * 8;
  const outQuatMeta = new Uint8Array(outBuf.buffer, outBuf.byteOffset + outOff, M * 4); outOff += M * 4;
  const outScale = new Uint8Array(outBuf.buffer, outBuf.byteOffset + outOff, M * 4); outOff += M * 4;
  const outSh0 = new Uint8Array(outBuf.buffer, outBuf.byteOffset + outOff, M * 4); outOff += M * 4;

  const invM0 = 65535 / (mMax0 - mMin0), invM1 = 65535 / (mMax1 - mMin1), invM2 = 65535 / (mMax2 - mMin2);
  const invS = 255 / (sMax - sMin), invC = 255 / (cMax - cMin);
  const q16 = v => (v < 0 ? 0 : v > 65535 ? 65535 : Math.round(v));
  const q8 = v => (v < 0 ? 0 : v > 255 ? 255 : Math.round(v));

  for (let i = 0; i < M; i++) {
    const p3 = i * 3, p4 = i * 4;
    outMeansLabel[p4] = q16((slog1p(merged.pos[p3]) - mMin0) * invM0);
    outMeansLabel[p4 + 1] = q16((slog1p(merged.pos[p3 + 1]) - mMin1) * invM1);
    outMeansLabel[p4 + 2] = q16((slog1p(merged.pos[p3 + 2]) - mMin2) * invM2);

    encodeSogQuat(merged.quat[p4], merged.quat[p4 + 1], merged.quat[p4 + 2], merged.quat[p4 + 3], quatEncoding, outQuatMeta, p4);
    if (hasShN) {
      const newLabel = labelRemap[merged.shLabels[i]];
      outMeansLabel[p4 + 3] = newLabel & 0xFFFF;
      if (quatEncoding === 0) outQuatMeta[p4 + 3] = (newFlags & 1) ? ((newLabel >>> 16) & 0xFF) : 0;
    } else {
      outMeansLabel[p4 + 3] = 0;
      if (quatEncoding === 0) outQuatMeta[p4 + 3] = 0;
    }

    outScale[p4] = q8((merged.logScale[p3] - sMin) * invS);
    outScale[p4 + 1] = q8((merged.logScale[p3 + 1] - sMin) * invS);
    outScale[p4 + 2] = q8((merged.logScale[p3 + 2] - sMin) * invS);
    outScale[p4 + 3] = 0;

    outSh0[p4] = q8((merged.rgb[p3] - cMin) * invC);
    outSh0[p4 + 1] = q8((merged.rgb[p3 + 1] - cMin) * invC);
    outSh0[p4 + 2] = q8((merged.rgb[p3 + 2] - cMin) * invC);
    outSh0[p4 + 3] = Math.max(1, q8(merged.alpha[i] * 255));
  }

  if (hasShN) {
    const outShC = new Uint8Array(outBuf.buffer, outBuf.byteOffset + outOff, shBytes);
    for (let c = 0; c < newShNCount; c++) {
      const srcBase = usedOldLabels[c] * shRowBytes;
      const dstBase = c * shRowBytes;
      outShC.set(shNCentroids.subarray(srcBase, srcBase + shRowBytes), dstBase);
    }
  }
  return outBuf;
}

function mergeSog2Frame(raw, opts, frameCtx) {
  const dec = decodeSog2ForMerge(raw, opts, frameCtx);
  if (dec.untouched) {
    return { frameBuf: raw, inPoints: dec.count, outPoints: dec.count, pruned: false };
  }
  const merged = mergeGaussiansToBudget({
    count: dec.count, pos: dec.pos, scale: dec.scale, quat: dec.quat,
    rgb: dec.rgb, alpha: dec.alpha, shLabels: dec.shLabels,
    maxPoints: dec.effCap, ...(opts.mergeOpts || {}),
  });
  if (merged.count <= 0) {
    throw new CropError('EMPTY_CROP', `第 ${frameCtx.frameNumber} 帧合并后剩余 0 个点。`);
  }
  const outBuf = encodeSog2Merged(merged, dec);
  return { frameBuf: outBuf, inPoints: dec.count, outPoints: merged.count, pruned: merged.count < dec.count };
}

async function mergeSog2FrameGpu(raw, opts, frameCtx, gpuSession) {
  const dec = decodeSog2ForMerge(raw, opts, frameCtx);
  if (dec.untouched) {
    return { frameBuf: raw, inPoints: dec.count, outPoints: dec.count, pruned: false, gpuStats: null };
  }
  const merged = await gpuSession.mergeSoaFrame({
    count: dec.count, pos: dec.pos, scale: dec.scale, quat: dec.quat,
    rgb: dec.rgb, alpha: dec.alpha, shLabels: dec.shLabels,
    maxPoints: dec.effCap, ...(opts.mergeOpts || {}),
  });
  if (merged.count <= 0) {
    throw new CropError('EMPTY_CROP', `第 ${frameCtx.frameNumber} 帧合并后剩余 0 个点。`);
  }
  const outBuf = encodeSog2Merged(merged, dec);
  return { frameBuf: outBuf, inPoints: dec.count, outPoints: merged.count, pruned: merged.count < dec.count, gpuStats: merged.stats };
}

function cropSog2Frame(raw, opts, frameCtx) {
  if (opts.mode === 'merge') return mergeSog2Frame(raw, opts, frameCtx);
  if (raw.length < 48) throw new CropError('INVALID_INPUT', 'SOG2 帧长度不足。');
  const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  if (view.getUint32(0, true) !== SOG2_MAGIC) throw new CropError('INVALID_INPUT', '无效的 SOG2 帧头。');
  const count = view.getUint32(4, true);
  const shNCount = view.getUint32(8, true);
  const shBands = view.getUint8(12);
  const quatEncoding = view.getUint8(13);
  const flags = view.getUint8(14);
  const shCoeffs = SH_BAND_COEFFS[shBands];
  if (!(count > 0) || shCoeffs === undefined || (quatEncoding !== 0 && quatEncoding !== 1)) {
    throw new CropError('INVALID_INPUT', 'SOG2 帧头字段无效。');
  }
  const hasShN = shCoeffs > 0 && shNCount > 0;
  const rawShStride = shCoeffs > 0 ? Math.ceil((shCoeffs * 3) / 4) : 0;
  const shRowBytes = rawShStride * 4;
  const expectedBytes = 48 + 4096 + count * 20 + (hasShN ? shNCount * shRowBytes : 0);
  if (raw.length < expectedBytes) throw new CropError('INVALID_INPUT', 'SOG2 帧数据被截断。');

  const noFilter = !opts.filterIsolated &&
    ((opts.mode === 'budget' && !(opts.maxPoints > 0)) || (opts.mode === 'alpha' && !(opts.minAlpha > 0)));
  if (noFilter) {
    return { frameBuf: raw, inPoints: count, outPoints: count, pruned: false };
  }

  const min0 = view.getFloat32(16, true), min1 = view.getFloat32(20, true), min2 = view.getFloat32(24, true);
  const sp0 = view.getFloat32(28, true) - min0;
  const sp1 = view.getFloat32(32, true) - min1;
  const sp2 = view.getFloat32(36, true) - min2;
  const lut = new Float32Array(raw.buffer, raw.byteOffset + 48, 1024);

  let off = 48 + 4096;
  const meansLabel = new Uint16Array(raw.buffer, raw.byteOffset + off, count * 4); off += count * 8;
  const quatMeta = new Uint8Array(raw.buffer, raw.byteOffset + off, count * 4); off += count * 4;
  const scaleIdx = new Uint8Array(raw.buffer, raw.byteOffset + off, count * 4); off += count * 4;
  const sh0Idx = new Uint8Array(raw.buffer, raw.byteOffset + off, count * 4); off += count * 4;
  const shNCentroids = hasShN ? new Uint8Array(raw.buffer, raw.byteOffset + off, shNCount * shRowBytes) : null;

  const occupied = opts.filterIsolated ? occupiedSogCells(count, meansLabel, sh0Idx, lut) : null;
  const pos = new Float32Array(count * 3);
  const scale = new Float32Array(count * 3);
  const alpha = new Float32Array(count);
  const validMask = new Uint8Array(count);
  const decAxis = (q, lo, sp) => {
    const v = lo + (q / 65535) * sp;
    return v >= 0 ? Math.expm1(v) : -Math.expm1(-v);
  };

  for (let i = 0; i < count; i++) {
    const p3 = i * 3, p4 = i * 4;
    const x = decAxis(meansLabel[p4], min0, sp0);
    const y = decAxis(meansLabel[p4 + 1], min1, sp1);
    const z = decAxis(meansLabel[p4 + 2], min2, sp2);
    const sx = lut[scaleIdx[p4] * 4];
    const sy = lut[scaleIdx[p4 + 1] * 4];
    const sz = lut[scaleIdx[p4 + 2] * 4];
    const a = lut[sh0Idx[p4 + 3] * 4 + 3];
    pos[p3] = x; pos[p3 + 1] = y; pos[p3 + 2] = z;
    scale[p3] = sx; scale[p3 + 1] = sy; scale[p3 + 2] = sz;
    alpha[i] = a;
    if ((!occupied || occupied[sogCell(meansLabel, p4)]) && Number.isFinite(x + y + z + sx + sy + sz + a)) {
      validMask[i] = 1;
    }
  }

  if (opts.filterIsolated) {
    const iso = buildIsolatedOutlierMask({ count, pos, alpha, validMask });
    if (iso) {
      for (let i = 0; i < count; i++) if (!iso.keepMask[i]) validMask[i] = 0;
    }
  }

  const res = buildCropKeepMask({
    count,
    pos,
    scale,
    alpha,
    validMask,
    mode: opts.mode,
    maxPoints: opts.maxPoints,
    minAlpha: opts.minAlpha,
  });

  if (res.keptCount <= 0) {
    throw new CropError(
      'EMPTY_CROP',
      `第 ${frameCtx.frameNumber} 帧（sourceFrame=${frameCtx.sourceFrame}）裁剪后剩余 0 个点，请调低阈值或放宽裁剪参数。`
    );
  }
  if (res.untouched) {
    return { frameBuf: raw, inPoints: count, outPoints: count, pruned: false };
  }

  const kept = res.keptCount;
  // Compact referenced SH centroids for bit-exact SH preservation with minimal byte overhead.
  let newShNCount = 0;
  let labelRemap = null;
  let usedOldLabels = null;
  if (hasShN) {
    labelRemap = new Int32Array(shNCount).fill(-1);
    usedOldLabels = [];
    for (let i = 0; i < count; i++) {
      if (!res.keepMask[i]) continue;
      const p4 = i * 4;
      const oldLabel = meansLabel[p4 + 3] + ((flags & 1) ? (quatMeta[p4 + 3] << 16) : 0);
      if (oldLabel >= shNCount) {
        throw new CropError('INVALID_INPUT', `SOG2 SH 码本索引越界 (${oldLabel} >= ${shNCount})。`);
      }
      if (labelRemap[oldLabel] === -1) {
        labelRemap[oldLabel] = newShNCount++;
        usedOldLabels.push(oldLabel);
      }
    }
  }

  const newFlags = (flags & ~1) | ((hasShN && newShNCount > 65535 && quatEncoding === 0) ? 1 : 0);
  const shBytes = hasShN ? newShNCount * shRowBytes : 0;
  const outBuf = Buffer.allocUnsafe(48 + 4096 + kept * 20 + shBytes);
  raw.copy(outBuf, 0, 0, 48 + 4096);
  const outView = new DataView(outBuf.buffer, outBuf.byteOffset, outBuf.byteLength);
  outView.setUint32(4, kept, true);
  outView.setUint32(8, hasShN ? newShNCount : 0, true);
  outView.setUint8(14, newFlags);

  let outOff = 48 + 4096;
  const outMeansLabel = new Uint16Array(outBuf.buffer, outBuf.byteOffset + outOff, kept * 4); outOff += kept * 8;
  const outQuatMeta = new Uint8Array(outBuf.buffer, outBuf.byteOffset + outOff, kept * 4); outOff += kept * 4;
  const outScale = new Uint8Array(outBuf.buffer, outBuf.byteOffset + outOff, kept * 4); outOff += kept * 4;
  const outSh0 = new Uint8Array(outBuf.buffer, outBuf.byteOffset + outOff, kept * 4); outOff += kept * 4;

  let dst = 0;
  for (let i = 0; i < count; i++) {
    if (!res.keepMask[i]) continue;
    const s4 = i * 4, d4 = dst * 4;
    outMeansLabel[d4] = meansLabel[s4];
    outMeansLabel[d4 + 1] = meansLabel[s4 + 1];
    outMeansLabel[d4 + 2] = meansLabel[s4 + 2];

    outQuatMeta[d4] = quatMeta[s4];
    outQuatMeta[d4 + 1] = quatMeta[s4 + 1];
    outQuatMeta[d4 + 2] = quatMeta[s4 + 2];

    if (hasShN) {
      const oldLabel = meansLabel[s4 + 3] + ((flags & 1) ? (quatMeta[s4 + 3] << 16) : 0);
      const newLabel = labelRemap[oldLabel];
      outMeansLabel[d4 + 3] = newLabel & 0xFFFF;
      outQuatMeta[d4 + 3] = quatEncoding === 0 ? ((newFlags & 1) ? ((newLabel >>> 16) & 0xFF) : 0) : quatMeta[s4 + 3];
    } else {
      outMeansLabel[d4 + 3] = meansLabel[s4 + 3];
      outQuatMeta[d4 + 3] = quatMeta[s4 + 3];
    }

    outScale[d4] = scaleIdx[s4];
    outScale[d4 + 1] = scaleIdx[s4 + 1];
    outScale[d4 + 2] = scaleIdx[s4 + 2];
    outScale[d4 + 3] = scaleIdx[s4 + 3];

    outSh0[d4] = sh0Idx[s4];
    outSh0[d4 + 1] = sh0Idx[s4 + 1];
    outSh0[d4 + 2] = sh0Idx[s4 + 2];
    outSh0[d4 + 3] = sh0Idx[s4 + 3];
    dst++;
  }

  if (hasShN) {
    const outShC = new Uint8Array(outBuf.buffer, outBuf.byteOffset + outOff, shBytes);
    for (let c = 0; c < newShNCount; c++) {
      const srcBase = usedOldLabels[c] * shRowBytes;
      const dstBase = c * shRowBytes;
      outShC.set(shNCentroids.subarray(srcBase, srcBase + shRowBytes), dstBase);
    }
  }

  return { frameBuf: outBuf, inPoints: count, outPoints: kept, pruned: kept < count };
}

function decode4dv1ForCrop(raw) {
  if (raw.length < 32) throw new CropError('INVALID_INPUT', '4DV1 帧长度不足。');
  const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  if (view.getUint32(0, true) !== CHUNK4DV_MAGIC) throw new CropError('INVALID_INPUT', '无效的 4DV1 帧头。');
  const count = view.getUint32(4, true);
  const chunkCount = view.getUint32(8, true);
  const shBands = view.getUint8(12);
  const flags = view.getUint8(13);
  const chunkFloats = view.getUint8(14);
  const shCoeffs = SH_BAND_COEFFS[shBands];
  if (!(count > 0) || chunkCount !== Math.ceil(count / 256) || chunkFloats !== 20 || shCoeffs === undefined) {
    throw new CropError('INVALID_INPUT', '4DV1 帧头字段无效。');
  }
  const shDim = shCoeffs * 3;
  const expected = 32 + chunkCount * 80 + count * 16 + count * shDim;
  if (raw.length < expected) throw new CropError('INVALID_INPUT', '4DV1 帧数据被截断。');

  let off = 32;
  const chunks = new Float32Array(raw.buffer, raw.byteOffset + off, chunkCount * 20); off += chunkCount * 80;
  const packed = new Uint32Array(raw.buffer, raw.byteOffset + off, count * 4); off += count * 16;
  const rawSh = shDim > 0 ? new Uint8Array(raw.buffer, raw.byteOffset + off, count * shDim) : null;

  const srcIdx = new Uint32Array(count);
  const pos = new Float32Array(count * 3);
  const logScale = new Float32Array(count * 3);
  const quat = new Float32Array(count * 4);
  const rgb = new Float32Array(count * 3);
  const alpha = new Float32Array(count);
  // packFrameTo4dv1 always indexes shNFull at stride 45 (SH3 full layout), so store SH1/SH2/SH3 with stride 45.
  const shNFull = shDim > 0 ? new Float32Array(count * 45) : null;

  for (let i = 0; i < count; i++) {
    const c = (i >>> 8) * 20;
    const p3 = i * 3, p4 = i * 4;
    srcIdx[i] = i;

    const pw = packed[p4];
    pos[p3] = chunks[c] + (chunks[c + 3] - chunks[c]) * ((pw >>> 21) / 2047);
    pos[p3 + 1] = chunks[c + 1] + (chunks[c + 4] - chunks[c + 1]) * (((pw >>> 11) & 1023) / 1023);
    pos[p3 + 2] = chunks[c + 2] + (chunks[c + 5] - chunks[c + 2]) * ((pw & 2047) / 2047);

    const sw = packed[p4 + 2];
    logScale[p3] = chunks[c + 6] + (chunks[c + 9] - chunks[c + 6]) * ((sw >>> 21) / 2047);
    logScale[p3 + 1] = chunks[c + 7] + (chunks[c + 10] - chunks[c + 7]) * (((sw >>> 11) & 1023) / 1023);
    logScale[p3 + 2] = chunks[c + 8] + (chunks[c + 11] - chunks[c + 8]) * ((sw & 2047) / 2047);

    const rw = packed[p4 + 1];
    const kMax = rw >>> 30;
    const q0 = (((rw >>> 20) & 1023) / 1023 - 0.5) * 2 * INV_SQRT2;
    const q1 = (((rw >>> 10) & 1023) / 1023 - 0.5) * 2 * INV_SQRT2;
    const q2 = ((rw & 1023) / 1023 - 0.5) * 2 * INV_SQRT2;
    const m = Math.sqrt(Math.max(0, 1 - (q0 * q0 + q1 * q1 + q2 * q2)));
    if (kMax === 0) { quat[p4] = m; quat[p4 + 1] = q0; quat[p4 + 2] = q1; quat[p4 + 3] = q2; }
    else if (kMax === 1) { quat[p4] = q0; quat[p4 + 1] = m; quat[p4 + 2] = q1; quat[p4 + 3] = q2; }
    else if (kMax === 2) { quat[p4] = q0; quat[p4 + 1] = q1; quat[p4 + 2] = m; quat[p4 + 3] = q2; }
    else { quat[p4] = q0; quat[p4 + 1] = q1; quat[p4 + 2] = q2; quat[p4 + 3] = m; }

    const cw = packed[p4 + 3];
    rgb[p3] = chunks[c + 12] + (chunks[c + 15] - chunks[c + 12]) * ((cw >>> 24) / 255);
    rgb[p3 + 1] = chunks[c + 13] + (chunks[c + 16] - chunks[c + 13]) * (((cw >>> 16) & 255) / 255);
    rgb[p3 + 2] = chunks[c + 14] + (chunks[c + 17] - chunks[c + 14]) * (((cw >>> 8) & 255) / 255);
    alpha[i] = (cw & 255) / 255;

    if (shNFull) {
      const shLo = chunks[c + 18];
      const shSc = (chunks[c + 19] - shLo) / 255;
      const srcBase = i * shDim;
      const dstBase = i * 45;
      for (let k = 0; k < shDim; k++) shNFull[dstBase + k] = shLo + rawSh[srcBase + k] * shSc;
    }
  }
  return {
    evaluated: { count, srcIdx, pos, logScale, quat, rgb, alpha },
    shNFull,
    shBands,
    antialiased: (flags & 2) !== 0,
  };
}

function crop4dv1Frame(raw, opts, frameCtx, mortonScratch) {
  const dec = decode4dv1ForCrop(raw);
  const { evaluated, shNFull, shBands, antialiased } = dec;
  const count = evaluated.count;

  if (!opts.filterIsolated &&
      (((opts.mode === 'budget' || opts.mode === 'merge') && !(opts.maxPoints > 0)) ||
       (opts.mode === 'alpha' && !(opts.minAlpha > 0)))) {
    return { frameBuf: raw, inPoints: count, outPoints: count, pruned: false };
  }

  if (opts.mode === 'merge') {
    const cap = Math.floor(Number(opts.maxPoints) || 0);
    let isoRemoved = 0;
    if (opts.filterIsolated) {
      const iso = buildIsolatedOutlierMask({ count, pos: evaluated.pos, alpha: evaluated.alpha });
      if (iso) {
        isoRemoved = iso.removed;
        for (let i = 0; i < count; i++) if (!iso.keepMask[i]) evaluated.alpha[i] = 0;
      }
    }
    let visibleCount = 0;
    for (let i = 0; i < count; i++) {
      if (evaluated.alpha[i] >= MIN_VISIBLE_ALPHA) visibleCount++;
    }
    if (cap > 0 && visibleCount <= cap && isoRemoved === 0) {
      return { frameBuf: raw, inPoints: count, outPoints: count, pruned: false };
    }
    const effCap = cap > 0 ? cap : visibleCount;
    if (effCap <= 0) {
      throw new CropError('EMPTY_CROP', `第 ${frameCtx.frameNumber} 帧合并后剩余 0 个点。`);
    }
    const shDim = SH_BAND_COEFFS[shBands] * 3;
    const merged = mergeGaussiansToBudget({
      count,
      pos: evaluated.pos,
      logScale: evaluated.logScale,
      quat: evaluated.quat,
      rgb: evaluated.rgb,
      alpha: evaluated.alpha,
      shN: shNFull,
      shDim,
      shStride: shDim > 0 ? 45 : 0,
      maxPoints: effCap,
      ...(opts.mergeOpts || {}),
    });
    if (merged.count <= 0) {
      throw new CropError('EMPTY_CROP', `第 ${frameCtx.frameNumber} 帧合并后剩余 0 个点。`);
    }
    const M = merged.count;
    const srcIdx = new Uint32Array(M);
    for (let i = 0; i < M; i++) srcIdx[i] = i;
    let mergedSh45 = null;
    if (shDim > 0 && merged.shN) {
      mergedSh45 = new Float32Array(M * 45);
      for (let i = 0; i < M; i++) {
        const sBase = i * shDim, dBase = i * 45;
        for (let d = 0; d < shDim; d++) mergedSh45[dBase + d] = merged.shN[sBase + d];
      }
    }
    const order = mortonOrder(merged.pos, M, mortonScratch);
    const frameBuf = packFrameTo4dv1(
      { count: M, srcIdx, pos: merged.pos, logScale: merged.logScale, quat: merged.quat, rgb: merged.rgb, alpha: merged.alpha },
      order,
      mergedSh45,
      shBands
    );
    if (antialiased) frameBuf[13] |= 2;
    return { frameBuf, inPoints: count, outPoints: M, pruned: M < count };
  }

  const validMask = new Uint8Array(count);
  for (let i = 0; i < count; i++) {
    const p3 = i * 3;
    if (Number.isFinite(evaluated.pos[p3] + evaluated.pos[p3 + 1] + evaluated.pos[p3 + 2] + evaluated.alpha[i])) {
      validMask[i] = 1;
    }
  }
  if (opts.filterIsolated) {
    const iso = buildIsolatedOutlierMask({ count, pos: evaluated.pos, alpha: evaluated.alpha, validMask });
    if (iso) {
      for (let i = 0; i < count; i++) if (!iso.keepMask[i]) validMask[i] = 0;
    }
  }

  const res = buildCropKeepMask({
    count,
    pos: evaluated.pos,
    logScale: evaluated.logScale,
    alpha: evaluated.alpha,
    validMask,
    mode: opts.mode,
    maxPoints: opts.maxPoints,
    minAlpha: opts.minAlpha,
  });

  if (res.keptCount <= 0) {
    throw new CropError(
      'EMPTY_CROP',
      `第 ${frameCtx.frameNumber} 帧（sourceFrame=${frameCtx.sourceFrame}）裁剪后剩余 0 个点，请调低阈值或放宽裁剪参数。`
    );
  }
  if (res.untouched) {
    return { frameBuf: raw, inPoints: count, outPoints: count, pruned: false };
  }

  const compacted = compactEvaluatedFrame(evaluated, res);
  const order = mortonOrder(compacted.pos, compacted.count, mortonScratch);
  const frameBuf = packFrameTo4dv1(compacted, order, shNFull, shBands);
  if (antialiased) frameBuf[13] |= 2;
  return { frameBuf, inPoints: count, outPoints: compacted.count, pruned: compacted.count < count };
}

function normalizeCropOptions(opts = {}) {
  const rawMode = opts.mode || 'budget';
  if (!['budget', 'alpha', 'merge'].includes(rawMode)) {
    throw new CropError('INVALID_PARAMS', `不支持的裁剪模式: ${rawMode}（仅支持 budget、merge 或 alpha）。`);
  }
  const mode = rawMode;
  const maxPoints = (mode === 'budget' || mode === 'merge') ? Math.floor(Number(opts.maxPoints) || 0) : 0;
  const minAlpha = mode === 'alpha' ? Number(opts.minAlpha) || 0 : 0;
  if (!Number.isFinite(maxPoints) || maxPoints < 0) {
    throw new CropError('INVALID_PARAMS', '点数预算上限必须为非负整数。');
  }
  if (!Number.isFinite(minAlpha) || minAlpha < 0 || minAlpha > 1) {
    throw new CropError('INVALID_PARAMS', 'Alpha 阈值必须在 0 到 1 之间。');
  }
  const startFrame = opts.startFrame != null && opts.startFrame !== '' ? Math.floor(Number(opts.startFrame)) : null;
  const endFrame = opts.endFrame != null && opts.endFrame !== '' ? Math.floor(Number(opts.endFrame)) : null;
  if (startFrame !== null && (!Number.isSafeInteger(startFrame) || startFrame < 1)) {
    throw new CropError('INVALID_PARAMS', '起始帧必须为大于等于 1 的整数。');
  }
  if (endFrame !== null && (!Number.isSafeInteger(endFrame) || endFrame < 1)) {
    throw new CropError('INVALID_PARAMS', '结束帧必须为大于等于 1 的整数。');
  }
  if (startFrame !== null && endFrame !== null && startFrame > endFrame) {
    throw new CropError('INVALID_PARAMS', '起始帧不能大于结束帧。');
  }
  let jobs = null;
  if (opts.jobs != null && opts.jobs !== '') {
    const parsedJobs = Number(opts.jobs);
    if (!Number.isSafeInteger(parsedJobs) || parsedJobs < 1 || parsedJobs > 64) {
      throw new CropError('INVALID_PARAMS', '并行工作线程数 (--jobs) 必须为 1 到 64 之间的整数。');
    }
    jobs = parsedJobs;
  }
  const rawBackend = opts.backend == null || opts.backend === '' ? 'auto' : String(opts.backend).toLowerCase();
  if (!['auto', 'gpu', 'cpu'].includes(rawBackend)) {
    throw new CropError('INVALID_PARAMS', `不支持的计算后端 (--backend): ${opts.backend}（仅支持 auto、gpu 或 cpu）。`);
  }
  return {
    mode,
    maxPoints,
    minAlpha,
    filterIsolated: Boolean(opts.filterIsolated),
    startFrame,
    endFrame,
    name: typeof opts.name === 'string' && opts.name.trim() ? opts.name.trim() : null,
    overwrite: Boolean(opts.overwrite),
    jobs,
    backend: rawBackend,
    mergeOpts: opts.mergeOpts && typeof opts.mergeOpts === 'object' ? opts.mergeOpts : null,
  };
}

function resolveEffectiveJobs(frameCount, opts) {
  if (frameCount <= 1) return 1;
  if (opts.jobs != null) return Math.min(frameCount, opts.jobs);
  const autoCap = Math.max(1, Math.min((os.cpus()?.length || 1) - 1, 8));
  if (opts.mode === 'merge') return Math.min(frameCount, autoCap);
  // Avoid worker startup cost on tiny 2-3 frame budget/alpha crops; parallelize larger sequences automatically.
  return frameCount >= 4 ? Math.min(frameCount, autoCap) : 1;
}

function processSingleFrame(codec, raw, opts, frameCtx, mortonScratch) {
  if (codec === 'ply') return cropPlyFrame(raw, opts, frameCtx);
  if (codec === 'sog-quantized') return cropSog2Frame(raw, opts, frameCtx);
  return crop4dv1Frame(raw, opts, frameCtx, mortonScratch);
}

function prepareCropContext(inputPath, outputPath, opts) {
  const resolvedIn = path.resolve(inputPath);
  const resolvedOut = path.resolve(outputPath);

  if (resolvedIn.toLowerCase() === resolvedOut.toLowerCase()) {
    throw new CropError('SAME_PATH', '输出路径不能与源 .gsseq 文件相同，禁止覆盖源文件。');
  }
  if (!fs.existsSync(resolvedIn)) {
    throw new CropError('NOT_FOUND', `源 .gsseq 文件不存在: ${resolvedIn}`);
  }
  if (!opts.overwrite && fs.existsSync(resolvedOut)) {
    throw new CropError('TARGET_EXISTS', `目标文件已存在，为防误覆盖已拒绝写入: ${path.basename(resolvedOut)}`);
  }

  const inStat = fs.statSync(resolvedIn);
  const inFd = fs.openSync(resolvedIn, 'r');
  try {
    const hdr = readGsseqHeader(inFd, inStat.size);
    const supported =
      (hdr.version === 1 && hdr.codec === 'ply') ||
      (hdr.version === 2 && hdr.codec === 'sog-quantized') ||
      (hdr.version === 4 && hdr.codec === 'chunk-4dv');
    if (!supported) {
      throw new CropError(
        'UNSUPPORTED_CODEC',
        `暂不支持 v${hdr.version} (${hdr.codec}) 格式的点云裁剪落盘，仅支持 v1 PLY / v2 SOG2 / v4 4DV1。`
      );
    }

    const totalSourceFrames = hdr.frames.length;
    const startIdx = (opts.startFrame ?? 1) - 1;
    const endIdx = (opts.endFrame ?? totalSourceFrames) - 1;
    if (startIdx < 0 || endIdx >= totalSourceFrames || startIdx > endIdx) {
      throw new CropError(
        'INVALID_PARAMS',
        `帧范围 ${startIdx + 1}–${endIdx + 1} 超出源序列范围（共 ${totalSourceFrames} 帧）。`
      );
    }
    const selectedFrames = hdr.frames.slice(startIdx, endIdx + 1);
    const outName = opts.name || path.basename(resolvedOut).replace(/\.(gsseq|gseq)$/i, '') || hdr.name || 'cropped';
    const outFps = Number.isFinite(hdr.fps) && hdr.fps > 0 ? hdr.fps : 25;
    const reservedDataStart = align8(8 + Math.max(4096, selectedFrames.length * 160 + 2048));
    const reservedHeaderLen = reservedDataStart - 8;

    return {
      resolvedIn,
      resolvedOut,
      inStat,
      inFd,
      hdr,
      totalSourceFrames,
      startIdx,
      endIdx,
      selectedFrames,
      outName,
      outFps,
      reservedDataStart,
      reservedHeaderLen,
    };
  } catch (err) {
    try { fs.closeSync(inFd); } catch {}
    throw err;
  }
}

function createOrderedFrameWriter(outFd, reservedDataStart) {
  const padZero = Buffer.alloc(8);
  let cursor = reservedDataStart;
  const outFrames = [];
  let sourceTotalPoints = 0;
  let croppedTotalPoints = 0;
  let sourceFirstFramePoints = 0;
  let croppedFirstFramePoints = 0;
  let sourcePeakPoints = 0;
  let croppedPeakPoints = 0;
  let prunedFrames = 0;

  return {
    writeFrame(index, frameCtx, frameBuf, inPoints, outPoints, pruned) {
      writeAll(outFd, frameBuf, cursor);
      const nextCursor = align8(cursor + frameBuf.length);
      const padLen = nextCursor - (cursor + frameBuf.length);
      if (padLen > 0) writeAll(outFd, padZero.subarray(0, padLen), cursor + frameBuf.length);

      outFrames.push({
        sourceFrame: frameCtx.sourceFrame,
        offset: cursor,
        byteLength: frameBuf.length,
        points: outPoints,
      });
      cursor = nextCursor;

      sourceTotalPoints += inPoints;
      croppedTotalPoints += outPoints;
      if (index === 0) {
        sourceFirstFramePoints = inPoints;
        croppedFirstFramePoints = outPoints;
      }
      if (inPoints > sourcePeakPoints) sourcePeakPoints = inPoints;
      if (outPoints > croppedPeakPoints) croppedPeakPoints = outPoints;
      if (pruned) prunedFrames++;
    },
    getStats() {
      return {
        outFrames,
        sourceTotalPoints,
        croppedTotalPoints,
        sourceFirstFramePoints,
        croppedFirstFramePoints,
        sourcePeakPoints,
        croppedPeakPoints,
        prunedFrames,
      };
    },
  };
}

function commitCroppedOutput({ ctx, opts, outFd, tmpPath, writer, t0, effectiveJobs, backendInfo = null }) {
  const { hdr, outName, outFps, reservedHeaderLen, resolvedOut, inStat, startIdx, endIdx, totalSourceFrames } = ctx;
  const stats = writer.getStats();
  const outHdr = {
    version: hdr.version,
    codec: hdr.codec,
    compression: 'none',
    name: outName,
    fps: outFps,
    frameCount: stats.outFrames.length,
    frames: stats.outFrames,
  };
  const jsonBuf = Buffer.from(JSON.stringify(outHdr), 'utf8');
  if (jsonBuf.length > reservedHeaderLen) {
    throw new CropError('INTERNAL', `文件头长度超出预留空间 (${jsonBuf.length} > ${reservedHeaderLen})。`);
  }
  const headerBuf = Buffer.alloc(reservedHeaderLen, 0x20);
  jsonBuf.copy(headerBuf, 0);
  const lenBuf = Buffer.allocUnsafe(4);
  lenBuf.writeUInt32LE(reservedHeaderLen, 0);

  const tFsync0 = performance.now();
  writeAll(outFd, GSEQ_MAGIC, 0);
  writeAll(outFd, lenBuf, 4);
  writeAll(outFd, headerBuf, 8);
  fs.fsyncSync(outFd);
  fs.closeSync(outFd);
  const headerFsyncMs = +(performance.now() - tFsync0).toFixed(2);

  if (!opts.overwrite && fs.existsSync(resolvedOut)) {
    throw new CropError('TARGET_EXISTS', `目标文件已存在，为防误覆盖已拒绝写入: ${path.basename(resolvedOut)}`);
  }
  fs.renameSync(tmpPath, resolvedOut);

  const tHash0 = performance.now();
  const sha256 = crypto.createHash('sha256');
  const outStat = fs.statSync(resolvedOut);
  const hashFd = fs.openSync(resolvedOut, 'r');
  try {
    const chunk = Buffer.allocUnsafe(1024 * 1024);
    let pos = 0;
    while (pos < outStat.size) {
      const n = fs.readSync(hashFd, chunk, 0, Math.min(chunk.length, outStat.size - pos), pos);
      if (n <= 0) break;
      sha256.update(chunk.subarray(0, n));
      pos += n;
    }
  } finally {
    fs.closeSync(hashFd);
  }
  const sha256Ms = +(performance.now() - tHash0).toFixed(2);

  const prunedPoints = Math.max(0, stats.sourceTotalPoints - stats.croppedTotalPoints);
  const prunedRatio = stats.sourceTotalPoints > 0 ? +(prunedPoints / stats.sourceTotalPoints).toFixed(6) : 0;
  const prunedPct = stats.sourceTotalPoints > 0 ? +((prunedPoints * 100) / stats.sourceTotalPoints).toFixed(2) : 0;
  const elapsedMs = Date.now() - t0;

  const summary = {
    ok: true,
    version: hdr.version,
    codec: hdr.codec,
    name: outName,
    fps: outFps,
    outputPath: resolvedOut,
    mode: opts.mode,
    backendRequested: opts.backend,
    backendUsed: backendInfo?.backendUsed || 'cpu',
    jobs: effectiveJobs,
    maxPoints: opts.maxPoints,
    minAlpha: opts.minAlpha,
    filterIsolated: Boolean(opts.filterIsolated),
    frameRange: {
      startFrame: startIdx + 1,
      endFrame: endIdx + 1,
      sourceTotalFrames: totalSourceFrames,
    },
    frameCount: stats.outFrames.length,
    sourceTotalPoints: stats.sourceTotalPoints,
    croppedTotalPoints: stats.croppedTotalPoints,
    sourceFirstFramePoints: stats.sourceFirstFramePoints,
    croppedFirstFramePoints: stats.croppedFirstFramePoints,
    sourcePeakPoints: stats.sourcePeakPoints,
    croppedPeakPoints: stats.croppedPeakPoints,
    prunedPoints,
    prunedRatio,
    prunedPct,
    prunedFrames: stats.prunedFrames,
    sourceBytes: inStat.size,
    outputBytes: outStat.size,
    outputMiB: +(outStat.size / 1048576).toFixed(2),
    elapsedMs,
    elapsedSec: +(elapsedMs / 1000).toFixed(2),
    sha256: sha256.digest('hex'),
  };
  if (backendInfo?.backendFallbackReason) {
    summary.backendFallbackReason = backendInfo.backendFallbackReason;
  }
  if (backendInfo?.gpuDevice) {
    summary.gpuDevice = backendInfo.gpuDevice;
  }
  if (backendInfo?.gpuTimings) {
    summary.gpuTimings = {
      ...backendInfo.gpuTimings,
      headerFsyncMs,
      sha256Ms,
    };
  }
  return summary;
}

function cropGsseqFile(inputPath, outputPath, rawOpts = {}) {
  const opts = normalizeCropOptions(rawOpts);
  const t0 = Date.now();
  const ctx = prepareCropContext(inputPath, outputPath, opts);
  const tmpPath = `${ctx.resolvedOut}.${crypto.randomUUID()}.tmp`;
  let outFd = null;

  try {
    fs.mkdirSync(path.dirname(ctx.resolvedOut), { recursive: true });
    outFd = fs.openSync(tmpPath, 'wx');
    const writer = createOrderedFrameWriter(outFd, ctx.reservedDataStart);
    const mortonScratch = {};

    for (let i = 0; i < ctx.selectedFrames.length; i++) {
      const f = ctx.selectedFrames[i];
      const raw = readExact(ctx.inFd, f.byteLength, f.offset);
      const frameCtx = { frameNumber: ctx.startIdx + i + 1, sourceFrame: f.sourceFrame ?? (ctx.startIdx + i) };
      const cropped = processSingleFrame(ctx.hdr.codec, raw, opts, frameCtx, mortonScratch);
      writer.writeFrame(i, frameCtx, cropped.frameBuf, cropped.inPoints, cropped.outPoints, cropped.pruned);
    }

    const fdToClose = outFd;
    outFd = null;
    return commitCroppedOutput({ ctx, opts, outFd: fdToClose, tmpPath, writer, t0, effectiveJobs: 1 });
  } finally {
    try { fs.closeSync(ctx.inFd); } catch {}
    if (outFd !== null) try { fs.closeSync(outFd); } catch {}
    if (fs.existsSync(tmpPath)) try { fs.unlinkSync(tmpPath); } catch {}
  }
}

async function runGpuMergeCrop(ctx, opts, t0) {
  const tStartup0 = performance.now();
  const gpuSession = await createGpuSession({ allowAutoBuild: true });
  const startupMs = +(performance.now() - tStartup0).toFixed(2);
  const tmpPath = `${ctx.resolvedOut}.${crypto.randomUUID()}.tmp`;
  let outFd = null;

  try {
    fs.mkdirSync(path.dirname(ctx.resolvedOut), { recursive: true });

    if (ctx.hdr.codec === 'chunk-4dv') {
      // Create temp file atomically via exclusive open, then close so CUDA C++ pipelined I/O can write frames directly.
      fs.closeSync(fs.openSync(tmpPath, 'wx'));
      const sliceRes = await gpuSession.processV4Slice({
        inputPath: ctx.resolvedIn,
        outputTmpPath: tmpPath,
        reservedDataStart: ctx.reservedDataStart,
        frames: ctx.selectedFrames,
        maxPoints: opts.maxPoints,
        mergeOpts: { ...(opts.mergeOpts || {}), filterIsolated: Boolean(opts.filterIsolated) },
      });

      const outFrames = [];
      let sourceTotalPoints = 0;
      let croppedTotalPoints = 0;
      let sourceFirstFramePoints = 0;
      let croppedFirstFramePoints = 0;
      let sourcePeakPoints = 0;
      let croppedPeakPoints = 0;
      let prunedFrames = 0;

      for (let i = 0; i < sliceRes.results.length; i++) {
        const r = sliceRes.results[i];
        const f = ctx.selectedFrames[i];
        const sourceFrame = f.sourceFrame ?? (ctx.startIdx + i);
        outFrames.push({
          sourceFrame,
          offset: r.outOffset,
          byteLength: r.outByteLength,
          points: r.outPoints,
        });
        sourceTotalPoints += r.inPoints;
        croppedTotalPoints += r.outPoints;
        if (i === 0) {
          sourceFirstFramePoints = r.inPoints;
          croppedFirstFramePoints = r.outPoints;
        }
        if (r.inPoints > sourcePeakPoints) sourcePeakPoints = r.inPoints;
        if (r.outPoints > croppedPeakPoints) croppedPeakPoints = r.outPoints;
        if (r.pruned) prunedFrames++;
      }

      const sliceWriter = {
        getStats: () => ({
          outFrames,
          sourceTotalPoints,
          croppedTotalPoints,
          sourceFirstFramePoints,
          croppedFirstFramePoints,
          sourcePeakPoints,
          croppedPeakPoints,
          prunedFrames,
        }),
      };

      outFd = fs.openSync(tmpPath, 'r+');
      const fdToClose = outFd;
      outFd = null;
      const gt = sliceRes.timings;
      return commitCroppedOutput({
        ctx,
        opts,
        outFd: fdToClose,
        tmpPath,
        writer: sliceWriter,
        t0,
        effectiveJobs: 1,
        backendInfo: {
          backendUsed: 'gpu',
          gpuDevice: gpuSession.deviceInfo?.device || 'CUDA GPU',
          gpuTimings: {
            startupMs,
            diskReadMs: +gt.diskReadMs.toFixed(2),
            h2dMs: +gt.h2dMs.toFixed(2),
            decodeMs: +gt.decodeMs.toFixed(2),
            mergeMs: +gt.mergeMs.toFixed(2),
            repackMs: +gt.repackMs.toFixed(2),
            d2hMs: +gt.d2hMs.toFixed(2),
            diskWriteMs: +gt.diskWriteMs.toFixed(2),
            peakVramMiB: +(gt.peakVramBytes / 1048576).toFixed(1),
          },
        },
      });
    }

    // v1 PLY & v2 SOG2: reuse the single persistent GPU session across all frames
    outFd = fs.openSync(tmpPath, 'wx');
    const writer = createOrderedFrameWriter(outFd, ctx.reservedDataStart);
    let h2dMs = 0, decodeMs = 0, mergeMs = 0, repackMs = 0, d2hMs = 0, peakVramBytes = 0;

    for (let i = 0; i < ctx.selectedFrames.length; i++) {
      const f = ctx.selectedFrames[i];
      const raw = readExact(ctx.inFd, f.byteLength, f.offset);
      const frameCtx = { frameNumber: ctx.startIdx + i + 1, sourceFrame: f.sourceFrame ?? (ctx.startIdx + i) };
      const cropped = ctx.hdr.codec === 'ply'
        ? await mergePlyFrameGpu(raw, opts, frameCtx, gpuSession)
        : await mergeSog2FrameGpu(raw, opts, frameCtx, gpuSession);
      writer.writeFrame(i, frameCtx, cropped.frameBuf, cropped.inPoints, cropped.outPoints, cropped.pruned);
      if (cropped.gpuStats) {
        h2dMs += cropped.gpuStats.h2dMs || 0;
        decodeMs += cropped.gpuStats.decodeMs || 0;
        mergeMs += cropped.gpuStats.mergeMs || 0;
        repackMs += cropped.gpuStats.repackMs || 0;
        d2hMs += cropped.gpuStats.d2hMs || 0;
        if ((cropped.gpuStats.peakVramBytes || 0) > peakVramBytes) peakVramBytes = cropped.gpuStats.peakVramBytes;
      }
    }

    const fdToClose = outFd;
    outFd = null;
    return commitCroppedOutput({
      ctx,
      opts,
      outFd: fdToClose,
      tmpPath,
      writer,
      t0,
      effectiveJobs: 1,
      backendInfo: {
        backendUsed: 'gpu',
        gpuDevice: gpuSession.deviceInfo?.device || 'CUDA GPU',
        gpuTimings: {
          startupMs,
          h2dMs: +h2dMs.toFixed(2),
          decodeMs: +decodeMs.toFixed(2),
          mergeMs: +mergeMs.toFixed(2),
          repackMs: +repackMs.toFixed(2),
          d2hMs: +d2hMs.toFixed(2),
          peakVramMiB: +(peakVramBytes / 1048576).toFixed(1),
        },
      },
    });
  } finally {
    await gpuSession.close();
    if (outFd !== null) try { fs.closeSync(outFd); } catch {}
    if (fs.existsSync(tmpPath)) try { fs.unlinkSync(tmpPath); } catch {}
  }
}

async function cropGsseqFileAsync(inputPath, outputPath, rawOpts = {}) {
  const opts = normalizeCropOptions(rawOpts);
  const t0 = Date.now();
  const ctx = prepareCropContext(inputPath, outputPath, opts);
  const totalFrames = ctx.selectedFrames.length;
  let backendFallbackReason = null;

  // Attempt CUDA GPU backend for --mode merge when --backend is auto or gpu
  if (opts.mode === 'merge' && opts.backend !== 'cpu') {
    try {
      const gpuResult = await runGpuMergeCrop(ctx, opts, t0);
      try { fs.closeSync(ctx.inFd); } catch {}
      return gpuResult;
    } catch (err) {
      if (err instanceof CropError && ['EMPTY_CROP', 'INVALID_INPUT', 'TARGET_EXISTS'].includes(err.code)) {
        try { fs.closeSync(ctx.inFd); } catch {}
        throw err;
      }
      if (err?.code === 'EMPTY_CROP') {
        try { fs.closeSync(ctx.inFd); } catch {}
        throw new CropError('EMPTY_CROP', err.message || '合并后剩余 0 个点。');
      }
      if (opts.backend === 'gpu') {
        try { fs.closeSync(ctx.inFd); } catch {}
        throw new CropError('GPU_UNAVAILABLE', `GPU 加速后端不可用或执行失败: ${err?.message || err}`);
      }
      backendFallbackReason = err?.message || String(err);
      process.stderr.write(`[crop-gsseq] GPU 加速不可用，已自动回退至 CPU 后端: ${backendFallbackReason}\n`);
    }
  }

  const effectiveJobs = resolveEffectiveJobs(totalFrames, opts);
  const cpuBackendInfo = { backendUsed: 'cpu', backendFallbackReason };

  // Zero-overhead synchronous main-thread path for single-frame or --jobs 1
  if (effectiveJobs <= 1) {
    const tmpPath = `${ctx.resolvedOut}.${crypto.randomUUID()}.tmp`;
    let outFd = null;
    try {
      fs.mkdirSync(path.dirname(ctx.resolvedOut), { recursive: true });
      outFd = fs.openSync(tmpPath, 'wx');
      const writer = createOrderedFrameWriter(outFd, ctx.reservedDataStart);
      const mortonScratch = {};
      for (let i = 0; i < totalFrames; i++) {
        const f = ctx.selectedFrames[i];
        const raw = readExact(ctx.inFd, f.byteLength, f.offset);
        const frameCtx = { frameNumber: ctx.startIdx + i + 1, sourceFrame: f.sourceFrame ?? (ctx.startIdx + i) };
        const cropped = processSingleFrame(ctx.hdr.codec, raw, opts, frameCtx, mortonScratch);
        writer.writeFrame(i, frameCtx, cropped.frameBuf, cropped.inPoints, cropped.outPoints, cropped.pruned);
      }
      const fdToClose = outFd;
      outFd = null;
      return commitCroppedOutput({ ctx, opts, outFd: fdToClose, tmpPath, writer, t0, effectiveJobs: 1, backendInfo: cpuBackendInfo });
    } finally {
      try { fs.closeSync(ctx.inFd); } catch {}
      if (outFd !== null) try { fs.closeSync(outFd); } catch {}
      if (fs.existsSync(tmpPath)) try { fs.unlinkSync(tmpPath); } catch {}
    }
  }

  const tmpPath = `${ctx.resolvedOut}.${crypto.randomUUID()}.tmp`;
  let outFd = null;
  const workers = [];

  try {
    fs.mkdirSync(path.dirname(ctx.resolvedOut), { recursive: true });
    outFd = fs.openSync(tmpPath, 'wx');
    const writer = createOrderedFrameWriter(outFd, ctx.reservedDataStart);

    // Bounded in-flight window prevents unbounded heap growth on 550+ frame sequences
    const maxInFlightWindow = Math.max(effectiveJobs * 2, effectiveJobs + 4);

    await new Promise((resolve, reject) => {
      let nextDispatchIdx = 0;
      let nextWriteIdx = 0;
      let settled = false;
      const idleWorkers = [];
      const completed = new Map();

      const fail = err => {
        if (settled) return;
        settled = true;
        completed.clear();
        reject(err);
      };

      const dispatch = () => {
        while (
          !settled &&
          idleWorkers.length > 0 &&
          nextDispatchIdx < totalFrames &&
          (nextDispatchIdx - nextWriteIdx) < maxInFlightWindow
        ) {
          const worker = idleWorkers.pop();
          const idx = nextDispatchIdx++;
          const f = ctx.selectedFrames[idx];
          const frameCtx = { frameNumber: ctx.startIdx + idx + 1, sourceFrame: f.sourceFrame ?? (ctx.startIdx + idx) };
          let rawAb;
          try {
            rawAb = readExactArrayBuffer(ctx.inFd, f.byteLength, f.offset);
          } catch (err) {
            fail(err);
            return;
          }
          worker.postMessage({ idx, frameCtx, rawAb }, [rawAb]);
        }
      };

      const drainOrdered = () => {
        while (!settled && completed.has(nextWriteIdx)) {
          const item = completed.get(nextWriteIdx);
          completed.delete(nextWriteIdx);
          try {
            writer.writeFrame(
              nextWriteIdx,
              item.frameCtx,
              Buffer.from(item.outAb),
              item.inPoints,
              item.outPoints,
              item.pruned
            );
          } catch (err) {
            fail(err);
            return;
          }
          nextWriteIdx++;
        }
        if (!settled && nextWriteIdx === totalFrames) {
          settled = true;
          resolve();
        }
      };

      for (let w = 0; w < effectiveJobs; w++) {
        const worker = new Worker(__filename, {
          workerData: {
            cropWorker: true,
            codec: ctx.hdr.codec,
            opts,
          },
        });
        workers.push(worker);
        idleWorkers.push(worker);

        worker.on('message', msg => {
          if (settled) return;
          if (!msg || !msg.ok) {
            fail(new CropError(msg?.code || 'INTERNAL', msg?.message || '并行工作线程执行失败。'));
            return;
          }
          completed.set(msg.idx, msg);
          drainOrdered();
          if (!settled) {
            idleWorkers.push(worker);
            dispatch();
          }
        });

        worker.on('error', err => {
          fail(err instanceof CropError ? err : new CropError('INTERNAL', err?.message || String(err)));
        });

        worker.on('exit', code => {
          if (!settled && nextWriteIdx < totalFrames) {
            fail(new CropError('INTERNAL', `并行工作线程异常退出 (exit=${code})。`));
          }
        });
      }

      dispatch();
    });

    const fdToClose = outFd;
    outFd = null;
    return commitCroppedOutput({ ctx, opts, outFd: fdToClose, tmpPath, writer, t0, effectiveJobs, backendInfo: cpuBackendInfo });
  } finally {
    if (workers.length > 0) {
      await Promise.allSettled(workers.map(w => w.terminate()));
    }
    try { fs.closeSync(ctx.inFd); } catch {}
    if (outFd !== null) try { fs.closeSync(outFd); } catch {}
    if (fs.existsSync(tmpPath)) try { fs.unlinkSync(tmpPath); } catch {}
  }
}

function runWorkerLoop() {
  const { codec, opts } = workerData;
  const mortonScratch = {};
  parentPort.on('message', msg => {
    try {
      const raw = Buffer.from(msg.rawAb);
      const cropped = processSingleFrame(codec, raw, opts, msg.frameCtx, mortonScratch);
      const outAb = bufferToStandaloneArrayBuffer(cropped.frameBuf);
      parentPort.postMessage(
        {
          ok: true,
          idx: msg.idx,
          frameCtx: msg.frameCtx,
          inPoints: cropped.inPoints,
          outPoints: cropped.outPoints,
          pruned: cropped.pruned,
          outAb,
        },
        [outAb]
      );
    } catch (err) {
      parentPort.postMessage({
        ok: false,
        idx: msg.idx,
        code: err instanceof CropError ? err.code : 'INTERNAL',
        message: err?.message || String(err),
      });
    }
  });
}

async function main() {
  const args = process.argv.slice(2);
  let inputPath = null;
  let outputPath = null;
  let mode = 'budget';
  let maxPoints = 0;
  let minAlpha = 0;
  let filterIsolated = false;
  let startFrame = null;
  let endFrame = null;
  let name = null;
  let overwrite = false;
  let jobs = null;
  let backend = 'auto';
  let jsonOut = false;

  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '-o' || a === '--output') outputPath = args[++i];
    else if (a === '--mode') mode = args[++i];
    else if (a === '--max-points') maxPoints = Number(args[++i]);
    else if (a === '--min-alpha') minAlpha = Number(args[++i]);
    else if (a === '--filter-isolated') filterIsolated = true;
    else if (a === '--start-frame') startFrame = Number(args[++i]);
    else if (a === '--end-frame') endFrame = Number(args[++i]);
    else if (a === '--name') name = args[++i];
    else if (a === '--overwrite') overwrite = true;
    else if (a === '-j' || a === '--jobs') jobs = Number(args[++i]);
    else if (a === '--backend') backend = args[++i];
    else if (a === '--json') jsonOut = true;
    else if (!inputPath && !a.startsWith('-')) inputPath = a;
    else throw new CropError('INVALID_PARAMS', `未知参数: ${a}`);
  }

  if (!inputPath) {
    console.error(
      'Usage: node tools/converters/crop-gsseq.cjs <in.gsseq> -o <out.gsseq> ' +
      '[--mode budget|merge|alpha] [--backend auto|gpu|cpu] [--max-points N] [--min-alpha A] [--filter-isolated] ' +
      '[--start-frame N] [--end-frame N] [--jobs N] [--name <name>] [--overwrite] [--json]'
    );
    process.exit(2);
  }
  const resolvedIn = path.resolve(inputPath);
  const defaultOut = resolvedIn.replace(/\.(gsseq|gseq)$/i, '') + '_cropped.gsseq';
  const summary = await cropGsseqFileAsync(resolvedIn, outputPath || defaultOut, {
    mode, maxPoints, minAlpha, filterIsolated, startFrame, endFrame, name, overwrite, jobs, backend,
  });
  console.log(JSON.stringify(summary, null, jsonOut ? 0 : 2));
}

if (!isMainThread && workerData && workerData.cropWorker) {
  runWorkerLoop();
} else if (isMainThread && require.main === module) {
  main().catch(err => {
    const payload = {
      ok: false,
      code: err instanceof CropError ? err.code : 'INTERNAL',
      error: err?.message || String(err),
    };
    console.error(JSON.stringify(payload));
    process.exit(1);
  });
}

module.exports = {
  CropError,
  cropGsseqFile,
  cropGsseqFileAsync,
  resolveEffectiveJobs,
  cropPlyFrame,
  cropSog2Frame,
  crop4dv1Frame,
  buildCropKeepMask,
};

/**
 * Pure-Web Clean Exporter (Zero serve.py / Zero Native Binary Dependency).
 *
 * Physically strips all splats flagged with SPLAT_DELETED (bit 8) and re-encodes
 * faithfully into the source asset format directly in the browser:
 *   - Static .ply (and transcoded single-frame .sog/.spz/.splat/.compressed.ply -> clean .ply)
 *   - Dynamic 4D .ftc (FTC1 single-clip and multi-segment sequence, 100% compliant with validateFtcHeader)
 *   - Multi-frame .gsseq (v1 PLY / v2 SOG2 / v4 4DV1) via streaming FileSystemWritableFileStream
 *     (showSaveFilePicker) with Blob <a download> fallback + one-click local replay handle!
 */

import { SPLAT_DELETED } from './state-store.js';

const GSEQ_MAGIC_BYTES = new Uint8Array([0x47, 0x53, 0x45, 0x51]); // 'GSEQ'
const SOG2_MAGIC = 0x32474F53;
const CHUNK4DV_MAGIC = 0x31564434;
const FTC1_MAGIC = 0x31435446;
const CHUNK_SIZE = 256;
const CHUNK_FLOATS = 20;
const SH_BAND_COEFFS = [0, 3, 8, 15];
const INV_SQRT2 = Math.SQRT1_2;
const PAD_ZERO = new Uint8Array(8);
const textDecoder = new TextDecoder('utf-8');
const textEncoder = new TextEncoder();

const PLY_TYPE_SIZES = {
  char: 1, int8: 1, uchar: 1, uint8: 1,
  short: 2, int16: 2, ushort: 2, uint16: 2,
  int: 4, int32: 4, uint: 4, uint32: 4,
  float: 4, float32: 4, double: 8, float64: 8,
};

function align8(v) {
  const rem = v % 8;
  return rem === 0 ? v : v + (8 - rem);
}

// ---------------------------------------------------------------------------
// Native Browser Gzip / Gunzip (with optional Node.js override for unit tests)
// ---------------------------------------------------------------------------

async function streamTransform(bytes, ctor, format) {
  if (typeof ctor !== 'function') {
    throw new Error(`当前运行环境不支持原生 ${format} 流处理。`);
  }
  const stream = new ctor(format);
  const writer = stream.writable.getWriter();
  const reader = stream.readable.getReader();
  const writeDone = writer.write(bytes).then(() => writer.close());
  writeDone.catch(() => {});
  const chunks = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      total += value.byteLength;
    }
    await writeDone;
  } finally {
    reader.releaseLock();
    writer.releaseLock();
  }
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) { out.set(c, off); off += c.byteLength; }
  return out;
}

const nativeGzip = bytes => streamTransform(bytes, globalThis.CompressionStream, 'gzip');
const nativeGunzip = bytes => streamTransform(bytes, globalThis.DecompressionStream, 'gzip');

// ---------------------------------------------------------------------------
// Half-float (IEEE 754 binary16) helpers for FTC1 chunk endpoints
// ---------------------------------------------------------------------------

function halfToFloat(bits) {
  const sign = bits & 0x8000 ? -1 : 1;
  const exp = (bits >>> 10) & 31;
  const frac = bits & 1023;
  if (exp === 31) return frac ? NaN : sign * Infinity;
  return sign * (exp ? (1 + frac / 1024) * Math.pow(2, exp - 15) : frac * Math.pow(2, -24));
}

const _f32 = new Float32Array(1);
const _u32 = new Uint32Array(_f32.buffer);

function floatToHalf(val) {
  _f32[0] = val;
  const x = _u32[0];
  const sign = (x >>> 16) & 0x8000;
  const exp = (x >>> 23) & 0xff;
  let mant = x & 0x7fffff;
  if (exp === 0xff) {
    return sign | 0x7c00 | (mant ? 0x0200 : 0);
  }
  const newExp = exp - 112;
  if (newExp <= 0) {
    if (newExp < -10) return sign;
    mant = (mant | 0x800000) >>> (1 - newExp);
    return sign | ((mant + 0x1000) >>> 13);
  }
  if (newExp >= 31) return sign | 0x7bff; // clamp finite max half (~65504)
  return sign | (newExp << 10) | ((mant + 0x1000) >>> 13);
}

// ---------------------------------------------------------------------------
// 1. Static PLY Clean Export (lossless verbatim vertex row compaction)
// ---------------------------------------------------------------------------

function buildUpdatedPlyHeader(headerText, eol, newCount) {
  let updated = headerText.replace(/^element vertex \d+$/m, `element vertex ${newCount}`);
  const tail = eol + 'end_header' + eol;
  let buf = textEncoder.encode(updated + tail);
  const rem = buf.byteLength % 4;
  if (rem !== 0) {
    const pad = '0'.repeat(4 - rem);
    if (/^comment align [^\r\n]*$/m.test(updated)) {
      updated = updated.replace(/^comment align [^\r\n]*$/m, line => line + pad);
    } else {
      updated = updated.replace(/^element vertex \d+$/m, match => `comment align ${pad}${eol}${match}`);
    }
    buf = textEncoder.encode(updated + tail);
    const rem2 = buf.byteLength % 4;
    if (rem2 !== 0) {
      updated = updated.replace(/^comment align [^\r\n]*$/m, line => line + '0'.repeat(4 - rem2));
      buf = textEncoder.encode(updated + tail);
    }
  }
  return buf;
}

/**
 * Strip SPLAT_DELETED rows from a binary little-endian PLY frame verbatim.
 * Zero float re-quantization loss; preserves all original properties & SH bands.
 */
export function cleanExportPlyBytes(rawBytes, stateData) {
  const bytes = rawBytes instanceof Uint8Array ? rawBytes : new Uint8Array(rawBytes);
  const scanLen = Math.min(bytes.byteLength, 16384);
  let scan = '';
  for (let i = 0; i < scanLen; i++) scan += String.fromCharCode(bytes[i]);
  const endMatch = /^end_header(\r?\n)/m.exec(scan);
  if (!endMatch) throw new Error('PLY 文件头无效（缺少 end_header）。');
  const eol = endMatch[1];
  const dataStart = endMatch.index + endMatch[0].length;
  const headerText = scan.slice(0, endMatch.index);

  let count = 0, inVertex = false, stride = 0;
  for (const rawLine of headerText.split(/\r?\n/)) {
    const t = rawLine.trim();
    if (t.startsWith('element ')) {
      const parts = t.split(/\s+/);
      inVertex = parts[1] === 'vertex';
      if (inVertex) count = Number(parts[2]);
    } else if (inVertex && t.startsWith('property ')) {
      const parts = t.split(/\s+/);
      const sz = PLY_TYPE_SIZES[parts[1]];
      if (!sz) throw new Error('不支持的 PLY 属性类型: ' + parts[1]);
      stride += sz;
    }
  }
  if (!(count > 0) || !(stride > 0) || dataStart + count * stride > bytes.byteLength) {
    throw new Error('PLY 顶点数或字节长度无效。');
  }

  let kept = 0;
  for (let i = 0; i < count; i++) {
    if (!stateData || !(stateData[i] & SPLAT_DELETED)) kept++;
  }
  if (kept <= 0) throw new Error('清理后剩余 0 个点，无法导出空 PLY 文件。');
  if (kept === count) return { bytes, inPoints: count, outPoints: count, deletedPoints: 0 };

  const newHdr = buildUpdatedPlyHeader(headerText, eol, kept);
  const out = new Uint8Array(newHdr.byteLength + kept * stride);
  out.set(newHdr, 0);
  let dstOff = newHdr.byteLength;
  for (let i = 0; i < count; i++) {
    if (stateData && (stateData[i] & SPLAT_DELETED)) continue;
    const srcOff = dataStart + i * stride;
    out.set(bytes.subarray(srcOff, srcOff + stride), dstOff);
    dstOff += stride;
  }
  return { bytes: out, inPoints: count, outPoints: kept, deletedPoints: count - kept };
}

// ---------------------------------------------------------------------------
// 2. SOG2 (v2) Clean Export (lossless compaction + SH codebook remap)
// ---------------------------------------------------------------------------

export function cleanExportSog2Bytes(rawBytes, stateData) {
  const bytes = rawBytes instanceof Uint8Array ? rawBytes : new Uint8Array(rawBytes);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.byteLength < 48 + 4096 || view.getUint32(0, true) !== SOG2_MAGIC) {
    throw new Error('无效的 SOG2 帧数据。');
  }
  const count = view.getUint32(4, true);
  const shNCount = view.getUint32(8, true);
  const shBands = view.getUint8(12);
  const quatEncoding = view.getUint8(13);
  const flags = view.getUint8(14);
  const shCoeffs = SH_BAND_COEFFS[shBands];
  const hasShN = shCoeffs > 0 && shNCount > 0;
  const shRowBytes = shCoeffs > 0 ? Math.ceil((shCoeffs * 3) / 4) * 4 : 0;

  let kept = 0;
  for (let i = 0; i < count; i++) {
    if (!stateData || !(stateData[i] & SPLAT_DELETED)) kept++;
  }
  if (kept <= 0) throw new Error('清理后剩余 0 个点，无法导出空 SOG2 帧。');
  if (kept === count) return { bytes, inPoints: count, outPoints: count, deletedPoints: 0 };

  let off = 48 + 4096;
  const meansLabel = new Uint16Array(bytes.buffer, bytes.byteOffset + off, count * 4); off += count * 8;
  const quatMeta = new Uint8Array(bytes.buffer, bytes.byteOffset + off, count * 4); off += count * 4;
  const scaleIdx = new Uint8Array(bytes.buffer, bytes.byteOffset + off, count * 4); off += count * 4;
  const sh0Idx = new Uint8Array(bytes.buffer, bytes.byteOffset + off, count * 4); off += count * 4;
  const shNCentroids = hasShN ? new Uint8Array(bytes.buffer, bytes.byteOffset + off, shNCount * shRowBytes) : null;

  let newShNCount = 0;
  let labelRemap = null, usedOldLabels = null;
  if (hasShN) {
    labelRemap = new Int32Array(shNCount).fill(-1);
    usedOldLabels = [];
    for (let i = 0; i < count; i++) {
      if (stateData && (stateData[i] & SPLAT_DELETED)) continue;
      const p4 = i * 4;
      const oldLabel = meansLabel[p4 + 3] + ((flags & 1) ? (quatMeta[p4 + 3] << 16) : 0);
      if (labelRemap[oldLabel] === -1) {
        labelRemap[oldLabel] = newShNCount++;
        usedOldLabels.push(oldLabel);
      }
    }
  }

  const newFlags = (flags & ~1) | ((hasShN && newShNCount > 65535 && quatEncoding === 0) ? 1 : 0);
  const shBytes = hasShN ? newShNCount * shRowBytes : 0;
  const outBuf = new Uint8Array(48 + 4096 + kept * 20 + shBytes);
  outBuf.set(bytes.subarray(0, 48 + 4096), 0);
  const outView = new DataView(outBuf.buffer);
  outView.setUint32(4, kept, true);
  outView.setUint32(8, hasShN ? newShNCount : 0, true);
  outView.setUint8(14, newFlags);

  let outOff = 48 + 4096;
  const outMeansLabel = new Uint16Array(outBuf.buffer, outOff, kept * 4); outOff += kept * 8;
  const outQuatMeta = new Uint8Array(outBuf.buffer, outOff, kept * 4); outOff += kept * 4;
  const outScale = new Uint8Array(outBuf.buffer, outOff, kept * 4); outOff += kept * 4;
  const outSh0 = new Uint8Array(outBuf.buffer, outOff, kept * 4); outOff += kept * 4;

  let dst = 0;
  for (let i = 0; i < count; i++) {
    if (stateData && (stateData[i] & SPLAT_DELETED)) continue;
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
    outScale[d4] = scaleIdx[s4]; outScale[d4 + 1] = scaleIdx[s4 + 1]; outScale[d4 + 2] = scaleIdx[s4 + 2]; outScale[d4 + 3] = scaleIdx[s4 + 3];
    outSh0[d4] = sh0Idx[s4]; outSh0[d4 + 1] = sh0Idx[s4 + 1]; outSh0[d4 + 2] = sh0Idx[s4 + 2]; outSh0[d4 + 3] = sh0Idx[s4 + 3];
    dst++;
  }
  if (hasShN) {
    const outShC = new Uint8Array(outBuf.buffer, outOff, shBytes);
    for (let c = 0; c < newShNCount; c++) {
      const srcBase = usedOldLabels[c] * shRowBytes;
      outShC.set(shNCentroids.subarray(srcBase, srcBase + shRowBytes), c * shRowBytes);
    }
  }
  return { bytes: outBuf, inPoints: count, outPoints: kept, deletedPoints: count - kept };
}

// ---------------------------------------------------------------------------
// 3. 4DV1 (v4) Clean Export (decode -> strip deleted -> Morton pack)
// ---------------------------------------------------------------------------

function part1By2(n) {
  n &= 0x3FF;
  n = (n | (n << 16)) & 0x030000FF;
  n = (n | (n << 8)) & 0x0300F00F;
  n = (n | (n << 4)) & 0x030C30C3;
  n = (n | (n << 2)) & 0x09249249;
  return n >>> 0;
}

function mortonOrder(pos, count, scratch) {
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let i = 0, p3 = 0; i < count; i++, p3 += 3) {
    const x = pos[p3], y = pos[p3 + 1], z = pos[p3 + 2];
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (y < minY) minY = y; if (y > maxY) maxY = y;
    if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
  }
  const invX = 1023 / Math.max(1e-8, maxX - minX);
  const invY = 1023 / Math.max(1e-8, maxY - minY);
  const invZ = 1023 / Math.max(1e-8, maxZ - minZ);
  if (!scratch.keys || scratch.keys.length < count) {
    scratch.keys = new Uint32Array(count);
    scratch.idxA = new Uint32Array(count);
    scratch.idxB = new Uint32Array(count);
    scratch.hist = new Uint32Array(1024);
  }
  const { keys, idxA, idxB, hist } = scratch;
  for (let i = 0, p3 = 0; i < count; i++, p3 += 3) {
    let gx = ((pos[p3] - minX) * invX) | 0;
    let gy = ((pos[p3 + 1] - minY) * invY) | 0;
    let gz = ((pos[p3 + 2] - minZ) * invZ) | 0;
    if (gx < 0) gx = 0; else if (gx > 1023) gx = 1023;
    if (gy < 0) gy = 0; else if (gy > 1023) gy = 1023;
    if (gz < 0) gz = 0; else if (gz > 1023) gz = 1023;
    keys[i] = (part1By2(gx) | (part1By2(gy) << 1) | (part1By2(gz) << 2)) >>> 0;
    idxA[i] = i;
  }
  let src = idxA, dst = idxB;
  for (let shift = 0; shift < 30; shift += 10) {
    hist.fill(0);
    for (let i = 0; i < count; i++) hist[(keys[src[i]] >>> shift) & 1023]++;
    let sum = 0;
    for (let b = 0; b < 1024; b++) { const c = hist[b]; hist[b] = sum; sum += c; }
    for (let i = 0; i < count; i++) { const id = src[i]; dst[hist[(keys[id] >>> shift) & 1023]++] = id; }
    const tmp = src; src = dst; dst = tmp;
  }
  return src;
}

export function cleanExport4dv1Bytes(rawBytes, stateData, mortonScratch = {}) {
  const bytes = rawBytes instanceof Uint8Array ? rawBytes : new Uint8Array(rawBytes);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.byteLength < 32 || view.getUint32(0, true) !== CHUNK4DV_MAGIC) {
    throw new Error('无效的 4DV1 帧头。');
  }
  const count = view.getUint32(4, true);
  const chunkCount = view.getUint32(8, true);
  const shBands = view.getUint8(12);
  const flags = view.getUint8(13);
  const shCoeffs = SH_BAND_COEFFS[shBands];
  const shDim = shCoeffs * 3;

  let kept = 0;
  for (let i = 0; i < count; i++) {
    if (!stateData || !(stateData[i] & SPLAT_DELETED)) kept++;
  }
  if (kept <= 0) throw new Error('清理后剩余 0 个点，无法导出空 4DV1 帧。');
  if (kept === count) return { bytes, inPoints: count, outPoints: count, deletedPoints: 0 };

  let off = 32;
  const chunks = new Float32Array(bytes.buffer, bytes.byteOffset + off, chunkCount * CHUNK_FLOATS); off += chunkCount * 80;
  const packed = new Uint32Array(bytes.buffer, bytes.byteOffset + off, count * 4); off += count * 16;
  const rawSh = shDim > 0 ? new Uint8Array(bytes.buffer, bytes.byteOffset + off, count * shDim) : null;

  const pos = new Float32Array(kept * 3);
  const logScale = new Float32Array(kept * 3);
  const packedRot = new Uint32Array(kept);
  const rgb = new Float32Array(kept * 3);
  const alphaByte = new Uint8Array(kept);
  const shN = shDim > 0 ? new Float32Array(kept * shDim) : null;

  let dst = 0;
  for (let i = 0; i < count; i++) {
    if (stateData && (stateData[i] & SPLAT_DELETED)) continue;
    const c = (i >>> 8) * 20;
    const p4 = i * 4, d3 = dst * 3;
    const pw = packed[p4];
    pos[d3] = chunks[c] + (chunks[c + 3] - chunks[c]) * ((pw >>> 21) / 2047);
    pos[d3 + 1] = chunks[c + 1] + (chunks[c + 4] - chunks[c + 1]) * (((pw >>> 11) & 1023) / 1023);
    pos[d3 + 2] = chunks[c + 2] + (chunks[c + 5] - chunks[c + 2]) * ((pw & 2047) / 2047);

    packedRot[dst] = packed[p4 + 1];

    const sw = packed[p4 + 2];
    logScale[d3] = chunks[c + 6] + (chunks[c + 9] - chunks[c + 6]) * ((sw >>> 21) / 2047);
    logScale[d3 + 1] = chunks[c + 7] + (chunks[c + 10] - chunks[c + 7]) * (((sw >>> 11) & 1023) / 1023);
    logScale[d3 + 2] = chunks[c + 8] + (chunks[c + 11] - chunks[c + 8]) * ((sw & 2047) / 2047);

    const cw = packed[p4 + 3];
    rgb[d3] = chunks[c + 12] + (chunks[c + 15] - chunks[c + 12]) * ((cw >>> 24) / 255);
    rgb[d3 + 1] = chunks[c + 13] + (chunks[c + 16] - chunks[c + 13]) * (((cw >>> 16) & 255) / 255);
    rgb[d3 + 2] = chunks[c + 14] + (chunks[c + 17] - chunks[c + 14]) * (((cw >>> 8) & 255) / 255);
    alphaByte[dst] = cw & 255;

    if (shN) {
      const shLo = chunks[c + 18];
      const shSc = (chunks[c + 19] - shLo) / 255;
      const sb = i * shDim, db = dst * shDim;
      for (let k = 0; k < shDim; k++) shN[db + k] = shLo + rawSh[sb + k] * shSc;
    }
    dst++;
  }

  const order = mortonOrder(pos, kept, mortonScratch);
  const outChunkCount = Math.ceil(kept / CHUNK_SIZE);
  const outChunksBytes = outChunkCount * CHUNK_FLOATS * 4;
  const outPackedBytes = kept * 16;
  const outShBytes = kept * shDim;
  const outBuf = new Uint8Array(32 + outChunksBytes + outPackedBytes + outShBytes);
  const outView = new DataView(outBuf.buffer);
  outView.setUint32(0, CHUNK4DV_MAGIC, true);
  outView.setUint32(4, kept, true);
  outView.setUint32(8, outChunkCount, true);
  outView.setUint8(12, shBands);
  outView.setUint8(13, flags);
  outView.setUint8(14, CHUNK_FLOATS);
  outView.setUint8(15, 0);

  let outOff = 32;
  const outChunks = new Float32Array(outBuf.buffer, outOff, outChunkCount * CHUNK_FLOATS); outOff += outChunksBytes;
  const outPacked = new Uint32Array(outBuf.buffer, outOff, kept * 4); outOff += outPackedBytes;
  const outSh = shDim > 0 ? new Uint8Array(outBuf.buffer, outOff, outShBytes) : null;

  for (let c = 0; c < outChunkCount; c++) {
    const start = c * CHUNK_SIZE;
    const end = Math.min(kept, start + CHUNK_SIZE);
    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    let minSx = Infinity, minSy = Infinity, minSz = Infinity;
    let maxSx = -Infinity, maxSy = -Infinity, maxSz = -Infinity;
    let minR = Infinity, minG = Infinity, minB = Infinity;
    let maxR = -Infinity, maxG = -Infinity, maxB = -Infinity;
    let minSh = Infinity, maxSh = -Infinity;

    for (let i = start; i < end; i++) {
      const k = order[i], k3 = k * 3;
      const x = pos[k3], y = pos[k3 + 1], z = pos[k3 + 2];
      if (x < minX) minX = x; if (x > maxX) maxX = x;
      if (y < minY) minY = y; if (y > maxY) maxY = y;
      if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
      const sx = logScale[k3], sy = logScale[k3 + 1], sz = logScale[k3 + 2];
      if (sx < minSx) minSx = sx; if (sx > maxSx) maxSx = sx;
      if (sy < minSy) minSy = sy; if (sy > maxSy) maxSy = sy;
      if (sz < minSz) minSz = sz; if (sz > maxSz) maxSz = sz;
      const r = rgb[k3], g = rgb[k3 + 1], b = rgb[k3 + 2];
      if (r < minR) minR = r; if (r > maxR) maxR = r;
      if (g < minG) minG = g; if (g > maxG) maxG = g;
      if (b < minB) minB = b; if (b > maxB) maxB = b;
      if (shDim > 0) {
        const sb = k * shDim;
        for (let d = 0; d < shDim; d++) {
          const v = shN[sb + d];
          if (v < minSh) minSh = v; if (v > maxSh) maxSh = v;
        }
      }
    }
    if (!(maxX > minX)) maxX = minX + 1e-6;
    if (!(maxY > minY)) maxY = minY + 1e-6;
    if (!(maxZ > minZ)) maxZ = minZ + 1e-6;
    const loSx = Math.max(-14, minSx), loSy = Math.max(-14, minSy), loSz = Math.max(-14, minSz);
    const hiSx = Math.max(loSx + 1e-6, maxSx), hiSy = Math.max(loSy + 1e-6, maxSy), hiSz = Math.max(loSz + 1e-6, maxSz);
    if (!(maxR > minR)) maxR = minR + 1e-6;
    if (!(maxG > minG)) maxG = minG + 1e-6;
    if (!(maxB > minB)) maxB = minB + 1e-6;
    if (shDim > 0) { if (!(maxSh > minSh)) maxSh = minSh + 1e-6; } else { minSh = 0; maxSh = 0; }

    const cb = c * CHUNK_FLOATS;
    outChunks[cb] = minX; outChunks[cb + 1] = minY; outChunks[cb + 2] = minZ; outChunks[cb + 3] = maxX;
    outChunks[cb + 4] = maxY; outChunks[cb + 5] = maxZ; outChunks[cb + 6] = loSx; outChunks[cb + 7] = loSy;
    outChunks[cb + 8] = loSz; outChunks[cb + 9] = hiSx; outChunks[cb + 10] = hiSy; outChunks[cb + 11] = hiSz;
    outChunks[cb + 12] = minR; outChunks[cb + 13] = minG; outChunks[cb + 14] = minB; outChunks[cb + 15] = maxR;
    outChunks[cb + 16] = maxG; outChunks[cb + 17] = maxB; outChunks[cb + 18] = minSh; outChunks[cb + 19] = maxSh;

    const invX = 2047 / (maxX - minX), invY = 1023 / (maxY - minY), invZ = 2047 / (maxZ - minZ);
    const invSx = 2047 / (hiSx - loSx), invSy = 1023 / (hiSy - loSy), invSz = 2047 / (hiSz - loSz);
    const invR = 255 / (maxR - minR), invG = 255 / (maxG - minG), invB = 255 / (maxB - minB);
    const invSh = shDim > 0 ? 255 / (maxSh - minSh) : 0;

    for (let i = start; i < end; i++) {
      const k = order[i], k3 = k * 3, p4 = i * 4;
      let px = Math.round((pos[k3] - minX) * invX);
      let py = Math.round((pos[k3 + 1] - minY) * invY);
      let pz = Math.round((pos[k3 + 2] - minZ) * invZ);
      px = px < 0 ? 0 : px > 2047 ? 2047 : px;
      py = py < 0 ? 0 : py > 1023 ? 1023 : py;
      pz = pz < 0 ? 0 : pz > 2047 ? 2047 : pz;
      outPacked[p4] = ((px << 21) | (py << 11) | pz) >>> 0;

      outPacked[p4 + 1] = packedRot[k];

      let sx = Math.round((logScale[k3] - loSx) * invSx);
      let sy = Math.round((logScale[k3 + 1] - loSy) * invSy);
      let sz = Math.round((logScale[k3 + 2] - loSz) * invSz);
      sx = sx < 0 ? 0 : sx > 2047 ? 2047 : sx;
      sy = sy < 0 ? 0 : sy > 1023 ? 1023 : sy;
      sz = sz < 0 ? 0 : sz > 2047 ? 2047 : sz;
      outPacked[p4 + 2] = ((sx << 21) | (sy << 11) | sz) >>> 0;

      let qr = Math.round((rgb[k3] - minR) * invR);
      let qg = Math.round((rgb[k3 + 1] - minG) * invG);
      let qb = Math.round((rgb[k3 + 2] - minB) * invB);
      qr = qr < 0 ? 0 : qr > 255 ? 255 : qr;
      qg = qg < 0 ? 0 : qg > 255 ? 255 : qg;
      qb = qb < 0 ? 0 : qb > 255 ? 255 : qb;
      outPacked[p4 + 3] = ((qr << 24) | (qg << 16) | (qb << 8) | alphaByte[k]) >>> 0;

      if (shDim > 0) {
        const sb = k * shDim, db = i * shDim;
        for (let d = 0; d < shDim; d++) {
          let q = Math.round((shN[sb + d] - minSh) * invSh);
          outSh[db + d] = q < 0 ? 0 : q > 255 ? 255 : q;
        }
      }
    }
  }
  return { bytes: outBuf, inPoints: count, outPoints: kept, deletedPoints: count - kept };
}

// ---------------------------------------------------------------------------
// 4. Dynamic 4D FTC1 Clean Export (single clip & multi-segment sequence)
// ---------------------------------------------------------------------------

function unpackFtcCodes(data, bits, n) {
  const c = bits.length;
  if (bits.every(w => w === 16) && data.byteOffset % 2 === 0) {
    return new Uint16Array(data.buffer, data.byteOffset, n * c);
  }
  if (bits.every(w => w === 8)) return data.subarray(0, n * c);
  const codes = new Uint32Array(n * c);
  let offset = 0, pending = 0, available = 0;
  for (let i = 0; i < n; i++) {
    for (let ch = 0; ch < c; ch++) {
      const width = bits[ch];
      while (available < width) {
        pending |= data[offset++] << available;
        available += 8;
      }
      codes[i * c + ch] = pending & ((1 << width) - 1);
      pending >>>= width;
      available -= width;
    }
  }
  return codes;
}

function packFtcCodes(codes, bits, n) {
  const c = bits.length;
  const totalBits = n * bits.reduce((a, b) => a + b, 0);
  const out = new Uint8Array(Math.ceil(totalBits / 8));
  if (bits.every(w => w === 8)) {
    for (let i = 0; i < n * c; i++) out[i] = codes[i] & 0xff;
    return out;
  }
  if (bits.every(w => w === 16)) {
    const u16 = new Uint16Array(out.buffer, out.byteOffset, n * c);
    for (let i = 0; i < n * c; i++) u16[i] = codes[i] & 0xffff;
    return out;
  }
  let offset = 0, pending = 0, filled = 0;
  for (let i = 0; i < n; i++) {
    for (let ch = 0; ch < c; ch++) {
      const width = bits[ch];
      pending |= (codes[i * c + ch] & ((1 << width) - 1)) << filled;
      filled += width;
      while (filled >= 8) {
        out[offset++] = pending & 0xff;
        pending >>>= 8;
        filled -= 8;
      }
    }
  }
  if (filled > 0) out[offset++] = pending & 0xff;
  return out;
}

function dequantFtcChunk(raw, bits, n, channels) {
  const nChunks = Math.ceil(n / CHUNK_SIZE);
  const metaBytes = nChunks * channels * 4;
  const meta = new Uint16Array(raw.buffer, raw.byteOffset, metaBytes / 2);
  const codes = unpackFtcCodes(raw.subarray(metaBytes), bits, n);
  const out = new Float32Array(n * channels);
  for (let chunk = 0; chunk < nChunks; chunk++) {
    const start = chunk * CHUNK_SIZE;
    const end = Math.min(n, start + CHUNK_SIZE);
    for (let ch = 0; ch < channels; ch++) {
      const base = (chunk * channels + ch) * 2;
      const lo = halfToFloat(meta[base]);
      const hi = halfToFloat(meta[base + 1]);
      const levels = (1 << bits[ch]) - 1;
      for (let i = start; i < end; i++) {
        const idx = i * channels + ch;
        out[idx] = lo + (hi - lo) * (codes[idx] / levels);
      }
    }
  }
  return out;
}

function quantFtcChunk(vals, bits, n, channels) {
  const nChunks = Math.ceil(n / CHUNK_SIZE);
  const metaBytes = nChunks * channels * 4;
  const codeBytes = Math.ceil((n * bits.reduce((a, b) => a + b, 0)) / 8);
  const out = new Uint8Array(metaBytes + codeBytes);
  const meta = new Uint16Array(out.buffer, out.byteOffset, metaBytes / 2);
  const codes = new Uint32Array(n * channels);

  for (let chunk = 0; chunk < nChunks; chunk++) {
    const start = chunk * CHUNK_SIZE;
    const end = Math.min(n, start + CHUNK_SIZE);
    for (let ch = 0; ch < channels; ch++) {
      let lo = Infinity, hi = -Infinity;
      for (let i = start; i < end; i++) {
        const v = vals[i * channels + ch];
        if (v < lo) lo = v;
        if (v > hi) hi = v;
      }
      if (!Number.isFinite(lo)) lo = 0;
      if (!Number.isFinite(hi)) hi = lo;
      const loH = floatToHalf(lo);
      const hiH = floatToHalf(hi);
      const base = (chunk * channels + ch) * 2;
      meta[base] = loH;
      meta[base + 1] = hiH;
      const qLo = halfToFloat(loH);
      const qHi = halfToFloat(hiH);
      const span = qHi - qLo;
      const levels = (1 << bits[ch]) - 1;
      const inv = span > 1e-12 ? levels / span : 0;
      for (let i = start; i < end; i++) {
        const idx = i * channels + ch;
        let q = inv > 0 ? Math.round((vals[idx] - qLo) * inv) : 0;
        if (q < 0) q = 0; else if (q > levels) q = levels;
        codes[idx] = q;
      }
    }
  }
  const packed = packFtcCodes(codes, bits, n);
  out.set(packed, metaBytes);
  return out;
}

function buildFtcPacket(headerObj, compressedBlocks) {
  const jsonBytes = textEncoder.encode(JSON.stringify(headerObj));
  const paddedLen = Math.ceil(jsonBytes.byteLength / 4) * 4;
  let payloadLen = 0;
  for (const b of compressedBlocks) payloadLen += b.byteLength;
  const out = new Uint8Array(8 + paddedLen + payloadLen);
  const view = new DataView(out.buffer);
  view.setUint32(0, FTC1_MAGIC, true);
  view.setUint32(4, paddedLen, true);
  out.fill(0x20, 8, 8 + paddedLen);
  out.set(jsonBytes, 8);
  let off = 8 + paddedLen;
  for (const b of compressedBlocks) {
    out.set(b, off);
    off += b.byteLength;
  }
  return { packet: out, headerBytes: 8 + paddedLen, payloadBytes: payloadLen };
}

async function cleanSingleFtcClip(clipBytes, stateData, { gzipFn = nativeGzip, gunzipFn = nativeGunzip } = {}) {
  const bytes = clipBytes instanceof Uint8Array ? clipBytes : new Uint8Array(clipBytes);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.byteLength < 8 || view.getUint32(0, true) !== FTC1_MAGIC) {
    throw new Error('无效的 FTC1 分段头。');
  }
  const hlen = view.getUint32(4, true);
  const header = JSON.parse(textDecoder.decode(bytes.subarray(8, 8 + hlen)));
  const count = header.count | 0;

  let kept = 0;
  for (let i = 0; i < count; i++) {
    if (!stateData || !(stateData[i] & SPLAT_DELETED)) kept++;
  }
  if (kept <= 0) throw new Error('FTC1 分段清理后剩余 0 个点，请保留至少 1 个点。');

  const payloadStart = 8 + hlen;
  if (kept === count) {
    // Untouched segment: copy compressed blocks verbatim without decompress/recompress
    let off = payloadStart;
    const compBlocks = [];
    for (const block of header.blocks) {
      compBlocks.push(bytes.subarray(off, off + block.compressedBytes));
      off += block.compressedBytes;
    }
    const cleanHeader = { ...header };
    delete cleanHeader.sequence;
    return { header: cleanHeader, compBlocks, inPoints: count, outPoints: count, deletedPoints: 0 };
  }

  let off = payloadStart;
  const newBlocksMeta = [];
  const newCompBlocks = [];

  for (const block of header.blocks) {
    const comp = bytes.subarray(off, off + block.compressedBytes);
    off += block.compressedBytes;
    const raw = await gunzipFn(comp);
    let newRaw;

    if (block.kind === 'chunk') {
      const vals = dequantFtcChunk(raw, block.bits, count, block.channels);
      const compact = new Float32Array(kept * block.channels);
      let dst = 0;
      const ch = block.channels;
      for (let i = 0; i < count; i++) {
        if (stateData && (stateData[i] & SPLAT_DELETED)) continue;
        const s = i * ch, d = dst * ch;
        for (let c = 0; c < ch; c++) compact[d + c] = vals[s + c];
        dst++;
      }
      newRaw = quantFtcChunk(compact, block.bits, kept, ch);
    } else if (block.kind === 'quat') {
      const srcU32 = new Uint32Array(raw.buffer, raw.byteOffset, count);
      newRaw = new Uint8Array(kept * 4);
      const dstU32 = new Uint32Array(newRaw.buffer, newRaw.byteOffset, kept);
      let dst = 0;
      for (let i = 0; i < count; i++) {
        if (stateData && (stateData[i] & SPLAT_DELETED)) continue;
        dstU32[dst++] = srcU32[i];
      }
    } else if (block.kind === 'f16') {
      const ch = block.channels;
      const srcHalfCount = count * ch;
      const dstHalfCount = kept * ch;
      newRaw = new Uint8Array(dstHalfCount * 2);
      let dst = 0;
      for (let i = 0; i < count; i++) {
        if (stateData && (stateData[i] & SPLAT_DELETED)) continue;
        const s = i * ch, d = dst * ch;
        for (let c = 0; c < ch; c++) {
          newRaw[d + c] = raw[s + c];
          newRaw[dstHalfCount + d + c] = raw[srcHalfCount + s + c];
        }
        dst++;
      }
    } else {
      throw new Error(`不支持的 FTC1 块类型: ${block.kind}`);
    }

    const reComp = await gzipFn(newRaw);
    newCompBlocks.push(reComp);
    newBlocksMeta.push({
      ...block,
      rawBytes: newRaw.byteLength,
      compressedBytes: reComp.byteLength,
    });
  }

  const cleanHeader = {
    ...header,
    count: kept,
    blocks: newBlocksMeta,
  };
  delete cleanHeader.sequence;
  return { header: cleanHeader, compBlocks: newCompBlocks, inPoints: count, outPoints: kept, deletedPoints: count - kept };
}

/**
 * Clean-export a full FTC1 file (both multi-segment sequence and single clip).
 * `getSegmentState(segIndex)` returns Uint8Array(segCount) or null.
 */
export async function cleanExportFtcBytes(fileBytes, getSegmentState, { gzipFn = nativeGzip, gunzipFn = nativeGunzip } = {}) {
  const bytes = fileBytes instanceof Uint8Array ? fileBytes : new Uint8Array(fileBytes);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.byteLength < 8 || view.getUint32(0, true) !== FTC1_MAGIC) {
    throw new Error('文件不是有效的 FTC1 格式。');
  }
  const hlen = view.getUint32(4, true);
  const firstHeader = JSON.parse(textDecoder.decode(bytes.subarray(8, 8 + hlen)));
  const firstBase = 8 + hlen;

  // Single-clip FTC1 (no sequence table)
  if (!firstHeader.sequence) {
    const state = typeof getSegmentState === 'function' ? getSegmentState(0) : getSegmentState;
    const res = await cleanSingleFtcClip(bytes, state, { gzipFn, gunzipFn });
    const { packet } = buildFtcPacket(res.header, res.compBlocks);
    return {
      bytes: packet,
      inPoints: res.inPoints,
      outPoints: res.outPoints,
      deletedPoints: res.deletedPoints,
      segmentCount: 1,
    };
  }

  // Multi-segment FTC1 sequence
  const segSpecs = firstHeader.sequence.segments;
  const cleanedSegs = [];
  let inPoints = 0, outPoints = 0, deletedPoints = 0;

  for (let i = 0; i < segSpecs.length; i++) {
    const s = segSpecs[i];
    const byteStart = i === 0 ? 0 : firstBase + s.offset;
    const byteEnd = firstBase + s.offset + s.length;
    const slice = bytes.subarray(byteStart, byteEnd);
    const state = typeof getSegmentState === 'function' ? getSegmentState(i) : null;
    const res = await cleanSingleFtcClip(slice, state, { gzipFn, gunzipFn });
    cleanedSegs.push({ ...res, start: s.start, duration: s.duration });
    inPoints += res.inPoints;
    outPoints += res.outPoints;
    deletedPoints += res.deletedPoints;
  }

  // Build packets for segments 1..K-1 so we know exact lengths for segment 0's sequence table
  const tailPackets = [];
  let firstPayloadBytes = 0;
  for (const b of cleanedSegs[0].compBlocks) firstPayloadBytes += b.byteLength;

  const newSeqSegments = [{
    offset: 0,
    length: firstPayloadBytes,
    start: cleanedSegs[0].start,
    duration: cleanedSegs[0].duration,
  }];
  let cursor = firstPayloadBytes;
  for (let i = 1; i < cleanedSegs.length; i++) {
    const { packet } = buildFtcPacket(cleanedSegs[i].header, cleanedSegs[i].compBlocks);
    tailPackets.push(packet);
    newSeqSegments.push({
      offset: cursor,
      length: packet.byteLength,
      start: cleanedSegs[i].start,
      duration: cleanedSegs[i].duration,
    });
    cursor += packet.byteLength;
  }

  const seg0Header = {
    ...cleanedSegs[0].header,
    sequence: {
      ...firstHeader.sequence,
      segments: newSeqSegments,
    },
  };
  const { packet: seg0Packet } = buildFtcPacket(seg0Header, cleanedSegs[0].compBlocks);

  let totalBytes = seg0Packet.byteLength;
  for (const p of tailPackets) totalBytes += p.byteLength;
  const out = new Uint8Array(totalBytes);
  let writeOff = 0;
  out.set(seg0Packet, writeOff); writeOff += seg0Packet.byteLength;
  for (const p of tailPackets) { out.set(p, writeOff); writeOff += p.byteLength; }

  return {
    bytes: out,
    inPoints,
    outPoints,
    deletedPoints,
    segmentCount: cleanedSegs.length,
  };
}

// ---------------------------------------------------------------------------
// 5. Pure-Browser Save Picker + Blob Fallback + Multi-Format Clean Exporter
// ---------------------------------------------------------------------------

export function supportsFileSystemAccessSave() {
  return typeof window !== 'undefined' && typeof window.showSaveFilePicker === 'function';
}

export async function pickCleanSaveTarget(suggestedName, ext = '.gsseq') {
  const cleanExt = ext.startsWith('.') ? ext.toLowerCase() : '.' + ext.toLowerCase();
  const safeName = (suggestedName || ('cleaned' + cleanExt)).replace(/[\\/:*?"<>|]+/g, '_');
  const finalName = safeName.toLowerCase().endsWith(cleanExt) ? safeName : safeName + cleanExt;
  if (!supportsFileSystemAccessSave()) {
    return { mode: 'blob', fileName: finalName, fileHandle: null };
  }
  const descMap = {
    '.gsseq': 'GSSEQ 4D 高斯序列 (.gsseq)',
    '.ply': '3DGS 点云 (.ply)',
    '.ftc': 'FTC1 动态 4DGS (.ftc)',
  };
  try {
    const fileHandle = await window.showSaveFilePicker({
      suggestedName: finalName,
      types: [{
        description: descMap[cleanExt] || '3DGS / 4DGS 文件',
        accept: { 'application/octet-stream': [cleanExt] },
      }],
    });
    return { mode: 'fsa', fileHandle, fileName: fileHandle.name || finalName };
  } catch (err) {
    if (err?.name === 'AbortError') {
      return { mode: 'cancelled', fileHandle: null, fileName: finalName };
    }
    return { mode: 'blob', fileName: finalName, fileHandle: null };
  }
}

function triggerBlobDownload(blob, fileName) {
  if (typeof document === 'undefined') return;
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { a.remove(); URL.revokeObjectURL(url); }, 15000);
}

async function writeSingleFileBrowser(bytes, fileName, fileHandle, triggerDownload = true) {
  const useFsa = Boolean(fileHandle && typeof fileHandle.createWritable === 'function');
  if (useFsa) {
    const writable = await fileHandle.createWritable();
    try {
      await writable.write(bytes);
      await writable.close();
    } catch (err) {
      try { await writable.abort(); } catch {}
      throw err;
    }
    return { writeMode: 'fsa', fileHandle, previewFile: null };
  }
  const blob = new Blob([bytes], { type: 'application/octet-stream' });
  const previewFile = new File([blob], fileName, { type: 'application/octet-stream' });
  if (triggerDownload) triggerBlobDownload(blob, fileName);
  return { writeMode: 'blob', fileHandle: null, previewFile };
}

function buildGseqHeaderPacket(headerObj, reservedHeaderLen) {
  const jsonBytes = textEncoder.encode(JSON.stringify(headerObj));
  if (jsonBytes.byteLength > reservedHeaderLen) {
    throw new Error(`GSSEQ 文件头超出预留空间 (${jsonBytes.byteLength} > ${reservedHeaderLen})。`);
  }
  const packet = new Uint8Array(8 + reservedHeaderLen);
  packet.set(GSEQ_MAGIC_BYTES, 0);
  new DataView(packet.buffer).setUint32(4, reservedHeaderLen, true);
  packet.fill(0x20, 8);
  packet.set(jsonBytes, 8);
  return packet;
}

async function readSeqFrameBytes(seq, frameIndex) {
  const frame = seq.frames[frameIndex];
  if (!frame) throw new Error(`帧索引越界: ${frameIndex}`);
  if (typeof seq.reader?.frame === 'function') {
    return new Uint8Array(await seq.reader.frame(frameIndex));
  }
  const src = frame.file ?? seq.reader;
  if (typeof src?.slice === 'function') {
    return new Uint8Array(await src.slice(frame.offset, frame.offset + frame.byteLength).arrayBuffer());
  }
  throw new Error('当前素材不支持按帧读取。');
}

/**
 * Pure-Web Clean Export entrypoint supporting:
 *   - Multi-frame .gsseq (v1 PLY / v2 SOG2 / v4 4DV1) via streaming FSA / Blob
 *   - Single-frame .ply (or transcoded .sog/.spz/.splat/.compressed.ply -> .ply)
 *   - Dynamic 4D .ftc (FTC1 single or multi-segment)
 */
export async function cleanExportInBrowser({
  seq,
  ftcFile = null,
  getFrameState,
  startFrame = 1,
  endFrame = null,
  fileName = 'cleaned.gsseq',
  fileHandle = null,
  triggerDownload = true,
  signal = null,
  onProgress = null,
  gzipFn = nativeGzip,
  gunzipFn = nativeGunzip,
}) {
  const t0 = performance.now();

  // Case A: Dynamic 4D .ftc file
  if (ftcFile || seq?.kind === 'ftc-file') {
    const file = ftcFile || seq.file;
    if (!file) throw new Error('缺少 .ftc 源文件。');
    onProgress?.({ done: 0, total: 1, stage: '正在清理并重编码 FTC1…' });
    const raw = new Uint8Array(await file.arrayBuffer());
    if (signal?.aborted) throw new DOMException('已取消导出', 'AbortError');
    const res = await cleanExportFtcBytes(raw, segIdx => getFrameState?.(segIdx) || null, { gzipFn, gunzipFn });
    const saved = await writeSingleFileBrowser(res.bytes, fileName, fileHandle, triggerDownload);
    const elapsedMs = performance.now() - t0;
    onProgress?.({ done: 1, total: 1, stage: '完成' });
    return {
      ok: true,
      format: 'ftc',
      fileName,
      ...saved,
      frameCount: res.segmentCount,
      sourceTotalPoints: res.inPoints,
      cleanedTotalPoints: res.outPoints,
      deletedTotalPoints: res.deletedPoints,
      outputBytes: res.bytes.byteLength,
      outputMiB: +(res.bytes.byteLength / 1048576).toFixed(2),
      elapsedMs: +elapsedMs.toFixed(1),
    };
  }

  // Case B: Single-frame .ply (or transcoded single-frame PLY-compatible format)
  if (seq && seq.kind !== 'gsseq' && seq.frames.length === 1) {
    onProgress?.({ done: 0, total: 1, stage: '正在清理单帧点云…' });
    const raw = await readSeqFrameBytes(seq, 0);
    if (signal?.aborted) throw new DOMException('已取消导出', 'AbortError');
    const state = getFrameState?.(0) || null;
    const res = seq.codec === 'sog-quantized'
      ? cleanExportSog2Bytes(raw, state)
      : cleanExportPlyBytes(raw, state);
    const saved = await writeSingleFileBrowser(res.bytes, fileName, fileHandle, triggerDownload);
    const elapsedMs = performance.now() - t0;
    onProgress?.({ done: 1, total: 1, stage: '完成' });
    return {
      ok: true,
      format: seq.codec === 'sog-quantized' ? 'sog2' : 'ply',
      fileName,
      ...saved,
      frameCount: 1,
      sourceTotalPoints: res.inPoints,
      cleanedTotalPoints: res.outPoints,
      deletedTotalPoints: res.deletedPoints,
      outputBytes: res.bytes.byteLength,
      outputMiB: +(res.bytes.byteLength / 1048576).toFixed(2),
      elapsedMs: +elapsedMs.toFixed(1),
    };
  }

  // Case C: Multi-frame .gsseq (v1 PLY / v2 SOG2 / v4 4DV1) or multi-file PLY -> .gsseq
  if (!seq || !Array.isArray(seq.frames) || !seq.frames.length) {
    throw new Error('未载入可导出的 3DGS / 4DGS 素材。');
  }
  if (!['ply', 'sog-quantized', 'chunk-4dv'].includes(seq.codec)) {
    throw new Error(`暂不支持 ${seq.codec} 格式的 Clean Export。`);
  }

  const totalFrames = seq.frames.length;
  const sFrame = Math.max(1, Math.min(totalFrames, Math.floor(Number(startFrame) || 1)));
  const eFrame = Math.max(sFrame, Math.min(totalFrames, Math.floor(Number(endFrame ?? totalFrames))));
  const selectedCount = eFrame - sFrame + 1;

  const reservedDataStart = align8(8 + Math.max(4096, selectedCount * 160 + 2048));
  const reservedHeaderLen = reservedDataStart - 8;
  const outName = fileName.replace(/\.(gsseq|gseq)$/i, '') || seq.name || 'cleaned';
  const outFps = Number.isFinite(seq.fps) && seq.fps > 0 ? seq.fps : 25;
  const outVersion = seq.codec === 'chunk-4dv' ? 4 : seq.codec === 'sog-quantized' ? 2 : 1;

  const useFsa = Boolean(fileHandle && typeof fileHandle.createWritable === 'function');
  let writable = null;
  const blobParts = useFsa ? null : [new Uint8Array(reservedDataStart)];
  const mortonScratch = {};
  const outFrames = [];
  let cursor = reservedDataStart;
  let sourceTotalPoints = 0, cleanedTotalPoints = 0, deletedTotalPoints = 0;

  try {
    if (useFsa) {
      writable = await fileHandle.createWritable();
      await writable.write(new Uint8Array(reservedDataStart));
    }

    onProgress?.({ done: 0, total: selectedCount, stage: '准备导出…' });
    let nextRead = readSeqFrameBytes(seq, sFrame - 1);

    for (let i = 0; i < selectedCount; i++) {
      if (signal?.aborted) throw new DOMException('已取消导出', 'AbortError');
      const seqIdx = sFrame - 1 + i;
      const srcFrame = seq.frames[seqIdx];
      const raw = await nextRead;
      if (i + 1 < selectedCount) nextRead = readSeqFrameBytes(seq, seqIdx + 1);
      if (signal?.aborted) throw new DOMException('已取消导出', 'AbortError');

      const state = getFrameState?.(seqIdx) || null;
      let res;
      if (seq.codec === 'chunk-4dv') {
        res = cleanExport4dv1Bytes(raw, state, mortonScratch);
      } else if (seq.codec === 'sog-quantized') {
        res = cleanExportSog2Bytes(raw, state);
      } else {
        res = cleanExportPlyBytes(raw, state);
      }

      const frameBuf = res.bytes;
      const frameLen = frameBuf.byteLength;
      const nextCursor = align8(cursor + frameLen);
      const padLen = nextCursor - (cursor + frameLen);

      if (useFsa) {
        await writable.write(frameBuf);
        if (padLen > 0) await writable.write(PAD_ZERO.subarray(0, padLen));
      } else {
        blobParts.push(frameBuf);
        if (padLen > 0) blobParts.push(PAD_ZERO.subarray(0, padLen));
      }

      outFrames.push({
        sourceFrame: srcFrame.sourceFrame ?? seqIdx,
        offset: cursor,
        byteLength: frameLen,
        points: res.outPoints,
      });
      cursor = nextCursor;
      sourceTotalPoints += res.inPoints;
      cleanedTotalPoints += res.outPoints;
      deletedTotalPoints += res.deletedPoints;

      onProgress?.({ done: i + 1, total: selectedCount, stage: `已处理 ${i + 1} / ${selectedCount} 帧` });
      if ((i + 1) % 4 === 0) await new Promise(r => setTimeout(r, 0));
    }

    const headerObj = {
      version: outVersion,
      codec: seq.codec,
      compression: 'none',
      name: outName,
      fps: outFps,
      frameCount: outFrames.length,
      frames: outFrames,
    };
    const headerPacket = buildGseqHeaderPacket(headerObj, reservedHeaderLen);

    let previewFile = null;
    if (useFsa) {
      await writable.write({ type: 'write', position: 0, data: headerPacket });
      await writable.close();
      writable = null;
    } else {
      blobParts[0] = headerPacket;
      const blob = new Blob(blobParts, { type: 'application/octet-stream' });
      previewFile = new File([blob], fileName, { type: 'application/octet-stream' });
      if (triggerDownload) triggerBlobDownload(blob, fileName);
    }

    const elapsedMs = performance.now() - t0;
    return {
      ok: true,
      format: 'gsseq',
      version: outVersion,
      codec: seq.codec,
      writeMode: useFsa ? 'fsa' : 'blob',
      fileName,
      fileHandle: useFsa ? fileHandle : null,
      previewFile,
      frameCount: outFrames.length,
      sourceTotalPoints,
      cleanedTotalPoints,
      deletedTotalPoints,
      outputBytes: cursor,
      outputMiB: +(cursor / 1048576).toFixed(2),
      elapsedMs: +elapsedMs.toFixed(1),
    };
  } catch (err) {
    if (writable) {
      try { await writable.abort(); } catch {}
    }
    throw err;
  }
}

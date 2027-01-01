/**
 * Pure-Browser Multi-Frame .gsseq Streaming Crop / Moment-Merge Exporter.
 *
 * 100% browser closed-loop (zero backend / serve.py required):
 *   - Supports v1 (ply), v2 (sog-quantized + isolated speck filter), v4 (chunk-4dv + Morton 256-pt chunks).
 *   - Rejects v3/v5 anchor formats with a clear Chinese message.
 *   - Modes: 'budget' (visual-contribution Top-K), 'merge' (WebGPU Compute with smooth CPU Worker fallback),
 *     'alpha' (opacity threshold).
 *   - Primary disk write: File System Access API (`FileSystemWritableFileStream`) — reserves header,
 *     streams frames sequentially with 8-byte alignment, seeks to 0 to backfill exact GSEQ header ->
 *     flat JS heap even on GB-scale 550-frame sequences!
 *   - Fallback disk write: Blob + <a download> for Firefox / non-secure contexts, plus one-click local
 *     preview via `FileSystemFileHandle.getFile()` or in-memory `File`.
 */

import { getWebGpuMergeEngine, buildIsolatedOutlierMask } from './moment-merge-webgpu.js';
import { SPLAT_DELETED } from './cleanup/state-store.js';

const GSEQ_MAGIC_BYTES = new Uint8Array([0x47, 0x53, 0x45, 0x51]); // 'GSEQ'
const SOG2_MAGIC = 0x32474F53;
const CHUNK4DV_MAGIC = 0x31564434;
const CHUNK_SIZE = 256;
const CHUNK_FLOATS = 20;
const SH_BAND_COEFFS = [0, 3, 8, 15];
const SH_DC = 0.28209479177387814;
const INV_SQRT2 = Math.SQRT1_2;
const SQRT2 = Math.SQRT2;
const HALF_PI = Math.PI * 0.5;
const MIN_VISIBLE_ALPHA = 1 / 255;
const CELL_ROW = 18;
const CELL_LAYER = CELL_ROW * CELL_ROW;
const BLOB_WARN_BYTES = 512 * 1024 * 1024;
const PAD_ZERO = new Uint8Array(8);
const textEncoder = new TextEncoder();

const PRUNE_DEFAULTS = Object.freeze({
  floaterScaleRatio: 0.14,
  floaterMaxAlpha: 0.35,
  hardScaleRatio: 0.30,
  rCapRatio: 0.05,
});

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

function align8(v) {
  const rem = v % 8;
  return rem === 0 ? v : v + (8 - rem);
}

function countDeletedInState(state, count) {
  if (!state) return 0;
  const len = Math.min(count, state.length);
  let del = 0;
  for (let i = 0; i < len; i++) {
    if (state[i] & SPLAT_DELETED) del++;
  }
  return del;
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

// ---------------------------------------------------------------------------
// Visual-Contribution Top-K Pruning (1:1 parity with tools/converters/prune-gaussians.cjs)
// ---------------------------------------------------------------------------

function estimateCoreSpan(count, pos, alpha) {
  const xs = [], ys = [], zs = [];
  const stride = Math.max(1, Math.ceil(count / 8192));
  for (let i = 0; i < count; i += stride) {
    if (alpha[i] < 0.15) continue;
    const p3 = i * 3;
    xs.push(pos[p3]); ys.push(pos[p3 + 1]); zs.push(pos[p3 + 2]);
  }
  if (xs.length < 16) return 0;
  xs.sort((a, b) => a - b);
  ys.sort((a, b) => a - b);
  zs.sort((a, b) => a - b);
  const q = (arr, pct) => arr[Math.floor((arr.length - 1) * pct)];
  return Math.max(q(xs, 0.995) - q(xs, 0.005), q(ys, 0.995) - q(ys, 0.005), q(zs, 0.995) - q(zs, 0.005));
}

function selectKthLargest(arr, n, k) {
  let left = 0, right = n - 1;
  while (left < right) {
    const mid = (left + right) >>> 1;
    if (arr[mid] > arr[left]) { const t = arr[left]; arr[left] = arr[mid]; arr[mid] = t; }
    if (arr[right] > arr[left]) { const t = arr[left]; arr[left] = arr[right]; arr[right] = t; }
    if (arr[mid] > arr[right]) { const t = arr[mid]; arr[mid] = arr[right]; arr[right] = t; }
    const pivot = arr[right];
    let i = left, j = right - 1;
    while (true) {
      while (i <= j && arr[i] > pivot) i++;
      while (j >= i && arr[j] < pivot) j--;
      if (i >= j) break;
      const t = arr[i]; arr[i] = arr[j]; arr[j] = t;
      i++; j--;
    }
    arr[right] = arr[i]; arr[i] = pivot;
    if (i === k) return arr[i];
    if (i < k) left = i + 1; else right = i - 1;
  }
  return arr[left];
}

function pruneToBudget({ count, pos, scale = null, logScale = null, alpha, maxPoints }) {
  const budget = Math.floor(Number(maxPoints) || 0);
  const keepMask = new Uint8Array(count);
  if (!(budget > 0) || count <= budget) {
    keepMask.fill(1);
    return { keepMask, keptCount: count };
  }
  const span = estimateCoreSpan(count, pos, alpha);
  const floaterMaxScale = span > 1e-4 ? span * PRUNE_DEFAULTS.floaterScaleRatio : Infinity;
  const hardMaxScale = span > 1e-4 ? span * PRUNE_DEFAULTS.hardScaleRatio : Infinity;
  const rCap = span > 1e-4 ? span * PRUNE_DEFAULTS.rCapRatio : Infinity;
  const scores = new Float32Array(count);
  let positiveCount = 0;

  for (let i = 0, p3 = 0; i < count; i++, p3 += 3) {
    const a = alpha[i];
    if (!(a >= MIN_VISIBLE_ALPHA)) continue;
    const sx = scale ? scale[p3] : Math.exp(logScale[p3]);
    const sy = scale ? scale[p3 + 1] : Math.exp(logScale[p3 + 1]);
    const sz = scale ? scale[p3 + 2] : Math.exp(logScale[p3 + 2]);
    if (!Number.isFinite(sx + sy + sz)) continue;
    const sMax = sx > sy ? (sx > sz ? sx : sz) : (sy > sz ? sy : sz);
    if (sMax > hardMaxScale || (sMax > floaterMaxScale && a < PRUNE_DEFAULTS.floaterMaxAlpha)) continue;
    const area3 = (sx * sy + sy * sz + sz * sx) / 3;
    const rEff = area3 > 0 ? Math.sqrt(area3) : 0;
    const s = a * Math.sqrt(rEff < rCap ? rEff : rCap);
    if (s > 0) { scores[i] = s; positiveCount++; }
  }

  if (positiveCount <= budget) {
    let kept = 0;
    for (let i = 0; i < count; i++) if (scores[i] > 0) { keepMask[i] = 1; kept++; }
    return { keepMask, keptCount: kept };
  }

  const posScores = new Float32Array(positiveCount);
  let pIdx = 0;
  for (let i = 0; i < count; i++) if (scores[i] > 0) posScores[pIdx++] = scores[i];
  const threshold = selectKthLargest(posScores, positiveCount, budget - 1);
  let strictlyAbove = 0;
  for (let i = 0; i < count; i++) if (scores[i] > threshold) strictlyAbove++;
  let tiesLeft = Math.max(0, budget - strictlyAbove);
  let kept = 0;
  for (let i = 0; i < count; i++) {
    const s = scores[i];
    if (s > threshold) { keepMask[i] = 1; kept++; }
    else if (s === threshold && tiesLeft > 0) { keepMask[i] = 1; kept++; tiesLeft--; }
  }
  return { keepMask, keptCount: kept };
}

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
  const cap = Math.floor(Number(maxPoints) || 0);
  if (!(cap > 0) || visibleCount <= cap) {
    let kept = 0;
    for (let i = 0; i < count; i++) if (validMask[i]) kept++;
    return { keepMask: validMask, keptCount: kept, pruned: kept < count, untouched: kept === count };
  }
  let effAlpha = alpha;
  if (visibleCount < count) {
    effAlpha = new Float32Array(count);
    for (let i = 0; i < count; i++) effAlpha[i] = validMask[i] ? alpha[i] : 0;
  }
  const res = pruneToBudget({ count, pos, scale, logScale, alpha: effAlpha, maxPoints: cap });
  return { keepMask: res.keepMask, keptCount: res.keptCount, pruned: res.keptCount < count, untouched: false };
}

// ---------------------------------------------------------------------------
// CPU Worker Merge Helper (keeps UI responsive when WebGPU is unavailable)
// ---------------------------------------------------------------------------

class CpuMergeWorkerClient {
  constructor() {
    this.worker = new Worker(new URL('./moment-merge-worker.js', import.meta.url));
    this.reqId = 0;
    this.pending = new Map();
    this.worker.onmessage = ({ data }) => {
      const entry = this.pending.get(data.requestId);
      if (!entry) return;
      this.pending.delete(data.requestId);
      if (data.type === 'error') entry.reject(new Error(data.message || 'CPU 合并失败'));
      else entry.resolve(data.merged);
    };
    this.worker.onerror = err => {
      for (const [, p] of this.pending) p.reject(new Error(err?.message || 'CPU 合并 Worker 异常'));
      this.pending.clear();
    };
  }

  mergeSoaFrame(payload) {
    const requestId = ++this.reqId;
    return new Promise((resolve, reject) => {
      this.pending.set(requestId, { resolve, reject });
      this.worker.postMessage({ type: 'merge-soa', requestId, ...payload });
    });
  }

  dispose() {
    for (const [, p] of this.pending) p.reject(new DOMException('导出已取消', 'AbortError'));
    this.pending.clear();
    this.worker.terminate();
  }
}

async function createCpuMergeClient() {
  if (typeof Worker === 'function') {
    return new CpuMergeWorkerClient();
  }
  // Pure Node.js fallback (for unit tests without Web Worker API)
  const mod = await import('./moment-merge-core.js');
  const core = mod?.default?.mergeGaussiansToBudget
    ? mod.default
    : (mod?.mergeGaussiansToBudget ? mod : globalThis.MomentMergeCore);
  if (!core || typeof core.mergeGaussiansToBudget !== 'function') {
    throw new Error('当前环境缺少 MomentMergeCore，无法执行 CPU 矩匹配合并。');
  }
  return {
    async mergeSoaFrame(payload) {
      return core.mergeGaussiansToBudget(payload);
    },
    dispose() {},
  };
}

// ---------------------------------------------------------------------------
// v1 PLY Encode / Decode / Crop
// ---------------------------------------------------------------------------

function parsePlyMeta(bytes) {
  const scanLen = Math.min(bytes.byteLength, 16384);
  let scan = '';
  for (let i = 0; i < scanLen; i++) scan += String.fromCharCode(bytes[i]);
  const endMatch = /^end_header(\r?\n)/m.exec(scan);
  if (!endMatch) throw new Error('PLY 帧头无效（缺少 end_header）。');
  const eol = endMatch[1];
  const dataStart = endMatch.index + endMatch[0].length;
  const headerText = scan.slice(0, endMatch.index);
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
  if (!Number.isSafeInteger(count) || count <= 0 || stride <= 0 || dataStart + count * stride > bytes.byteLength) {
    throw new Error('PLY 帧顶点数量或数据长度无效。');
  }
  return { count, dataStart, stride, props, headerText, eol };
}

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

function readPlyScalar(view, row, prop) {
  return prop.fn.includes('8') ? view[prop.fn](row + prop.offset) : view[prop.fn](row + prop.offset, true);
}

function encodePlyMerged(merged, headerText, eol, shDim, shCoeffs) {
  const hasAntialiased = /^comment\s+antialiased\s+1\b/mi.test(headerText);
  const fields = ['x', 'y', 'z', 'f_dc_0', 'f_dc_1', 'f_dc_2'];
  for (let k = 0; k < shDim; k++) fields.push(`f_rest_${k}`);
  fields.push('opacity', 'scale_0', 'scale_1', 'scale_2', 'rot_0', 'rot_1', 'rot_2', 'rot_3');
  const hdrLines = ['ply', 'format binary_little_endian 1.0'];
  if (hasAntialiased) hdrLines.push('comment antialiased 1');
  hdrLines.push(`element vertex ${merged.count}`, ...fields.map(f => `property float ${f}`));
  const hdrBuf = buildUpdatedPlyHeader(hdrLines.join(eol), eol, merged.count);

  const outStride = fields.length * 4;
  const outBuf = new Uint8Array(hdrBuf.byteLength + merged.count * outStride);
  outBuf.set(hdrBuf, 0);
  const outView = new DataView(outBuf.buffer, hdrBuf.byteLength, merged.count * outStride);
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

async function processPlyFrame(rawBytes, opts, frameCtx, mergeEngine) {
  const meta = parsePlyMeta(rawBytes);
  const { count, dataStart, stride, props, headerText, eol } = meta;
  const rawState = frameCtx.frameState || null;
  const deletedCount = countDeletedInState(rawState, count);
  const frameState = deletedCount > 0 ? rawState : null;
  const cleanedCount = count - deletedCount;
  if (cleanedCount <= 0) {
    throw new Error(`第 ${frameCtx.frameNumber} 帧清理后剩余 0 个点，请保留至少 1 个点。`);
  }

  if (!frameState && !opts.filterIsolated &&
      (((opts.mode === 'budget' || opts.mode === 'merge') && !(opts.maxPoints > 0)) ||
       (opts.mode === 'alpha' && !(opts.minAlpha > 0)))) {
    return { frameBuf: rawBytes, inPoints: count, cleanedPoints: count, deletedPoints: 0, outPoints: count, pruned: false };
  }

  const compactPlyVerbatim = (keepPredicate, kept) => {
    const newHdr = buildUpdatedPlyHeader(headerText, eol, kept);
    const out = new Uint8Array(newHdr.byteLength + kept * stride);
    out.set(newHdr, 0);
    let dstOff = newHdr.byteLength;
    for (let i = 0; i < count; i++) {
      if (!keepPredicate(i)) continue;
      const srcOff = dataStart + i * stride;
      out.set(rawBytes.subarray(srcOff, srcOff + stride), dstOff);
      dstOff += stride;
    }
    return out;
  };

  const view = new DataView(rawBytes.buffer, rawBytes.byteOffset, rawBytes.byteLength);
  const px = props.get('x'), py = props.get('y'), pz = props.get('z');
  const ps0 = props.get('scale_0'), ps1 = props.get('scale_1'), ps2 = props.get('scale_2');
  const pop = props.get('opacity');
  const pr0 = props.get('rot_0'), pr1 = props.get('rot_1'), pr2 = props.get('rot_2'), pr3 = props.get('rot_3');

  if (opts.mode === 'merge') {
    const cap = Math.floor(Number(opts.maxPoints) || 0);
    if (!opts.filterIsolated && (!(cap > 0) || cleanedCount <= cap)) {
      if (!frameState) {
        return { frameBuf: rawBytes, inPoints: count, cleanedPoints: count, deletedPoints: 0, outPoints: count, pruned: false };
      }
      // Clean-only lossless verbatim vertex compaction (zero float re-quantization loss)
      const outBuf = compactPlyVerbatim(i => !(frameState[i] & SPLAT_DELETED), cleanedCount);
      return { frameBuf: outBuf, inPoints: count, cleanedPoints: cleanedCount, deletedPoints: deletedCount, outPoints: cleanedCount, pruned: true };
    }
    const pdc0 = props.get('f_dc_0'), pdc1 = props.get('f_dc_1'), pdc2 = props.get('f_dc_2');
    const shRest = [];
    for (let k = 0; k < 45; k++) { const p = props.get(`f_rest_${k}`); if (!p) break; shRest.push(p); }
    const shDim = [0, 9, 24, 45].includes(shRest.length) ? shRest.length : 0;
    const shCoeffs = shDim / 3;

    const pos = new Float32Array(cleanedCount * 3);
    const logScale = new Float32Array(cleanedCount * 3);
    const quat = new Float32Array(cleanedCount * 4);
    const rgb = new Float32Array(cleanedCount * 3);
    const alpha = new Float32Array(cleanedCount);
    const shN = shDim > 0 ? new Float32Array(cleanedCount * shDim) : null;
    let visibleCount = 0;

    let dst = 0;
    for (let i = 0; i < count; i++) {
      if (frameState && (frameState[i] & SPLAT_DELETED)) continue;
      const row = dataStart + i * stride;
      const p3 = dst * 3, p4 = dst * 4;
      pos[p3] = readPlyScalar(view, row, px);
      pos[p3 + 1] = readPlyScalar(view, row, py);
      pos[p3 + 2] = readPlyScalar(view, row, pz);
      logScale[p3] = readPlyScalar(view, row, ps0);
      logScale[p3 + 1] = readPlyScalar(view, row, ps1);
      logScale[p3 + 2] = readPlyScalar(view, row, ps2);
      alpha[dst] = sigmoid(readPlyScalar(view, row, pop));
      if (alpha[dst] >= MIN_VISIBLE_ALPHA) visibleCount++;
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
        const base = dst * shDim;
        for (let k = 0; k < shCoeffs; k++) {
          shN[base + k * 3] = readPlyScalar(view, row, shRest[k]);
          shN[base + k * 3 + 1] = readPlyScalar(view, row, shRest[shCoeffs + k]);
          shN[base + k * 3 + 2] = readPlyScalar(view, row, shRest[shCoeffs * 2 + k]);
        }
      }
      dst++;
    }
    let isoRemoved = 0;
    if (opts.filterIsolated) {
      const iso = buildIsolatedOutlierMask({ count: cleanedCount, pos, alpha });
      if (iso) {
        isoRemoved = iso.removed;
        visibleCount = 0;
        for (let i = 0; i < cleanedCount; i++) {
          if (!iso.keepMask[i]) alpha[i] = 0;
          else if (alpha[i] >= MIN_VISIBLE_ALPHA) visibleCount++;
        }
      }
    }
    if ((!(cap > 0) || visibleCount <= cap) && isoRemoved === 0) {
      if (!frameState) {
        return { frameBuf: rawBytes, inPoints: count, cleanedPoints: count, deletedPoints: 0, outPoints: count, pruned: false };
      }
      const outBuf = compactPlyVerbatim(i => !(frameState[i] & SPLAT_DELETED), cleanedCount);
      return { frameBuf: outBuf, inPoints: count, cleanedPoints: cleanedCount, deletedPoints: deletedCount, outPoints: cleanedCount, pruned: true };
    }
    const effCap = cap > 0 ? Math.min(cap, visibleCount) : visibleCount;
    if (effCap <= 0) throw new Error(`第 ${frameCtx.frameNumber} 帧合并后剩余 0 个点。`);
    const merged = await mergeEngine.mergeSoaFrame({
      count: cleanedCount, pos, logScale, quat, rgb, alpha, shN, shDim, maxPoints: effCap, ...(opts.mergeOpts || {}),
    });
    if (merged.count <= 0) throw new Error(`第 ${frameCtx.frameNumber} 帧合并后剩余 0 个点。`);
    const outBuf = encodePlyMerged(merged, headerText, eol, shDim, shCoeffs);
    return { frameBuf: outBuf, inPoints: count, cleanedPoints: cleanedCount, deletedPoints: deletedCount, outPoints: merged.count, pruned: merged.count < count };
  }

  // budget or alpha
  const pos = new Float32Array(count * 3);
  const logScale = new Float32Array(count * 3);
  const alpha = new Float32Array(count);
  const validMask = new Uint8Array(count);
  for (let i = 0; i < count; i++) {
    if (frameState && (frameState[i] & SPLAT_DELETED)) continue;
    const row = dataStart + i * stride;
    const p3 = i * 3;
    const x = readPlyScalar(view, row, px), y = readPlyScalar(view, row, py), z = readPlyScalar(view, row, pz);
    const ls0 = readPlyScalar(view, row, ps0), ls1 = readPlyScalar(view, row, ps1), ls2 = readPlyScalar(view, row, ps2);
    const a = sigmoid(readPlyScalar(view, row, pop));
    let rotOk = true;
    if (pr0 && pr1 && pr2 && pr3) {
      rotOk = Math.hypot(
        readPlyScalar(view, row, pr0), readPlyScalar(view, row, pr1),
        readPlyScalar(view, row, pr2), readPlyScalar(view, row, pr3)
      ) > 0;
    }
    pos[p3] = x; pos[p3 + 1] = y; pos[p3 + 2] = z;
    logScale[p3] = ls0; logScale[p3 + 1] = ls1; logScale[p3 + 2] = ls2;
    alpha[i] = a;
    if (rotOk && Number.isFinite(x + y + z + ls0 + ls1 + ls2 + a)) validMask[i] = 1;
  }
  if (opts.filterIsolated) {
    const iso = buildIsolatedOutlierMask({ count, pos, alpha, validMask });
    if (iso) {
      for (let i = 0; i < count; i++) if (!iso.keepMask[i]) validMask[i] = 0;
    }
  }
  const res = buildCropKeepMask({ count, pos, logScale, alpha, validMask, mode: opts.mode, maxPoints: opts.maxPoints, minAlpha: opts.minAlpha });
  if (res.keptCount <= 0) {
    throw new Error(`第 ${frameCtx.frameNumber} 帧（sourceFrame=${frameCtx.sourceFrame}）裁剪后剩余 0 个点，请调低阈值或放宽裁剪参数。`);
  }
  if (res.untouched) {
    return { frameBuf: rawBytes, inPoints: count, cleanedPoints: cleanedCount, deletedPoints: deletedCount, outPoints: count, pruned: false };
  }

  const out = compactPlyVerbatim(i => res.keepMask[i] !== 0, res.keptCount);
  return { frameBuf: out, inPoints: count, cleanedPoints: cleanedCount, deletedPoints: deletedCount, outPoints: res.keptCount, pruned: res.keptCount < count };
}

// ---------------------------------------------------------------------------
// v2 SOG2 Encode / Decode / Crop
// ---------------------------------------------------------------------------

function sogCell(labels, p4) {
  return 1 + (labels[p4] >>> 12) + CELL_ROW * (1 + (labels[p4 + 1] >>> 12)) +
    CELL_LAYER * (1 + (labels[p4 + 2] >>> 12));
}

function occupiedSogCells(count, meansLabel, sh0, lut, frameState = null) {
  const totalCells = CELL_LAYER * CELL_ROW;
  const sizes = new Uint32Array(totalCells);
  const solid = new Uint8Array(totalCells);
  const keep = new Uint8Array(totalCells);
  let visible = 0;
  for (let idx = 0, i = 0; idx < count; idx++, i += 4) {
    if (frameState && (frameState[idx] & SPLAT_DELETED)) continue;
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

function decodeSogQuat(qm0, qm1, qm2, qm3, quatEncoding, out, off) {
  if (quatEncoding === 0) {
    const ax0 = (qm0 - 128) / 127, ax1 = (qm1 - 128) / 127, ax2 = (qm2 - 128) / 127;
    const d = Math.hypot(ax0, ax1, ax2);
    const n = d * HALF_PI;
    const k = d > 1e-6 ? Math.sin(n) / d : HALF_PI;
    const w = Math.cos(n), x = ax0 * k, y = ax1 * k, z = ax2 * k;
    const inv = 1 / (Math.hypot(w, x, y, z) || 1);
    out[off] = w * inv; out[off + 1] = x * inv; out[off + 2] = y * inv; out[off + 3] = z * inv;
    return;
  }
  const t0 = (qm0 / 255 - 0.5) * SQRT2, t1 = (qm1 / 255 - 0.5) * SQRT2, t2 = (qm2 / 255 - 0.5) * SQRT2;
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
    const n = Math.acos(Math.min(1, Math.max(0, w)));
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

function encodeSog2Merged(merged, rawBytes, meta) {
  const { hasShN, shNCount, shRowBytes, quatEncoding, flags, lut, shNCentroids } = meta;
  const M = merged.count;
  let newShNCount = 0;
  let labelRemap = null;
  let usedOldLabels = null;
  if (hasShN) {
    labelRemap = new Int32Array(shNCount).fill(-1);
    usedOldLabels = [];
    for (let i = 0; i < M; i++) {
      const oldLabel = merged.shLabels[i];
      if (oldLabel >= shNCount) throw new Error(`SOG2 SH 码本索引越界 (${oldLabel} >= ${shNCount})。`);
      if (labelRemap[oldLabel] === -1) {
        labelRemap[oldLabel] = newShNCount++;
        usedOldLabels.push(oldLabel);
      }
    }
  }
  const newFlags = (flags & ~1) | ((hasShN && newShNCount > 65535 && quatEncoding === 0) ? 1 : 0);
  const shBytes = hasShN ? newShNCount * shRowBytes : 0;
  const outBuf = new Uint8Array(48 + 4096 + M * 20 + shBytes);
  outBuf.set(rawBytes.subarray(0, 48 + 4096), 0);
  const outView = new DataView(outBuf.buffer);
  outView.setUint32(4, M, true);
  outView.setUint32(8, hasShN ? newShNCount : 0, true);
  outView.setUint8(14, newFlags);

  const slog1p = v => (v >= 0 ? Math.log1p(v) : -Math.log1p(-v));
  let mMin0 = Infinity, mMin1 = Infinity, mMin2 = Infinity;
  let mMax0 = -Infinity, mMax1 = -Infinity, mMax2 = -Infinity;
  let sMin = Infinity, sMax = -Infinity, cMin = Infinity, cMax = -Infinity;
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

  const outLut = new Float32Array(outBuf.buffer, 48, 1024);
  for (let i = 0; i < 256; i++) {
    const t = i / 255;
    outLut[i * 4 + 0] = Math.exp(sMin + t * (sMax - sMin));
    outLut[i * 4 + 1] = cMin + t * (cMax - cMin);
    outLut[i * 4 + 2] = lut[i * 4 + 2];
    outLut[i * 4 + 3] = t;
  }

  let outOff = 48 + 4096;
  const outMeansLabel = new Uint16Array(outBuf.buffer, outOff, M * 4); outOff += M * 8;
  const outQuatMeta = new Uint8Array(outBuf.buffer, outOff, M * 4); outOff += M * 4;
  const outScale = new Uint8Array(outBuf.buffer, outOff, M * 4); outOff += M * 4;
  const outSh0 = new Uint8Array(outBuf.buffer, outOff, M * 4); outOff += M * 4;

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
    const outShC = new Uint8Array(outBuf.buffer, outOff, shBytes);
    for (let c = 0; c < newShNCount; c++) {
      const srcBase = usedOldLabels[c] * shRowBytes;
      outShC.set(shNCentroids.subarray(srcBase, srcBase + shRowBytes), c * shRowBytes);
    }
  }
  return outBuf;
}

function compactSog2Lossless(rawBytes, count, keepPredicate, kept, {
  hasShN, shNCount, shRowBytes, quatEncoding, flags,
  meansLabel, quatMeta, scaleIdx, sh0Idx, shNCentroids,
}) {
  let newShNCount = 0;
  let labelRemap = null, usedOldLabels = null;
  if (hasShN) {
    labelRemap = new Int32Array(shNCount).fill(-1);
    usedOldLabels = [];
    for (let i = 0; i < count; i++) {
      if (!keepPredicate(i)) continue;
      const p4 = i * 4;
      const oldLabel = meansLabel[p4 + 3] + ((flags & 1) ? (quatMeta[p4 + 3] << 16) : 0);
      if (oldLabel >= shNCount) throw new Error(`SOG2 SH 码本索引越界 (${oldLabel} >= ${shNCount})。`);
      if (labelRemap[oldLabel] === -1) { labelRemap[oldLabel] = newShNCount++; usedOldLabels.push(oldLabel); }
    }
  }

  const newFlags = (flags & ~1) | ((hasShN && newShNCount > 65535 && quatEncoding === 0) ? 1 : 0);
  const shBytes = hasShN ? newShNCount * shRowBytes : 0;
  const outBuf = new Uint8Array(48 + 4096 + kept * 20 + shBytes);
  outBuf.set(rawBytes.subarray(0, 48 + 4096), 0);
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
    if (!keepPredicate(i)) continue;
    const s4 = i * 4, d4 = dst * 4;
    outMeansLabel[d4] = meansLabel[s4]; outMeansLabel[d4 + 1] = meansLabel[s4 + 1]; outMeansLabel[d4 + 2] = meansLabel[s4 + 2];
    outQuatMeta[d4] = quatMeta[s4]; outQuatMeta[d4 + 1] = quatMeta[s4 + 1]; outQuatMeta[d4 + 2] = quatMeta[s4 + 2];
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
  return outBuf;
}

async function processSog2Frame(rawBytes, opts, frameCtx, mergeEngine) {
  if (rawBytes.byteLength < 48) throw new Error('SOG2 帧长度不足。');
  const view = new DataView(rawBytes.buffer, rawBytes.byteOffset, rawBytes.byteLength);
  if (view.getUint32(0, true) !== SOG2_MAGIC) throw new Error('无效的 SOG2 帧头。');
  const count = view.getUint32(4, true);
  const shNCount = view.getUint32(8, true);
  const shBands = view.getUint8(12);
  const quatEncoding = view.getUint8(13);
  const flags = view.getUint8(14);
  const shCoeffs = SH_BAND_COEFFS[shBands];
  if (!(count > 0) || shCoeffs === undefined || (quatEncoding !== 0 && quatEncoding !== 1)) {
    throw new Error('SOG2 帧头字段无效。');
  }
  const hasShN = shCoeffs > 0 && shNCount > 0;
  const rawShStride = shCoeffs > 0 ? Math.ceil((shCoeffs * 3) / 4) : 0;
  const shRowBytes = rawShStride * 4;
  const expectedBytes = 48 + 4096 + count * 20 + (hasShN ? shNCount * shRowBytes : 0);
  if (rawBytes.byteLength < expectedBytes) throw new Error('SOG2 帧数据被截断。');

  const rawState = frameCtx.frameState || null;
  const deletedCount = countDeletedInState(rawState, count);
  const frameState = deletedCount > 0 ? rawState : null;
  const cleanedCount = count - deletedCount;
  if (cleanedCount <= 0) {
    throw new Error(`第 ${frameCtx.frameNumber} 帧清理后剩余 0 个点，请保留至少 1 个点。`);
  }

  const noFilter = !frameState && !opts.filterIsolated &&
    (((opts.mode === 'budget' || opts.mode === 'merge') && !(opts.maxPoints > 0)) ||
     (opts.mode === 'alpha' && !(opts.minAlpha > 0)));
  if (noFilter) return { frameBuf: rawBytes, inPoints: count, cleanedPoints: count, deletedPoints: 0, outPoints: count, pruned: false };

  const min0 = view.getFloat32(16, true), min1 = view.getFloat32(20, true), min2 = view.getFloat32(24, true);
  const sp0 = view.getFloat32(28, true) - min0;
  const sp1 = view.getFloat32(32, true) - min1;
  const sp2 = view.getFloat32(36, true) - min2;
  const lut = new Float32Array(rawBytes.buffer, rawBytes.byteOffset + 48, 1024);

  let off = 48 + 4096;
  const meansLabel = new Uint16Array(rawBytes.buffer, rawBytes.byteOffset + off, count * 4); off += count * 8;
  const quatMeta = new Uint8Array(rawBytes.buffer, rawBytes.byteOffset + off, count * 4); off += count * 4;
  const scaleIdx = new Uint8Array(rawBytes.buffer, rawBytes.byteOffset + off, count * 4); off += count * 4;
  const sh0Idx = new Uint8Array(rawBytes.buffer, rawBytes.byteOffset + off, count * 4); off += count * 4;
  const shNCentroids = hasShN ? new Uint8Array(rawBytes.buffer, rawBytes.byteOffset + off, shNCount * shRowBytes) : null;

  const compactMeta = { hasShN, shNCount, shRowBytes, quatEncoding, flags, meansLabel, quatMeta, scaleIdx, sh0Idx, shNCentroids };
  const occupied = opts.filterIsolated ? occupiedSogCells(count, meansLabel, sh0Idx, lut, frameState) : null;
  const decAxis = (q, lo, sp) => {
    const v = lo + (q / 65535) * sp;
    return v >= 0 ? Math.expm1(v) : -Math.expm1(-v);
  };

  if (opts.mode === 'merge') {
    const cap = Math.floor(Number(opts.maxPoints) || 0);
    if (!opts.filterIsolated && (!(cap > 0) || cleanedCount <= cap)) {
      if (!frameState) {
        return { frameBuf: rawBytes, inPoints: count, cleanedPoints: count, deletedPoints: 0, outPoints: count, pruned: false };
      }
      // Clean-only lossless SOG2 compaction (zero re-quantization loss)
      const outBuf = compactSog2Lossless(rawBytes, count, i => !(frameState[i] & SPLAT_DELETED), cleanedCount, compactMeta);
      return { frameBuf: outBuf, inPoints: count, cleanedPoints: cleanedCount, deletedPoints: deletedCount, outPoints: cleanedCount, pruned: true };
    }

    const pos = new Float32Array(cleanedCount * 3);
    const scale = new Float32Array(cleanedCount * 3);
    const quat = new Float32Array(cleanedCount * 4);
    const rgb = new Float32Array(cleanedCount * 3);
    const alpha = new Float32Array(cleanedCount);
    const shLabels = hasShN ? new Uint32Array(cleanedCount) : null;
    let visibleCount = 0;

    let dst = 0;
    for (let i = 0; i < count; i++) {
      if (frameState && (frameState[i] & SPLAT_DELETED)) continue;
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
      const ok = !occupied || occupied[sogCell(meansLabel, s4)];
      const a = ok ? lut[sh0Idx[s4 + 3] * 4 + 3] : 0;
      alpha[dst] = a;
      if (a >= MIN_VISIBLE_ALPHA) visibleCount++;
      decodeSogQuat(quatMeta[s4], quatMeta[s4 + 1], quatMeta[s4 + 2], quatMeta[s4 + 3], quatEncoding, quat, p4);
      if (shLabels) shLabels[dst] = meansLabel[s4 + 3] + ((flags & 1) ? (quatMeta[s4 + 3] << 16) : 0);
      dst++;
    }
    let isoRemoved = 0;
    if (opts.filterIsolated) {
      const iso = buildIsolatedOutlierMask({ count: cleanedCount, pos, alpha });
      if (iso) {
        isoRemoved = iso.removed;
        visibleCount = 0;
        for (let i = 0; i < cleanedCount; i++) {
          if (!iso.keepMask[i]) alpha[i] = 0;
          else if (alpha[i] >= MIN_VISIBLE_ALPHA) visibleCount++;
        }
      }
    }
    if ((!(cap > 0) || visibleCount <= cap) && !occupied && isoRemoved === 0) {
      if (!frameState) {
        return { frameBuf: rawBytes, inPoints: count, cleanedPoints: count, deletedPoints: 0, outPoints: count, pruned: false };
      }
      const outBuf = compactSog2Lossless(rawBytes, count, i => !(frameState[i] & SPLAT_DELETED), cleanedCount, compactMeta);
      return { frameBuf: outBuf, inPoints: count, cleanedPoints: cleanedCount, deletedPoints: deletedCount, outPoints: cleanedCount, pruned: true };
    }
    const effCap = cap > 0 ? Math.min(cap, visibleCount) : visibleCount;
    if (effCap <= 0) throw new Error(`第 ${frameCtx.frameNumber} 帧合并后剩余 0 个点。`);
    const merged = await mergeEngine.mergeSoaFrame({
      count: cleanedCount, pos, scale, quat, rgb, alpha, shLabels, maxPoints: effCap, ...(opts.mergeOpts || {}),
    });
    if (merged.count <= 0) throw new Error(`第 ${frameCtx.frameNumber} 帧合并后剩余 0 个点。`);
    const outBuf = encodeSog2Merged(merged, rawBytes, { hasShN, shNCount, shRowBytes, quatEncoding, flags, lut, shNCentroids });
    return { frameBuf: outBuf, inPoints: count, cleanedPoints: cleanedCount, deletedPoints: deletedCount, outPoints: merged.count, pruned: merged.count < count };
  }

  // budget or alpha
  const pos = new Float32Array(count * 3);
  const scale = new Float32Array(count * 3);
  const alpha = new Float32Array(count);
  const validMask = new Uint8Array(count);
  for (let i = 0; i < count; i++) {
    if (frameState && (frameState[i] & SPLAT_DELETED)) continue;
    const p3 = i * 3, p4 = i * 4;
    const x = decAxis(meansLabel[p4], min0, sp0);
    const y = decAxis(meansLabel[p4 + 1], min1, sp1);
    const z = decAxis(meansLabel[p4 + 2], min2, sp2);
    const sx = lut[scaleIdx[p4] * 4], sy = lut[scaleIdx[p4 + 1] * 4], sz = lut[scaleIdx[p4 + 2] * 4];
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
  const res = buildCropKeepMask({ count, pos, scale, alpha, validMask, mode: opts.mode, maxPoints: opts.maxPoints, minAlpha: opts.minAlpha });
  if (res.keptCount <= 0) {
    throw new Error(`第 ${frameCtx.frameNumber} 帧（sourceFrame=${frameCtx.sourceFrame}）裁剪后剩余 0 个点，请调低阈值或放宽裁剪参数。`);
  }
  if (res.untouched) {
    return { frameBuf: rawBytes, inPoints: count, cleanedPoints: cleanedCount, deletedPoints: deletedCount, outPoints: count, pruned: false };
  }

  const outBuf = compactSog2Lossless(rawBytes, count, i => res.keepMask[i] !== 0, res.keptCount, compactMeta);
  return { frameBuf: outBuf, inPoints: count, cleanedPoints: cleanedCount, deletedPoints: deletedCount, outPoints: res.keptCount, pruned: res.keptCount < count };
}

// ---------------------------------------------------------------------------
// v4 4DV1 Encode / Decode / Crop (with WebGPU direct fast path on merge)
// ---------------------------------------------------------------------------

function decode4dv1(rawBytes, frameState = null) {
  if (rawBytes.byteLength < 32) throw new Error('4DV1 帧长度不足。');
  const view = new DataView(rawBytes.buffer, rawBytes.byteOffset, rawBytes.byteLength);
  if (view.getUint32(0, true) !== CHUNK4DV_MAGIC) throw new Error('无效的 4DV1 帧头。');
  const count = view.getUint32(4, true);
  const chunkCount = view.getUint32(8, true);
  const shBands = view.getUint8(12);
  const flags = view.getUint8(13);
  const chunkFloats = view.getUint8(14);
  const shCoeffs = SH_BAND_COEFFS[shBands];
  if (!(count > 0) || chunkCount !== Math.ceil(count / 256) || chunkFloats !== 20 || shCoeffs === undefined) {
    throw new Error('4DV1 帧头字段无效。');
  }
  const shDim = shCoeffs * 3;
  const expected = 32 + chunkCount * 80 + count * 16 + count * shDim;
  if (rawBytes.byteLength < expected) throw new Error('4DV1 帧数据被截断。');

  let off = 32;
  const chunks = new Float32Array(rawBytes.buffer, rawBytes.byteOffset + off, chunkCount * 20); off += chunkCount * 80;
  const packed = new Uint32Array(rawBytes.buffer, rawBytes.byteOffset + off, count * 4); off += count * 16;
  const rawSh = shDim > 0 ? new Uint8Array(rawBytes.buffer, rawBytes.byteOffset + off, count * shDim) : null;

  const deletedCount = countDeletedInState(frameState, count);
  const outCount = count - deletedCount;
  const pos = new Float32Array(outCount * 3);
  const logScale = new Float32Array(outCount * 3);
  const quat = new Float32Array(outCount * 4);
  const rgb = new Float32Array(outCount * 3);
  const alpha = new Float32Array(outCount);
  const shN = shDim > 0 ? new Float32Array(outCount * shDim) : null;

  let dst = 0;
  for (let i = 0; i < count; i++) {
    if (deletedCount > 0 && (frameState[i] & SPLAT_DELETED)) continue;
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
  return { count: outCount, origCount: count, deletedCount, pos, logScale, quat, rgb, alpha, shN, shBands, shDim, antialiased: (flags & 2) !== 0 };
}

function pack4dv1Cpu({ count, pos, logScale, quat, rgb, alpha, shN, shBands, shDim, antialiased }, order) {
  const chunkCount = Math.ceil(count / CHUNK_SIZE);
  const chunksBytes = chunkCount * CHUNK_FLOATS * 4;
  const packedBytes = count * 16;
  const shBytes = count * shDim;
  const outBuf = new Uint8Array(32 + chunksBytes + packedBytes + shBytes);
  const view = new DataView(outBuf.buffer);
  view.setUint32(0, CHUNK4DV_MAGIC, true);
  view.setUint32(4, count, true);
  view.setUint32(8, chunkCount, true);
  view.setUint8(12, shBands);
  view.setUint8(13, antialiased ? 2 : 0);
  view.setUint8(14, CHUNK_FLOATS);
  view.setUint8(15, 0);

  let off = 32;
  const chunks = new Float32Array(outBuf.buffer, off, chunkCount * CHUNK_FLOATS); off += chunksBytes;
  const packed = new Uint32Array(outBuf.buffer, off, count * 4); off += packedBytes;
  const shOut = shDim > 0 ? new Uint8Array(outBuf.buffer, off, shBytes) : null;

  for (let c = 0; c < chunkCount; c++) {
    const start = c * CHUNK_SIZE;
    const end = Math.min(count, start + CHUNK_SIZE);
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
      let r = rgb[k3], g = rgb[k3 + 1], b = rgb[k3 + 2];
      if (shBands === 0) { if (r < 0) r = 0; if (g < 0) g = 0; if (b < 0) b = 0; }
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
    chunks[cb] = minX; chunks[cb + 1] = minY; chunks[cb + 2] = minZ; chunks[cb + 3] = maxX;
    chunks[cb + 4] = maxY; chunks[cb + 5] = maxZ; chunks[cb + 6] = loSx; chunks[cb + 7] = loSy;
    chunks[cb + 8] = loSz; chunks[cb + 9] = hiSx; chunks[cb + 10] = hiSy; chunks[cb + 11] = hiSz;
    chunks[cb + 12] = minR; chunks[cb + 13] = minG; chunks[cb + 14] = minB; chunks[cb + 15] = maxR;
    chunks[cb + 16] = maxG; chunks[cb + 17] = maxB; chunks[cb + 18] = minSh; chunks[cb + 19] = maxSh;

    const invX = 2047 / (maxX - minX), invY = 1023 / (maxY - minY), invZ = 2047 / (maxZ - minZ);
    const invSx = 2047 / (hiSx - loSx), invSy = 1023 / (hiSy - loSy), invSz = 2047 / (hiSz - loSz);
    const invR = 255 / (maxR - minR), invG = 255 / (maxG - minG), invB = 255 / (maxB - minB);
    const invSh = shDim > 0 ? 255 / (maxSh - minSh) : 0;

    for (let i = start; i < end; i++) {
      const k = order[i], k3 = k * 3, k4 = k * 4, p4 = i * 4;
      let px = Math.round((pos[k3] - minX) * invX);
      let py = Math.round((pos[k3 + 1] - minY) * invY);
      let pz = Math.round((pos[k3 + 2] - minZ) * invZ);
      px = px < 0 ? 0 : px > 2047 ? 2047 : px;
      py = py < 0 ? 0 : py > 1023 ? 1023 : py;
      pz = pz < 0 ? 0 : pz > 2047 ? 2047 : pz;
      packed[p4] = ((px << 21) | (py << 11) | pz) >>> 0;

      let q0 = quat[k4], q1 = quat[k4 + 1], q2 = quat[k4 + 2], q3 = quat[k4 + 3];
      const a0 = Math.abs(q0), a1 = Math.abs(q1), a2 = Math.abs(q2), a3 = Math.abs(q3);
      let largest = 0, maxA = a0;
      if (a1 > maxA) { maxA = a1; largest = 1; }
      if (a2 > maxA) { maxA = a2; largest = 2; }
      if (a3 > maxA) { largest = 3; }
      const sign = (largest === 0 ? q0 : largest === 1 ? q1 : largest === 2 ? q2 : q3) < 0 ? -1 : 1;
      q0 *= sign; q1 *= sign; q2 *= sign; q3 *= sign;
      let s0, s1, s2;
      if (largest === 0) { s0 = q1; s1 = q2; s2 = q3; }
      else if (largest === 1) { s0 = q0; s1 = q2; s2 = q3; }
      else if (largest === 2) { s0 = q0; s1 = q1; s2 = q3; }
      else { s0 = q0; s1 = q1; s2 = q2; }
      let r0 = Math.round((s0 * INV_SQRT2 + 0.5) * 1023);
      let r1 = Math.round((s1 * INV_SQRT2 + 0.5) * 1023);
      let r2 = Math.round((s2 * INV_SQRT2 + 0.5) * 1023);
      r0 = r0 < 0 ? 0 : r0 > 1023 ? 1023 : r0;
      r1 = r1 < 0 ? 0 : r1 > 1023 ? 1023 : r1;
      r2 = r2 < 0 ? 0 : r2 > 1023 ? 1023 : r2;
      packed[p4 + 1] = ((largest << 30) | (r0 << 20) | (r1 << 10) | r2) >>> 0;

      let sx = Math.round((logScale[k3] - loSx) * invSx);
      let sy = Math.round((logScale[k3 + 1] - loSy) * invSy);
      let sz = Math.round((logScale[k3 + 2] - loSz) * invSz);
      sx = sx < 0 ? 0 : sx > 2047 ? 2047 : sx;
      sy = sy < 0 ? 0 : sy > 1023 ? 1023 : sy;
      sz = sz < 0 ? 0 : sz > 2047 ? 2047 : sz;
      packed[p4 + 2] = ((sx << 21) | (sy << 11) | sz) >>> 0;

      let cr = rgb[k3], cg = rgb[k3 + 1], cbv = rgb[k3 + 2];
      if (shBands === 0) { if (cr < 0) cr = 0; if (cg < 0) cg = 0; if (cbv < 0) cbv = 0; }
      let qr = Math.round((cr - minR) * invR);
      let qg = Math.round((cg - minG) * invG);
      let qb = Math.round((cbv - minB) * invB);
      let qa = Math.round(alpha[k] * 255);
      qr = qr < 0 ? 0 : qr > 255 ? 255 : qr;
      qg = qg < 0 ? 0 : qg > 255 ? 255 : qg;
      qb = qb < 0 ? 0 : qb > 255 ? 255 : qb;
      qa = qa < 1 ? 1 : qa > 255 ? 255 : qa;
      packed[p4 + 3] = ((qr << 24) | (qg << 16) | (qb << 8) | qa) >>> 0;

      if (shDim > 0) {
        const sb = k * shDim, db = i * shDim;
        for (let d = 0; d < shDim; d++) {
          let q = Math.round((shN[sb + d] - minSh) * invSh);
          shOut[db + d] = q < 0 ? 0 : q > 255 ? 255 : q;
        }
      }
    }
  }
  return outBuf;
}

async function process4dv1Frame(rawBytes, opts, frameCtx, webgpuEngine, cpuWorker, mortonScratch) {
  const hdrView = new DataView(rawBytes.buffer, rawBytes.byteOffset, rawBytes.byteLength);
  if (rawBytes.byteLength < 32 || hdrView.getUint32(0, true) !== CHUNK4DV_MAGIC) {
    throw new Error('无效的 4DV1 帧头。');
  }
  const origCount = hdrView.getUint32(4, true);
  const rawState = frameCtx.frameState || null;
  const deletedCount = countDeletedInState(rawState, origCount);
  const frameState = deletedCount > 0 ? rawState : null;
  const cleanedCount = origCount - deletedCount;
  if (cleanedCount <= 0) {
    throw new Error(`第 ${frameCtx.frameNumber} 帧清理后剩余 0 个点，请保留至少 1 个点。`);
  }

  if (!frameState && !opts.filterIsolated &&
      (((opts.mode === 'budget' || opts.mode === 'merge') && !(opts.maxPoints > 0)) ||
       (opts.mode === 'alpha' && !(opts.minAlpha > 0)))) {
    return { frameBuf: rawBytes, inPoints: origCount, cleanedPoints: origCount, deletedPoints: 0, outPoints: origCount, pruned: false };
  }

  // Fast WebGPU end-to-end 4DV1 path for moment-matching merge (supports both zero-delete fast path and SPLAT_DELETED stripping)
  if (opts.mode === 'merge' && webgpuEngine && !webgpuEngine.lost) {
    return await webgpuEngine.merge4dv1Frame(rawBytes, {
      maxPoints: opts.maxPoints,
      filterIsolated: Boolean(opts.filterIsolated),
      deletedState: frameState,
      ...(opts.mergeOpts || {}),
    });
  }

  if (opts.mode === 'merge') {
    const dec = decode4dv1(rawBytes, frameState);
    const { count, pos, logScale, quat, rgb, alpha, shN, shBands, shDim, antialiased } = dec;
    const cap = Math.floor(Number(opts.maxPoints) || 0);
    let visibleCount = 0;
    let isoRemoved = 0;
    if (opts.filterIsolated) {
      const iso = buildIsolatedOutlierMask({ count, pos, alpha });
      if (iso) {
        isoRemoved = iso.removed;
        for (let i = 0; i < count; i++) if (!iso.keepMask[i]) alpha[i] = 0;
      }
    }
    for (let i = 0; i < count; i++) if (alpha[i] >= MIN_VISIBLE_ALPHA) visibleCount++;
    if ((!(cap > 0) || visibleCount <= cap) && isoRemoved === 0) {
      if (!frameState) {
        return { frameBuf: rawBytes, inPoints: origCount, cleanedPoints: origCount, deletedPoints: 0, outPoints: origCount, pruned: false };
      }
      // Clean-only without merge: pack surviving points directly
      const order = mortonOrder(pos, count, mortonScratch);
      const frameBuf = pack4dv1Cpu({ count, pos, logScale, quat, rgb, alpha, shN, shBands, shDim, antialiased }, order);
      return { frameBuf, inPoints: origCount, cleanedPoints: count, deletedPoints: deletedCount, outPoints: count, pruned: true };
    }
    const effCap = cap > 0 ? Math.min(cap, visibleCount) : visibleCount;
    if (effCap <= 0) throw new Error(`第 ${frameCtx.frameNumber} 帧合并后剩余 0 个点。`);
    const merged = await cpuWorker.mergeSoaFrame({
      count, pos, logScale, quat, rgb, alpha, shN, shDim, maxPoints: effCap, ...(opts.mergeOpts || {}),
    });
    if (merged.count <= 0) throw new Error(`第 ${frameCtx.frameNumber} 帧合并后剩余 0 个点。`);
    const order = mortonOrder(merged.pos, merged.count, mortonScratch);
    const frameBuf = pack4dv1Cpu({
      count: merged.count,
      pos: merged.pos,
      logScale: merged.logScale,
      quat: merged.quat,
      rgb: merged.rgb,
      alpha: merged.alpha,
      shN: merged.shN,
      shBands,
      shDim,
      antialiased,
    }, order);
    return { frameBuf, inPoints: origCount, cleanedPoints: count, deletedPoints: deletedCount, outPoints: merged.count, pruned: merged.count < origCount };
  }

  // budget or alpha
  const dec = decode4dv1(rawBytes, null);
  const { count, pos, logScale, quat, rgb, alpha, shN, shBands, shDim, antialiased } = dec;
  const validMask = new Uint8Array(count);
  for (let i = 0; i < count; i++) {
    if (frameState && (frameState[i] & SPLAT_DELETED)) continue;
    const p3 = i * 3;
    if (Number.isFinite(pos[p3] + pos[p3 + 1] + pos[p3 + 2] + alpha[i])) validMask[i] = 1;
  }
  if (opts.filterIsolated) {
    const iso = buildIsolatedOutlierMask({ count, pos, alpha, validMask });
    if (iso) {
      for (let i = 0; i < count; i++) if (!iso.keepMask[i]) validMask[i] = 0;
    }
  }
  const res = buildCropKeepMask({ count, pos, logScale, alpha, validMask, mode: opts.mode, maxPoints: opts.maxPoints, minAlpha: opts.minAlpha });
  if (res.keptCount <= 0) {
    throw new Error(`第 ${frameCtx.frameNumber} 帧（sourceFrame=${frameCtx.sourceFrame}）裁剪后剩余 0 个点，请调低阈值或放宽裁剪参数。`);
  }
  if (res.untouched) {
    return { frameBuf: rawBytes, inPoints: count, cleanedPoints: cleanedCount, deletedPoints: deletedCount, outPoints: count, pruned: false };
  }

  const M = res.keptCount;
  const cPos = new Float32Array(M * 3);
  const cLogScale = new Float32Array(M * 3);
  const cQuat = new Float32Array(M * 4);
  const cRgb = new Float32Array(M * 3);
  const cAlpha = new Float32Array(M);
  const cShN = shDim > 0 ? new Float32Array(M * shDim) : null;
  let dst = 0;
  for (let i = 0; i < count; i++) {
    if (!res.keepMask[i]) continue;
    const s3 = i * 3, d3 = dst * 3, s4 = i * 4, d4 = dst * 4;
    cPos[d3] = pos[s3]; cPos[d3 + 1] = pos[s3 + 1]; cPos[d3 + 2] = pos[s3 + 2];
    cLogScale[d3] = logScale[s3]; cLogScale[d3 + 1] = logScale[s3 + 1]; cLogScale[d3 + 2] = logScale[s3 + 2];
    cQuat[d4] = quat[s4]; cQuat[d4 + 1] = quat[s4 + 1]; cQuat[d4 + 2] = quat[s4 + 2]; cQuat[d4 + 3] = quat[s4 + 3];
    cRgb[d3] = rgb[s3]; cRgb[d3 + 1] = rgb[s3 + 1]; cRgb[d3 + 2] = rgb[s3 + 2];
    cAlpha[dst] = alpha[i];
    if (cShN) {
      const sb = i * shDim, db = dst * shDim;
      for (let d = 0; d < shDim; d++) cShN[db + d] = shN[sb + d];
    }
    dst++;
  }
  const order = mortonOrder(cPos, M, mortonScratch);
  const frameBuf = pack4dv1Cpu({
    count: M, pos: cPos, logScale: cLogScale, quat: cQuat, rgb: cRgb, alpha: cAlpha,
    shN: cShN, shBands, shDim, antialiased,
  }, order);
  return { frameBuf, inPoints: count, cleanedPoints: cleanedCount, deletedPoints: deletedCount, outPoints: M, pruned: M < count };
}

// ---------------------------------------------------------------------------
// Public API: Save Picker + Streaming .gsseq Exporter
// ---------------------------------------------------------------------------

export function supportsFileSystemAccessSave() {
  return typeof window !== 'undefined' && typeof window.showSaveFilePicker === 'function';
}

/**
 * Must be invoked directly inside a user gesture before async work so Chrome/Edge
 * preserves user activation for `showSaveFilePicker`.
 * Returns `{ mode: 'fsa', fileHandle, fileName }`, `{ mode: 'cancelled' }`, or `{ mode: 'blob', fileName }`.
 */
export async function pickBrowserSaveTarget(suggestedName) {
  const safeName = (suggestedName || 'cropped.gsseq').replace(/[\\/:*?"<>|]+/g, '_');
  const finalName = /\.(gsseq|gseq)$/i.test(safeName) ? safeName : safeName + '.gsseq';
  if (!supportsFileSystemAccessSave()) {
    return { mode: 'blob', fileName: finalName, fileHandle: null };
  }
  try {
    const fileHandle = await window.showSaveFilePicker({
      suggestedName: finalName,
      types: [{
        description: 'GSSEQ 4D 高斯序列 (.gsseq)',
        accept: { 'application/octet-stream': ['.gsseq'] },
      }],
    });
    return { mode: 'fsa', fileHandle, fileName: fileHandle.name || finalName };
  } catch (err) {
    if (err?.name === 'AbortError') {
      return { mode: 'cancelled', fileHandle: null, fileName: finalName };
    }
    // SecurityError / cross-origin iframe / unsupported browser fallback -> Blob download
    return { mode: 'blob', fileName: finalName, fileHandle: null };
  }
}

async function readSeqFrameBytes(seq, frameIndex) {
  const frame = seq.frames[frameIndex];
  if (!frame) throw new Error(`帧索引越界: ${frameIndex}`);
  if (typeof seq.reader?.frame === 'function') {
    const ab = await seq.reader.frame(frameIndex);
    return new Uint8Array(ab);
  }
  const src = frame.file ?? seq.reader;
  if (typeof src?.slice === 'function') {
    const ab = await src.slice(frame.offset, frame.offset + frame.byteLength).arrayBuffer();
    return new Uint8Array(ab);
  }
  throw new Error('当前素材来源不支持按帧读取。');
}

function buildGseqHeaderPacket(headerObj, reservedHeaderLen) {
  const jsonBytes = textEncoder.encode(JSON.stringify(headerObj));
  if (jsonBytes.byteLength > reservedHeaderLen) {
    throw new Error(`文件头长度超出预留空间 (${jsonBytes.byteLength} > ${reservedHeaderLen})。`);
  }
  const packet = new Uint8Array(8 + reservedHeaderLen);
  packet.set(GSEQ_MAGIC_BYTES, 0);
  new DataView(packet.buffer).setUint32(4, reservedHeaderLen, true);
  packet.fill(0x20, 8);
  packet.set(jsonBytes, 8);
  return packet;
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
  setTimeout(() => {
    a.remove();
    URL.revokeObjectURL(url);
  }, 15000);
}

/**
 * Stream-export a .gsseq sequence entirely inside the browser.
 */
export async function exportGsseqInBrowser({
  seq,
  mode = 'budget',
  maxPoints = 0,
  minAlpha = 0,
  filterIsolated = false,
  getFrameState = null,
  startFrame = 1,
  endFrame = null,
  fileName = 'cropped.gsseq',
  fileHandle = null,
  triggerDownload = true,
  preferWebGpu = true,
  mergeOpts = null,
  signal = null,
  onProgress = null,
}) {
  if (!seq || seq.kind !== 'gsseq') {
    throw new Error('仅支持 .gsseq 格式序列导出。');
  }
  if (![1, 2, 4].includes(seq.version) || !['ply', 'sog-quantized', 'chunk-4dv'].includes(seq.codec)) {
    throw new Error(`暂不支持 v${seq.version}（${seq.codec}）锚点格式导出，仅支持 v1 PLY / v2 SOG2 / v4 4DV1。`);
  }
  const totalSourceFrames = seq.frames.length;
  const sFrame = Math.floor(Number(startFrame) || 1);
  const eFrame = Math.floor(Number(endFrame ?? totalSourceFrames));
  if (!(sFrame >= 1 && eFrame >= sFrame && eFrame <= totalSourceFrames)) {
    throw new Error(`帧范围无效：请输入 1 到 ${totalSourceFrames} 之间的起止帧。`);
  }

  const selectedCount = eFrame - sFrame + 1;
  const reservedDataStart = align8(8 + Math.max(4096, selectedCount * 160 + 2048));
  const reservedHeaderLen = reservedDataStart - 8;
  const outName = fileName.replace(/\.(gsseq|gseq)$/i, '') || seq.name || 'cropped';
  const outFps = Number.isFinite(seq.fps) && seq.fps > 0 ? seq.fps : 25;

  // Resolve backend for merge mode
  let webgpuEngine = null;
  let cpuWorker = null;
  let backendLabel = mode === 'merge' ? 'CPU Worker' : 'Browser CPU';
  let backendId = 'cpu';
  if (mode === 'merge') {
    if (preferWebGpu) {
      webgpuEngine = await getWebGpuMergeEngine();
    }
    if (webgpuEngine && !webgpuEngine.lost) {
      backendLabel = webgpuEngine.adapterLabel || 'WebGPU';
      backendId = 'webgpu';
    } else {
      cpuWorker = await createCpuMergeClient();
      backendLabel = typeof Worker === 'function' ? 'CPU Worker' : 'Node CPU';
      backendId = 'cpu';
    }
  }

  // Estimate output size for Blob fallback memory advisory
  let estSourceBytes = 0;
  for (let i = sFrame - 1; i < eFrame; i++) estSourceBytes += seq.frames[i].byteLength || 0;
  const useFsa = Boolean(fileHandle && typeof fileHandle.createWritable === 'function');
  const blobMemoryWarning = !useFsa && estSourceBytes > BLOB_WARN_BYTES
    ? '当前环境不支持直写磁盘，大文件（>512 MiB）将在内存中组装 Blob；建议使用 Chrome/Edge 或按帧范围分段导出。'
    : '';

  let writable = null;
  const blobParts = useFsa ? null : [new Uint8Array(reservedDataStart)];
  const mortonScratch = {};
  const opts = {
    mode,
    maxPoints: (mode === 'budget' || mode === 'merge') ? Math.floor(Number(maxPoints) || 0) : 0,
    minAlpha: mode === 'alpha' ? (Number(minAlpha) || 0) : 0,
    filterIsolated: Boolean(filterIsolated),
    mergeOpts: mergeOpts || null,
  };

  const t0 = performance.now();
  let cursor = reservedDataStart;
  const outFrames = [];
  let sourceTotalPoints = 0;
  let cleanedTotalPoints = 0;
  let deletedTotalPoints = 0;
  let deletedFrames = 0;
  let croppedTotalPoints = 0;
  let sourceFirstFramePoints = 0;
  let croppedFirstFramePoints = 0;
  let sourcePeakPoints = 0;
  let croppedPeakPoints = 0;
  let prunedFrames = 0;

  try {
    if (useFsa) {
      writable = await fileHandle.createWritable();
      await writable.write(new Uint8Array(reservedDataStart));
    }

    onProgress?.({
      done: 0,
      total: selectedCount,
      fps: 0,
      etaSec: null,
      backend: backendLabel,
      backendId,
      writeMode: useFsa ? 'fsa' : 'blob',
      bytesWritten: reservedDataStart,
      warning: blobMemoryWarning,
    });

    // 1-frame read-ahead pipeline so File.slice / Range read overlaps with GPU compute
    let nextReadPromise = readSeqFrameBytes(seq, sFrame - 1);

    for (let i = 0; i < selectedCount; i++) {
      if (signal?.aborted) throw new DOMException('已取消导出', 'AbortError');
      const seqIdx = sFrame - 1 + i;
      const srcFrame = seq.frames[seqIdx];
      const rawBytes = await nextReadPromise;
      if (i + 1 < selectedCount) {
        nextReadPromise = readSeqFrameBytes(seq, seqIdx + 1);
      }
      if (signal?.aborted) throw new DOMException('已取消导出', 'AbortError');

      const frameState = typeof getFrameState === 'function' ? (getFrameState(seqIdx) || null) : null;
      const frameCtx = {
        frameNumber: seqIdx + 1,
        sourceFrame: srcFrame.sourceFrame ?? seqIdx,
        frameState,
      };

      let result;
      try {
        if (seq.codec === 'chunk-4dv') {
          result = await process4dv1Frame(rawBytes, opts, frameCtx, webgpuEngine, cpuWorker, mortonScratch);
        } else if (seq.codec === 'sog-quantized') {
          const activeEngine = (mode === 'merge' && webgpuEngine && !webgpuEngine.lost) ? webgpuEngine : cpuWorker;
          result = await processSog2Frame(rawBytes, opts, frameCtx, activeEngine);
        } else {
          const activeEngine = (mode === 'merge' && webgpuEngine && !webgpuEngine.lost) ? webgpuEngine : cpuWorker;
          result = await processPlyFrame(rawBytes, opts, frameCtx, activeEngine);
        }
      } catch (err) {
        // Automatic graceful fallback if WebGPU device was lost mid-export
        if (mode === 'merge' && webgpuEngine && webgpuEngine.lost) {
          webgpuEngine = null;
          if (!cpuWorker) cpuWorker = await createCpuMergeClient();
          backendLabel = 'CPU Worker（WebGPU 回退）';
          backendId = 'cpu';
          if (seq.codec === 'chunk-4dv') {
            result = await process4dv1Frame(rawBytes, opts, frameCtx, null, cpuWorker, mortonScratch);
          } else if (seq.codec === 'sog-quantized') {
            result = await processSog2Frame(rawBytes, opts, frameCtx, cpuWorker);
          } else {
            result = await processPlyFrame(rawBytes, opts, frameCtx, cpuWorker);
          }
        } else {
          throw err;
        }
      }

      if (signal?.aborted) throw new DOMException('已取消导出', 'AbortError');

      const frameBuf = result.frameBuf;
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
        sourceFrame: frameCtx.sourceFrame,
        offset: cursor,
        byteLength: frameLen,
        points: result.outPoints,
      });
      cursor = nextCursor;

      sourceTotalPoints += result.inPoints;
      cleanedTotalPoints += result.cleanedPoints ?? result.inPoints;
      const frameDeleted = result.deletedPoints ?? 0;
      if (frameDeleted > 0) {
        deletedTotalPoints += frameDeleted;
        deletedFrames++;
      }
      croppedTotalPoints += result.outPoints;
      if (i === 0) {
        sourceFirstFramePoints = result.inPoints;
        croppedFirstFramePoints = result.outPoints;
      }
      if (result.inPoints > sourcePeakPoints) sourcePeakPoints = result.inPoints;
      if (result.outPoints > croppedPeakPoints) croppedPeakPoints = result.outPoints;
      if (result.pruned) prunedFrames++;

      const done = i + 1;
      const elapsedSec = Math.max(0.001, (performance.now() - t0) / 1000);
      const curFps = done / elapsedSec;
      const etaSec = done < selectedCount ? (selectedCount - done) / Math.max(0.01, curFps) : 0;

      onProgress?.({
        done,
        total: selectedCount,
        fps: curFps,
        etaSec,
        backend: backendLabel,
        backendId,
        writeMode: useFsa ? 'fsa' : 'blob',
        bytesWritten: cursor,
        inPoints: result.inPoints,
        cleanedPoints: result.cleanedPoints ?? result.inPoints,
        deletedPoints: frameDeleted,
        outPoints: result.outPoints,
        warning: blobMemoryWarning,
      });

      // Yield briefly to keep progress bar & Cancel button responsive in CPU paths
      if (backendId === 'cpu' && mode !== 'merge' && (done % 4 === 0)) {
        await new Promise(r => setTimeout(r, 0));
      }
    }

    const headerObj = {
      version: seq.version,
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
    const prunedPoints = Math.max(0, sourceTotalPoints - croppedTotalPoints);
    const prunedPct = sourceTotalPoints > 0 ? +((prunedPoints * 100) / sourceTotalPoints).toFixed(2) : 0;

    return {
      ok: true,
      outputTarget: 'browser',
      writeMode: useFsa ? 'fsa' : 'blob',
      fileName,
      fileHandle: useFsa ? fileHandle : null,
      previewFile,
      version: seq.version,
      codec: seq.codec,
      name: outName,
      fps: outFps,
      mode,
      backendUsed: backendId,
      backendLabel,
      frameCount: outFrames.length,
      sourceTotalPoints,
      cleanedTotalPoints,
      deletedTotalPoints,
      deletedFrames,
      croppedTotalPoints,
      sourceFirstFramePoints,
      croppedFirstFramePoints,
      sourcePeakPoints,
      croppedPeakPoints,
      prunedPoints,
      prunedPct,
      prunedFrames,
      outputBytes: cursor,
      outputMiB: +(cursor / 1048576).toFixed(2),
      elapsedMs: +elapsedMs.toFixed(1),
      elapsedSec: +(elapsedMs / 1000).toFixed(2),
      avgFps: +(outFrames.length / Math.max(0.001, elapsedMs / 1000)).toFixed(2),
    };
  } catch (err) {
    if (writable) {
      try { await writable.abort(); } catch {}
    }
    throw err;
  } finally {
    if (cpuWorker) cpuWorker.dispose();
  }
}

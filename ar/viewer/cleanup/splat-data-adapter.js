/**
 * Unified SoA Frame Data Extractor & Metric Cache for 3DGS / 4DGS Cleanup Workbench.
 *
 * Extracts flat Float32Array SoA views (pos, scale, alpha, rgb, optional 4D time/vel)
 * directly from raw frame bytes for:
 *   - Static / sequence PLY ('ply')
 *   - SOG2 ('sog-quantized')
 *   - 4DV1 ('chunk-4dv')
 *   - Dynamic 4D FTC1 ('ftc1-chunk-gzip')
 *
 * Pure ESM, zero bundler / zero Node-only dependencies; works identically in browser & Node.js.
 */

const SOG2_MAGIC = 0x32474F53;
const CHUNK4DV_MAGIC = 0x31564434;
const FTC1_MAGIC = 0x31435446;
const SH_DC = 0.28209479177387814;
const SH_BAND_COEFFS = [0, 3, 8, 15];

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

const textDecoder = new TextDecoder('utf-8');

function sigmoid(x) {
  if (x >= 0) return 1 / (1 + Math.exp(-x));
  const e = Math.exp(x);
  return e / (1 + e);
}

function halfToFloat(bits) {
  const sign = bits & 0x8000 ? -1 : 1;
  const exp = (bits >>> 10) & 31;
  const frac = bits & 1023;
  if (exp === 31) return frac ? NaN : sign * Infinity;
  return sign * (exp ? (1 + frac / 1024) * Math.pow(2, exp - 15) : frac * Math.pow(2, -24));
}

function readPlyScalar(view, row, prop) {
  return prop.fn.includes('8') ? view[prop.fn](row + prop.offset) : view[prop.fn](row + prop.offset, true);
}

export function extractPlySoa(bufferOrBytes) {
  const bytes = bufferOrBytes instanceof Uint8Array ? bufferOrBytes : new Uint8Array(bufferOrBytes);
  const scanLen = Math.min(bytes.byteLength, 16384);
  let scan = '';
  for (let i = 0; i < scanLen; i++) scan += String.fromCharCode(bytes[i]);
  const endMatch = /^end_header(\r?\n)/m.exec(scan);
  if (!endMatch) throw new Error('PLY 头部无效（缺少 end_header）。');
  const dataStart = endMatch.index + endMatch[0].length;
  const lines = scan.slice(0, endMatch.index).split(/\r?\n/);
  let count = 0, inVertex = false, offset = 0;
  const props = new Map();
  let allFloat32 = true;
  for (const rawLine of lines) {
    const t = rawLine.trim();
    if (t.startsWith('element ')) {
      const parts = t.split(/\s+/);
      inVertex = parts[1] === 'vertex';
      if (inVertex) count = Number(parts[2]);
    } else if (inVertex && t.startsWith('property ')) {
      const parts = t.split(/\s+/);
      const spec = PLY_TYPES[parts[1]];
      if (!spec) throw new Error('不支持的 PLY 属性类型: ' + parts[1]);
      if (parts[1] !== 'float' && parts[1] !== 'float32') allFloat32 = false;
      props.set(parts[2], { offset, fn: spec[1], index: offset / 4 });
      offset += spec[0];
    }
  }
  const stride = offset;
  if (!(count > 0) || !(stride > 0) || dataStart + count * stride > bytes.byteLength) {
    throw new Error('PLY 顶点数或数据长度无效。');
  }

  const pos = new Float32Array(count * 3);
  const scale = new Float32Array(count * 3);
  const rgb = new Float32Array(count * 3);
  const alpha = new Float32Array(count);

  const px = props.get('x'), py = props.get('y'), pz = props.get('z');
  const ps0 = props.get('scale_0'), ps1 = props.get('scale_1'), ps2 = props.get('scale_2');
  const pdc0 = props.get('f_dc_0'), pdc1 = props.get('f_dc_1'), pdc2 = props.get('f_dc_2');
  const pop = props.get('opacity');

  if (allFloat32 && (bytes.byteOffset + dataStart) % 4 === 0 && stride % 4 === 0) {
    const numProps = stride / 4;
    const floats = new Float32Array(bytes.buffer, bytes.byteOffset + dataStart, count * numProps);
    const ix = px.index, iy = py.index, iz = pz.index;
    const is0 = ps0.index, is1 = ps1.index, is2 = ps2.index;
    const ic0 = pdc0 ? pdc0.index : -1, ic1 = pdc1 ? pdc1.index : -1, ic2 = pdc2 ? pdc2.index : -1;
    const iop = pop ? pop.index : -1;
    for (let i = 0, p3 = 0; i < count; i++, p3 += 3) {
      const r = i * numProps;
      pos[p3] = floats[r + ix];
      pos[p3 + 1] = floats[r + iy];
      pos[p3 + 2] = floats[r + iz];
      scale[p3] = Math.exp(floats[r + is0]);
      scale[p3 + 1] = Math.exp(floats[r + is1]);
      scale[p3 + 2] = Math.exp(floats[r + is2]);
      rgb[p3] = ic0 >= 0 ? 0.5 + SH_DC * floats[r + ic0] : 0.5;
      rgb[p3 + 1] = ic1 >= 0 ? 0.5 + SH_DC * floats[r + ic1] : 0.5;
      rgb[p3 + 2] = ic2 >= 0 ? 0.5 + SH_DC * floats[r + ic2] : 0.5;
      alpha[i] = iop >= 0 ? sigmoid(floats[r + iop]) : 1;
    }
  } else {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    for (let i = 0, p3 = 0; i < count; i++, p3 += 3) {
      const row = dataStart + i * stride;
      pos[p3] = readPlyScalar(view, row, px);
      pos[p3 + 1] = readPlyScalar(view, row, py);
      pos[p3 + 2] = readPlyScalar(view, row, pz);
      scale[p3] = Math.exp(readPlyScalar(view, row, ps0));
      scale[p3 + 1] = Math.exp(readPlyScalar(view, row, ps1));
      scale[p3 + 2] = Math.exp(readPlyScalar(view, row, ps2));
      rgb[p3] = pdc0 ? 0.5 + SH_DC * readPlyScalar(view, row, pdc0) : 0.5;
      rgb[p3 + 1] = pdc1 ? 0.5 + SH_DC * readPlyScalar(view, row, pdc1) : 0.5;
      rgb[p3 + 2] = pdc2 ? 0.5 + SH_DC * readPlyScalar(view, row, pdc2) : 0.5;
      alpha[i] = pop ? sigmoid(readPlyScalar(view, row, pop)) : 1;
    }
  }

  return createSoaEnvelope({ codec: 'ply', count, pos, scale, rgb, alpha });
}

export function extractSog2Soa(bufferOrBytes) {
  const bytes = bufferOrBytes instanceof Uint8Array ? bufferOrBytes : new Uint8Array(bufferOrBytes);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.byteLength < 48 + 4096 || view.getUint32(0, true) !== SOG2_MAGIC) {
    throw new Error('无效的 SOG2 帧数据。');
  }
  const count = view.getUint32(4, true);
  const min0 = view.getFloat32(16, true), min1 = view.getFloat32(20, true), min2 = view.getFloat32(24, true);
  const sp0 = view.getFloat32(28, true) - min0;
  const sp1 = view.getFloat32(32, true) - min1;
  const sp2 = view.getFloat32(36, true) - min2;
  const lut = new Float32Array(bytes.buffer, bytes.byteOffset + 48, 1024);

  let off = 48 + 4096;
  const meansLabel = new Uint16Array(bytes.buffer, bytes.byteOffset + off, count * 4); off += count * 8;
  off += count * 4; // quatMeta
  const scaleIdx = new Uint8Array(bytes.buffer, bytes.byteOffset + off, count * 4); off += count * 4;
  const sh0Idx = new Uint8Array(bytes.buffer, bytes.byteOffset + off, count * 4);

  const pos = new Float32Array(count * 3);
  const scale = new Float32Array(count * 3);
  const rgb = new Float32Array(count * 3);
  const alpha = new Float32Array(count);

  const decAxis = (q, lo, sp) => {
    const v = lo + (q / 65535) * sp;
    return v >= 0 ? Math.expm1(v) : -Math.expm1(-v);
  };

  for (let i = 0, p3 = 0, p4 = 0; i < count; i++, p3 += 3, p4 += 4) {
    pos[p3] = decAxis(meansLabel[p4], min0, sp0);
    pos[p3 + 1] = decAxis(meansLabel[p4 + 1], min1, sp1);
    pos[p3 + 2] = decAxis(meansLabel[p4 + 2], min2, sp2);
    scale[p3] = lut[scaleIdx[p4] * 4];
    scale[p3 + 1] = lut[scaleIdx[p4 + 1] * 4];
    scale[p3 + 2] = lut[scaleIdx[p4 + 2] * 4];
    rgb[p3] = lut[sh0Idx[p4] * 4 + 1];
    rgb[p3 + 1] = lut[sh0Idx[p4 + 1] * 4 + 1];
    rgb[p3 + 2] = lut[sh0Idx[p4 + 2] * 4 + 1];
    alpha[i] = lut[sh0Idx[p4 + 3] * 4 + 3];
  }

  return createSoaEnvelope({ codec: 'sog-quantized', count, pos, scale, rgb, alpha });
}

export function extract4dv1Soa(bufferOrBytes) {
  const bytes = bufferOrBytes instanceof Uint8Array ? bufferOrBytes : new Uint8Array(bufferOrBytes);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.byteLength < 32 || view.getUint32(0, true) !== CHUNK4DV_MAGIC) {
    throw new Error('无效的 4DV1 帧数据。');
  }
  const count = view.getUint32(4, true);
  const chunkCount = view.getUint32(8, true);
  const shBands = view.getUint8(12);
  const shCoeffs = SH_BAND_COEFFS[shBands];
  if (!(count > 0) || chunkCount !== Math.ceil(count / 256) || shCoeffs === undefined) {
    throw new Error('4DV1 帧头参数无效。');
  }
  let off = 32;
  const chunks = new Float32Array(bytes.buffer, bytes.byteOffset + off, chunkCount * 20); off += chunkCount * 80;
  const packed = new Uint32Array(bytes.buffer, bytes.byteOffset + off, count * 4);

  const pos = new Float32Array(count * 3);
  const scale = new Float32Array(count * 3);
  const rgb = new Float32Array(count * 3);
  const alpha = new Float32Array(count);

  for (let i = 0, p3 = 0, p4 = 0; i < count; i++, p3 += 3, p4 += 4) {
    const c = (i >>> 8) * 20;
    const pw = packed[p4];
    pos[p3] = chunks[c] + (chunks[c + 3] - chunks[c]) * ((pw >>> 21) / 2047);
    pos[p3 + 1] = chunks[c + 1] + (chunks[c + 4] - chunks[c + 1]) * (((pw >>> 11) & 1023) / 1023);
    pos[p3 + 2] = chunks[c + 2] + (chunks[c + 5] - chunks[c + 2]) * ((pw & 2047) / 2047);

    const sw = packed[p4 + 2];
    scale[p3] = Math.exp(chunks[c + 6] + (chunks[c + 9] - chunks[c + 6]) * ((sw >>> 21) / 2047));
    scale[p3 + 1] = Math.exp(chunks[c + 7] + (chunks[c + 10] - chunks[c + 7]) * (((sw >>> 11) & 1023) / 1023));
    scale[p3 + 2] = Math.exp(chunks[c + 8] + (chunks[c + 11] - chunks[c + 8]) * ((sw & 2047) / 2047));

    const cw = packed[p4 + 3];
    rgb[p3] = chunks[c + 12] + (chunks[c + 15] - chunks[c + 12]) * ((cw >>> 24) / 255);
    rgb[p3 + 1] = chunks[c + 13] + (chunks[c + 16] - chunks[c + 13]) * (((cw >>> 16) & 255) / 255);
    rgb[p3 + 2] = chunks[c + 14] + (chunks[c + 17] - chunks[c + 14]) * (((cw >>> 8) & 255) / 255);
    alpha[i] = (cw & 255) / 255;
  }

  return createSoaEnvelope({ codec: 'chunk-4dv', count, pos, scale, rgb, alpha });
}

async function gunzipNative(bytes) {
  if (typeof DecompressionStream !== 'function') {
    throw new Error('当前运行环境缺少原生 DecompressionStream，无法解压 FTC1 块。');
  }
  const ds = new DecompressionStream('gzip');
  const writer = ds.writable.getWriter();
  const reader = ds.readable.getReader();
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

function dequantFtcChunk(payload, bits, n, channels) {
  const CHUNK = 256;
  const nChunks = Math.ceil(n / CHUNK);
  const metaBytes = nChunks * channels * 4;
  const meta = new Uint16Array(payload.buffer, payload.byteOffset, metaBytes / 2);
  const codes = unpackFtcCodes(payload.subarray(metaBytes), bits, n);
  const out = new Float32Array(n * channels);
  for (let chunk = 0; chunk < nChunks; chunk++) {
    const start = chunk * CHUNK;
    const end = Math.min(n, start + CHUNK);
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

/**
 * Extract SoA data from a single FTC1 segment (clip bytes).
 * Supports both browser and Node.js (pass optional gunzipFn if needed).
 */
export async function extractFtcSegmentSoa(segmentBytes, gunzipFn = gunzipNative) {
  const bytes = segmentBytes instanceof Uint8Array ? segmentBytes : new Uint8Array(segmentBytes);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.byteLength < 8 || view.getUint32(0, true) !== FTC1_MAGIC) {
    throw new Error('无效的 FTC1 分段头。');
  }
  const hlen = view.getUint32(4, true);
  const header = JSON.parse(textDecoder.decode(bytes.subarray(8, 8 + hlen)));
  const count = header.count | 0;
  let offset = 8 + hlen;

  let pos = null, scale = null, rgb = null, alpha = null;
  let vel = null, timeCenter = null, timeSigma = null, timeGate = null;

  for (const block of header.blocks) {
    const comp = bytes.subarray(offset, offset + block.compressedBytes);
    offset += block.compressedBytes;
    if (block.name === 'quats' || block.name === 'sh_n') continue;
    const raw = await gunzipFn(comp);
    const vals = dequantFtcChunk(raw, block.bits, count, block.channels);
    if (block.name === 'means') {
      pos = vals;
    } else if (block.name === 'scales') {
      scale = new Float32Array(count * 3);
      for (let i = 0; i < count * 3; i++) scale[i] = Math.exp(vals[i]);
    } else if (block.name === 'sh_0') {
      if (block.space === 'rgb') {
        rgb = vals;
      } else {
        rgb = new Float32Array(count * 3);
        for (let i = 0; i < count * 3; i++) rgb[i] = 0.5 + SH_DC * vals[i];
      }
    } else if (block.name === 'opacities') {
      if (block.space === 'sigmoid') {
        alpha = vals;
      } else {
        alpha = new Float32Array(count);
        for (let i = 0; i < count; i++) alpha[i] = sigmoid(vals[i]);
      }
    } else if (block.name === 'velocity_model') {
      vel = vals;
    } else if (block.name === 'times') {
      timeCenter = vals;
    } else if (block.name === 'durations') {
      const maxDur = header.maxDurationInf ? Infinity : (Number(header.maxDuration) || Infinity);
      timeSigma = new Float32Array(count);
      for (let i = 0; i < count; i++) {
        const s = Math.exp(vals[i]);
        timeSigma[i] = Number.isFinite(maxDur) ? Math.min(s, maxDur) : s;
      }
    } else if (block.name === 'marginal_gates') {
      if (block.space === 'gate') {
        timeGate = vals;
      } else {
        timeGate = new Float32Array(count);
        for (let i = 0; i < count; i++) timeGate[i] = sigmoid(vals[i] * 20);
      }
    }
  }

  return createSoaEnvelope({
    codec: 'ftc1',
    count,
    pos,
    scale,
    rgb,
    alpha,
    vel,
    timeCenter,
    timeSigma,
    timeGate,
  });
}

export function extractFrameSoa(codec, bufferOrBytes) {
  if (codec === 'chunk-4dv') return extract4dv1Soa(bufferOrBytes);
  if (codec === 'sog-quantized') return extractSog2Soa(bufferOrBytes);
  return extractPlySoa(bufferOrBytes);
}

/**
 * Wraps extracted SoA arrays with lazy per-splat scalar metric caches
 * and dynamic FTC1 time evaluation helpers.
 */
export function createSoaEnvelope({
  codec,
  count,
  pos,
  scale,
  rgb,
  alpha,
  vel = null,
  timeCenter = null,
  timeSigma = null,
  timeGate = null,
}) {
  // Compute robust centroid of opaque splats for 'distance' metric
  let cx = 0, cy = 0, cz = 0, weightSum = 0;
  const stride = Math.max(1, Math.ceil(count / 8192));
  for (let i = 0; i < count; i += stride) {
    const a = alpha[i];
    if (a < 0.1) continue;
    const p3 = i * 3;
    cx += pos[p3] * a;
    cy += pos[p3 + 1] * a;
    cz += pos[p3 + 2] * a;
    weightSum += a;
  }
  const center = weightSum > 0 ? [cx / weightSum, cy / weightSum, cz / weightSum] : [0, 0, 0];
  const metricCache = new Map();

  return {
    codec,
    count,
    pos,
    scale,
    rgb,
    alpha,
    vel,
    timeCenter,
    timeSigma,
    timeGate,
    center,

    /**
     * Evaluate effective 3D position at local segment time `localTime` (for FTC1).
     * For static frames, returns `pos` directly with zero copy.
     */
    getPositionsAtTime(localTime = 0, outBuf = null) {
      if (!vel || !timeCenter) return pos;
      const dst = outBuf && outBuf.length === count * 3 ? outBuf : new Float32Array(count * 3);
      for (let i = 0, p3 = 0; i < count; i++, p3 += 3) {
        const dt = localTime - timeCenter[i];
        dst[p3] = pos[p3] + vel[p3] * dt;
        dst[p3 + 1] = pos[p3 + 1] + vel[p3 + 1] * dt;
        dst[p3 + 2] = pos[p3 + 2] + vel[p3 + 2] * dt;
      }
      return dst;
    },

    /**
     * Return Float32Array(count) for one of the 6 core cleanup metrics:
     *   'opacity' | 'maxScale' | 'volume' | 'aspectRatio' | 'luminance' | 'distance'
     */
    getMetricArray(metricKey, refPoint = null) {
      const cacheKey = metricKey === 'distance' && refPoint
        ? `distance:${refPoint[0].toFixed(3)},${refPoint[1].toFixed(3)},${refPoint[2].toFixed(3)}`
        : metricKey;
      const cached = metricCache.get(cacheKey);
      if (cached) return cached;

      const out = new Float32Array(count);
      if (metricKey === 'opacity') {
        out.set(alpha);
      } else if (metricKey === 'maxScale') {
        for (let i = 0, p3 = 0; i < count; i++, p3 += 3) {
          const sx = scale[p3], sy = scale[p3 + 1], sz = scale[p3 + 2];
          out[i] = sx > sy ? (sx > sz ? sx : sz) : (sy > sz ? sy : sz);
        }
      } else if (metricKey === 'volume') {
        const k = (4 / 3) * Math.PI;
        for (let i = 0, p3 = 0; i < count; i++, p3 += 3) {
          out[i] = k * Math.max(0, scale[p3] * scale[p3 + 1] * scale[p3 + 2]);
        }
      } else if (metricKey === 'aspectRatio') {
        for (let i = 0, p3 = 0; i < count; i++, p3 += 3) {
          const sx = Math.max(1e-7, scale[p3]);
          const sy = Math.max(1e-7, scale[p3 + 1]);
          const sz = Math.max(1e-7, scale[p3 + 2]);
          const sMax = sx > sy ? (sx > sz ? sx : sz) : (sy > sz ? sy : sz);
          const sMin = sx < sy ? (sx < sz ? sx : sz) : (sy < sz ? sy : sz);
          out[i] = sMax / Math.max(1e-7, sMin);
        }
      } else if (metricKey === 'luminance') {
        for (let i = 0, p3 = 0; i < count; i++, p3 += 3) {
          const l = 0.2126 * rgb[p3] + 0.7152 * rgb[p3 + 1] + 0.0722 * rgb[p3 + 2];
          out[i] = l < 0 ? 0 : (l > 1 ? 1 : l);
        }
      } else if (metricKey === 'distance') {
        const rx = refPoint ? refPoint[0] : center[0];
        const ry = refPoint ? refPoint[1] : center[1];
        const rz = refPoint ? refPoint[2] : center[2];
        for (let i = 0, p3 = 0; i < count; i++, p3 += 3) {
          const dx = pos[p3] - rx;
          const dy = pos[p3 + 1] - ry;
          const dz = pos[p3 + 2] - rz;
          out[i] = Math.hypot(dx, dy, dz);
        }
      } else {
        throw new Error(`Unknown metric: ${metricKey}`);
      }

      if (metricCache.size > 12) metricCache.clear();
      metricCache.set(cacheKey, out);
      return out;
    },
  };
}

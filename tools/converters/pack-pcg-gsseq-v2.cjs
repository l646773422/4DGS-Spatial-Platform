#!/usr/bin/env node
'use strict';

/**
 * Convert a FreeTimeGS++ PCG1 + NPZ visibility-masked sequence (e.g. LatinSolo_Cropped)
 * directly into a single random-access .gsseq v2 container (codec: "sog-quantized", shBands: 0).
 *
 * No CUDA / PyTorch / browser required. Pure Node.js + built-in zlib.
 */

const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const { pruneToBudget } = require('./prune-gaussians.cjs');

const GSEQ_MAGIC = Buffer.from('GSEQ', 'ascii');
const PCG1_MAGIC = 0x31474350; // 'PCG1' little-endian
const FTC1_MAGIC = 0x31435446; // 'FTC1' little-endian
const SOG2_MAGIC = 0x32474F53; // 'SOG2' little-endian
const SH_C0 = 0.28209479177387814;

// Precompute IEEE 754 binary16 -> float32 lookup table (65536 entries).
const HALF_TO_FLOAT = (() => {
  const lut = new Float32Array(65536);
  for (let bits = 0; bits < 65536; bits++) {
    const sign = (bits & 0x8000) ? -1 : 1;
    const exp = (bits >>> 10) & 31;
    const frac = bits & 1023;
    if (exp === 31) {
      lut[bits] = frac ? NaN : sign * Infinity;
    } else if (exp === 0) {
      lut[bits] = sign * frac * (2 ** -24);
    } else {
      lut[bits] = sign * (1 + frac / 1024) * (2 ** (exp - 15));
    }
  }
  return lut;
})();

function align8(value) {
  const rem = value % 8;
  return rem === 0 ? value : value + (8 - rem);
}

function sigmoid(x) {
  if (x >= 0) return 1 / (1 + Math.exp(-x));
  const e = Math.exp(x);
  return e / (1 + e);
}

function logTransform(x) {
  return x >= 0 ? Math.log1p(x) : -Math.log1p(-x);
}

/**
 * Minimal ZIP reader for .npz files (supports method 0 stored & method 8 deflate).
 */
function parseZipEntries(buf) {
  let eocdOffset = -1;
  const minOffset = Math.max(0, buf.length - 65557);
  for (let i = buf.length - 22; i >= minOffset; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) {
    throw new Error('Invalid ZIP/NPZ: missing EOCD signature');
  }
  const entryCount = buf.readUInt16LE(eocdOffset + 10);
  let cdOffset = buf.readUInt32LE(eocdOffset + 16);
  const entries = new Map();

  for (let i = 0; i < entryCount; i++) {
    if (buf.readUInt32LE(cdOffset) !== 0x02014b50) {
      throw new Error('Invalid ZIP/NPZ: bad central directory signature');
    }
    const method = buf.readUInt16LE(cdOffset + 10);
    const compSize = buf.readUInt32LE(cdOffset + 20);
    const nameLen = buf.readUInt16LE(cdOffset + 28);
    const extraLen = buf.readUInt16LE(cdOffset + 30);
    const commentLen = buf.readUInt16LE(cdOffset + 32);
    const localOffset = buf.readUInt32LE(cdOffset + 42);
    const name = buf.subarray(cdOffset + 46, cdOffset + 46 + nameLen).toString('utf8');
    cdOffset += 46 + nameLen + extraLen + commentLen;

    if (buf.readUInt32LE(localOffset) !== 0x04034b50) {
      throw new Error(`Invalid ZIP/NPZ: bad local header for ${name}`);
    }
    const localNameLen = buf.readUInt16LE(localOffset + 26);
    const localExtraLen = buf.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    const compData = buf.subarray(dataStart, dataStart + compSize);

    let data;
    if (method === 0) {
      data = compData;
    } else if (method === 8) {
      data = zlib.inflateRawSync(compData);
    } else {
      throw new Error(`Unsupported ZIP compression method ${method} for ${name}`);
    }
    entries.set(name, data);
  }
  return entries;
}

/**
 * Parse a .npy buffer (v1.0 or v2.0) and return { shape, fortranOrder, descr, data }.
 */
function parseNpy(buf) {
  if (
    buf.length < 10 ||
    buf[0] !== 0x93 ||
    buf.subarray(1, 6).toString('ascii') !== 'NUMPY'
  ) {
    throw new Error('Invalid .npy magic');
  }
  const major = buf[6];
  const minor = buf[7];
  let headerLen;
  let dataOffset;
  if (major === 1 && minor === 0) {
    headerLen = buf.readUInt16LE(8);
    dataOffset = 10 + headerLen;
  } else if (major === 2 && minor === 0) {
    headerLen = buf.readUInt32LE(8);
    dataOffset = 12 + headerLen;
  } else {
    throw new Error(`Unsupported .npy version ${major}.${minor}`);
  }
  const hdrText = buf.subarray(dataOffset - headerLen, dataOffset).toString('latin1');
  const descrMatch = /'descr'\s*:\s*'([^']+)'/.exec(hdrText);
  const fortranMatch = /'fortran_order'\s*:\s*(True|False)/.exec(hdrText);
  const shapeMatch = /'shape'\s*:\s*\(([^)]*)\)/.exec(hdrText);
  if (!descrMatch || !fortranMatch || !shapeMatch) {
    throw new Error(`Failed to parse .npy header: ${hdrText}`);
  }
  const shape = shapeMatch[1]
    .split(',')
    .map(s => s.trim())
    .filter(Boolean)
    .map(Number);
  return {
    descr: descrMatch[1],
    fortranOrder: fortranMatch[1] === 'True',
    shape,
    data: buf.subarray(dataOffset),
  };
}

/**
 * Unpack LSB-first bit-packed chunk codes matching codec.py _unpack_codes.
 */
function unpackCodes(data, bits, n) {
  const c = bits.length;
  const totalWidth = bits.reduce((s, w) => s + w, 0);
  const expectedBytes = Math.ceil((n * totalWidth) / 8);
  if (data.length < expectedBytes) {
    throw new Error(`Truncated FTC chunk codes: ${data.length} < ${expectedBytes}`);
  }
  if (bits.every(w => w === 8)) {
    return data.subarray(0, n * c);
  }
  if (bits.every(w => w === 16) && data.byteOffset % 2 === 0) {
    return new Uint16Array(data.buffer, data.byteOffset, n * c);
  }
  const codes = new Uint32Array(n * c);
  let byteOffset = 0;
  let pending = 0;
  let available = 0;
  let outIdx = 0;
  for (let i = 0; i < n; i++) {
    for (let ch = 0; ch < c; ch++) {
      const width = bits[ch];
      while (available < width) {
        pending |= data[byteOffset++] << available;
        available += 8;
      }
      codes[outIdx++] = pending & ((1 << width) - 1);
      pending >>>= width;
      available -= width;
    }
  }
  return codes;
}

function chunkDequantize(raw, bits, n, channels, chunkSize) {
  const nChunks = Math.ceil(n / chunkSize);
  const metaBytes = nChunks * channels * 4;
  const metaU16 = new Uint16Array(raw.buffer, raw.byteOffset, metaBytes / 2);
  const codes = unpackCodes(raw.subarray(metaBytes), bits, n);
  const out = new Float32Array(n * channels);
  const invLevels = new Float64Array(channels);
  for (let ch = 0; ch < channels; ch++) {
    invLevels[ch] = 1 / ((1 << bits[ch]) - 1);
  }

  for (let chunk = 0; chunk < nChunks; chunk++) {
    const start = chunk * chunkSize;
    const end = Math.min(n, start + chunkSize);
    for (let ch = 0; ch < channels; ch++) {
      const mBase = (chunk * channels + ch) * 2;
      const lo = HALF_TO_FLOAT[metaU16[mBase]];
      const hi = HALF_TO_FLOAT[metaU16[mBase + 1]];
      const scale = (hi - lo) * invLevels[ch];
      for (let i = start; i < end; i++) {
        const idx = i * channels + ch;
        out[idx] = lo + codes[idx] * scale;
      }
    }
  }
  return out;
}

/**
 * Decode a .pcg (PCG1 wrapping FTC1) or raw .ftc (FTC1) file into typed arrays.
 */
function decodePcgOrFtc(filePath) {
  const blob = fs.readFileSync(filePath);
  let ftcBuf = blob;
  let pcgHeader = null;

  if (blob.readUInt32LE(0) === PCG1_MAGIC) {
    const hsize = blob.readUInt32LE(4);
    pcgHeader = JSON.parse(blob.subarray(8, 8 + hsize).toString('utf8'));
    if (pcgHeader.version !== 1) {
      throw new Error(`Unsupported PCG1 version ${pcgHeader.version} in ${filePath}`);
    }
    const baseStart = 8 + hsize;
    ftcBuf = blob.subarray(baseStart, baseStart + pcgHeader.base_bytes);
  }

  if (ftcBuf.readUInt32LE(0) !== FTC1_MAGIC) {
    throw new Error(`Expected FTC1 payload inside ${filePath}`);
  }
  const fhline = ftcBuf.readUInt32LE(4);
  const fhead = JSON.parse(ftcBuf.subarray(8, 8 + fhline).toString('utf8'));
  if (fhead.version !== 1 || fhead.codec !== 'ftc1-chunk-gzip') {
    throw new Error(`Unsupported FTC1 header in ${filePath}`);
  }

  const n = fhead.count | 0;
  const chunkSize = fhead.chunk || 256;
  let offset = 8 + fhline;
  const arrays = {};
  let quatCodeBits = 10;

  for (const block of fhead.blocks) {
    const comp = ftcBuf.subarray(offset, offset + block.compressedBytes);
    offset += block.compressedBytes;
    const raw = zlib.gunzipSync(comp);
    if (raw.length !== block.rawBytes) {
      throw new Error(`Block ${block.name} size mismatch in ${filePath}: ${raw.length} !== ${block.rawBytes}`);
    }

    if (block.kind === 'chunk') {
      const vals = chunkDequantize(raw, block.bits, n, block.channels, chunkSize);
      const space = block.space;
      if (block.name === 'opacities') {
        if (space !== 'sigmoid') {
          for (let i = 0; i < n; i++) vals[i] = sigmoid(vals[i]);
        }
        arrays.opacitiesAlpha = vals;
      } else if (block.name === 'marginal_gates') {
        if (space !== 'gate') {
          for (let i = 0; i < n; i++) vals[i] = sigmoid(20 * vals[i]);
        }
        arrays.gates = vals;
      } else if (block.name === 'sh_0') {
        if (space !== 'rgb') {
          for (let i = 0; i < n * 3; i++) vals[i] = 0.5 + SH_C0 * vals[i];
        }
        arrays.rgb = vals;
      } else {
        arrays[block.name] = vals;
      }
    } else if (block.kind === 'quat') {
      quatCodeBits = block.codeBits != null ? block.codeBits : 10;
      const copy = Buffer.from(raw);
      arrays.quatsPacked = new Uint32Array(copy.buffer, copy.byteOffset, n);
    }
    // sh_n ignored (SH0 output)
  }

  return {
    pcgHeader,
    ftcHeader: fhead,
    count: n,
    maxDurationInf: Boolean(fhead.maxDurationInf),
    maxDuration: fhead.maxDuration,
    quatCodeBits,
    arrays,
  };
}

/**
 * Load per-frame visibility bitmask from a companion .npz file.
 */
function loadVisibilityMask(npzPath, expectedCount = null) {
  const entries = parseZipEntries(fs.readFileSync(npzPath));
  const bitsEntry = entries.get('bits.npy');
  if (!bitsEntry) {
    throw new Error(`Missing bits.npy inside ${npzPath}`);
  }
  const npy = parseNpy(bitsEntry);
  if (npy.descr !== '|u1' || npy.shape.length !== 2) {
    throw new Error(`Unexpected bits.npy format in ${npzPath}: ${npy.descr} ${JSON.stringify(npy.shape)}`);
  }
  const [numFrames, numCols] = npy.shape;
  if (!Number.isSafeInteger(numFrames) || numFrames < 1 || !Number.isSafeInteger(numCols) ||
      numCols < 1 || npy.data.length !== numFrames * numCols) {
    throw new Error(`Invalid visibility mask size in ${npzPath}`);
  }
  const expectedCols = Math.ceil(expectedCount / 8);
  if (expectedCount !== null && numCols !== expectedCols) {
    throw new Error(`Visibility mask width mismatch in ${npzPath}: ${numCols} !== ${expectedCols}`);
  }
  return {
    numFrames,
    numCols,
    fortranOrder: npy.fortranOrder,
    data: npy.data,
  };
}

/**
 * Bake one frame of a decoded GOP into a SOG2 (shBands=0, quatEncoding=1) binary frame buffer.
 */
function bakeFrameToSog2(gop, visMask, frameIdx, t, minAlpha, scratch, maxPoints = 0) {
  const { count: n, maxDurationInf, maxDuration, quatCodeBits, arrays } = gop;
  const { means, scales, velocity_model: vel, times, durations, opacitiesAlpha, gates, rgb, quatsPacked } = arrays;
  const maxDurSixth = maxDurationInf ? 0 : (maxDuration / 6);

  if (!scratch.keptIdx || scratch.keptIdx.length < n) {
    scratch.keptIdx = new Uint32Array(n);
    scratch.keptPos = new Float32Array(n * 3);
    scratch.keptAlpha = new Float32Array(n);
  }
  const keptIdx = scratch.keptIdx;
  const keptPos = scratch.keptPos;
  const keptAlpha = scratch.keptAlpha;

  let kept = 0;
  let minVx = Infinity, minVy = Infinity, minVz = Infinity;
  let maxVx = -Infinity, maxVy = -Infinity, maxVz = -Infinity;
  let minLogS = Infinity, maxLogS = -Infinity;
  let minRgb = Infinity, maxRgb = -Infinity;

  const { numFrames, numCols, fortranOrder, data: maskData } = visMask;

  for (let col = 0; col < numCols; col++) {
    const byte = fortranOrder ? maskData[col * numFrames + frameIdx] : maskData[frameIdx * numCols + col];
    if (byte === 0) continue;
    const baseIdx = col << 3;
    for (let bit = 0; bit < 8; bit++) {
      if ((byte & (0x80 >>> bit)) === 0) continue;
      const idx = baseIdx + bit;
      if (idx >= n) break;

      const dt = t - times[idx];
      const dur = durations[idx];
      const sigma = maxDurationInf ? Math.exp(dur) : maxDurSixth * sigmoid(dur);
      const pulse = sigma > 0 ? Math.exp(-0.5 * (dt / sigma) * (dt / sigma)) : (dt === 0 ? 1 : 0);
      const g = gates[idx];
      const alpha = opacitiesAlpha[idx] * (g + (1 - g) * pulse);
      if (!(alpha >= minAlpha)) continue;

      const p3 = idx * 3;
      const px = means[p3] + dt * vel[p3];
      const py = means[p3 + 1] + dt * vel[p3 + 1];
      const pz = means[p3 + 2] + dt * vel[p3 + 2];
      if (!Number.isFinite(px + py + pz)) continue;

      const vx = logTransform(px);
      const vy = logTransform(py);
      const vz = logTransform(pz);
      if (vx < minVx) minVx = vx;
      if (vx > maxVx) maxVx = vx;
      if (vy < minVy) minVy = vy;
      if (vy > maxVy) maxVy = vy;
      if (vz < minVz) minVz = vz;
      if (vz > maxVz) maxVz = vz;

      const s0 = scales[p3], s1 = scales[p3 + 1], s2 = scales[p3 + 2];
      if (s0 < minLogS) minLogS = s0;
      if (s0 > maxLogS) maxLogS = s0;
      if (s1 < minLogS) minLogS = s1;
      if (s1 > maxLogS) maxLogS = s1;
      if (s2 < minLogS) minLogS = s2;
      if (s2 > maxLogS) maxLogS = s2;

      const c0 = rgb[p3] > 0 ? rgb[p3] : 0;
      const c1 = rgb[p3 + 1] > 0 ? rgb[p3 + 1] : 0;
      const c2 = rgb[p3 + 2] > 0 ? rgb[p3 + 2] : 0;
      if (c0 < minRgb) minRgb = c0;
      if (c0 > maxRgb) maxRgb = c0;
      if (c1 < minRgb) minRgb = c1;
      if (c1 > maxRgb) maxRgb = c1;
      if (c2 < minRgb) minRgb = c2;
      if (c2 > maxRgb) maxRgb = c2;

      keptIdx[kept] = idx;
      const k3 = kept * 3;
      keptPos[k3] = vx;
      keptPos[k3 + 1] = vy;
      keptPos[k3 + 2] = vz;
      keptAlpha[kept] = alpha;
      kept++;
    }
  }

  if (kept === 0) {
    throw new Error(`Frame ${frameIdx} produced 0 visible Gaussians`);
  }

  if (maxPoints > 0 && kept > maxPoints) {
    const rawPos = new Float32Array(kept * 3);
    const rawLogS = new Float32Array(kept * 3);
    for (let k = 0; k < kept; k++) {
      const k3 = k * 3;
      const p3 = keptIdx[k] * 3;
      for (let ch = 0; ch < 3; ch++) {
        const v = keptPos[k3 + ch];
        rawPos[k3 + ch] = v >= 0 ? Math.expm1(v) : -Math.expm1(-v);
        rawLogS[k3 + ch] = scales[p3 + ch];
      }
    }
    const { keepMask } = pruneToBudget({
      count: kept,
      pos: rawPos,
      logScale: rawLogS,
      alpha: keptAlpha.subarray(0, kept),
      maxPoints,
    });
    minVx = Infinity; minVy = Infinity; minVz = Infinity;
    maxVx = -Infinity; maxVy = -Infinity; maxVz = -Infinity;
    minLogS = Infinity; maxLogS = -Infinity;
    minRgb = Infinity; maxRgb = -Infinity;
    let out = 0;
    for (let k = 0; k < kept; k++) {
      if (!keepMask[k]) continue;
      const idx = keptIdx[k];
      const s3 = k * 3, d3 = out * 3, p3 = idx * 3;
      const vx = keptPos[s3], vy = keptPos[s3 + 1], vz = keptPos[s3 + 2];
      keptIdx[out] = idx;
      keptPos[d3] = vx; keptPos[d3 + 1] = vy; keptPos[d3 + 2] = vz;
      keptAlpha[out] = keptAlpha[k];
      if (vx < minVx) minVx = vx; if (vx > maxVx) maxVx = vx;
      if (vy < minVy) minVy = vy; if (vy > maxVy) maxVy = vy;
      if (vz < minVz) minVz = vz; if (vz > maxVz) maxVz = vz;
      for (let ch = 0; ch < 3; ch++) {
        const sv = scales[p3 + ch];
        if (sv < minLogS) minLogS = sv; if (sv > maxLogS) maxLogS = sv;
        const cv = rgb[p3 + ch] > 0 ? rgb[p3 + ch] : 0;
        if (cv < minRgb) minRgb = cv; if (cv > maxRgb) maxRgb = cv;
      }
      out++;
    }
    kept = out;
  }

  // Ensure non-degenerate quantization spans
  if (!(maxVx > minVx)) maxVx = minVx + 1e-6;
  if (!(maxVy > minVy)) maxVy = minVy + 1e-6;
  if (!(maxVz > minVz)) maxVz = minVz + 1e-6;

  // Clamp scale floor at -12.0 (exp(-12) ≈ 6e-6 m, well below 0.3px covariance floor)
  // so microscopic outlier splats do not waste LUT resolution.
  const scaleLo = Math.max(-12.0, minLogS);
  const scaleHi = Math.max(scaleLo + 1e-6, maxLogS);
  const rgbLo = Math.max(0.0, minRgb);
  const rgbHi = Math.max(rgbLo + 1e-6, maxRgb);

  const totalBytes = 48 + 4096 + kept * 20;
  const buf = Buffer.allocUnsafe(totalBytes);
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);

  // 48-byte SOG2 header
  view.setUint32(0, SOG2_MAGIC, true);
  view.setUint32(4, kept, true);
  view.setUint32(8, 0, true); // shNCount = 0
  view.setUint8(12, 0);       // shBands = 0
  view.setUint8(13, 1);       // quatEncoding = 1 (drop-largest 3x8 + 252+m)
  view.setUint8(14, 0);       // flags = 0 (classic rasterization)
  view.setUint8(15, 0);
  view.setFloat32(16, minVx, true);
  view.setFloat32(20, minVy, true);
  view.setFloat32(24, minVz, true);
  view.setFloat32(28, maxVx, true);
  view.setFloat32(32, maxVy, true);
  view.setFloat32(36, maxVz, true);
  view.setUint32(40, 0, true);
  view.setUint32(44, 0, true);

  // 4096-byte LUT (256 x 4 float32: r=exp(scale), g=rgb, b=shN(0), a=alpha)
  const lut = new Float32Array(buf.buffer, buf.byteOffset + 48, 256 * 4);
  const scaleStep = (scaleHi - scaleLo) / 255;
  const rgbStep = (rgbHi - rgbLo) / 255;
  for (let i = 0; i < 256; i++) {
    const o = i * 4;
    lut[o] = Math.exp(scaleLo + scaleStep * i);
    lut[o + 1] = rgbLo + rgbStep * i;
    lut[o + 2] = 0;
    lut[o + 3] = i / 255;
  }

  let off = 48 + 4096;
  const meansLabel = new Uint16Array(buf.buffer, buf.byteOffset + off, kept * 4);
  off += kept * 8;
  const quatMeta = new Uint8Array(buf.buffer, buf.byteOffset + off, kept * 4);
  off += kept * 4;
  const scaleOut = new Uint8Array(buf.buffer, buf.byteOffset + off, kept * 4);
  off += kept * 4;
  const sh0Out = new Uint8Array(buf.buffer, buf.byteOffset + off, kept * 4);

  const invSpanX = 65535 / (maxVx - minVx);
  const invSpanY = 65535 / (maxVy - minVy);
  const invSpanZ = 65535 / (maxVz - minVz);
  const invScaleSpan = 255 / (scaleHi - scaleLo);
  const invRgbSpan = 255 / (rgbHi - rgbLo);

  const qMask = (1 << quatCodeBits) - 1;
  const qDirect8 = quatCodeBits === 8;
  const qScale = qDirect8 ? 1 : (255 / qMask);
  const qShift1 = 2 + quatCodeBits;
  const qShift2 = 2 + 2 * quatCodeBits;

  for (let k = 0; k < kept; k++) {
    const idx = keptIdx[k];
    const k3 = k * 3;
    const p3 = idx * 3;
    const p4 = k * 4;

    // 1. Means (16-bit log-space) + shN label (0)
    let qx = Math.round((keptPos[k3] - minVx) * invSpanX);
    let qy = Math.round((keptPos[k3 + 1] - minVy) * invSpanY);
    let qz = Math.round((keptPos[k3 + 2] - minVz) * invSpanZ);
    if (qx < 0) qx = 0; else if (qx > 65535) qx = 65535;
    if (qy < 0) qy = 0; else if (qy > 65535) qy = 65535;
    if (qz < 0) qz = 0; else if (qz > 65535) qz = 65535;
    meansLabel[p4] = qx;
    meansLabel[p4 + 1] = qy;
    meansLabel[p4 + 2] = qz;
    meansLabel[p4 + 3] = 0;

    // 2. Quaternion (1-to-1 lossless for codeBits === 8!)
    const qv = quatsPacked[idx];
    const largest = qv & 3;
    if (qDirect8) {
      quatMeta[p4] = (qv >>> 2) & 255;
      quatMeta[p4 + 1] = (qv >>> 10) & 255;
      quatMeta[p4 + 2] = (qv >>> 18) & 255;
    } else {
      quatMeta[p4] = Math.round(((qv >>> 2) & qMask) * qScale);
      quatMeta[p4 + 1] = Math.round(((qv >>> qShift1) & qMask) * qScale);
      quatMeta[p4 + 2] = Math.round(((qv >>> qShift2) & qMask) * qScale);
    }
    quatMeta[p4 + 3] = 252 + largest;

    // 3. Scale (8-bit LUT index)
    for (let ch = 0; ch < 3; ch++) {
      let s = Math.round((scales[p3 + ch] - scaleLo) * invScaleSpan);
      if (s < 0) s = 0; else if (s > 255) s = 255;
      scaleOut[p4 + ch] = s;
    }
    scaleOut[p4 + 3] = 0;

    // 4. SH0 RGB + Alpha (8-bit LUT index)
    for (let ch = 0; ch < 3; ch++) {
      const rv = rgb[p3 + ch] > 0 ? rgb[p3 + ch] : 0;
      let c = Math.round((rv - rgbLo) * invRgbSpan);
      if (c < 0) c = 0; else if (c > 255) c = 255;
      sh0Out[p4 + ch] = c;
    }
    let a = Math.round(keptAlpha[k] * 255);
    if (a < 1) a = 1; else if (a > 255) a = 255;
    sh0Out[p4 + 3] = a;
  }

  return { buf, count: kept };
}

function discoverGops(inputDir) {
  const pcgDir = fs.existsSync(path.join(inputDir, 'pcg')) && fs.statSync(path.join(inputDir, 'pcg')).isDirectory()
    ? path.join(inputDir, 'pcg')
    : inputDir;

  const entries = fs.readdirSync(pcgDir, { withFileTypes: true });
  const gops = [];
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.toLowerCase().endsWith('.pcg')) continue;
    const match = /(\d+)/.exec(entry.name);
    const index = match ? Number(match[1]) : gops.length;
    const pcgPath = path.join(pcgDir, entry.name);
    const npzPath = pcgPath.replace(/\.pcg$/i, '.npz');
    if (!fs.existsSync(npzPath)) {
      throw new Error(`Missing companion visibility file: ${npzPath}`);
    }
    gops.push({ index, name: entry.name, pcgPath, npzPath });
  }
  gops.sort((a, b) => a.index - b.index || a.name.localeCompare(b.name));
  if (!gops.length) {
    throw new Error(`No .pcg files found in ${pcgDir}`);
  }
  return gops;
}

function packPcgSequence(inputDir, outputPath, opts = {}) {
  const fps = opts.fps ?? 25;
  const modelFps = opts.modelFps ?? 30;
  const startFrame = opts.startFrame ?? 750;
  const frameStep = opts.frameStep ?? 2;
  const minAlpha = opts.minAlpha ?? (1 / 255);
  const seqName = (opts.name && opts.name.trim()) || path.basename(path.resolve(inputDir));

  if (![fps, modelFps].every(n => Number.isFinite(n) && n > 0) ||
      !Number.isSafeInteger(startFrame) || !Number.isSafeInteger(frameStep) || frameStep <= 0 ||
      !(minAlpha >= 0 && minAlpha <= 1)) {
    throw new Error('Invalid fps, model-fps, start-frame, frame-step or min-alpha');
  }
  const allGops = discoverGops(inputDir);
  if (opts.onlyGop != null && !allGops.some(g => g.index === opts.onlyGop)) {
    throw new Error(`GOP ${opts.onlyGop} not found`);
  }
  if (opts.maxGops != null && (!Number.isSafeInteger(opts.maxGops) || opts.maxGops <= 0)) {
    throw new Error('Invalid max-gops');
  }
  // The last GOP can be shorter. Its own length cannot determine its starting frame.
  const gops = [];
  let totalExpectedFrames = 0;
  let frameOffset = 0, previousIndex = -1, nominalFrames = 0;
  for (const g of allGops) {
    const { numFrames } = loadVisibilityMask(g.npzPath);
    nominalFrames ||= numFrames;
    frameOffset += Math.max(0, g.index - previousIndex - 1) * nominalFrames;
    if (opts.onlyGop == null || g.index === opts.onlyGop) {
      gops.push({ ...g, frameOffset });
      totalExpectedFrames += numFrames;
      if (opts.onlyGop != null || gops.length === opts.maxGops) break;
    }
    frameOffset += numFrames;
    previousIndex = g.index;
  }

  // Reserve generous header space (160 B per frame + 4 KiB base) so JSON always fits without rewriting the file.
  const reservedDataStart = align8(8 + totalExpectedFrames * 160 + 4096);
  const reservedHeaderLen = reservedDataStart - 8;
  if (reservedHeaderLen > 16 * 1048576) throw new Error('GSSEQ header exceeds player limit');

  const outResolved = path.resolve(outputPath);
  if (/\.(pcg|npz)$/i.test(outResolved)) throw new Error('Cannot overwrite PCG or visibility input');
  fs.mkdirSync(path.dirname(outResolved), { recursive: true });
  const tmpPath = outResolved + '.' + require('node:crypto').randomUUID() + '.tmp';
  let fd = fs.openSync(tmpPath, 'wx');

  try {
    // Write placeholder header zeros
    fs.writeSync(fd, Buffer.alloc(reservedDataStart), 0, reservedDataStart, 0);

    const frameMeta = [];
    const scratch = {};
    let cursor = reservedDataStart;
    let totalPoints = 0;
    let minPoints = Infinity;
    let maxPoints = 0;
    const tStart = Date.now();

    for (let gi = 0; gi < gops.length; gi++) {
      const g = gops[gi];
      const tGop0 = Date.now();
      const gop = decodePcgOrFtc(g.pcgPath);
      const visMask = loadVisibilityMask(g.npzPath, gop.count);
      const tDecodeMs = Date.now() - tGop0;
      let gopPoints = 0;
      let gopBytes = 0;

      for (let f = 0; f < visMask.numFrames; f++) {
        const modelTime = f / modelFps;
        const { buf, count } = bakeFrameToSog2(gop, visMask, f, modelTime, minAlpha, scratch, opts.maxPoints || 0);
        const sourceFrame = startFrame + (g.frameOffset + f) * frameStep;

        let written = 0;
        while (written < buf.length) {
          written += fs.writeSync(fd, buf, written, buf.length - written, cursor + written);
        }
        const nextCursor = align8(cursor + buf.length);
        if (nextCursor > cursor + buf.length) {
          const pad = nextCursor - (cursor + buf.length);
          fs.writeSync(fd, Buffer.alloc(pad), 0, pad, cursor + buf.length);
        }

        frameMeta.push({
          sourceFrame,
          offset: cursor,
          byteLength: buf.length,
          points: count,
        });
        cursor = nextCursor;
        totalPoints += count;
        gopPoints += count;
        gopBytes += buf.length;
        if (count < minPoints) minPoints = count;
        if (count > maxPoints) maxPoints = count;
      }

      const elapsed = ((Date.now() - tStart) / 1000).toFixed(1);
      const gopMs = Date.now() - tGop0;
      console.log(
        `[GOP ${String(g.index).padStart(2, '0')} (${gi + 1}/${gops.length})] ` +
        `srcN=${gop.count.toLocaleString()} -> ${visMask.numFrames} frames, ` +
        `avg=${Math.round(gopPoints / visMask.numFrames).toLocaleString()} pts/frame, ` +
        `out=${(gopBytes / 1048576).toFixed(1)} MiB ` +
        `(decode=${tDecodeMs}ms, gop=${gopMs}ms, total=${elapsed}s)`
      );
    }

    const headerObj = {
      version: 2,
      codec: 'sog-quantized',
      compression: 'none',
      name: seqName,
      fps,
      frameCount: frameMeta.length,
      frames: frameMeta,
    };
    const jsonBuf = Buffer.from(JSON.stringify(headerObj), 'utf8');
    if (jsonBuf.length > reservedHeaderLen) {
      throw new Error(`Header JSON (${jsonBuf.length} B) exceeded reserved space (${reservedHeaderLen} B)`);
    }
    const headerBuf = Buffer.alloc(reservedHeaderLen, 0x20);
    jsonBuf.copy(headerBuf, 0);

    const lenBuf = Buffer.allocUnsafe(4);
    lenBuf.writeUInt32LE(reservedHeaderLen, 0);
    fs.writeSync(fd, GSEQ_MAGIC, 0, 4, 0);
    fs.writeSync(fd, lenBuf, 0, 4, 4);
    fs.writeSync(fd, headerBuf, 0, headerBuf.length, 8);

    fs.closeSync(fd);
    fd = null;
    fs.renameSync(tmpPath, outResolved);

    const totalBytes = fs.statSync(outResolved).size;
    const summary = {
      version: 2,
      codec: 'sog-quantized',
      compression: 'none',
      name: seqName,
      fps,
      modelFps,
      frameCount: frameMeta.length,
      minSourceFrame: frameMeta[0].sourceFrame,
      maxSourceFrame: frameMeta[frameMeta.length - 1].sourceFrame,
      minPoints,
      avgPoints: Math.round(totalPoints / frameMeta.length),
      maxPoints,
      totalPoints,
      totalBytes,
      totalMiB: +(totalBytes / 1048576).toFixed(2),
      elapsedSec: +((Date.now() - tStart) / 1000).toFixed(2),
      output: outResolved,
    };
    console.log(JSON.stringify(summary, null, 2));
    return summary;
  } finally {
    if (fd !== null) {
      try { fs.closeSync(fd); } catch {}
    }
    if (fs.existsSync(tmpPath)) {
      try { fs.unlinkSync(tmpPath); } catch {}
    }
  }
}

function main() {
  const args = process.argv.slice(2);
  let inputDir = null;
  let outputPath = null;
  let fps = 25;
  let modelFps = 30;
  let startFrame = 750;
  let frameStep = 2;
  let minAlpha = 1 / 255;
  let name = null;
  let maxGops = null;
  let onlyGop = null;
  let maxPoints = 0;

  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '-o' || a === '--output') outputPath = args[++i];
    else if (a === '--fps') fps = Number(args[++i]);
    else if (a === '--model-fps') modelFps = Number(args[++i]);
    else if (a === '--start-frame') startFrame = Number(args[++i]);
    else if (a === '--frame-step') frameStep = Number(args[++i]);
    else if (a === '--min-alpha') minAlpha = Number(args[++i]);
    else if (a === '--name') name = args[++i];
    else if (a === '--max-gops') maxGops = Number(args[++i]);
    else if (a === '--gop') onlyGop = Number(args[++i]);
    else if (a === '--max-points') maxPoints = Math.floor(Number(args[++i]));
    else if (!inputDir && !a.startsWith('-')) inputDir = a;
    else throw new Error(`Unexpected argument: ${a}`);
  }

  if (!inputDir || !(fps > 0) || !(modelFps > 0) || !Number.isFinite(maxPoints) || maxPoints < 0) {
    console.error(
      'Usage: node tools/converters/pack-pcg-gsseq-v2.cjs <pcg_seq_dir> [-o <out.gsseq>] ' +
      '[--fps 25] [--model-fps 30] [--start-frame 750] [--frame-step 2] ' +
      '[--min-alpha 0.00392] [--max-points N] [--name <name>] [--gop N] [--max-gops N]'
    );
    process.exit(2);
  }

  const resolvedIn = path.resolve(inputDir);
  const resolvedOut = path.resolve(outputPath || `${resolvedIn}_v2.gsseq`);
  packPcgSequence(resolvedIn, resolvedOut, {
    fps,
    modelFps,
    startFrame,
    frameStep,
    minAlpha,
    name,
    maxGops,
    onlyGop,
    maxPoints,
  });
}

if (require.main === module) main();
module.exports = { packPcgSequence, decodePcgOrFtc, loadVisibilityMask, bakeFrameToSog2 };

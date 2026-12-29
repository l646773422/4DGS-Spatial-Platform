#!/usr/bin/env node
'use strict';

/**
 * Convert a PCGPack bundle (scene.json + models.pcgpack with PCG1 PCA-SH3-entropy
 * segments and gzipped per-frame crop masks, e.g. Menggu_12-22s_250f_PCG_crop)
 * OR a directory of standalone PCG1 segments (e.g. DH_Solo_PCG/blue or gold)
 * into random-access .gsseq v4 (chunk-4dv) and/or v2 (sog-quantized) containers.
 *
 * Uses Node.js built-ins plus Python 3 stdlib `lzma` when SH bands > 0.
 */

const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');

const { mortonOrder, packFrameTo4dv1 } = require('./pack-gs4d-gsseq-v4.cjs');
const { buildGopShCodebook, packFrameToSog2 } = require('./pack-gs4d-gsseq-v2.cjs');

const GSEQ_MAGIC = Buffer.from('GSEQ', 'ascii');
const PCG1_MAGIC = 0x31474350; // 'PCG1'
const FTC1_MAGIC = 0x31435446; // 'FTC1'
const SH_C0 = 0.28209479177387814;
const SQRT2 = Math.SQRT2;
const QUAT_OTHERS = [
  [1, 2, 3],
  [0, 2, 3],
  [0, 1, 3],
  [0, 1, 2],
];

const HALF_TO_FLOAT = (() => {
  const lut = new Float32Array(65536);
  for (let bits = 0; bits < 65536; bits++) {
    const sign = (bits & 0x8000) ? -1 : 1;
    const exp = (bits >>> 10) & 31;
    const frac = bits & 1023;
    if (exp === 31) lut[bits] = frac ? NaN : sign * Infinity;
    else if (exp === 0) lut[bits] = sign * frac * (2 ** -24);
    else lut[bits] = sign * (1 + frac / 1024) * (2 ** (exp - 15));
  }
  return lut;
})();

function align8(v) {
  const rem = v % 8;
  return rem === 0 ? v : v + (8 - rem);
}

function sigmoid(x) {
  if (x >= 0) return 1 / (1 + Math.exp(-x));
  const e = Math.exp(x);
  return e / (1 + e);
}

function sha256Hex(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function parseZipEntries(buf) {
  let eocdOffset = -1;
  const minOffset = Math.max(0, buf.length - 65557);
  for (let i = buf.length - 22; i >= minOffset; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) throw new Error('Invalid ZIP/NPZ: missing EOCD signature');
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
    if (method === 0) entries.set(name, compData);
    else if (method === 8) entries.set(name, zlib.inflateRawSync(compData));
    else throw new Error(`Unsupported ZIP method ${method} for ${name}`);
  }
  return entries;
}

function parseNpyFloat(buf) {
  if (buf.length < 10 || buf[0] !== 0x93 || buf.subarray(1, 6).toString('ascii') !== 'NUMPY') {
    throw new Error('Invalid .npy magic');
  }
  const major = buf[6];
  let headerLen;
  let dataOffset;
  if (major === 1) {
    headerLen = buf.readUInt16LE(8);
    dataOffset = 10 + headerLen;
  } else if (major === 2) {
    headerLen = buf.readUInt32LE(8);
    dataOffset = 12 + headerLen;
  } else {
    throw new Error(`Unsupported .npy version ${major}`);
  }
  const hdr = buf.subarray(dataOffset - headerLen, dataOffset).toString('latin1');
  const descrMatch = /'descr'\s*:\s*'([^']+)'/.exec(hdr);
  const fortranMatch = /'fortran_order'\s*:\s*(True|False)/.exec(hdr);
  const shapeMatch = /'shape'\s*:\s*\(([^)]*)\)/.exec(hdr);
  if (!descrMatch || !fortranMatch || !shapeMatch) {
    throw new Error(`Failed to parse .npy header: ${hdr}`);
  }
  const fortranOrder = fortranMatch[1] === 'True';
  const descr = descrMatch[1];
  const shape = shapeMatch[1].split(',').map(s => s.trim()).filter(Boolean).map(Number);
  const count = shape.reduce((a, b) => a * b, 1);
  const payload = buf.subarray(dataOffset);
  const raw = new Float32Array(count);

  if (descr === '<f4') {
    if (payload.length < count * 4) throw new Error('Truncated <f4 .npy payload');
    for (let i = 0; i < count; i++) raw[i] = payload.readFloatLE(i * 4);
  } else if (descr === '<f2') {
    if (payload.length < count * 2) throw new Error('Truncated <f2 .npy payload');
    for (let i = 0; i < count; i++) raw[i] = HALF_TO_FLOAT[payload.readUInt16LE(i * 2)];
  } else if (descr === '<f8') {
    if (payload.length < count * 8) throw new Error('Truncated <f8 .npy payload');
    for (let i = 0; i < count; i++) raw[i] = payload.readDoubleLE(i * 8);
  } else {
    throw new Error(`Unsupported float .npy descr: ${descr}`);
  }

  if (!fortranOrder || shape.length <= 1) {
    return { shape, values: raw };
  }

  // Convert Fortran-order (column-major) payload to C-order (row-major).
  const out = new Float32Array(count);
  const ndim = shape.length;
  const fStrides = new Int32Array(ndim);
  fStrides[0] = 1;
  for (let d = 1; d < ndim; d++) fStrides[d] = fStrides[d - 1] * shape[d - 1];
  const coords = new Int32Array(ndim);
  for (let cIdx = 0; cIdx < count; cIdx++) {
    let fIdx = 0;
    for (let d = 0; d < ndim; d++) fIdx += coords[d] * fStrides[d];
    out[cIdx] = raw[fIdx];
    for (let d = ndim - 1; d >= 0; d--) {
      coords[d]++;
      if (coords[d] < shape[d]) break;
      coords[d] = 0;
    }
  }
  return { shape, values: out };
}

function unpackCodes(data, bits, n) {
  const c = bits.length;
  const totalWidth = bits.reduce((s, w) => s + w, 0);
  const expectedBytes = Math.ceil((n * totalWidth) / 8);
  if (data.length < expectedBytes) {
    throw new Error(`Truncated FTC chunk codes: ${data.length} < ${expectedBytes}`);
  }
  if (bits.every(w => w === 8)) return data.subarray(0, n * c);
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
  for (let ch = 0; ch < channels; ch++) invLevels[ch] = 1 / ((1 << bits[ch]) - 1);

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

function unpackQuats(raw, n, codeBits) {
  const mask = (1 << codeBits) - 1;
  const invMask = 1 / mask;
  const shift1 = 2 + codeBits;
  const shift2 = 2 + 2 * codeBits;
  const out = new Float32Array(n * 4);

  for (let i = 0; i < n; i++) {
    const v = raw.readUInt32LE(i * 4);
    const largest = v & 3;
    const s0 = (((v >>> 2) & mask) * invMask - 0.5) * SQRT2;
    const s1 = (((v >>> shift1) & mask) * invMask - 0.5) * SQRT2;
    const s2 = (((v >>> shift2) & mask) * invMask - 0.5) * SQRT2;
    const m = Math.sqrt(Math.max(0, 1 - (s0 * s0 + s1 * s1 + s2 * s2)));
    const o = i * 4;
    const idx = QUAT_OTHERS[largest];
    out[o + idx[0]] = s0;
    out[o + idx[1]] = s1;
    out[o + idx[2]] = s2;
    out[o + largest] = m;
  }
  return out;
}

function decodeFtc1Buffer(ftcBuf) {
  if (ftcBuf.readUInt32LE(0) !== FTC1_MAGIC) {
    throw new Error('Expected FTC1 payload inside PCG1 segment');
  }
  const fhline = ftcBuf.readUInt32LE(4);
  const fhead = JSON.parse(ftcBuf.subarray(8, 8 + fhline).toString('utf8'));
  if (fhead.version !== 1 || fhead.codec !== 'ftc1-chunk-gzip') {
    throw new Error(`Unsupported FTC1 header: version=${fhead.version}, codec=${fhead.codec}`);
  }

  const n = fhead.count | 0;
  const chunkSize = fhead.chunk || 256;
  let offset = 8 + fhline;
  const arrays = {};

  for (const block of fhead.blocks) {
    const comp = ftcBuf.subarray(offset, offset + block.compressedBytes);
    offset += block.compressedBytes;
    const raw = zlib.gunzipSync(comp);
    if (raw.length !== block.rawBytes) {
      throw new Error(`FTC1 block ${block.name} size mismatch: ${raw.length} !== ${block.rawBytes}`);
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
      const codeBits = block.codeBits != null ? block.codeBits : 10;
      arrays.quats = unpackQuats(raw, n, codeBits);
    }
  }

  return {
    ftcHeader: fhead,
    count: n,
    maxDurationInf: Boolean(fhead.maxDurationInf),
    maxDuration: fhead.maxDuration,
    arrays,
  };
}

let cachedPythonCmd = null;

function resolvePythonCmd() {
  if (cachedPythonCmd) return cachedPythonCmd;
  const candidates = [];
  if (process.env.PYTHON) candidates.push([process.env.PYTHON, []]);
  candidates.push(['python', []], ['python3', []], ['py', ['-3']]);
  for (const [cmd, prefix] of candidates) {
    try {
      execFileSync(cmd, [...prefix, '-c', 'import lzma'], { stdio: 'ignore' });
      cachedPythonCmd = [cmd, prefix];
      return cachedPythonCmd;
    } catch {}
  }
  throw new Error('Python 3 with stdlib lzma is required to decode PCG1 LZMA SH3 codes');
}

function decompressXz(rawBuf) {
  const [cmd, prefix] = resolvePythonCmd();
  return execFileSync(
    cmd,
    [...prefix, '-c', 'import lzma, sys; sys.stdout.buffer.write(lzma.decompress(sys.stdin.buffer.read()))'],
    { input: rawBuf, maxBuffer: 256 * 1024 * 1024 }
  );
}

function decodePcaCodes(packedBuf, n, channels, bits, entropyConfig, expectedSha256) {
  const decoded = decompressXz(packedBuf);
  const codes = new Uint16Array(n * channels);

  if (entropyConfig.layout === 'channel') {
    if (entropyConfig.dtype === '|u1') {
      if (decoded.length !== channels * n) {
        throw new Error(`Channel u1 length mismatch: ${decoded.length} !== ${channels * n}`);
      }
      for (let ch = 0; ch < channels; ch++) {
        const srcBase = ch * n;
        for (let i = 0; i < n; i++) {
          codes[i * channels + ch] = decoded[srcBase + i];
        }
      }
    } else if (entropyConfig.dtype === '<u2') {
      if (decoded.length !== channels * n * 2) {
        throw new Error(`Channel u2 length mismatch: ${decoded.length} !== ${channels * n * 2}`);
      }
      for (let ch = 0; ch < channels; ch++) {
        const srcBase = ch * n * 2;
        for (let i = 0; i < n; i++) {
          codes[i * channels + ch] = decoded.readUInt16LE(srcBase + i * 2);
        }
      }
    } else {
      throw new Error(`Unsupported channel dtype: ${entropyConfig.dtype}`);
    }
  } else if (entropyConfig.layout === 'bitplane') {
    const rowBytes = Math.ceil(n / 8);
    if (decoded.length !== channels * bits * rowBytes) {
      throw new Error(`Bitplane length mismatch: ${decoded.length} !== ${channels * bits * rowBytes}`);
    }
    for (let ch = 0; ch < channels; ch++) {
      for (let b = 0; b < bits; b++) {
        const rowStart = (ch * bits + b) * rowBytes;
        const bitVal = 1 << b;
        for (let i = 0; i < n; i++) {
          if ((decoded[rowStart + (i >>> 3)] >>> (i & 7)) & 1) {
            codes[i * channels + ch] |= bitVal;
          }
        }
      }
    }
  } else {
    throw new Error(`Unsupported entropy layout: ${entropyConfig.layout}`);
  }

  if (expectedSha256) {
    const actual = sha256Hex(Buffer.from(codes.buffer, codes.byteOffset, codes.byteLength));
    if (actual !== expectedSha256) {
      throw new Error(`PCG1 code SHA-256 mismatch: ${actual} !== ${expectedSha256}`);
    }
  }
  return codes;
}

/**
 * Reconstruct SH3 coefficients (n x 45 float32) from PQ codes + PCA basis/mean.
 * Pre-multiplies each PQ group's centroids with its basis columns for speed with exact parity.
 */
function reconstructPcaPqSh(codes, n, channels, metaBuf) {
  const npz = parseZipEntries(metaBuf);
  const centroidsNpy = parseNpyFloat(npz.get('centroids.npy'));
  const basisNpy = parseNpyFloat(npz.get('basis.npy'));
  const meanNpy = parseNpyFloat(npz.get('mean.npy'));

  const [groups, centers, subdim] = centroidsNpy.shape;
  const [outDim, rank] = basisNpy.shape;
  if (groups !== channels || groups * subdim !== rank || outDim !== 45 || meanNpy.shape[0] !== 45) {
    throw new Error(
      `Unexpected PCA/PQ shapes: centroids=${JSON.stringify(centroidsNpy.shape)}, ` +
      `basis=${JSON.stringify(basisNpy.shape)}, mean=${JSON.stringify(meanNpy.shape)}`
    );
  }

  const centroids = centroidsNpy.values;
  const basis = basisNpy.values;
  const mean = meanNpy.values;

  // table[g * centers * 45 + k * 45 + d] = sum_s centroids[g, k, s] * basis[d, g*subdim + s]
  const groupStride = centers * 45;
  const table = new Float32Array(groups * groupStride);
  for (let g = 0; g < groups; g++) {
    const colBase = g * subdim;
    for (let k = 0; k < centers; k++) {
      const cBase = (g * centers + k) * subdim;
      const tBase = g * groupStride + k * 45;
      for (let d = 0; d < 45; d++) {
        let sum = 0;
        const bBase = d * rank + colBase;
        for (let s = 0; s < subdim; s++) {
          sum += centroids[cBase + s] * basis[bBase + s];
        }
        table[tBase + d] = sum;
      }
    }
  }

  const shN = new Float32Array(n * 45);
  for (let i = 0; i < n; i++) {
    const dst = i * 45;
    for (let d = 0; d < 45; d++) shN[dst + d] = mean[d];
    const codeBase = i * channels;
    for (let g = 0; g < groups; g++) {
      const tBase = g * groupStride + codes[codeBase + g] * 45;
      for (let d = 0; d < 45; d++) {
        shN[dst + d] += table[tBase + d];
      }
    }
  }
  return shN;
}

function readRange(fd, offset, length) {
  const buf = Buffer.allocUnsafe(length);
  let pos = 0;
  while (pos < length) {
    const r = fs.readSync(fd, buf, pos, length - pos, offset + pos);
    if (r <= 0) throw new Error(`Unexpected EOF reading models.pcgpack at offset ${offset + pos}`);
    pos += r;
  }
  return buf;
}

function evalShBasis(degree, x, y, z) {
  if (degree === 1) {
    return [-0.4886025119 * y, 0.4886025119 * z, -0.4886025119 * x];
  }
  const xx = x * x, yy = y * y, zz = z * z;
  if (degree === 2) {
    return [
      1.0925484306 * x * y,
      -1.0925484306 * y * z,
      0.3153915653 * (2 * zz - xx - yy),
      -1.0925484306 * x * z,
      0.5462742153 * (xx - yy),
    ];
  }
  return [
    -0.5900435899 * y * (3 * xx - yy),
    2.8906114426 * x * y * z,
    -0.4570457995 * y * (4 * zz - xx - yy),
    0.3731763326 * z * (2 * zz - 3 * (xx + yy)),
    -0.4570457995 * x * (4 * zz - xx - yy),
    1.4453057213 * z * (xx - yy),
    -0.5900435899 * x * (xx - 3 * yy),
  ];
}

function solveLinearSystem(a, b, m) {
  const mat = new Float64Array(m * m);
  const rhs = new Float64Array(m * m);
  mat.set(a);
  rhs.set(b);
  for (let col = 0; col < m; col++) {
    let pivotRow = col;
    let pivotAbs = Math.abs(mat[col * m + col]);
    for (let r = col + 1; r < m; r++) {
      const v = Math.abs(mat[r * m + col]);
      if (v > pivotAbs) {
        pivotAbs = v;
        pivotRow = r;
      }
    }
    if (pivotAbs < 1e-12) throw new Error('Singular SH rotation normal matrix');
    if (pivotRow !== col) {
      for (let c = 0; c < m; c++) {
        let t = mat[col * m + c]; mat[col * m + c] = mat[pivotRow * m + c]; mat[pivotRow * m + c] = t;
        t = rhs[col * m + c]; rhs[col * m + c] = rhs[pivotRow * m + c]; rhs[pivotRow * m + c] = t;
      }
    }
    const invPivot = 1 / mat[col * m + col];
    for (let c = 0; c < m; c++) {
      mat[col * m + c] *= invPivot;
      rhs[col * m + c] *= invPivot;
    }
    for (let r = 0; r < m; r++) {
      if (r === col) continue;
      const factor = mat[r * m + col];
      if (factor === 0) continue;
      for (let c = 0; c < m; c++) {
        mat[r * m + c] -= factor * mat[col * m + c];
        rhs[r * m + c] -= factor * rhs[col * m + c];
      }
    }
  }
  return rhs;
}

function computeShRotationMatrix(degree, R) {
  const m = 2 * degree + 1;
  const samples = 64;
  const golden = Math.PI * (3 - Math.sqrt(5));
  const ata = new Float64Array(m * m);
  const atb = new Float64Array(m * m);
  for (let k = 0; k < samples; k++) {
    const dy = 1 - ((k + 0.5) * 2) / samples;
    const rad = Math.sqrt(Math.max(0, 1 - dy * dy));
    const theta = golden * k;
    const dx = Math.cos(theta) * rad;
    const dz = Math.sin(theta) * rad;
    // Original direction d = R^T * d'
    const ox = R[0] * dx + R[3] * dy + R[6] * dz;
    const oy = R[1] * dx + R[4] * dy + R[7] * dz;
    const oz = R[2] * dx + R[5] * dy + R[8] * dz;
    const a = evalShBasis(degree, dx, dy, dz);
    const b = evalShBasis(degree, ox, oy, oz);
    for (let i = 0; i < m; i++) {
      const ai = a[i];
      for (let j = 0; j < m; j++) {
        ata[i * m + j] += ai * a[j];
        atb[i * m + j] += ai * b[j];
      }
    }
  }
  return solveLinearSystem(ata, atb, m);
}

function mat3ToQuat(R) {
  const m00 = R[0], m01 = R[1], m02 = R[2];
  const m10 = R[3], m11 = R[4], m12 = R[5];
  const m20 = R[6], m21 = R[7], m22 = R[8];
  const trace = m00 + m11 + m22;
  let w, x, y, z;
  if (trace > 0) {
    const s = Math.sqrt(trace + 1.0) * 2;
    w = 0.25 * s;
    x = (m21 - m12) / s;
    y = (m02 - m20) / s;
    z = (m10 - m01) / s;
  } else if (m00 > m11 && m00 > m22) {
    const s = Math.sqrt(1.0 + m00 - m11 - m22) * 2;
    w = (m21 - m12) / s;
    x = 0.25 * s;
    y = (m01 + m10) / s;
    z = (m02 + m20) / s;
  } else if (m11 > m22) {
    const s = Math.sqrt(1.0 + m11 - m00 - m22) * 2;
    w = (m02 - m20) / s;
    x = (m01 + m10) / s;
    y = 0.25 * s;
    z = (m12 + m21) / s;
  } else {
    const s = Math.sqrt(1.0 + m22 - m00 - m11) * 2;
    w = (m10 - m01) / s;
    x = (m02 + m20) / s;
    y = (m12 + m21) / s;
    z = 0.25 * s;
  }
  const len = Math.hypot(w, x, y, z) || 1;
  return [w / len, x / len, y / len, z / len];
}

function buildSceneTransform(upVec, rightHint = null) {
  const uLen = Math.hypot(upVec[0], upVec[1], upVec[2]);
  if (!(uLen > 1e-6)) throw new Error('Invalid up vector for scene alignment');
  const ry = [upVec[0] / uLen, upVec[1] / uLen, upVec[2] / uLen];
  let hint = Array.isArray(rightHint) && rightHint.length === 3 ? rightHint : [1, 0, 0];
  let dot = hint[0] * ry[0] + hint[1] * ry[1] + hint[2] * ry[2];
  let rx = [hint[0] - dot * ry[0], hint[1] - dot * ry[1], hint[2] - dot * ry[2]];
  let rLen = Math.hypot(rx[0], rx[1], rx[2]);
  if (rLen < 1e-5) {
    hint = Math.abs(ry[0]) < 0.9 ? [1, 0, 0] : [0, 0, 1];
    dot = hint[0] * ry[0] + hint[1] * ry[1] + hint[2] * ry[2];
    rx = [hint[0] - dot * ry[0], hint[1] - dot * ry[1], hint[2] - dot * ry[2]];
    rLen = Math.hypot(rx[0], rx[1], rx[2]);
  }
  rx = [rx[0] / rLen, rx[1] / rLen, rx[2] / rLen];
  const rz = [
    rx[1] * ry[2] - rx[2] * ry[1],
    rx[2] * ry[0] - rx[0] * ry[2],
    rx[0] * ry[1] - rx[1] * ry[0],
  ];
  const R = new Float64Array([
    rx[0], rx[1], rx[2],
    ry[0], ry[1], ry[2],
    rz[0], rz[1], rz[2],
  ]);
  return {
    R,
    qR: mat3ToQuat(R),
    shMats: {
      m1: computeShRotationMatrix(1, R),
      m2: computeShRotationMatrix(2, R),
      m3: computeShRotationMatrix(3, R),
    },
    yOffset: 0,
  };
}

function rotateShNInPlace(shN, count, shMats) {
  const { m1, m2, m3 } = shMats;
  const tmp1 = new Float64Array(3);
  const tmp2 = new Float64Array(5);
  const tmp3 = new Float64Array(7);
  for (let i = 0; i < count; i++) {
    const base = i * 45;
    for (let ch = 0; ch < 3; ch++) {
      // L1: coeffs 0..2
      for (let r = 0; r < 3; r++) {
        tmp1[r] =
          m1[r * 3 + 0] * shN[base + 0 * 3 + ch] +
          m1[r * 3 + 1] * shN[base + 1 * 3 + ch] +
          m1[r * 3 + 2] * shN[base + 2 * 3 + ch];
      }
      for (let r = 0; r < 3; r++) shN[base + r * 3 + ch] = tmp1[r];

      // L2: coeffs 3..7
      for (let r = 0; r < 5; r++) {
        let sum = 0;
        const row = r * 5;
        for (let c = 0; c < 5; c++) sum += m2[row + c] * shN[base + (3 + c) * 3 + ch];
        tmp2[r] = sum;
      }
      for (let r = 0; r < 5; r++) shN[base + (3 + r) * 3 + ch] = tmp2[r];

      // L3: coeffs 8..14
      for (let r = 0; r < 7; r++) {
        let sum = 0;
        const row = r * 7;
        for (let c = 0; c < 7; c++) sum += m3[row + c] * shN[base + (8 + c) * 3 + ch];
        tmp3[r] = sum;
      }
      for (let r = 0; r < 7; r++) shN[base + (8 + r) * 3 + ch] = tmp3[r];
    }
  }
}

function parsePcg1Buffer(pcgBuf, label, needShN, expectedCount = null) {
  if (pcgBuf.readUInt32LE(0) !== PCG1_MAGIC) {
    throw new Error(`Segment ${label} does not start with PCG1 magic`);
  }
  const hsize = pcgBuf.readUInt32LE(4);
  const pcgHeader = JSON.parse(pcgBuf.subarray(8, 8 + hsize).toString('utf8'));
  if (pcgHeader.version !== 1) {
    throw new Error(`Unsupported PCG1 version ${pcgHeader.version} in ${label}`);
  }
  if (expectedCount != null && pcgHeader.n !== expectedCount) {
    throw new Error(`Segment ${label} count mismatch: ${pcgHeader.n} !== ${expectedCount}`);
  }

  let cursor = 8 + hsize;
  const baseBuf = pcgBuf.subarray(cursor, cursor + pcgHeader.base_bytes);
  cursor += pcgHeader.base_bytes;
  if (pcgHeader.base_info?.raw_sha256) {
    const actualBaseSha = sha256Hex(baseBuf);
    if (actualBaseSha !== pcgHeader.base_info.raw_sha256) {
      throw new Error(`Segment ${label} base SHA-256 mismatch`);
    }
  }
  const metaBuf = pcgBuf.subarray(cursor, cursor + pcgHeader.metadata_bytes);
  cursor += pcgHeader.metadata_bytes;
  const codeBuf = pcgBuf.subarray(cursor, cursor + pcgHeader.code_bytes);
  if (codeBuf.length !== pcgHeader.code_bytes) {
    throw new Error(`Segment ${label} code buffer truncated`);
  }

  const ftc = decodeFtc1Buffer(baseBuf);
  if (ftc.count !== pcgHeader.n) {
    throw new Error(`FTC1 point count mismatch in ${label}: ${ftc.count} !== ${pcgHeader.n}`);
  }

  let shN = null;
  if (needShN) {
    if (pcgHeader.description?.mode !== 'pq') {
      throw new Error(`Unsupported PCG1 SH mode ${pcgHeader.description?.mode} in ${label}`);
    }
    if (pcgHeader.backend !== 'lzma') {
      throw new Error(`Unsupported PCG1 entropy backend ${pcgHeader.backend} in ${label}`);
    }
    const codes = decodePcaCodes(
      codeBuf,
      pcgHeader.n,
      pcgHeader.channels,
      pcgHeader.description.bits,
      pcgHeader.entropy_config,
      pcgHeader.code_sha256
    );
    shN = reconstructPcaPqSh(codes, pcgHeader.n, pcgHeader.channels, metaBuf);
  }

  let useGates = false;
  if (ftc.arrays.gates) {
    for (let i = 0; i < ftc.count; i++) {
      if (ftc.arrays.gates[i] > 1e-4) {
        useGates = true;
        break;
      }
    }
  }

  return {
    pcgHeader,
    ftc,
    shN,
    useGates,
  };
}

function loadPcgPackSegment(packFd, seg, fps, needShN) {
  const pcgBuf = readRange(packFd, seg.offset, seg.pcg_bytes);
  const parsed = parsePcg1Buffer(pcgBuf, seg.name, needShN, seg.count);

  const maskComp = readRange(packFd, seg.masks_offset, seg.mask_size);
  const masks = zlib.gunzipSync(maskComp);
  const expectedMaskRows = fps + seg.local_start;
  if (masks.length !== expectedMaskRows * seg.mask_bytes) {
    throw new Error(
      `Mask size mismatch in ${seg.name}: ${masks.length} !== ${expectedMaskRows * seg.mask_bytes}`
    );
  }

  return {
    ...parsed,
    masks,
  };
}

function loadStandalonePcgSegment(seg, needShN) {
  const pcgBuf = fs.readFileSync(seg.pcgPath);
  const parsed = parsePcg1Buffer(pcgBuf, seg.name, needShN, seg.count ?? null);
  return {
    ...parsed,
    masks: null,
  };
}

function evaluateSegmentFrame(segmentData, maskRow, t, minAlpha, scratch, transform = null) {
  const { ftc, useGates } = segmentData;
  const { count: n, maxDurationInf, maxDuration, arrays } = ftc;
  const { means, scales, velocity_model: vel, times, durations, opacitiesAlpha, gates, rgb, quats } = arrays;
  const maxDurSixth = maxDurationInf ? 0 : (maxDuration / 6);

  if (!scratch.srcIdx || scratch.srcIdx.length < n) {
    scratch.srcIdx = new Uint32Array(n);
    scratch.pos = new Float32Array(n * 3);
    scratch.logScale = new Float32Array(n * 3);
    scratch.quat = new Float32Array(n * 4);
    scratch.rgb = new Float32Array(n * 3);
    scratch.alpha = new Float32Array(n);
  }

  const { srcIdx, pos, logScale, quat, rgb: outRgb, alpha: outAlpha } = scratch;
  const R = transform ? transform.R : null;
  const qR = transform ? transform.qR : null;
  const yOff = transform ? transform.yOffset : 0;
  let kept = 0;

  const emit = (i) => {
    const dt = t - times[i];
    const dur = durations[i];
    const sigma = maxDurationInf ? Math.exp(dur) : maxDurSixth * sigmoid(dur);
    const pulse = sigma > 0 ? Math.exp(-0.5 * (dt / sigma) * (dt / sigma)) : (dt === 0 ? 1 : 0);
    const a = useGates
      ? opacitiesAlpha[i] * (gates[i] + (1 - gates[i]) * pulse)
      : opacitiesAlpha[i] * pulse;
    if (!(a >= minAlpha)) return;

    const p3 = i * 3;
    const rx = means[p3] + dt * vel[p3];
    const ry = means[p3 + 1] + dt * vel[p3 + 1];
    const rz = means[p3 + 2] + dt * vel[p3 + 2];
    if (!Number.isFinite(rx + ry + rz)) return;

    const k3 = kept * 3;
    const k4 = kept * 4;
    const q4 = i * 4;
    srcIdx[kept] = i;
    if (R) {
      pos[k3] = R[0] * rx + R[1] * ry + R[2] * rz;
      pos[k3 + 1] = R[3] * rx + R[4] * ry + R[5] * rz + yOff;
      pos[k3 + 2] = R[6] * rx + R[7] * ry + R[8] * rz;
      const qw = quats[q4], qx = quats[q4 + 1], qy = quats[q4 + 2], qz = quats[q4 + 3];
      const rw = qR[0], rqx = qR[1], rqy = qR[2], rqz = qR[3];
      quat[k4] = rw * qw - rqx * qx - rqy * qy - rqz * qz;
      quat[k4 + 1] = rw * qx + rqx * qw + rqy * qz - rqz * qy;
      quat[k4 + 2] = rw * qy - rqx * qz + rqy * qw + rqz * qx;
      quat[k4 + 3] = rw * qz + rqx * qy - rqy * qx + rqz * qw;
    } else {
      pos[k3] = rx;
      pos[k3 + 1] = ry;
      pos[k3 + 2] = rz;
      quat[k4] = quats[q4];
      quat[k4 + 1] = quats[q4 + 1];
      quat[k4 + 2] = quats[q4 + 2];
      quat[k4 + 3] = quats[q4 + 3];
    }
    logScale[k3] = scales[p3];
    logScale[k3 + 1] = scales[p3 + 1];
    logScale[k3 + 2] = scales[p3 + 2];
    outRgb[k3] = rgb[p3];
    outRgb[k3 + 1] = rgb[p3 + 1];
    outRgb[k3 + 2] = rgb[p3 + 2];
    outAlpha[kept] = a;
    kept++;
  };

  if (maskRow) {
    const numBytes = maskRow.length;
    for (let byteIdx = 0; byteIdx < numBytes; byteIdx++) {
      const byte = maskRow[byteIdx];
      if (byte === 0) continue;
      const baseIdx = byteIdx << 3;
      for (let bit = 0; bit < 8; bit++) {
        if ((byte & (0x80 >>> bit)) === 0) continue;
        const i = baseIdx + bit;
        if (i >= n) break;
        emit(i);
      }
    }
  } else {
    for (let i = 0; i < n; i++) emit(i);
  }

  return {
    count: kept,
    srcIdx,
    pos,
    logScale,
    quat,
    rgb: outRgb,
    alpha: outAlpha,
  };
}

function openOutputs(writers, formatVersion, shBandsList, baseName, outDir, singleOutputPath, reservedDataStart) {
  for (const bands of shBandsList) {
    const hasShTag = new RegExp(`(^|[_-])sh${bands}($|[_-])`, 'i').test(baseName);
    const seqName = hasShTag ? baseName : `${baseName}_SH${bands}`;
    const outPath = path.resolve(outDir, singleOutputPath || `${seqName}_v${formatVersion}.gsseq`);
    if (/\.(pcgpack|pcg)$/i.test(outPath)) throw new Error('Cannot overwrite PCG/PCGPack input');
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    const tmpPath = `${outPath}.${crypto.randomUUID()}.tmp`;
    const fd = fs.openSync(tmpPath, 'wx');
    fs.writeSync(fd, Buffer.alloc(reservedDataStart), 0, reservedDataStart, 0);
    writers.push({
      version: formatVersion,
      codec: formatVersion === 4 ? 'chunk-4dv' : 'sog-quantized',
      bands,
      seqName,
      outPath,
      tmpPath,
      fd,
      cursor: reservedDataStart,
      frameMeta: [],
      totalPoints: 0,
      minPoints: Infinity,
      maxPoints: 0,
    });
  }
}

function peekPcgHeader(packFd, seg) {
  const prefix = readRange(packFd, seg.offset, 8);
  if (prefix.readUInt32LE(0) !== PCG1_MAGIC) {
    throw new Error(`Segment ${seg.name} does not start with PCG1 magic`);
  }
  const hsize = prefix.readUInt32LE(4);
  return JSON.parse(readRange(packFd, seg.offset + 8, hsize).toString('utf8'));
}

function peekStandalonePcgHeader(pcgPath) {
  const fd = fs.openSync(pcgPath, 'r');
  try {
    const prefix = readRange(fd, 0, 8);
    if (prefix.readUInt32LE(0) !== PCG1_MAGIC) {
      throw new Error(`File ${pcgPath} does not start with PCG1 magic`);
    }
    const hsize = prefix.readUInt32LE(4);
    return JSON.parse(readRange(fd, 8, hsize).toString('utf8'));
  } finally {
    fs.closeSync(fd);
  }
}

function loadOptionalSceneJs(inputDir) {
  const parentDir = path.dirname(inputDir);
  const candidates = [
    path.join(inputDir, 'viewer', 'scene.js'),
    path.join(inputDir, 'scene.js'),
    path.join(parentDir, 'viewer', 'scene.js'),
    path.join(parentDir, 'scene.js'),
  ];
  for (const p of candidates) {
    if (!fs.existsSync(p)) continue;
    const text = fs.readFileSync(p, 'utf8').trim();
    const match = /^(?:const|let|var)\s+scene\s*=\s*([\s\S]*?);?\s*$/.exec(text);
    if (!match) continue;
    try {
      return { data: JSON.parse(match[1]), path: p, fromParent: path.dirname(p).startsWith(parentDir) && !p.startsWith(inputDir) };
    } catch {}
  }
  return null;
}

function loadOptionalSegmentsCsv(inputDir) {
  const roleName = path.basename(inputDir);
  const parentDir = path.dirname(inputDir);
  for (const [csvPath, fromParent] of [[path.join(inputDir, 'segments.csv'), false], [path.join(parentDir, 'segments.csv'), true]]) {
    if (!fs.existsSync(csvPath)) continue;
    const lines = fs.readFileSync(csvPath, 'utf8').split(/\r?\n/).map(l => l.trim()).filter(Boolean);
    if (lines.length < 2) continue;
    const cols = lines[0].split(',').map(s => s.trim().toLowerCase());
    const idxDancer = cols.indexOf('dancer');
    const idxPcg = cols.indexOf('pcg');
    const idxFirst = cols.indexOf('first');
    const idxLast = cols.indexOf('last');
    const idxPoints = cols.indexOf('points');
    if (idxPcg < 0 || idxFirst < 0 || idxLast < 0) continue;
    const rows = [];
    for (let i = 1; i < lines.length; i++) {
      const parts = lines[i].split(',').map(s => s.trim());
      if (idxDancer >= 0 && parts[idxDancer] !== roleName) continue;
      rows.push({
        pcg: parts[idxPcg],
        first: Number(parts[idxFirst]),
        last: Number(parts[idxLast]),
        points: idxPoints >= 0 ? Number(parts[idxPoints]) : null,
      });
    }
    if (rows.length) return { rows, path: csvPath, fromParent };
  }
  return null;
}

function discoverStandalonePcgPlan(inputDir) {
  const entries = fs.readdirSync(inputDir, { withFileTypes: true })
    .filter(e => e.isFile() && /\.pcg$/i.test(e.name))
    .map(e => {
      const m = /(\d+)/.exec(e.name);
      return { name: e.name, num: m ? Number(m[1]) : NaN, pcgPath: path.join(inputDir, e.name) };
    })
    .sort((a, b) => (a.num - b.num) || a.name.localeCompare(b.name));
  if (!entries.length) {
    throw new Error(`Expected scene.json + models.pcgpack or standalone *.pcg files inside ${inputDir}`);
  }

  const sceneJs = loadOptionalSceneJs(inputDir);
  const csvInfo = loadOptionalSegmentsCsv(inputDir);
  const sceneData = sceneJs?.data || null;
  const fromParent = Boolean(sceneJs?.fromParent || csvInfo?.fromParent);
  const defaultBaseName = fromParent
    ? `${path.basename(path.dirname(inputDir))}_${path.basename(inputDir)}`
    : path.basename(inputDir);

  let segments;
  if (csvInfo) {
    const byName = new Map(entries.map(e => [e.name, e]));
    segments = csvInfo.rows.map((row, index) => {
      const found = byName.get(row.pcg);
      if (!found) throw new Error(`segments.csv references missing file ${row.pcg} in ${inputDir}`);
      if (!Number.isSafeInteger(row.first) || !Number.isSafeInteger(row.last) || row.last < row.first) {
        throw new Error(`Invalid frame range in segments.csv for ${row.pcg}`);
      }
      return {
        index,
        name: row.pcg,
        pcgPath: found.pcgPath,
        start: row.first,
        local_start: 0,
        frameCount: row.last - row.first + 1,
        count: Number.isSafeInteger(row.points) && row.points > 0 ? row.points : null,
      };
    });
  } else {
    const starts = Array.isArray(sceneData?.starts) && sceneData.starts.length === entries.length
      ? sceneData.starts
      : entries.map((e, i) => (Number.isFinite(e.num) ? e.num : i));
    const totalFramesHint = Number.isSafeInteger(sceneData?.frames) ? sceneData.frames : null;
    segments = entries.map((e, index) => {
      const first = starts[index];
      let frameCount;
      if (index + 1 < starts.length && starts[index + 1] > first) {
        frameCount = starts[index + 1] - first;
      } else if (totalFramesHint != null && totalFramesHint > first) {
        frameCount = totalFramesHint - first;
      } else {
        const hdr = peekStandalonePcgHeader(e.pcgPath);
        frameCount = Array.isArray(hdr.frames) && hdr.frames.length === 2
          ? Math.max(1, hdr.frames[1] - hdr.frames[0])
          : 25;
      }
      return {
        index,
        name: e.name,
        pcgPath: e.pcgPath,
        start: first,
        local_start: 0,
        frameCount,
        count: null,
      };
    });
  }

  return {
    standalone: true,
    segments,
    fps: Number(sceneData?.fps || 25),
    modelFps: sceneData?.modelFPS != null ? Number(sceneData.modelFPS) : null,
    sourceStride: 1,
    sceneMeta: sceneData,
    defaultBaseName,
  };
}

function quantileFloat32(pos, count, stride, offset, p) {
  const vals = new Float32Array(count);
  for (let i = 0; i < count; i++) vals[i] = pos[i * stride + offset];
  vals.sort();
  return vals[Math.min(count - 1, Math.max(0, Math.floor((count - 1) * p)))];
}

function resolveAlignment(sceneMeta, alignMode) {
  if (alignMode === 'off' || !Array.isArray(sceneMeta?.up) || sceneMeta.up.length !== 3) return null;
  const up = sceneMeta.up;
  const uLen = Math.hypot(up[0], up[1], up[2]);
  if (!(uLen > 1e-6)) return null;
  const uyAbs = Math.abs(up[1] / uLen);
  if (alignMode === 'auto' && uyAbs >= 0.999) return null;
  const views = sceneMeta.views || {};
  const defaultView = views['30'] || Object.values(views)[0] || null;
  const rightHint = Array.isArray(defaultView?.w2c?.[0]) ? defaultView.w2c[0].slice(0, 3) : null;
  const transform = buildSceneTransform(up, rightHint);
  const tiltDeg = +(Math.acos(Math.min(1, uyAbs)) * 180 / Math.PI).toFixed(2);
  return { transform, tiltDeg };
}

function packPcgPackSequence(inputDir, outDir, opts = {}) {
  const formatVersion = opts.formatVersion ?? 4;
  if (formatVersion !== 2 && formatVersion !== 4) {
    throw new Error(`Unsupported format version: ${formatVersion} (expected 2 or 4)`);
  }
  const minAlpha = opts.minAlpha ?? (1 / 255);
  if (!(minAlpha >= 0 && minAlpha <= 1)) {
    throw new Error('Invalid min-alpha');
  }

  const resolvedIn = path.resolve(inputDir);
  const scenePath = path.join(resolvedIn, 'scene.json');
  const packPath = path.join(resolvedIn, 'models.pcgpack');
  const isPcgPack = fs.existsSync(scenePath) && fs.existsSync(packPath);

  let plan;
  if (isPcgPack) {
    const scene = JSON.parse(fs.readFileSync(scenePath, 'utf8'));
    const packStat = fs.statSync(packPath);
    if (scene.size && packStat.size !== scene.size) {
      throw new Error(`models.pcgpack size mismatch: ${packStat.size} !== ${scene.size}`);
    }
    const fpsHint = Number(scene.info?.fps || 25);
    plan = {
      standalone: false,
      segments: scene.segments.map((seg, index) => ({ ...seg, index, frameCount: opts.fps ?? fpsHint })),
      fps: fpsHint,
      modelFps: scene.model_fps != null ? Number(scene.model_fps) : null,
      sourceStride: Number(scene.source_stride) || 1,
      sceneMeta: scene,
      defaultBaseName: path.basename(resolvedIn),
    };
  } else {
    plan = discoverStandalonePcgPlan(resolvedIn);
  }

  const fps = opts.fps ?? plan.fps;
  if (!Number.isFinite(fps) || fps <= 0) throw new Error('Invalid fps');
  if (opts.modelFps != null && (!Number.isFinite(opts.modelFps) || opts.modelFps <= 0)) {
    throw new Error('Invalid model-fps');
  }
  const sourceStride = plan.sourceStride;
  const baseName = (opts.name && opts.name.trim()) || plan.defaultBaseName;
  const sh1Clusters = opts.sh1Clusters ?? 8192;
  const sh3Clusters = opts.sh3Clusters ?? 16384;
  const alignMode = opts.alignMode ?? 'auto';
  const alignment = resolveAlignment(plan.sceneMeta, alignMode);
  const transform = alignment ? alignment.transform : null;

  let segments = plan.segments;
  if (opts.onlySegment != null) {
    segments = segments.filter(s => s.index === opts.onlySegment);
    if (!segments.length) throw new Error(`Segment ${opts.onlySegment} not found`);
  }
  if (opts.maxSegments != null) {
    if (!Number.isSafeInteger(opts.maxSegments) || opts.maxSegments <= 0) {
      throw new Error('Invalid max-segments');
    }
    segments = segments.slice(0, opts.maxSegments);
  }

  const totalFrames = segments.reduce((sum, s) => sum + s.frameCount, 0);
  const reservedDataStart = align8(8 + totalFrames * 160 + 4096);
  const reservedHeaderLen = reservedDataStart - 8;
  if (reservedHeaderLen > 16 * 1048576) throw new Error('GSSEQ header exceeds player limit');

  const writers = [];
  const evalScratch = {};
  const mortonScratch = {};
  const tStart = Date.now();
  const packFd = plan.standalone ? null : fs.openSync(packPath, 'r');

  try {
    const firstHeader = plan.standalone
      ? peekStandalonePcgHeader(segments[0].pcgPath)
      : peekPcgHeader(packFd, segments[0]);
    const isSh0Only = Boolean(firstHeader.description?.zeroHigherBands || firstHeader.decoded_sh_degree === 0);
    const shBandsList = opts.shBandsList ?? (isSh0Only ? [0] : [3]);
    if (!shBandsList.length || !shBandsList.every(b => [0, 1, 2, 3].includes(b))) {
      throw new Error(`Invalid SH bands list: ${JSON.stringify(shBandsList)}`);
    }
    const needShN = shBandsList.some(b => b > 0);
    if (needShN && isSh0Only) {
      throw new Error(`Input ${baseName} is SH0-only (zeroHigherBands=true); use --sh 0`);
    }
    const modelFps = opts.modelFps ?? Number(plan.modelFps || firstHeader.fps || fps);

    openOutputs(writers, formatVersion, shBandsList, baseName, outDir, opts.singleOutputPath, reservedDataStart);

    let floorInitialized = !transform;

    for (let si = 0; si < segments.length; si++) {
      const seg = segments[si];
      const tSeg0 = Date.now();
      const segData = plan.standalone
        ? loadStandalonePcgSegment(seg, needShN)
        : loadPcgPackSegment(packFd, seg, fps, needShN);
      const segCount = segData.pcgHeader.n;
      const segModelFps = opts.modelFps ?? Number(plan.modelFps || segData.pcgHeader.fps || fps);
      if (transform && segData.shN) {
        rotateShNInPlace(segData.shN, segCount, transform.shMats);
      }
      const tLoadMs = Date.now() - tSeg0;

      const shPacks = new Map();
      if (formatVersion === 2) {
        for (const bands of shBandsList) {
          if (bands === 0) shPacks.set(0, null);
          else {
            const k = bands === 1 ? sh1Clusters : sh3Clusters;
            shPacks.set(bands, buildGopShCodebook(segData.shN, segCount, bands, k));
          }
        }
      }

      let segPtsSum = 0;
      for (let k = 0; k < seg.frameCount; k++) {
        const local = k + (seg.local_start || 0);
        const t = local / segModelFps;
        const sourceFrame = Number.isFinite(seg.source_start)
          ? (seg.source_start + k * sourceStride)
          : (seg.start + k);
        const maskRow = segData.masks
          ? segData.masks.subarray(local * seg.mask_bytes, (local + 1) * seg.mask_bytes)
          : null;
        const evaluated = evaluateSegmentFrame(segData, maskRow, t, minAlpha, evalScratch, transform);
        if (evaluated.count <= 0) {
          throw new Error(`Segment ${seg.name} frame ${sourceFrame} produced 0 visible Gaussians`);
        }
        if (!floorInitialized) {
          const floorY = quantileFloat32(evaluated.pos, evaluated.count, 3, 1, 0.005);
          transform.yOffset = -floorY;
          for (let i = 0; i < evaluated.count; i++) evaluated.pos[i * 3 + 1] += transform.yOffset;
          floorInitialized = true;
          console.log(
            `[ALIGN] level tilt=${alignment.tiltDeg}deg -> Y-up, floorY=${floorY.toFixed(4)} -> yOffset=${transform.yOffset.toFixed(4)}`
          );
        }
        const order = formatVersion === 4 ? mortonOrder(evaluated.pos, evaluated.count, mortonScratch) : null;
        segPtsSum += evaluated.count;

        for (const w of writers) {
          const frameBuf = formatVersion === 4
            ? packFrameTo4dv1(evaluated, order, segData.shN, w.bands)
            : packFrameToSog2(evaluated, shPacks.get(w.bands));
          let written = 0;
          while (written < frameBuf.length) {
            written += fs.writeSync(w.fd, frameBuf, written, frameBuf.length - written, w.cursor + written);
          }
          const nextCursor = align8(w.cursor + frameBuf.length);
          if (nextCursor > w.cursor + frameBuf.length) {
            const pad = nextCursor - (w.cursor + frameBuf.length);
            fs.writeSync(w.fd, Buffer.alloc(pad), 0, pad, w.cursor + frameBuf.length);
          }
          w.frameMeta.push({
            sourceFrame,
            offset: w.cursor,
            byteLength: frameBuf.length,
            points: evaluated.count,
          });
          w.cursor = nextCursor;
          w.totalPoints += evaluated.count;
          if (evaluated.count < w.minPoints) w.minPoints = evaluated.count;
          if (evaluated.count > w.maxPoints) w.maxPoints = evaluated.count;
        }
      }

      const elapsed = ((Date.now() - tStart) / 1000).toFixed(1);
      console.log(
        `[SEG ${String(seg.index).padStart(2, '0')} ${seg.name} (${si + 1}/${segments.length})] ` +
        `srcN=${segCount.toLocaleString()} -> ${seg.frameCount} frames, ` +
        `avg=${Math.round(segPtsSum / seg.frameCount).toLocaleString()} pts/frame ` +
        `(load=${tLoadMs}ms, seg=${Date.now() - tSeg0}ms, total=${elapsed}s)`
      );
    }

    const summaries = [];
    for (const w of writers) {
      const headerObj = {
        version: w.version,
        codec: w.codec,
        compression: 'none',
        name: w.seqName,
        fps,
        frameCount: w.frameMeta.length,
        frames: w.frameMeta,
      };
      const jsonBuf = Buffer.from(JSON.stringify(headerObj), 'utf8');
      if (jsonBuf.length > reservedHeaderLen) {
        throw new Error(`Header JSON (${jsonBuf.length} B) exceeded reserved space (${reservedHeaderLen} B)`);
      }
      const headerBuf = Buffer.alloc(reservedHeaderLen, 0x20);
      jsonBuf.copy(headerBuf, 0);
      const lenBuf = Buffer.allocUnsafe(4);
      lenBuf.writeUInt32LE(reservedHeaderLen, 0);
      fs.writeSync(w.fd, GSEQ_MAGIC, 0, 4, 0);
      fs.writeSync(w.fd, lenBuf, 0, 4, 4);
      fs.writeSync(w.fd, headerBuf, 0, headerBuf.length, 8);
      fs.closeSync(w.fd);
      w.fd = null;
      fs.renameSync(w.tmpPath, w.outPath);

      const totalBytes = fs.statSync(w.outPath).size;
      summaries.push({
        version: w.version,
        codec: w.codec,
        shBands: w.bands,
        name: w.seqName,
        fps,
        modelFps,
        alignedUp: Boolean(transform),
        frameCount: w.frameMeta.length,
        minSourceFrame: w.frameMeta[0].sourceFrame,
        maxSourceFrame: w.frameMeta[w.frameMeta.length - 1].sourceFrame,
        minPoints: w.minPoints,
        avgPoints: Math.round(w.totalPoints / w.frameMeta.length),
        maxPoints: w.maxPoints,
        totalBytes,
        totalMiB: +(totalBytes / 1048576).toFixed(2),
        output: w.outPath,
      });
    }

    console.log(JSON.stringify({ elapsedSec: +((Date.now() - tStart) / 1000).toFixed(2), outputs: summaries }, null, 2));
    return summaries;
  } finally {
    if (packFd !== null) fs.closeSync(packFd);
    for (const w of writers) {
      if (w.fd !== null) {
        try { fs.closeSync(w.fd); } catch {}
      }
      if (fs.existsSync(w.tmpPath)) {
        try { fs.unlinkSync(w.tmpPath); } catch {}
      }
    }
  }
}

function main() {
  const args = process.argv.slice(2);
  let inputDir = null;
  let outDir = null;
  let singleOutputPath = null;
  let formatVersion = 4;
  let fps = null;
  let modelFps = null;
  let minAlpha = 1 / 255;
  let shBandsList = null;
  let name = null;
  let onlySegment = null;
  let maxSegments = null;
  let sh1Clusters = 8192;
  let sh3Clusters = 16384;
  let alignMode = 'auto';

  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '-o' || a === '--out-dir') outDir = args[++i];
    else if (a === '--output') singleOutputPath = args[++i];
    else if (a === '--format') {
      const f = String(args[++i]).toLowerCase();
      formatVersion = (f === 'v2' || f === '2' || f === 'sog') ? 2 : (f === 'v4' || f === '4' || f === '4dv') ? 4 : NaN;
    }
    else if (a === '--fps') fps = Number(args[++i]);
    else if (a === '--model-fps') modelFps = Number(args[++i]);
    else if (a === '--min-alpha') minAlpha = Number(args[++i]);
    else if (a === '--sh' || a === '--sh-bands') {
      shBandsList = args[++i].split(',').map(s => s.trim() === '' ? NaN : Number(s));
    }
    else if (a === '--name') name = args[++i];
    else if (a === '--segment') onlySegment = Number(args[++i]);
    else if (a === '--max-segments') maxSegments = Number(args[++i]);
    else if (a === '--sh1-clusters') sh1Clusters = Number(args[++i]);
    else if (a === '--sh3-clusters') sh3Clusters = Number(args[++i]);
    else if (a === '--align') alignMode = 'force';
    else if (a === '--no-align') alignMode = 'off';
    else if (!inputDir && !a.startsWith('-')) inputDir = a;
    else throw new Error(`Unexpected argument: ${a}`);
  }

  if (!inputDir || !(formatVersion === 2 || formatVersion === 4) || (shBandsList && !shBandsList.length)) {
    console.error(
      'Usage: node tools/converters/pack-pcgpack-gsseq.cjs <pcgpack_or_pcg_dir> [-o <out_dir>] [--output <out.gsseq>] ' +
      '[--format v4|v2] [--sh 0,3] [--fps 25] [--model-fps 30] [--min-alpha 0.00392] [--name <base_name>] ' +
      '[--align|--no-align] [--segment N] [--max-segments N]'
    );
    process.exit(2);
  }

  const resolvedIn = path.resolve(inputDir);
  const resolvedOutDir = path.resolve(outDir || path.dirname(resolvedIn));
  if (singleOutputPath && shBandsList && shBandsList.length > 1) {
    throw new Error('--output can only be used with a single --sh band');
  }
  packPcgPackSequence(resolvedIn, resolvedOutDir, {
    formatVersion,
    fps,
    modelFps,
    minAlpha,
    shBandsList,
    name,
    onlySegment,
    maxSegments,
    sh1Clusters,
    sh3Clusters,
    alignMode,
    singleOutputPath: singleOutputPath ? path.resolve(singleOutputPath) : null,
  });
}

if (require.main === module) main();

module.exports = {
  parseNpyFloat,
  decodeFtc1Buffer,
  decodePcaCodes,
  reconstructPcaPqSh,
  evalShBasis,
  mat3ToQuat,
  buildSceneTransform,
  rotateShNInPlace,
  parsePcg1Buffer,
  loadPcgPackSegment,
  loadStandalonePcgSegment,
  discoverStandalonePcgPlan,
  evaluateSegmentFrame,
  packPcgPackSequence,
};

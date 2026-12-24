#!/usr/bin/env node
'use strict';

/**
 * Bake LatinSolo-Person4D v1 (.gs4d) sequences (107-parameter two-scale orthogonal
 * temporal pulse 4DGS + SH3) into random-access .gsseq v2 containers
 * (codec: "sog-quantized") at SH0, SH1, and/or SH3 in a single pass.
 *
 * Pure Node.js, zero external dependencies, exact math parity with render_gs4d.py.
 */

const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const { pruneToBudget, compactEvaluatedFrame } = require('./prune-gaussians.cjs');

const GSEQ_MAGIC = Buffer.from('GSEQ', 'ascii');
const SOG2_MAGIC = 0x32474F53; // 'SOG2' little-endian
const SH_C0 = 0.28209479177387814;
const SQRT_PI_OVER_2 = Math.sqrt(Math.PI / 2);
const INV_SQRT2 = Math.SQRT1_2;
const SQRT_E = Math.sqrt(Math.E);
const HALF_SQRT_E = 0.5 * SQRT_E;
const LOG_025 = Math.log(0.25);
const LOG_8 = Math.log(8.0);
const SH_BAND_COEFFS = [0, 3, 8, 15];

function align8(v) {
  const rem = v % 8;
  return rem === 0 ? v : v + (8 - rem);
}

function clamp(x, lo, hi) {
  return x < lo ? lo : (x > hi ? hi : x);
}

function sigmoid(x) {
  if (x >= 0) return 1 / (1 + Math.exp(-x));
  const e = Math.exp(x);
  return e / (1 + e);
}

function logTransform(x) {
  return x >= 0 ? Math.log1p(x) : -Math.log1p(-x);
}

// Abramowitz & Stegun 7.1.26 (|error| < 1.5e-7, exceeds float32 precision).
function erf(x) {
  const sign = x < 0 ? -1 : 1;
  const ax = Math.abs(x);
  const t = 1 / (1 + 0.3275911 * ax);
  const poly = (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t;
  return sign * (1 - poly * Math.exp(-ax * ax));
}

function gs4dMass(center, sigma, stop) {
  const inv = INV_SQRT2 / sigma;
  return sigma * SQRT_PI_OVER_2 * (erf((stop - center) * inv) - erf(-center * inv));
}

function gs4dMoments(center, sigma, stop, ref) {
  const inv = INV_SQRT2 / sigma;
  const end = stop - center;
  const begin = -center;
  const mass = sigma * SQRT_PI_OVER_2 * (erf(end * inv) - erf(begin * inv));
  const right = Math.exp(-0.5 * (end / sigma) * (end / sigma));
  const left = Math.exp(-0.5 * (begin / sigma) * (begin / sigma));
  const m1 = (center - ref) * mass - sigma * sigma * (right - left);
  return [mass, m1];
}

/**
 * Zero-copy ZIP entry index for uncompressed or deflate .gs4d files.
 * Reads directly from an open fd without loading the full archive unless needed.
 */
function indexZipFile(filePath) {
  const stat = fs.statSync(filePath);
  const fileSize = stat.size;
  const fd = fs.openSync(filePath, 'r');
  try {
    const tailLen = Math.min(fileSize, 65557);
    const tail = Buffer.allocUnsafe(tailLen);
    fs.readSync(fd, tail, 0, tailLen, fileSize - tailLen);
    let eocdPos = -1;
    for (let i = tailLen - 22; i >= 0; i--) {
      if (tail.readUInt32LE(i) === 0x06054b50) {
        eocdPos = i;
        break;
      }
    }
    if (eocdPos < 0) throw new Error(`Invalid ZIP/GS4D (no EOCD): ${filePath}`);
    const entryCount = tail.readUInt16LE(eocdPos + 10);
    const cdSize = tail.readUInt32LE(eocdPos + 12);
    const cdOffset = tail.readUInt32LE(eocdPos + 16);

    if (cdOffset + cdSize > fileSize - tailLen + eocdPos) throw new Error('Invalid ZIP directory size');
    const cdBuf = Buffer.allocUnsafe(cdSize);
    fs.readSync(fd, cdBuf, 0, cdSize, cdOffset);

    const entries = new Map();
    let off = 0;
    const lhBuf = Buffer.allocUnsafe(30);
    for (let i = 0; i < entryCount; i++) {
      if (cdBuf.readUInt32LE(off) !== 0x02014b50) {
        throw new Error(`Invalid central directory header in ${filePath}`);
      }
      const method = cdBuf.readUInt16LE(off + 10);
      const compSize = cdBuf.readUInt32LE(off + 20);
      const uncompSize = cdBuf.readUInt32LE(off + 24);
      const nameLen = cdBuf.readUInt16LE(off + 28);
      const extraLen = cdBuf.readUInt16LE(off + 30);
      const commentLen = cdBuf.readUInt16LE(off + 32);
      const localOffset = cdBuf.readUInt32LE(off + 42);
      const name = cdBuf.subarray(off + 46, off + 46 + nameLen).toString('utf8');
      off += 46 + nameLen + extraLen + commentLen;

      if (localOffset + 30 > cdOffset) throw new Error('Invalid ZIP local offset');
      fs.readSync(fd, lhBuf, 0, 30, localOffset);
      if (lhBuf.readUInt32LE(0) !== 0x04034b50) {
        throw new Error(`Invalid local header for ${name} in ${filePath}`);
      }
      const lNameLen = lhBuf.readUInt16LE(26);
      const lExtraLen = lhBuf.readUInt16LE(28);
      const dataOffset = localOffset + 30 + lNameLen + lExtraLen;
      if (dataOffset + compSize > cdOffset) throw new Error(`Truncated ZIP entry: ${name}`);
      entries.set(name, { method, compSize, uncompSize, dataOffset });
    }
    return entries;
  } finally {
    fs.closeSync(fd);
  }
}

function readZipEntry(fd, entries, name) {
  const info = entries.get(name);
  if (!info) throw new Error(`Missing ZIP entry ${name}`);
  const raw = Buffer.allocUnsafe(info.compSize);
  let pos = 0;
  while (pos < info.compSize) {
    const r = fs.readSync(fd, raw, pos, info.compSize - pos, info.dataOffset + pos);
    if (r <= 0) throw new Error(`Unexpected EOF reading ${name}`);
    pos += r;
  }
  if (info.method === 0) return raw;
  if (info.method === 8) return zlib.inflateRawSync(raw);
  throw new Error(`Unsupported ZIP method ${info.method} for ${name}`);
}

function parseNpyFloat32(buf) {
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
    throw new Error(`Unsupported .npy major version ${major}`);
  }
  const hdr = buf.subarray(dataOffset - headerLen, dataOffset).toString('latin1');
  if (!hdr.includes("'<f4'")) {
    throw new Error(`Expected float32 (<f4) .npy, got: ${hdr}`);
  }
  if (hdr.includes("'fortran_order': True")) {
    throw new Error(`Expected C-order .npy, got Fortran order: ${hdr}`);
  }
  const payloadBytes = buf.length - dataOffset;
  if (payloadBytes <= 0 || payloadBytes % 4) throw new Error('Invalid float32 array length');
  const count = payloadBytes / 4;
  if ((buf.byteOffset + dataOffset) % 4 === 0) {
    return new Float32Array(buf.buffer, buf.byteOffset + dataOffset, count);
  }
  const aligned = Buffer.from(buf.subarray(dataOffset));
  return new Float32Array(aligned.buffer, aligned.byteOffset, count);
}

/**
 * Load one .gs4d GOP and precompute per-GOP orthogonal temporal pulse windows,
 * matching _GS4DFull.__init__ in render_gs4d.py identically.
 */
function loadGs4dGop(filePath, needShN) {
  const entries = indexZipFile(filePath);
  const fd = fs.openSync(filePath, 'r');
  try {
    const manifest = JSON.parse(readZipEntry(fd, entries, 'manifest.json').toString('utf8'));
    if (manifest.format !== 'LatinSolo-Person4D' || manifest.version !== 1) {
      throw new Error(`Unsupported format in ${filePath}`);
    }
    const n = manifest.points;
    if (!Number.isSafeInteger(n) || n <= 0) throw new Error('Invalid GS4D point count');
    const spec = manifest.temporal_spec;
    const duration = Number(spec.video_duration);
    const widthMin = spec.width_min != null ? Number(spec.width_min) : (1 / 300);
    const widthMax = Number(spec.width_max);
    const staticShSigma = Number(spec.static_sh_sigma);

    const loadArr = (group, key) => {
      const values = parseNpyFloat32(readZipEntry(fd, entries, `${group}/${key}.npy`));
      const width = key === 'sh_n' ? 45 : key === 'quats' ? 4 :
        /^(means|scales|sh_0|velocity_model|pos_(even|odd)(_k1)?|(scale|rot|sh_dc)_d[12])$/.test(key) ? 3 : 1;
      if (values.length !== n * width) throw new Error(`Invalid GS4D array length: ${group}/${key}`);
      return values;
    };

    const base = {
      means: loadArr('base', 'means'),
      scales: loadArr('base', 'scales'),
      quats: loadArr('base', 'quats'),
      opacities: loadArr('base', 'opacities'),
      sh_0: loadArr('base', 'sh_0'),
      times: loadArr('base', 'times'),
      durations: loadArr('base', 'durations'),
      velocity_model: loadArr('base', 'velocity_model'),
      marginal_gates: loadArr('base', 'marginal_gates'),
      sh_n: needShN ? loadArr('base', 'sh_n') : null,
    };

    const temp = {
      pos_even: loadArr('temporal', 'pos_even'),
      pos_odd: loadArr('temporal', 'pos_odd'),
      pos_logwidth: loadArr('temporal', 'pos_logwidth'),
      pos_even_k1: loadArr('temporal', 'pos_even_k1'),
      pos_odd_k1: loadArr('temporal', 'pos_odd_k1'),
      pos_logwidth_k1: loadArr('temporal', 'pos_logwidth_k1'),
      scale_center: loadArr('temporal', 'scale_center'),
      scale_logwidth: loadArr('temporal', 'scale_logwidth'),
      scale_d1: loadArr('temporal', 'scale_d1'),
      scale_d2: loadArr('temporal', 'scale_d2'),
      rot_center: loadArr('temporal', 'rot_center'),
      rot_logwidth: loadArr('temporal', 'rot_logwidth'),
      rot_d1: loadArr('temporal', 'rot_d1'),
      rot_d2: loadArr('temporal', 'rot_d2'),
      op_center: loadArr('temporal', 'op_center'),
      op_logwidth: loadArr('temporal', 'op_logwidth'),
      op_d1: loadArr('temporal', 'op_d1'),
      op_d2: loadArr('temporal', 'op_d2'),
      sh_center: loadArr('temporal', 'sh_center'),
      sh_logwidth: loadArr('temporal', 'sh_logwidth'),
      sh_dc_d1: loadArr('temporal', 'sh_dc_d1'),
      sh_dc_d2: loadArr('temporal', 'sh_dc_d2'),
    };

    // Precompute per-Gaussian derived scalars and orthogonal window means
    const gate = new Float32Array(n);
    const mask = new Float32Array(n);
    const ts = new Float32Array(n);
    const posW0 = new Float32Array(n);
    const posW1 = new Float32Array(n);

    const makeWin = () => ({
      w: new Float32Array(n),
      oddMean: new Float32Array(n),
      evenMean: new Float32Array(n),
    });
    const winOp = makeWin();
    const winScale = makeWin();
    const winRot = makeWin();
    const winSh = makeWin();

    const winDefs = [
      { out: winOp, center: temp.op_center, lw: temp.op_logwidth, isSh: false },
      { out: winScale, center: temp.scale_center, lw: temp.scale_logwidth, isSh: false },
      { out: winRot, center: temp.rot_center, lw: temp.rot_logwidth, isSh: false },
      { out: winSh, center: temp.sh_center, lw: temp.sh_logwidth, isSh: true },
    ];

    for (let i = 0; i < n; i++) {
      const g = sigmoid(20 * base.marginal_gates[i]);
      const m = 1 - g;
      const tsi = Math.exp(base.durations[i]);
      const sigma = clamp(tsi, 1e-6, 50.0);
      const sigmaSh = g * staticShSigma + m * (2.0 * sigma);
      const tau = base.times[i];

      gate[i] = g;
      mask[i] = m;
      ts[i] = tsi;

      posW0[i] = clamp(Math.exp(clamp(temp.pos_logwidth[i], LOG_025, LOG_8)) * sigma, widthMin, widthMax);
      posW1[i] = clamp(Math.exp(clamp(temp.pos_logwidth_k1[i], LOG_025, LOG_8)) * sigma, widthMin, widthMax);

      const denom = Math.max(1e-12, g * duration + m * gs4dMass(tau, sigma, duration));
      const sigma2 = sigma * sigma;

      for (let wi = 0; wi < 4; wi++) {
        const def = winDefs[wi];
        const refSigma = def.isSh ? sigmaSh : sigma;
        const w = clamp(Math.exp(clamp(def.lw[i], LOG_025, LOG_8)) * refSigma, widthMin, widthMax);
        const c = def.center[i];
        const w2 = w * w;
        const variance = w2 + sigma2;
        const cs = (c * sigma2 + tau * w2) / variance;
        const ws = (w * sigma) / Math.sqrt(variance);
        const diff = c - tau;
        const overlap = Math.exp(-0.5 * (diff * diff) / variance);
        const [m0, m1] = gs4dMoments(c, w, duration, c);
        const [n0, n1] = gs4dMoments(cs, ws, duration, c);
        const even = clamp((g * m0 + m * overlap * n0) / denom, 0.0, 1.0);
        const num = g * m1 + m * overlap * n1;
        const odd = clamp((SQRT_E * num) / (w * denom), -1.0, 1.0);

        def.out.w[i] = w;
        def.out.oddMean[i] = odd;
        def.out.evenMean[i] = even;
      }
    }

    return {
      manifest,
      points: n,
      duration,
      base,
      temp,
      gate,
      mask,
      ts,
      posW0,
      posW1,
      winOp,
      winScale,
      winRot,
      winSh,
    };
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * Evaluate one timestamp t (local seconds in [0, duration]) for a loaded GS4D GOP.
 * Filters to active points (alpha >= minAlpha) and returns compact arrays.
 */
function evaluateGs4dAt(gop, t, minAlpha, scratch) {
  const n = gop.points;
  const { base, temp, gate, mask, ts, posW0, posW1, winOp, winScale, winRot, winSh } = gop;
  const { means, velocity_model: vel, scales, quats, opacities, sh_0, times } = base;

  if (!scratch.idx || scratch.idx.length < n) {
    scratch.idx = new Uint32Array(n);
    scratch.pos = new Float32Array(n * 3);
    scratch.logScale = new Float32Array(n * 3);
    scratch.quat = new Float32Array(n * 4);
    scratch.rgb = new Float32Array(n * 3);
    scratch.alpha = new Float32Array(n);
  }
  const outIdx = scratch.idx;
  const outPos = scratch.pos;
  const outScale = scratch.logScale;
  const outQuat = scratch.quat;
  const outRgb = scratch.rgb;
  const outAlpha = scratch.alpha;

  let kept = 0;

  for (let i = 0; i < n; i++) {
    const dt = t - times[i];
    const g = gate[i];
    const m = mask[i];
    const u = dt / ts[i];
    const visibility = g + m * Math.exp(-0.5 * u * u);
    // Quick upper-bound reject: sigmoid(...) <= 1, so alpha <= visibility.
    if (visibility < minAlpha) continue;

    // Opacity pulse
    const zOp = (t - temp.op_center[i]) / winOp.w[i];
    const bellOp = Math.exp(-0.5 * zOp * zOp);
    const oddOp = SQRT_E * zOp * bellOp - winOp.oddMean[i];
    const evenOp = bellOp - winOp.evenMean[i];
    const dOp = m * (temp.op_d1[i] * oddOp + temp.op_d2[i] * evenOp);
    const alpha = sigmoid(opacities[i] + dOp) * visibility;
    if (!(alpha >= minAlpha)) continue;

    const p3 = i * 3;
    const p4 = i * 4;

    // Position: linear + two-scale even/odd pulses
    const w0 = posW0[i];
    const z0 = dt / w0;
    const b0 = Math.exp(-0.5 * z0 * z0);
    const e0 = z0 * z0 * b0;
    const a0 = z0 - 1.0, c0 = z0 + 1.0;
    const o0 = 3.0 * (HALF_SQRT_E * (Math.exp(-0.5 * a0 * a0) - Math.exp(-0.5 * c0 * c0)) - z0 * b0);
    const wm0 = w0 * m;

    const w1 = posW1[i];
    const z1 = dt / w1;
    const b1 = Math.exp(-0.5 * z1 * z1);
    const e1 = z1 * z1 * b1;
    const a1 = z1 - 1.0, c1 = z1 + 1.0;
    const o1 = 3.0 * (HALF_SQRT_E * (Math.exp(-0.5 * a1 * a1) - Math.exp(-0.5 * c1 * c1)) - z1 * b1);
    const wm1 = w1 * m;

    const px = means[p3] + dt * vel[p3]
      + wm0 * (e0 * temp.pos_even[p3] + o0 * temp.pos_odd[p3])
      + wm1 * (e1 * temp.pos_even_k1[p3] + o1 * temp.pos_odd_k1[p3]);
    const py = means[p3 + 1] + dt * vel[p3 + 1]
      + wm0 * (e0 * temp.pos_even[p3 + 1] + o0 * temp.pos_odd[p3 + 1])
      + wm1 * (e1 * temp.pos_even_k1[p3 + 1] + o1 * temp.pos_odd_k1[p3 + 1]);
    const pz = means[p3 + 2] + dt * vel[p3 + 2]
      + wm0 * (e0 * temp.pos_even[p3 + 2] + o0 * temp.pos_odd[p3 + 2])
      + wm1 * (e1 * temp.pos_even_k1[p3 + 2] + o1 * temp.pos_odd_k1[p3 + 2]);
    if (!Number.isFinite(px + py + pz)) continue;

    // Scale pulse (log-space)
    const zSc = (t - temp.scale_center[i]) / winScale.w[i];
    const bSc = Math.exp(-0.5 * zSc * zSc);
    const oSc = SQRT_E * zSc * bSc - winScale.oddMean[i];
    const eSc = bSc - winScale.evenMean[i];
    const sx = scales[p3] + m * (temp.scale_d1[p3] * oSc + temp.scale_d2[p3] * eSc);
    const sy = scales[p3 + 1] + m * (temp.scale_d1[p3 + 1] * oSc + temp.scale_d2[p3 + 1] * eSc);
    const sz = scales[p3 + 2] + m * (temp.scale_d1[p3 + 2] * oSc + temp.scale_d2[p3 + 2] * eSc);

    // Rotation pulse: q_base * exp(dr / 2), scalar-first (w, x, y, z)
    const zR = (t - temp.rot_center[i]) / winRot.w[i];
    const bR = Math.exp(-0.5 * zR * zR);
    const oR = SQRT_E * zR * bR - winRot.oddMean[i];
    const eR = bR - winRot.evenMean[i];
    const rx = m * (temp.rot_d1[p3] * oR + temp.rot_d2[p3] * eR);
    const ry = m * (temp.rot_d1[p3 + 1] * oR + temp.rot_d2[p3 + 1] * eR);
    const rz = m * (temp.rot_d1[p3 + 2] * oR + temp.rot_d2[p3 + 2] * eR);
    const half = 0.5 * Math.sqrt(rx * rx + ry * ry + rz * rz + 1e-16);
    const sincHalf = 0.5 * Math.sin(half) / half;
    const bw = Math.cos(half);
    const bx = rx * sincHalf, by = ry * sincHalf, bz = rz * sincHalf;
    const aw = quats[p4], ax = quats[p4 + 1], ay = quats[p4 + 2], az = quats[p4 + 3];
    let qw = aw * bw - (ax * bx + ay * by + az * bz);
    let qx = aw * bx + bw * ax + (ay * bz - az * by);
    let qy = aw * by + bw * ay + (az * bx - ax * bz);
    let qz = aw * bz + bw * az + (ax * by - ay * bx);
    const qNorm = Math.hypot(qw, qx, qy, qz);
    if (qNorm > 1e-12) {
      const invQ = 1 / qNorm;
      qw *= invQ; qx *= invQ; qy *= invQ; qz *= invQ;
    } else {
      qw = 1; qx = 0; qy = 0; qz = 0;
    }

    // SH DC pulse (NOTE: render_gs4d.py does NOT multiply sh delta by mask!)
    const zSh = (t - temp.sh_center[i]) / winSh.w[i];
    const bSh = Math.exp(-0.5 * zSh * zSh);
    const oSh = SQRT_E * zSh * bSh - winSh.oddMean[i];
    const eSh = bSh - winSh.evenMean[i];
    const dc0 = sh_0[p3] + temp.sh_dc_d1[p3] * oSh + temp.sh_dc_d2[p3] * eSh;
    const dc1 = sh_0[p3 + 1] + temp.sh_dc_d1[p3 + 1] * oSh + temp.sh_dc_d2[p3 + 1] * eSh;
    const dc2 = sh_0[p3 + 2] + temp.sh_dc_d1[p3 + 2] * oSh + temp.sh_dc_d2[p3 + 2] * eSh;

    const k3 = kept * 3;
    const k4 = kept * 4;
    outIdx[kept] = i;
    outPos[k3] = px; outPos[k3 + 1] = py; outPos[k3 + 2] = pz;
    outScale[k3] = sx; outScale[k3 + 1] = sy; outScale[k3 + 2] = sz;
    outQuat[k4] = qw; outQuat[k4 + 1] = qx; outQuat[k4 + 2] = qy; outQuat[k4 + 3] = qz;
    outRgb[k3] = 0.5 + SH_C0 * dc0;
    outRgb[k3 + 1] = 0.5 + SH_C0 * dc1;
    outRgb[k3 + 2] = 0.5 + SH_C0 * dc2;
    outAlpha[kept] = alpha;
    kept++;
  }

  return {
    count: kept,
    srcIdx: outIdx,
    pos: outPos,
    logScale: outScale,
    quat: outQuat,
    rgb: outRgb,
    alpha: outAlpha,
  };
}

/**
 * Variance-priority bisecting 2-means vector quantizer for GOP-constant sh_n.
 * Extracts the first `dim` floats (`9` for SH1, `45` for SH3) of every Gaussian's
 * 45-float sh_n vector, clusters into `targetK` centroids, and packs the SOG2
 * centroid table + 256-entry scalar codebook LUT.
 */
function buildGopShCodebook(shNFull, n, shBands, targetK) {
  const shCoeffs = SH_BAND_COEFFS[shBands];
  const dim = shCoeffs * 3; // 9 (SH1) or 45 (SH3)
  const shStride = Math.ceil(dim / 4); // 3 (SH1) or 12 (SH3)
  const rowBytes = shStride * 4;
  const K = Math.min(targetK, n, 65535);

  // Extract contiguous N x dim view (zero-copy when dim === 45!)
  let data;
  if (dim === 45) {
    data = shNFull;
  } else {
    data = new Float32Array(n * dim);
    for (let i = 0; i < n; i++) {
      const s = i * 45;
      const d = i * dim;
      for (let j = 0; j < dim; j++) data[d + j] = shNFull[s + j];
    }
  }

  const order = new Int32Array(n);
  for (let i = 0; i < n; i++) order[i] = i;

  // Binary max-heap ordered by cluster SSE
  const heap = [];
  const heapPush = node => {
    heap.push(node);
    let idx = heap.length - 1;
    while (idx > 0) {
      const parent = (idx - 1) >> 1;
      if (heap[parent].sse >= heap[idx].sse) break;
      const tmp = heap[parent]; heap[parent] = heap[idx]; heap[idx] = tmp;
      idx = parent;
    }
  };
  const heapPop = () => {
    const top = heap[0];
    const last = heap.pop();
    if (heap.length > 0) {
      heap[0] = last;
      let idx = 0;
      const len = heap.length;
      while (true) {
        let best = idx;
        const l = (idx << 1) + 1;
        const r = l + 1;
        if (l < len && heap[l].sse > heap[best].sse) best = l;
        if (r < len && heap[r].sse > heap[best].sse) best = r;
        if (best === idx) break;
        const tmp = heap[idx]; heap[idx] = heap[best]; heap[best] = tmp;
        idx = best;
      }
    }
    return top;
  };

  const computeLeaf = (start, end) => {
    const cnt = end - start;
    const mean = new Float32Array(dim);
    const inv = 1 / cnt;
    for (let i = start; i < end; i++) {
      const base = order[i] * dim;
      for (let d = 0; d < dim; d++) mean[d] += data[base + d];
    }
    for (let d = 0; d < dim; d++) mean[d] *= inv;
    let sse = 0;
    for (let i = start; i < end; i++) {
      const base = order[i] * dim;
      let dist = 0;
      for (let d = 0; d < dim; d++) {
        const diff = data[base + d] - mean[d];
        dist += diff * diff;
      }
      sse += dist;
    }
    return { start, end, mean, sse: cnt > 1 ? sse : 0 };
  };

  const c0 = new Float64Array(dim);
  const c1 = new Float64Array(dim);
  const sum0 = new Float64Array(dim);
  const sum1 = new Float64Array(dim);

  const rootLeaf = computeLeaf(0, n);
  const initialSse = rootLeaf.sse;
  heapPush(rootLeaf);

  while (heap.length < K) {
    const leaf = heapPop();
    const { start, end, mean, sse } = leaf;
    const cnt = end - start;
    if (cnt <= 1 || !(sse > 1e-12)) {
      heapPush(leaf);
      break;
    }

    // 1. Deterministic farthest-pair seed initialization (aligns with principal spread)
    let farA = order[start];
    let bestD = -1;
    for (let i = start; i < end; i++) {
      const pi = order[i];
      const base = pi * dim;
      let dist = 0;
      for (let d = 0; d < dim; d++) {
        const diff = data[base + d] - mean[d];
        dist += diff * diff;
      }
      if (dist > bestD) { bestD = dist; farA = pi; }
    }
    const baseA = farA * dim;
    for (let d = 0; d < dim; d++) c0[d] = data[baseA + d];

    let farB = order[start];
    bestD = -1;
    for (let i = start; i < end; i++) {
      const pi = order[i];
      const base = pi * dim;
      let dist = 0;
      for (let d = 0; d < dim; d++) {
        const diff = data[base + d] - c0[d];
        dist += diff * diff;
      }
      if (dist > bestD) { bestD = dist; farB = pi; }
    }
    const baseB = farB * dim;
    for (let d = 0; d < dim; d++) c1[d] = data[baseB + d];

    // 2. Two iterations of in-place 2-means partitioning
    let mid = start;
    const iters = cnt > 4 ? 2 : 1;
    for (let it = 0; it < iters; it++) {
      sum0.fill(0);
      sum1.fill(0);
      let left = start;
      let right = end - 1;
      while (left <= right) {
        const pi = order[left];
        const base = pi * dim;
        let d0 = 0, d1 = 0;
        for (let d = 0; d < dim; d++) {
          const v = data[base + d];
          const e0 = v - c0[d];
          const e1 = v - c1[d];
          d0 += e0 * e0;
          d1 += e1 * e1;
        }
        if (d0 <= d1) {
          for (let d = 0; d < dim; d++) sum0[d] += data[base + d];
          left++;
        } else {
          order[left] = order[right];
          order[right] = pi;
          for (let d = 0; d < dim; d++) sum1[d] += data[base + d];
          right--;
        }
      }
      mid = left;
      const n0 = mid - start;
      const n1 = end - mid;
      if (n0 === 0 || n1 === 0) break;
      const inv0 = 1 / n0;
      const inv1 = 1 / n1;
      for (let d = 0; d < dim; d++) {
        c0[d] = sum0[d] * inv0;
        c1[d] = sum1[d] * inv1;
      }
    }

    if (mid <= start || mid >= end) {
      // Degenerate identical vectors: split in half with zero SSE so it won't re-split.
      mid = (start + end) >> 1;
      heapPush({ start, end: mid, mean, sse: 0 });
      heapPush({ start: mid, end, mean: new Float32Array(mean), sse: 0 });
    } else {
      heapPush(computeLeaf(start, mid));
      heapPush(computeLeaf(mid, end));
    }
  }

  const shNCount = heap.length;
  const labels = new Uint16Array(n);
  let finalSse = 0;
  let minVal = Infinity;
  let maxVal = -Infinity;

  for (let cid = 0; cid < shNCount; cid++) {
    const leaf = heap[cid];
    finalSse += leaf.sse;
    for (let i = leaf.start; i < leaf.end; i++) {
      labels[order[i]] = cid;
    }
    const mean = leaf.mean;
    for (let d = 0; d < dim; d++) {
      const v = mean[d];
      if (v < minVal) minVal = v;
      if (v > maxVal) maxVal = v;
    }
  }

  if (!(maxVal > minVal)) {
    minVal = -0.01;
    maxVal = 0.01;
  }

  // 256-entry scalar LUT for lut.b
  const scalarLut = new Float32Array(256);
  const step = (maxVal - minVal) / 255;
  for (let i = 0; i < 256; i++) {
    scalarLut[i] = minVal + step * i;
  }
  const invSpan = 255 / (maxVal - minVal);

  // Pack centroids into SOG2 shNCentroids layout: shNCount * (shStride * 4) bytes
  const centroidsBuf = Buffer.alloc(shNCount * rowBytes); // zero-initialized padding
  for (let cid = 0; cid < shNCount; cid++) {
    const mean = heap[cid].mean;
    const dstBase = cid * rowBytes;
    for (let d = 0; d < dim; d++) {
      let q = Math.round((mean[d] - minVal) * invSpan);
      if (q < 0) q = 0; else if (q > 255) q = 255;
      centroidsBuf[dstBase + d] = q;
    }
  }

  const rmsErr = Math.sqrt(finalSse / (n * dim));
  const srcRms = Math.sqrt(initialSse / (n * dim));
  return {
    shBands,
    shNCount,
    shStride,
    labels,
    scalarLut,
    centroidsBuf,
    rmsErr,
    srcRms,
  };
}

/**
 * Pack one evaluated frame into a SOG2 binary buffer for a specific SH band configuration.
 * `shPack` is null for SH0, or the object returned by `buildGopShCodebook` for SH1/SH3.
 */
function packFrameToSog2(evalFrame, shPack) {
  const { count, srcIdx, pos, logScale, quat, rgb, alpha } = evalFrame;
  if (count <= 0) throw new Error('Frame evaluated to 0 active Gaussians');

  const shBands = shPack ? shPack.shBands : 0;
  const shNCount = shPack ? shPack.shNCount : 0;
  const shBytes = shPack ? shPack.centroidsBuf.length : 0;

  // Pass 1: log-position, scale, and RGB bounds
  let minVx = Infinity, minVy = Infinity, minVz = Infinity;
  let maxVx = -Infinity, maxVy = -Infinity, maxVz = -Infinity;
  let minLogS = Infinity, maxLogS = -Infinity;
  let minRgb = Infinity, maxRgb = -Infinity;

  const logPos = new Float32Array(count * 3);
  for (let k = 0; k < count; k++) {
    const k3 = k * 3;
    const vx = logTransform(pos[k3]);
    const vy = logTransform(pos[k3 + 1]);
    const vz = logTransform(pos[k3 + 2]);
    logPos[k3] = vx; logPos[k3 + 1] = vy; logPos[k3 + 2] = vz;
    if (vx < minVx) minVx = vx;
    if (vx > maxVx) maxVx = vx;
    if (vy < minVy) minVy = vy;
    if (vy > maxVy) maxVy = vy;
    if (vz < minVz) minVz = vz;
    if (vz > maxVz) maxVz = vz;

    for (let c = 0; c < 3; c++) {
      const s = logScale[k3 + c];
      if (s < minLogS) minLogS = s;
      if (s > maxLogS) maxLogS = s;
      // For SH0 there is no higher-order SH term added, so clamping >= 0 gives finer LUT resolution.
      // For SH1/SH3 we MUST keep negative DC values so cc.rgb + shadingSog(...) stays exact!
      let rv = rgb[k3 + c];
      if (shBands === 0 && rv < 0) rv = 0;
      if (rv < minRgb) minRgb = rv;
      if (rv > maxRgb) maxRgb = rv;
    }
  }

  if (!(maxVx > minVx)) maxVx = minVx + 1e-6;
  if (!(maxVy > minVy)) maxVy = minVy + 1e-6;
  if (!(maxVz > minVz)) maxVz = minVz + 1e-6;

  const scaleLo = Math.max(-12.0, minLogS);
  const scaleHi = Math.max(scaleLo + 1e-6, maxLogS);
  const rgbLo = shBands === 0 ? Math.max(0.0, minRgb) : Math.max(-0.5, minRgb);
  const rgbHi = Math.max(rgbLo + 1e-6, Math.min(2.0, maxRgb));

  const totalBytes = 48 + 4096 + count * 20 + shBytes;
  const buf = Buffer.allocUnsafe(totalBytes);
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);

  // 48-byte SOG2 header
  view.setUint32(0, SOG2_MAGIC, true);
  view.setUint32(4, count, true);
  view.setUint32(8, shNCount, true);
  view.setUint8(12, shBands);
  view.setUint8(13, 1); // quatEncoding = 1 (drop-largest 3x8 + 252+m)
  view.setUint8(14, 0); // flags = 0 (classic rasterization, matching render_gs4d.py eps2d=0.30)
  view.setUint8(15, 0);
  view.setFloat32(16, minVx, true);
  view.setFloat32(20, minVy, true);
  view.setFloat32(24, minVz, true);
  view.setFloat32(28, maxVx, true);
  view.setFloat32(32, maxVy, true);
  view.setFloat32(36, maxVz, true);
  view.setUint32(40, 0, true);
  view.setUint32(44, 0, true);

  // 4096-byte LUT (256 x 4 float32: r=exp(scale), g=rgb, b=shN, a=alpha)
  const lut = new Float32Array(buf.buffer, buf.byteOffset + 48, 256 * 4);
  const scaleStep = (scaleHi - scaleLo) / 255;
  const rgbStep = (rgbHi - rgbLo) / 255;
  const shLut = shPack ? shPack.scalarLut : null;
  for (let i = 0; i < 256; i++) {
    const o = i * 4;
    lut[o] = Math.exp(scaleLo + scaleStep * i);
    lut[o + 1] = rgbLo + rgbStep * i;
    lut[o + 2] = shLut ? shLut[i] : 0;
    lut[o + 3] = i / 255;
  }

  let off = 48 + 4096;
  const meansLabel = new Uint16Array(buf.buffer, buf.byteOffset + off, count * 4);
  off += count * 8;
  const quatMeta = new Uint8Array(buf.buffer, buf.byteOffset + off, count * 4);
  off += count * 4;
  const scaleOut = new Uint8Array(buf.buffer, buf.byteOffset + off, count * 4);
  off += count * 4;
  const sh0Out = new Uint8Array(buf.buffer, buf.byteOffset + off, count * 4);
  off += count * 4;

  const invSpanX = 65535 / (maxVx - minVx);
  const invSpanY = 65535 / (maxVy - minVy);
  const invSpanZ = 65535 / (maxVz - minVz);
  const invScaleSpan = 255 / (scaleHi - scaleLo);
  const invRgbSpan = 255 / (rgbHi - rgbLo);
  const shLabels = shPack ? shPack.labels : null;

  for (let k = 0; k < count; k++) {
    const k3 = k * 3;
    const k4 = k * 4;

    // 1. Means (16-bit log-space) + shN label
    let qx = Math.round((logPos[k3] - minVx) * invSpanX);
    let qy = Math.round((logPos[k3 + 1] - minVy) * invSpanY);
    let qz = Math.round((logPos[k3 + 2] - minVz) * invSpanZ);
    if (qx < 0) qx = 0; else if (qx > 65535) qx = 65535;
    if (qy < 0) qy = 0; else if (qy > 65535) qy = 65535;
    if (qz < 0) qz = 0; else if (qz > 65535) qz = 65535;
    meansLabel[k4] = qx;
    meansLabel[k4 + 1] = qy;
    meansLabel[k4 + 2] = qz;
    meansLabel[k4 + 3] = shLabels ? shLabels[srcIdx[k]] : 0;

    // 2. Quaternion drop-largest 3x8 + 252+largest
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
    let c0 = Math.round((s0 * INV_SQRT2 + 0.5) * 255);
    let c1 = Math.round((s1 * INV_SQRT2 + 0.5) * 255);
    let c2 = Math.round((s2 * INV_SQRT2 + 0.5) * 255);
    if (c0 < 0) c0 = 0; else if (c0 > 255) c0 = 255;
    if (c1 < 0) c1 = 0; else if (c1 > 255) c1 = 255;
    if (c2 < 0) c2 = 0; else if (c2 > 255) c2 = 255;
    quatMeta[k4] = c0;
    quatMeta[k4 + 1] = c1;
    quatMeta[k4 + 2] = c2;
    quatMeta[k4 + 3] = 252 + largest;

    // 3. Scale
    for (let ch = 0; ch < 3; ch++) {
      let s = Math.round((logScale[k3 + ch] - scaleLo) * invScaleSpan);
      if (s < 0) s = 0; else if (s > 255) s = 255;
      scaleOut[k4 + ch] = s;
    }
    scaleOut[k4 + 3] = 0;

    // 4. SH0 RGB + Alpha
    for (let ch = 0; ch < 3; ch++) {
      let rv = rgb[k3 + ch];
      if (shBands === 0 && rv < 0) rv = 0;
      let ci = Math.round((rv - rgbLo) * invRgbSpan);
      if (ci < 0) ci = 0; else if (ci > 255) ci = 255;
      sh0Out[k4 + ch] = ci;
    }
    let a = Math.round(alpha[k] * 255);
    if (a < 1) a = 1; else if (a > 255) a = 255;
    sh0Out[k4 + 3] = a;
  }

  if (shPack) {
    shPack.centroidsBuf.copy(buf, off);
  }

  return buf;
}

function discoverGs4dGops(inputDir) {
  const entries = fs.readdirSync(inputDir, { withFileTypes: true });
  const gops = [];
  for (const e of entries) {
    if (!e.isFile() || !e.name.toLowerCase().endsWith('.gs4d')) continue;
    const full = path.join(inputDir, e.name);
    const zipIdx = indexZipFile(full);
    const fd = fs.openSync(full, 'r');
    let manifest;
    try {
      manifest = JSON.parse(readZipEntry(fd, zipIdx, 'manifest.json').toString('utf8'));
    } finally {
      fs.closeSync(fd);
    }
    gops.push({ gop: manifest.gop, name: e.name, filePath: full, manifest });
  }
  gops.sort((a, b) => a.gop - b.gop);
  if (!gops.length) throw new Error(`No .gs4d files found in ${inputDir}`);
  return gops;
}

// Use the manifest for both codecs, even if a file has been renamed or contains other digits.
function planGs4dSequence(inputDir, opts, shBandsList, fps, minAlpha) {
  if (!Number.isFinite(fps) || fps <= 0 || !(minAlpha >= 0 && minAlpha <= 1)) {
    throw new Error('Invalid fps or min-alpha');
  }
  if (!shBandsList.length || shBandsList.some(b => ![0, 1, 2, 3].includes(b)) ||
      new Set(shBandsList).size !== shBandsList.length || (opts.singleOutputPath && shBandsList.length !== 1)) {
    throw new Error('Expected distinct SH bands 0..3 and one output per band');
  }
  let gops = discoverGs4dGops(inputDir);
  if (opts.onlyGop != null) {
    gops = gops.filter(g => g.gop === opts.onlyGop);
    if (!gops.length) throw new Error(`GOP ${opts.onlyGop} not found`);
  } else if (opts.maxGops != null) {
    if (!Number.isSafeInteger(opts.maxGops) || opts.maxGops <= 0) throw new Error('Invalid max-gops');
    gops = gops.slice(0, opts.maxGops);
  }
  let totalFrames = 0;
  for (const g of gops) {
    const count = Math.round(g.manifest.temporal_spec?.video_duration * fps);
    if (!Number.isSafeInteger(count) || count <= 0) throw new Error(`Invalid frame count for ${g.name}`);
    totalFrames += count;
  }
  const reservedDataStart = align8(8 + totalFrames * 160 + 4096);
  if (reservedDataStart - 8 > 16 * 1048576) throw new Error('GSSEQ header exceeds player limit');
  return { gops, reservedDataStart };
}

function openGs4dOutputs(writers, version, shBandsList, baseName, outDir, singleOutputPath, reservedDataStart) {
  for (const bands of shBandsList) {
    const seqName = `${baseName}_SH${bands}`;
    const outPath = path.resolve(outDir, singleOutputPath || `${seqName}_v${version}.gsseq`);
    if (/\.gs4d$/i.test(outPath)) throw new Error('Cannot overwrite GS4D input');
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    const tmpPath = outPath + '.' + require('node:crypto').randomUUID() + '.tmp';
    const fd = fs.openSync(tmpPath, 'wx');
    writers.push({
      bands, seqName, outPath, tmpPath, fd, cursor: reservedDataStart, frameMeta: [],
      totalPoints: 0, minPoints: Infinity, maxPoints: 0, clusterRms: [],
    });
  }
}

function packGs4dSequence(inputDir, outDir, opts = {}) {
  const fps = opts.fps ?? 25;
  const minAlpha = opts.minAlpha ?? (1 / 255);
  const shBandsList = opts.shBandsList ?? [0, 1, 3];
  const baseName = (opts.name && opts.name.trim()) || path.basename(path.resolve(inputDir));
  const sh1Clusters = opts.sh1Clusters ?? 8192;
  const sh3Clusters = opts.sh3Clusters ?? 16384;

  const { gops, reservedDataStart } = planGs4dSequence(inputDir, opts, shBandsList, fps, minAlpha);
  const reservedHeaderLen = reservedDataStart - 8;
  const needShN = shBandsList.some(b => b > 0);
  const writers = [];
  const tStart = Date.now();
  const scratch = {};

  try {
    openGs4dOutputs(writers, 2, shBandsList, baseName, outDir, opts.singleOutputPath, reservedDataStart);
    for (let gi = 0; gi < gops.length; gi++) {
      const gInfo = gops[gi];
      const tGop0 = Date.now();
      const gop = loadGs4dGop(gInfo.filePath, needShN);
      const tLoadMs = Date.now() - tGop0;

      // Build GOP-shared SH codebooks (sh_n is constant across all frames in a GOP!)
      const shPacks = new Map();
      const tCluster0 = Date.now();
      for (const bands of shBandsList) {
        if (bands === 0) {
          shPacks.set(0, null);
        } else {
          const k = bands === 1 ? sh1Clusters : sh3Clusters;
          const pack = buildGopShCodebook(gop.base.sh_n, gop.points, bands, k);
          shPacks.set(bands, pack);
        }
      }
      const tClusterMs = Date.now() - tCluster0;

      const framesInGop = Math.round(gop.duration * fps);
      const srcStart = gop.manifest.source_start ?? (gInfo.gop * framesInGop);
      const srcStride = gop.manifest.source_stride ?? 1;
      const baseFps = gop.manifest.fps || 25;

      let gopPtsSum = 0;
      for (let f = 0; f < framesInGop; f++) {
        const localTime = f / fps;
        const sourceFrame = Math.round(srcStart + (localTime * baseFps) * srcStride);
        let evaluated = evaluateGs4dAt(gop, localTime, minAlpha, scratch);
        if (opts.maxPoints > 0 && evaluated.count > opts.maxPoints) {
          evaluated = compactEvaluatedFrame(evaluated, pruneToBudget({
            count: evaluated.count,
            pos: evaluated.pos,
            logScale: evaluated.logScale,
            alpha: evaluated.alpha,
            maxPoints: opts.maxPoints,
          }));
        }
        gopPtsSum += evaluated.count;

        for (const w of writers) {
          const shPack = shPacks.get(w.bands);
          const frameBuf = packFrameToSog2(evaluated, shPack);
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

      const shNotes = [];
      for (const w of writers) {
        const p = shPacks.get(w.bands);
        if (p) {
          w.clusterRms.push(p.rmsErr);
          shNotes.push(`SH${w.bands}(K=${p.shNCount},rms=${p.rmsErr.toFixed(4)}/${p.srcRms.toFixed(4)})`);
        }
      }

      const elapsed = ((Date.now() - tStart) / 1000).toFixed(1);
      console.log(
        `[GOP ${String(gInfo.gop).padStart(2, '0')} (${gi + 1}/${gops.length})] ` +
        `srcN=${gop.points.toLocaleString()} -> ${framesInGop} frames, ` +
        `avg=${Math.round(gopPtsSum / framesInGop).toLocaleString()} pts/frame ` +
        `(load=${tLoadMs}ms, cluster=${tClusterMs}ms, gop=${Date.now() - tGop0}ms, total=${elapsed}s)` +
        (shNotes.length ? ' ' + shNotes.join(' ') : '')
      );
    }

    const summaries = [];
    for (const w of writers) {
      const headerObj = {
        version: 2,
        codec: 'sog-quantized',
        compression: 'none',
        name: w.seqName,
        fps,
        frameCount: w.frameMeta.length,
        frames: w.frameMeta,
      };
      const jsonBuf = Buffer.from(JSON.stringify(headerObj), 'utf8');
      if (jsonBuf.length > reservedHeaderLen) {
        throw new Error(`Header JSON (${jsonBuf.length}) exceeded reserved space (${reservedHeaderLen})`);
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
        shBands: w.bands,
        name: w.seqName,
        fps,
        frameCount: w.frameMeta.length,
        minSourceFrame: w.frameMeta[0].sourceFrame,
        maxSourceFrame: w.frameMeta[w.frameMeta.length - 1].sourceFrame,
        minPoints: w.minPoints,
        avgPoints: Math.round(w.totalPoints / w.frameMeta.length),
        maxPoints: w.maxPoints,
        totalBytes,
        totalMiB: +(totalBytes / 1048576).toFixed(2),
        meanShRmsErr: w.clusterRms.length ? +(w.clusterRms.reduce((a, b) => a + b, 0) / w.clusterRms.length).toFixed(5) : 0,
        output: w.outPath,
      });
    }

    console.log(JSON.stringify({ elapsedSec: +((Date.now() - tStart) / 1000).toFixed(2), outputs: summaries }, null, 2));
    return summaries;
  } finally {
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
  let fps = 25;
  let minAlpha = 1 / 255;
  let shBandsList = [0, 1, 3];
  let name = null;
  let sh1Clusters = 8192;
  let sh3Clusters = 16384;
  let onlyGop = null;
  let maxGops = null;
  let maxPoints = 0;

  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '-o' || a === '--out-dir') outDir = args[++i];
    else if (a === '--output') singleOutputPath = args[++i];
    else if (a === '--fps') fps = Number(args[++i]);
    else if (a === '--min-alpha') minAlpha = Number(args[++i]);
    else if (a === '--sh' || a === '--sh-bands') {
      shBandsList = args[++i].split(',').map(s => s.trim() === '' ? NaN : Number(s));
    }
    else if (a === '--name') name = args[++i];
    else if (a === '--sh1-clusters') sh1Clusters = Number(args[++i]);
    else if (a === '--sh3-clusters') sh3Clusters = Number(args[++i]);
    else if (a === '--gop') onlyGop = Number(args[++i]);
    else if (a === '--max-gops') maxGops = Number(args[++i]);
    else if (a === '--max-points') maxPoints = Math.floor(Number(args[++i]));
    else if (!inputDir && !a.startsWith('-')) inputDir = a;
    else throw new Error(`Unexpected argument: ${a}`);
  }

  if (!inputDir || !(fps > 0) || !shBandsList.length || !Number.isFinite(maxPoints) || maxPoints < 0) {
    console.error(
      'Usage: node tools/converters/pack-gs4d-gsseq-v2.cjs <gs4d_dir> [-o <out_dir>] [--sh 0,1,3] ' +
      '[--fps 25] [--sh1-clusters 8192] [--sh3-clusters 16384] [--name <base_name>] [--max-points N] [--gop N] [--max-gops N]'
    );
    process.exit(2);
  }

  const resolvedIn = path.resolve(inputDir);
  const resolvedOutDir = path.resolve(outDir || path.dirname(resolvedIn));
  if (singleOutputPath && shBandsList.length > 1) {
    throw new Error('--output can only be used with a single --sh band');
  }
  packGs4dSequence(resolvedIn, resolvedOutDir, {
    fps,
    minAlpha,
    shBandsList,
    name,
    sh1Clusters,
    sh3Clusters,
    onlyGop,
    maxGops,
    maxPoints,
    singleOutputPath: singleOutputPath ? path.resolve(singleOutputPath) : null,
  });
}

if (require.main === module) main();
module.exports = { planGs4dSequence, openGs4dOutputs, loadGs4dGop, evaluateGs4dAt, buildGopShCodebook, packFrameToSog2, packGs4dSequence };

'use strict';

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const {
  quatScaleToCov,
  decomposeSym3x3ToQuatScale,
  projectedArea,
  opticalDepth,
  computeMassWeight,
  mergeGaussiansToBudget,
} = require('../converters/merge-gaussians.cjs');
const { cropGsseqFile } = require('../converters/crop-gsseq.cjs');
const v4 = require('../converters/pack-gs4d-gsseq-v4.cjs');
const worker = require('../../ar/ply-sequence-worker.js');

const ROOT = path.resolve(__dirname, '../..');

function quatToMat3(w, x, y, z) {
  const xx = x * x, yy = y * y, zz = z * z;
  const xy = x * y, xz = x * z, yz = y * z;
  const wx = w * x, wy = w * y, wz = w * z;
  return [
    [1 - 2 * (yy + zz), 2 * (xy - wz), 2 * (xz + wy)],
    [2 * (xy + wz), 1 - 2 * (xx + zz), 2 * (yz - wx)],
    [2 * (xz - wy), 2 * (yz + wx), 1 - 2 * (xx + yy)],
  ];
}

function det3(R) {
  return (
    R[0][0] * (R[1][1] * R[2][2] - R[1][2] * R[2][1]) -
    R[0][1] * (R[1][0] * R[2][2] - R[1][2] * R[2][0]) +
    R[0][2] * (R[1][0] * R[2][1] - R[1][1] * R[2][0])
  );
}

function makeNodeFile(filePath) {
  const stat = fs.statSync(filePath);
  return {
    name: path.basename(filePath),
    size: stat.size,
    slice(start = 0, end = stat.size) {
      const s = Math.max(0, start), e = Math.min(stat.size, end);
      return {
        size: Math.max(0, e - s),
        async arrayBuffer() {
          const len = Math.max(0, e - s);
          const buf = Buffer.allocUnsafe(len);
          const fd = fs.openSync(filePath, 'r');
          try { fs.readSync(fd, buf, 0, len, s); } finally { fs.closeSync(fd); }
          return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
        },
      };
    },
  };
}

function packGsseqContainer({ version, codec, fps = 25, name = 'merge-test', frames, frameBuffers }) {
  const hdrBase = { version, codec, compression: 'none', name, fps, frameCount: frames.length, frames: [] };
  const reservedDataStart = Math.ceil((8 + frames.length * 160 + 2048) / 8) * 8;
  const reservedHeaderLen = reservedDataStart - 8;
  let cursor = reservedDataStart;
  const parts = [];
  for (let i = 0; i < frameBuffers.length; i++) {
    const buf = frameBuffers[i];
    hdrBase.frames.push({
      sourceFrame: frames[i].sourceFrame,
      offset: cursor,
      byteLength: buf.length,
      points: frames[i].points,
    });
    const next = Math.ceil((cursor + buf.length) / 8) * 8;
    parts.push(buf);
    if (next > cursor + buf.length) parts.push(Buffer.alloc(next - cursor - buf.length));
    cursor = next;
  }
  const jsonBuf = Buffer.from(JSON.stringify(hdrBase), 'utf8');
  const hdrBuf = Buffer.alloc(reservedHeaderLen, 0x20);
  jsonBuf.copy(hdrBuf, 0);
  const prefix = Buffer.alloc(8);
  prefix.write('GSEQ', 0, 'ascii');
  prefix.writeUInt32LE(reservedHeaderLen, 4);
  return Buffer.concat([prefix, hdrBuf, ...parts]);
}

function buildPlyFrame(n, { shBands = 1, antialiased = true } = {}) {
  const shCoeffs = [0, 3, 8, 15][shBands];
  const rest = shCoeffs * 3;
  const fields = ['x', 'y', 'z', 'f_dc_0', 'f_dc_1', 'f_dc_2'];
  for (let k = 0; k < rest; k++) fields.push(`f_rest_${k}`);
  fields.push('opacity', 'scale_0', 'scale_1', 'scale_2', 'rot_0', 'rot_1', 'rot_2', 'rot_3');
  const lines = ['ply', 'format binary_little_endian 1.0'];
  if (antialiased) lines.push('comment antialiased 1');
  lines.push(`element vertex ${n}`, ...fields.map(f => `property float ${f}`), 'end_header', '');
  const hdr = Buffer.from(lines.join('\n'), 'ascii');
  const stride = fields.length * 4;
  const data = Buffer.alloc(n * stride);
  const opaIdx = 6 + rest;
  for (let i = 0; i < n; i++) {
    const t = i / Math.max(1, n - 1);
    const vals = new Float32Array(fields.length);
    vals[0] = -0.3 + (i % 20) * 0.03;
    vals[1] = Math.floor(i / 20) * 0.02;
    vals[2] = ((i * 7) % 10) * 0.015;
    vals[3] = 0.4 + 0.2 * t; vals[4] = -0.1; vals[5] = 0.3;
    for (let k = 0; k < rest; k++) vals[6 + k] = Math.sin(i * 0.3 + k) * 0.1;
    vals[opaIdx] = i < n * 0.1 ? -5.0 : 1.2;
    const ls = Math.log(0.008 + 0.004 * (i % 5));
    vals[opaIdx + 1] = ls; vals[opaIdx + 2] = ls * 1.05; vals[opaIdx + 3] = ls * 1.1;
    const ang = (i % 12) * 0.25;
    vals[opaIdx + 4] = Math.cos(ang); vals[opaIdx + 5] = Math.sin(ang) * 0.6;
    vals[opaIdx + 6] = Math.sin(ang) * 0.8; vals[opaIdx + 7] = 0;
    Buffer.from(vals.buffer).copy(data, i * stride);
  }
  return Buffer.concat([hdr, data]);
}

function buildSog2Frame({ count, shBands = 3, quatEncoding = 1, shNCount = 16 }) {
  const shCoeffs = [0, 3, 8, 15][shBands];
  const rawShStride = shCoeffs > 0 ? Math.ceil((shCoeffs * 3) / 4) : 0;
  const hasShN = shCoeffs > 0 && shNCount > 0;
  const totalBytes = 48 + 4096 + count * 20 + (hasShN ? shNCount * rawShStride * 4 : 0);
  const buf = Buffer.alloc(totalBytes);
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  view.setUint32(0, 0x32474F53, true);
  view.setUint32(4, count, true);
  view.setUint32(8, hasShN ? shNCount : 0, true);
  view.setUint8(12, shBands);
  view.setUint8(13, quatEncoding);
  view.setUint8(14, 2); // antialiased
  const mins = [-1.2, -1.2, -1.2];
  const maxs = [1.2, 1.2, 1.2];
  for (let k = 0; k < 3; k++) {
    view.setFloat32(16 + k * 4, mins[k], true);
    view.setFloat32(28 + k * 4, maxs[k], true);
  }
  const lut = new Float32Array(buf.buffer, buf.byteOffset + 48, 1024);
  for (let i = 0; i < 256; i++) {
    lut[i * 4 + 0] = 0.004 + (i / 255) * 0.02;
    lut[i * 4 + 1] = i / 255;
    lut[i * 4 + 2] = (i - 128) / 255;
    lut[i * 4 + 3] = i / 255;
  }
  let off = 48 + 4096;
  const meansLabel = new Uint16Array(buf.buffer, buf.byteOffset + off, count * 4); off += count * 8;
  const quatMeta = new Uint8Array(buf.buffer, buf.byteOffset + off, count * 4); off += count * 4;
  const scale = new Uint8Array(buf.buffer, buf.byteOffset + off, count * 4); off += count * 4;
  const sh0 = new Uint8Array(buf.buffer, buf.byteOffset + off, count * 4); off += count * 4;

  const encAxis = (v, k) => {
    const lv = Math.sign(v) * Math.log1p(Math.abs(v));
    return Math.max(0, Math.min(65535, Math.round(((lv - mins[k]) / (maxs[k] - mins[k])) * 65535)));
  };
  for (let i = 0; i < count; i++) {
    const p4 = i * 4;
    const x = -0.3 + (i % 25) * 0.025;
    const y = Math.floor(i / 25) * 0.025;
    const z = ((i * 5) % 10) * 0.015;
    meansLabel[p4] = encAxis(x, 0);
    meansLabel[p4 + 1] = encAxis(y, 1);
    meansLabel[p4 + 2] = encAxis(z, 2);
    meansLabel[p4 + 3] = hasShN ? (i % shNCount) : 0;
    quatMeta[p4] = 128; quatMeta[p4 + 1] = 128; quatMeta[p4 + 2] = 128;
    quatMeta[p4 + 3] = quatEncoding === 1 ? 252 : 0;
    scale[p4] = 80; scale[p4 + 1] = 90; scale[p4 + 2] = 70; scale[p4 + 3] = 0;
    sh0[p4] = 190; sh0[p4 + 1] = 110; sh0[p4 + 2] = 70;
    sh0[p4 + 3] = 180;
  }
  if (hasShN) {
    const shC = new Uint8Array(buf.buffer, buf.byteOffset + off, shNCount * rawShStride * 4);
    for (let c = 0; c < shNCount; c++) {
      for (let k = 0; k < shCoeffs * 3; k++) shC[c * rawShStride * 4 + k] = (60 + c * 9 + k) & 255;
    }
  }
  return buf;
}

function build4dv1Frame(count, { shBands = 1, antialiased = true } = {}) {
  const srcIdx = Uint32Array.from({ length: count }, (_, i) => i);
  const pos = new Float32Array(count * 3);
  const logScale = new Float32Array(count * 3);
  const quat = new Float32Array(count * 4);
  const rgb = new Float32Array(count * 3);
  const alpha = new Float32Array(count);
  const shN = shBands > 0 ? new Float32Array(count * 45) : null;
  for (let i = 0; i < count; i++) {
    pos[i * 3] = -0.3 + (i % 25) * 0.025;
    pos[i * 3 + 1] = Math.floor(i / 25) * 0.025;
    pos[i * 3 + 2] = ((i * 11) % 10) * 0.015;
    const ls = Math.log(0.008 + 0.002 * (i % 4));
    logScale[i * 3] = ls; logScale[i * 3 + 1] = ls - 0.1; logScale[i * 3 + 2] = ls - 0.2;
    quat[i * 4] = 1;
    rgb[i * 3] = 0.7; rgb[i * 3 + 1] = 0.4; rgb[i * 3 + 2] = 0.2;
    alpha[i] = 0.65;
    if (shN) {
      for (let d = 0; d < 45; d++) shN[i * 45 + d] = Math.cos(i * 0.2 + d * 0.1) * 0.2;
    }
  }
  const order = v4.mortonOrder(pos, count, {});
  const buf = v4.packFrameTo4dv1({ count, srcIdx, pos, logScale, quat, rgb, alpha }, order, shN, shBands);
  if (antialiased) buf[13] |= 2;
  return buf;
}

(async () => {
  // ---------------------------------------------------------------------------
  // 1. 3x3 Symmetric Jacobi Eigendecomposition: orthogonality, det(R)=+1, exact cov round-trip
  // ---------------------------------------------------------------------------
  const covIn = new Float64Array(6);
  const covRec = new Float64Array(6);
  const scaleOut = new Float64Array(3);
  const quatOut = new Float64Array(4);

  const testCases = [
    // Isotropic, anisotropic, flat surfel, 90/180 deg rotations, extreme aspect ratio
    [[1, 0, 0, 0], [0.02, 0.02, 0.02]],
    [[0, 1, 0, 0], [0.05, 0.01, 0.002]],
    [[0, 0, 1, 0], [0.03, 0.03, 1e-5]],
    [[0, 0, 0, 1], [0.001, 0.08, 0.02]],
    [[0.5, 0.5, 0.5, 0.5], [0.04, 0.015, 0.0005]],
    [[0.3, -0.7, 0.2, 0.6], [0.12, 0.04, 0.008]],
  ];
  // Add 44 deterministic pseudo-random rotations & scales
  let seed = 1337;
  const rand = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296; };
  for (let t = 0; t < 44; t++) {
    const q = [rand() * 2 - 1, rand() * 2 - 1, rand() * 2 - 1, rand() * 2 - 1];
    const s = [1e-4 + rand() * 0.08, 1e-5 + rand() * 0.04, 1e-5 + rand() * 0.02];
    testCases.push([q, s]);
  }

  for (const [q, s] of testCases) {
    quatScaleToCov(q[0], q[1], q[2], q[3], s[0], s[1], s[2], covIn, 0);
    decomposeSym3x3ToQuatScale(covIn[0], covIn[1], covIn[2], covIn[3], covIn[4], covIn[5], scaleOut, 0, quatOut, 0);

    // Check finite, positive scales, unit quaternion
    for (let k = 0; k < 3; k++) assert.ok(Number.isFinite(scaleOut[k]) && scaleOut[k] > 0);
    const qNorm = Math.hypot(quatOut[0], quatOut[1], quatOut[2], quatOut[3]);
    assert.ok(Math.abs(qNorm - 1) < 1e-12, `Non-unit quat norm: ${qNorm}`);

    // Check R orthogonality and right-handedness det(R) = +1
    const R = quatToMat3(quatOut[0], quatOut[1], quatOut[2], quatOut[3]);
    const det = det3(R);
    assert.ok(Math.abs(det - 1) < 1e-11, `Non-right-handed det(R): ${det}`);
    for (let r = 0; r < 3; r++) {
      for (let c = 0; c < 3; c++) {
        const dot = R[0][r] * R[0][c] + R[1][r] * R[1][c] + R[2][r] * R[2][c];
        const exp = r === c ? 1 : 0;
        assert.ok(Math.abs(dot - exp) < 1e-11, `R^T R [${r},${c}] = ${dot}`);
      }
    }

    // Check exact covariance reconstruction
    quatScaleToCov(quatOut[0], quatOut[1], quatOut[2], quatOut[3], scaleOut[0], scaleOut[1], scaleOut[2], covRec, 0);
    const normScale = Math.max(1e-12, covIn[0] + covIn[3] + covIn[5]);
    for (let k = 0; k < 6; k++) {
      assert.ok(Math.abs(covRec[k] - covIn[k]) <= 1e-10 * normScale + 1e-12,
        `Cov mismatch at idx ${k}: ${covRec[k]} vs ${covIn[k]}`);
    }
  }

  // ---------------------------------------------------------------------------
  // 2. Exact 2-Gaussian Mass-Preserved Moment-Matching Invariants
  // ---------------------------------------------------------------------------
  {
    const pos = new Float32Array([0.0, 0.0, 0.0,  0.02, 0.01, -0.005]);
    const scale = new Float32Array([0.01, 0.008, 0.004,  0.015, 0.006, 0.005]);
    const q1 = [0.9238795, 0.3826834, 0, 0];
    const q2 = [0.8660254, 0, 0.5, 0];
    const quat = new Float32Array([...q1, ...q2]);
    const rgb = new Float32Array([0.2, 0.8, 0.4,  0.6, 0.2, 0.9]);
    const alpha = new Float32Array([0.3, 0.5]);
    const shN = new Float32Array([
      0.1, -0.2, 0.3, 0.05, 0.0, -0.05, 0.2, 0.1, -0.1,
      -0.1, 0.4, 0.1, 0.15, 0.2, 0.05, -0.2, 0.3, 0.2,
    ]);

    const res = mergeGaussiansToBudget({
      count: 2, pos, scale, quat, rgb, alpha, shN, shDim: 9,
      maxPoints: 1, stage1MaxPruneFrac: 0, opacityMode: 'optical-area',
    });
    assert.equal(res.count, 1);

    const w1 = computeMassWeight(alpha[0], scale[0], scale[1], scale[2], 'optical-area');
    const w2 = computeMassWeight(alpha[1], scale[3], scale[4], scale[5], 'optical-area');
    const f1 = w1 / (w1 + w2), f2 = w2 / (w1 + w2);

    // 1st moment (mean)
    for (let k = 0; k < 3; k++) {
      const expMu = f1 * pos[k] + f2 * pos[3 + k];
      assert.ok(Math.abs(res.pos[k] - expMu) < 1e-6, `Mean mismatch axis ${k}`);
    }

    // 2nd moment (covariance = weighted covs + weighted outer products of delta-mu)
    const cov1 = new Float64Array(6), cov2 = new Float64Array(6), covOut = new Float64Array(6);
    quatScaleToCov(q1[0], q1[1], q1[2], q1[3], scale[0], scale[1], scale[2], cov1, 0);
    quatScaleToCov(q2[0], q2[1], q2[2], q2[3], scale[3], scale[4], scale[5], cov2, 0);
    quatScaleToCov(res.quat[0], res.quat[1], res.quat[2], res.quat[3], res.scale[0], res.scale[1], res.scale[2], covOut, 0);
    const dmu = [pos[0] - pos[3], pos[1] - pos[4], pos[2] - pos[5]];
    const expCov = [
      f1 * cov1[0] + f2 * cov2[0] + f1 * f2 * dmu[0] * dmu[0],
      f1 * cov1[1] + f2 * cov2[1] + f1 * f2 * dmu[0] * dmu[1],
      f1 * cov1[2] + f2 * cov2[2] + f1 * f2 * dmu[0] * dmu[2],
      f1 * cov1[3] + f2 * cov2[3] + f1 * f2 * dmu[1] * dmu[1],
      f1 * cov1[4] + f2 * cov2[4] + f1 * f2 * dmu[1] * dmu[2],
      f1 * cov1[5] + f2 * cov2[5] + f1 * f2 * dmu[2] * dmu[2],
    ];
    for (let k = 0; k < 6; k++) {
      assert.ok(Math.abs(covOut[k] - expCov[k]) < 1e-6, `2nd moment cov[${k}]: ${covOut[k]} vs ${expCov[k]}`);
    }

    // Appearance (RGB + SH1)
    for (let k = 0; k < 3; k++) {
      assert.ok(Math.abs(res.rgb[k] - (f1 * rgb[k] + f2 * rgb[3 + k])) < 1e-6);
    }
    for (let k = 0; k < 9; k++) {
      assert.ok(Math.abs(res.shN[k] - (f1 * shN[k] + f2 * shN[9 + k])) < 1e-6);
    }

    // Optical-depth area conservation: tau_new * A_new == tau1 * A1 + tau2 * A2
    const area1 = projectedArea(scale[0], scale[1], scale[2]);
    const area2 = projectedArea(scale[3], scale[4], scale[5]);
    const areaNew = projectedArea(res.scale[0], res.scale[1], res.scale[2]);
    const massIn = opticalDepth(alpha[0]) * area1 + opticalDepth(alpha[1]) * area2;
    const massOut = opticalDepth(res.alpha[0]) * areaNew;
    assert.ok(Math.abs(massOut - massIn) / massIn < 1e-5, `Optical mass drift: ${massOut} vs ${massIn}`);

    // Verify all 4 opacity ablation modes run cleanly
    for (const opacityMode of ['optical-area', 'linear-area', 'transmittance', 'weighted-avg']) {
      const rMode = mergeGaussiansToBudget({ count: 2, pos, scale, quat, rgb, alpha, maxPoints: 1, stage1MaxPruneFrac: 0, opacityMode });
      assert.equal(rMode.count, 1);
      assert.ok(Number.isFinite(rMode.alpha[0]) && rMode.alpha[0] > 0 && rMode.alpha[0] < 1);
    }
  }

  // ---------------------------------------------------------------------------
  // 3. Stress test: dirty input (NaN, zero-quat, floaters, outliers) + exact budgets
  // ---------------------------------------------------------------------------
  {
    const N = 1200;
    const pos = new Float32Array(N * 3);
    const logScale = new Float32Array(N * 3);
    const quat = new Float32Array(N * 4);
    const rgb = new Float32Array(N * 3);
    const alpha = new Float32Array(N);
    for (let i = 0; i < N; i++) {
      pos[i * 3] = ((i % 30) - 15) * 0.03;
      pos[i * 3 + 1] = Math.floor(i / 30) * 0.03;
      pos[i * 3 + 2] = ((i * 7) % 11) * 0.02;
      const ls = Math.log(0.008 + (i % 5) * 0.003);
      logScale[i * 3] = ls; logScale[i * 3 + 1] = ls; logScale[i * 3 + 2] = ls;
      quat[i * 4] = 1;
      rgb[i * 3] = (i % 10) / 10; rgb[i * 3 + 1] = 0.5; rgb[i * 3 + 2] = 1 - (i % 10) / 10;
      alpha[i] = i < 120 ? 0.004 : 0.4 + 0.4 * ((i % 5) / 5);
    }
    // Inject pathological entries
    pos[0] = NaN;
    quat[4] = 0; quat[5] = 0; quat[6] = 0; quat[7] = 0; // zero quat
    logScale[6] = Math.log(2.0); // hard giant
    pos[9] = 50.0; alpha[3] = 0.1; // spatial outlier

    for (const budget of [600, 450, 300, 120]) {
      const r = mergeGaussiansToBudget({ count: N, pos, logScale, quat, rgb, alpha, maxPoints: budget });
      assert.equal(r.count, budget, `Expected exact budget ${budget}, got ${r.count}`);
      for (let i = 0; i < r.count * 3; i++) {
        assert.ok(Number.isFinite(r.pos[i]) && Number.isFinite(r.scale[i]) && Number.isFinite(r.logScale[i]) && Number.isFinite(r.rgb[i]));
        assert.ok(r.scale[i] > 0);
      }
      for (let i = 0; i < r.count; i++) {
        const q4 = i * 4;
        const qn = Math.hypot(r.quat[q4], r.quat[q4 + 1], r.quat[q4 + 2], r.quat[q4 + 3]);
        assert.ok(Math.abs(qn - 1) < 1e-5, `Quat not normalized at ${i}: ${qn}`);
        assert.ok(Number.isFinite(r.alpha[i]) && r.alpha[i] > 0 && r.alpha[i] < 1);
      }
    }
  }

  // ---------------------------------------------------------------------------
  // 4. End-to-end `crop-gsseq.cjs --mode merge` round-trip (v1 PLY, v2 SOG2 q0/q1, v4 4DV1)
  // ---------------------------------------------------------------------------
  const { inspectGsseqFile } = await import(pathToFileURL(path.join(ROOT, 'ar', 'ply-sequence-source.js')).href);
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gs-moment-merge-test-'));
  try {
    // v1 PLY (SH1 + antialiased)
    const v1In = path.join(tmpDir, 'in_v1.gsseq');
    fs.writeFileSync(v1In, packGsseqContainer({
      version: 1, codec: 'ply', fps: 25,
      frames: [{ sourceFrame: 1, points: 500 }, { sourceFrame: 2, points: 180 }],
      frameBuffers: [buildPlyFrame(500, { shBands: 1, antialiased: true }), buildPlyFrame(180, { shBands: 1, antialiased: true })],
    }));
    const v1Out = path.join(tmpDir, 'out_v1_merge.gsseq');
    const s1 = cropGsseqFile(v1In, v1Out, { mode: 'merge', maxPoints: 220 });
    assert.equal(s1.mode, 'merge');
    assert.equal(s1.croppedFirstFramePoints, 220);
    assert.equal(s1.croppedTotalPoints, 220 + 180); // frame 2 below budget -> untouched
    const f1 = makeNodeFile(v1Out);
    const p1 = await inspectGsseqFile(f1);
    const d1 = worker.parsePlyFrame(await f1.slice(p1.frames[0].offset, p1.frames[0].offset + p1.frames[0].byteLength).arrayBuffer());
    assert.equal(d1.count, 220);
    assert.equal(d1.visibleCount, 220);
    assert.equal(d1.shCoeffs, 3);
    assert.equal(d1.antialiased, true);

    // v2 SOG2 (both quatEncoding=0 and 1, SH3)
    for (const quatEncoding of [0, 1]) {
      const v2In = path.join(tmpDir, `in_v2_q${quatEncoding}.gsseq`);
      fs.writeFileSync(v2In, packGsseqContainer({
        version: 2, codec: 'sog-quantized', fps: 30,
        frames: [{ sourceFrame: 10, points: 600 }, { sourceFrame: 11, points: 200 }],
        frameBuffers: [
          buildSog2Frame({ count: 600, shBands: 3, quatEncoding, shNCount: 16 }),
          buildSog2Frame({ count: 200, shBands: 3, quatEncoding, shNCount: 16 }),
        ],
      }));
      const v2Out = path.join(tmpDir, `out_v2_q${quatEncoding}_merge.gsseq`);
      const s2 = cropGsseqFile(v2In, v2Out, { mode: 'merge', maxPoints: 250 });
      assert.equal(s2.croppedFirstFramePoints, 250);
      assert.equal(s2.croppedTotalPoints, 250 + 200);
      const f2 = makeNodeFile(v2Out);
      const p2 = await inspectGsseqFile(f2);
      const d2 = worker.parseSogQuantizedFrame(await f2.slice(p2.frames[0].offset, p2.frames[0].offset + p2.frames[0].byteLength).arrayBuffer());
      assert.equal(d2.count, 250);
      assert.equal(d2.visibleCount, 250);
      assert.equal(d2.shCoeffs, 15);
      assert.equal(d2.quatEncoding, quatEncoding);
      assert.equal(d2.antialiased, true);
    }

    // v4 4DV1 (SH0 and SH3) + CLI check
    for (const shBands of [0, 3]) {
      const v4In = path.join(tmpDir, `in_v4_sh${shBands}.gsseq`);
      fs.writeFileSync(v4In, packGsseqContainer({
        version: 4, codec: 'chunk-4dv', fps: 25,
        frames: [{ sourceFrame: 0, points: 640 }, { sourceFrame: 1, points: 220 }],
        frameBuffers: [build4dv1Frame(640, { shBands, antialiased: true }), build4dv1Frame(220, { shBands, antialiased: true })],
      }));
      const v4Out = path.join(tmpDir, `out_v4_sh${shBands}_merge.gsseq`);
      const cliJson = execFileSync(
        process.execPath,
        [path.join(ROOT, 'tools/converters/crop-gsseq.cjs'), v4In, '-o', v4Out, '--mode', 'merge', '--max-points', '240', '--json'],
        { encoding: 'utf8' }
      );
      const s4 = JSON.parse(cliJson);
      assert.equal(s4.ok, true);
      assert.equal(s4.mode, 'merge');
      assert.equal(s4.croppedFirstFramePoints, 240);
      assert.equal(s4.croppedTotalPoints, 240 + 220);
      const f4 = makeNodeFile(v4Out);
      const p4 = await inspectGsseqFile(f4);
      const d4 = worker.parseChunk4dvFrame(await f4.slice(p4.frames[0].offset, p4.frames[0].offset + p4.frames[0].byteLength).arrayBuffer());
      assert.equal(d4.count, 240);
      assert.equal(d4.visibleCount, 240);
      assert.equal(d4.shCoeffs, [0, 3, 8, 15][shBands]);
      assert.equal(d4.antialiased, true);
    }

    console.log('PASS: test-gs-moment-merge.cjs (Jacobi 3x3 precision/RH, 2-Gaussian moment & optical-mass invariants, dirty stress, v1/v2/v4 --mode merge CLI round-trip)');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
})().catch(err => {
  console.error(err);
  process.exitCode = 1;
});

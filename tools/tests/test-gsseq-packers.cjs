'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const v2 = require('../converters/pack-gs4d-gsseq-v2.cjs');
const v4 = require('../converters/pack-gs4d-gsseq-v4.cjs');
const { bakeFrameToSog2 } = require('../converters/pack-pcg-gsseq-v2.cjs');
const pcgpack = require('../converters/pack-pcgpack-gsseq.cjs');
const { parseSogQuantizedFrame, parseChunk4dvFrame } = require('../../ar/ply-sequence-worker.js');

const bytes = buf => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
const floats = (count, value) => Float32Array.from({ length: count }, (_, i) => value(i));

// Cross texture rows and 256-point chunks, including a one-point final chunk.
const count = 1025;
const frame = {
  count,
  srcIdx: Uint32Array.from({ length: count }, (_, i) => count - i - 1),
  pos: floats(count * 3, i => Math.sin(i * .13)),
  logScale: floats(count * 3, i => -4 + Math.cos(i)),
  quat: floats(count * 4, i => i % 4 === (i >> 2) % 4 ? 1 : 0),
  rgb: floats(count * 3, i => (i % 97) / 96),
  alpha: floats(count, i => (1 + i % 255) / 255),
};
const sh = floats(count * 45, i => Math.cos(i * .17));
const order = v4.mortonOrder(frame.pos, count, {});
assert.equal(new Set(order).size, count);
for (const bands of [0, 1, 2, 3]) {
  const coeffs = [0, 3, 8, 15][bands];
  const codebook = bands ? v2.buildGopShCodebook(sh, count, bands, 32) : null;
  const sog = parseSogQuantizedFrame(bytes(v2.packFrameToSog2(frame, codebook)));
  assert.equal(sog.shCoeffs, coeffs);
  assert.equal(sog.visibleCount, count);
  const raw = bytes(v4.packFrameTo4dv1(frame, order, sh, bands));
  const d = parseChunk4dvFrame(raw);
  assert.equal(d.chunkCount, 5);
  assert.equal(d.shCoeffs, coeffs);
  assert.equal(d.visibleCount, count);
  for (let i = 0; i < count; i++) {
    const j = order[i], chunk = (i >> 8) * 20;
    assert.equal(d.packed[i * 4 + 1] >>> 30, j % 4);
    assert.equal(d.packed[i * 4 + 3] & 255, 1 + j % 255);
    for (let c = 0; c < 3; c++) {
      assert.ok(Math.abs(d.sortPositions[i * 3 + c] - frame.pos[j * 3 + c]) < .001);
      const lo = d.chunks[chunk + 12 + c], hi = d.chunks[chunk + 15 + c];
      const q = (d.packed[i * 4 + 3] >>> (24 - 8 * c)) & 255;
      assert.ok(Math.abs(lo + q * (hi - lo) / 255 - frame.rgb[j * 3 + c]) < .002);
    }
    for (let k = 0; k < 3 * coeffs; k++) {
      const lo = d.chunks[chunk + 18], hi = d.chunks[chunk + 19];
      const q = d.shData[i * d.shStride * 4 + k];
      assert.ok(Math.abs(lo + q * (hi - lo) / 255 - sh[frame.srcIdx[j] * 45 + k]) < .004);
    }
  }
  assert.throws(() => parseChunk4dvFrame(raw.slice(0, -1)), /截断/);
  new DataView(raw).setUint32(8, 4, true);
  assert.throws(() => parseChunk4dvFrame(raw), /帧头/);
}

// Matching C-order and Fortran-order NPZ masks must select the same PCG points.
const pcg = {
  count: 10, maxDurationInf: true, quatCodeBits: 8,
  arrays: {
    means: floats(30, i => Math.floor(i / 3)), scales: new Float32Array(30),
    velocity_model: new Float32Array(30), times: new Float32Array(10), durations: new Float32Array(10),
    opacitiesAlpha: new Float32Array(10).fill(1), gates: new Float32Array(10).fill(1),
    rgb: frame.rgb, quatsPacked: new Uint32Array(10),
  },
};
for (const fortranOrder of [true, false]) {
  const data = Uint8Array.from(fortranOrder ? [128, 64, 0, 128] : [128, 0, 64, 128]);
  const mask = { numCols: 2, numFrames: 2, fortranOrder, data };
  const { buf } = bakeFrameToSog2(pcg, mask, 1, 0, 1 / 255, {});
  const d = parseSogQuantizedFrame(bytes(buf));
  assert.equal(d.count, 2);
  assert.ok(Math.abs(d.sortPositions[0] - 1) < .001 && Math.abs(d.sortPositions[3] - 8) < .001);
}

// Fortran-order float32 .npy must decode into row-major C order.
{
  const hdr = "{'descr': '<f4', 'fortran_order': True, 'shape': (2, 3), }\n";
  const padLen = (16 - ((10 + hdr.length) % 16)) % 16;
  const hdrBuf = Buffer.from(hdr + ' '.repeat(padLen), 'latin1');
  const buf = Buffer.alloc(10 + hdrBuf.length + 24);
  buf.write('\x93NUMPY', 0, 'latin1');
  buf[6] = 1; buf[7] = 0;
  buf.writeUInt16LE(hdrBuf.length, 8);
  hdrBuf.copy(buf, 10);
  // Column-major layout for [[1, 2, 3], [4, 5, 6]] is [1, 4, 2, 5, 3, 6].
  [1, 4, 2, 5, 3, 6].forEach((v, idx) => buf.writeFloatLE(v, 10 + hdrBuf.length + idx * 4));
  const parsed = pcgpack.parseNpyFloat(buf);
  assert.deepEqual(parsed.shape, [2, 3]);
  assert.deepEqual(Array.from(parsed.values), [1, 2, 3, 4, 5, 6]);
}

// With real input installed, also ensure invalid selection cannot replace a previous export.
const input = path.resolve(__dirname, '../../dist/Latin_Solo_Person4D_GOP00-07');
if (fs.existsSync(input)) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gsseq-test-'));
  const output = path.join(dir, 'existing.gsseq');
  try {
    fs.writeFileSync(output, 'original');
    for (const pack of [v2.packGs4dSequence, v4.packGs4dToV4]) {
      const options = { shBandsList: [0], singleOutputPath: output };
      assert.throws(() => pack(input, dir, { ...options, onlyGop: 9999 }), /not found/);
      assert.throws(() => pack(input, dir, { ...options, fps: .001 }), /frame count/);
      assert.equal(fs.readFileSync(output, 'utf8'), 'original');
      assert.deepEqual(fs.readdirSync(dir), ['existing.gsseq']);
    }
  } finally {
    fs.unlinkSync(output);
    fs.rmdirSync(dir);
  }
}

const pcgPackInput = path.resolve(__dirname, '../../dist/Menggu_12-22s_250f_PCG_crop');
if (fs.existsSync(pcgPackInput)) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pcgpack-test-'));
  const output = path.join(dir, 'existing.gsseq');
  try {
    fs.writeFileSync(output, 'original');
    assert.throws(
      () => pcgpack.packPcgPackSequence(pcgPackInput, dir, { shBandsList: [0], singleOutputPath: output, onlySegment: 9999 }),
      /not found/
    );
    assert.equal(fs.readFileSync(output, 'utf8'), 'original');
    assert.deepEqual(fs.readdirSync(dir), ['existing.gsseq']);
  } finally {
    fs.unlinkSync(output);
    fs.rmdirSync(dir);
  }
}
const latinSh0PackInput = path.resolve(__dirname, '../../dist/LatinSolo_550f_SH0_PCG_crop');
if (fs.existsSync(latinSh0PackInput)) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pcgpack-sh0-test-'));
  const output = path.join(dir, 'existing.gsseq');
  try {
    fs.writeFileSync(output, 'original');
    assert.throws(
      () => pcgpack.packPcgPackSequence(latinSh0PackInput, dir, { shBandsList: [3], singleOutputPath: output }),
      /SH0-only/
    );
    assert.equal(fs.readFileSync(output, 'utf8'), 'original');
    assert.deepEqual(fs.readdirSync(dir), ['existing.gsseq']);
  } finally {
    fs.unlinkSync(output);
    fs.rmdirSync(dir);
  }
}

// Scene gravity/front alignment: SO(3) quaternion and SH1-SH3 rotation must be exact.
{
  const up = [-0.0204, -0.99, 0.1395];
  const rightHint = [0.989287, -0.045069, -0.138853];
  const tf = pcgpack.buildSceneTransform(up, rightHint);
  const R = tf.R;
  const quatToMat = ([w, x, y, z]) => [
    1 - 2 * (y * y + z * z), 2 * (x * y - w * z), 2 * (x * z + w * y),
    2 * (x * y + w * z), 1 - 2 * (x * x + z * z), 2 * (y * z - w * x),
    2 * (x * z - w * y), 2 * (y * z + w * x), 1 - 2 * (x * x + y * y),
  ];
  const mq = quatToMat(tf.qR);
  for (let i = 0; i < 9; i++) assert.ok(Math.abs(mq[i] - R[i]) < 1e-6, `mat3ToQuat mismatch at ${i}`);

  // Verify Hamilton product qR * q rotates local vectors identically to R * M(q).
  const ql = Math.hypot(0.5, -0.3, 0.7, 0.4);
  const q = [0.5 / ql, -0.3 / ql, 0.7 / ql, 0.4 / ql];
  const [rw, rx, ry, rz] = tf.qR;
  const qProd = [
    rw * q[0] - rx * q[1] - ry * q[2] - rz * q[3],
    rw * q[1] + rx * q[0] + ry * q[3] - rz * q[2],
    rw * q[2] - rx * q[3] + ry * q[0] + rz * q[1],
    rw * q[3] + rx * q[2] - ry * q[1] + rz * q[0],
  ];
  const mProd = quatToMat(qProd);
  const mQ = quatToMat(q);
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 3; c++) {
      const expected = R[r * 3] * mQ[c] + R[r * 3 + 1] * mQ[3 + c] + R[r * 3 + 2] * mQ[6 + c];
      assert.ok(Math.abs(mProd[r * 3 + c] - expected) < 1e-6);
    }
  }

  // Verify SH1-SH3 rotation: evalSH(rotC, R*d) === evalSH(c, d).
  const shOrig = Float32Array.from({ length: 45 }, (_, i) => Math.sin(i * 0.73 + 0.2));
  const shRot = new Float32Array(shOrig);
  pcgpack.rotateShNInPlace(shRot, 1, tf.shMats);
  const evalAllSh = (coeffs, dx, dy, dz) => {
    const b1 = pcgpack.evalShBasis(1, dx, dy, dz);
    const b2 = pcgpack.evalShBasis(2, dx, dy, dz);
    const b3 = pcgpack.evalShBasis(3, dx, dy, dz);
    const basis = [...b1, ...b2, ...b3];
    const out = [0, 0, 0];
    for (let k = 0; k < 15; k++) {
      for (let ch = 0; ch < 3; ch++) out[ch] += coeffs[k * 3 + ch] * basis[k];
    }
    return out;
  };
  for (let t = 0; t < 16; t++) {
    const d0 = [Math.sin(t * 1.1 + 0.3), Math.cos(t * 0.7 - 0.4), Math.sin(t * 2.3 + 1.1)];
    const dLen = Math.hypot(...d0);
    const d = d0.map(v => v / dLen);
    const dr = [
      R[0] * d[0] + R[1] * d[1] + R[2] * d[2],
      R[3] * d[0] + R[4] * d[1] + R[5] * d[2],
      R[6] * d[0] + R[7] * d[1] + R[8] * d[2],
    ];
    const cOrig = evalAllSh(shOrig, d[0], d[1], d[2]);
    const cRot = evalAllSh(shRot, dr[0], dr[1], dr[2]);
    for (let ch = 0; ch < 3; ch++) {
      assert.ok(Math.abs(cRot[ch] - cOrig[ch]) < 1e-5, `SH3 rotation mismatch: ${cRot[ch]} vs ${cOrig[ch]}`);
    }
  }
}

const dhSoloBlue = path.resolve(__dirname, '../../dist/DH_Solo_PCG/blue');
if (fs.existsSync(dhSoloBlue)) {
  const plan = pcgpack.discoverStandalonePcgPlan(dhSoloBlue);
  assert.equal(plan.standalone, true);
  assert.equal(plan.segments.length, 13);
  assert.equal(plan.segments.reduce((s, seg) => s + seg.frameCount, 0), 250);
  assert.equal(plan.fps, 25);
  assert.equal(plan.modelFps, 30);
  assert.equal(plan.defaultBaseName, 'DH_Solo_PCG_blue');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dh-pcg-test-'));
  const output = path.join(dir, 'existing.gsseq');
  try {
    fs.writeFileSync(output, 'original');
    assert.throws(
      () => pcgpack.packPcgPackSequence(dhSoloBlue, dir, { shBandsList: [0], singleOutputPath: output, onlySegment: 9999 }),
      /not found/
    );
    assert.equal(fs.readFileSync(output, 'utf8'), 'original');
    assert.deepEqual(fs.readdirSync(dir), ['existing.gsseq']);
  } finally {
    fs.unlinkSync(output);
    fs.rmdirSync(dir);
  }
}

console.log('PASS: GS4D SOG2 and 4DV1 SH0–3, chunk boundaries, truncated input, PCG/PCGPack visibility masks & alignment');

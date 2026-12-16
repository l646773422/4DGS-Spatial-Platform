'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const v2 = require('../converters/pack-gs4d-gsseq-v2.cjs');
const v4 = require('../converters/pack-gs4d-gsseq-v4.cjs');
const { bakeFrameToSog2 } = require('../converters/pack-pcg-gsseq-v2.cjs');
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
console.log('PASS: GS4D SOG2 and 4DV1 SH0–3, chunk boundaries, truncated input, PCG visibility masks');

'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { pruneGaussians, pruneToBudget, compactEvaluatedFrame } = require('../converters/prune-gaussians.cjs');
const { repackGsseqToV4, decodeSog2Frame } = require('../converters/repack-gsseq-v4.cjs');

// Build a 1.0 m core cloud of 200 normal opaque splats plus:
//   - 20 low-alpha fog splats (alpha = 0.005)
//   - 10 giant semi-transparent floaters (scale = 0.20, alpha = 0.20)
//   - 5 pathological giant splats (scale = 0.40, alpha = 0.90)
const coreN = 200, fogN = 20, floaterN = 10, hardN = 5;
const total = coreN + fogN + floaterN + hardN;
const pos = new Float32Array(total * 3);
const logScale = new Float32Array(total * 3);
const quat = new Float32Array(total * 4);
const rgb = new Float32Array(total * 3);
const alpha = new Float32Array(total);
const srcIdx = new Uint32Array(total);

for (let i = 0; i < total; i++) {
  srcIdx[i] = i;
  const t = (i % coreN) / coreN;
  pos[i * 3] = t - 0.5;
  pos[i * 3 + 1] = ((i * 37) % 100) / 100;
  pos[i * 3 + 2] = ((i * 53) % 100) / 100 - 0.5;
  quat[i * 4] = 1;
  rgb[i * 3] = 0.5; rgb[i * 3 + 1] = 0.5; rgb[i * 3 + 2] = 0.5;
  if (i < coreN) {
    const ls = Math.log(0.01);
    logScale[i * 3] = ls; logScale[i * 3 + 1] = ls; logScale[i * 3 + 2] = ls;
    alpha[i] = 0.85;
  } else if (i < coreN + fogN) {
    const ls = Math.log(0.01);
    logScale[i * 3] = ls; logScale[i * 3 + 1] = ls; logScale[i * 3 + 2] = ls;
    alpha[i] = 0.005;
  } else if (i < coreN + fogN + floaterN) {
    const ls = Math.log(0.20);
    logScale[i * 3] = ls; logScale[i * 3 + 1] = ls; logScale[i * 3 + 2] = ls;
    alpha[i] = 0.20;
  } else {
    const ls = Math.log(0.40);
    logScale[i * 3] = ls; logScale[i * 3 + 1] = ls; logScale[i * 3 + 2] = ls;
    alpha[i] = 0.90;
  }
}

const res = pruneGaussians({ count: total, pos, logScale, alpha });
assert.equal(res.stats.kept, coreN);
assert.equal(res.stats.lowAlpha, fogN);
assert.equal(res.stats.giantFloater, floaterN);
assert.equal(res.stats.hardScale, hardN);

const compacted = compactEvaluatedFrame({ count: total, srcIdx, pos, logScale, quat, rgb, alpha }, res);
assert.equal(compacted.count, coreN);
assert.equal(compacted.srcIdx[0], 0);
assert.equal(compacted.srcIdx[coreN - 1], coreN - 1);

// Budget-driven visual-contribution pruning tests:
// 1. Default maxPoints = 0 or >= total keeps every point untouched.
const noCap = pruneToBudget({ count: total, pos, logScale, alpha, maxPoints: 0 });
assert.equal(noCap.keptCount, total);
assert.equal(noCap.stats.pruned, 0);
const aboveCap = pruneToBudget({ count: total, pos, logScale, alpha, maxPoints: total + 50 });
assert.equal(aboveCap.keptCount, total);

// 2. When exceeding budget, giant floaters & hard giants are excluded first and exact top-K kept.
// Vary core scales slightly so ranking is deterministic.
const logScaleRanked = logScale.slice();
for (let i = 0; i < coreN; i++) {
  const s = Math.log(0.004 + (i / coreN) * 0.02);
  logScaleRanked[i * 3] = s; logScaleRanked[i * 3 + 1] = s; logScaleRanked[i * 3 + 2] = s;
}
const budgetRes = pruneToBudget({ count: total, pos, logScale: logScaleRanked, alpha, maxPoints: 100 });
assert.equal(budgetRes.keptCount, 100);
for (let i = coreN; i < total; i++) {
  assert.equal(budgetRes.keepMask[i], 0, 'fog/floater/hard-giant must not beat core splats');
}
// Top 100 largest-scale core splats (indices 100..199) should be selected over smaller ones (0..99).
for (let i = 100; i < coreN; i++) assert.equal(budgetRes.keepMask[i], 1);
for (let i = 0; i < 100; i++) assert.equal(budgetRes.keepMask[i], 0);

// 3. End-to-end test: pack-ply-sequence.py --max-points & repack-gsseq-v4.cjs --max-points
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gsseq-budget-'));
try {
  const plyDir = path.join(tmpDir, 'plys');
  fs.mkdirSync(plyDir, { recursive: true });
  const writePly = (filePath, n) => {
    const fields = 'x y z f_dc_0 f_dc_1 f_dc_2 opacity scale_0 scale_1 scale_2 rot_0 rot_1 rot_2 rot_3';
    const hdr = ['ply', 'format binary_little_endian 1.0', `element vertex ${n}`,
      ...fields.split(' ').map(k => `property float ${k}`), 'end_header', ''].join('\n');
    const data = Buffer.alloc(n * 14 * 4);
    let p = 0;
    for (let i = 0; i < n; i++) {
      const t = i / n;
      const opa = i < n / 2 ? -3.5 : 3.5; // half faint, half opaque
      const ls = Math.log(0.005 + 0.015 * t);
      for (const v of [t - 0.5, (i % 19) * 0.05, (i % 13) * 0.05, 0.5, 0.2, -0.3, opa, ls, ls, ls, 1, 0, 0, 0]) {
        data.writeFloatLE(v, p); p += 4;
      }
    }
    fs.writeFileSync(filePath, Buffer.concat([Buffer.from(hdr), data]));
  };
  writePly(path.join(plyDir, 'frame_0001.ply'), 400);
  writePly(path.join(plyDir, 'frame_0002.ply'), 180);

  const v1Raw = path.join(tmpDir, 'raw_v1.gsseq');
  const v1Cap = path.join(tmpDir, 'cap_v1.gsseq');
  execFileSync(process.env.PYTHON || 'python', ['tools/converters/pack-ply-sequence.py', plyDir, '-o', v1Raw], { cwd: path.resolve(__dirname, '../..'), stdio: 'pipe' });
  execFileSync(process.env.PYTHON || 'python', ['tools/converters/pack-ply-sequence.py', plyDir, '-o', v1Cap, '--max-points', '220'], { cwd: path.resolve(__dirname, '../..'), stdio: 'pipe' });
  const readHdr = p => {
    const b = fs.readFileSync(p);
    return JSON.parse(b.subarray(8, 8 + b.readUInt32LE(4)).toString('utf8'));
  };
  const hRaw = readHdr(v1Raw), hCap = readHdr(v1Cap);
  assert.deepEqual(hRaw.frames.map(f => f.points), [400, 180]);
  assert.deepEqual(hCap.frames.map(f => f.points), [220, 180]); // frame 2 below budget -> untouched!

  const v4Unlim = path.join(tmpDir, 'unlim_v4.gsseq');
  const v4Cap = path.join(tmpDir, 'cap_v4.gsseq');
  const sumUnlim = repackGsseqToV4(v1Raw, v4Unlim, { maxPoints: 0 });
  const sumCap = repackGsseqToV4(v1Raw, v4Cap, { maxPoints: 220 });
  assert.equal(sumUnlim.prunedFrames, 0);
  assert.deepEqual(readHdr(v4Unlim).frames.map(f => f.points), [400, 180]);
  assert.equal(sumCap.prunedFrames, 1);
  assert.deepEqual(readHdr(v4Cap).frames.map(f => f.points), [220, 180]);

  // 4. Verify SOG2 LUT .g is decoded directly as RGB in [0, 1] (regression test against double SH0 scaling).
  const sogBuf = Buffer.alloc(48 + 4096 + 20);
  sogBuf.writeUInt32LE(0x32474F53, 0); // 'SOG2'
  sogBuf.writeUInt32LE(1, 4);          // count = 1
  sogBuf.writeUInt8(1, 13);            // quatEncoding = 1
  const sogLut = new Float32Array(sogBuf.buffer, sogBuf.byteOffset + 48, 1024);
  sogLut[10 * 4] = 0.02;               // scale
  sogLut[20 * 4 + 1] = 0.12;           // R
  sogLut[30 * 4 + 1] = 0.88;           // G
  sogLut[40 * 4 + 1] = 0.04;           // B
  sogLut[255 * 4 + 3] = 1.0;           // A
  const qOff = 48 + 4096 + 8;
  sogBuf[qOff + 3] = 252;              // quat m=0
  sogBuf[qOff + 4] = 10; sogBuf[qOff + 5] = 10; sogBuf[qOff + 6] = 10;
  sogBuf[qOff + 8] = 20; sogBuf[qOff + 9] = 30; sogBuf[qOff + 10] = 40; sogBuf[qOff + 11] = 255;
  const decSog = decodeSog2Frame(sogBuf);
  assert.ok(Math.abs(decSog.evaluated.rgb[0] - 0.12) < 1e-5, 'SOG2 R mismatch: ' + decSog.evaluated.rgb[0]);
  assert.ok(Math.abs(decSog.evaluated.rgb[1] - 0.88) < 1e-5, 'SOG2 G mismatch: ' + decSog.evaluated.rgb[1]);
  assert.ok(Math.abs(decSog.evaluated.rgb[2] - 0.04) < 1e-5, 'SOG2 B mismatch: ' + decSog.evaluated.rgb[2]);
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}
console.log('PASS: prune-gaussians (low-alpha, floater, budget Top-K, pack-ply & repack-v4)', res.stats, budgetRes.stats);

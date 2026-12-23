'use strict';
const assert = require('node:assert/strict');
const { pruneGaussians, compactEvaluatedFrame } = require('../converters/prune-gaussians.cjs');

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
console.log('PASS: prune-gaussians (low-alpha, giant floater, hard scale, frame compaction)', res.stats);

'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { createSortSimdSync } = require('../../src/vendor/sort-simd.js');
const { sortDepths: workerSortDepths } = require('../../ar/ply-sequence-worker.js');

function sortDepthsJs(ids, positions, count, cameraBack, scratch = {}) {
  if (count <= 0) return new Uint32Array(0);
  const nbx = -(cameraBack?.[0] ?? 0);
  const nby = -(cameraBack?.[1] ?? 0);
  const nbz = -(cameraBack?.[2] ?? 1);
  if (!scratch.depths || scratch.depths.length < count) {
    scratch.depths = new Float32Array(count);
    scratch.buckets = new Uint16Array(count);
  }
  const hist = scratch.hist || (scratch.hist = new Uint32Array(4096));
  const depths = scratch.depths;
  const buckets = scratch.buckets;
  let minD = Infinity, maxD = -Infinity;
  for (let j = 0, p3 = 0; j < count; j++, p3 += 3) {
    const d = nbx * positions[p3] + nby * positions[p3 + 1] + nbz * positions[p3 + 2];
    depths[j] = d;
    if (d < minD) minD = d;
    if (d > maxD) maxD = d;
  }
  const range = maxD - minD;
  if (!(range > 1e-6)) return ids.slice(0, count);
  const scale = 4095 / range;
  hist.fill(0);
  for (let j = 0; j < count; j++) {
    let b = ((depths[j] - minD) * scale) | 0;
    if (b < 0) b = 0;
    else if (b > 4095) b = 4095;
    buckets[j] = b;
    hist[b]++;
  }
  let sum = 0;
  for (let b = 4095; b >= 0; b--) { const n = hist[b]; hist[b] = sum; sum += n; }
  const order = new Uint32Array(count);
  for (let j = 0; j < count; j++) order[hist[buckets[j]]++] = ids[j];
  return order;
}

const sortDepths = sortDepthsJs;

const ctx = vm.createContext({ performance });
vm.runInContext(
  'const modules={};\n' +
    fs.readFileSync('src/frame-sort.js', 'utf8') +
    '\nglobalThis.testSort=modules["frame-sort"];',
  ctx
);
const { sortPositiveDepths } = ctx.testSort;

const wasm = createSortSimdSync();
assert.ok(wasm && wasm.simd, 'WASM SIMD failed to instantiate');
console.log('WASM SIMD loaded, bytes:', wasm.wasmBytes);

let seed = 42;
const rand = () => {
  seed = (1664525 * seed + 1013904223) >>> 0;
  return seed / 2 ** 32;
};

function med(arr) {
  const s = [...arr].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
}

// 1. Verify & benchmark 4096-bucket XYZ (gsseq v1/v2/v3/v4)
for (const N of [103031, 343202]) {
  const ids = new Uint32Array(N);
  const pos = new Float32Array(N * 3);
  for (let i = 0; i < N; i++) {
    ids[i] = i;
    pos[i * 3] = rand() * 4 - 2;
    pos[i * 3 + 1] = rand() * 4 - 2;
    pos[i * 3 + 2] = rand() * 4 - 2;
  }
  const back = [0.37, -0.21, 0.905];
  const scratch = {};
  const jsOut = sortDepths(ids, pos, N, back, scratch);
  const wasmOut = wasm.sortBuckets4096Xyz(ids, pos, N, back);
  assert.equal(wasmOut.length, N);

  const seen = new Uint8Array(N);
  let mismatch = 0;
  for (let i = 0; i < N; i++) {
    seen[wasmOut[i]] = 1;
    if (wasmOut[i] !== jsOut[i]) mismatch++;
  }
  for (let i = 0; i < N; i++) assert.equal(seen[i], 1, 'Missing ID ' + i);

  // Check monotonic descending depth (within 1 bucket width)
  const nbx = -back[0], nby = -back[1], nbz = -back[2];
  let minD = Infinity, maxD = -Infinity;
  for (let i = 0; i < N; i++) {
    const d = nbx * pos[i * 3] + nby * pos[i * 3 + 1] + nbz * pos[i * 3 + 2];
    if (d < minD) minD = d;
    if (d > maxD) maxD = d;
  }
  const bucketWidth = (maxD - minD) / 4095;
  let prevD = Infinity;
  for (let i = 0; i < N; i++) {
    const id = wasmOut[i];
    const d = nbx * pos[id * 3] + nby * pos[id * 3 + 1] + nbz * pos[id * 3 + 2];
    assert.ok(d <= prevD + bucketWidth * 1.01, `Non-monotonic depth at ${i}: ${d} > ${prevD}`);
    if (d < prevD) prevD = d;
  }

  // Warmup
  for (let w = 0; w < 3; w++) {
    sortDepths(ids, pos, N, back, scratch);
    wasm.sortBuckets4096Xyz(ids, pos, N, back);
  }
  const jsTimes = [], wasmTimes = [];
  for (let r = 0; r < 15; r++) {
    const aFirst = (r & 1) === 0;
    const runJs = () => {
      const t0 = performance.now();
      const o = sortDepths(ids, pos, N, back, scratch);
      jsTimes.push(performance.now() - t0);
      return o[0];
    };
    const runWasm = () => {
      const t0 = performance.now();
      const o = wasm.sortBuckets4096Xyz(ids, pos, N, back);
      wasmTimes.push(performance.now() - t0);
      return o[0];
    };
    if (aFirst) { runJs(); runWasm(); } else { runWasm(); runJs(); }
  }
  console.log(
    `4096-bucket XYZ N=${N} | mismatch=${mismatch} | JS med=${med(jsTimes).toFixed(3)}ms | WASM SIMD med=${med(wasmTimes).toFixed(3)}ms | speedup=${(med(jsTimes) / med(wasmTimes)).toFixed(2)}x`
  );
}

// 2. Verify & benchmark FTC exact signed float32 radix sort
for (const N of [31000, 100000]) {
  const ids = new Uint32Array(N);
  const depths = new Float32Array(N);
  for (let i = 0; i < N; i++) {
    ids[i] = i;
    depths[i] = rand() * 200 - 100;
  }
  depths[0] = 0;
  depths[1] = -0;
  depths[2] = 1e-30;
  depths[3] = -1e-30;
  const scratch = {};
  const jsRes = sortPositiveDepths(ids, depths, N, scratch);
  const wasmRes = wasm.sortRadixF32(ids, depths, N);
  assert.equal(wasmRes.ids.length, N);
  for (let i = 0; i < N; i++) {
    assert.equal(wasmRes.ids[i], jsRes.ids[i], 'Radix ID mismatch at ' + i);
    assert.equal(wasmRes.depths[i], jsRes.depths[i], 'Radix depth mismatch at ' + i);
  }
  for (let w = 0; w < 3; w++) {
    sortPositiveDepths(ids, depths, N, scratch);
    wasm.sortRadixF32(ids, depths, N);
  }
  const jsTimes = [], wasmTimes = [];
  for (let r = 0; r < 15; r++) {
    const aFirst = (r & 1) === 0;
    const runJs = () => {
      const t0 = performance.now();
      const o = sortPositiveDepths(ids, depths, N, scratch);
      jsTimes.push(performance.now() - t0);
      return o.ids[0];
    };
    const runWasm = () => {
      const t0 = performance.now();
      const o = wasm.sortRadixF32(ids, depths, N);
      wasmTimes.push(performance.now() - t0);
      return o.ids[0];
    };
    if (aFirst) { runJs(); runWasm(); } else { runWasm(); runJs(); }
  }
  console.log(
    `FTC Radix f32 N=${N} | BIT-EXACT | JS med=${med(jsTimes).toFixed(3)}ms | WASM SIMD med=${med(wasmTimes).toFixed(3)}ms | speedup=${(med(jsTimes) / med(wasmTimes)).toFixed(2)}x`
  );
}

// 3. Verify & benchmark static multi-pose XYZW sort
{
  const N = 103031;
  const pos = new Float32Array(N * 4);
  for (let i = 0; i < N; i++) {
    pos[i * 4] = rand() * 4 - 2;
    pos[i * 4 + 1] = rand() * 4 - 2;
    pos[i * 4 + 2] = rand() * 4 - 2;
    pos[i * 4 + 3] = 0.9;
  }
  wasm.resetStatic();
  const ptr = wasm.allocStaticPositions(pos);
  assert.ok(ptr > 0);
  const meta = new Uint32Array(8);
  const metaF = new Float32Array(meta.buffer);
  meta[0] = ptr;
  meta[1] = N;
  meta[2] = 1024;
  meta[3] = 0;
  metaF[4] = 0.25;
  metaF[5] = -0.15;
  metaF[6] = 0.95;
  metaF[7] = -2.4;
  const bucketsOut = new Uint32Array(4096);
  const rangeOut = new Float64Array(2);

  // Reference JS static sort
  const depthsJs = new Float32Array(N);
  const binsJs = new Uint16Array(N);
  const bucketsJs = new Uint32Array(4096);
  const sortedJs = new Uint32Array(N * 2);
  function runJsStatic() {
    let min = Infinity, max = -Infinity;
    const m2 = metaF[4], m6 = metaF[5], m10 = metaF[6], m14 = metaF[7];
    for (let i = 0, p = 0; i < N; i++, p += 4) {
      const z = m2 * pos[p] + m6 * pos[p + 1] + m10 * pos[p + 2] + m14;
      depthsJs[i] = z;
      if (z < min) min = z;
      if (z > max) max = z;
    }
    const inv = 4095 / Math.max(1e-5, max - min);
    bucketsJs.fill(0);
    for (let i = 0; i < N; i++) {
      const t = (depthsJs[i] - min) * inv;
      const b = t >= 0 ? (t < 4095 ? t | 0 : 4095) : 0;
      binsJs[i] = b;
      bucketsJs[b]++;
    }
    for (let i = 0, next = 0; i < 4096; i++) {
      const sz = bucketsJs[i]; bucketsJs[i] = next; next += sz;
    }
    for (let i = 0; i < N; i++) {
      const j = bucketsJs[binsJs[i]]++ << 1;
      sortedJs[j] = 1024 + i;
      sortedJs[j + 1] = 0;
    }
    return sortedJs;
  }

  const jsS = runJsStatic();
  const wasmS = wasm.sortStaticPoses(meta, 1, N, bucketsOut, rangeOut, null, 0);
  assert.equal(wasmS.length, N * 2);
  assert.equal(bucketsOut[4095], N);
  let mismatch = 0;
  for (let i = 0; i < N * 2; i++) if (wasmS[i] !== jsS[i]) mismatch++;

  const jsTimes = [], wasmTimes = [];
  for (let r = 0; r < 15; r++) {
    const aFirst = (r & 1) === 0;
    const a = () => { const t0 = performance.now(); const o = runJsStatic(); jsTimes.push(performance.now() - t0); return o[0]; };
    const b = () => { const t0 = performance.now(); const o = wasm.sortStaticPoses(meta, 1, N, bucketsOut, rangeOut, null, 0); wasmTimes.push(performance.now() - t0); return o[0]; };
    if (aFirst) { a(); b(); } else { b(); a(); }
  }
  console.log(
    `Static XYZW N=${N} (zero-copy) | mismatch=${mismatch} | JS med=${med(jsTimes).toFixed(3)}ms | WASM SIMD med=${med(wasmTimes).toFixed(3)}ms | speedup=${(med(jsTimes) / med(wasmTimes)).toFixed(2)}x`
  );
}
console.log('ALL WASM SIMD SORT TESTS PASSED');

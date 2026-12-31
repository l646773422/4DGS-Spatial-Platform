"use strict";

const TEX_WIDTH = 1024;
const SH_DC = 0.28209479177387814;
let format = typeof module !== 'undefined' ? require('./sequence-format.js') : null;
const CHUNK4DV_FLOATS = 20;
const CHUNK4DV_ROW_CHUNKS = 256;
const HAS_F16 = typeof Float16Array !== 'undefined';
const slots = new Map();
const sortScratch = {};
let decodeScratch = {};
let wasmSort = null;
let wasmSortReady = null;
if (typeof module !== 'undefined') {
  try { wasmSort = require('../src/vendor/sort-simd.js').createSortSimdSync(); } catch {}
} else {
  wasmSortReady = import('./generated/sort-simd.js')
    .then(m => { wasmSort = m.createSortSimdSync?.() ?? null; })
    .catch(() => {});
}

function readProp(data, row, prop) {
  const off = row + prop.offset;
  switch (prop.kind) {
    case 'f32': return data.getFloat32(off, true);
    case 'f64': return data.getFloat64(off, true);
    case 'u8': return data.getUint8(off);
    case 'i8': return data.getInt8(off);
    case 'u16': return data.getUint16(off, true);
    case 'i16': return data.getInt16(off, true);
    case 'u32': return data.getUint32(off, true);
    case 'i32': return data.getInt32(off, true);
    default: return 0;
  }
}

function sortDepths(ids, positions, count, cameraBack, scratch = {}) {
  if (count <= 0) return new Uint32Array(0);
  if (wasmSort && count >= 64) {
    const out = wasmSort.sortBuckets4096Xyz(ids, positions, count, cameraBack);
    if (out) return out;
  }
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

  let minD = Infinity;
  let maxD = -Infinity;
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
  for (let b = 4095; b >= 0; b--) {
    const n = hist[b];
    hist[b] = sum;
    sum += n;
  }

  const order = new Uint32Array(count);
  for (let j = 0; j < count; j++) {
    order[hist[buckets[j]]++] = ids[j];
  }
  return order;
}

function collectCalibration(count, fillPoint) {
  const xs = [];
  const ys = [];
  const zs = [];
  const pt = [0, 0, 0];
  const stride = Math.max(1, Math.ceil(count / 8192));
  for (let i = 0; i < count; i += stride) {
    const alpha = fillPoint(i, pt);
    if (alpha < 0.15) continue;
    xs.push(pt[0]);
    ys.push(pt[1]);
    zs.push(pt[2]);
  }
  if (!xs.length) {
    for (let i = 0; i < count; i += stride) {
      const alpha = fillPoint(i, pt);
      if (alpha < 1 / 255) continue;
      xs.push(pt[0]);
      ys.push(pt[1]);
      zs.push(pt[2]);
    }
  }
  if (!xs.length) {
    return {
      sourceRight: [1, 0, 0],
      sourceUp: [0, 1, 0],
      sourceFront: [0, 0, 1],
      pivot: [0, 0, 0],
      referenceHeight: 1.6,
    };
  }
  xs.sort((a, b) => a - b);
  ys.sort((a, b) => a - b);
  zs.sort((a, b) => a - b);
  const q = (arr, pct) => arr[Math.floor((arr.length - 1) * pct)];
  const p50x = q(xs, 0.5);
  const p005y = q(ys, 0.005);
  const p50y = q(ys, 0.5);
  const p995y = q(ys, 0.995);
  const p50z = q(zs, 0.5);
  const span = Math.max(q(xs, 0.995) - q(xs, 0.005), p995y - p005y, q(zs, 0.995) - q(zs, 0.005));
  const referenceHeight = Math.max(0.05, p995y - p005y, span * 0.25);
  const yDown = p50y < 0 && Math.abs(p005y) > Math.abs(p995y) * 1.5;
  if (yDown) {
    return {
      sourceRight: [1, 0, 0],
      sourceUp: [0, -1, 0],
      sourceFront: [0, 0, -1],
      pivot: [p50x, p995y, p50z],
      referenceHeight,
    };
  }
  return {
    sourceRight: [1, 0, 0],
    sourceUp: [0, 1, 0],
    sourceFront: [0, 0, 1],
    pivot: [p50x, p005y, p50z],
    referenceHeight,
  };
}

function calibrateFrame(count, posOpa) {
  return collectCalibration(count, (i, pt) => {
    const p4 = i * 4;
    pt[0] = posOpa[p4];
    pt[1] = posOpa[p4 + 1];
    pt[2] = posOpa[p4 + 2];
    return posOpa[p4 + 3];
  });
}

function sampleAshPoints(count, fillPoint) {
  const size = Math.min(count, 3072);
  const samples = new Float32Array(size * 10);
  for (let i = 0; i < size; i++) {
    const idx = Math.floor(((i + 0.5) * count) / size);
    const j = i * 10;
    fillPoint(idx, samples, j);
    samples[j + 9] = 1;
  }
  return samples;
}

function sampleAshGeometry(count, posOpa) {
  return sampleAshPoints(count, (idx, samples, j) => {
    const k = idx * 4;
    samples[j] = posOpa[k];
    samples[j + 1] = posOpa[k + 1];
    samples[j + 2] = posOpa[k + 2];
    samples[j + 6] = posOpa[k + 3];
  });
}

const PRUNE_MIN_ALPHA = 0.012;
const PRUNE_FLOATER_RATIO = 0.14;
const PRUNE_FLOATER_ALPHA = 0.35;
const PRUNE_HARD_RATIO = 0.30;

function pruneVisiblePoints(visibleIds, sortPositions, visibleCount, getAlphaScale) {
  if (visibleCount <= 16) return visibleCount;
  const xs = [], ys = [], zs = [];
  const stride = Math.max(1, Math.ceil(visibleCount / 8192));
  for (let j = 0; j < visibleCount; j += stride) {
    const [a] = getAlphaScale(visibleIds[j]);
    if (a < 0.15) continue;
    const p3 = j * 3;
    xs.push(sortPositions[p3]); ys.push(sortPositions[p3 + 1]); zs.push(sortPositions[p3 + 2]);
  }
  if (xs.length < 16) return visibleCount;
  xs.sort((a, b) => a - b); ys.sort((a, b) => a - b); zs.sort((a, b) => a - b);
  const q = (arr, pct) => arr[Math.floor((arr.length - 1) * pct)];
  const span = Math.max(q(xs, 0.995) - q(xs, 0.005), q(ys, 0.995) - q(ys, 0.005), q(zs, 0.995) - q(zs, 0.005));
  if (!(span > 1e-4)) return visibleCount;
  const floaterLimit = span * PRUNE_FLOATER_RATIO;
  const hardLimit = span * PRUNE_HARD_RATIO;
  let out = 0;
  for (let j = 0; j < visibleCount; j++) {
    const id = visibleIds[j];
    const [alpha, maxScale] = getAlphaScale(id);
    if (!(alpha >= PRUNE_MIN_ALPHA)) continue;
    if (maxScale > hardLimit || (maxScale > floaterLimit && alpha < PRUNE_FLOATER_ALPHA)) continue;
    if (out !== j) {
      visibleIds[out] = id;
      const s3 = j * 3, d3 = out * 3;
      sortPositions[d3] = sortPositions[s3];
      sortPositions[d3 + 1] = sortPositions[s3 + 1];
      sortPositions[d3 + 2] = sortPositions[s3 + 2];
    }
    out++;
  }
  return out;
}

// Unified 3D Bounded-Voxel 26-Connected-Component Outlier Filter (matches moment-merge-core.js).
// Strips disconnected peripheral floor blobs / floating specks for v1 PLY, v2 SOG2, and v4 4DV1.
function filterIsolatedVisiblePoints(visibleIds, sortPositions, visibleCount, getAlpha) {
  if (visibleCount < 64) return visibleCount;
  const xs = [], ys = [], zs = [];
  const stride = Math.max(1, Math.ceil(visibleCount / 8192));
  const collect = minA => {
    xs.length = ys.length = zs.length = 0;
    for (let j = 0; j < visibleCount; j += stride) {
      if (getAlpha(visibleIds[j]) < minA) continue;
      const p3 = j * 3;
      const x = sortPositions[p3], y = sortPositions[p3 + 1], z = sortPositions[p3 + 2];
      if (!Number.isFinite(x + y + z)) continue;
      xs.push(x); ys.push(y); zs.push(z);
    }
  };
  collect(0.15);
  if (xs.length < 32) collect(1 / 255);
  if (xs.length < 16) return visibleCount;
  xs.sort((a, b) => a - b); ys.sort((a, b) => a - b); zs.sort((a, b) => a - b);
  const qLo = Math.floor((xs.length - 1) * 0.005);
  const qHi = Math.floor((xs.length - 1) * 0.995);
  const loX = xs[qLo], hiX = xs[qHi];
  const loY = ys[qLo], hiY = ys[qHi];
  const loZ = zs[qLo], hiZ = zs[qHi];
  const coreSpan = Math.max(hiX - loX, hiY - loY, hiZ - loZ);
  if (!(coreSpan > 1e-4)) return visibleCount;

  const voxel = coreSpan * (visibleCount < 4096 ? 0.06 : 0.038);
  const invV = 1 / voxel;
  const pad = coreSpan * 0.75;
  const gMinX = loX - pad, gMinY = loY - pad, gMinZ = loZ - pad;
  const nx = Math.min(96, Math.max(1, Math.ceil((hiX - loX + 2 * pad) * invV) + 1));
  const ny = Math.min(96, Math.max(1, Math.ceil((hiY - loY + 2 * pad) * invV) + 1));
  const nz = Math.min(96, Math.max(1, Math.ceil((hiZ - loZ + 2 * pad) * invV) + 1));
  const nxy = nx * ny;
  const totalCells = nxy * nz;
  const counts = new Uint32Array(totalCells);
  const occupied = [];

  for (let j = 0; j < visibleCount; j++) {
    const p3 = j * 3;
    const gx = Math.floor((sortPositions[p3] - gMinX) * invV);
    const gy = Math.floor((sortPositions[p3 + 1] - gMinY) * invV);
    const gz = Math.floor((sortPositions[p3 + 2] - gMinZ) * invV);
    if (gx < 0 || gx >= nx || gy < 0 || gy >= ny || gz < 0 || gz >= nz) continue;
    const cell = gx + gy * nx + gz * nxy;
    if (counts[cell] === 0) occupied.push(cell);
    counts[cell]++;
  }
  if (occupied.length === 0) return visibleCount;

  const compId = new Int32Array(totalCells);
  const compSizes = [0];
  const queue = new Int32Array(occupied.length);
  let curComp = 0;
  let maxCompPts = 0;

  for (let idx = 0; idx < occupied.length; idx++) {
    const startCell = occupied[idx];
    if (compId[startCell] !== 0) continue;
    curComp++;
    let head = 0, tail = 0;
    queue[tail++] = startCell;
    compId[startCell] = curComp;
    let pts = 0;
    while (head < tail) {
      const c = queue[head++];
      pts += counts[c];
      const gz = (c / nxy) | 0;
      const rem = c - gz * nxy;
      const gy = (rem / nx) | 0;
      const gx = rem - gy * nx;
      const x0 = gx > 0 ? gx - 1 : 0, x1 = gx + 1 < nx ? gx + 1 : nx - 1;
      const y0 = gy > 0 ? gy - 1 : 0, y1 = gy + 1 < ny ? gy + 1 : ny - 1;
      const z0 = gz > 0 ? gz - 1 : 0, z1 = gz + 1 < nz ? gz + 1 : nz - 1;
      for (let z = z0; z <= z1; z++) {
        const zOff = z * nxy;
        for (let y = y0; y <= y1; y++) {
          const yzOff = zOff + y * nx;
          for (let x = x0; x <= x1; x++) {
            const nb = yzOff + x;
            if (counts[nb] > 0 && compId[nb] === 0) {
              compId[nb] = curComp;
              queue[tail++] = nb;
            }
          }
        }
      }
    }
    compSizes.push(pts);
    if (pts > maxCompPts) maxCompPts = pts;
  }

  if (maxCompPts < visibleCount * 0.35) return visibleCount;
  const keepThresh = Math.max(64, Math.floor(maxCompPts * 0.02));
  const keepCell = new Uint8Array(totalCells);
  for (let idx = 0; idx < occupied.length; idx++) {
    const c = occupied[idx];
    if (compSizes[compId[c]] >= keepThresh) keepCell[c] = 1;
  }

  let out = 0;
  for (let j = 0; j < visibleCount; j++) {
    const s3 = j * 3;
    const gx = Math.floor((sortPositions[s3] - gMinX) * invV);
    const gy = Math.floor((sortPositions[s3 + 1] - gMinY) * invV);
    const gz = Math.floor((sortPositions[s3 + 2] - gMinZ) * invV);
    if (gx < 0 || gx >= nx || gy < 0 || gy >= ny || gz < 0 || gz >= nz) continue;
    if (!keepCell[gx + gy * nx + gz * nxy]) continue;
    if (out !== j) {
      visibleIds[out] = visibleIds[j];
      const d3 = out * 3;
      sortPositions[d3] = sortPositions[s3];
      sortPositions[d3 + 1] = sortPositions[s3 + 1];
      sortPositions[d3 + 2] = sortPositions[s3 + 2];
    }
    out++;
  }
  return out > 0 ? out : visibleCount;
}

function parsePlyFrame(buffer, cameraBack = [0, 0, 1], needCalibration = false, forceFloat32 = false, pruneFloaters = false, filterIsolated = false) {
  const t0 = performance.now();
  const meta = format.parsePlyHeader(buffer);
  const { count, start, stride, numProps, allFloat32, shCoeffs, shStride } = meta;
  const rows = Math.max(1, Math.ceil(count / TEX_WIDTH));
  const texels = rows * TEX_WIDTH;
  const AttrArray = HAS_F16 && !forceFloat32 ? Float16Array : Float32Array;
  const posOpa = new Float32Array(texels * 4);
  const quat = new AttrArray(texels * 4);
  const scaleSigma = new AttrArray(texels * 4);
  const colorCenter = new AttrArray(texels * 4);
  const shRows = shCoeffs > 0 ? Math.max(1, Math.ceil((count * shStride) / TEX_WIDTH)) : 1;
  const shData = shCoeffs > 0 ? new AttrArray(shRows * TEX_WIDTH * 4) : new AttrArray(4);

  let visibleIds = new Uint32Array(count);
  let sortPositions = new Float32Array(count * 3);
  let visibleCount = 0;
  const minAlpha = 1 / 255;
  const shFloatsPerGaussian = shStride * 4;

  if (allFloat32) {
    let floats;
    if (start % 4 === 0) {
      floats = new Float32Array(buffer, start, count * numProps);
    } else {
      const aligned = buffer.slice(start, start + count * stride);
      floats = new Float32Array(aligned);
    }
    const [ix, iy, iz] = meta.xyz.map(p => p.index);
    const [ir0, ir1, ir2, ir3] = meta.rot.map(p => p.index);
    const [is0, is1, is2] = meta.scale.map(p => p.index);
    const [ic0, ic1, ic2] = meta.dc.map(p => p.index);
    const iopa = meta.opacity.index;
    const shIdx = Int32Array.from(meta.shProps, p => p.index);
    const shContiguous = shCoeffs > 0 && shIdx.every((v, k) => v === shIdx[0] + k);
    const shStart = shCoeffs > 0 ? shIdx[0] : 0;

    for (let i = 0; i < count; i++) {
      const row = i * numProps;
      const p4 = i * 4;
      const x = floats[row + ix];
      const y = floats[row + iy];
      const z = floats[row + iz];
      const q0 = floats[row + ir0];
      const q1 = floats[row + ir1];
      const q2 = floats[row + ir2];
      const q3 = floats[row + ir3];
      const sx = Math.exp(floats[row + is0]);
      const sy = Math.exp(floats[row + is1]);
      const sz = Math.exp(floats[row + is2]);
      const r = 0.5 + SH_DC * floats[row + ic0];
      const g = 0.5 + SH_DC * floats[row + ic1];
      const b = 0.5 + SH_DC * floats[row + ic2];
      const alpha = 1 / (1 + Math.exp(-floats[row + iopa]));
      const len = Math.sqrt(q0 * q0 + q1 * q1 + q2 * q2 + q3 * q3);

      if (!len || !Number.isFinite(x + y + z + sx + sy + sz + r + g + b + alpha)) {
        posOpa[p4 + 3] = 0;
        quat[p4] = 1;
        continue;
      }

      const invLen = 1 / len;
      posOpa[p4] = x;
      posOpa[p4 + 1] = y;
      posOpa[p4 + 2] = z;
      posOpa[p4 + 3] = alpha;

      quat[p4] = q0 * invLen;
      quat[p4 + 1] = q1 * invLen;
      quat[p4 + 2] = q2 * invLen;
      quat[p4 + 3] = q3 * invLen;

      scaleSigma[p4] = sx;
      scaleSigma[p4 + 1] = sy;
      scaleSigma[p4 + 2] = sz;

      colorCenter[p4] = r;
      colorCenter[p4 + 1] = g;
      colorCenter[p4 + 2] = b;

      if (shCoeffs > 0) {
        const shBase = i * shFloatsPerGaussian;
        if (shContiguous) {
          const rBase = row + shStart;
          const gBase = rBase + shCoeffs;
          const bBase = gBase + shCoeffs;
          for (let k = 0; k < shCoeffs; k++) {
            const dst = shBase + k * 3;
            shData[dst] = floats[rBase + k];
            shData[dst + 1] = floats[gBase + k];
            shData[dst + 2] = floats[bBase + k];
          }
        } else {
          let shOk = true;
          for (let k = 0; k < shCoeffs; k++) {
            const v0 = floats[row + shIdx[k]];
            const v1 = floats[row + shIdx[shCoeffs + k]];
            const v2 = floats[row + shIdx[shCoeffs * 2 + k]];
            if (!Number.isFinite(v0) || !Number.isFinite(v1) || !Number.isFinite(v2)) {
              shOk = false;
              break;
            }
            const dst = shBase + k * 3;
            shData[dst] = v0;
            shData[dst + 1] = v1;
            shData[dst + 2] = v2;
          }
          if (!shOk) {
            posOpa[p4 + 3] = 0;
            continue;
          }
        }
      }

      if (alpha >= minAlpha) {
        visibleIds[visibleCount] = i;
        const p3 = visibleCount * 3;
        sortPositions[p3] = x;
        sortPositions[p3 + 1] = y;
        sortPositions[p3 + 2] = z;
        visibleCount++;
      }
    }
  } else {
    const data = new DataView(buffer);
    const [px, py, pz] = meta.xyz;
    const [pr0, pr1, pr2, pr3] = meta.rot;
    const [ps0, ps1, ps2] = meta.scale;
    const [pc0, pc1, pc2] = meta.dc;
    const popa = meta.opacity;
    const shProps = meta.shProps;

    for (let i = 0; i < count; i++) {
      const row = start + i * stride;
      const p4 = i * 4;
      const x = readProp(data, row, px);
      const y = readProp(data, row, py);
      const z = readProp(data, row, pz);
      const q0 = readProp(data, row, pr0);
      const q1 = readProp(data, row, pr1);
      const q2 = readProp(data, row, pr2);
      const q3 = readProp(data, row, pr3);
      const sx = Math.exp(readProp(data, row, ps0));
      const sy = Math.exp(readProp(data, row, ps1));
      const sz = Math.exp(readProp(data, row, ps2));
      const r = 0.5 + SH_DC * readProp(data, row, pc0);
      const g = 0.5 + SH_DC * readProp(data, row, pc1);
      const b = 0.5 + SH_DC * readProp(data, row, pc2);
      const alpha = 1 / (1 + Math.exp(-readProp(data, row, popa)));
      const len = Math.hypot(q0, q1, q2, q3);

      if (
        !len || !Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z) ||
        !Number.isFinite(sx) || !Number.isFinite(sy) || !Number.isFinite(sz) ||
        !Number.isFinite(r) || !Number.isFinite(g) || !Number.isFinite(b) ||
        !Number.isFinite(alpha)
      ) {
        posOpa[p4 + 3] = 0;
        quat[p4] = 1;
        continue;
      }

      const invLen = 1 / len;
      posOpa[p4] = x;
      posOpa[p4 + 1] = y;
      posOpa[p4 + 2] = z;
      posOpa[p4 + 3] = alpha;

      quat[p4] = q0 * invLen;
      quat[p4 + 1] = q1 * invLen;
      quat[p4 + 2] = q2 * invLen;
      quat[p4 + 3] = q3 * invLen;

      scaleSigma[p4] = sx;
      scaleSigma[p4 + 1] = sy;
      scaleSigma[p4 + 2] = sz;

      colorCenter[p4] = r;
      colorCenter[p4 + 1] = g;
      colorCenter[p4 + 2] = b;

      if (shCoeffs > 0) {
        const shBase = i * shFloatsPerGaussian;
        let shOk = true;
        for (let k = 0; k < shCoeffs; k++) {
          const v0 = readProp(data, row, shProps[k]);
          const v1 = readProp(data, row, shProps[shCoeffs + k]);
          const v2 = readProp(data, row, shProps[shCoeffs * 2 + k]);
          if (!Number.isFinite(v0) || !Number.isFinite(v1) || !Number.isFinite(v2)) {
            shOk = false;
            break;
          }
          const dst = shBase + k * 3;
          shData[dst] = v0;
          shData[dst + 1] = v1;
          shData[dst + 2] = v2;
        }
        if (!shOk) {
          posOpa[p4 + 3] = 0;
          continue;
        }
      }

      if (alpha >= minAlpha) {
        visibleIds[visibleCount] = i;
        const p3 = visibleCount * 3;
        sortPositions[p3] = x;
        sortPositions[p3 + 1] = y;
        sortPositions[p3 + 2] = z;
        visibleCount++;
      }
    }
  }

  if (filterIsolated && visibleCount > 0) {
    visibleCount = filterIsolatedVisiblePoints(visibleIds, sortPositions, visibleCount, id => posOpa[id * 4 + 3]);
  }
  if (pruneFloaters && visibleCount > 0) {
    visibleCount = pruneVisiblePoints(visibleIds, sortPositions, visibleCount, id => {
      const p4 = id * 4;
      return [posOpa[p4 + 3], Math.max(scaleSigma[p4], scaleSigma[p4 + 1], scaleSigma[p4 + 2])];
    });
  }
  if (visibleCount < count) {
    visibleIds = visibleIds.slice(0, visibleCount);
    sortPositions = sortPositions.slice(0, visibleCount * 3);
  }
  const alphaHistogram = buildAlphaHistogram(visibleIds, visibleCount, id => posOpa[id * 4 + 3]);
  const scoreSummary = buildScoreSummary(visibleIds, visibleCount, sortPositions, (id, out) => {
    const p4 = id * 4;
    out[0] = posOpa[p4 + 3];
    out[1] = scaleSigma[p4];
    out[2] = scaleSigma[p4 + 1];
    out[3] = scaleSigma[p4 + 2];
  });

  const t1 = performance.now();
  const order = sortDepths(visibleIds, sortPositions, visibleCount, cameraBack, decodeScratch);
  const t2 = performance.now();

  return {
    count,
    visibleCount,
    rows,
    shCoeffs,
    shStride,
    shRows,
    antialiased: meta.antialiased,
    halfFloat: HAS_F16 && !forceFloat32,
    posOpa,
    quat,
    scaleSigma,
    colorCenter,
    shData,
    sortPositions,
    visibleIds,
    order,
    alphaHistogram,
    scoreSummary,
    sampledGeometry: sampleAshGeometry(count, posOpa),
    calibration: needCalibration ? calibrateFrame(count, posOpa) : null,
    decodeMs: +(t1 - t0).toFixed(2),
    sortMs: +(t2 - t1).toFixed(2),
  };
}

function buildAlphaHistogram(visibleIds, visibleCount, getAlpha) {
  const hist = new Uint32Array(1001);
  for (let i = 0; i < visibleCount; i++) {
    const a = getAlpha(visibleIds[i]);
    const bin = a <= 0 ? 0 : (a >= 1 ? 1000 : Math.min(1000, Math.floor(a * 1000 + 1e-6)));
    hist[bin]++;
  }
  return hist;
}

// Log-scale histogram of visual contribution scores matching tools/converters/prune-gaussians.cjs:
//   score = alpha * sqrt(min(sqrt((sx*sy + sy*sz + sz*sx)/3), 0.05 * coreSpan))
function buildScoreSummary(visibleIds, visibleCount, sortPositions, getAttrs) {
  const BINS = 2048;
  const hist = new Uint32Array(BINS);
  if (visibleCount <= 0) {
    return { coreSpan: 0, hardMaxScale: 0, floaterMaxScale: 0, rCap: 0, logMin: -20, logMax: 0, zeroCount: 0, positiveCount: 0, hist };
  }
  const attr = [0, 0, 0, 0];
  const xs = [], ys = [], zs = [];
  const stride = Math.max(1, Math.ceil(visibleCount / 8192));
  for (let i = 0; i < visibleCount; i += stride) {
    getAttrs(visibleIds[i], attr);
    if (attr[0] < 0.15) continue;
    const p3 = i * 3;
    xs.push(sortPositions[p3]);
    ys.push(sortPositions[p3 + 1]);
    zs.push(sortPositions[p3 + 2]);
  }
  let coreSpan = 0;
  if (xs.length >= 16) {
    xs.sort((a, b) => a - b);
    ys.sort((a, b) => a - b);
    zs.sort((a, b) => a - b);
    const q = (arr, pct) => arr[Math.floor((arr.length - 1) * pct)];
    coreSpan = Math.max(
      q(xs, 0.995) - q(xs, 0.005),
      q(ys, 0.995) - q(ys, 0.005),
      q(zs, 0.995) - q(zs, 0.005)
    );
  }
  const hardMaxScale = coreSpan > 1e-4 ? coreSpan * 0.30 : 0;
  const floaterMaxScale = coreSpan > 1e-4 ? coreSpan * 0.14 : 0;
  const rCap = coreSpan > 1e-4 ? coreSpan * 0.05 : 0;
  const logs = new Float32Array(visibleCount);
  let logMin = Infinity, logMax = -Infinity, zeroCount = 0, positiveCount = 0;
  for (let i = 0; i < visibleCount; i++) {
    getAttrs(visibleIds[i], attr);
    const a = attr[0], sx = attr[1], sy = attr[2], sz = attr[3];
    const sMax = sx > sy ? (sx > sz ? sx : sz) : (sy > sz ? sy : sz);
    if (!(a >= 1 / 255) || (hardMaxScale > 0 && sMax > hardMaxScale) || (floaterMaxScale > 0 && sMax > floaterMaxScale && a < 0.35)) {
      logs[i] = NaN;
      zeroCount++;
      continue;
    }
    const area3 = (sx * sy + sy * sz + sz * sx) / 3;
    const rEff = area3 > 0 ? Math.sqrt(area3) : 0;
    const rClamped = rCap > 0 && rEff > rCap ? rCap : rEff;
    const s = a * Math.sqrt(rClamped);
    if (s > 0) {
      const ls = Math.log2(s);
      logs[i] = ls;
      if (ls < logMin) logMin = ls;
      if (ls > logMax) logMax = ls;
      positiveCount++;
    } else {
      logs[i] = NaN;
      zeroCount++;
    }
  }
  if (!(logMax > logMin)) {
    logMin = Number.isFinite(logMin) ? logMin - 1 : -20;
    logMax = logMin + 2;
  }
  const invSpan = (BINS - 1) / (logMax - logMin);
  for (let i = 0; i < visibleCount; i++) {
    const ls = logs[i];
    if (ls !== ls) continue;
    let b = Math.floor((ls - logMin) * invSpan);
    if (b < 0) b = 0; else if (b >= BINS) b = BINS - 1;
    hist[b]++;
  }
  return { coreSpan, hardMaxScale, floaterMaxScale, rCap, logMin, logMax, zeroCount, positiveCount, hist };
}

const SOG_AXIS_SEGMENTS = 1024;
const SOG_AXIS_INV_FRAC = 1 / 64;

function decodeSogAxis(q16, minVal, span) {
  const v = minVal + (q16 / 65535) * span;
  return v >= 0 ? Math.exp(v) - 1 : 1 - Math.exp(-v);
}

function fillSogAxisLut(table, minVal, span) {
  const step = (64 / 65535) * span;
  for (let k = 0; k <= SOG_AXIS_SEGMENTS; k++) {
    const v = minVal + k * step;
    table[k] = v >= 0 ? Math.exp(v) - 1 : 1 - Math.exp(-v);
  }
}

// Opt-in for cropped solo captures. The top four bits address a 16³ grid
// with a one-cell border. Retain the entire neighbourhood of each dense
// cell, including faint cloth, shoe tips and samples across cell seams.
const CELL_ROW = 18, CELL_LAYER = CELL_ROW * CELL_ROW;
function sogCell(labels, i) {
  return 1 + (labels[i] >>> 12) + CELL_ROW * (1 + (labels[i + 1] >>> 12))
    + CELL_LAYER * (1 + (labels[i + 2] >>> 12));
}

function occupiedSogCells(count, labels, sh0, lut) {
  const totalCells = CELL_LAYER * CELL_ROW;
  const sizes = decodeScratch.cellSizes || (decodeScratch.cellSizes = new Uint32Array(totalCells));
  const solid = decodeScratch.cellSolid || (decodeScratch.cellSolid = new Uint8Array(totalCells));
  const keep = decodeScratch.cellKeep || (decodeScratch.cellKeep = new Uint8Array(totalCells));
  sizes.fill(0);
  solid.fill(0);
  keep.fill(0);
  let visible = 0;
  for (let i = 0; i < count * 4; i += 4) {
    const alpha = lut[sh0[i + 3] * 4 + 3];
    if (!(alpha >= 1 / 255)) continue;
    const cell = sogCell(labels, i);
    sizes[cell]++;
    visible++;
    if (alpha < .15 || solid[cell] >= 12 || ++solid[cell] < 12) continue;
    for (let z = -CELL_LAYER; z <= CELL_LAYER; z += CELL_LAYER) {
      for (let y = -CELL_ROW; y <= CELL_ROW; y += CELL_ROW) {
        const k = cell + z + y;
        keep[k - 1] = keep[k] = keep[k + 1] = 1;
      }
    }
  }
  let rejected = 0;
  for (let i = 0; i < sizes.length; i++) if (!keep[i]) rejected += sizes[i];
  // A sparse or multi-part capture must never lose a large region.
  return rejected > 0 && rejected <= visible * .005 ? keep : null;
}

function parseSogQuantizedFrame(buffer, cameraBack = [0, 0, 1], needCalibration = false, filterIsolated = false, pruneFloaters = false) {
  const t0 = performance.now();
  const { count, shNCount, shCoeffs, quatEncoding, flags, hasShN, rawShStride } = format.parseSogHeader(buffer);
  const view = new DataView(buffer);

  const meansMin = new Float32Array([
    view.getFloat32(16, true),
    view.getFloat32(20, true),
    view.getFloat32(24, true),
  ]);
  const meansMax = new Float32Array([
    view.getFloat32(28, true),
    view.getFloat32(32, true),
    view.getFloat32(36, true),
  ]);
  const lut = new Float32Array(buffer.slice(48, 48 + 4096));

  const rows = Math.max(1, Math.ceil(count / TEX_WIDTH));
  const texels = rows * TEX_WIDTH;
  let off = 48 + 4096;

  const meansLabel = new Uint16Array(texels * 4);
  meansLabel.set(new Uint16Array(buffer, off, count * 4));
  off += count * 8;

  const quatMeta = new Uint8Array(texels * 4);
  quatMeta.set(new Uint8Array(buffer, off, count * 4));
  off += count * 4;

  const scale = new Uint8Array(texels * 4);
  scale.set(new Uint8Array(buffer, off, count * 4));
  off += count * 4;

  const sh0 = new Uint8Array(texels * 4);
  sh0.set(new Uint8Array(buffer, off, count * 4));
  off += count * 4;

  const shStride = hasShN ? rawShStride : 1;
  const shRows = hasShN ? Math.max(1, Math.ceil((shNCount * shStride) / TEX_WIDTH)) : 1;
  const shNCentroids = hasShN ? new Uint8Array(shRows * TEX_WIDTH * 4) : new Uint8Array(4);
  if (hasShN) {
    shNCentroids.set(new Uint8Array(buffer, off, shNCount * rawShStride * 4));
  }

  let visibleIds = new Uint32Array(count);
  let sortPositions = new Float32Array(count * 3);
  let visibleCount = 0;
  const minAlpha = 1 / 255;
  const min0 = meansMin[0], min1 = meansMin[1], min2 = meansMin[2];
  const span0 = meansMax[0] - min0, span1 = meansMax[1] - min1, span2 = meansMax[2] - min2;
  const inv65535 = 1 / 65535;
  const occupied = filterIsolated ? occupiedSogCells(count, meansLabel, sh0, lut) : null;
  const useAxisLut = Number.isFinite(min0 + min1 + min2 + span0 + span1 + span2) &&
    Math.abs(min0) < 20 && Math.abs(min1) < 20 && Math.abs(min2) < 20 &&
    Math.abs(min0 + span0) < 20 && Math.abs(min1 + span1) < 20 && Math.abs(min2 + span2) < 20;

  if (useAxisLut) {
    const tx = decodeScratch.sogLutX || (decodeScratch.sogLutX = new Float32Array(SOG_AXIS_SEGMENTS + 1));
    const ty = decodeScratch.sogLutY || (decodeScratch.sogLutY = new Float32Array(SOG_AXIS_SEGMENTS + 1));
    const tz = decodeScratch.sogLutZ || (decodeScratch.sogLutZ = new Float32Array(SOG_AXIS_SEGMENTS + 1));
    fillSogAxisLut(tx, min0, span0);
    fillSogAxisLut(ty, min1, span1);
    fillSogAxisLut(tz, min2, span2);
    for (let i = 0; i < count; i++) {
      const p4 = i * 4;
      const alpha = lut[sh0[p4 + 3] * 4 + 3];
      if (!(alpha >= minAlpha)) continue;
      if (occupied && !occupied[sogCell(meansLabel, p4)]) continue;

      const qx = meansLabel[p4];
      const qy = meansLabel[p4 + 1];
      const qz = meansLabel[p4 + 2];
      const ix = qx >>> 6;
      const iy = qy >>> 6;
      const iz = qz >>> 6;
      const x = tx[ix] + (tx[ix + 1] - tx[ix]) * ((qx & 63) * SOG_AXIS_INV_FRAC);
      const y = ty[iy] + (ty[iy + 1] - ty[iy]) * ((qy & 63) * SOG_AXIS_INV_FRAC);
      const z = tz[iz] + (tz[iz + 1] - tz[iz]) * ((qz & 63) * SOG_AXIS_INV_FRAC);

      visibleIds[visibleCount] = i;
      const p3 = visibleCount * 3;
      sortPositions[p3] = x;
      sortPositions[p3 + 1] = y;
      sortPositions[p3 + 2] = z;
      visibleCount++;
    }
  } else {
    for (let i = 0; i < count; i++) {
      const p4 = i * 4;
      const alpha = lut[sh0[p4 + 3] * 4 + 3];
      if (!(alpha >= minAlpha)) continue;

      if (occupied && !occupied[sogCell(meansLabel, p4)]) continue;
      const vx = min0 + meansLabel[p4] * inv65535 * span0;
      const vy = min1 + meansLabel[p4 + 1] * inv65535 * span1;
      const vz = min2 + meansLabel[p4 + 2] * inv65535 * span2;
      const x = vx >= 0 ? Math.exp(vx) - 1 : 1 - Math.exp(-vx);
      const y = vy >= 0 ? Math.exp(vy) - 1 : 1 - Math.exp(-vy);
      const z = vz >= 0 ? Math.exp(vz) - 1 : 1 - Math.exp(-vz);
      if (!Number.isFinite(x + y + z)) continue;

      visibleIds[visibleCount] = i;
      const p3 = visibleCount * 3;
      sortPositions[p3] = x;
      sortPositions[p3 + 1] = y;
      sortPositions[p3 + 2] = z;
      visibleCount++;
    }
  }

  if (filterIsolated && visibleCount > 0) {
    visibleCount = filterIsolatedVisiblePoints(visibleIds, sortPositions, visibleCount, id => lut[sh0[id * 4 + 3] * 4 + 3]);
  }
  if (pruneFloaters && visibleCount > 0) {
    visibleCount = pruneVisiblePoints(visibleIds, sortPositions, visibleCount, id => {
      const p4 = id * 4;
      const a = lut[sh0[p4 + 3] * 4 + 3];
      const ms = Math.max(lut[scale[p4] * 4], lut[scale[p4 + 1] * 4], lut[scale[p4 + 2] * 4]);
      return [a, ms];
    });
  }
  if (visibleCount < count) {
    visibleIds = visibleIds.slice(0, visibleCount);
    sortPositions = sortPositions.slice(0, visibleCount * 3);
  }
  const alphaHistogram = buildAlphaHistogram(visibleIds, visibleCount, id => lut[sh0[id * 4 + 3] * 4 + 3]);
  const scoreSummary = buildScoreSummary(visibleIds, visibleCount, sortPositions, (id, out) => {
    const p4 = id * 4;
    out[0] = lut[sh0[p4 + 3] * 4 + 3];
    out[1] = lut[scale[p4] * 4];
    out[2] = lut[scale[p4 + 1] * 4];
    out[3] = lut[scale[p4 + 2] * 4];
  });

  const calibration = needCalibration
    ? collectCalibration(count, (idx, pt) => {
        const p4 = idx * 4;
        pt[0] = decodeSogAxis(meansLabel[p4], min0, span0);
        pt[1] = decodeSogAxis(meansLabel[p4 + 1], min1, span1);
        pt[2] = decodeSogAxis(meansLabel[p4 + 2], min2, span2);
        return lut[sh0[p4 + 3] * 4 + 3];
      })
    : null;

  const sampledGeometry = sampleAshPoints(count, (idx, samples, j) => {
    const p4 = idx * 4;
    samples[j] = decodeSogAxis(meansLabel[p4], min0, span0);
    samples[j + 1] = decodeSogAxis(meansLabel[p4 + 1], min1, span1);
    samples[j + 2] = decodeSogAxis(meansLabel[p4 + 2], min2, span2);
    samples[j + 6] = occupied && !occupied[sogCell(meansLabel, p4)] ? 0 : lut[sh0[p4 + 3] * 4 + 3];
  });

  const t1 = performance.now();
  const order = sortDepths(visibleIds, sortPositions, visibleCount, cameraBack, decodeScratch);
  const t2 = performance.now();

  return {
    quantized: true,
    count,
    visibleCount,
    rows,
    shCoeffs,
    shStride,
    shRows,
    shNCount,
    quatEncoding,
    flags,
    antialiased: (flags & 2) !== 0,
    meansMin,
    meansMax,
    lut,
    meansLabel,
    quatMeta,
    scale,
    sh0,
    shNCentroids,
    sortPositions,
    visibleIds,
    order,
    alphaHistogram,
    scoreSummary,
    sampledGeometry,
    calibration,
    decodeMs: +(t1 - t0).toFixed(2),
    sortMs: +(t2 - t1).toFixed(2),
  };
}

function parseChunk4dvFrame(buffer, cameraBack = [0, 0, 1], needCalibration = false, pruneFloaters = false, filterIsolated = false) {
  const t0 = performance.now();
  const { count, chunkCount, flags, shCoeffs, shDim, chunksBytes, packedBytes, rawShBytes } = format.parseChunkHeader(buffer);

  const chunkRows = Math.max(1, Math.ceil(chunkCount / CHUNK4DV_ROW_CHUNKS));
  const chunks = new Float32Array(chunkRows * CHUNK4DV_ROW_CHUNKS * CHUNK4DV_FLOATS);
  let off = 32;
  chunks.set(new Float32Array(buffer, off, chunkCount * CHUNK4DV_FLOATS));
  off += chunksBytes;

  const rows = Math.max(1, Math.ceil(count / TEX_WIDTH));
  const packed = new Uint32Array(rows * TEX_WIDTH * 4);
  packed.set(new Uint32Array(buffer, off, count * 4));
  off += packedBytes;

  const hasSh = shCoeffs > 0;
  const shStride = hasSh ? Math.ceil(shDim / 4) : 1;
  const shRows = hasSh ? Math.max(1, Math.ceil((count * shStride) / TEX_WIDTH)) : 1;
  const shData = hasSh ? new Uint8Array(shRows * TEX_WIDTH * 4) : new Uint8Array(4);
  if (hasSh) {
    const rawSh = new Uint8Array(buffer, off, rawShBytes);
    const dstRowBytes = shStride * 4;
    for (let i = 0; i < count; i++) {
      const s = i * shDim;
      const d = i * dstRowBytes;
      for (let k = 0; k < shDim; k++) shData[d + k] = rawSh[s + k];
    }
  }

  let visibleIds = new Uint32Array(count);
  let sortPositions = new Float32Array(count * 3);
  let visibleCount = 0;
  const minAlpha = 1 / 255;
  const inv2047 = 1 / 2047;
  const inv1023 = 1 / 1023;
  const inv255 = 1 / 255;

  for (let i = 0; i < count; i++) {
    const p4 = i * 4;
    const alpha = (packed[p4 + 3] & 255) * inv255;
    if (!(alpha >= minAlpha)) continue;

    const c = (i >>> 8) * CHUNK4DV_FLOATS;
    const posWord = packed[p4];
    const x = chunks[c] + (chunks[c + 3] - chunks[c]) * ((posWord >>> 21) * inv2047);
    const y = chunks[c + 1] + (chunks[c + 4] - chunks[c + 1]) * (((posWord >>> 11) & 1023) * inv1023);
    const z = chunks[c + 2] + (chunks[c + 5] - chunks[c + 2]) * ((posWord & 2047) * inv2047);
    if (!Number.isFinite(x + y + z)) continue;

    visibleIds[visibleCount] = i;
    const p3 = visibleCount * 3;
    sortPositions[p3] = x;
    sortPositions[p3 + 1] = y;
    sortPositions[p3 + 2] = z;
    visibleCount++;
  }

  if (filterIsolated && visibleCount > 0) {
    visibleCount = filterIsolatedVisiblePoints(visibleIds, sortPositions, visibleCount, id => (packed[id * 4 + 3] & 255) * inv255);
  }
  if (pruneFloaters && visibleCount > 0) {
    visibleCount = pruneVisiblePoints(visibleIds, sortPositions, visibleCount, id => {
      const p4 = id * 4;
      const c = (id >>> 8) * CHUNK4DV_FLOATS;
      const sw = packed[p4 + 2];
      const lx = chunks[c + 6] + (chunks[c + 9] - chunks[c + 6]) * ((sw >>> 21) * inv2047);
      const ly = chunks[c + 7] + (chunks[c + 10] - chunks[c + 7]) * (((sw >>> 11) & 1023) * inv1023);
      const lz = chunks[c + 8] + (chunks[c + 11] - chunks[c + 8]) * ((sw & 2047) * inv2047);
      return [(packed[p4 + 3] & 255) * inv255, Math.exp(Math.max(lx, ly, lz))];
    });
  }
  if (visibleCount < count) {
    visibleIds = visibleIds.slice(0, visibleCount);
    sortPositions = sortPositions.slice(0, visibleCount * 3);
  }
  const alphaHistogram = buildAlphaHistogram(visibleIds, visibleCount, id => (packed[id * 4 + 3] & 255) * inv255);
  const scoreSummary = buildScoreSummary(visibleIds, visibleCount, sortPositions, (id, out) => {
    const p4 = id * 4;
    const c = (id >>> 8) * CHUNK4DV_FLOATS;
    const sw = packed[p4 + 2];
    out[0] = (packed[p4 + 3] & 255) * inv255;
    out[1] = Math.exp(chunks[c + 6] + (chunks[c + 9] - chunks[c + 6]) * ((sw >>> 21) * inv2047));
    out[2] = Math.exp(chunks[c + 7] + (chunks[c + 10] - chunks[c + 7]) * (((sw >>> 11) & 1023) * inv1023));
    out[3] = Math.exp(chunks[c + 8] + (chunks[c + 11] - chunks[c + 8]) * ((sw & 2047) * inv2047));
  });

  const fillPoint = (idx, out, offset = 0) => {
    const c = (idx >>> 8) * CHUNK4DV_FLOATS;
    const p4 = idx * 4;
    const posWord = packed[p4];
    out[offset] = chunks[c] + (chunks[c + 3] - chunks[c]) * ((posWord >>> 21) * inv2047);
    out[offset + 1] = chunks[c + 1] + (chunks[c + 4] - chunks[c + 1]) * (((posWord >>> 11) & 1023) * inv1023);
    out[offset + 2] = chunks[c + 2] + (chunks[c + 5] - chunks[c + 2]) * ((posWord & 2047) * inv2047);
    return (packed[p4 + 3] & 255) * inv255;
  };

  const calibration = needCalibration
    ? collectCalibration(count, (idx, pt) => fillPoint(idx, pt, 0))
    : null;

  const sampledGeometry = sampleAshPoints(count, (idx, samples, j) => {
    samples[j + 6] = fillPoint(idx, samples, j);
  });

  const t1 = performance.now();
  const order = sortDepths(visibleIds, sortPositions, visibleCount, cameraBack, decodeScratch);
  const t2 = performance.now();

  return {
    chunk4dv: true,
    count,
    visibleCount,
    rows,
    chunkCount,
    chunkRows,
    shCoeffs,
    shStride,
    shRows,
    flags,
    antialiased: (flags & 2) !== 0,
    chunks,
    packed,
    shData,
    sortPositions,
    visibleIds,
    order,
    alphaHistogram,
    scoreSummary,
    sampledGeometry,
    calibration,
    decodeMs: +(t1 - t0).toFixed(2),
    sortMs: +(t2 - t1).toFixed(2),
  };
}

if (typeof self !== 'undefined' && typeof self.postMessage === 'function') {
  self.onmessageerror = () => self.postMessage({ type: 'messageerror', message: 'Worker 无法读取请求' });
  self.onmessage = async ({ data }) => {
    try {
      if (data.type === 'decode') {
        format ??= await import('./sequence-format.js');
        if (wasmSortReady) { await wasmSortReady; wasmSortReady = null; }
        const { requestId, frameIndex, file, offset, byteLength, codec, cameraBack, needCalibration } = data;
        const buffer = data.payload ?? await file.slice(offset, offset + byteLength).arrayBuffer();
        if (!(buffer instanceof ArrayBuffer) || buffer.byteLength !== byteLength) {
          throw new Error('Invalid frame extent');
        }
        if (codec === 'chunk-4dv') {
          const result = parseChunk4dvFrame(buffer, cameraBack, needCalibration, data.pruneFloaters, data.filterIsolated);
          self.postMessage(
            { type: 'decoded', requestId, frameIndex, ...result },
            [
              result.chunks.buffer,
              result.packed.buffer,
              result.shData.buffer,
              result.sortPositions.buffer,
              result.visibleIds.buffer,
              result.order.buffer,
              result.alphaHistogram.buffer,
              result.scoreSummary.hist.buffer,
              result.sampledGeometry.buffer,
            ]
          );
          return;
        }
        if (codec === 'sog-quantized') {
          const result = parseSogQuantizedFrame(buffer, cameraBack, needCalibration, data.filterIsolated, data.pruneFloaters);
          self.postMessage(
            { type: 'decoded', requestId, frameIndex, ...result },
            [
              result.meansMin.buffer,
              result.meansMax.buffer,
              result.lut.buffer,
              result.meansLabel.buffer,
              result.quatMeta.buffer,
              result.scale.buffer,
              result.sh0.buffer,
              result.shNCentroids.buffer,
              result.sortPositions.buffer,
              result.visibleIds.buffer,
              result.order.buffer,
              result.alphaHistogram.buffer,
              result.scoreSummary.hist.buffer,
              result.sampledGeometry.buffer,
            ]
          );
          return;
        }
        const result = parsePlyFrame(buffer, cameraBack, needCalibration, data.forceFloat32, data.pruneFloaters, data.filterIsolated);
        const quatBuf = result.quat.buffer;
        const scaleBuf = result.scaleSigma.buffer;
        const colorBuf = result.colorCenter.buffer;
        const shBuf = result.shData.buffer;
        const message = result.halfFloat ? {
          ...result,
          quat: new Uint16Array(quatBuf),
          scaleSigma: new Uint16Array(scaleBuf),
          colorCenter: new Uint16Array(colorBuf),
          shData: new Uint16Array(shBuf),
        } : result;
        self.postMessage(
          { type: 'decoded', requestId, frameIndex, ...message },
          [
            result.posOpa.buffer,
            quatBuf,
            scaleBuf,
            colorBuf,
            shBuf,
            result.sortPositions.buffer,
            result.visibleIds.buffer,
            result.order.buffer,
            result.alphaHistogram.buffer,
            result.scoreSummary.hist.buffer,
            result.sampledGeometry.buffer,
          ]
        );
      } else if (data.type === 'register') {
        slots.set(data.slotId, {
          frameIndex: data.frameIndex,
          visibleIds: data.visibleIds,
          sortPositions: data.sortPositions,
        });
      } else if (data.type === 'release') {
        slots.delete(data.slotId);
      } else if (data.type === 'sort') {
        if (wasmSortReady) { await wasmSortReady; wasmSortReady = null; }
        const slot = slots.get(data.slotId);
        if (!slot || slot.frameIndex !== data.frameIndex) {
          self.postMessage({ type: 'sort-skipped', requestId: data.requestId, slotId: data.slotId, frameIndex: data.frameIndex });
          return;
        }
        const t0 = performance.now();
        const order = sortDepths(slot.visibleIds, slot.sortPositions, slot.visibleIds.length, data.cameraBack, sortScratch);
        self.postMessage(
          {
            type: 'sorted',
            requestId: data.requestId,
            slotId: data.slotId,
            frameIndex: data.frameIndex,
            order,
            ms: +(performance.now() - t0).toFixed(2),
          },
          [order.buffer]
        );
      } else if (data.type === 'clear') {
        slots.clear();
      }
    } catch (error) {
      const { type: stage, requestId, frameIndex, byteLength, slotId, uploadGen } = data ?? {};
      const detail = { type: 'error', stage, requestId, frameIndex, byteLength, slotId, uploadGen,
        errorName: error?.name, message: error?.message || String(error), stack: error?.stack };
      if (error?.cause != null) {
        try { detail.cause = (await import('./spatial/error-detail.js')).errorDetail(stage, error.cause); }
        catch { detail.cause = { message: String(error.cause) }; }
      }
      self.postMessage(detail);
    }
  };
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { parsePlyHeader: format.parsePlyHeader, parsePlyFrame, parseSogQuantizedFrame, parseChunk4dvFrame, sortDepths, calibrateFrame, sampleAshGeometry };
}

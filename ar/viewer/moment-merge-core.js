'use strict';

/**
 * Clean-Room 3DGS Mass-Preserved Moment-Matching Gaussian Merging Engine.
 *
 * Independently implemented from standard mathematical foundations:
 *   - Stage 1: Conservative low-opacity, floater, and outlier pruning (capped to preserve optical mass).
 *   - Stage 2: Flat typed-array 3D spatial hash grid with adaptive voxel scaling for O(N) local kNN
 *              candidate pair generation (zero per-point JS object allocations).
 *   - Stage 3: Cost-ranked iterative pairwise merging combining Runnalls-style Gaussian KL-divergence
 *              geometric distortion, mass-weighted RGB/SH variance, and visual mass weighting.
 *              Merged Gaussians preserve 0th/1st/2nd spatial moments (mass, mean, covariance) via
 *              Float64 3x3 symmetric Jacobi eigendecomposition -> right-handed unit quaternion
 *              (det(R) = +1) + strictly positive definite scales, with configurable opacity coverage
 *              conservation (optical-depth area conservation by default).
 *
 * Universal classic JS (zero external dependencies):
 *   - Node.js CommonJS via `tools/converters/merge-gaussians.cjs`
 *   - Browser Web Worker via `importScripts('./moment-merge-core.js')`
 */
(function (root) {
  const MIN_VISIBLE_ALPHA = 1 / 255;
  const MAX_ALPHA = 0.996;
  const MIN_SCALE = 1e-6;
  const MIN_VAR = MIN_SCALE * MIN_SCALE;
  const INV_SQRT3 = 1 / Math.sqrt(3);

  const DEFAULTS = Object.freeze({
    // Stage 1 conservative pre-prune
    stage1MinAlpha: 0.01,
    stage1MaxPruneFrac: 0.15,
    floaterScaleRatio: 0.14,
    floaterMaxAlpha: 0.35,
    hardScaleRatio: 0.30,
    outlierBoxMargin: 1.0,
    outlierMaxAlpha: 0.15,
    filterIsolated: false,
    // Stage 2 spatial hash & local neighborhood
    cellScaleFactor: 2.0,
    cellGrowthFactor: 1.5,
    maxCellChecks: 12,
    maxRoundMergeFrac: 0.40,
    maxRounds: 14,
    // Stage 3 cost & moment-matching parameters
    opacityMode: 'optical-area', // 'optical-area' | 'linear-area' | 'transmittance' | 'damped-trans' | 'weighted-avg'
    opacityBoost: 0.20,
    geomWeight: 1.0,
    colorWeight: 12.0,
    shWeight: 2.0,
    massPower: 1.0,
    maxMergedScaleRatio: 0.06,
    klRegScaleRatio: 0.05,
  });

  function estimateCoreBounds(count, pos, alpha) {
    const xs = [];
    const ys = [];
    const zs = [];
    const stride = Math.max(1, Math.ceil(count / 8192));
    for (let i = 0; i < count; i += stride) {
      if (alpha[i] < 0.15) continue;
      const p3 = i * 3;
      const x = pos[p3], y = pos[p3 + 1], z = pos[p3 + 2];
      if (!Number.isFinite(x + y + z)) continue;
      xs.push(x); ys.push(y); zs.push(z);
    }
    if (xs.length < 16) {
      xs.length = ys.length = zs.length = 0;
      for (let i = 0; i < count; i += stride) {
        if (alpha[i] < MIN_VISIBLE_ALPHA) continue;
        const p3 = i * 3;
        const x = pos[p3], y = pos[p3 + 1], z = pos[p3 + 2];
        if (!Number.isFinite(x + y + z)) continue;
        xs.push(x); ys.push(y); zs.push(z);
      }
    }
    if (xs.length < 8) {
      return { span: 0, loX: -Infinity, hiX: Infinity, loY: -Infinity, hiY: Infinity, loZ: -Infinity, hiZ: Infinity };
    }
    xs.sort((a, b) => a - b);
    ys.sort((a, b) => a - b);
    zs.sort((a, b) => a - b);
    const q = (arr, pct) => arr[Math.floor((arr.length - 1) * pct)];
    const loX = q(xs, 0.005), hiX = q(xs, 0.995);
    const loY = q(ys, 0.005), hiY = q(ys, 0.995);
    const loZ = q(zs, 0.005), hiZ = q(zs, 0.995);
    const span = Math.max(hiX - loX, hiY - loY, hiZ - loZ);
    return { span, loX, hiX, loY, hiY, loZ, hiZ };
  }

  /**
   * Convert unit quaternion [w, x, y, z] + positive scales (sx, sy, sz)
   * to symmetric 3x3 covariance Sigma = R diag(sx^2, sy^2, sz^2) R^T.
   * Column-major rotation axes match `ar/gaussian-renderer.js::axes(q)`.
   */
  function quatScaleToCov(qw, qx, qy, qz, sx, sy, sz, out, off) {
    const invLen = 1 / (Math.hypot(qw, qx, qy, qz) || 1);
    const w = qw * invLen, x = qx * invLen, y = qy * invLen, z = qz * invLen;
    const xx = x * x, yy = y * y, zz = z * z;
    const xy = x * y, xz = x * z, yz = y * z;
    const wx = w * x, wy = w * y, wz = w * z;

    // Columns of R = axes(q)
    const r00 = 1 - 2 * (yy + zz), r10 = 2 * (xy + wz),     r20 = 2 * (xz - wy);
    const r01 = 2 * (xy - wz),     r11 = 1 - 2 * (xx + zz), r21 = 2 * (yz + wx);
    const r02 = 2 * (xz + wy),     r12 = 2 * (yz - wx),     r22 = 1 - 2 * (xx + yy);

    const v0 = sx * sx, v1 = sy * sy, v2 = sz * sz;
    out[off + 0] = v0 * r00 * r00 + v1 * r01 * r01 + v2 * r02 * r02; // c00
    out[off + 1] = v0 * r00 * r10 + v1 * r01 * r11 + v2 * r02 * r12; // c01
    out[off + 2] = v0 * r00 * r20 + v1 * r01 * r21 + v2 * r02 * r22; // c02
    out[off + 3] = v0 * r10 * r10 + v1 * r11 * r11 + v2 * r12 * r12; // c11
    out[off + 4] = v0 * r10 * r20 + v1 * r11 * r21 + v2 * r12 * r22; // c12
    out[off + 5] = v0 * r20 * r20 + v1 * r21 * r21 + v2 * r22 * r22; // c22
  }

  /**
   * Convert right-handed orthonormal 3x3 matrix R (columns [r00,r10,r20], [r01,r11,r21], [r02,r12,r22])
   * to unit quaternion [w, x, y, z] with w >= 0 via Shepperd's 4-branch method.
   */
  function rotMatrixToQuat(r00, r01, r02, r10, r11, r12, r20, r21, r22, out, off) {
    const tr = r00 + r11 + r22;
    let w, x, y, z;
    if (tr > 0) {
      const s = 2 * Math.sqrt(Math.max(1e-30, tr + 1));
      w = 0.25 * s;
      x = (r21 - r12) / s;
      y = (r02 - r20) / s;
      z = (r10 - r01) / s;
    } else if (r00 > r11 && r00 > r22) {
      const s = 2 * Math.sqrt(Math.max(1e-30, 1 + r00 - r11 - r22));
      w = (r21 - r12) / s;
      x = 0.25 * s;
      y = (r01 + r10) / s;
      z = (r02 + r20) / s;
    } else if (r11 > r22) {
      const s = 2 * Math.sqrt(Math.max(1e-30, 1 + r11 - r00 - r22));
      w = (r02 - r20) / s;
      x = (r01 + r10) / s;
      y = 0.25 * s;
      z = (r12 + r21) / s;
    } else {
      const s = 2 * Math.sqrt(Math.max(1e-30, 1 + r22 - r00 - r11));
      w = (r10 - r01) / s;
      x = (r02 + r20) / s;
      y = (r12 + r21) / s;
      z = 0.25 * s;
    }
    let len = Math.hypot(w, x, y, z);
    if (!(len > 0) || !Number.isFinite(len)) {
      out[off] = 1; out[off + 1] = 0; out[off + 2] = 0; out[off + 3] = 0;
      return;
    }
    const sign = w < 0 ? -1 : 1;
    const inv = sign / len;
    out[off] = w * inv;
    out[off + 1] = x * inv;
    out[off + 2] = y * inv;
    out[off + 3] = z * inv;
  }

  /**
   * Stable Float64 Jacobi eigendecomposition of symmetric 3x3 covariance matrix
   * [c00, c01, c02, c11, c12, c22] -> right-handed unit quaternion + positive definite scales.
   * Writes scales [sx, sy, sz] to `scaleOut[scaleOff..]` and quat [w, x, y, z] to `quatOut[quatOff..]`.
   */
  function decomposeSym3x3ToQuatScale(c00, c01, c02, c11, c12, c22, scaleOut, scaleOff, quatOut, quatOff, maxScale = Infinity) {
    let a00 = Number.isFinite(c00) ? c00 : MIN_VAR;
    let a01 = Number.isFinite(c01) ? c01 : 0;
    let a02 = Number.isFinite(c02) ? c02 : 0;
    let a11 = Number.isFinite(c11) ? c11 : MIN_VAR;
    let a12 = Number.isFinite(c12) ? c12 : 0;
    let a22 = Number.isFinite(c22) ? c22 : MIN_VAR;

    // Eigenvector columns v_i = [v0i, v1i, v2i], initialized to I_3
    let v00 = 1, v01 = 0, v02 = 0;
    let v10 = 0, v11 = 1, v12 = 0;
    let v20 = 0, v21 = 0, v22 = 1;

    const scaleTol = Math.max(1e-30, (Math.abs(a00) + Math.abs(a11) + Math.abs(a22)) * 1e-14);

    for (let iter = 0; iter < 18; iter++) {
      const m01 = Math.abs(a01), m02 = Math.abs(a02), m12 = Math.abs(a12);
      const maxOff = m01 >= m02 ? (m01 >= m12 ? m01 : m12) : (m02 >= m12 ? m02 : m12);
      if (maxOff <= scaleTol) break;

      if (m01 >= m02 && m01 >= m12) {
        const theta = (a11 - a00) / (2 * a01);
        const t = (theta >= 0 ? 1 : -1) / (Math.abs(theta) + Math.sqrt(1 + theta * theta));
        const c = 1 / Math.sqrt(1 + t * t);
        const s = t * c;
        const tau = s / (1 + c);
        const h = t * a01;
        a00 -= h; a11 += h; a01 = 0;
        const n02 = a02 - s * (a12 + tau * a02);
        const n12 = a12 + s * (a02 - tau * a12);
        a02 = n02; a12 = n12;
        const nv00 = v00 - s * (v01 + tau * v00), nv01 = v01 + s * (v00 - tau * v01);
        const nv10 = v10 - s * (v11 + tau * v10), nv11 = v11 + s * (v10 - tau * v11);
        const nv20 = v20 - s * (v21 + tau * v20), nv21 = v21 + s * (v20 - tau * v21);
        v00 = nv00; v01 = nv01; v10 = nv10; v11 = nv11; v20 = nv20; v21 = nv21;
      } else if (m02 >= m12) {
        const theta = (a22 - a00) / (2 * a02);
        const t = (theta >= 0 ? 1 : -1) / (Math.abs(theta) + Math.sqrt(1 + theta * theta));
        const c = 1 / Math.sqrt(1 + t * t);
        const s = t * c;
        const tau = s / (1 + c);
        const h = t * a02;
        a00 -= h; a22 += h; a02 = 0;
        const n01 = a01 - s * (a12 + tau * a01);
        const n12 = a12 + s * (a01 - tau * a12);
        a01 = n01; a12 = n12;
        const nv00 = v00 - s * (v02 + tau * v00), nv02 = v02 + s * (v00 - tau * v02);
        const nv10 = v10 - s * (v12 + tau * v10), nv12 = v12 + s * (v10 - tau * v12);
        const nv20 = v20 - s * (v22 + tau * v20), nv22 = v22 + s * (v20 - tau * v22);
        v00 = nv00; v02 = nv02; v10 = nv10; v12 = nv12; v20 = nv20; v22 = nv22;
      } else {
        const theta = (a22 - a11) / (2 * a12);
        const t = (theta >= 0 ? 1 : -1) / (Math.abs(theta) + Math.sqrt(1 + theta * theta));
        const c = 1 / Math.sqrt(1 + t * t);
        const s = t * c;
        const tau = s / (1 + c);
        const h = t * a12;
        a11 -= h; a22 += h; a12 = 0;
        const n01 = a01 - s * (a02 + tau * a01);
        const n02 = a02 + s * (a01 - tau * a02);
        a01 = n01; a02 = n02;
        const nv01 = v01 - s * (v02 + tau * v01), nv02 = v02 + s * (v01 - tau * v02);
        const nv11 = v11 - s * (v12 + tau * v11), nv12 = v12 + s * (v11 - tau * v12);
        const nv21 = v21 - s * (v22 + tau * v21), nv22 = v22 + s * (v21 - tau * v22);
        v01 = nv01; v02 = nv02; v11 = nv11; v12 = nv12; v21 = nv21; v22 = nv22;
      }
    }

    // Sort eigenvalues descending: l0 >= l1 >= l2
    let l0 = a00, l1 = a11, l2 = a22;
    if (l0 < l1) {
      let tmp = l0; l0 = l1; l1 = tmp;
      tmp = v00; v00 = v01; v01 = tmp;
      tmp = v10; v10 = v11; v11 = tmp;
      tmp = v20; v20 = v21; v21 = tmp;
    }
    if (l1 < l2) {
      let tmp = l1; l1 = l2; l2 = tmp;
      tmp = v01; v01 = v02; v02 = tmp;
      tmp = v11; v11 = v12; v12 = tmp;
      tmp = v21; v21 = v22; v22 = tmp;
    }
    if (l0 < l1) {
      let tmp = l0; l0 = l1; l1 = tmp;
      tmp = v00; v00 = v01; v01 = tmp;
      tmp = v10; v10 = v11; v11 = tmp;
      tmp = v20; v20 = v21; v21 = tmp;
    }

    // Orthonormalize col 0 & col 1 and guarantee right-handed det(V) = +1 via col2 = col0 x col1
    const len0 = Math.hypot(v00, v10, v20) || 1;
    v00 /= len0; v10 /= len0; v20 /= len0;
    const dot01 = v00 * v01 + v10 * v11 + v20 * v21;
    v01 -= dot01 * v00; v11 -= dot01 * v10; v21 -= dot01 * v20;
    const len1 = Math.hypot(v01, v11, v21);
    if (len1 > 1e-12) {
      v01 /= len1; v11 /= len1; v21 /= len1;
    } else {
      // Fallback orthogonal axis
      if (Math.abs(v00) < 0.9) { v01 = 0; v11 = -v20; v21 = v10; }
      else { v01 = -v20; v11 = 0; v21 = v00; }
      const fl = Math.hypot(v01, v11, v21) || 1;
      v01 /= fl; v11 /= fl; v21 /= fl;
    }
    v02 = v10 * v21 - v20 * v11;
    v12 = v20 * v01 - v00 * v21;
    v22 = v00 * v11 - v10 * v01;
    const len2 = Math.hypot(v02, v12, v22) || 1;
    v02 /= len2; v12 /= len2; v22 /= len2;

    let sx = Math.sqrt(Math.max(MIN_VAR, l0));
    let sy = Math.sqrt(Math.max(MIN_VAR, l1));
    let sz = Math.sqrt(Math.max(MIN_VAR, l2));
    if (Number.isFinite(maxScale) && maxScale > MIN_SCALE) {
      if (sx > maxScale) sx = maxScale;
      if (sy > maxScale) sy = maxScale;
      if (sz > maxScale) sz = maxScale;
    }
    scaleOut[scaleOff + 0] = sx;
    scaleOut[scaleOff + 1] = sy;
    scaleOut[scaleOff + 2] = sz;
    rotMatrixToQuat(v00, v01, v02, v10, v11, v12, v20, v21, v22, quatOut, quatOff);
  }

  /**
   * Rotation-invariant, surfel-safe average projected ellipse area proxy:
   * A = sqrt((sx^2 sy^2 + sy^2 sz^2 + sz^2 sx^2) / 3).
   */
  function projectedArea(sx, sy, sz) {
    const x2 = sx * sx, y2 = sy * sy, z2 = sz * sz;
    return Math.sqrt(Math.max(0, x2 * y2 + y2 * z2 + z2 * x2)) * INV_SQRT3 + 1e-12;
  }

  function opticalDepth(a) {
    const clamped = a < MIN_VISIBLE_ALPHA ? MIN_VISIBLE_ALPHA : (a > MAX_ALPHA ? MAX_ALPHA : a);
    return -Math.log(1 - clamped);
  }

  function computeMassWeight(alpha, sx, sy, sz, opacityMode) {
    const area = projectedArea(sx, sy, sz);
    if (opacityMode === 'optical-area') {
      return opticalDepth(alpha) * area;
    }
    return Math.max(MIN_VISIBLE_ALPHA, alpha) * area;
  }

  function computeMergedAlpha(a1, area1, a2, area2, areaNew, w1, w2, opacityMode, opacityBoost = 0.2) {
    let out;
    if (opacityMode === 'optical-area') {
      const tau1 = opticalDepth(a1);
      const tau2 = opticalDepth(a2);
      const tauNew = (tau1 * area1 + tau2 * area2) / Math.max(1e-12, areaNew);
      out = 1 - Math.exp(-Math.min(12, Math.max(0, tauNew)));
    } else if (opacityMode === 'linear-area') {
      out = (a1 * area1 + a2 * area2) / Math.max(1e-12, areaNew);
    } else if (opacityMode === 'transmittance') {
      out = 1 - (1 - Math.min(MAX_ALPHA, a1)) * (1 - Math.min(MAX_ALPHA, a2));
    } else if (opacityMode === 'damped-trans') {
      const avg = (w1 * a1 + w2 * a2) / Math.max(1e-18, w1 + w2);
      const trans = 1 - (1 - Math.min(MAX_ALPHA, a1)) * (1 - Math.min(MAX_ALPHA, a2));
      // Modulate boost inversely by area expansion ratio so side-by-side pairs stay crisp
      // while stacked/overlapping pairs recover lost transmittance without over-darkening.
      const expand = areaNew / Math.max(1e-12, area1 + area2);
      const overlapFactor = Math.max(0, Math.min(1, 1 - expand));
      const b = Math.max(0, Math.min(1, opacityBoost)) * (0.5 + 0.5 * overlapFactor);
      out = avg + b * (trans - avg);
    } else {
      // 'weighted-avg'
      out = (w1 * a1 + w2 * a2) / Math.max(1e-18, w1 + w2);
    }
    if (!Number.isFinite(out) || out < MIN_VISIBLE_ALPHA) return MIN_VISIBLE_ALPHA;
    return out > MAX_ALPHA ? MAX_ALPHA : out;
  }

  function sym3x3LogDetReg(c00, c01, c02, c11, c12, c22, reg) {
    const d00 = c00 + reg, d11 = c11 + reg, d22 = c22 + reg;
    const det = d00 * (d11 * d22 - c12 * c12)
      - c01 * (c01 * d22 - c12 * c02)
      + c02 * (c01 * c12 - d11 * c02);
    return Math.log(Math.max(1e-36, det));
  }

  function hashCell3D(ix, iy, iz, mask) {
    return (Math.imul(ix, 73856093) ^ Math.imul(iy, 19349663) ^ Math.imul(iz, 83492791)) & mask;
  }

  function nextPow2(n) {
    let p = 1024;
    while (p < n) p <<= 1;
    return p;
  }

  /**
   * Sort indices [0..len-1] by ascending Float32 `costs[idx]` using fast iterative introsort/quicksort.
   */
  function sortIndicesByCost(indices, costs, len) {
    if (len <= 1) return;
    const stackL = new Int32Array(64);
    const stackR = new Int32Array(64);
    let sp = 0;
    stackL[sp] = 0;
    stackR[sp] = len - 1;
    sp++;
    while (sp > 0) {
      sp--;
      let left = stackL[sp];
      let right = stackR[sp];
      while (right - left > 16) {
        const mid = (left + right) >>> 1;
        // Median-of-three pivot
        if (costs[indices[mid]] < costs[indices[left]]) {
          const t = indices[left]; indices[left] = indices[mid]; indices[mid] = t;
        }
        if (costs[indices[right]] < costs[indices[left]]) {
          const t = indices[left]; indices[left] = indices[right]; indices[right] = t;
        }
        if (costs[indices[right]] < costs[indices[mid]]) {
          const t = indices[mid]; indices[mid] = indices[right]; indices[right] = t;
        }
        const pivotCost = costs[indices[mid]];
        let i = left, j = right;
        while (i <= j) {
          while (costs[indices[i]] < pivotCost) i++;
          while (costs[indices[j]] > pivotCost) j--;
          if (i <= j) {
            const t = indices[i]; indices[i] = indices[j]; indices[j] = t;
            i++; j--;
          }
        }
        // Push larger partition, loop on smaller for O(log N) stack depth
        if (j - left < right - i) {
          if (i < right) { stackL[sp] = i; stackR[sp] = right; sp++; }
          right = j;
        } else {
          if (left < j) { stackL[sp] = left; stackR[sp] = j; sp++; }
          left = i;
        }
      }
      // Insertion sort for tiny partitions
      for (let i = left + 1; i <= right; i++) {
        const keyIdx = indices[i];
        const keyCost = costs[keyIdx];
        let j = i - 1;
        while (j >= left && costs[indices[j]] > keyCost) {
          indices[j + 1] = indices[j];
          j--;
        }
        indices[j + 1] = keyIdx;
      }
    }
  }

  /**
   * Main Clean-Room Mass-Preserved Moment-Matching Merging entry point.
   */
  function mergeGaussiansToBudget({
    count,
    pos,
    scale = null,
    logScale = null,
    quat,
    rgb,
    alpha,
    shN = null,
    shDim = 0,
    shStride = 0,
    shLabels = null,
    maxPoints = 0,
    ...opts
  }) {
    const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const cfg = { ...DEFAULTS, ...opts };
    const budget = Math.floor(Number(maxPoints) || 0);
    const activeShDim = shN && shDim > 0 ? shDim : 0;
    const inShStride = activeShDim > 0 ? (shStride > 0 ? shStride : activeShDim) : 0;
    const isolatedRes = cfg.filterIsolated ? buildIsolatedOutlierMask({ count, pos, alpha }) : null;
    const isolatedMask = isolatedRes && isolatedRes.removed > 0 ? isolatedRes.keepMask : null;

    // Fast path: no simplification needed (budget disabled or count <= budget) and no isolated outliers stripped
    if ((!(budget > 0) || count <= budget) && !isolatedMask) {
      const outPos = new Float32Array(count * 3);
      const outScale = new Float32Array(count * 3);
      const outLogScale = new Float32Array(count * 3);
      const outQuat = new Float32Array(count * 4);
      const outRgb = new Float32Array(count * 3);
      const outAlpha = new Float32Array(count);
      const outShN = activeShDim > 0 ? new Float32Array(count * activeShDim) : null;
      const outShLabels = shLabels ? new Uint32Array(count) : null;
      outPos.set(pos.subarray(0, count * 3));
      outRgb.set(rgb.subarray(0, count * 3));
      outAlpha.set(alpha.subarray(0, count));
      if (outShLabels) outShLabels.set(shLabels.subarray(0, count));
      for (let i = 0; i < count; i++) {
        const p3 = i * 3, p4 = i * 4;
        const sx = scale ? Math.max(MIN_SCALE, scale[p3]) : Math.max(MIN_SCALE, Math.exp(logScale[p3]));
        const sy = scale ? Math.max(MIN_SCALE, scale[p3 + 1]) : Math.max(MIN_SCALE, Math.exp(logScale[p3 + 1]));
        const sz = scale ? Math.max(MIN_SCALE, scale[p3 + 2]) : Math.max(MIN_SCALE, Math.exp(logScale[p3 + 2]));
        outScale[p3] = sx; outScale[p3 + 1] = sy; outScale[p3 + 2] = sz;
        outLogScale[p3] = Math.log(sx); outLogScale[p3 + 1] = Math.log(sy); outLogScale[p3 + 2] = Math.log(sz);
        const qw = quat[p4], qx = quat[p4 + 1], qy = quat[p4 + 2], qz = quat[p4 + 3];
        const ql = Math.hypot(qw, qx, qy, qz) || 1;
        outQuat[p4] = qw / ql; outQuat[p4 + 1] = qx / ql; outQuat[p4 + 2] = qy / ql; outQuat[p4 + 3] = qz / ql;
        if (outShN) {
          const sBase = i * inShStride, dBase = i * activeShDim;
          for (let d = 0; d < activeShDim; d++) outShN[dBase + d] = shN[sBase + d];
        }
      }
      const elapsedMs = +((typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0).toFixed(2);
      return {
        count,
        pos: outPos,
        scale: outScale,
        logScale: outLogScale,
        quat: outQuat,
        rgb: outRgb,
        alpha: outAlpha,
        shN: outShN,
        shLabels: outShLabels,
        stats: {
          inputCount: count,
          outputCount: count,
          targetBudget: budget,
          stage1Pruned: 0,
          stage1LowAlpha: 0,
          stage1Floater: 0,
          stage1Outlier: 0,
          stage2PairsEvaluated: 0,
          stage3Merges: 0,
          rounds: 0,
          elapsedMs,
          coreSpan: 0,
          opacityMode: cfg.opacityMode,
          geomWeight: cfg.geomWeight,
          colorWeight: cfg.colorWeight,
        },
      };
    }

    // -------------------------------------------------------------------------
    // Stage 1: Conservative Light Pruning (invalid, floaters, outliers, ultra-low alpha)
    // -------------------------------------------------------------------------
    const bounds = estimateCoreBounds(count, pos, alpha);
    const coreSpan = bounds.span;
    const floaterMaxScale = coreSpan > 1e-4 ? coreSpan * cfg.floaterScaleRatio : Infinity;
    const hardMaxScale = coreSpan > 1e-4 ? coreSpan * cfg.hardScaleRatio : Infinity;
    const maxMergedScale = coreSpan > 1e-4 ? coreSpan * cfg.maxMergedScaleRatio : Infinity;
    const boxPad = coreSpan > 1e-4 ? coreSpan * cfg.outlierBoxMargin : Infinity;
    const outLoX = bounds.loX - boxPad, outHiX = bounds.hiX + boxPad;
    const outLoY = bounds.loY - boxPad, outHiY = bounds.hiY + boxPad;
    const outLoZ = bounds.loZ - boxPad, outHiZ = bounds.hiZ + boxPad;

    const keepStage1 = new Uint8Array(count);
    const lowAlphaCandidates = [];
    let hardRemoved = 0;
    let stage1Floater = 0;
    let stage1Outlier = 0;
    let validCount = 0;

    for (let i = 0; i < count; i++) {
      const p3 = i * 3, p4 = i * 4;
      const x = pos[p3], y = pos[p3 + 1], z = pos[p3 + 2];
      const a = alpha[i];
      const sx = scale ? scale[p3] : Math.exp(logScale[p3]);
      const sy = scale ? scale[p3 + 1] : Math.exp(logScale[p3 + 1]);
      const sz = scale ? scale[p3 + 2] : Math.exp(logScale[p3 + 2]);
      const qw = quat[p4], qx = quat[p4 + 1], qy = quat[p4 + 2], qz = quat[p4 + 3];
      const r = rgb[p3], g = rgb[p3 + 1], b = rgb[p3 + 2];
      const qLen = Math.hypot(qw, qx, qy, qz);
      if (!(a >= MIN_VISIBLE_ALPHA) || !(qLen > 0) || !Number.isFinite(x + y + z + sx + sy + sz + r + g + b + a)) {
        hardRemoved++;
        continue;
      }
      const sMax = sx > sy ? (sx > sz ? sx : sz) : (sy > sz ? sy : sz);
      if (sMax > hardMaxScale || (sMax > floaterMaxScale && a < cfg.floaterMaxAlpha)) {
        stage1Floater++;
        continue;
      }
      if (isolatedMask && !isolatedMask[i]) {
        stage1Outlier++;
        continue;
      }
      if (a < cfg.outlierMaxAlpha && (x < outLoX || x > outHiX || y < outLoY || y > outHiY || z < outLoZ || z > outHiZ)) {
        stage1Outlier++;
        continue;
      }
      keepStage1[i] = 1;
      validCount++;
      if (a < cfg.stage1MinAlpha) {
        lowAlphaCandidates.push(i);
      }
    }

    // Cap low-alpha Stage 1 pruning so it never exceeds stage1MaxPruneFrac or cuts below budget
    const effBudget = budget > 0 ? budget : validCount;
    const maxStage1LowAlpha = Math.max(
      0,
      Math.min(
        Math.floor(count * cfg.stage1MaxPruneFrac) - (hardRemoved + stage1Floater + stage1Outlier),
        validCount - effBudget
      )
    );
    let stage1LowAlpha = 0;
    if (lowAlphaCandidates.length > 0 && maxStage1LowAlpha > 0) {
      if (lowAlphaCandidates.length > maxStage1LowAlpha) {
        lowAlphaCandidates.sort((ia, ib) => alpha[ia] - alpha[ib]);
      }
      const toCut = Math.min(lowAlphaCandidates.length, maxStage1LowAlpha);
      for (let k = 0; k < toCut; k++) {
        keepStage1[lowAlphaCandidates[k]] = 0;
      }
      stage1LowAlpha = toCut;
      validCount -= toCut;
    }

    // Safety fallback if hard filtering dropped validCount below 1 (degenerate synthetic input)
    if (validCount <= 0) {
      for (let i = 0; i < Math.min(count, budget); i++) keepStage1[i] = 1;
      validCount = Math.min(count, budget);
    }

    const stage1Pruned = count - validCount;

    // Compact Stage 1 survivors into mutable working SoA buffers
    const N = validCount;
    const wPos = new Float32Array(N * 3);
    const wScale = new Float32Array(N * 3);
    const wQuat = new Float32Array(N * 4);
    const wRgb = new Float32Array(N * 3);
    const wAlpha = new Float32Array(N);
    const wCov = new Float64Array(N * 6);
    const wArea = new Float64Array(N);
    const wMass = new Float64Array(N);
    const wLogDet = new Float64Array(N);
    const wShN = activeShDim > 0 ? new Float32Array(N * activeShDim) : null;
    const wShLabels = shLabels ? new Uint32Array(N) : null;
    const alive = new Uint8Array(N);
    alive.fill(1);

    const sampleRadii = [];
    const sampleStride = Math.max(1, Math.ceil(N / 8192));
    let dst = 0;
    for (let i = 0; i < count; i++) {
      if (!keepStage1[i]) continue;
      const s3 = i * 3, s4 = i * 4;
      const d3 = dst * 3, d4 = dst * 4, d6 = dst * 6;
      wPos[d3] = pos[s3]; wPos[d3 + 1] = pos[s3 + 1]; wPos[d3 + 2] = pos[s3 + 2];
      const sx = Math.max(MIN_SCALE, scale ? scale[s3] : Math.exp(logScale[s3]));
      const sy = Math.max(MIN_SCALE, scale ? scale[s3 + 1] : Math.exp(logScale[s3 + 1]));
      const sz = Math.max(MIN_SCALE, scale ? scale[s3 + 2] : Math.exp(logScale[s3 + 2]));
      wScale[d3] = sx; wScale[d3 + 1] = sy; wScale[d3 + 2] = sz;
      const qw = quat[s4], qx = quat[s4 + 1], qy = quat[s4 + 2], qz = quat[s4 + 3];
      const invQ = 1 / (Math.hypot(qw, qx, qy, qz) || 1);
      wQuat[d4] = qw * invQ; wQuat[d4 + 1] = qx * invQ; wQuat[d4 + 2] = qy * invQ; wQuat[d4 + 3] = qz * invQ;
      wRgb[d3] = rgb[s3]; wRgb[d3 + 1] = rgb[s3 + 1]; wRgb[d3 + 2] = rgb[s3 + 2];
      const a = Math.min(MAX_ALPHA, Math.max(MIN_VISIBLE_ALPHA, alpha[i]));
      wAlpha[dst] = a;
      quatScaleToCov(wQuat[d4], wQuat[d4 + 1], wQuat[d4 + 2], wQuat[d4 + 3], sx, sy, sz, wCov, d6);
      const area = projectedArea(sx, sy, sz);
      wArea[dst] = area;
      wMass[dst] = computeMassWeight(a, sx, sy, sz, cfg.opacityMode);
      if (wShN) {
        const shSrc = i * inShStride, shDst = dst * activeShDim;
        for (let d = 0; d < activeShDim; d++) wShN[shDst + d] = shN[shSrc + d];
      }
      if (wShLabels) wShLabels[dst] = shLabels[i];
      if ((dst % sampleStride) === 0) {
        sampleRadii.push(Math.sqrt((sx * sy + sy * sz + sz * sx) / 3));
      }
      dst++;
    }

    sampleRadii.sort((a, b) => a - b);
    const medianR = sampleRadii.length > 0 ? sampleRadii[sampleRadii.length >>> 1] : (coreSpan > 0 ? coreSpan * 0.002 : 0.01);
    const klReg = Math.max(1e-10, Math.pow(Math.max(MIN_SCALE, medianR * cfg.klRegScaleRatio), 2));

    for (let i = 0; i < N; i++) {
      const c6 = i * 6;
      wLogDet[i] = sym3x3LogDetReg(wCov[c6], wCov[c6 + 1], wCov[c6 + 2], wCov[c6 + 3], wCov[c6 + 4], wCov[c6 + 5], klReg);
    }

    // -------------------------------------------------------------------------
    // Stage 2 & Stage 3: Iterative Spatial-Hash kNN + Cost-Ranked Moment-Matching Merging
    // -------------------------------------------------------------------------
    let activeCount = N;
    let activeIds = new Uint32Array(N);
    for (let i = 0; i < N; i++) activeIds[i] = i;

    const tableSize = nextPow2(Math.min(1 << 21, Math.max(1024, N * 2)));
    const tableMask = tableSize - 1;
    const cellHead = new Int32Array(tableSize);
    const cellNext = new Int32Array(N);
    const cellIx = new Int32Array(N);
    const cellIy = new Int32Array(N);
    const cellIz = new Int32Array(N);
    const usedInRound = new Uint8Array(N);

    const candA = new Uint32Array(N);
    const candB = new Uint32Array(N);
    const candCost = new Float32Array(N);
    const sortOrder = new Uint32Array(N);

    let cellSize = Math.max(medianR * cfg.cellScaleFactor, coreSpan > 1e-4 ? coreSpan / 512 : 1e-4);
    if (!(cellSize > 0) || !Number.isFinite(cellSize)) cellSize = 0.01;

    let totalPairsEvaluated = 0;
    let totalMerges = 0;
    let rounds = 0;
    const maxScaleSq = Number.isFinite(maxMergedScale) ? maxMergedScale * maxMergedScale : Infinity;

    while (activeCount > budget && rounds < cfg.maxRounds) {
      rounds++;
      const needCut = activeCount - budget;
      // Allow up to maxRoundMergeFrac of active points per round so merged Gaussians re-hash cleanly
      const roundTarget = rounds >= cfg.maxRounds - 1
        ? needCut
        : Math.min(needCut, Math.max(1, Math.floor(activeCount * cfg.maxRoundMergeFrac)));

      // Bounding box of active points
      let minX = Infinity, minY = Infinity, minZ = Infinity;
      let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
      for (let k = 0; k < activeCount; k++) {
        const id = activeIds[k];
        const p3 = id * 3;
        const x = wPos[p3], y = wPos[p3 + 1], z = wPos[p3 + 2];
        if (x < minX) minX = x; if (x > maxX) maxX = x;
        if (y < minY) minY = y; if (y > maxY) maxY = y;
        if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
      }
      const invH = 1 / cellSize;

      // Build zero-GC spatial hash table
      cellHead.fill(-1);
      for (let k = 0; k < activeCount; k++) {
        const id = activeIds[k];
        const p3 = id * 3;
        const ix = Math.floor((wPos[p3] - minX) * invH) | 0;
        const iy = Math.floor((wPos[p3 + 1] - minY) * invH) | 0;
        const iz = Math.floor((wPos[p3 + 2] - minZ) * invH) | 0;
        cellIx[id] = ix;
        cellIy[id] = iy;
        cellIz[id] = iz;
        const h = hashCell3D(ix, iy, iz, tableMask);
        cellNext[id] = cellHead[h];
        cellHead[h] = id;
      }

      // Generate best local neighbor candidate for each active Gaussian
      let numCands = 0;
      const gWeight = cfg.geomWeight;
      const cWeight = cfg.colorWeight;
      const sWeight = cfg.shWeight;
      const massPower = cfg.massPower;
      const maxChecks = cfg.maxCellChecks;
      const maxDistSq = (cellSize * 2.0) * (cellSize * 2.0);
      const relaxScaleGuard = rounds >= cfg.maxRounds - 2;

      for (let k = 0; k < activeCount; k++) {
        const i = activeIds[k];
        const ix = cellIx[i], iy = cellIy[i], iz = cellIz[i];
        const i3 = i * 3, i6 = i * 6;
        const xi = wPos[i3], yi = wPos[i3 + 1], zi = wPos[i3 + 2];
        const ri = wRgb[i3], gi = wRgb[i3 + 1], bi = wRgb[i3 + 2];
        const wi = wMass[i];
        const c00i = wCov[i6], c01i = wCov[i6 + 1], c02i = wCov[i6 + 2];
        const c11i = wCov[i6 + 3], c12i = wCov[i6 + 4], c22i = wCov[i6 + 5];
        const ldI = wLogDet[i];

        let bestJ = -1;
        let bestCost = Infinity;

        // Search 3x3x3 neighborhood (14 half-cells including center: exact canonical pair check j > i)
        for (let dz = 0; dz <= 1; dz++) {
          for (let dy = (dz === 0 ? 0 : -1); dy <= 1; dy++) {
            for (let dx = (dz === 0 && dy === 0 ? 0 : -1); dx <= 1; dx++) {
              const nx = (ix + dx) | 0;
              const ny = (iy + dy) | 0;
              const nz = (iz + dz) | 0;
              const sameCell = dx === 0 && dy === 0 && dz === 0;
              let j = sameCell ? cellNext[i] : cellHead[hashCell3D(nx, ny, nz, tableMask)];
              let checks = 0;
              while (j !== -1) {
                if (cellIx[j] === nx && cellIy[j] === ny && cellIz[j] === nz) {
                  checks++;
                  const j3 = j * 3;
                  const ddx = xi - wPos[j3];
                  const ddy = yi - wPos[j3 + 1];
                  const ddz = zi - wPos[j3 + 2];
                  const distSq = ddx * ddx + ddy * ddy + ddz * ddz;
                  if (distSq <= maxDistSq) {
                    const wj = wMass[j];
                    const wSum = wi + wj;
                    const invW = 1 / wSum;
                    const fi = wi * invW;
                    const fj = wj * invW;
                    const fifj = fi * fj;
                    const j6 = j * 6;

                    // Moment-matched merged covariance (fast closed form, no eigendecomp yet)
                    const m00 = fi * c00i + fj * wCov[j6]     + fifj * ddx * ddx;
                    const m01 = fi * c01i + fj * wCov[j6 + 1] + fifj * ddx * ddy;
                    const m02 = fi * c02i + fj * wCov[j6 + 2] + fifj * ddx * ddz;
                    const m11 = fi * c11i + fj * wCov[j6 + 3] + fifj * ddy * ddy;
                    const m12 = fi * c12i + fj * wCov[j6 + 4] + fifj * ddy * ddz;
                    const m22 = fi * c22i + fj * wCov[j6 + 5] + fifj * ddz * ddz;

                    // Fast trace guard against pathological giant blotches
                    if (relaxScaleGuard || (m00 + m11 + m22) <= 2.2 * maxScaleSq) {
                      const ldM = sym3x3LogDetReg(m00, m01, m02, m11, m12, m22, klReg);
                      let dGeom = 0.5 * (ldM - (fi * ldI + fj * wLogDet[j]));
                      if (dGeom < 0) dGeom = 0;

                      const dr = ri - wRgb[j3];
                      const dg = gi - wRgb[j3 + 1];
                      const db = bi - wRgb[j3 + 2];
                      let dColor = fifj * (dr * dr + dg * dg + db * db);

                      if (wShN && sWeight > 0) {
                        // Sample first band (SH1, 9 floats) for fast view-dependent error check
                        const shCheck = activeShDim < 9 ? activeShDim : 9;
                        const siBase = i * activeShDim, sjBase = j * activeShDim;
                        let shSq = 0;
                        for (let d = 0; d < shCheck; d++) {
                          const ds = wShN[siBase + d] - wShN[sjBase + d];
                          shSq += ds * ds;
                        }
                        dColor += (sWeight / Math.max(1e-6, cWeight)) * fifj * (shSq / shCheck);
                      }

                      const massFactor = massPower === 1.0 ? wSum : Math.pow(wSum, massPower);
                      const cost = massFactor * (gWeight * dGeom + cWeight * dColor);
                      totalPairsEvaluated++;
                      if (cost < bestCost) {
                        bestCost = cost;
                        bestJ = j;
                      }
                    }
                  }
                  if (checks >= maxChecks) break;
                }
                j = cellNext[j];
              }
            }
          }
        }

        if (bestJ !== -1) {
          candA[numCands] = i;
          candB[numCands] = bestJ;
          candCost[numCands] = bestCost;
          sortOrder[numCands] = numCands;
          numCands++;
        }
      }

      if (numCands === 0) {
        cellSize *= cfg.cellGrowthFactor * 1.4;
        continue;
      }

      sortIndicesByCost(sortOrder, candCost, numCands);

      let mergedThisRound = 0;
      const tmpScale = new Float64Array(3);
      const tmpQuat = new Float64Array(4);

      for (let idx = 0; idx < numCands && mergedThisRound < roundTarget; idx++) {
        const cIdx = sortOrder[idx];
        const a = candA[cIdx];
        const b = candB[cIdx];
        if (usedInRound[a] || usedInRound[b]) continue;
        usedInRound[a] = 1;
        usedInRound[b] = 1;

        // Mass-preserved moment matching: merge b into a, mark b dead
        const wa = wMass[a], wb = wMass[b];
        const wSum = wa + wb;
        const invW = 1 / Math.max(1e-30, wSum);
        const fa = wa * invW;
        const fb = wb * invW;
        const fafb = fa * fb;

        const a3 = a * 3, b3 = b * 3;
        const a4 = a * 4;
        const a6 = a * 6, b6 = b * 6;

        const dx = wPos[a3] - wPos[b3];
        const dy = wPos[a3 + 1] - wPos[b3 + 1];
        const dz = wPos[a3 + 2] - wPos[b3 + 2];

        // 1st moment: mass-weighted mean
        wPos[a3]     = fa * wPos[a3]     + fb * wPos[b3];
        wPos[a3 + 1] = fa * wPos[a3 + 1] + fb * wPos[b3 + 1];
        wPos[a3 + 2] = fa * wPos[a3 + 2] + fb * wPos[b3 + 2];

        // 2nd moment: mass-weighted covariance + parallel-axis spread
        const m00 = fa * wCov[a6]     + fb * wCov[b6]     + fafb * dx * dx;
        const m01 = fa * wCov[a6 + 1] + fb * wCov[b6 + 1] + fafb * dx * dy;
        const m02 = fa * wCov[a6 + 2] + fb * wCov[b6 + 2] + fafb * dx * dz;
        const m11 = fa * wCov[a6 + 3] + fb * wCov[b6 + 3] + fafb * dy * dy;
        const m12 = fa * wCov[a6 + 4] + fb * wCov[b6 + 4] + fafb * dy * dz;
        const m22 = fa * wCov[a6 + 5] + fb * wCov[b6 + 5] + fafb * dz * dz;

        decomposeSym3x3ToQuatScale(
          m00, m01, m02, m11, m12, m22,
          tmpScale, 0, tmpQuat, 0,
          relaxScaleGuard ? hardMaxScale : maxMergedScale
        );
        const sx = tmpScale[0], sy = tmpScale[1], sz = tmpScale[2];
        wScale[a3] = sx; wScale[a3 + 1] = sy; wScale[a3 + 2] = sz;
        wQuat[a4] = tmpQuat[0]; wQuat[a4 + 1] = tmpQuat[1]; wQuat[a4 + 2] = tmpQuat[2]; wQuat[a4 + 3] = tmpQuat[3];

        // Store exact reconstructed covariance matching (tmpQuat, tmpScale) so subsequent rounds stay consistent
        quatScaleToCov(tmpQuat[0], tmpQuat[1], tmpQuat[2], tmpQuat[3], sx, sy, sz, wCov, a6);
        wLogDet[a] = sym3x3LogDetReg(wCov[a6], wCov[a6 + 1], wCov[a6 + 2], wCov[a6 + 3], wCov[a6 + 4], wCov[a6 + 5], klReg);

        // Appearance: mass-weighted color & SH
        wRgb[a3]     = fa * wRgb[a3]     + fb * wRgb[b3];
        wRgb[a3 + 1] = fa * wRgb[a3 + 1] + fb * wRgb[b3 + 1];
        wRgb[a3 + 2] = fa * wRgb[a3 + 2] + fb * wRgb[b3 + 2];
        if (wShN) {
          const sa = a * activeShDim, sb = b * activeShDim;
          for (let d = 0; d < activeShDim; d++) {
            wShN[sa + d] = fa * wShN[sa + d] + fb * wShN[sb + d];
          }
        }
        if (wShLabels && wb > wa) {
          wShLabels[a] = wShLabels[b];
        }

        // Opacity & optical mass conservation
        const areaNew = projectedArea(sx, sy, sz);
        const alphaNew = computeMergedAlpha(wAlpha[a], wArea[a], wAlpha[b], wArea[b], areaNew, wa, wb, cfg.opacityMode, cfg.opacityBoost);
        wAlpha[a] = alphaNew;
        wArea[a] = areaNew;
        wMass[a] = computeMassWeight(alphaNew, sx, sy, sz, cfg.opacityMode);

        alive[b] = 0;
        mergedThisRound++;
      }

      // Clear usedInRound and compact activeIds
      let nextActive = 0;
      for (let k = 0; k < activeCount; k++) {
        const id = activeIds[k];
        usedInRound[id] = 0;
        if (alive[id]) activeIds[nextActive++] = id;
      }
      activeCount = nextActive;
      totalMerges += mergedThisRound;

      // Adapt voxel size for next round (keep bounded so dense clouds never collapse to 1 cell)
      const maxCell = coreSpan > 1e-4 ? coreSpan * 0.12 : Infinity;
      if (mergedThisRound < roundTarget * 0.4) {
        cellSize = Math.min(maxCell, cellSize * cfg.cellGrowthFactor * 1.35);
      } else if (mergedThisRound < roundTarget * 0.85) {
        cellSize = Math.min(maxCell, cellSize * cfg.cellGrowthFactor);
      } else {
        cellSize = Math.min(maxCell, cellSize * 1.25);
      }
    }

    // Exact budget guarantee: if extreme edge case left activeCount > budget after maxRounds,
    // trim lowest-mass remainder so outputCount === budget strictly.
    if (activeCount > budget) {
      const remOrder = new Uint32Array(activeCount);
      const remScores = new Float32Array(activeCount);
      for (let k = 0; k < activeCount; k++) {
        remOrder[k] = k;
        remScores[k] = wMass[activeIds[k]];
      }
      sortIndicesByCost(remOrder, remScores, activeCount);
      const toDrop = activeCount - budget;
      for (let k = 0; k < toDrop; k++) {
        alive[activeIds[remOrder[k]]] = 0;
      }
      let nextActive = 0;
      for (let k = 0; k < activeCount; k++) {
        const id = activeIds[k];
        if (alive[id]) activeIds[nextActive++] = id;
      }
      activeCount = nextActive;
    }

    // Pack final output arrays
    const M = activeCount;
    const outPos = new Float32Array(M * 3);
    const outScale = new Float32Array(M * 3);
    const outLogScale = new Float32Array(M * 3);
    const outQuat = new Float32Array(M * 4);
    const outRgb = new Float32Array(M * 3);
    const outAlpha = new Float32Array(M);
    const outShN = activeShDim > 0 ? new Float32Array(M * activeShDim) : null;
    const outShLabels = wShLabels ? new Uint32Array(M) : null;

    for (let k = 0; k < M; k++) {
      const id = activeIds[k];
      const s3 = id * 3, d3 = k * 3;
      const s4 = id * 4, d4 = k * 4;
      outPos[d3] = wPos[s3]; outPos[d3 + 1] = wPos[s3 + 1]; outPos[d3 + 2] = wPos[s3 + 2];
      const sx = Math.max(MIN_SCALE, wScale[s3]);
      const sy = Math.max(MIN_SCALE, wScale[s3 + 1]);
      const sz = Math.max(MIN_SCALE, wScale[s3 + 2]);
      outScale[d3] = sx; outScale[d3 + 1] = sy; outScale[d3 + 2] = sz;
      outLogScale[d3] = Math.log(sx); outLogScale[d3 + 1] = Math.log(sy); outLogScale[d3 + 2] = Math.log(sz);
      outQuat[d4] = wQuat[s4]; outQuat[d4 + 1] = wQuat[s4 + 1]; outQuat[d4 + 2] = wQuat[s4 + 2]; outQuat[d4 + 3] = wQuat[s4 + 3];
      outRgb[d3] = wRgb[s3]; outRgb[d3 + 1] = wRgb[s3 + 1]; outRgb[d3 + 2] = wRgb[s3 + 2];
      outAlpha[k] = wAlpha[id];
      if (outShN) {
        const sSh = id * activeShDim, dSh = k * activeShDim;
        for (let d = 0; d < activeShDim; d++) outShN[dSh + d] = wShN[sSh + d];
      }
      if (outShLabels) outShLabels[k] = wShLabels[id];
    }

    const elapsedMs = +((typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0).toFixed(2);
    return {
      count: M,
      pos: outPos,
      scale: outScale,
      logScale: outLogScale,
      quat: outQuat,
      rgb: outRgb,
      alpha: outAlpha,
      shN: outShN,
      shLabels: outShLabels,
      stats: {
        inputCount: count,
        outputCount: M,
        targetBudget: budget,
        stage1Pruned,
        stage1LowAlpha,
        stage1Floater,
        stage1Outlier,
        stage2PairsEvaluated: totalPairsEvaluated,
        stage3Merges: totalMerges,
        rounds,
        elapsedMs,
        coreSpan: +coreSpan.toFixed(4),
        opacityMode: cfg.opacityMode,
        geomWeight: cfg.geomWeight,
        colorWeight: cfg.colorWeight,
      },
    };
  }

  /**
   * 3D Bounded-Voxel 26-Connected-Component Outlier Filter (format-agnostic: v1 PLY / v2 SOG2 / v4 4DV1).
   * Retains all major connected subject components (>= max(64, 2% of largest component)) while cleanly
   * stripping disconnected peripheral floor blobs and floating capture specks around the subject.
   */
  function buildIsolatedOutlierMask({ count, pos, alpha, validMask = null }) {
    let visible = 0;
    for (let i = 0; i < count; i++) {
      if (validMask && !validMask[i]) continue;
      if (alpha[i] >= MIN_VISIBLE_ALPHA) visible++;
    }
    if (visible < 64) return null;

    const bounds = estimateCoreBounds(count, pos, alpha);
    const coreSpan = bounds.span;
    if (!(coreSpan > 1e-4)) return null;

    const voxelRatio = visible < 4096 ? 0.06 : 0.038;
    const voxel = coreSpan * voxelRatio;
    const invV = 1 / voxel;
    const pad = coreSpan * 0.75;
    const gMinX = bounds.loX - pad;
    const gMinY = bounds.loY - pad;
    const gMinZ = bounds.loZ - pad;
    const nx = Math.min(96, Math.max(1, Math.ceil((bounds.hiX - bounds.loX + 2 * pad) * invV) + 1));
    const ny = Math.min(96, Math.max(1, Math.ceil((bounds.hiY - bounds.loY + 2 * pad) * invV) + 1));
    const nz = Math.min(96, Math.max(1, Math.ceil((bounds.hiZ - bounds.loZ + 2 * pad) * invV) + 1));
    const nxy = nx * ny;
    const totalCells = nxy * nz;
    const counts = new Uint32Array(totalCells);
    const occupied = [];

    for (let i = 0; i < count; i++) {
      if (validMask && !validMask[i]) continue;
      if (!(alpha[i] >= MIN_VISIBLE_ALPHA)) continue;
      const p3 = i * 3;
      const x = pos[p3], y = pos[p3 + 1], z = pos[p3 + 2];
      if (!Number.isFinite(x + y + z)) continue;
      const gx = Math.floor((x - gMinX) * invV);
      const gy = Math.floor((y - gMinY) * invV);
      const gz = Math.floor((z - gMinZ) * invV);
      if (gx < 0 || gx >= nx || gy < 0 || gy >= ny || gz < 0 || gz >= nz) continue;
      const cell = gx + gy * nx + gz * nxy;
      if (counts[cell] === 0) occupied.push(cell);
      counts[cell]++;
    }

    if (occupied.length === 0) return null;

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

    // Sparse/unstructured point-cloud safety guard: never wipe out a scattered cloud
    if (maxCompPts < visible * 0.35) return null;

    const keepThresh = Math.max(64, Math.floor(maxCompPts * 0.02));
    const keepCell = new Uint8Array(totalCells);
    for (let idx = 0; idx < occupied.length; idx++) {
      const c = occupied[idx];
      if (compSizes[compId[c]] >= keepThresh) keepCell[c] = 1;
    }

    const keepMask = new Uint8Array(count);
    let kept = 0;
    let removed = 0;
    for (let i = 0; i < count; i++) {
      if (validMask && !validMask[i]) continue;
      if (!(alpha[i] >= MIN_VISIBLE_ALPHA)) continue;
      const p3 = i * 3;
      const x = pos[p3], y = pos[p3 + 1], z = pos[p3 + 2];
      const gx = Math.floor((x - gMinX) * invV);
      const gy = Math.floor((y - gMinY) * invV);
      const gz = Math.floor((z - gMinZ) * invV);
      if (gx >= 0 && gx < nx && gy >= 0 && gy < ny && gz >= 0 && gz < nz && keepCell[gx + gy * nx + gz * nxy]) {
        keepMask[i] = 1;
        kept++;
      } else {
        removed++;
      }
    }

    if (removed <= 0 || kept <= 0) return null;
    return { keepMask, kept, removed, visible, comps: curComp, maxCompPts };
  }

  const api = {
    DEFAULTS,
    estimateCoreBounds,
    buildIsolatedOutlierMask,
    quatScaleToCov,
    rotMatrixToQuat,
    decomposeSym3x3ToQuatScale,
    projectedArea,
    opticalDepth,
    computeMassWeight,
    computeMergedAlpha,
    mergeGaussiansToBudget,
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  } else {
    root.MomentMergeCore = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : self);

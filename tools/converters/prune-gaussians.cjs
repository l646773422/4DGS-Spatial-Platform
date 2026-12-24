'use strict';

/**
 * Geometry-aware asset-side Gaussian pruning for offline GSSEQ packers
 * and benchmark A/B evaluation.
 *
 * Supports two modes:
 *   1. `pruneGaussians`: Conservative filter removing low-opacity fog, oversized
 *      semi-transparent floaters, and pathological giant splats.
 *   2. `pruneToBudget`: Budget-driven Top-K pruning (`maxPoints > 0`).
 *      - When `count <= maxPoints`, returns all points untouched (0 pruned).
 *      - When `count > maxPoints`, ranks points by rotation-invariant, surfel-safe
 *        visual contribution:
 *          rEff  = sqrt((sx*sy + sy*sz + sz*sx) / 3)
 *          score = alpha * sqrt(min(rEff, rCapRatio * coreSpan))
 *        while setting score = 0 for giant low-alpha floaters and pathological
 *        giants, and keeps the top `maxPoints` contributors.
 *
 * Core bounding span is estimated from the 0.5%..99.5% percentiles of opaque points
 * (alpha >= 0.15) so outliers never distort the reference scale.
 */

const DEFAULTS = Object.freeze({
  minAlpha: 0.012,
  floaterScaleRatio: 0.14,
  floaterMaxAlpha: 0.35,
  hardScaleRatio: 0.30,
  rCapRatio: 0.05,
});

function estimateCoreSpan(count, pos, alpha) {
  const xs = [], ys = [], zs = [];
  const stride = Math.max(1, Math.ceil(count / 8192));
  for (let i = 0; i < count; i += stride) {
    if (alpha[i] < 0.15) continue;
    const p3 = i * 3;
    xs.push(pos[p3]); ys.push(pos[p3 + 1]); zs.push(pos[p3 + 2]);
  }
  if (xs.length < 16) return 0;
  xs.sort((a, b) => a - b);
  ys.sort((a, b) => a - b);
  zs.sort((a, b) => a - b);
  const q = (arr, pct) => arr[Math.floor((arr.length - 1) * pct)];
  return Math.max(
    q(xs, 0.995) - q(xs, 0.005),
    q(ys, 0.995) - q(ys, 0.005),
    q(zs, 0.995) - q(zs, 0.005)
  );
}

function pruneGaussians({ count, pos, scale = null, logScale = null, alpha, ...opts }) {
  const cfg = { ...DEFAULTS, ...opts };
  const keepMask = new Uint8Array(count);
  const span = estimateCoreSpan(count, pos, alpha);
  const floaterMaxScale = span > 1e-4 ? span * cfg.floaterScaleRatio : Infinity;
  const hardMaxScale = span > 1e-4 ? span * cfg.hardScaleRatio : Infinity;
  const floaterMaxLog = Number.isFinite(floaterMaxScale) ? Math.log(floaterMaxScale) : Infinity;
  const hardMaxLog = Number.isFinite(hardMaxScale) ? Math.log(hardMaxScale) : Infinity;

  let kept = 0, lowAlpha = 0, giantFloater = 0, hardScale = 0;
  for (let i = 0, p3 = 0; i < count; i++, p3 += 3) {
    const a = alpha[i];
    if (!(a >= cfg.minAlpha)) {
      lowAlpha++;
      continue;
    }
    if (logScale) {
      const m = Math.max(logScale[p3], logScale[p3 + 1], logScale[p3 + 2]);
      if (m > hardMaxLog) { hardScale++; continue; }
      if (m > floaterMaxLog && a < cfg.floaterMaxAlpha) { giantFloater++; continue; }
    } else if (scale) {
      const m = Math.max(scale[p3], scale[p3 + 1], scale[p3 + 2]);
      if (m > hardMaxScale) { hardScale++; continue; }
      if (m > floaterMaxScale && a < cfg.floaterMaxAlpha) { giantFloater++; continue; }
    }
    keepMask[i] = 1;
    kept++;
  }

  return {
    keepMask,
    keptCount: kept,
    stats: {
      total: count,
      kept,
      pruned: count - kept,
      prunedPct: count > 0 ? +(((count - kept) / count) * 100).toFixed(2) : 0,
      lowAlpha,
      giantFloater,
      hardScale,
      coreSpan: +span.toFixed(4),
    },
  };
}

/**
 * Compute per-point visual contribution scores matching the viewer GPU shader:
 *   score = alpha * sqrt(min(sqrt((sx*sy + sy*sz + sz*sx)/3), rCap))
 * Giant low-alpha floaters and pathological giants receive score = 0.
 */
function computeVisualImportance({ count, pos, scale = null, logScale = null, alpha, ...opts }) {
  const cfg = { ...DEFAULTS, ...opts };
  const span = estimateCoreSpan(count, pos, alpha);
  const floaterMaxScale = span > 1e-4 ? span * cfg.floaterScaleRatio : Infinity;
  const hardMaxScale = span > 1e-4 ? span * cfg.hardScaleRatio : Infinity;
  const rCap = span > 1e-4 ? span * cfg.rCapRatio : Infinity;
  const minVisibleAlpha = opts.minVisibleAlpha ?? (1 / 255);

  const scores = new Float32Array(count);
  let positiveCount = 0, giantFloater = 0, hardScale = 0, invisible = 0;

  for (let i = 0, p3 = 0; i < count; i++, p3 += 3) {
    const a = alpha[i];
    if (!(a >= minVisibleAlpha)) {
      invisible++;
      continue;
    }
    let sx, sy, sz;
    if (scale) {
      sx = scale[p3]; sy = scale[p3 + 1]; sz = scale[p3 + 2];
    } else if (logScale) {
      sx = Math.exp(logScale[p3]); sy = Math.exp(logScale[p3 + 1]); sz = Math.exp(logScale[p3 + 2]);
    } else {
      scores[i] = a;
      positiveCount++;
      continue;
    }
    if (!Number.isFinite(sx + sy + sz)) {
      invisible++;
      continue;
    }
    const sMax = sx > sy ? (sx > sz ? sx : sz) : (sy > sz ? sy : sz);
    if (sMax > hardMaxScale) { hardScale++; continue; }
    if (sMax > floaterMaxScale && a < cfg.floaterMaxAlpha) { giantFloater++; continue; }
    const area3 = (sx * sy + sy * sz + sz * sx) / 3;
    const rEff = area3 > 0 ? Math.sqrt(area3) : 0;
    const rClamped = rEff < rCap ? rEff : rCap;
    const s = a * Math.sqrt(rClamped);
    if (s > 0) {
      scores[i] = s;
      positiveCount++;
    } else {
      invisible++;
    }
  }

  return { scores, positiveCount, span, floaterMaxScale, hardMaxScale, rCap, giantFloater, hardScale, invisible };
}

/**
 * In-place iterative Quickselect finding the k-th largest value (0-indexed)
 * in a Float32Array slice [0..n-1] in O(n) expected time.
 */
function selectKthLargest(arr, n, k) {
  let left = 0, right = n - 1;
  while (left < right) {
    const mid = (left + right) >>> 1;
    // Median-of-three pivot
    if (arr[mid] > arr[left]) { const t = arr[left]; arr[left] = arr[mid]; arr[mid] = t; }
    if (arr[right] > arr[left]) { const t = arr[left]; arr[left] = arr[right]; arr[right] = t; }
    if (arr[mid] > arr[right]) { const t = arr[mid]; arr[mid] = arr[right]; arr[right] = t; }
    const pivot = arr[right];
    let i = left, j = right - 1;
    while (true) {
      while (i <= j && arr[i] > pivot) i++;
      while (j >= i && arr[j] < pivot) j--;
      if (i >= j) break;
      const t = arr[i]; arr[i] = arr[j]; arr[j] = t;
      i++; j--;
    }
    arr[right] = arr[i]; arr[i] = pivot;
    if (i === k) return arr[i];
    if (i < k) left = i + 1;
    else right = i - 1;
  }
  return arr[left];
}

/**
 * Budget-driven visual-contribution pruning.
 * When `!(maxPoints > 0) || count <= maxPoints`, keeps every point untouched.
 */
function pruneToBudget({ count, pos, scale = null, logScale = null, alpha, maxPoints = 0, ...opts }) {
  const budget = Math.floor(Number(maxPoints) || 0);
  const keepMask = new Uint8Array(count);
  if (!(budget > 0) || count <= budget) {
    keepMask.fill(1);
    return {
      keepMask,
      keptCount: count,
      minKeptScore: 0,
      stats: {
        total: count,
        kept: count,
        pruned: 0,
        prunedPct: 0,
        budget,
        budgetTrimmed: 0,
        giantFloater: 0,
        hardScale: 0,
        invisible: 0,
        coreSpan: 0,
      },
    };
  }

  const imp = computeVisualImportance({ count, pos, scale, logScale, alpha, ...opts });
  const { scores, positiveCount, span, giantFloater, hardScale, invisible } = imp;

  if (positiveCount <= budget) {
    let kept = 0;
    let minKept = Infinity;
    for (let i = 0; i < count; i++) {
      if (scores[i] > 0) {
        keepMask[i] = 1;
        kept++;
        if (scores[i] < minKept) minKept = scores[i];
      }
    }
    return {
      keepMask,
      keptCount: kept,
      minKeptScore: Number.isFinite(minKept) ? minKept : 0,
      stats: {
        total: count,
        kept,
        pruned: count - kept,
        prunedPct: count > 0 ? +(((count - kept) / count) * 100).toFixed(2) : 0,
        budget,
        budgetTrimmed: 0,
        giantFloater,
        hardScale,
        invisible,
        coreSpan: +span.toFixed(4),
      },
    };
  }

  // Copy positive scores and find exact budget-th largest score in O(N).
  const posScores = new Float32Array(positiveCount);
  let pIdx = 0;
  for (let i = 0; i < count; i++) {
    if (scores[i] > 0) posScores[pIdx++] = scores[i];
  }
  const threshold = selectKthLargest(posScores, positiveCount, budget - 1);

  let strictlyAbove = 0;
  for (let i = 0; i < count; i++) {
    if (scores[i] > threshold) strictlyAbove++;
  }
  let tiesLeft = Math.max(0, budget - strictlyAbove);
  let kept = 0;
  for (let i = 0; i < count; i++) {
    const s = scores[i];
    if (s > threshold) {
      keepMask[i] = 1;
      kept++;
    } else if (s === threshold && tiesLeft > 0) {
      keepMask[i] = 1;
      kept++;
      tiesLeft--;
    }
  }

  return {
    keepMask,
    keptCount: kept,
    minKeptScore: threshold,
    stats: {
      total: count,
      kept,
      pruned: count - kept,
      prunedPct: count > 0 ? +(((count - kept) / count) * 100).toFixed(2) : 0,
      budget,
      budgetTrimmed: positiveCount - kept,
      giantFloater,
      hardScale,
      invisible,
      coreSpan: +span.toFixed(4),
    },
  };
}

function compactEvaluatedFrame(evaluated, pruneResult) {
  const { keepMask, keptCount } = pruneResult;
  if (keptCount === evaluated.count) return evaluated;
  const srcIdx = new Uint32Array(keptCount);
  const pos = new Float32Array(keptCount * 3);
  const logScale = new Float32Array(keptCount * 3);
  const quat = new Float32Array(keptCount * 4);
  const rgb = new Float32Array(keptCount * 3);
  const alpha = new Float32Array(keptCount);
  let out = 0;
  for (let i = 0; i < evaluated.count; i++) {
    if (!keepMask[i]) continue;
    srcIdx[out] = evaluated.srcIdx[i];
    const s3 = i * 3, d3 = out * 3;
    pos[d3] = evaluated.pos[s3]; pos[d3 + 1] = evaluated.pos[s3 + 1]; pos[d3 + 2] = evaluated.pos[s3 + 2];
    logScale[d3] = evaluated.logScale[s3]; logScale[d3 + 1] = evaluated.logScale[s3 + 1]; logScale[d3 + 2] = evaluated.logScale[s3 + 2];
    rgb[d3] = evaluated.rgb[s3]; rgb[d3 + 1] = evaluated.rgb[s3 + 1]; rgb[d3 + 2] = evaluated.rgb[s3 + 2];
    const s4 = i * 4, d4 = out * 4;
    quat[d4] = evaluated.quat[s4]; quat[d4 + 1] = evaluated.quat[s4 + 1]; quat[d4 + 2] = evaluated.quat[s4 + 2]; quat[d4 + 3] = evaluated.quat[s4 + 3];
    alpha[out] = evaluated.alpha[i];
    out++;
  }
  return { ...evaluated, count: keptCount, srcIdx, pos, logScale, quat, rgb, alpha };
}

module.exports = {
  DEFAULTS,
  estimateCoreSpan,
  computeVisualImportance,
  pruneGaussians,
  pruneToBudget,
  compactEvaluatedFrame,
};

'use strict';

/**
 * Conservative, geometry-aware asset-side Gaussian pruning for offline packers
 * and benchmark A/B evaluation.
 *
 * Removes:
 *   1. Low-opacity fog points: alpha < minAlpha (default 0.012 ~= 3/255)
 *   2. Oversized semi-transparent floaters: maxScale > floaterScaleRatio * coreSpan && alpha < floaterMaxAlpha
 *   3. Pathological giant splats: maxScale > hardScaleRatio * coreSpan
 *
 * Core bounding span is estimated from the 0.5%..99.5% percentiles of opaque points
 * (alpha >= 0.15) so outliers never distort the reference scale.
 */

const DEFAULTS = Object.freeze({
  minAlpha: 0.012,
  floaterScaleRatio: 0.14,
  floaterMaxAlpha: 0.35,
  hardScaleRatio: 0.30,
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

module.exports = { DEFAULTS, estimateCoreSpan, pruneGaussians, compactEvaluatedFrame };

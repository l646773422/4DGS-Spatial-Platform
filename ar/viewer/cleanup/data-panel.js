/**
 * Generic 1D Histogram + 2D Max Scale (log) x Opacity Density Heatmap
 * for 3DGS / 4DGS Cleanup Workbench.
 *
 * Clean-Room standalone ESM implementation:
 *   - 6 core 1D metrics: Opacity, Max Scale, Volume, Aspect Ratio, Luminance, Distance
 *   - Scope switching: 'all' | 'selected' | 'frustum'
 *   - Log Counts Y-axis toggle
 *   - 2D Max Scale (log10) x Opacity density heatmap with marquee box selection
 *   - Pure math functions (Node.js testable) + High-DPI Canvas 2D interactive renderers
 */

import { SPLAT_DELETED, SPLAT_HIDDEN, SPLAT_SELECTED } from './state-store.js';

export const METRIC_SPECS = Object.freeze({
  opacity:     { id: 'opacity',     label: '不透明度 (Opacity)',     logAxis: false, fixedRange: [0, 1], unit: '' },
  maxScale:    { id: 'maxScale',    label: '最大尺度 (Max Scale)',   logAxis: true,  fixedRange: null,   unit: 'm' },
  volume:      { id: 'volume',      label: '等效体积 (Volume)',      logAxis: true,  fixedRange: null,   unit: 'm³' },
  aspectRatio: { id: 'aspectRatio', label: '扁平拉丝比 (Aspect)',    logAxis: true,  fixedRange: null,   unit: '×' },
  luminance:   { id: 'luminance',   label: '亮度 (Luminance)',       logAxis: false, fixedRange: [0, 1], unit: '' },
  distance:    { id: 'distance',    label: '中心距离 (Distance)',    logAxis: false, fixedRange: null,   unit: 'm' },
});

export const METRIC_KEYS = Object.freeze(Object.keys(METRIC_SPECS));

function isInFrustum(pos, i, mvp) {
  const p3 = i * 3;
  const x = pos[p3], y = pos[p3 + 1], z = pos[p3 + 2];
  const cw = mvp[3] * x + mvp[7] * y + mvp[11] * z + mvp[15];
  if (!(cw > 1e-5)) return false;
  const cz = mvp[2] * x + mvp[6] * y + mvp[10] * z + mvp[14];
  if (cz < -cw || cz > cw) return false;
  const cx = mvp[0] * x + mvp[4] * y + mvp[8] * z + mvp[12];
  if (cx < -cw || cx > cw) return false;
  const cy = mvp[1] * x + mvp[5] * y + mvp[9] * z + mvp[13];
  return cy >= -cw && cy <= cw;
}

function toAxisValue(v, logAxis) {
  if (!logAxis) return v;
  return Math.log10(Math.max(1e-8, v));
}

export function fromAxisValue(axisVal, logAxis) {
  return logAxis ? Math.pow(10, axisVal) : axisVal;
}

export function formatMetricValue(rawVal, metricKey) {
  if (!Number.isFinite(rawVal)) return '—';
  if (metricKey === 'opacity' || metricKey === 'luminance') return rawVal.toFixed(3);
  if (metricKey === 'aspectRatio') return rawVal >= 100 ? rawVal.toFixed(0) + '×' : rawVal.toFixed(1) + '×';
  if (metricKey === 'volume') return rawVal < 1e-3 ? rawVal.toExponential(1) : rawVal.toFixed(4);
  if (Math.abs(rawVal) < 0.001 && rawVal !== 0) return rawVal.toExponential(1);
  return rawVal.toFixed(3);
}

/**
 * Compute 1D histogram over one of the 6 core metrics.
 *
 * @param {object} soa - Envelope from splat-data-adapter.js
 * @param {Uint8Array|null} stateData - Per-splat bitmask array
 * @param {string} metricKey - One of METRIC_KEYS
 * @param {object} opts - { bins=80, scope='all'|'selected'|'frustum', mvp=null, pos=null, timeMask=null, refPoint=null }
 */
export function compute1DHistogram(soa, stateData, metricKey, opts = {}) {
  const spec = METRIC_SPECS[metricKey];
  if (!spec) throw new Error(`Unknown metric: ${metricKey}`);
  const bins = Math.max(8, Math.min(256, (opts.bins ?? 80) | 0));
  const scope = opts.scope || 'all';
  const mvp = opts.mvp || null;
  const pos = opts.pos || soa.pos;
  const timeMask = opts.timeMask || null;
  const values = soa.getMetricArray(metricKey, opts.refPoint || null);
  const count = soa.count;
  const counts = new Uint32Array(bins);

  let axisMin = spec.fixedRange ? toAxisValue(spec.fixedRange[0], spec.logAxis) : Infinity;
  let axisMax = spec.fixedRange ? toAxisValue(spec.fixedRange[1], spec.logAxis) : -Infinity;
  let sampleCount = 0;

  if (!spec.fixedRange) {
    for (let i = 0; i < count; i++) {
      if (stateData) {
        const s = stateData[i];
        if (s & (SPLAT_HIDDEN | SPLAT_DELETED)) continue;
        if (scope === 'selected' && !(s & SPLAT_SELECTED)) continue;
      } else if (scope === 'selected') {
        continue;
      }
      if (timeMask && !timeMask[i]) continue;
      if (scope === 'frustum' && mvp && !isInFrustum(pos, i, mvp)) continue;
      const v = values[i];
      if (!Number.isFinite(v)) continue;
      const av = toAxisValue(v, spec.logAxis);
      if (av < axisMin) axisMin = av;
      if (av > axisMax) axisMax = av;
      sampleCount++;
    }
    if (sampleCount === 0 || !Number.isFinite(axisMin) || !Number.isFinite(axisMax)) {
      axisMin = spec.logAxis ? -4 : 0;
      axisMax = spec.logAxis ? 0 : 1;
    } else if (!(axisMax > axisMin)) {
      axisMax = axisMin + (spec.logAxis ? 0.5 : 1e-3);
    }
  }

  const invSpan = (bins - 1e-6) / Math.max(1e-9, axisMax - axisMin);
  let totalCount = 0;
  let maxBinCount = 0;

  for (let i = 0; i < count; i++) {
    if (stateData) {
      const s = stateData[i];
      if (s & (SPLAT_HIDDEN | SPLAT_DELETED)) continue;
      if (scope === 'selected' && !(s & SPLAT_SELECTED)) continue;
    } else if (scope === 'selected') {
      continue;
    }
    if (timeMask && !timeMask[i]) continue;
    if (scope === 'frustum' && mvp && !isInFrustum(pos, i, mvp)) continue;
    const v = values[i];
    if (!Number.isFinite(v)) continue;
    const av = toAxisValue(v, spec.logAxis);
    let b = Math.floor((av - axisMin) * invSpan);
    if (b < 0) b = 0;
    else if (b >= bins) b = bins - 1;
    const c = ++counts[b];
    if (c > maxBinCount) maxBinCount = c;
    totalCount++;
  }

  return {
    metricKey,
    label: spec.label,
    logAxis: spec.logAxis,
    scope,
    bins,
    counts,
    totalCount,
    maxBinCount,
    axisMin,
    axisMax,
    rawMin: fromAxisValue(axisMin, spec.logAxis),
    rawMax: fromAxisValue(axisMax, spec.logAxis),
  };
}

/**
 * Build hit mask (Uint8Array(count)) for splats whose metric value lies in [axisLo, axisHi]
 * (in axis space: linear for linear metrics, log10 for log metrics).
 */
export function selectBy1DRangeMask(soa, metricKey, axisLo, axisHi, opts = {}) {
  const spec = METRIC_SPECS[metricKey];
  if (!spec) throw new Error(`Unknown metric: ${metricKey}`);
  const lo = Math.min(axisLo, axisHi);
  const hi = Math.max(axisLo, axisHi);
  const values = soa.getMetricArray(metricKey, opts.refPoint || null);
  const count = soa.count;
  const mask = new Uint8Array(count);
  const scope = opts.scope || 'all';
  const mvp = opts.mvp || null;
  const pos = opts.pos || soa.pos;
  const timeMask = opts.timeMask || null;

  for (let i = 0; i < count; i++) {
    if (timeMask && !timeMask[i]) continue;
    if (scope === 'frustum' && mvp && !isInFrustum(pos, i, mvp)) continue;
    const v = values[i];
    if (!Number.isFinite(v)) continue;
    const av = toAxisValue(v, spec.logAxis);
    if (av >= lo && av <= hi) mask[i] = 1;
  }
  return mask;
}

/**
 * Compute 2D density heatmap of log10(Max Scale) [X] vs Opacity [Y].
 * Clean-Room binning tailored for interactive floater/mist hunting.
 */
export function compute2DScaleOpacityHeatmap(soa, stateData, opts = {}) {
  const binsX = Math.max(16, Math.min(128, (opts.binsX ?? 64) | 0));
  const binsY = Math.max(16, Math.min(128, (opts.binsY ?? 48) | 0));
  const scope = opts.scope || 'all';
  const mvp = opts.mvp || null;
  const pos = opts.pos || soa.pos;
  const timeMask = opts.timeMask || null;

  const maxScales = soa.getMetricArray('maxScale');
  const opacities = soa.getMetricArray('opacity');
  const count = soa.count;
  const grid = new Uint32Array(binsX * binsY);

  let minLogScale = Infinity;
  let maxLogScale = -Infinity;
  let valid = 0;

  for (let i = 0; i < count; i++) {
    if (stateData) {
      const s = stateData[i];
      if (s & (SPLAT_HIDDEN | SPLAT_DELETED)) continue;
      if (scope === 'selected' && !(s & SPLAT_SELECTED)) continue;
    } else if (scope === 'selected') {
      continue;
    }
    if (timeMask && !timeMask[i]) continue;
    if (scope === 'frustum' && mvp && !isInFrustum(pos, i, mvp)) continue;
    const ms = maxScales[i];
    if (!(ms > 0) || !Number.isFinite(ms)) continue;
    const ls = Math.log10(Math.max(1e-7, ms));
    if (ls < minLogScale) minLogScale = ls;
    if (ls > maxLogScale) maxLogScale = ls;
    valid++;
  }
  if (valid === 0 || !Number.isFinite(minLogScale) || !Number.isFinite(maxLogScale)) {
    minLogScale = -4;
    maxLogScale = 0;
  } else if (!(maxLogScale > minLogScale)) {
    maxLogScale = minLogScale + 0.5;
  }

  const invX = (binsX - 1e-6) / Math.max(1e-9, maxLogScale - minLogScale);
  const invY = binsY - 1e-6;
  let maxCellCount = 0;
  let totalCount = 0;

  for (let i = 0; i < count; i++) {
    if (stateData) {
      const s = stateData[i];
      if (s & (SPLAT_HIDDEN | SPLAT_DELETED)) continue;
      if (scope === 'selected' && !(s & SPLAT_SELECTED)) continue;
    } else if (scope === 'selected') {
      continue;
    }
    if (timeMask && !timeMask[i]) continue;
    if (scope === 'frustum' && mvp && !isInFrustum(pos, i, mvp)) continue;
    const ms = maxScales[i], op = opacities[i];
    if (!(ms > 0) || !Number.isFinite(ms) || !Number.isFinite(op)) continue;
    const ls = Math.log10(Math.max(1e-7, ms));
    let bx = Math.floor((ls - minLogScale) * invX);
    let by = Math.floor(Math.max(0, Math.min(1, op)) * invY);
    if (bx < 0) bx = 0; else if (bx >= binsX) bx = binsX - 1;
    if (by < 0) by = 0; else if (by >= binsY) by = binsY - 1;
    const c = ++grid[by * binsX + bx];
    if (c > maxCellCount) maxCellCount = c;
    totalCount++;
  }

  return {
    binsX,
    binsY,
    grid,
    maxCellCount,
    totalCount,
    minLogScale,
    maxLogScale,
    minOpacity: 0,
    maxOpacity: 1,
  };
}

/**
 * Select all splats falling inside a 2D [logScaleMin, logScaleMax] x [opacityMin, opacityMax] box.
 */
export function selectBy2DHeatmapMask(soa, rect, opts = {}) {
  const lsLo = Math.min(rect.logScaleMin, rect.logScaleMax);
  const lsHi = Math.max(rect.logScaleMin, rect.logScaleMax);
  const opLo = Math.min(rect.opacityMin, rect.opacityMax);
  const opHi = Math.max(rect.opacityMin, rect.opacityMax);

  const maxScales = soa.getMetricArray('maxScale');
  const opacities = soa.getMetricArray('opacity');
  const count = soa.count;
  const mask = new Uint8Array(count);
  const scope = opts.scope || 'all';
  const mvp = opts.mvp || null;
  const pos = opts.pos || soa.pos;
  const timeMask = opts.timeMask || null;

  for (let i = 0; i < count; i++) {
    if (timeMask && !timeMask[i]) continue;
    if (scope === 'frustum' && mvp && !isInFrustum(pos, i, mvp)) continue;
    const op = opacities[i];
    if (op < opLo || op > opHi) continue;
    const ms = maxScales[i];
    if (!(ms > 0) || !Number.isFinite(ms)) continue;
    const ls = Math.log10(Math.max(1e-7, ms));
    if (ls >= lsLo && ls <= lsHi) mask[i] = 1;
  }
  return mask;
}

// ---------------------------------------------------------------------------
// High-DPI Canvas 2D Renderers (1D Histogram + 2D Log-Density Heatmap)
// ---------------------------------------------------------------------------

/**
 * Render 1D histogram onto a Canvas 2D element with optional Log Counts Y-axis
 * and highlighted active selection range [normLo, normHi] in [0, 1].
 */
export function render1DHistogramCanvas(canvas, hist, { logCounts = true, range = null } = {}) {
  if (!canvas || !hist) return;
  const dpr = Math.min(globalThis.devicePixelRatio || 1, 2);
  const w = Math.max(120, Math.round((canvas.clientWidth || 280) * dpr));
  const h = Math.max(70, Math.round((canvas.clientHeight || 96) * dpr));
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
  }
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, w, h);

  // Background & subtle gridlines
  ctx.fillStyle = '#0a1017';
  ctx.fillRect(0, 0, w, h);
  ctx.strokeStyle = 'rgba(130, 160, 185, 0.14)';
  ctx.lineWidth = Math.max(1, dpr * 0.75);
  for (let g = 1; g <= 3; g++) {
    const gy = Math.round((h * g) / 4) + 0.5;
    ctx.beginPath();
    ctx.moveTo(0, gy);
    ctx.lineTo(w, gy);
    ctx.stroke();
  }

  const { counts, bins, maxBinCount } = hist;
  const maxY = logCounts ? Math.log1p(maxBinCount) : maxBinCount;
  const padTop = 6 * dpr;
  const padBot = 4 * dpr;
  const plotH = Math.max(10, h - padTop - padBot);
  const barW = w / bins;

  const hasRange = range && Number.isFinite(range.lo) && Number.isFinite(range.hi);
  const rLo = hasRange ? Math.min(range.lo, range.hi) : -1;
  const rHi = hasRange ? Math.max(range.lo, range.hi) : -1;

  // Highlight brush band behind bars
  if (hasRange) {
    const x0 = rLo * w;
    const x1 = rHi * w;
    ctx.fillStyle = 'rgba(245, 210, 64, 0.16)';
    ctx.fillRect(x0, 0, Math.max(2 * dpr, x1 - x0), h);
  }

  if (maxY > 0) {
    for (let b = 0; b < bins; b++) {
      const c = counts[b];
      if (!c) continue;
      const val = logCounts ? Math.log1p(c) : c;
      const bh = Math.max(1.5 * dpr, (val / maxY) * plotH);
      const bx = b * barW;
      const frac = (b + 0.5) / bins;
      const inRange = hasRange && frac >= rLo && frac <= rHi;
      ctx.fillStyle = inRange ? '#f6d54a' : '#8db87c';
      ctx.fillRect(bx, h - padBot - bh, Math.max(1, barW - 0.6 * dpr), bh);
    }
  }

  if (hasRange) {
    const x0 = rLo * w;
    const x1 = rHi * w;
    ctx.strokeStyle = '#ffd94a';
    ctx.lineWidth = 1.5 * dpr;
    ctx.beginPath();
    ctx.moveTo(x0, 0); ctx.lineTo(x0, h);
    ctx.moveTo(x1, 0); ctx.lineTo(x1, h);
    ctx.stroke();
  }
}

// Perceptually crisp dark-to-warm plasma/inferno ramp (0..1 -> [r,g,b])
function heatColor(t) {
  const c = Math.max(0, Math.min(1, t));
  if (c < 0.25) {
    const u = c / 0.25;
    return [Math.round(14 + u * 52), Math.round(22 + u * 18), Math.round(42 + u * 96)];
  }
  if (c < 0.55) {
    const u = (c - 0.25) / 0.30;
    return [Math.round(66 + u * 124), Math.round(40 + u * 30), Math.round(138 - u * 32)];
  }
  if (c < 0.82) {
    const u = (c - 0.55) / 0.27;
    return [Math.round(190 + u * 55), Math.round(70 + u * 105), Math.round(106 - u * 74)];
  }
  const u = (c - 0.82) / 0.18;
  return [Math.round(245 + u * 10), Math.round(175 + u * 75), Math.round(32 + u * 155)];
}

/**
 * Render 2D Max Scale (log10) [X] x Opacity [Y] log-density heatmap onto Canvas 2D,
 * with optional normalized marquee selection box { x0, y0, x1, y1 } in [0, 1]^2
 * (where y=0 is Opacity 0 bottom, y=1 is Opacity 1 top).
 */
export function render2DHeatmapCanvas(canvas, heatmap, { selectionBox = null } = {}) {
  if (!canvas || !heatmap) return;
  const dpr = Math.min(globalThis.devicePixelRatio || 1, 2);
  const w = Math.max(120, Math.round((canvas.clientWidth || 280) * dpr));
  const h = Math.max(96, Math.round((canvas.clientHeight || 140) * dpr));
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
  }
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#090f16';
  ctx.fillRect(0, 0, w, h);

  const { binsX, binsY, grid, maxCellCount } = heatmap;
  const cellW = w / binsX;
  const cellH = h / binsY;
  const logMax = Math.log1p(maxCellCount);

  if (logMax > 0) {
    for (let by = 0; by < binsY; by++) {
      const py = h - (by + 1) * cellH; // Opacity 0 at bottom, 1 at top
      const row = by * binsX;
      for (let bx = 0; bx < binsX; bx++) {
        const c = grid[row + bx];
        if (!c) continue;
        const t = Math.log1p(c) / logMax;
        const [r, g, b] = heatColor(t);
        ctx.fillStyle = `rgb(${r},${g},${b})`;
        ctx.fillRect(bx * cellW, py, Math.ceil(cellW), Math.ceil(cellH));
      }
    }
  }

  // Subtle quadrant guide lines (e.g. Opacity 0.35 & mid scale)
  ctx.strokeStyle = 'rgba(200, 220, 240, 0.16)';
  ctx.lineWidth = Math.max(1, dpr * 0.75);
  ctx.setLineDash([3 * dpr, 3 * dpr]);
  const yOpa = h * (1 - 0.35);
  ctx.beginPath();
  ctx.moveTo(0, yOpa); ctx.lineTo(w, yOpa);
  ctx.moveTo(w * 0.5, 0); ctx.lineTo(w * 0.5, h);
  ctx.stroke();
  ctx.setLineDash([]);

  // Draw marquee box if present
  if (selectionBox) {
    const x0 = Math.min(selectionBox.x0, selectionBox.x1) * w;
    const x1 = Math.max(selectionBox.x0, selectionBox.x1) * w;
    const yTop = (1 - Math.max(selectionBox.y0, selectionBox.y1)) * h;
    const yBot = (1 - Math.min(selectionBox.y0, selectionBox.y1)) * h;
    ctx.fillStyle = 'rgba(255, 217, 74, 0.22)';
    ctx.fillRect(x0, yTop, Math.max(2 * dpr, x1 - x0), Math.max(2 * dpr, yBot - yTop));
    ctx.strokeStyle = '#ffd94a';
    ctx.lineWidth = 1.6 * dpr;
    ctx.strokeRect(x0, yTop, Math.max(2 * dpr, x1 - x0), Math.max(2 * dpr, yBot - yTop));
  }
}

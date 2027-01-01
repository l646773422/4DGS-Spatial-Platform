import {parseFrameHeader, SH_BAND_COEFFS} from '../sequence-format.js';

const $ = id => document.getElementById(id);
const number = new Intl.NumberFormat('en-US', {maximumFractionDigits: 1});
const fmt = n => n == null ? '—' : number.format(n);
const rate = (bytes, fps) => (bytes * 8 * fps / 1e6).toFixed(2);
const budget = 150000;
const paths = ['curve', 'area', 'cursor', 'limit'];
const x = (i, n) => n === 1 ? 50 : 100 * i / (n - 1);

export function clearPanel() {
 for (const el of document.querySelectorAll('aside b, aside dd, #points, #codec, #range, #alphaRatio')) el.textContent = '—';
 for (const id of paths) $(id).removeAttribute('d');
 $('peak').disabled = $('marker').hidden = true;
 $('peak').textContent = '跳至峰值 ↗';
 $('budget').textContent = 'PICO · 3–15 万';
 $('budget').classList.remove('warn');
 $('alphaValue').textContent = '关 (≥ 0.000)';
 $('alphaKept').classList.remove('ok', 'warn');
 $('metricPsnr').classList.remove('ok', 'warn');
 $('metricSsim').classList.remove('ok', 'warn');
 $('metricScope').textContent = '质量（主体 ROI）';
 $('alphaMetrics').title = '基于无网格前景主体区域（ROI）对比计算';
 $('actual').textContent = 'WebGL2';
}

// Compute foreground-ROI and full-frame PSNR (RGB) + SSIM (Wang et al. 2004,
// 8x8 windows on Rec.601 luminance) from two RGBA Uint8Arrays rendered without grid.
export function computeImageMetrics(refBuf, testBuf, width, height, bg) {
 const n = width * height;
 if (!n || refBuf.length < n * 4 || testBuf.length < n * 4) return null;
 const [br, bgc, bb] = bg;
 let x0 = width, y0 = height, x1 = -1, y1 = -1;
 let fullSq = 0, maxDiff = 0;
 for (let y = 0; y < height; y++) {
  const row = y * width;
  for (let x = 0; x < width; x++) {
   const i = (row + x) * 4;
   const r1 = refBuf[i], g1 = refBuf[i + 1], b1 = refBuf[i + 2];
   const r2 = testBuf[i], g2 = testBuf[i + 1], b2 = testBuf[i + 2];
   const dr = r1 - r2, dg = g1 - g2, db = b1 - b2;
   fullSq += dr * dr + dg * dg + db * db;
   const ad = Math.max(Math.abs(dr), Math.abs(dg), Math.abs(db));
   if (ad > maxDiff) maxDiff = ad;
   const fg = Math.abs(r1 - br) + Math.abs(g1 - bgc) + Math.abs(b1 - bb) > 6 ||
    Math.abs(r2 - br) + Math.abs(g2 - bgc) + Math.abs(b2 - bb) > 6;
   if (fg) {
    if (x < x0) x0 = x;
    if (x > x1) x1 = x;
    if (y < y0) y0 = y;
    if (y > y1) y1 = y;
   }
  }
 }
 if (x1 < x0 || y1 < y0) {
  x0 = 0; y0 = 0; x1 = width - 1; y1 = height - 1;
 } else {
  const pad = 8;
  x0 = Math.max(0, x0 - pad); y0 = Math.max(0, y0 - pad);
  x1 = Math.min(width - 1, x1 + pad); y1 = Math.min(height - 1, y1 + pad);
 }
 const rw = x1 - x0 + 1, rh = y1 - y0 + 1;
 const luma1 = new Float32Array(rw * rh), luma2 = new Float32Array(rw * rh);
 let roiSq = 0;
 for (let y = 0; y < rh; y++) {
  const srcRow = (y0 + y) * width + x0;
  const dstRow = y * rw;
  for (let x = 0; x < rw; x++) {
   const i = (srcRow + x) * 4;
   const r1 = refBuf[i], g1 = refBuf[i + 1], b1 = refBuf[i + 2];
   const r2 = testBuf[i], g2 = testBuf[i + 1], b2 = testBuf[i + 2];
   const dr = r1 - r2, dg = g1 - g2, db = b1 - b2;
   roiSq += dr * dr + dg * dg + db * db;
   luma1[dstRow + x] = .299 * r1 + .587 * g1 + .114 * b1;
   luma2[dstRow + x] = .299 * r2 + .587 * g2 + .114 * b2;
  }
 }
 const roiMse = roiSq / (3 * rw * rh);
 const fullMse = fullSq / (3 * n);
 const psnr = roiMse <= 1e-12 ? Infinity : 10 * Math.log10(65025 / roiMse);
 const fullPsnr = fullMse <= 1e-12 ? Infinity : 10 * Math.log10(65025 / fullMse);
 const C1 = 6.5025, C2 = 58.5225;
 const win = Math.min(8, rw, rh), step = win >= 8 ? 4 : Math.max(1, win >> 1);
 let ssimSum = 0, wins = 0;
 for (let y = 0; y <= rh - win; y += step) {
  for (let x = 0; x <= rw - win; x += step) {
   let s1 = 0, s2 = 0, q1 = 0, q2 = 0, q12 = 0;
   for (let dy = 0; dy < win; dy++) {
    const off = (y + dy) * rw + x;
    for (let dx = 0; dx < win; dx++) {
     const a = luma1[off + dx], b = luma2[off + dx];
     s1 += a; s2 += b; q1 += a * a; q2 += b * b; q12 += a * b;
    }
   }
   const cnt = win * win;
   const m1 = s1 / cnt, m2 = s2 / cnt;
   const v1 = Math.max(0, q1 / cnt - m1 * m1);
   const v2 = Math.max(0, q2 / cnt - m2 * m2);
   const cov = q12 / cnt - m1 * m2;
   ssimSum += ((2 * m1 * m2 + C1) * (2 * cov + C2)) / ((m1 * m1 + m2 * m2 + C1) * (v1 + v2 + C2));
   wins++;
  }
 }
 const ssim = wins > 0 ? Math.max(0, Math.min(1, ssimSum / wins)) : 1;
 return {psnr, fullPsnr, ssim, maxDiff, roiWidth: rw, roiHeight: rh};
}

export function renderImageMetrics(metrics, scopeLabel) {
 const psnrEl = $('metricPsnr'), ssimEl = $('metricSsim'), diffEl = $('metricMaxDiff');
 $('metricScope').textContent = scopeLabel;
 psnrEl.classList.remove('ok', 'warn');
 ssimEl.classList.remove('ok', 'warn');
 if (!metrics) {
  psnrEl.textContent = ssimEl.textContent = diffEl.textContent = '—';
  $('alphaMetrics').title = '基于无网格前景主体区域（ROI）对比计算';
  return;
 }
 if (metrics.pending) {
  psnrEl.textContent = ssimEl.textContent = '暂停时计算';
  diffEl.textContent = '—';
  return;
 }
 const {psnr, fullPsnr, ssim, maxDiff, roiWidth, roiHeight} = metrics;
 psnrEl.textContent = Number.isFinite(psnr) ? psnr.toFixed(2) + ' dB' : '∞ dB';
 ssimEl.textContent = ssim.toFixed(4);
 diffEl.textContent = 'Δmax ' + maxDiff;
 psnrEl.classList.add(!Number.isFinite(psnr) || psnr >= 35 ? 'ok' : 'warn');
 ssimEl.classList.add(ssim >= .98 ? 'ok' : 'warn');
 const fullText = Number.isFinite(fullPsnr) ? fullPsnr.toFixed(2) + ' dB' : '∞ dB';
 $('alphaMetrics').title = '主体 ROI (' + roiWidth + '×' + roiHeight + ' px，已排除网格与大片背景) · 全画幅 PSNR: ' + fullText + ' · 最大单通道色差: ' + maxDiff + '/255';
}

export function formatBudgetLabel(n) {
 if (!(n > 0)) return '不限';
 const w = n / 10000;
 return Number.isInteger(w) ? w + ' 万' : (n >= 10000 ? w.toFixed(1) + ' 万' : fmt(n));
}

export function resolveBudgetFilter(slot, visibleCount, maxPoints) {
 const cap = Math.floor(Number(maxPoints) || 0);
 if (!(cap > 0)) return {active:false, pruned:false, kept:visibleCount, pruneScore:[0, 0, 0, 0]};
 if (visibleCount > 0 && visibleCount <= cap) {
  return {active:false, pruned:false, kept:visibleCount, pruneScore:[0, 0, 0, 0]};
 }
 const summary = slot?.scoreSummary;
 if (!summary?.hist?.length) {
  return {active:false, pruned:false, kept:null, pruneScore:[0, 0, 0, 0]};
 }
 const {hist, logMin, logMax, hardMaxScale, floaterMaxScale, rCap, positiveCount} = summary;
 if (positiveCount <= cap) {
  const minScore = Math.pow(2, logMin) * .5;
  return {active:true, pruned:positiveCount < visibleCount, kept:positiveCount,
   pruneScore:[minScore, hardMaxScale, floaterMaxScale, rCap]};
 }
 const bins = hist.length;
 let acc = 0;
 let cutBin = 0;
 let prevAcc = 0;
 for (let b = bins - 1; b >= 0; b--) {
  const c = hist[b];
  if (acc + c >= cap) {
   cutBin = b;
   prevAcc = acc;
   break;
  }
  acc += c;
 }
 const binCount = Math.max(1, hist[cutBin]);
 const frac = Math.min(1, Math.max(0, (cap - prevAcc) / binCount));
 const binPos = cutBin + 1 - frac;
 const logCut = logMin + (binPos / Math.max(1, bins - 1)) * (logMax - logMin);
 const minScore = Math.pow(2, logCut);
 return {
  active:true,
  pruned:true,
  kept:Math.min(visibleCount, cap),
  pruneScore:[minScore, hardMaxScale, floaterMaxScale, rCap],
 };
}

export function resolveFilterUniforms(slot, visibleCount, cfg, comparing = false) {
 if (comparing || !cfg) return {minAlpha:0, pruneScore:[0, 0, 0, 0], active:false};
 if (cfg.mode === 'budget') {
  const res = resolveBudgetFilter(slot, visibleCount, cfg.maxPoints);
  return {minAlpha:0, pruneScore:res.pruneScore, active:res.active, kept:res.kept, pruned:res.pruned};
 }
 const a = Math.max(0, cfg.alpha || 0);
 return {minAlpha:a, pruneScore:[0, 0, 0, 0], active:a > 0};
}

export function filterSummary(slot, visibleCount, cfg, comparing = false, ids = {
 value: 'alphaValue', kept: 'alphaKept', ratio: 'alphaRatio',
}, mergeInfo = null) {
 if (!cfg || (cfg.mode !== 'budget' && cfg.mode !== 'merge')) {
  return alphaSummary(slot, visibleCount, cfg?.alpha ?? 0, comparing, ids);
 }
 const isMerge = cfg.mode === 'merge';
 const cap = Math.floor(Number(cfg.maxPoints) || 0);
 $(ids.value).textContent = comparing
  ? '原图对比中（不限）'
  : cap > 0 ? (isMerge ? '合并 ≤ ' : '≤ ') + formatBudgetLabel(cap) : '不限';
 const keptEl = $(ids.kept), ratioEl = $(ids.ratio);
 keptEl.classList.remove('ok', 'warn');
 if (!slot && !visibleCount) {
  keptEl.textContent = ratioEl.textContent = '—';
  return null;
 }
 if (comparing || !(cap > 0)) {
  keptEl.textContent = fmt(visibleCount);
  keptEl.classList.add(visibleCount > budget ? 'warn' : 'ok');
  ratioEl.textContent = comparing ? '按住对比原图' : '100%（未裁剪）';
  return visibleCount;
 }
 const hasCleanupDel = isMerge && (mergeInfo?.deletedCount > 0);
 if (!hasCleanupDel && visibleCount <= cap) {
  keptEl.textContent = fmt(visibleCount);
  keptEl.classList.add(visibleCount > budget ? 'warn' : 'ok');
  ratioEl.textContent = isMerge ? '未超预算（0 合并）' : '未超预算（0 裁剪）';
  return visibleCount;
 }
 if (isMerge) {
  if (mergeInfo?.pending) {
   keptEl.textContent = '计算中…';
   keptEl.classList.add('warn');
   ratioEl.textContent = mergeInfo.backend === 'webgpu' ? 'WebGPU 合并中' : '矩匹配合并中';
   return null;
  }
  if (mergeInfo?.error) {
   keptEl.textContent = '合并失败';
   keptEl.classList.add('warn');
   ratioEl.textContent = mergeInfo.error;
   return null;
  }
  const outCount = mergeInfo?.count ?? Math.min(visibleCount, cap);
  const backendTag = mergeInfo?.backend === 'webgpu' ? 'WebGPU ' : (mergeInfo?.backend === 'cpu' ? 'CPU ' : '');
  const msTag = mergeInfo?.elapsedMs != null ? ' · ' + backendTag + Math.round(mergeInfo.elapsedMs) + 'ms' : '';
  keptEl.textContent = fmt(outCount);
  keptEl.classList.add(outCount > budget ? 'warn' : 'ok');
  if (hasCleanupDel) {
   const origCount = mergeInfo.origCount ?? visibleCount;
   const cleanedCount = mergeInfo.cleanedCount ?? Math.max(0, origCount - mergeInfo.deletedCount);
   ratioEl.textContent = '原始 ' + fmt(origCount) + ' 点 → 清理后 ' + fmt(cleanedCount) + ' 点 → 矩匹配合并 ' + fmt(outCount) + ' 点' + msTag;
  } else {
   const keptPct = visibleCount > 0 ? outCount * 100 / visibleCount : 0;
   const cutPct = Math.max(0, 100 - keptPct);
   ratioEl.textContent = '合并保留 ' + keptPct.toFixed(1) + '%（减 ' + cutPct.toFixed(1) + '%' + msTag + '）';
  }
  return outCount;
 }
 const res = resolveBudgetFilter(slot, visibleCount, cap);
 if (res.kept == null) {
  keptEl.textContent = '不支持';
  ratioEl.textContent = '无贡献度统计';
  return null;
 }
 const keptPct = visibleCount > 0 ? res.kept * 100 / visibleCount : 0;
 const cutPct = Math.max(0, 100 - keptPct);
 keptEl.textContent = fmt(res.kept);
 keptEl.classList.add(res.kept > budget ? 'warn' : 'ok');
 ratioEl.textContent = '保留 ' + keptPct.toFixed(1) + '%（裁 ' + cutPct.toFixed(1) + '%）';
 return res.kept;
}

export function alphaSummary(slot, visibleCount, threshold, comparing = false, ids = {
 value: 'alphaValue', kept: 'alphaKept', ratio: 'alphaRatio',
}) {
 const eff = comparing ? 0 : Math.max(0, threshold || 0);
 $(ids.value).textContent = comparing
  ? '原图对比中 (≥ 0.000)'
  : threshold > 0 ? '≥ ' + threshold.toFixed(3) : '关 (≥ 0.000)';
 const keptEl = $(ids.kept), ratioEl = $(ids.ratio);
 keptEl.classList.remove('ok', 'warn');
 if (!slot && !visibleCount) {
  keptEl.textContent = ratioEl.textContent = '—';
  return null;
 }
 if (eff <= 0) {
  keptEl.textContent = fmt(visibleCount);
  keptEl.classList.add(visibleCount > budget ? 'warn' : 'ok');
  ratioEl.textContent = comparing ? '按住对比原图' : '100%（未过滤）';
  return visibleCount;
 }
 const hist = slot?.alphaHistogram;
 if (!hist) {
  keptEl.textContent = '实时预览';
  ratioEl.textContent = '无直方图统计';
  return null;
 }
 const start = Math.min(hist.length - 1, Math.ceil(eff * 1000 - 1e-6));
 let kept = 0;
 for (let i = start; i < hist.length; i++) kept += hist[i];
 const total = visibleCount || kept;
 const keptPct = total > 0 ? kept * 100 / total : 0;
 const cutPct = Math.max(0, 100 - keptPct);
 keptEl.textContent = fmt(kept);
 keptEl.classList.add(kept > budget ? 'warn' : 'ok');
 ratioEl.textContent = '保留 ' + keptPct.toFixed(1) + '%（裁 ' + cutPct.toFixed(1) + '%）';
 return kept;
}

export function sequenceInfo(seq, fps) {
 const n = seq.frames.length;
 let bytes = 0, peak = 0;
 for (const f of seq.frames) {
  bytes += f.byteLength;
  peak = Math.max(peak, f.byteLength);
 }
 $('codec').textContent = seq.formatLabel || ('v' + seq.version + ' · ' + seq.codec);
 $('duration').textContent = n + ' 帧 / ' + (n / fps).toFixed(2) + ' s';
 $('size').textContent = (seq.totalBytes / 1048576).toFixed(2) + ' MiB';
 $('rates').textContent = rate(bytes / n, fps) + ' / ' + rate(peak, fps) + ' Mbit/s';
 $('range').textContent = n;
}

// Loose files and older containers may lack counts. Read only the necessary
// headers (and the occupancy mask for raw I3V1), outside the playback loop.
async function countFrame(seq, frame, signal) {
 if (typeof seq.countFrame === 'function') {
  frame.points = await seq.countFrame(frame, signal);
  return;
 }
 const {offset, byteLength, file} = frame;
 const read = (start, size) => (file ?? seq.reader).slice(offset + start, offset + start + size).arrayBuffer();
 const header = await read(0, Math.min(byteLength, seq.codec === 'ply' ? 16384 : 48));
 const info = parseFrameHeader(seq.codec, header, byteLength);
 if (info.anchorCount) frame.anchors = info.anchorCount;
 frame.points = info.count ?? info.expectedSurviving;
 if (frame.points == null) {
  // Each anchor has 59 floats followed (after all anchors) by 10 RGBA slots.
  const mask = new Float32Array(await read(16 + info.anchorCount * 59 * 4, info.anchorCount * 10 * 16));
  let count = 0;
  for (let j = 0; j < mask.length; j += 4) if (mask[j] > 0) count++;
  frame.points = count;
 }
}

export async function distribution(seq, signal) {
 const {frames} = seq, n = frames.length;
 for (const frame of frames) {
  if (frame.points != null) continue;
  signal.throwIfAborted();
  await countFrame(seq, frame, signal);
 }
 signal.throwIfAborted();
 const sorted = frames.map(f => f.points).sort((a, b) => a - b);
 const max = sorted[n - 1], over = sorted.filter(p => p > budget).length;
 const stats = {
  min: sorted[0], max, over,
  median: (sorted[Math.floor(n / 2)] + sorted[Math.floor((n - 1) / 2)]) / 2,
  mean: sorted.reduce((a, b) => a + b) / n,
  p95: sorted[Math.ceil(n * .95) - 1],
 };
 for (const [key, value] of Object.entries(stats)) $(key).textContent = fmt(value);
 const peak = frames.findIndex(f => f.points === max);
 $('peak').textContent = '峰值 #' + (peak + 1) + ' ↗';
 $('peak').disabled = false;
 $('budget').textContent = over ? 'PICO · 峰值超 15 万' : max < 30000 ? 'PICO · 低于 3 万' : 'PICO · 峰值在 3–15 万内';
 $('budget').classList.toggle('warn', over > 0);
 // Keep small clips legible even when the budget is far above the plot.
 const ceiling = max < 30000 ? Math.max(1, max * 1.25) : Math.max(max, budget);
 const y = p => 98 - Math.min(p, ceiling) * 90 / ceiling;
 $('marker').textContent = ceiling < budget ? '↑ 15 万' : '15 万';
 const line = n === 1 ? 'M0 ' + y(max) + 'H100' :
  'M' + frames.map((f, i) => x(i, n).toFixed(4) + ' ' + y(f.points).toFixed(2)).join('L');
 $('curve').setAttribute('d', line);
 $('area').setAttribute('d', line + 'V100H0Z');
 $('limit').setAttribute('d', 'M0 ' + y(budget) + 'H100');
 $('marker').style.top = y(budget) + '%';
 $('marker').hidden = false;
 return peak;
}

function sampledBounds({sampledGeometry: samples, model}) {
 if (!samples?.length) return '—';
 const spans = [];
 for (let k = 0; k < 3; k++) {
  let min = Infinity, max = -Infinity;
  for (let j = 0; j < samples.length; j += 10) {
   if (samples[j + 6] < 1 / 255) continue;
   const v = model[k] * samples[j] + model[k + 4] * samples[j + 1] + model[k + 8] * samples[j + 2];
   min = Math.min(min, v);
   max = Math.max(max, v);
  }
  if (!Number.isFinite(max - min)) return '—';
  spans.push((max - min).toFixed(2));
 }
 return spans.join(' × ') + ' m';
}

export function frameInfo(seq, actor, frame, fps, filterCfg = null, comparing = false, mergeInfo = null) {
 const m = actor.metrics, f = seq.frames[m.currentFrame];
 $('cursor').setAttribute('d', 'M' + x(m.currentFrame, seq.frames.length) + ' 0V100');
 $('index').textContent = m.currentFrame + 1;
 $('source').textContent = f.sourceFrame;
 $('points').textContent = fmt(f.points ?? frame.slot?.count ?? m.points);
 $('visible').textContent = fmt(m.points);
 $('anchors').textContent = fmt(m.anchors ?? f.anchors);
 $('bytes').textContent = fmt(f.byteLength) + ' B';
 $('bitrate').textContent = rate(f.byteLength, fps) + ' Mbit/s';
 $('sh').textContent = seq.version === 3 ? 'MLP / —' :
  'SH' + SH_BAND_COEFFS.indexOf(m.shCoeffs) + ' / ' + (frame.slot?.antialiased ? '开' : '关');
 $('calibration').textContent = (seq.actorCalibration ? '显式标定' : '首帧估算') +
  ' / ' + actor.config.referenceHeight.toFixed(3) + ' m';
 $('bounds').textContent = sampledBounds(frame);
 filterSummary(frame.slot, m.points, filterCfg ?? {mode:'alpha', alpha:0}, comparing, undefined, mergeInfo);
}

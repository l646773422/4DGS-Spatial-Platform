import {ActorPlayer, localCamera} from '../actor.js';
import {openViewerFiles} from './formats.js';
import {inspectGsseqFile} from '../ply-sequence-source.js';
import {localEntry} from '../xr/premiere/remote-sequence.js';
import {ground, orbit} from './viewport.js';
import {clearPanel, computeImageMetrics, distribution, filterSummary, formatBudgetLabel, frameInfo, renderImageMetrics, resolveFilterUniforms, sequenceInfo} from './inspect.js';
import {getWebGpuMergeEngine, isWebGpuSupported, sortDepthsFast} from './moment-merge-webgpu.js';
import {exportGsseqInBrowser, pickBrowserSaveTarget} from './gsseq-browser-exporter.js';
import {createCleanupWorkbench} from './cleanup/workbench-ui.js';

const $ = id => document.getElementById(id);
const canvas = $('view');
const gl = canvas.getContext('webgl2', {alpha:false, antialias:false, depth:true});
const origin = {x:0, y:0, z:0};
let grid, background = [11, 17, 23], request, session;
let actor, seq, height, peak, lastIndex, lastFrame, pending, errorCode = 0;
const urlParams = new URLSearchParams(location.search);
const clampAlpha = v => Math.max(0, Math.min(1, Math.round(v * 1000) / 1000));
const clampBudget = v => Math.max(0, Math.floor(Number(v) || 0));
const urlAlpha = urlParams.has('alpha') ? Number(urlParams.get('alpha')) : NaN;
const urlBudget = urlParams.has('maxPoints') ? Number(urlParams.get('maxPoints')) : NaN;
const singleCfg = {
 mode: Number.isFinite(urlAlpha) && !Number.isFinite(urlBudget) ? 'alpha' : 'budget',
 maxPoints: Number.isFinite(urlBudget) ? clampBudget(urlBudget) : 0,
 alpha: Number.isFinite(urlAlpha) ? clampAlpha(urlAlpha) : 0,
};
const leftCfg = {mode:'budget', maxPoints:0, alpha:0};
const rightCfg = {
 mode: singleCfg.mode,
 maxPoints: singleCfg.maxPoints > 0 ? singleCfg.maxPoints : 120000,
 alpha: singleCfg.alpha > 0 ? singleCfg.alpha : .025,
};
let comparingAlpha = false;
let splitCompare = false;
let splitRatio = .5;
let exportSide = 'right';
let exportNameDirty = false;
let exporting = false;
let exportAbort = null;
let currentAsset = null;
let lastExportResult = null;
let lastSuggestedName = '';
let localMediaAvailable = false;
let localMediaRows = [];
const webgpuSortScratch = {};
let metricTimer = null, metricDirty = false, refReadBuf = null, testReadBuf = null;
let sampleStart = 0, samples = 0;
const fps = () => Number($('rate').value) || seq.fps;
let cleanupWorkbench = null;
const camera = orbit(canvas, () => { scheduleMetrics(160); invalidate(); }, {
 shouldBypassPointer: e => Boolean(cleanupWorkbench?.shouldBypassOrbit?.(e)),
 shouldBypassDblClick: () => Boolean(cleanupWorkbench?.isActive?.()),
 onWheel: e => Boolean(cleanupWorkbench?.onWheel?.(e)),
});
const LEFT_IDS = {value:'leftAlphaValue', kept:'leftAlphaKept', ratio:'leftAlphaRatio'};
const RIGHT_IDS = {value:'rightAlphaValue', kept:'rightAlphaKept', ratio:'rightAlphaRatio'};

const isCfgActive = cfg => (cfg.mode === 'budget' || cfg.mode === 'merge') ? cfg.maxPoints > 0 : cfg.alpha > 0;
const cfgSignature = cfg => cfg.mode === 'budget'
 ? 'b:' + cfg.maxPoints
 : cfg.mode === 'merge' ? 'm:' + cfg.maxPoints : 'a:' + cfg.alpha.toFixed(3);
const cfgShortLabel = cfg => cfg.mode === 'budget'
 ? (cfg.maxPoints > 0 ? formatBudgetLabel(cfg.maxPoints) : '原图')
 : cfg.mode === 'merge'
  ? (cfg.maxPoints > 0 ? '合并 ' + formatBudgetLabel(cfg.maxPoints) : '原图')
  : (cfg.alpha > 0 ? 'α' + cfg.alpha.toFixed(3) : '原图');
const fmtInt = n => Number.isFinite(n) ? Math.round(n).toLocaleString('en-US') : '—';

let mergeWorker = null;
let mergeReqSeq = 0;
const mergeCache = new Map(); // slotKey -> { status:'pending'|'ready'|'error', slot, count, elapsedMs, sortedBack, sorting, error, lastUsed }
let mergeGpuSlots = [];

const FILTER_ISOLATED_CODECS = new Set(['ply', 'sog-quantized', 'chunk-4dv']);

function mergeSlotKey(frameIndex, maxPoints) {
 const iso = seq && FILTER_ISOLATED_CODECS.has(seq.codec) && $('filter').checked ? 1 : 0;
 const rev = cleanupWorkbench?.getDeletionRevision?.() ?? 0;
 return frameIndex + ':' + maxPoints + ':' + iso + ':r' + rev;
}

function invalidateMergeCache() {
 mergeCache.clear();
 mergeReqSeq++;
 if (mergeWorker) {
  try { mergeWorker.postMessage({type:'clear'}); } catch {}
 }
}

function disposeMergeState() {
 if (mergeWorker) {
  mergeWorker.terminate();
  mergeWorker = null;
 }
 mergeCache.clear();
 mergeGpuSlots = [];
 mergeReqSeq++;
}

async function commitMergedPreviewSlot(slotKey, entry, frame, stats, sortMeta = null) {
 if (!actor?.metrics.ready || mergeCache.get(slotKey) !== entry) return;
 let slot = entry.slot;
 if (!slot || slot.released) {
  const inUse = new Set();
  for (const [k, v] of mergeCache.entries()) {
   if (k !== slotKey && v.slot && !v.slot.released) inUse.add(v.slot);
  }
  const freeSlot = mergeGpuSlots.find(s => s && !s.released && !inUse.has(s));
  if (freeSlot) {
   slot = freeSlot;
  } else if (mergeGpuSlots.length < 2) {
   slot = actor.renderer.createStaticSlot('viewer-merge-' + mergeGpuSlots.length);
   mergeGpuSlots.push(slot);
  } else {
   let lruKey = null, lruTime = Infinity;
   for (const [k, v] of mergeCache.entries()) {
    if (k !== slotKey && v.slot && v.lastUsed < lruTime) {
     lruTime = v.lastUsed;
     lruKey = k;
    }
   }
   if (lruKey) {
    slot = mergeCache.get(lruKey).slot;
    mergeCache.delete(lruKey);
   } else {
    slot = mergeGpuSlots[0];
   }
  }
 }
 await actor.renderer.uploadStaticSlot(slot, frame);
 if (!actor?.metrics.ready || mergeCache.get(slotKey) !== entry) return;
 entry.slot = slot;
 entry.status = 'ready';
 entry.count = stats?.outputCount ?? frame.count;
 entry.origCount = stats?.inputCount ?? entry.origCount ?? null;
 entry.cleanedCount = stats?.cleanedCount ?? entry.cleanedCount ?? null;
 entry.deletedCount = stats?.deletedCount ?? entry.deletedCount ?? 0;
 entry.elapsedMs = stats?.elapsedMs ?? null;
 entry.backend = stats?.backend || entry.backend || 'cpu';
 entry.sortMeta = sortMeta;
 entry.sortedBack = entry.initBack || [0, 0, 1];
 entry.lastUsed = performance.now();
 refreshMergeUi();
 scheduleMetrics(60);
 invalidate();
}

function ensureMergeWorker() {
 if (mergeWorker) return mergeWorker;
 mergeWorker = new Worker(new URL('./moment-merge-worker.js', import.meta.url));
 mergeWorker.onmessage = async ({data}) => {
  if (!actor?.metrics.ready || !seq) return;
  const entry = mergeCache.get(data.slotKey);
  if (!entry) return;
  if (data.type === 'error') {
   if (entry.reqId === data.requestId) {
    entry.status = 'error';
    entry.error = data.message || '合并失败';
    refreshMergeUi();
   }
   return;
  }
  if (data.type === 'sorted') {
   entry.sorting = false;
   if (entry.status === 'ready' && entry.slot && !entry.slot.released && actor?.renderer) {
    actor.renderer.uploadOrderImmediate(entry.slot, data.order);
    entry.sortedBack = entry.pendingBack || entry.sortedBack;
    entry.pendingBack = null;
    invalidate();
   }
   return;
  }
  if (data.type === 'sort-miss') {
   entry.sorting = false;
   return;
  }
  if (data.type === 'merged' && entry.reqId === data.requestId) {
   try {
    await commitMergedPreviewSlot(data.slotKey, entry, data.frame, {...(data.stats || {}), backend:'cpu'});
   } catch (err) {
    entry.status = 'error';
    entry.error = err?.message || String(err);
    refreshMergeUi();
   }
  }
 };
 return mergeWorker;
}

async function readFrameArrayBuffer(frameIndex) {
 const frame = seq?.frames?.[frameIndex];
 if (!frame) throw new Error('帧索引无效');
 if (typeof seq.reader?.frame === 'function') return await seq.reader.frame(frameIndex);
 const src = frame.file ?? seq.reader;
 if (typeof src?.slice === 'function') {
  return await src.slice(frame.offset, frame.offset + frame.byteLength).arrayBuffer();
 }
 throw new Error('当前素材来源不支持矩匹配合并预览');
}

function getMergeEntryForCfg(cfg, comparing = false) {
 if (comparing || !cfg || cfg.mode !== 'merge' || !(cfg.maxPoints > 0) || !actor?.metrics.ready || !seq) return null;
 const frameIndex = actor.metrics.currentFrame ?? 0;
 const frameState = cleanupWorkbench?.getFrameState?.(frameIndex) ?? null;
 const deletedCount = frameState ? (cleanupWorkbench?.getDeletedCount?.(frameIndex) ?? 0) : 0;
 const vis = actor.metrics.points ?? 0;
 if (deletedCount === 0 && vis > 0 && vis <= cfg.maxPoints) return null;
 if (!['ply', 'sog-quantized', 'chunk-4dv'].includes(seq.codec)) {
  return {status:'error', error:'仅支持 PLY/SOG2/4DV1'};
 }
 const key = mergeSlotKey(frameIndex, cfg.maxPoints);
 const existing = mergeCache.get(key);
 if (existing) {
  existing.lastUsed = performance.now();
  return existing;
 }
 const reqId = ++mergeReqSeq;
 const camBack = lastFrame?.model
  ? localCamera(lastFrame.model, camera.matrices().view).back
  : [0, 0, 1];
 const preferGpu = isWebGpuSupported();
 const rawFrameCount = lastFrame?.slot?.count ?? seq.frames?.[frameIndex]?.points ?? vis;
 const entry = {
  status:'pending', reqId, slot:null, count:null, elapsedMs:null,
  origCount: rawFrameCount,
  cleanedCount: Math.max(0, rawFrameCount - deletedCount),
  deletedCount,
  backend: preferGpu ? 'webgpu' : 'cpu', sortMeta:null,
  initBack:[...camBack], sortedBack:null, sorting:false, error:null, lastUsed:performance.now(),
 };
 mergeCache.set(key, entry);
 const codec = seq.codec;
 const filterIsolated = FILTER_ISOLATED_CODECS.has(codec) && $('filter').checked;
 // Snapshot deleted state bitmask so concurrent UI edits cannot mutate an in-flight job
 const stateSnapshot = frameState ? frameState.slice() : null;

 (async () => {
  try {
   const [buffer, gpuEngine] = await Promise.all([
    readFrameArrayBuffer(frameIndex),
    preferGpu ? getWebGpuMergeEngine() : Promise.resolve(null),
   ]);
   if (mergeCache.get(key) !== entry) return;

   if (gpuEngine && !gpuEngine.lost) {
    try {
     const res = await gpuEngine.mergeFrameForViewer({
      codec, buffer, maxPoints:cfg.maxPoints, filterIsolated, deletedState:stateSnapshot, cameraBack:camBack,
     });
     if (mergeCache.get(key) !== entry) return;
     await commitMergedPreviewSlot(key, entry, res.frame, res.stats, {
      visibleIds: res.visibleIds,
      sortPositions: res.sortPositions,
     });
     return;
    } catch {
     // Smoothly fall back to CPU Web Worker if WebGPU errors or loses device mid-frame
     if (mergeCache.get(key) !== entry) return;
    }
   }

   entry.backend = 'cpu';
   const worker = ensureMergeWorker();
   if (mergeCache.get(key) !== entry || !mergeWorker) return;
   worker.postMessage(
    {type:'merge', requestId:reqId, slotKey:key, codec, buffer, maxPoints:cfg.maxPoints, filterIsolated, deletedState:stateSnapshot, cameraBack:camBack},
    [buffer]
   );
  } catch (err) {
   if (mergeCache.get(key) !== entry) return;
   entry.status = 'error';
   entry.error = err?.message || String(err);
   refreshMergeUi();
  }
 })();

 return entry;
}

function maybeResortMergeEntry(entry, slotKey, frame, view) {
 if (!entry || entry.status !== 'ready' || entry.sorting || !frame?.model) return;
 const back = localCamera(frame.model, view).back;
 const sb = entry.sortedBack;
 const dot = sb ? (back[0] * sb[0] + back[1] * sb[1] + back[2] * sb[2]) : -1;
 if (dot >= 0.995) return;
 if (entry.sortMeta && entry.slot && !entry.slot.released && actor?.renderer) {
  const {visibleIds, sortPositions} = entry.sortMeta;
  const order = sortDepthsFast(visibleIds, sortPositions, visibleIds.length, back, webgpuSortScratch);
  actor.renderer.uploadOrderImmediate(entry.slot, order);
  entry.sortedBack = [...back];
  invalidate();
  return;
 }
 if (!mergeWorker) return;
 entry.sorting = true;
 entry.pendingBack = [...back];
 mergeWorker.postMessage({type:'sort', requestId:++mergeReqSeq, slotKey, cameraBack:back});
}

function mergeInfoForSummary(cfg, comparing = false) {
 const entry = getMergeEntryForCfg(cfg, comparing);
 if (!entry) return null;
 if (entry.status === 'pending') {
  return {
   pending:true,
   backend:entry.backend,
   origCount:entry.origCount,
   cleanedCount:entry.cleanedCount,
   deletedCount:entry.deletedCount || 0,
  };
 }
 if (entry.status === 'error') return {error:entry.error, backend:entry.backend, deletedCount:entry.deletedCount || 0};
 return {
  count:entry.count,
  elapsedMs:entry.elapsedMs,
  backend:entry.backend,
  origCount:entry.origCount,
  cleanedCount:entry.cleanedCount,
  deletedCount:entry.deletedCount || 0,
 };
}

function refreshMergeUi() {
 if (!actor?.metrics.ready) return;
 if (splitCompare) {
  filterSummary(lastFrame?.slot, actor.metrics.points, leftCfg, false, LEFT_IDS, mergeInfoForSummary(leftCfg, false));
  filterSummary(lastFrame?.slot, actor.metrics.points, rightCfg, false, RIGHT_IDS, mergeInfoForSummary(rightCfg, false));
 } else {
  filterSummary(lastFrame?.slot, actor.metrics.points, singleCfg, comparingAlpha, undefined, mergeInfoForSummary(singleCfg, comparingAlpha));
 }
}

class ExportedRangeFile {
 constructor(url, size, name) {
  this.url = new URL(url, location.href);
  this.size = size;
  this.name = name || 'cropped.gsseq';
  this.epoch = new AbortController();
  this.frames = [];
 }
 abort() {
  this.epoch.abort();
  this.epoch = new AbortController();
 }
 dispose() {
  this.epoch.abort();
 }
 async read(start, length, signal = this.epoch.signal) {
  const end = start + length - 1;
  const combined = AbortSignal.any([signal, this.epoch.signal, AbortSignal.timeout(20000)]);
  const res = await fetch(this.url, {
   signal: combined,
   headers: {Range: 'bytes=' + start + '-' + end},
   mode: 'same-origin',
   redirect: 'error',
   cache: 'no-store',
  });
  if (res.status !== 206 && !(res.status === 200 && start === 0 && length === this.size)) {
   throw Error('读取裁剪结果失败（HTTP ' + res.status + '）');
  }
  const buf = await res.arrayBuffer();
  if (buf.byteLength !== length) throw Error('裁剪结果数据长度异常');
  return buf;
 }
 slice(start = 0, end = this.size) {
  const len = Math.max(0, end - start);
  return {size: len, arrayBuffer: () => this.read(start, len, this.epoch.signal)};
 }
 frame(index) {
  const {offset, byteLength} = this.frames[index];
  return this.read(offset, byteLength, this.epoch.signal);
 }
}

function activeExportCfg() {
 return splitCompare ? (exportSide === 'left' ? leftCfg : rightCfg) : singleCfg;
}

function exportEligibility() {
 if (!actor?.metrics.ready || !seq) return {ok:false, reason:'载入 .gsseq 后可落盘'};
 if (seq.kind !== 'gsseq') return {ok:false, reason:'仅支持 .gsseq 落盘'};
 if (![1, 2, 4].includes(seq.version) || !['ply', 'sog-quantized', 'chunk-4dv'].includes(seq.codec)) {
  return {ok:false, reason:'v' + seq.version + ' 锚点格式暂不支持落盘'};
 }
 return {ok:true, reason:'v' + seq.version + ' · ' + seq.codec};
}

function buildDefaultExportName() {
 const rawBase = (currentAsset?.mediaId || currentAsset?.name || seq?.name || 'sequence').replace(/\.(gsseq|gseq)$/i, '');
 const cfg = activeExportCfg();
 const hasCleanDel = Boolean(cleanupWorkbench?.hasDeletions?.());
 let tag = hasCleanDel ? 'clean' : 'cropped';
 if ((cfg.mode === 'budget' || cfg.mode === 'merge') && cfg.maxPoints > 0) {
  const prefix = (hasCleanDel ? 'clean_' : '') + (cfg.mode === 'merge' ? 'merge' : 'max');
  tag = cfg.maxPoints >= 1000 && cfg.maxPoints % 1000 === 0
   ? prefix + (cfg.maxPoints / 1000) + 'k'
   : prefix + cfg.maxPoints;
 } else if (cfg.mode === 'alpha' && cfg.alpha > 0) {
  tag = (hasCleanDel ? 'clean_' : '') + 'alpha' + cfg.alpha.toFixed(3).replace('.', '');
 }
 const total = seq?.frames?.length || 0;
 const s = Math.floor(Number($('exportStartFrame').value) || 1);
 const e = Math.floor(Number($('exportEndFrame').value) || total);
 const rangeTag = total > 1 && (s > 1 || e < total) ? 'f' + s + '-' + e : '';
 const parts = [rawBase, tag, rangeTag].filter(Boolean);
 if ($('exportTarget').value === 'local-media') {
  const slug = parts.join('-').toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/-{2,}/g, '-').replace(/^-|-$/g, '').slice(0, 48).replace(/-$/g, '');
  return slug || 'cropped-seq';
 }
 const safeStem = parts.join('_').replace(/[^A-Za-z0-9._\-\u4e00-\u9fff]+/g, '_').replace(/^_+|_+$/g, '') || 'cropped';
 return safeStem + '.gsseq';
}

function setExportStatus(kind, text, detail = '', {preview = false, suggested = ''} = {}) {
 const box = $('exportStatus');
 box.hidden = !text;
 box.classList.remove('ok', 'err');
 if (kind === 'ok' || kind === 'err') box.classList.add(kind);
 $('exportStatusText').textContent = text || '';
 $('exportStatusDetail').hidden = !detail;
 $('exportStatusDetail').textContent = detail || '';
 lastSuggestedName = suggested || '';
 $('exportPreviewBtn').hidden = !preview;
 $('exportUseSuggestedBtn').hidden = !suggested;
 if (suggested) $('exportUseSuggestedBtn').textContent = '改用 ' + suggested;
 $('exportStatusActions').hidden = !preview && !suggested;
}

function updateExportProgress(info) {
 const box = $('exportProgressBox');
 if (!info) {
  box.hidden = true;
  $('exportProgressFill').style.width = '0%';
  $('exportProgressTrack').setAttribute('aria-valuenow', '0');
  return;
 }
 box.hidden = false;
 const pct = info.total > 0 ? Math.min(100, Math.round((info.done * 100) / info.total)) : 0;
 $('exportProgressFrames').textContent = info.done + ' / ' + info.total + ' 帧 (' + pct + '%)';
 const badge = $('exportProgressBackend');
 badge.textContent = info.backend || 'CPU';
 badge.classList.toggle('cpu', info.backendId !== 'webgpu');
 $('exportProgressFill').style.width = pct + '%';
 $('exportProgressTrack').setAttribute('aria-valuenow', String(pct));
 $('exportProgressSpeed').textContent = info.fps > 0 ? info.fps.toFixed(1) + ' fps' : '准备中…';
 if (info.done >= info.total && info.total > 0) {
  $('exportProgressEta').textContent = '正在封包写头…';
 } else if (Number.isFinite(info.etaSec) && info.done > 0) {
  const s = Math.max(0, Math.ceil(info.etaSec));
  $('exportProgressEta').textContent = s >= 60
   ? '预计剩余 ' + Math.floor(s / 60) + 'm ' + (s % 60) + 's'
   : '预计剩余 ' + s + ' s';
 } else {
  $('exportProgressEta').textContent = '预计剩余 —';
 }
}

function syncExportUi() {
 const elig = exportEligibility();
 const disabled = exporting || !elig.ok;
 $('exportSidePills').hidden = !(splitCompare && actor?.metrics.ready);
 for (const b of $('exportSidePills').children) {
  b.setAttribute('aria-pressed', String(b.dataset.side === exportSide));
 }
 $('exportSourceHint').textContent = elig.reason;
 const cleanupBadge = $('exportCleanupBadge');
 if (cleanupBadge) {
  const delTotal = cleanupWorkbench?.getTotalDeletedCount?.() ?? 0;
  const delFrames = cleanupWorkbench?.getTotalDeletedFrames?.() ?? 0;
  if (elig.ok && delTotal > 0) {
   cleanupBadge.hidden = false;
   cleanupBadge.textContent = '已联动清理工作台：本序列已标记删除 ' + fmtInt(delTotal) + ' 点（覆盖 ' + delFrames + ' 帧），导出时自动剔除';
  } else {
   cleanupBadge.hidden = true;
   cleanupBadge.textContent = '';
  }
 }
 const localMediaOpt = $('exportTarget').querySelector('option[value="local-media"]');
 const distOpt = $('exportTarget').querySelector('option[value="dist"]');
 if (localMediaOpt) {
  localMediaOpt.hidden = !localMediaAvailable;
  localMediaOpt.disabled = !localMediaAvailable;
 }
 if (distOpt) {
  distOpt.hidden = !localMediaAvailable;
  distOpt.disabled = !localMediaAvailable;
 }
 if (!localMediaAvailable && $('exportTarget').value !== 'browser') {
  $('exportTarget').value = 'browser';
 }
 const isBrowserTarget = $('exportTarget').value === 'browser';
 $('exportOverwriteRow').hidden = isBrowserTarget;
 $('exportTarget').disabled = disabled;
 $('exportName').disabled = disabled;
 $('exportStartFrame').disabled = disabled;
 $('exportEndFrame').disabled = disabled;
 $('exportOverwrite').disabled = disabled || isBrowserTarget;
 $('exportBtn').disabled = disabled;
 $('exportBtn').textContent = exporting ? '正在裁剪落盘…' : '导出落盘';
 $('exportCancelBtn').hidden = !(exporting && isBrowserTarget);
 $('exportCancelBtn').disabled = !exportAbort || exportAbort.signal.aborted;
 $('exportName').placeholder = $('exportTarget').value === 'local-media' ? '本机素材 ID（如 demo-max120k）' : '输出文件名.gsseq';
 if (elig.ok && !exporting && !exportNameDirty && document.activeElement !== $('exportName')) {
  $('exportName').value = buildDefaultExportName();
 }
}

function applyFilterToRenderer(cfg, comparing = false) {
 if (!actor?.renderer) return;
 if (!comparing && cfg?.mode === 'merge') {
  actor.renderer.minAlpha = 0;
  actor.renderer.pruneScore = [0, 0, 0, 0];
  return;
 }
 const u = resolveFilterUniforms(lastFrame?.slot, actor.metrics.points, cfg, comparing);
 actor.renderer.minAlpha = u.minAlpha;
 actor.renderer.pruneScore = u.pruneScore;
}

function resolveSlotForCfg(cfg, frame, view, comparing = false) {
 if (cleanupWorkbench?.isActive?.()) {
  return {slot:frame.slot, ready:true, pending:false};
 }
 if (!comparing && cfg?.mode === 'merge' && cfg.maxPoints > 0) {
  const entry = getMergeEntryForCfg(cfg, false);
  if (entry?.status === 'ready' && entry.slot && !entry.slot.released) {
   maybeResortMergeEntry(entry, mergeSlotKey(actor.metrics.currentFrame ?? 0, cfg.maxPoints), frame, view);
   return {slot:entry.slot, ready:true, pending:false};
  }
  if (entry?.status === 'pending') return {slot:frame.slot, ready:false, pending:true};
 }
 return {slot:frame.slot, ready:true, pending:false};
}

function metricPair() {
 return splitCompare
  ? {ref:leftCfg, test:rightCfg, scope:'质量（右 vs 左 · 主体 ROI）'}
  : {ref:{mode:'budget', maxPoints:0, alpha:0}, test:comparingAlpha ? {mode:'budget', maxPoints:0, alpha:0} : singleCfg, scope:'质量（裁剪 vs 原图 · 主体 ROI）'};
}

function isSameEffect(a, b) {
 if (cfgSignature(a) === cfgSignature(b)) return true;
 if (!isCfgActive(a) && !isCfgActive(b)) return true;
 const vis = actor?.metrics.points ?? 0;
 const del = cleanupWorkbench?.getDeletedCount?.(actor?.metrics?.currentFrame ?? 0) ?? 0;
 if (vis > 0) {
  const aActive = a.mode === 'merge' ? (a.maxPoints > 0 && (vis > a.maxPoints || del > 0)) : resolveFilterUniforms(lastFrame?.slot, vis, a, false).active;
  const bActive = b.mode === 'merge' ? (b.maxPoints > 0 && (vis > b.maxPoints || del > 0)) : resolveFilterUniforms(lastFrame?.slot, vis, b, false).active;
  if (!aActive && !bActive) return true;
 }
 return false;
}

function scheduleMetrics(delay = 120) {
 clearTimeout(metricTimer);
 metricTimer = null;
 if (!actor?.metrics.ready) { metricDirty = false; return; }
 const pair = metricPair();
 if (actor.playing) {
  metricDirty = false;
  renderImageMetrics({pending:true}, pair.scope);
  return;
 }
 if (isSameEffect(pair.ref, pair.test)) {
  metricDirty = false;
  renderImageMetrics({psnr:Infinity, fullPsnr:Infinity, ssim:1, maxDiff:0, roiWidth:canvas.width, roiHeight:canvas.height}, pair.scope);
  return;
 }
 metricTimer = setTimeout(() => {
  metricTimer = null;
  metricDirty = true;
  invalidate();
 }, delay);
}

function evaluateMetrics(projection, view, frame, accumulation) {
 metricDirty = false;
 const pair = metricPair();
 if (actor.playing) { renderImageMetrics({pending:true}, pair.scope); return; }
 if (isSameEffect(pair.ref, pair.test)) {
  renderImageMetrics({psnr:Infinity, fullPsnr:Infinity, ssim:1, maxDiff:0, roiWidth:canvas.width, roiHeight:canvas.height}, pair.scope);
  return;
 }
 const W = canvas.width, H = canvas.height, bytes = W * H * 4;
 if (!bytes) return;
 if (!refReadBuf || refReadBuf.length !== bytes) {
  refReadBuf = new Uint8Array(bytes);
  testReadBuf = new Uint8Array(bytes);
 }
 const refSlotRes = resolveSlotForCfg(pair.ref, frame, view, false);
 const testSlotRes = resolveSlotForCfg(pair.test, frame, view, false);
 if (refSlotRes.pending || testSlotRes.pending) return;
 const clearAndDraw = (cfg, slotObj, dst) => {
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  gl.disable(gl.SCISSOR_TEST);
  gl.disable(gl.DEPTH_TEST);
  gl.viewport(0, 0, W, H);
  gl.clearColor(background[0] / 255, background[1] / 255, background[2] / 255, 1);
  gl.clear(gl.COLOR_BUFFER_BIT);
  applyFilterToRenderer(cfg, false);
  actor.drawView(projection, view, frame, {accumulation}, slotObj);
  gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
  gl.readPixels(0, 0, W, H, gl.RGBA, gl.UNSIGNED_BYTE, dst);
 };
 clearAndDraw(pair.ref, refSlotRes.slot, refReadBuf);
 clearAndDraw(pair.test, testSlotRes.slot, testReadBuf);
 renderImageMetrics(computeImageMetrics(refReadBuf, testReadBuf, W, H, background), pair.scope);
}

function setAlphaControlsDisabled(disabled) {
 $('budgetSlider').disabled = $('alphaSlider').disabled = $('splitToggle').disabled = disabled;
 $('budgetInput').disabled = $('alphaInput').disabled = disabled;
 $('filterModeBudget').disabled = $('filterModeMerge').disabled = $('filterModeAlpha').disabled = disabled;
 for (const b of $('budgetPresets').children) b.disabled = disabled;
 for (const b of $('alphaPresets').children) b.disabled = disabled;
 $('budgetCompare').disabled = disabled || singleCfg.maxPoints <= 0;
 $('alphaCompare').disabled = disabled || singleCfg.alpha <= 0;
}

function syncSliderAndInput(sliderId, inputId, value, baseMax, formatInput) {
 const slider = $(sliderId), input = $(inputId);
 slider.max = String(Math.max(baseMax, value));
 slider.value = String(value);
 if (document.activeElement !== input) input.value = formatInput(value);
}

function syncPresets(containerId, attr, value) {
 for (const b of $(containerId).children) {
  b.setAttribute('aria-pressed', String(Math.abs(Number(b.dataset[attr]) - value) < 1e-6));
 }
}

function syncModePills(containerId, mode) {
 for (const b of $(containerId).children) {
  b.setAttribute('aria-pressed', String(b.dataset.mode === mode));
 }
}

function syncSplitUi() {
 const active = splitCompare && !!actor?.metrics.ready;
 const budgetSliderBase = Math.max(250000, seq?.frames?.[peak]?.points ?? 0);
 $('splitToggle').setAttribute('aria-pressed', String(active));
 $('splitOverlay').hidden = !active;
 $('singleAlphaControls').hidden = active;
 $('splitAlphaHint').hidden = !active;
 $('splitDivider').style.left = (splitRatio * 100).toFixed(3) + '%';

 syncModePills('leftModePills', leftCfg.mode);
 $('leftBudgetBox').hidden = leftCfg.mode === 'alpha';
 $('leftAlphaBox').hidden = leftCfg.mode !== 'alpha';
 syncSliderAndInput('leftBudgetSlider', 'leftBudgetInput', leftCfg.maxPoints, budgetSliderBase, v => String(v));
 syncSliderAndInput('leftAlphaSlider', 'leftAlphaInput', leftCfg.alpha, .25, v => v > 0 ? v.toFixed(3).replace(/\.?0+$/, '') : '0');
 syncPresets('leftBudgetPresets', 'budget', leftCfg.maxPoints);
 syncPresets('leftAlphaPresets', 'alpha', leftCfg.alpha);

 syncModePills('rightModePills', rightCfg.mode);
 $('rightBudgetBox').hidden = rightCfg.mode === 'alpha';
 $('rightAlphaBox').hidden = rightCfg.mode !== 'alpha';
 syncSliderAndInput('rightBudgetSlider', 'rightBudgetInput', rightCfg.maxPoints, budgetSliderBase, v => String(v));
 syncSliderAndInput('rightAlphaSlider', 'rightAlphaInput', rightCfg.alpha, .25, v => v > 0 ? v.toFixed(3).replace(/\.?0+$/, '') : '0');
 syncPresets('rightBudgetPresets', 'budget', rightCfg.maxPoints);
 syncPresets('rightAlphaPresets', 'alpha', rightCfg.alpha);

 if (active) {
  $('alphaValue').textContent = cfgShortLabel(leftCfg) + ' | ' + cfgShortLabel(rightCfg);
  filterSummary(lastFrame?.slot, actor.metrics.points, leftCfg, false, LEFT_IDS, mergeInfoForSummary(leftCfg, false));
  filterSummary(lastFrame?.slot, actor.metrics.points, rightCfg, false, RIGHT_IDS, mergeInfoForSummary(rightCfg, false));
 }
}

function syncAlphaUi() {
 const budgetSliderBase = Math.max(250000, seq?.frames?.[peak]?.points ?? 0);
 syncModePills('filterModeTabs', singleCfg.mode);
 $('budgetControlBox').hidden = singleCfg.mode === 'alpha';
 $('alphaControlBox').hidden = singleCfg.mode !== 'alpha';
 syncSliderAndInput('budgetSlider', 'budgetInput', singleCfg.maxPoints, budgetSliderBase, v => String(v));
 syncSliderAndInput('alphaSlider', 'alphaInput', singleCfg.alpha, .25, v => v > 0 ? v.toFixed(3).replace(/\.?0+$/, '') : '0');
 syncPresets('budgetPresets', 'budget', singleCfg.maxPoints);
 syncPresets('alphaPresets', 'alpha', singleCfg.alpha);
 $('budgetCompare').disabled = !actor?.metrics.ready || singleCfg.maxPoints <= 0;
 $('alphaCompare').disabled = !actor?.metrics.ready || singleCfg.alpha <= 0;
 $('budgetCompare').classList.toggle('active', comparingAlpha && singleCfg.mode !== 'alpha');
 $('alphaCompare').classList.toggle('active', comparingAlpha && singleCfg.mode === 'alpha');
 applyFilterToRenderer(singleCfg, comparingAlpha);
 syncSplitUi();
 if (!splitCompare) {
  if (actor?.metrics.ready) filterSummary(lastFrame?.slot, actor.metrics.points, singleCfg, comparingAlpha, undefined, mergeInfoForSummary(singleCfg, comparingAlpha));
  else $('alphaValue').textContent = singleCfg.mode === 'alpha'
   ? (singleCfg.alpha > 0 ? '≥ ' + singleCfg.alpha.toFixed(3) : '关 (≥ 0.000)')
   : (singleCfg.maxPoints > 0 ? (singleCfg.mode === 'merge' ? '合并 ≤ ' : '≤ ') + formatBudgetLabel(singleCfg.maxPoints) : '不限');
 }
 syncExportUi();
 scheduleMetrics(90);
 invalidate();
}

function notice(message = '') {
 $('notice').hidden = !message;
 $('notice').textContent = message;
 $('drop').hidden = !!session || !!message;
}

function invalidate() {
 if (!request) request = requestAnimationFrame(render);
}

function checkGL() {
 errorCode ||= gl.getError();
 $('error').textContent = '0x' + errorCode.toString(16).padStart(4, '0');
}

function render(now) {
 request = null;
 if (!gl || gl.isContextLost()) return;
 try {
  const {view, projection} = camera.matrices();
  let frame;
  if (actor?.metrics.error) throw Error(actor.metrics.error);
  if (actor?.metrics.ready) {
   if (actor.playing && !$('loop').checked && actor.last != null &&
       actor.time + Math.min(.1, (now - actor.last) / 1000) * actor.playbackRate >= seq.frames.length / seq.fps) {
    seek(seq.frames.length - 1);
   }
   frame = actor.prepareFrame(view, origin, height, 0, now);
  }
  if (frame && metricDirty && !actor.playing) {
   evaluateMetrics(projection, view, frame, $('path').value);
  }
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  gl.disable(gl.SCISSOR_TEST);
  gl.disable(gl.DEPTH_TEST);
  gl.viewport(0, 0, canvas.width, canvas.height);
  gl.clearColor(background[0] / 255, background[1] / 255, background[2] / 255, 1);
  gl.clear(gl.COLOR_BUFFER_BIT);
  if ($('grid').checked) {
   grid ??= ground(gl);
   grid.draw(projection, view);
  }
  if (frame) {
   lastFrame = frame;
   if (seq?.kind === 'ftc-file') {
    const idx = Math.min(seq.frames.length - 1, Math.max(0, Math.floor((actor.time || 0) * seq.fps)));
    actor.metrics.currentFrame = idx;
   }
   cleanupWorkbench?.syncCurrentFrame();
   const accumulation = $('path').value;
   if (splitCompare) {
    const W = canvas.width, H = canvas.height;
    const splitPx = Math.max(1, Math.min(W - 1, Math.round(W * splitRatio)));
    const viewport = {x:0, y:0, width:W, height:H};
    const leftSlot = resolveSlotForCfg(leftCfg, frame, view, false).slot;
    applyFilterToRenderer(leftCfg, false);
    actor.drawView(projection, view, frame, {
     framebuffer:null, viewport, scissor:{x:0, y:0, width:splitPx, height:H}, accumulation,
    }, leftSlot);
    const rightSlot = resolveSlotForCfg(rightCfg, frame, view, false).slot;
    applyFilterToRenderer(rightCfg, false);
    actor.drawView(projection, view, frame, {
     framebuffer:null, viewport, scissor:{x:splitPx, y:0, width:W - splitPx, height:H}, accumulation,
    }, rightSlot);
    gl.disable(gl.SCISSOR_TEST);
   } else {
    const activeSlot = resolveSlotForCfg(singleCfg, frame, view, comparingAlpha).slot;
    applyFilterToRenderer(singleCfg, comparingAlpha);
    actor.drawView(projection, view, frame, {accumulation}, activeSlot);
   }
   cleanupWorkbench?.drawOverlay3D(projection, view);
   const m = actor.metrics, draw = actor.renderer.lastDrawStats;
   if (m.currentFrame === pending) pending = null;
   if (lastIndex !== m.currentFrame) {
    lastIndex = m.currentFrame;
    frameInfo(seq, actor, frame, fps(), singleCfg, comparingAlpha, mergeInfoForSummary(singleCfg, comparingAlpha));
    if (splitCompare) syncSplitUi();
    if (!actor.playing) scheduleMetrics(80);
    if (pending == null) $('timeline').value = lastIndex;
   }
   if (draw.drawn) {
    const path = draw.floatAccum ? 'Float' : $('path').value === 'direct' ? 'Direct' : 'Direct（回退）';
    if ($('actual').textContent !== path) $('actual').textContent = path;
   }
   if (!sampleStart) sampleStart = now;
   else samples++;
   if (now - sampleStart >= 500) {
    const ms = (now - sampleStart) / samples;
    $('timing').textContent = (1000 / ms).toFixed(1) + ' fps / ' + ms.toFixed(1) + ' ms';
    $('sort').textContent = (draw.orderMeta?.sortWorkerMs ?? m.sortMs ?? 0).toFixed(2) + ' ms';
    samples = 0;
    sampleStart = now;
    checkGL();
   }
  }
  const resolution = canvas.width + ' × ' + canvas.height;
  if ($('resolution').textContent !== resolution) $('resolution').textContent = resolution;
  if (actor) invalidate();
  else checkGL();
 } catch (error) {
  fail(error);
 }
}

function play(on) {
 if (!actor?.metrics.ready) return;
 if (on && !$('loop').checked && lastIndex === seq.frames.length - 1) seek(0);
 if (on) pending = null;
 actor.setExternalClock(null);
 actor.playing = on;
 actor.last = null;
 $('play').textContent = on ? 'Ⅱ' : '▶';
 $('play').ariaLabel = on ? '暂停' : '播放';
 scheduleMetrics(on ? 0 : 80);
}

function seek(index) {
 if (!seq) return;
 play(false);
 pending = Math.max(0, Math.min(seq.frames.length - 1, index));
 $('timeline').value = pending;
 if (!actor?.metrics.ready) return;
 const time = (pending + .001) / seq.fps;
 actor.seek(time);
 actor.setExternalClock(time);
}

function step(delta) {
 if (!actor?.metrics.ready) return;
 const n = seq.frames.length;
 const index = (pending ?? lastIndex ?? 0) + delta;
 seek($('loop').checked ? (index + n) % n : index);
}

function release() {
 clearTimeout(metricTimer);
 metricTimer = null;
 metricDirty = false;
 refReadBuf = testReadBuf = null;
 if (exportAbort) {
  exportAbort.abort();
  exportAbort = null;
 }
 updateExportProgress(null);
 disposeMergeState();
 cleanupWorkbench?.onAssetClosed();
 session?.abort();
 session = null;
 actor?.dispose();
 seq?.reader?.dispose?.();
 actor = seq = lastIndex = lastFrame = pending = null;
 currentAsset = null;
 exportNameDirty = false;
 comparingAlpha = false;
 sampleStart = samples = 0;
 $('transport').disabled = $('close').hidden = $('filterRow').hidden = true;
 $('filter').checked = false;
 $('exportStartFrame').value = $('exportEndFrame').value = '1';
 $('exportStartFrame').max = $('exportEndFrame').max = '1';
 $('exportName').value = '';
 $('exportOverwrite').checked = false;
 setAlphaControlsDisabled(true);
 $('alphaCompare').classList.remove('active');
 $('file').value = $('directory').value = $('media').value = '';
 $('name').textContent = '未载入素材';
 $('name').title = '';
 $('index').textContent = $('total').textContent = $('timeline').max = '0';
 $('source').textContent = '—';
 $('rate').value = '0';
 $('rate').options[0].text = '默认 fps';
 $('play').textContent = '▶';
 $('play').ariaLabel = '播放';
 clearPanel();
 syncAlphaUi();
 if (gl) checkGL();
}

function closeAsset() {
 singleCfg.mode = 'budget'; singleCfg.maxPoints = 0; singleCfg.alpha = 0;
 leftCfg.mode = 'budget'; leftCfg.maxPoints = 0; leftCfg.alpha = 0;
 rightCfg.mode = 'budget'; rightCfg.maxPoints = 120000; rightCfg.alpha = .025;
 splitCompare = false;
 splitRatio = .5;
 lastExportResult = null;
 setExportStatus('', '');
 release();
 camera.reset('reset', 1.6);
 notice();
}

function fail(error) {
 release();
 notice(error.message || String(error));
 $('close').hidden = false;
}

async function loadPlayer(signal, index = 0, resume = false) {
 const player = new ActorPlayer(gl);
 actor = player;
 player.playing = false;
 if (seq.kind === 'ftc-file') {
  await player.load({id:'viewer', name:seq.name, type:'4dgs', localFile:seq.file, localMetadata:seq.ftcMetadata});
 } else {
  await player.load({id:'viewer', name:seq.name, type:'4dgs', localSequence:seq});
 }
 if (signal.aborted || player !== actor) return;
 if (!player.metrics.ready) throw Error(player.metrics.error || '无法加载序列');
 player.playbackRate = fps() / seq.fps;
 lastIndex = null;
 lastFrame = null;
 $('transport').disabled = $('filter').disabled = false;
 setAlphaControlsDisabled(false);
 syncAlphaUi();
 seek(pending ?? index);
 cleanupWorkbench?.onAssetLoaded(seq);
 if (resume) play(true);
 notice();
 invalidate();
}

async function openAsset(read, name, mediaId = '', assetSource = null, {keepExportStatus = false} = {}) {
 release();
 if (!keepExportStatus) {
  lastExportResult = null;
  setExportStatus('', '');
 }
 session = new AbortController();
 const {signal} = session;
 $('close').hidden = false;
 $('media').value = mediaId;
 notice('正在读取序列…');
 try {
  if (!gl || gl.isContextLost()) throw Error('此设备无法使用 WebGL2');
  const source = await read(signal);
  if (signal.aborted) return;
  seq = source;
  currentAsset = assetSource || (mediaId
   ? {kind:'local-media', mediaId, name:name || mediaId}
   : {kind:'other', mediaId:'', name:name || source.name});
  height = seq.actorCalibration?.referenceHeight ?? 1.6;
  camera.reset('reset', height);
  $('name').textContent = $('name').title = name || seq.name;
  $('total').textContent = seq.frames.length;
  $('timeline').max = seq.frames.length - 1;
  $('exportStartFrame').value = '1';
  $('exportEndFrame').value = String(seq.frames.length);
  $('exportStartFrame').max = $('exportEndFrame').max = String(seq.frames.length);
  $('exportTarget').value = 'browser';
  $('rate').options[0].text = '默认 ' + seq.fps + ' fps';
  const canFilter = FILTER_ISOLATED_CODECS.has(seq.codec);
  $('filterRow').hidden = !canFilter;
  seq.filterIsolated = canFilter && $('filter').checked;
  $('filter').disabled = true;
  sequenceInfo(seq, fps());
  distribution(seq, signal).then(index => {
   if (!signal.aborted) {
    peak = index;
    lastIndex = null;
   }
  }).catch(error => { if (!signal.aborted) fail(error); });
  notice('正在准备首帧…');
  await loadPlayer(signal);
 } catch (error) {
  if (!signal.aborted) fail(error);
 }
}

function localFiles(files) {
 const list = Array.from(files);
 if (!list.length) return;
 const single = list.length === 1 ? list[0] : null;
 const assetSource = single && /\.(gsseq|gseq)$/i.test(single.name || '')
  ? {kind:'local-file', mediaId:'', file:single, name:single.name}
  : {kind:'other', mediaId:'', name:single?.name || ''};
 openAsset(signal => openViewerFiles(list, {signal}), single?.name, '', assetSource);
}

async function collect(entry, files) {
 if (entry.isFile) {
  const file = await new Promise((resolve, reject) => entry.file(resolve, reject));
  Object.defineProperty(file, 'webkitRelativePath', {value:entry.fullPath.slice(1)});
  files.push(file);
 } else {
  const reader = entry.createReader();
  for (;;) {
   const batch = await new Promise((resolve, reject) => reader.readEntries(resolve, reject));
   if (!batch.length) break;
   for (const child of batch) await collect(child, files);
  }
 }
}

$('open').onclick = $('drop').onclick = () => $('file').click();
$('folder').onclick = () => $('directory').click();
$('file').onchange = $('directory').onchange = e => localFiles(e.target.files);
$('close').onclick = closeAsset;
window.ondragover = e => {
 e.preventDefault();
 $('stage').classList.add('drag');
};
window.ondragleave = e => { if (!e.relatedTarget) $('stage').classList.remove('drag'); };
window.ondrop = async e => {
 e.preventDefault();
 $('stage').classList.remove('drag');
 const entries = [...e.dataTransfer.items].map(item => item.webkitGetAsEntry?.()).filter(Boolean);
 if (!entries.some(entry => entry.isDirectory)) return localFiles(e.dataTransfer.files);
 try {
  const files = [];
  for (const entry of entries) await collect(entry, files);
  localFiles(files);
 } catch (error) { fail(error); }
};

$('angles').onclick = e => {
 if (e.target.dataset.view) {
  camera.reset(e.target.dataset.view);
  scheduleMetrics(120);
 }
};
for (const button of $('colors').children) {
 const color = button.dataset.color;
 button.style.background = color;
 button.onclick = () => {
  for (const b of $('colors').children) b.setAttribute('aria-pressed', b === button);
   $('stage').classList.toggle('light', color === '#e6ebf0');
  background = color.match(/\w\w/g).map(hex => parseInt(hex, 16));
  scheduleMetrics(90);
  invalidate();
 };
}
$('grid').onchange = invalidate;
$('path').onchange = () => { scheduleMetrics(90); invalidate(); };
$('filterModeTabs').onclick = e => {
 const btn = e.target.closest('button[data-mode]');
 if (!btn || btn.disabled) return;
 singleCfg.mode = btn.dataset.mode;
 comparingAlpha = false;
 syncAlphaUi();
};
function bindCustomInput(inputId, cfg, field, clampFn, onUpdate) {
 const el = $(inputId);
 const apply = () => {
  if (el.value.trim() === '') return;
  const parsed = Number(el.value);
  if (!Number.isFinite(parsed)) return;
  if (field === 'maxPoints') {
   if (cfg.mode !== 'merge') cfg.mode = 'budget';
  } else {
   cfg.mode = 'alpha';
  }
  cfg[field] = clampFn(parsed);
  comparingAlpha = false;
  onUpdate();
 };
 el.oninput = apply;
 el.onchange = () => {
  if (el.value.trim() === '') {
   cfg[field] = 0;
   comparingAlpha = false;
  } else apply();
  syncAlphaUi();
 };
}
bindCustomInput('budgetInput', singleCfg, 'maxPoints', clampBudget, syncAlphaUi);
bindCustomInput('alphaInput', singleCfg, 'alpha', clampAlpha, syncAlphaUi);
bindCustomInput('leftBudgetInput', leftCfg, 'maxPoints', clampBudget, syncAlphaUi);
bindCustomInput('leftAlphaInput', leftCfg, 'alpha', clampAlpha, syncAlphaUi);
bindCustomInput('rightBudgetInput', rightCfg, 'maxPoints', clampBudget, syncAlphaUi);
bindCustomInput('rightAlphaInput', rightCfg, 'alpha', clampAlpha, syncAlphaUi);
$('budgetSlider').oninput = e => {
 if (singleCfg.mode !== 'merge') singleCfg.mode = 'budget';
 singleCfg.maxPoints = clampBudget(e.target.valueAsNumber);
 comparingAlpha = false;
 syncAlphaUi();
};
$('budgetPresets').onclick = e => {
 const btn = e.target.closest('button[data-budget]');
 if (!btn || btn.disabled) return;
 if (singleCfg.mode !== 'merge') singleCfg.mode = 'budget';
 singleCfg.maxPoints = Number(btn.dataset.budget);
 comparingAlpha = false;
 syncAlphaUi();
};
$('alphaSlider').oninput = e => {
 singleCfg.mode = 'alpha';
 singleCfg.alpha = clampAlpha(e.target.valueAsNumber);
 comparingAlpha = false;
 syncAlphaUi();
};
$('alphaPresets').onclick = e => {
 const btn = e.target.closest('button[data-alpha]');
 if (!btn || btn.disabled) return;
 singleCfg.mode = 'alpha';
 singleCfg.alpha = Number(btn.dataset.alpha);
 comparingAlpha = false;
 syncAlphaUi();
};
$('splitToggle').onclick = () => {
 if ($('splitToggle').disabled) return;
 splitCompare = !splitCompare;
 comparingAlpha = false;
 if (splitCompare && isCfgActive(singleCfg)) {
  rightCfg.mode = singleCfg.mode;
  if (singleCfg.mode === 'budget' || singleCfg.mode === 'merge') rightCfg.maxPoints = singleCfg.maxPoints;
  else rightCfg.alpha = singleCfg.alpha;
 }
 syncAlphaUi();
};
$('leftModePills').onclick = e => {
 const btn = e.target.closest('button[data-mode]');
 if (!btn) return;
 leftCfg.mode = btn.dataset.mode;
 syncAlphaUi();
};
$('rightModePills').onclick = e => {
 const btn = e.target.closest('button[data-mode]');
 if (!btn) return;
 rightCfg.mode = btn.dataset.mode;
 syncAlphaUi();
};
$('leftBudgetSlider').oninput = e => { if (leftCfg.mode !== 'merge') leftCfg.mode = 'budget'; leftCfg.maxPoints = clampBudget(e.target.valueAsNumber); syncAlphaUi(); };
$('rightBudgetSlider').oninput = e => { if (rightCfg.mode !== 'merge') rightCfg.mode = 'budget'; rightCfg.maxPoints = clampBudget(e.target.valueAsNumber); syncAlphaUi(); };
$('leftBudgetPresets').onclick = e => { const b = e.target.closest('button[data-budget]'); if (b) { if (leftCfg.mode !== 'merge') leftCfg.mode = 'budget'; leftCfg.maxPoints = Number(b.dataset.budget); syncAlphaUi(); } };
$('rightBudgetPresets').onclick = e => { const b = e.target.closest('button[data-budget]'); if (b) { if (rightCfg.mode !== 'merge') rightCfg.mode = 'budget'; rightCfg.maxPoints = Number(b.dataset.budget); syncAlphaUi(); } };
$('leftAlphaSlider').oninput = e => { leftCfg.mode = 'alpha'; leftCfg.alpha = clampAlpha(e.target.valueAsNumber); syncAlphaUi(); };
$('rightAlphaSlider').oninput = e => { rightCfg.mode = 'alpha'; rightCfg.alpha = clampAlpha(e.target.valueAsNumber); syncAlphaUi(); };
$('leftAlphaPresets').onclick = e => { const b = e.target.closest('button[data-alpha]'); if (b) { leftCfg.mode = 'alpha'; leftCfg.alpha = Number(b.dataset.alpha); syncAlphaUi(); } };
$('rightAlphaPresets').onclick = e => { const b = e.target.closest('button[data-alpha]'); if (b) { rightCfg.mode = 'alpha'; rightCfg.alpha = Number(b.dataset.alpha); syncAlphaUi(); } };
for (const panel of [$('splitLeftPanel'), $('splitRightPanel')]) {
 panel.onpointerdown = e => e.stopPropagation();
 panel.onwheel = e => e.stopPropagation();
}
{
 const divider = $('splitDivider');
 let dragging = false;
 const moveTo = clientX => {
  const rect = $('stage').getBoundingClientRect();
  if (rect.width <= 0) return;
  splitRatio = Math.max(.05, Math.min(.95, (clientX - rect.left) / rect.width));
  divider.style.left = (splitRatio * 100).toFixed(3) + '%';
  invalidate();
 };
 divider.onpointerdown = e => {
  e.preventDefault();
  e.stopPropagation();
  dragging = true;
  divider.classList.add('dragging');
  divider.setPointerCapture?.(e.pointerId);
  moveTo(e.clientX);
 };
 divider.onpointermove = e => {
  if (!dragging) return;
  e.stopPropagation();
  moveTo(e.clientX);
 };
 const stopDrag = e => {
  if (!dragging) return;
  dragging = false;
  divider.classList.remove('dragging');
  if (e.pointerId != null) try { divider.releasePointerCapture?.(e.pointerId); } catch {}
 };
 divider.onpointerup = divider.onpointercancel = stopDrag;
 divider.onkeydown = e => {
  if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
  e.preventDefault();
  e.stopPropagation();
  splitRatio = Math.max(.05, Math.min(.95, splitRatio + (e.key === 'ArrowRight' ? .02 : -.02)));
  divider.style.left = (splitRatio * 100).toFixed(3) + '%';
  invalidate();
 };
}
function endCompare() {
 if (!comparingAlpha) return;
 comparingAlpha = false;
 syncAlphaUi();
}
for (const btn of [$('alphaCompare'), $('budgetCompare')]) {
 btn.onpointerdown = e => {
  if (btn.disabled) return;
  e.preventDefault();
  comparingAlpha = true;
  syncAlphaUi();
 };
 btn.onpointerup = btn.onpointerleave = btn.onpointercancel = btn.onblur = endCompare;
}
$('filter').onchange = async () => {
 const {signal} = session;
 const index = pending ?? lastIndex ?? 0, resume = actor.playing;
 $('transport').disabled = $('filter').disabled = true;
 notice('正在重新解码…');
 disposeMergeState();
 actor.dispose();
 seq.filterIsolated = $('filter').checked;
 try { await loadPlayer(signal, index, resume); }
 catch (error) { if (!signal.aborted) fail(error); }
};
$('play').onclick = () => play(!actor.playing);
$('previous').onclick = () => step(-1);
$('next').onclick = () => step(1);
$('timeline').oninput = e => seek(e.target.valueAsNumber);
$('peak').onclick = () => seek(peak);
function chartIndex(e) {
 const rect = $('chart').getBoundingClientRect();
 return Math.round((e.clientX - rect.left) / rect.width * (seq.frames.length - 1));
}
$('chart').onclick = e => { if (seq) seek(chartIndex(e)); };
$('chart').onpointermove = e => {
 const f = seq?.frames[chartIndex(e)];
 $('chart').title = f?.points == null ? '点击跳帧' : '第 ' + (f.index + 1) + ' 帧 · ' + f.points.toLocaleString() + ' 点';
};
$('rate').onchange = () => {
 actor.playbackRate = fps() / seq.fps;
 lastIndex = null;
 sequenceInfo(seq, fps());
};
async function refreshMediaList(selectId = '') {
 try {
  const res = await fetch('/api/local-media', {mode:'same-origin', redirect:'error', cache:'no-store'});
  if (!res.ok) return;
  const rows = (await res.json()).sequences.filter(row => [1, 2, 3, 4].includes(row.version));
  localMediaRows = rows;
  localMediaAvailable = true;
  const currentVal = selectId || $('media').value;
  while ($('media').options.length > 1) $('media').remove(1);
  for (const row of rows) $('media').add(new Option(row.id + ' · v' + row.version, row.id));
  $('media').hidden = !rows.length;
  if (currentVal && rows.some(r => r.id === currentVal)) $('media').value = currentVal;
 } catch {}
}

async function runCropExport() {
 if (exporting) return;
 const elig = exportEligibility();
 if (!elig.ok) {
  setExportStatus('err', '当前素材暂不支持点云裁剪落盘：' + elig.reason);
  return;
 }
 const totalFrames = seq.frames.length;
 const startFrame = Math.floor(Number($('exportStartFrame').value) || 1);
 const endFrame = Math.floor(Number($('exportEndFrame').value) || totalFrames);
 if (!(startFrame >= 1 && endFrame >= startFrame && endFrame <= totalFrames)) {
  setExportStatus('err', '帧范围无效：请输入 1 到 ' + totalFrames + ' 之间的起止帧。');
  return;
 }
 const cfg = activeExportCfg();
 const outputTarget = $('exportTarget').value;
 const outputName = $('exportName').value.trim() || buildDefaultExportName();
 const overwrite = $('exportOverwrite').checked;
 const filterIsolated = FILTER_ISOLATED_CODECS.has(seq.codec) && $('filter').checked;

 // Pure-Web zero-backend streaming save (default path)
 if (outputTarget === 'browser') {
  const saveTarget = await pickBrowserSaveTarget(outputName);
  if (saveTarget.mode === 'cancelled') return;

  exportAbort = new AbortController();
  exporting = true;
  syncExportUi();
  setExportStatus('', saveTarget.mode === 'fsa'
   ? '正在浏览器本地流式处理并直写磁盘…'
   : '正在浏览器本地处理并准备下载保存…');

  try {
   const res = await exportGsseqInBrowser({
    seq,
    mode: cfg.mode,
    maxPoints: (cfg.mode === 'budget' || cfg.mode === 'merge') ? cfg.maxPoints : 0,
    minAlpha: cfg.mode === 'alpha' ? cfg.alpha : 0,
    filterIsolated,
    getFrameState: idx => cleanupWorkbench?.getFrameState?.(idx) ?? null,
    startFrame,
    endFrame,
    fileName: saveTarget.fileName,
    fileHandle: saveTarget.fileHandle,
    signal: exportAbort.signal,
    onProgress: info => {
     updateExportProgress(info);
     if (info.warning) {
      setExportStatus('', info.warning);
     }
    },
   });

   lastExportResult = res;
   const writeDesc = res.writeMode === 'fsa' ? '浏览器直写磁盘（流式零 OOM）' : '浏览器本地下载保存';
   const totalLine = res.deletedTotalPoints > 0
    ? ('总点数：原始 ' + fmtInt(res.sourceTotalPoints) + ' → 清理后 ' + fmtInt(res.cleanedTotalPoints) + ' → 导出 ' + fmtInt(res.croppedTotalPoints) + '（剔除 ' + fmtInt(res.deletedTotalPoints) + ' 删点 · 覆盖 ' + res.deletedFrames + ' 帧）')
    : ('总点数：' + fmtInt(res.sourceTotalPoints) + ' → ' + fmtInt(res.croppedTotalPoints) + '（减 ' + Number(res.prunedPct).toFixed(1) + '%）');
   const detail = [
    '保存方式：' + writeDesc + ' · 后端 ' + res.backendLabel,
    totalLine,
    '首帧点数：' + fmtInt(res.sourceFirstFramePoints) + ' → ' + fmtInt(res.croppedFirstFramePoints) + ' · ' + res.frameCount + ' 帧',
    '文件大小：' + Number(res.outputMiB).toFixed(2) + ' MiB · 耗时 ' + Number(res.elapsedSec).toFixed(2) + ' s（' + Number(res.avgFps).toFixed(1) + ' fps）',
   ].join('\n');
   setExportStatus('ok', '本地保存成功：' + res.fileName, detail, {preview: Boolean(res.fileHandle || res.previewFile)});
   $('exportStatusDetail').title = res.fileName;
  } catch (error) {
   if (error?.name === 'AbortError') {
    setExportStatus('', '已取消导出。');
   } else {
    setExportStatus('err', error?.message || String(error));
   }
  } finally {
   exporting = false;
   exportAbort = null;
   updateExportProgress(null);
   syncExportUi();
  }
  return;
 }

 if (cleanupWorkbench?.hasDeletions?.()) {
  setExportStatus('err', '清理工作台已标记删除点：请使用「浏览器本地保存（纯 Web，无需后端）」导出以确保删点自动剔除。');
  return;
 }

 // Optional secondary server-side export when serve.py is online
 const payload = {
  mode: cfg.mode,
  maxPoints: (cfg.mode === 'budget' || cfg.mode === 'merge') ? cfg.maxPoints : 0,
  minAlpha: cfg.mode === 'alpha' ? cfg.alpha : 0,
  filterIsolated,
  startFrame,
  endFrame,
  outputTarget,
  outputName,
  overwrite,
 };

 exporting = true;
 syncExportUi();
 setExportStatus('', currentAsset.kind === 'local-file' ? '正在上传并裁剪落盘，请稍候…' : '正在裁剪点云并写入磁盘，请稍候…');

 try {
  let response;
  if (currentAsset.kind === 'local-media') {
   response = await fetch('/api/viewer/crop-export', {
    method: 'POST',
    mode: 'same-origin',
    credentials: 'same-origin',
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({...payload, sourceMediaId: currentAsset.mediaId}),
   });
  } else if (currentAsset.kind === 'server-path') {
   response = await fetch('/api/viewer/crop-export', {
    method: 'POST',
    mode: 'same-origin',
    credentials: 'same-origin',
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({...payload, sourcePath: currentAsset.sourcePath}),
   });
  } else if (currentAsset.kind === 'local-file' && currentAsset.file) {
   const cfgHeader = encodeURIComponent(JSON.stringify({...payload, sourceFileName: currentAsset.file.name}));
   response = await fetch('/api/viewer/crop-export', {
    method: 'POST',
    mode: 'same-origin',
    credentials: 'same-origin',
    headers: {
     'Content-Type': 'application/octet-stream',
     'X-Crop-Config': cfgHeader,
    },
    body: currentAsset.file,
   });
  } else {
   throw Error('当前素材来源不支持服务端落盘导出，请改用「浏览器本地保存」。');
  }

  let data = null;
  const ct = response.headers.get('Content-Type') || '';
  if (ct.includes('application/json')) {
   try { data = await response.json(); } catch {}
  }
  if (!response.ok || !data?.ok) {
   if (data?.error) {
    setExportStatus('err', data.error, '', {suggested: data.code === 'TARGET_EXISTS' ? (data.suggestedName || '') : ''});
   } else if (response.status === 404 || response.status === 405) {
    setExportStatus('err', '当前静态站点未提供本机素材库写入接口，请切换为「浏览器本地保存（纯 Web，无需后端）」。');
   } else {
    setExportStatus('err', '裁剪落盘失败（HTTP ' + response.status + '），请检查服务端日志。');
   }
   return;
  }

  lastExportResult = data;
  const detail = [
   '落盘路径：' + data.relativePath,
   '总点数：' + fmtInt(data.sourceTotalPoints) + ' → ' + fmtInt(data.croppedTotalPoints) + '（裁 ' + Number(data.prunedPct).toFixed(1) + '%）',
   '首帧点数：' + fmtInt(data.sourceFirstFramePoints) + ' → ' + fmtInt(data.croppedFirstFramePoints) + ' · ' + data.frameCount + ' 帧',
   '文件大小：' + Number(data.outputMiB).toFixed(2) + ' MiB · 耗时 ' + Number(data.elapsedSec).toFixed(2) + ' s',
  ].join('\n');
  setExportStatus('ok', '落盘成功：' + data.fileName, detail, {preview: Boolean(data.previewUrl)});
  $('exportStatusDetail').title = data.outputPath;
  if (data.outputTarget === 'local-media' && data.outputMediaId) {
   await refreshMediaList();
  }
 } catch (error) {
  const msg = error instanceof TypeError
   ? '无法连接本机素材库服务，请改选「浏览器本地保存（纯 Web，无需后端）」直接导出。'
   : (error?.message || String(error));
  setExportStatus('err', msg);
 } finally {
  exporting = false;
  syncExportUi();
 }
}

async function previewExportedResult() {
 if (!lastExportResult) return;
 const res = lastExportResult;
 singleCfg.mode = 'budget';
 singleCfg.maxPoints = 0;
 singleCfg.alpha = 0;
 comparingAlpha = false;
 splitCompare = false;
 if (res.outputTarget === 'browser') {
  try {
   const file = res.fileHandle ? await res.fileHandle.getFile() : res.previewFile;
   if (!file) throw Error('未能读取本地导出文件，请重新打开。');
   openAsset(
    signal => openViewerFiles([file], {signal}),
    file.name || res.fileName,
    '',
    {kind:'local-file', mediaId:'', file, name:file.name || res.fileName},
    {keepExportStatus:true},
   );
  } catch (err) {
   setExportStatus('err', '打开本地导出结果失败：' + (err?.message || String(err)));
  }
  return;
 }
 if (!res.previewUrl) return;
 if (res.outputTarget === 'local-media' && res.outputMediaId) {
  await refreshMediaList(res.outputMediaId);
  const row = localMediaRows.find(item => item.id === res.outputMediaId);
  openAsset(
   async signal => (await localEntry(res.outputMediaId, signal, row)).localSequence,
   res.outputMediaId,
   res.outputMediaId,
   {kind:'local-media', mediaId:res.outputMediaId, name:res.outputMediaId},
   {keepExportStatus:true},
  );
  return;
 }
 openAsset(
  async signal => {
   const file = new ExportedRangeFile(res.previewUrl, res.outputBytes, res.fileName);
   const onAbort = () => file.abort();
   signal.addEventListener('abort', onAbort, {once:true});
   try {
    const index = await inspectGsseqFile(file, {signal});
    signal.throwIfAborted();
    file.frames = index.frames.map(({file: _f, ...frame}) => frame);
    return {...index, frames:file.frames, reader:file};
   } finally {
    signal.removeEventListener('abort', onAbort);
   }
  },
  res.fileName,
  '',
  {kind:'server-path', sourcePath:res.relativePath, name:res.fileName},
  {keepExportStatus:true},
 );
}

$('exportSidePills').onclick = e => {
 const btn = e.target.closest('button[data-side]');
 if (!btn) return;
 exportSide = btn.dataset.side;
 syncExportUi();
};
$('exportTarget').onchange = () => {
 exportNameDirty = false;
 syncExportUi();
};
$('exportName').oninput = () => { exportNameDirty = $('exportName').value.trim().length > 0; };
$('exportStartFrame').onchange = $('exportEndFrame').onchange = () => {
 if (!exportNameDirty) syncExportUi();
};
$('exportBtn').onclick = () => runCropExport();
$('exportCancelBtn').onclick = () => {
 if (exportAbort && !exportAbort.signal.aborted) {
  exportAbort.abort();
  $('exportCancelBtn').disabled = true;
  setExportStatus('', '正在取消导出…');
 }
};
$('exportPreviewBtn').onclick = () => previewExportedResult();
$('exportUseSuggestedBtn').onclick = () => {
 if (!lastSuggestedName) return;
 $('exportName').value = lastSuggestedName;
 exportNameDirty = true;
 setExportStatus('', '');
};

window.onkeydown = e => {
 if (cleanupWorkbench?.handleKeyDown(e)) return;
 if (!actor?.metrics.ready || e.target.matches('select, input[type=checkbox], input[type=number], input[type=text], textarea') || e.altKey || e.ctrlKey || e.metaKey) return;
 if (e.code === 'Space') play(!actor.playing);
 else if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && !e.target.matches('#alphaSlider, #budgetSlider, #leftAlphaSlider, #rightAlphaSlider, #leftBudgetSlider, #rightBudgetSlider, #splitDivider')) step(e.key === 'ArrowRight' ? 1 : -1);
 else return;
 e.preventDefault();
};

function listMedia() {
 const id = new URLSearchParams(location.search).get('media');
 const worker = new Worker(new URL('./media-index.js', import.meta.url));
 worker.onmessage = ({data}) => {
  worker.terminate();
  const rows = Array.isArray(data) ? data : (data?.rows || []);
  localMediaRows = rows;
  localMediaAvailable = Array.isArray(data) ? rows.length > 0 : Boolean(data?.available);
  for (const row of rows) $('media').add(new Option(row.id + ' · v' + row.version, row.id));
  $('media').hidden = !rows.length;
  function choose(value) {
   const row = localMediaRows.find(item => item.id === value);
   if (!row) return fail(Error('未找到本机序列，请检查索引或打开本地文件'));
   openAsset(
    async signal => (await localEntry(value, signal, row)).localSequence,
    value,
    value,
    {kind:'local-media', mediaId:value, name:value},
   );
  }
  $('media').onchange = e => { if (e.target.value) choose(e.target.value); };
  syncExportUi();
  if (id && !session) choose(id);
 };
 window.addEventListener('pagehide', () => worker.terminate(), {once:true});
}

new ResizeObserver(() => { scheduleMetrics(160); invalidate(); }).observe(canvas);
canvas.onwebglcontextlost = e => {
 e.preventDefault();
 grid = null;
 fail(Error('WebGL2 上下文丢失，请重新打开文件'));
};
canvas.onwebglcontextrestored = invalidate;
window.addEventListener('pagehide', () => {
 cleanupWorkbench?.dispose();
 release();
 cancelAnimationFrame(request);
 request = null;
 grid?.dispose();
 grid = null;
});
window.addEventListener('pageshow', e => {
 if (e.persisted) closeAsset();
 invalidate();
});
if (!gl) notice('此设备无法使用 WebGL2');
else {
 cleanupWorkbench = createCleanupWorkbench({
  gl,
  canvas,
  camera,
  getContext: () => ({actor, seq, lastFrame, currentAsset, background}),
  getMergeExportConfig: () => {
   const cfg = activeExportCfg();
   const budgetVal = cfg.maxPoints > 0 ? cfg.maxPoints : (singleCfg.maxPoints > 0 ? singleCfg.maxPoints : 120000);
   return {
    maxPoints: budgetVal,
    mode: cfg.mode,
    filterIsolated: Boolean(seq && FILTER_ISOLATED_CODECS.has(seq.codec) && $('filter').checked),
   };
  },
  onInvalidate: invalidate,
  onReplayFile: file => {
   cleanupWorkbench?.setActive(false);
   localFiles([file]);
  },
 });
 cleanupWorkbench.onMutation(() => {
  invalidateMergeCache();
  refreshMergeUi();
  syncExportUi();
  scheduleMetrics(80);
  invalidate();
 });
}
syncAlphaUi();
listMedia();

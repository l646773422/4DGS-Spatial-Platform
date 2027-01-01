/**
 * 3DGS / 4DGS Cleanup Workbench UI Controller.
 *
 * Low-coupling controller integrating:
 *   - Module 1: Per-splat state bitmask + zero-rebuild GPU uSplatState + sparse EditHistory + Clean Export
 *   - Module 2: 2D Screen-space selection (Rect / Brush / Lasso / Polygon)
 *   - Module 3: 3D Volume selection & interactive WebGL2 Gizmo (Box / Sphere + Crop Outside)
 *   - Module 4: 1D Histogram (6 metrics, Log Counts, Scope) + 2D Max Scale x Opacity Heatmap
 *   - Module 5: 4D Time Scope Bar (All Frames vs Active Window for FTC1 & multi-frame GSSEQ)
 */

import { multiply } from '../../gl-renderer.js';
import { localCamera } from '../../actor.js';
import {
  CleanupSessionStore,
  SPLAT_DELETED,
  buildFtcTimeMask,
} from './state-store.js';
import { extractFrameSoa, extractFtcSegmentSoa } from './splat-data-adapter.js';
import {
  VolumeGizmoRenderer,
  computeVolumeHandles,
  createDefaultVolume,
  fitVolumeToActiveSplats,
  rasterizeBrushToMask,
  rasterizePolygonToMask,
  selectBy2DMask,
  selectByRectMask,
  selectByVolumeMask,
} from './selection-tools.js';
import {
  METRIC_SPECS,
  compute1DHistogram,
  compute2DScaleOpacityHeatmap,
  formatMetricValue,
  fromAxisValue,
  render1DHistogramCanvas,
  render2DHeatmapCanvas,
  selectBy1DRangeMask,
  selectBy2DHeatmapMask,
} from './data-panel.js';
import {
  cleanExportInBrowser,
  pickCleanSaveTarget,
} from './clean-exporter.js';
import { exportGsseqInBrowser } from '../gsseq-browser-exporter.js';
import {
  findIsolatedIslands,
  floodFillFromSeed,
  pickSplatByRayCpu,
} from './magic-wand.js';
import {
  sampleSplatAttributes,
  selectByEyedropper,
} from './eyedropper.js';

const $ = id => document.getElementById(id);
const fmtInt = n => Number.isFinite(n) ? Math.round(n).toLocaleString('en-US') : '—';

const SET_OP_COLORS = {
  set:       { stroke: '#ffd94a', fill: 'rgba(255, 217, 74, 0.16)' },
  add:       { stroke: '#79f28b', fill: 'rgba(121, 242, 139, 0.16)' },
  remove:    { stroke: '#ff6b6b', fill: 'rgba(255, 107, 107, 0.16)' },
  intersect: { stroke: '#54d8ff', fill: 'rgba(84, 216, 255, 0.16)' },
};

export function createCleanupWorkbench({ gl, canvas, camera, getContext, getMergeExportConfig, onInvalidate, onReplayFile }) {
  const store = new CleanupSessionStore();
  let gizmoRenderer = null;

  let active = false;
  let tool = 'view'; // 'view' | 'rect' | 'brush' | 'lasso' | 'polygon' | 'volume' | 'wand' | 'eyedropper'
  let vizMode = 0; // 0=Normal, 1=Centers, 2=Rings, 3=X-Ray
  let setOpOverride = 'set'; // UI default set-op; Shift/Ctrl/Alt modifiers dynamically override
  let brushRadius = 36;
  let spaceHeld = false;

  // Frame SoA cache (LRU max 6 frames so memory stays flat)
  const soaCache = new Map();
  let lastSyncedKey = null;
  let lastSyncedCount = 0;
  let lastStateUploadMs = 0;
  let lastSelectionMs = 0;

  // Phase 2: Seed Pick + Flood Fill Magic Wand + Eyedropper state
  let lastSeed = null;
  let lastPickMs = 0;
  let lastWandInfo = null;
  let lastIslandInfo = null;
  let lastEyedropperInfo = null;
  let cachedGridKey = '';
  let cachedGrid = null;
  const wandCfg = {
    radius: 0.06,
    scaleMultiplier: 1.5,
    useColorTolerance: true,
    colorTolerance: 24,
    useOpacityTolerance: true,
    opacityTolerance: 0.25,
    maxSplats: 120000,
    islandRadius: 0.06,
    maxIslandSize: 300,
  };
  const eyedropperCfg = {
    colorSpace: 'lab',
    tolerance: 20,
    useMaxOpacity: false,
    maxOpacity: 0.45,
    useMinScale: false,
    minMaxScale: 0.015,
    spatialScope: 'all',
  };

  // 2D Interactive drawing state
  let pointerState = null; // { kind, pointerId, startX, startY, curX, curY, points, mode, handle }
  let polygonPoints = [];
  let hoverPos = null;
  let cachedHandles = [];

  // 3D Volume state
  const volume = createDefaultVolume();

  // Data panel state
  let hist1DMetric = 'opacity';
  let hist1DScope = 'all';
  let hist1DLogCounts = true;
  let hist1DData = null;
  let hist1DRange = { lo: 0, hi: 0.35 }; // normalized [0, 1]
  let hist1DDragging = false;
  let hist1DDragStart = 0;

  let heatmapData = null;
  let heatmapBox = { x0: 0.55, y0: 0.0, x1: 1.0, y1: 0.35 }; // normalized [0,1]^2 (y=0 bottom opacity=0)
  let heatmapDragging = false;
  let heatmapDragStart = null;

  // Clean export state
  let cleanExporting = false;
  let cleanExportAbort = null;
  let lastCleanExport = null;
  let cleanMergeBudgetDirty = false;
  let cleanExportNameDirty = false;

  const overlay = $('cleanupOverlay');

  function ensureGizmo() {
    if (!gizmoRenderer && gl && !gl.isContextLost()) {
      gizmoRenderer = new VolumeGizmoRenderer(gl);
    }
    return gizmoRenderer;
  }

  function currentFrameKey() {
    const { actor, seq } = getContext();
    if (!actor?.metrics?.ready || !seq) return -1;
    if (seq.kind === 'ftc-file') {
      return Math.max(0, actor.metrics.segment ?? 0);
    }
    return Math.max(0, actor.metrics.currentFrame ?? 0);
  }

  function currentFrameCount() {
    const { actor, seq, lastFrame } = getContext();
    if (!actor?.metrics?.ready || !seq) return 0;
    if (seq.kind === 'ftc-file') {
      const seg = Math.max(0, actor.metrics.segment ?? 0);
      return actor.resident?.entries?.[seg]?.live?.count ?? lastFrame?.slot?.count ?? 0;
    }
    return lastFrame?.slot?.count ?? seq.frames?.[currentFrameKey()]?.points ?? 0;
  }

  function resolveEffectiveSetOp(e) {
    if (e?.altKey) return 'intersect';
    if (e?.ctrlKey || e?.metaKey) return 'remove';
    if (e?.shiftKey) return 'add';
    return setOpOverride;
  }

  async function readFrameRawBytes(seq, frameIdx) {
    const frame = seq.frames[frameIdx];
    if (!frame) throw new Error('帧索引越界');
    if (typeof seq.reader?.frame === 'function') {
      return new Uint8Array(await seq.reader.frame(frameIdx));
    }
    const src = frame.file ?? seq.reader;
    if (typeof src?.slice === 'function') {
      return new Uint8Array(await src.slice(frame.offset, frame.offset + frame.byteLength).arrayBuffer());
    }
    throw new Error('当前素材不支持读取帧字节。');
  }

  async function getSoaForKey(frameKey) {
    if (soaCache.has(frameKey)) {
      const hit = soaCache.get(frameKey);
      soaCache.delete(frameKey);
      soaCache.set(frameKey, hit);
      return hit;
    }
    const { seq } = getContext();
    if (!seq) return null;
    let soa;
    if (seq.kind === 'ftc-file') {
      const seg = seq.ftcMetadata.sequence.segments[frameKey];
      if (!seg) return null;
      const ab = await seq.file.slice(seg.byteStart, seg.byteEnd).arrayBuffer();
      soa = await extractFtcSegmentSoa(ab);
    } else {
      const raw = await readFrameRawBytes(seq, frameKey);
      soa = extractFrameSoa(seq.codec, raw);
    }
    soaCache.set(frameKey, soa);
    if (soaCache.size > 6) {
      const oldest = soaCache.keys().next().value;
      soaCache.delete(oldest);
    }
    return soa;
  }

  function getActivePositions(soa) {
    const { seq, lastFrame } = getContext();
    if (!soa) return null;
    if (seq?.kind === 'ftc-file' && soa.vel && soa.timeCenter) {
      return soa.getPositionsAtTime(lastFrame?.local ?? 0);
    }
    return soa.pos;
  }

  function getCurrentTimeMask(soa, frameKey) {
    const { seq } = getContext();
    if (!soa || store.timeScope.mode !== 'window') return null;
    if (seq?.kind === 'ftc-file') {
      const seg = seq.ftcMetadata?.sequence?.segments?.[frameKey];
      const segStart = seg?.start ?? 0;
      return buildFtcTimeMask(soa, {
        mode: 'window',
        tStart: store.timeScope.tStart - segStart,
        tEnd: store.timeScope.tEnd - segStart,
      });
    }
    if (!store.isFrameInScope(frameKey)) {
      return new Uint8Array(soa.count); // all 0 => current frame outside window
    }
    return null;
  }

  function uploadStateToGpu(forceFull = false) {
    const { actor } = getContext();
    if (!actor?.renderer || !active) {
      actor?.renderer?.clearSplatState?.();
      return;
    }
    const key = currentFrameKey();
    const count = currentFrameCount();
    if (key < 0 || !(count > 0)) return;
    const buf = store.ensureFrame(key, count);
    const full = forceFull || lastSyncedKey !== key || lastSyncedCount !== count;
    if (full || buf.dirty) {
      lastStateUploadMs = actor.renderer.setSplatState(
        buf.data,
        buf.count,
        full ? 0 : buf.dirtyMinRow,
        full ? -1 : buf.dirtyMaxRow
      );
      buf.clearDirty();
      lastSyncedKey = key;
      lastSyncedCount = count;
    }
  }

  function syncStatsUi() {
    const key = currentFrameKey();
    const count = currentFrameCount();
    const buf = key >= 0 && count > 0 ? store.ensureFrame(key, count) : null;
    const c = buf ? buf.getCounts() : { total: 0, active: 0, selected: 0, locked: 0, hidden: 0, deleted: 0 };

    $('cwStatTotal').textContent = fmtInt(c.total);
    $('cwStatActive').textContent = fmtInt(c.active);
    $('cwStatSelected').textContent = fmtInt(c.selected);
    $('cwStatLocked').textContent = fmtInt(c.locked);
    $('cwStatHidden').textContent = fmtInt(c.hidden);
    $('cwStatDeleted').textContent = fmtInt(c.deleted);
    $('cwGpuUploadMs').textContent = lastStateUploadMs.toFixed(2) + ' ms';
    $('cwSelMs').textContent = lastSelectionMs.toFixed(2) + ' ms';

    const canUndo = store.history.canUndo;
    const canRedo = store.history.canRedo;
    $('cwUndo').disabled = !canUndo;
    $('cwRedo').disabled = !canRedo;
    $('cwToolUndo').disabled = !canUndo;
    $('cwToolRedo').disabled = !canRedo;
    $('cwHistoryBadge').textContent = `撤销 ${store.history.undoDepth} · 重做 ${store.history.redoDepth}`;

    const hasSel = c.selected > 0;
    $('cwLockSel').disabled = !hasSel;
    $('cwHideSel').disabled = !hasSel;
    $('cwDelSel').disabled = !hasSel;
    $('cwToolDelete').disabled = !hasSel;
    $('cwUnlockAll').disabled = c.locked === 0;
    $('cwUnhideAll').disabled = c.hidden === 0;

    const delSummary = store.totalDeletedAcrossFrames();
    const { seq } = getContext();
    const fmtTag = !seq ? '—' : (seq.kind === 'ftc-file' ? '.ftc (FTC1)' : (seq.kind === 'gsseq' ? `.gsseq (v${seq.version} ${seq.codec})` : '.ply'));
    $('cwCleanExportFmt').textContent = fmtTag;
    $('cwCleanExportDelInfo').textContent = delSummary.totalDeleted > 0
      ? `将物理剔除 ${fmtInt(delSummary.totalDeleted)} 点（${delSummary.editedFrames} 帧/段）`
      : '当前尚无已删除点（仍可导出副本）';
    const canSyncMerge = Boolean(
      seq && seq.kind === 'gsseq' &&
      [1, 2, 4].includes(seq.version) &&
      ['ply', 'sog-quantized', 'chunk-4dv'].includes(seq.codec)
    );
    const mergeRow = $('cwCleanMergeRow');
    const mergeBudgetRow = $('cwCleanMergeBudgetRow');
    const mergeCheck = $('cwCleanMergeEnable');
    const mergeBudgetInput = $('cwCleanMergeBudget');
    if (mergeRow) mergeRow.hidden = !canSyncMerge;
    if (mergeCheck) {
      mergeCheck.disabled = cleanExporting || !canSyncMerge;
      if (!canSyncMerge && mergeCheck.checked) mergeCheck.checked = false;
    }
    const mergeOn = Boolean(canSyncMerge && mergeCheck?.checked);
    if (mergeBudgetRow) mergeBudgetRow.hidden = !mergeOn;
    if (mergeBudgetInput) {
      mergeBudgetInput.disabled = cleanExporting || !mergeOn;
      if (canSyncMerge && !cleanMergeBudgetDirty && document.activeElement !== mergeBudgetInput) {
        const cfg = getMergeExportConfig?.();
        if (cfg?.maxPoints > 0) mergeBudgetInput.value = String(cfg.maxPoints);
      }
    }
    if (!cleanExportNameDirty && document.activeElement !== $('cwCleanExportName')) {
      $('cwCleanExportName').value = defaultCleanExportName();
    }
    $('cwCleanExportBtn').textContent = cleanExporting
      ? '正在纯 Web 流式导出…'
      : (mergeOn ? 'Clean + 矩匹配合并导出（纯 Web）' : 'Clean Export（纯 Web 落盘）');
    $('cwCleanExportBtn').disabled = cleanExporting || !seq;
  }

  function syncToolbarUi() {
    for (const btn of $('cwToolButtons').querySelectorAll('button[data-tool]')) {
      btn.setAttribute('aria-pressed', String(btn.dataset.tool === tool));
    }
    for (const btn of $('cwVizButtons').querySelectorAll('button[data-viz]')) {
      btn.setAttribute('aria-pressed', String(Number(btn.dataset.viz) === vizMode));
    }
    for (const btn of $('cwSetOpButtons').querySelectorAll('button[data-op]')) {
      btn.setAttribute('aria-pressed', String(btn.dataset.op === setOpOverride));
    }
    $('cwBrushRow').hidden = tool !== 'brush';
    $('cwBrushRadiusVal').textContent = brushRadius + 'px';
    $('cwBrushRadius').value = String(brushRadius);
    const crosshairTool = tool === 'rect' || tool === 'lasso' || tool === 'polygon' || tool === 'wand' || tool === 'eyedropper';
    canvas.classList.toggle('cw-cursor-crosshair', active && crosshairTool);
    canvas.classList.toggle('cw-cursor-none', active && tool === 'brush' && !spaceHeld);
  }

  function setVizMode(mode) {
    vizMode = ((Number(mode) | 0) % 4 + 4) % 4;
    const { actor } = getContext();
    if (actor?.renderer) {
      actor.renderer.inspectVizMode = active ? vizMode : 0;
    }
    syncToolbarUi();
    onInvalidate();
  }

  function syncSeedUi() {
    const swatch = $('cwSeedSwatch');
    const idEl = $('cwSeedId');
    const metaEl = $('cwSeedMeta');
    const eyeSwatch = $('cwEyeSwatch');
    const eyeMeta = $('cwEyeColorText');
    if (!lastSeed) {
      if (swatch) swatch.style.background = '#1b2632';
      if (eyeSwatch) eyeSwatch.style.background = '#1b2632';
      if (idEl) idEl.textContent = '未拾取种子点';
      if (metaEl) metaEl.textContent = '使用魔棒(O)或吸色器(Ctrl+E)点击画布拾取';
      if (eyeMeta) eyeMeta.textContent = '点击画布吸取目标颜色';
      $('cwEyedropperApply').disabled = true;
      $('cwEyedropperDelete').disabled = true;
      return;
    }
    if (swatch) swatch.style.background = lastSeed.hex;
    if (eyeSwatch) eyeSwatch.style.background = lastSeed.hex;
    const [r, g, b] = lastSeed.rgb.map(v => Math.round(v * 255));
    const [L, a, bb] = lastSeed.lab;
    const [px, py, pz] = lastSeed.pos;
    if (idEl) idEl.textContent = `#${lastSeed.index.toLocaleString('en-US')} · ${lastSeed.hex.toUpperCase()} (${lastPickMs.toFixed(2)}ms)`;
    if (metaEl) {
      metaEl.textContent = `α=${lastSeed.alpha.toFixed(3)} · sMax=${lastSeed.maxScale.toFixed(4)}m · (${px.toFixed(2)}, ${py.toFixed(2)}, ${pz.toFixed(2)})`;
    }
    if (eyeMeta) {
      eyeMeta.textContent = `RGB(${r},${g},${b}) · Lab(${L.toFixed(0)},${a.toFixed(0)},${bb.toFixed(0)})`;
    }
    $('cwEyedropperApply').disabled = false;
    $('cwEyedropperDelete').disabled = false;
  }

  function syncPhase2ControlInputs() {
    $('cwWandRadius').value = String(wandCfg.radius);
    $('cwWandRadiusVal').textContent = wandCfg.radius.toFixed(2) + 'm';
    $('cwWandColorEnable').checked = wandCfg.useColorTolerance;
    $('cwWandColorTol').value = String(wandCfg.colorTolerance);
    $('cwWandColorTolVal').textContent = 'ΔE ' + Math.round(wandCfg.colorTolerance);
    $('cwWandOpaEnable').checked = wandCfg.useOpacityTolerance;
    $('cwWandOpaTol').value = String(wandCfg.opacityTolerance);
    $('cwWandOpaTolVal').textContent = wandCfg.opacityTolerance.toFixed(2);
    $('cwIslandRadius').value = String(wandCfg.islandRadius);
    $('cwIslandMaxSize').value = String(wandCfg.maxIslandSize);

    $('cwEyeSpace').value = eyedropperCfg.colorSpace;
    $('cwEyeTol').max = eyedropperCfg.colorSpace === 'lab' ? '100' : '1';
    $('cwEyeTol').step = eyedropperCfg.colorSpace === 'lab' ? '1' : '0.01';
    $('cwEyeTol').value = String(eyedropperCfg.tolerance);
    $('cwEyeTolVal').textContent = eyedropperCfg.colorSpace === 'lab'
      ? ('ΔE ' + Math.round(eyedropperCfg.tolerance))
      : eyedropperCfg.tolerance.toFixed(2);
    $('cwEyeMaxOpaEnable').checked = eyedropperCfg.useMaxOpacity;
    $('cwEyeMaxOpa').value = String(eyedropperCfg.maxOpacity);
    $('cwEyeMinScaleEnable').checked = eyedropperCfg.useMinScale;
    $('cwEyeMinScale').value = String(eyedropperCfg.minMaxScale);
    $('cwEyeScope').value = eyedropperCfg.spatialScope;
    syncSeedUi();
  }

  function syncVolumeInputs() {
    $('cwVolShow').checked = volume.visible;
    for (const b of $('cwVolTypeButtons').querySelectorAll('button[data-vtype]')) {
      b.setAttribute('aria-pressed', String(b.dataset.vtype === volume.type));
    }
    $('cwVolBoxSizeRow').hidden = volume.type !== 'box';
    $('cwVolSphereRadiusRow').hidden = volume.type !== 'sphere';
    $('cwVolCx').value = volume.center[0].toFixed(2);
    $('cwVolCy').value = volume.center[1].toFixed(2);
    $('cwVolCz').value = volume.center[2].toFixed(2);
    $('cwVolSx').value = volume.size[0].toFixed(2);
    $('cwVolSy').value = volume.size[1].toFixed(2);
    $('cwVolSz').value = volume.size[2].toFixed(2);
    $('cwVolRadius').value = volume.radius.toFixed(2);
    $('cwVolRx').value = Math.round(volume.rotationDeg[0]);
    $('cwVolRy').value = Math.round(volume.rotationDeg[1]);
    $('cwVolRz').value = Math.round(volume.rotationDeg[2]);
  }

  function syncTimeScopeUi() {
    const { seq } = getContext();
    const isFtc = seq?.kind === 'ftc-file';
    const isMulti = seq && (isFtc || seq.frames.length > 1);
    $('cwTimeScopeBar').hidden = !active;
    for (const b of $('cwTimeModeButtons').querySelectorAll('button[data-tmode]')) {
      b.setAttribute('aria-pressed', String(b.dataset.tmode === store.timeScope.mode));
    }
    const winOn = store.timeScope.mode === 'window';
    $('cwTimeWindowInputs').hidden = !winOn;
    $('cwTimeFrameInputs').hidden = isFtc;
    $('cwTimeSecInputs').hidden = !isFtc;
    if (isFtc) {
      $('cwTimeTStart').value = store.timeScope.tStart.toFixed(2);
      $('cwTimeTEnd').value = store.timeScope.tEnd.toFixed(2);
      $('cwTimeTStart').max = $('cwTimeTEnd').max = (seq.duration || 1).toFixed(2);
    } else if (seq) {
      $('cwTimeFStart').value = String(store.timeScope.startFrame + 1);
      $('cwTimeFEnd').value = String(store.timeScope.endFrame + 1);
      $('cwTimeFStart').max = $('cwTimeFEnd').max = String(seq.frames.length);
    }
    $('cwTimeScopeHint').textContent = !isMulti
      ? '单帧 3DGS（全帧生效）'
      : (winOn
        ? (isFtc
          ? `时间窗 [${store.timeScope.tStart.toFixed(2)}s, ${store.timeScope.tEnd.toFixed(2)}s]`
          : `帧窗口 [#${store.timeScope.startFrame + 1} – #${store.timeScope.endFrame + 1}]`)
        : (isFtc ? `全时段 (0 – ${(seq.duration || 0).toFixed(2)}s)` : `全序列 (1 – ${seq.frames.length} 帧)`));
  }

  function updateHistogramReadout() {
    if (!hist1DData) {
      $('cwHist1DRangeText').textContent = '—';
      return;
    }
    const lo = Math.min(hist1DRange.lo, hist1DRange.hi);
    const hi = Math.max(hist1DRange.lo, hist1DRange.hi);
    const axLo = hist1DData.axisMin + lo * (hist1DData.axisMax - hist1DData.axisMin);
    const axHi = hist1DData.axisMin + hi * (hist1DData.axisMax - hist1DData.axisMin);
    const rawLo = fromAxisValue(axLo, hist1DData.logAxis);
    const rawHi = fromAxisValue(axHi, hist1DData.logAxis);
    $('cwHist1DRangeText').textContent =
      `${formatMetricValue(rawLo, hist1DMetric)} – ${formatMetricValue(rawHi, hist1DMetric)} (${fmtInt(hist1DData.totalCount)} 点)`;
  }

  function updateHeatmapReadout() {
    if (!heatmapData) {
      $('cwHeatmapRangeText').textContent = '—';
      return;
    }
    const x0 = Math.min(heatmapBox.x0, heatmapBox.x1);
    const x1 = Math.max(heatmapBox.x0, heatmapBox.x1);
    const y0 = Math.min(heatmapBox.y0, heatmapBox.y1);
    const y1 = Math.max(heatmapBox.y0, heatmapBox.y1);
    const lsLo = heatmapData.minLogScale + x0 * (heatmapData.maxLogScale - heatmapData.minLogScale);
    const lsHi = heatmapData.minLogScale + x1 * (heatmapData.maxLogScale - heatmapData.minLogScale);
    $('cwHeatmapRangeText').textContent =
      `Scale ${Math.pow(10, lsLo).toFixed(4)}–${Math.pow(10, lsHi).toFixed(4)} · α ${y0.toFixed(2)}–${y1.toFixed(2)}`;
  }

  async function refreshDataPanel() {
    if (!active) return;
    const key = currentFrameKey();
    if (key < 0) return;
    const soa = await getSoaForKey(key);
    if (!soa) return;
    const buf = store.ensureFrame(key, soa.count);
    const { lastFrame } = getContext();
    const { view, projection } = camera.matrices();
    const mvp = lastFrame?.model ? multiply(projection, multiply(view, lastFrame.model)) : null;
    const pos = getActivePositions(soa);
    const timeMask = getCurrentTimeMask(soa, key);

    hist1DData = compute1DHistogram(soa, buf.data, hist1DMetric, {
      bins: 80,
      scope: hist1DScope,
      mvp,
      pos,
      timeMask,
    });
    render1DHistogramCanvas($('cwHist1DCanvas'), hist1DData, {
      logCounts: hist1DLogCounts,
      range: hist1DRange,
    });
    updateHistogramReadout();

    heatmapData = compute2DScaleOpacityHeatmap(soa, buf.data, {
      binsX: 64,
      binsY: 48,
      scope: hist1DScope,
      mvp,
      pos,
      timeMask,
    });
    render2DHeatmapCanvas($('cwHeatmapCanvas'), heatmapData, {
      selectionBox: heatmapBox,
    });
    updateHeatmapReadout();
  }

  function redraw2DOverlay() {
    if (!overlay) return;
    if (!active) {
      overlay.hidden = true;
      return;
    }
    overlay.hidden = false;
    const dpr = Math.min(devicePixelRatio || 1, 2);
    const w = Math.max(1, Math.round(canvas.clientWidth * dpr));
    const h = Math.max(1, Math.round(canvas.clientHeight * dpr));
    if (overlay.width !== w || overlay.height !== h) {
      overlay.width = w;
      overlay.height = h;
    }
    const ctx = overlay.getContext('2d');
    ctx.clearRect(0, 0, w, h);
    ctx.save();
    ctx.scale(dpr, dpr);

    // Draw 3D Volume Gizmo interactive handle dots when volume visible
    if (volume.visible && cachedHandles.length) {
      for (const hnd of cachedHandles) {
        ctx.beginPath();
        ctx.arc(hnd.x, hnd.y, hnd.kind === 'move' ? 6.5 : 5.5, 0, Math.PI * 2);
        ctx.fillStyle = hnd.color;
        ctx.fill();
        ctx.strokeStyle = '#0b1117';
        ctx.lineWidth = 1.5;
        ctx.stroke();
        ctx.fillStyle = '#f3f1ea';
        ctx.font = 'bold 10px Consolas, monospace';
        ctx.fillText(hnd.label, hnd.x + 8, hnd.y + 3);
      }
    }

    // Draw active 2D selection shape
    if (pointerState && pointerState.kind === 'rect') {
      const style = SET_OP_COLORS[pointerState.mode] || SET_OP_COLORS.set;
      const x = Math.min(pointerState.startX, pointerState.curX);
      const y = Math.min(pointerState.startY, pointerState.curY);
      const rw = Math.abs(pointerState.curX - pointerState.startX);
      const rh = Math.abs(pointerState.curY - pointerState.startY);
      ctx.fillStyle = style.fill;
      ctx.fillRect(x, y, rw, rh);
      ctx.strokeStyle = style.stroke;
      ctx.lineWidth = 1.6;
      ctx.setLineDash([5, 4]);
      ctx.strokeRect(x, y, rw, rh);
      ctx.setLineDash([]);
    } else if (pointerState && pointerState.kind === 'brush' && pointerState.points.length) {
      const style = SET_OP_COLORS[pointerState.mode] || SET_OP_COLORS.set;
      ctx.strokeStyle = style.fill;
      ctx.lineWidth = brushRadius * 2;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.beginPath();
      ctx.moveTo(pointerState.points[0].x, pointerState.points[0].y);
      for (let i = 1; i < pointerState.points.length; i++) {
        ctx.lineTo(pointerState.points[i].x, pointerState.points[i].y);
      }
      ctx.stroke();
    } else if (pointerState && pointerState.kind === 'lasso' && pointerState.points.length > 1) {
      const style = SET_OP_COLORS[pointerState.mode] || SET_OP_COLORS.set;
      ctx.beginPath();
      ctx.moveTo(pointerState.points[0].x, pointerState.points[0].y);
      for (let i = 1; i < pointerState.points.length; i++) {
        ctx.lineTo(pointerState.points[i].x, pointerState.points[i].y);
      }
      ctx.closePath();
      ctx.fillStyle = style.fill;
      ctx.fill();
      ctx.strokeStyle = style.stroke;
      ctx.lineWidth = 1.6;
      ctx.stroke();
    }

    // Polygon vertices in progress
    if (tool === 'polygon' && polygonPoints.length) {
      const style = SET_OP_COLORS[setOpOverride] || SET_OP_COLORS.set;
      ctx.beginPath();
      ctx.moveTo(polygonPoints[0].x, polygonPoints[0].y);
      for (let i = 1; i < polygonPoints.length; i++) {
        ctx.lineTo(polygonPoints[i].x, polygonPoints[i].y);
      }
      if (hoverPos) ctx.lineTo(hoverPos.x, hoverPos.y);
      ctx.strokeStyle = style.stroke;
      ctx.lineWidth = 1.6;
      ctx.stroke();
      for (let i = 0; i < polygonPoints.length; i++) {
        ctx.beginPath();
        ctx.arc(polygonPoints[i].x, polygonPoints[i].y, i === 0 ? 5.5 : 3.5, 0, Math.PI * 2);
        ctx.fillStyle = i === 0 ? '#ffffff' : style.stroke;
        ctx.fill();
      }
    }

    // Live Brush cursor ring
    if (tool === 'brush' && hoverPos && !spaceHeld) {
      const style = SET_OP_COLORS[setOpOverride] || SET_OP_COLORS.set;
      ctx.beginPath();
      ctx.arc(hoverPos.x, hoverPos.y, brushRadius, 0, Math.PI * 2);
      ctx.strokeStyle = style.stroke;
      ctx.lineWidth = 1.5;
      ctx.stroke();
    }

    ctx.restore();
  }

  function commitAndSync(label, frameKey, diff) {
    if (diff && diff.indices.length) {
      store.commitFrameDiff(label, frameKey, diff);
    }
    uploadStateToGpu(false);
    syncStatsUi();
    refreshDataPanel();
    onInvalidate();
  }

  // -------------------------------------------------------------------------
  // Selection Operations (2D / 3D / 1D / 2D Heatmap / Multi-Frame Broadcast)
  // -------------------------------------------------------------------------

  async function apply2DRectSelection(rect, mode) {
    const key = currentFrameKey();
    const { lastFrame } = getContext();
    if (key < 0 || !lastFrame?.model) return;
    const t0 = performance.now();
    const soa = await getSoaForKey(key);
    if (!soa) return;
    const buf = store.ensureFrame(key, soa.count);
    const { view, projection } = camera.matrices();
    const mvp = multiply(projection, multiply(view, lastFrame.model));
    const pos = getActivePositions(soa);
    const hitMask = selectByRectMask(pos, soa.count, mvp, canvas.clientWidth, canvas.clientHeight, rect);
    const timeMask = getCurrentTimeMask(soa, key);
    const diff = buf.applySelection(hitMask, mode, timeMask);
    lastSelectionMs = performance.now() - t0;
    commitAndSync('2D Rect Select', key, diff);
  }

  async function apply2DBrushSelection(points, mode) {
    const key = currentFrameKey();
    const { lastFrame } = getContext();
    if (key < 0 || !lastFrame?.model || !points.length) return;
    const t0 = performance.now();
    const soa = await getSoaForKey(key);
    if (!soa) return;
    const buf = store.ensureFrame(key, soa.count);
    const { view, projection } = camera.matrices();
    const mvp = multiply(projection, multiply(view, lastFrame.model));
    const pos = getActivePositions(soa);
    const { maskData, maskW, maskH, stride, channelOffset } = rasterizeBrushToMask(
      points, brushRadius, canvas.clientWidth, canvas.clientHeight
    );
    const hitMask = selectBy2DMask(pos, soa.count, mvp, canvas.clientWidth, canvas.clientHeight, maskData, maskW, maskH, stride, channelOffset);
    const timeMask = getCurrentTimeMask(soa, key);
    const diff = buf.applySelection(hitMask, mode, timeMask);
    lastSelectionMs = performance.now() - t0;
    commitAndSync('2D Brush Select', key, diff);
  }

  async function apply2DPolygonSelection(points, mode, label = '2D Lasso Select') {
    const key = currentFrameKey();
    const { lastFrame } = getContext();
    if (key < 0 || !lastFrame?.model || points.length < 3) return;
    const t0 = performance.now();
    const soa = await getSoaForKey(key);
    if (!soa) return;
    const buf = store.ensureFrame(key, soa.count);
    const { view, projection } = camera.matrices();
    const mvp = multiply(projection, multiply(view, lastFrame.model));
    const pos = getActivePositions(soa);
    const { maskData, maskW, maskH, stride, channelOffset } = rasterizePolygonToMask(
      points, canvas.clientWidth, canvas.clientHeight
    );
    const hitMask = selectBy2DMask(pos, soa.count, mvp, canvas.clientWidth, canvas.clientHeight, maskData, maskW, maskH, stride, channelOffset);
    const timeMask = getCurrentTimeMask(soa, key);
    const diff = buf.applySelection(hitMask, mode, timeMask);
    lastSelectionMs = performance.now() - t0;
    commitAndSync(label, key, diff);
  }

  async function fitVolumeToSubject() {
    const key = currentFrameKey();
    const { lastFrame } = getContext();
    if (key < 0) return;
    const soa = await getSoaForKey(key);
    if (!soa) return;
    const buf = store.ensureFrame(key, soa.count);
    const pos = getActivePositions(soa);
    const fit = fitVolumeToActiveSplats(pos, soa.alpha, buf.data, soa.count, lastFrame?.model || null);
    volume.center = fit.center;
    volume.size = fit.size;
    volume.radius = fit.radius;
    volume.rotationDeg = [0, 0, 0];
    volume.visible = true;
    syncVolumeInputs();
    onInvalidate();
  }

  async function runVolumeAction(action, mode = setOpOverride) {
    const key = currentFrameKey();
    const { lastFrame, seq } = getContext();
    if (key < 0 || !seq) return;
    const t0 = performance.now();
    const model = lastFrame?.model || null;

    // Multi-frame broadcast when Crop Outside is triggered on multi-frame GSSEQ with window or all frames
    if (action === 'crop-outside-window' && seq.kind !== 'ftc-file' && seq.frames.length > 1) {
      const [lo, hi] = store.getTargetFrameRange(seq.frames.length);
      const frameDiffs = new Map();
      for (let f = lo; f <= hi; f++) {
        const soa = await getSoaForKey(f);
        if (!soa) continue;
        const buf = store.ensureFrame(f, soa.count);
        const outsideMask = selectByVolumeMask(soa.pos, soa.count, volume, model, true);
        const diff = buf.deleteWhere(i => outsideMask[i] !== 0);
        if (diff) frameDiffs.set(f, diff);
      }
      lastSelectionMs = performance.now() - t0;
      store.commitMultiFrameDiffs('3D Crop Outside (Window)', frameDiffs);
      uploadStateToGpu(true);
      syncStatsUi();
      refreshDataPanel();
      onInvalidate();
      return;
    }

    const soa = await getSoaForKey(key);
    if (!soa) return;
    const buf = store.ensureFrame(key, soa.count);
    const pos = getActivePositions(soa);
    const timeMask = getCurrentTimeMask(soa, key);

    if (action === 'select-inside' || action === 'select-outside') {
      const hitMask = selectByVolumeMask(pos, soa.count, volume, model, action === 'select-outside');
      const diff = buf.applySelection(hitMask, mode, timeMask);
      lastSelectionMs = performance.now() - t0;
      commitAndSync(action === 'select-inside' ? '3D Select Inside' : '3D Select Outside', key, diff);
    } else if (action === 'crop-outside') {
      const outsideMask = selectByVolumeMask(pos, soa.count, volume, model, true);
      const diff = buf.deleteWhere(i => outsideMask[i] !== 0, timeMask);
      lastSelectionMs = performance.now() - t0;
      commitAndSync('3D Crop Outside', key, diff);
    }
  }

  async function apply1DSelection(mode = setOpOverride, directDelete = false) {
    const key = currentFrameKey();
    if (key < 0 || !hist1DData) return;
    const t0 = performance.now();
    const soa = await getSoaForKey(key);
    if (!soa) return;
    const buf = store.ensureFrame(key, soa.count);
    const { lastFrame } = getContext();
    const { view, projection } = camera.matrices();
    const mvp = lastFrame?.model ? multiply(projection, multiply(view, lastFrame.model)) : null;
    const pos = getActivePositions(soa);
    const timeMask = getCurrentTimeMask(soa, key);
    const lo = Math.min(hist1DRange.lo, hist1DRange.hi);
    const hi = Math.max(hist1DRange.lo, hist1DRange.hi);
    const axLo = hist1DData.axisMin + lo * (hist1DData.axisMax - hist1DData.axisMin);
    const axHi = hist1DData.axisMin + hi * (hist1DData.axisMax - hist1DData.axisMin);
    const hitMask = selectBy1DRangeMask(soa, hist1DMetric, axLo, axHi, {
      scope: hist1DScope,
      mvp,
      pos,
      timeMask,
    });
    const diff = directDelete
      ? buf.deleteWhere(i => hitMask[i] !== 0, timeMask)
      : buf.applySelection(hitMask, mode, timeMask);
    lastSelectionMs = performance.now() - t0;
    commitAndSync(directDelete ? `1D Delete (${hist1DMetric})` : `1D Select (${hist1DMetric})`, key, diff);
  }

  async function apply2DHeatmapSelection(mode = setOpOverride, directDelete = false) {
    const key = currentFrameKey();
    if (key < 0 || !heatmapData) return;
    const t0 = performance.now();
    const soa = await getSoaForKey(key);
    if (!soa) return;
    const buf = store.ensureFrame(key, soa.count);
    const { lastFrame } = getContext();
    const { view, projection } = camera.matrices();
    const mvp = lastFrame?.model ? multiply(projection, multiply(view, lastFrame.model)) : null;
    const pos = getActivePositions(soa);
    const timeMask = getCurrentTimeMask(soa, key);
    const x0 = Math.min(heatmapBox.x0, heatmapBox.x1);
    const x1 = Math.max(heatmapBox.x0, heatmapBox.x1);
    const y0 = Math.min(heatmapBox.y0, heatmapBox.y1);
    const y1 = Math.max(heatmapBox.y0, heatmapBox.y1);
    const rect = {
      logScaleMin: heatmapData.minLogScale + x0 * (heatmapData.maxLogScale - heatmapData.minLogScale),
      logScaleMax: heatmapData.minLogScale + x1 * (heatmapData.maxLogScale - heatmapData.minLogScale),
      opacityMin: y0,
      opacityMax: y1,
    };
    const hitMask = selectBy2DHeatmapMask(soa, rect, { scope: hist1DScope, mvp, pos, timeMask });
    const diff = directDelete
      ? buf.deleteWhere(i => hitMask[i] !== 0, timeMask)
      : buf.applySelection(hitMask, mode, timeMask);
    lastSelectionMs = performance.now() - t0;
    commitAndSync(directDelete ? '2D Heatmap Delete' : '2D Heatmap Select', key, diff);
  }

  async function runStateCommand(cmd) {
    const key = currentFrameKey();
    const count = currentFrameCount();
    if (key < 0 || !(count > 0)) return;
    const soa = await getSoaForKey(key);
    const buf = store.ensureFrame(key, count);
    const timeMask = getCurrentTimeMask(soa, key);
    let diff = null;
    if (cmd === 'select-all') diff = buf.selectAll(timeMask);
    else if (cmd === 'clear') diff = buf.clearSelection();
    else if (cmd === 'invert') diff = buf.invertSelection(timeMask);
    else if (cmd === 'lock') diff = buf.lockSelected();
    else if (cmd === 'unlock') diff = buf.unlockAll(timeMask);
    else if (cmd === 'hide') diff = buf.hideSelected();
    else if (cmd === 'unhide') diff = buf.unhideAll(timeMask);
    else if (cmd === 'delete') diff = buf.deleteSelected(timeMask);
    else if (cmd === 'reset') diff = buf.resetAll();
    else if (cmd === 'undo') {
      store.undo();
      uploadStateToGpu(false);
      syncStatsUi();
      refreshDataPanel();
      onInvalidate();
      return;
    } else if (cmd === 'redo') {
      store.redo();
      uploadStateToGpu(false);
      syncStatsUi();
      refreshDataPanel();
      onInvalidate();
      return;
    }
    commitAndSync(cmd, key, diff);
  }

  // -------------------------------------------------------------------------
  // Phase 2: GPU ID Pick + 3D Flood Fill Magic Wand + Isolated Islands + Eyedropper
  // -------------------------------------------------------------------------

  async function pickAtNormalized(normX, normY) {
    const { actor, lastFrame } = getContext();
    const key = currentFrameKey();
    if (!actor?.metrics?.ready || !lastFrame?.slot || !lastFrame?.model || key < 0) {
      return { index: -1, source: 'none', pickMs: 0, sample: null };
    }
    const soa = await getSoaForKey(key);
    if (!soa) return { index: -1, source: 'none', pickMs: 0, sample: null };
    const buf = store.ensureFrame(key, soa.count);
    uploadStateToGpu(false);
    const { view, projection } = camera.matrices();
    const eye = localCamera(lastFrame.model, view).eye;

    let idx = -1;
    let source = 'gpu';
    const t0 = performance.now();
    if (typeof actor.renderer?.pickSplatAt === 'function') {
      idx = actor.renderer.pickSplatAt(
        lastFrame.slot, projection, view, lastFrame.model, eye,
        lastFrame.local || 0, normX, normY, canvas.width, canvas.height
      );
      lastPickMs = actor.renderer.lastPickMs || (performance.now() - t0);
    }
    // CPU ray fallback only if GPU pick wasn't available
    if (idx < 0 && typeof actor.renderer?.pickSplatAt !== 'function') {
      source = 'cpu';
      const pos = getActivePositions(soa);
      const mvp = multiply(projection, multiply(view, lastFrame.model));
      idx = pickSplatByRayCpu(
        pos, soa.scale, soa.alpha, buf.data, soa.count, mvp,
        canvas.clientWidth, canvas.clientHeight,
        normX * canvas.clientWidth, normY * canvas.clientHeight
      );
      lastPickMs = performance.now() - t0;
    }

    if (idx >= 0 && idx < soa.count) {
      const pos = getActivePositions(soa);
      lastSeed = sampleSplatAttributes(soa, idx, pos);
      syncSeedUi();
      return { index: idx, source, pickMs: lastPickMs, sample: lastSeed };
    }
    return { index: -1, source, pickMs: lastPickMs, sample: null };
  }

  async function runMagicWandAtSeed(seedIndex, mode = setOpOverride) {
    const key = currentFrameKey();
    if (key < 0 || seedIndex < 0) return null;
    const soa = await getSoaForKey(key);
    if (!soa || seedIndex >= soa.count) return null;
    const buf = store.ensureFrame(key, soa.count);
    const pos = getActivePositions(soa);
    const timeMask = getCurrentTimeMask(soa, key);
    lastSeed = sampleSplatAttributes(soa, seedIndex, pos);

    const gridKey = `${key}:${wandCfg.radius.toFixed(4)}:${wandCfg.scaleMultiplier.toFixed(2)}`;
    const reuseGrid = cachedGridKey === gridKey ? cachedGrid : null;

    const res = floodFillFromSeed(soa, buf.data, seedIndex, {
      pos,
      radius: wandCfg.radius,
      scaleMultiplier: wandCfg.scaleMultiplier,
      useColorTolerance: wandCfg.useColorTolerance,
      colorTolerance: wandCfg.colorTolerance,
      useOpacityTolerance: wandCfg.useOpacityTolerance,
      opacityTolerance: wandCfg.opacityTolerance,
      maxSplats: wandCfg.maxSplats,
      timeMask,
      grid: reuseGrid,
    });
    if (res.grid) {
      cachedGrid = res.grid;
      cachedGridKey = gridKey;
    }
    lastSelectionMs = res.elapsedMs;
    lastWandInfo = {
      seedIndex,
      matchedCount: res.count,
      hitLimit: res.hitLimit,
      elapsedMs: +res.elapsedMs.toFixed(2),
      gridBuildMs: +res.gridBuildMs.toFixed(2),
    };
    $('cwWandResultText').textContent =
      `魔棒命中 ${fmtInt(res.count)} 点${res.hitLimit ? '（达上限）' : ''} · ${res.elapsedMs.toFixed(1)} ms`;
    const diff = buf.applySelection(res.indices, mode, timeMask);
    syncSeedUi();
    commitAndSync('3D Magic Wand Flood Fill', key, diff);
    return lastWandInfo;
  }

  async function runIsolatedIslands(mode = setOpOverride, directDelete = false) {
    const key = currentFrameKey();
    if (key < 0) return null;
    const soa = await getSoaForKey(key);
    if (!soa) return null;
    const buf = store.ensureFrame(key, soa.count);
    const pos = getActivePositions(soa);
    const timeMask = getCurrentTimeMask(soa, key);

    const res = findIsolatedIslands(soa, buf.data, {
      pos,
      radius: wandCfg.islandRadius,
      maxIslandSize: wandCfg.maxIslandSize,
      timeMask,
    });
    lastSelectionMs = res.elapsedMs;
    lastIslandInfo = {
      islandCount: res.islandCount,
      totalIslandsPoints: res.totalIslandsPoints,
      mainComponentSize: res.mainComponentSize,
      componentCount: res.componentCount,
      elapsedMs: +res.elapsedMs.toFixed(2),
    };
    $('cwWandResultText').textContent =
      `孤立岛 ${fmtInt(res.islandCount)} 个（共 ${fmtInt(res.totalIslandsPoints)} 点，主体 ${fmtInt(res.mainComponentSize)}）· ${res.elapsedMs.toFixed(1)} ms`;

    let diff;
    if (directDelete) {
      const hitSet = new Uint8Array(soa.count);
      for (let k = 0; k < res.indices.length; k++) hitSet[res.indices[k]] = 1;
      diff = buf.deleteWhere(i => hitSet[i] !== 0, timeMask);
    } else {
      diff = buf.applySelection(res.indices, mode, timeMask);
    }
    commitAndSync(directDelete ? 'Delete Isolated Islands' : 'Select Isolated Islands', key, diff);
    return lastIslandInfo;
  }

  async function runEyedropperAtSeed(seedOrIndex = null, mode = setOpOverride, directDelete = false) {
    const key = currentFrameKey();
    if (key < 0) return null;
    const soa = await getSoaForKey(key);
    if (!soa) return null;
    const buf = store.ensureFrame(key, soa.count);
    const pos = getActivePositions(soa);
    const timeMask = getCurrentTimeMask(soa, key);

    let sample = lastSeed;
    if (typeof seedOrIndex === 'number' && seedOrIndex >= 0 && seedOrIndex < soa.count) {
      sample = sampleSplatAttributes(soa, seedOrIndex, pos);
      lastSeed = sample;
    } else if (seedOrIndex && typeof seedOrIndex === 'object') {
      sample = seedOrIndex;
      lastSeed = sample;
    }
    if (!sample) return null;

    const { lastFrame } = getContext();
    const { view, projection } = camera.matrices();
    const mvp = lastFrame?.model ? multiply(projection, multiply(view, lastFrame.model)) : null;

    const res = selectByEyedropper(soa, buf.data, sample, {
      colorSpace: eyedropperCfg.colorSpace,
      tolerance: eyedropperCfg.tolerance,
      useMaxOpacity: eyedropperCfg.useMaxOpacity,
      maxOpacity: eyedropperCfg.maxOpacity,
      useMinScale: eyedropperCfg.useMinScale,
      minMaxScale: eyedropperCfg.minMaxScale,
      spatialScope: eyedropperCfg.spatialScope,
      volume,
      modelMatrix: lastFrame?.model || null,
      mvp,
      pos,
      timeMask,
    });
    lastSelectionMs = res.elapsedMs;
    lastEyedropperInfo = {
      seedIndex: sample.index,
      hex: sample.hex,
      matchedCount: res.count,
      elapsedMs: +res.elapsedMs.toFixed(2),
    };
    $('cwEyeResultText').textContent =
      `吸色命中 ${fmtInt(res.count)} 点（已跳过锁定/隐藏点）· ${res.elapsedMs.toFixed(1)} ms`;

    let diff;
    if (directDelete) {
      const hitSet = new Uint8Array(soa.count);
      for (let k = 0; k < res.indices.length; k++) hitSet[res.indices[k]] = 1;
      diff = buf.deleteWhere(i => hitSet[i] !== 0, timeMask);
    } else {
      diff = buf.applySelection(res.indices, mode, timeMask);
    }
    syncSeedUi();
    commitAndSync(directDelete ? 'Eyedropper Delete' : 'Eyedropper Select', key, diff);
    return lastEyedropperInfo;
  }

  // -------------------------------------------------------------------------
  // Pure-Web Clean Export
  // -------------------------------------------------------------------------

  function defaultCleanExportName() {
    const { seq, currentAsset } = getContext();
    const base = (currentAsset?.name || seq?.name || 'cleaned').replace(/\.(gsseq|gseq|ply|ftc|sog|spz|splat)$/i, '');
    if (seq?.kind === 'ftc-file') return base + '_cleaned.ftc';
    if (seq?.kind === 'gsseq' || (seq?.frames?.length || 0) > 1) {
      const mergeOn = Boolean($('cwCleanMergeEnable')?.checked && seq?.kind === 'gsseq');
      if (mergeOn) {
        const b = Math.floor(Number($('cwCleanMergeBudget')?.value) || getMergeExportConfig?.()?.maxPoints || 120000);
        const tag = b >= 1000 && b % 1000 === 0 ? `merge${b / 1000}k` : `merge${b}`;
        return `${base}_cleaned_${tag}.gsseq`;
      }
      return base + '_cleaned.gsseq';
    }
    return base + '_cleaned.ply';
  }

  function setCleanExportStatus(kind, msg, detail = '', canReplay = false) {
    const box = $('cwCleanExportStatus');
    box.hidden = !msg;
    box.classList.remove('ok', 'err');
    if (kind === 'ok' || kind === 'err') box.classList.add(kind);
    $('cwCleanExportStatusText').textContent = msg || '';
    $('cwCleanExportDetail').hidden = !detail;
    $('cwCleanExportDetail').textContent = detail || '';
    $('cwCleanReplayBtn').hidden = !canReplay;
  }

  async function runCleanExport() {
    if (cleanExporting) return;
    const { seq } = getContext();
    if (!seq) return;
    const isFtc = seq.kind === 'ftc-file';
    const isMultiGsseq = seq.kind === 'gsseq' || seq.frames.length > 1;
    const canSyncMerge = Boolean(
      seq.kind === 'gsseq' &&
      [1, 2, 4].includes(seq.version) &&
      ['ply', 'sog-quantized', 'chunk-4dv'].includes(seq.codec)
    );
    const syncMerge = Boolean(canSyncMerge && $('cwCleanMergeEnable')?.checked);
    const ext = isFtc ? '.ftc' : (isMultiGsseq ? '.gsseq' : '.ply');
    const suggested = ($('cwCleanExportName').value || '').trim() || defaultCleanExportName();

    const saveTarget = await pickCleanSaveTarget(suggested, ext);
    if (saveTarget.mode === 'cancelled') return;

    cleanExportAbort = new AbortController();
    cleanExporting = true;
    syncStatsUi();
    setCleanExportStatus('', syncMerge
      ? '正在纯浏览器端物理剔除删点并执行矩匹配合并流式导出…'
      : '正在纯浏览器端物理剔除已删除点并封包导出…');

    try {
      const [lo, hi] = isMultiGsseq && store.timeScope.mode === 'window'
        ? store.getTargetFrameRange(seq.frames.length)
        : [0, Math.max(0, seq.frames.length - 1)];

      if (syncMerge) {
        const mergeCfg = getMergeExportConfig?.() || {};
        const maxPoints = Math.max(100, Math.floor(Number($('cwCleanMergeBudget')?.value) || mergeCfg.maxPoints || 120000));
        const res = await exportGsseqInBrowser({
          seq,
          mode: 'merge',
          maxPoints,
          filterIsolated: Boolean(mergeCfg.filterIsolated),
          getFrameState: idx => store.getFrameState(idx),
          startFrame: lo + 1,
          endFrame: hi + 1,
          fileName: saveTarget.fileName,
          fileHandle: saveTarget.fileHandle,
          signal: cleanExportAbort.signal,
          onProgress: info => {
            $('cwCleanExportStatusText').textContent = `清理 + 矩匹配合并 (${info.backend}) · ${info.done}/${info.total} 帧`;
          },
        });
        lastCleanExport = {
          ok: true,
          format: 'gsseq',
          merged: true,
          maxPoints,
          fileName: res.fileName,
          fileHandle: res.fileHandle,
          previewFile: res.previewFile,
          writeMode: res.writeMode,
          backendUsed: res.backendUsed,
          backendLabel: res.backendLabel,
          sourceTotalPoints: res.sourceTotalPoints,
          cleanedTotalPoints: res.cleanedTotalPoints,
          outputTotalPoints: res.croppedTotalPoints,
          deletedTotalPoints: res.deletedTotalPoints,
          deletedFrames: res.deletedFrames,
          outputMiB: res.outputMiB,
          elapsedMs: res.elapsedMs,
        };
        const modeDesc = res.writeMode === 'fsa' ? '浏览器直写磁盘（零后端）' : '浏览器 Blob 本地下载';
        const detail = [
          `保存方式：${modeDesc} · 后端 ${res.backendLabel} · 格式 GSSEQ`,
          `点数：原始 ${fmtInt(res.sourceTotalPoints)} → 清理后 ${fmtInt(res.cleanedTotalPoints)} → 矩匹配合并 ${fmtInt(res.croppedTotalPoints)}（物理剔除 ${fmtInt(res.deletedTotalPoints)} 点）`,
          `体积：${res.outputMiB.toFixed(2)} MiB · 耗时 ${res.elapsedMs.toFixed(0)} ms`,
        ].join('\n');
        setCleanExportStatus('ok', 'Clean + Merge 导出成功：' + res.fileName, detail, Boolean(res.fileHandle || res.previewFile));
      } else {
        const res = await cleanExportInBrowser({
          seq,
          ftcFile: isFtc ? seq.file : null,
          getFrameState: idx => store.getFrameState(idx),
          startFrame: lo + 1,
          endFrame: hi + 1,
          fileName: saveTarget.fileName,
          fileHandle: saveTarget.fileHandle,
          signal: cleanExportAbort.signal,
          onProgress: info => {
            $('cwCleanExportStatusText').textContent = `${info.stage} (${info.done}/${info.total})`;
          },
        });
        lastCleanExport = res;
        const modeDesc = res.writeMode === 'fsa' ? '浏览器直写磁盘（零后端）' : '浏览器 Blob 本地下载';
        const detail = [
          `保存方式：${modeDesc} · 格式 ${res.format.toUpperCase()}`,
          `点数：${fmtInt(res.sourceTotalPoints)} → ${fmtInt(res.cleanedTotalPoints)}（已物理剔除 ${fmtInt(res.deletedTotalPoints)} 点）`,
          `体积：${res.outputMiB.toFixed(2)} MiB · 耗时 ${res.elapsedMs.toFixed(0)} ms`,
        ].join('\n');
        setCleanExportStatus('ok', 'Clean Export 成功：' + res.fileName, detail, Boolean(res.fileHandle || res.previewFile));
      }
    } catch (err) {
      if (err?.name === 'AbortError') setCleanExportStatus('', '已取消导出。');
      else setCleanExportStatus('err', err?.message || String(err));
    } finally {
      cleanExporting = false;
      cleanExportAbort = null;
      syncStatsUi();
    }
  }

  async function replayCleanExport() {
    if (!lastCleanExport) return;
    try {
      const file = lastCleanExport.fileHandle
        ? await lastCleanExport.fileHandle.getFile()
        : lastCleanExport.previewFile;
      if (!file) throw new Error('未能读取本地导出文件。');
      onReplayFile?.(file);
    } catch (err) {
      setCleanExportStatus('err', '回放验证失败：' + (err?.message || String(err)));
    }
  }

  // -------------------------------------------------------------------------
  // Canvas Pointer Events (Intercepts Left-Drag only when Cleanup Tool Active)
  // -------------------------------------------------------------------------

  function localXY(e) {
    const rect = canvas.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  }

  function hitTestGizmoHandle(x, y) {
    if (!volume.visible) return null;
    for (const h of cachedHandles) {
      if (Math.hypot(x - h.x, y - h.y) <= 13) return h;
    }
    return null;
  }

  function shouldBypassOrbit(e) {
    if (!active) return false;
    if (spaceHeld || (e.buttons & 2) || e.button === 2) return false;
    const pt = localXY(e);
    if (volume.visible && hitTestGizmoHandle(pt.x, pt.y)) return true;
    return tool !== 'view';
  }

  function onPointerDown(e) {
    if (!active) return;
    if (spaceHeld || e.button !== 0) return;
    const pt = localXY(e);

    // Check 3D Gizmo handle drag first
    const hitHandle = hitTestGizmoHandle(pt.x, pt.y);
    if (hitHandle) {
      e.preventDefault();
      canvas.setPointerCapture(e.pointerId);
      pointerState = {
        kind: 'gizmo',
        pointerId: e.pointerId,
        handle: hitHandle,
        startX: pt.x,
        startY: pt.y,
        origCenter: [...volume.center],
        origSize: [...volume.size],
        origRadius: volume.radius,
      };
      return;
    }

    if (tool === 'view' || tool === 'volume') return;
    const mode = resolveEffectiveSetOp(e);

    if (tool === 'wand' || tool === 'eyedropper') {
      e.preventDefault();
      const rect = canvas.getBoundingClientRect();
      const normX = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)));
      const normY = Math.max(0, Math.min(1, (e.clientY - rect.top) / Math.max(1, rect.height)));
      const activeTool = tool;
      pickAtNormalized(normX, normY).then(hit => {
        if (hit.index < 0) {
          if (activeTool === 'wand') $('cwWandResultText').textContent = '未命中可见点（点击背景）';
          else $('cwEyeResultText').textContent = '未命中可见点（点击背景）';
          return;
        }
        if (activeTool === 'wand') runMagicWandAtSeed(hit.index, mode);
        else runEyedropperAtSeed(hit.sample, mode, false);
      });
      return;
    }

    if (tool === 'polygon') {
      e.preventDefault();
      if (polygonPoints.length >= 3 && Math.hypot(pt.x - polygonPoints[0].x, pt.y - polygonPoints[0].y) <= 12) {
        const pts = polygonPoints.slice();
        polygonPoints = [];
        redraw2DOverlay();
        apply2DPolygonSelection(pts, mode, '2D Polygon Select');
        return;
      }
      polygonPoints.push(pt);
      redraw2DOverlay();
      return;
    }

    e.preventDefault();
    canvas.setPointerCapture(e.pointerId);
    pointerState = {
      kind: tool,
      pointerId: e.pointerId,
      mode,
      startX: pt.x,
      startY: pt.y,
      curX: pt.x,
      curY: pt.y,
      points: [pt],
    };
    redraw2DOverlay();
  }

  function onPointerMove(e) {
    if (!active) return;
    const pt = localXY(e);
    hoverPos = pt;

    if (!pointerState) {
      if (tool === 'brush' || (tool === 'polygon' && polygonPoints.length)) redraw2DOverlay();
      return;
    }
    if (pointerState.pointerId !== e.pointerId) return;

    if (pointerState.kind === 'gizmo') {
      const h = pointerState.handle;
      const dx = pt.x - pointerState.startX;
      const dy = pt.y - pointerState.startY;
      const deltaMeters = (dx * h.sxDir + dy * h.syDir) / Math.max(20, h.pxPerMeter);
      if (h.kind === 'move') {
        volume.center[0] = pointerState.origCenter[0] + h.worldDir[0] * deltaMeters;
        volume.center[1] = pointerState.origCenter[1] + h.worldDir[1] * deltaMeters;
        volume.center[2] = pointerState.origCenter[2] + h.worldDir[2] * deltaMeters;
      } else {
        if (volume.type === 'sphere') {
          volume.radius = Math.max(0.05, pointerState.origRadius - deltaMeters);
        } else {
          volume.size[h.axis] = Math.max(0.05, pointerState.origSize[h.axis] - deltaMeters * 2);
        }
      }
      syncVolumeInputs();
      onInvalidate();
      return;
    }

    pointerState.curX = pt.x;
    pointerState.curY = pt.y;
    if (pointerState.kind === 'brush' || pointerState.kind === 'lasso') {
      const last = pointerState.points[pointerState.points.length - 1];
      if (Math.hypot(pt.x - last.x, pt.y - last.y) >= 3) {
        pointerState.points.push(pt);
      }
    }
    redraw2DOverlay();
  }

  function onPointerUp(e) {
    if (!pointerState || pointerState.pointerId !== e.pointerId) return;
    const st = pointerState;
    pointerState = null;
    try { canvas.releasePointerCapture(e.pointerId); } catch {}
    redraw2DOverlay();

    if (st.kind === 'rect') {
      if (Math.hypot(st.curX - st.startX, st.curY - st.startY) >= 4) {
        apply2DRectSelection({ x0: st.startX, y0: st.startY, x1: st.curX, y1: st.curY }, st.mode);
      }
    } else if (st.kind === 'brush') {
      apply2DBrushSelection(st.points, st.mode);
    } else if (st.kind === 'lasso') {
      if (st.points.length >= 3) {
        apply2DPolygonSelection(st.points, st.mode, '2D Lasso Select');
      }
    }
  }

  function onDoubleClick(e) {
    if (!active || tool !== 'polygon' || polygonPoints.length < 3) return;
    e.preventDefault();
    e.stopPropagation();
    const pts = polygonPoints.slice();
    polygonPoints = [];
    redraw2DOverlay();
    apply2DPolygonSelection(pts, resolveEffectiveSetOp(e), '2D Polygon Select');
  }

  function onWheel(e) {
    if (!active || tool !== 'brush' || spaceHeld) return false;
    e.preventDefault();
    brushRadius = Math.max(6, Math.min(180, Math.round(brushRadius + (e.deltaY < 0 ? 4 : -4))));
    syncToolbarUi();
    redraw2DOverlay();
    return true;
  }

  canvas.addEventListener('pointerdown', onPointerDown, true);
  canvas.addEventListener('pointermove', onPointerMove, true);
  canvas.addEventListener('pointerup', onPointerUp, true);
  canvas.addEventListener('pointercancel', onPointerUp, true);
  canvas.addEventListener('dblclick', onDoubleClick, true);
  canvas.addEventListener('pointerleave', () => { hoverPos = null; redraw2DOverlay(); });

  // -------------------------------------------------------------------------
  // Wire Cleanup Workbench DOM Controls
  // -------------------------------------------------------------------------

  function setActive(on) {
    active = Boolean(on);
    $('cleanupToggle').setAttribute('aria-pressed', String(active));
    $('cleanupTopBar').hidden = !active;
    $('cleanupPanel').hidden = !active;
    for (const sec of document.querySelectorAll('aside > section:not(#cleanupPanel)')) {
      sec.hidden = active;
    }
    if (!active) {
      polygonPoints = [];
      pointerState = null;
      const renderer = getContext().actor?.renderer;
      if (renderer) {
        renderer.clearSplatState?.();
        renderer.inspectVizMode = 0;
      }
      redraw2DOverlay();
      onInvalidate();
      return;
    }
    $('cwCleanExportName').value = defaultCleanExportName();
    const renderer = getContext().actor?.renderer;
    if (renderer) renderer.inspectVizMode = vizMode;
    syncToolbarUi();
    syncVolumeInputs();
    syncTimeScopeUi();
    syncPhase2ControlInputs();
    uploadStateToGpu(true);
    syncStatsUi();
    refreshDataPanel();
    onInvalidate();
  }

  $('cleanupToggle').onclick = () => setActive(!active);

  $('cwToolButtons').onclick = e => {
    const btn = e.target.closest('button[data-tool]');
    if (!btn) return;
    tool = btn.dataset.tool;
    polygonPoints = [];
    if (tool === 'volume' && !volume.visible) {
      volume.visible = true;
      fitVolumeToSubject();
    }
    syncToolbarUi();
    redraw2DOverlay();
    onInvalidate();
  };

  $('cwVizButtons').onclick = e => {
    const btn = e.target.closest('button[data-viz]');
    if (!btn) return;
    setVizMode(Number(btn.dataset.viz));
  };

  // Phase 2: Magic Wand & Isolated Islands controls
  $('cwWandRadius').oninput = () => {
    wandCfg.radius = Math.max(0.005, Number($('cwWandRadius').value) || 0.06);
    $('cwWandRadiusVal').textContent = wandCfg.radius.toFixed(2) + 'm';
  };
  $('cwWandColorEnable').onchange = () => { wandCfg.useColorTolerance = $('cwWandColorEnable').checked; };
  $('cwWandColorTol').oninput = () => {
    wandCfg.colorTolerance = Math.max(0, Number($('cwWandColorTol').value) || 24);
    $('cwWandColorTolVal').textContent = 'ΔE ' + Math.round(wandCfg.colorTolerance);
  };
  $('cwWandOpaEnable').onchange = () => { wandCfg.useOpacityTolerance = $('cwWandOpaEnable').checked; };
  $('cwWandOpaTol').oninput = () => {
    wandCfg.opacityTolerance = Math.max(0, Math.min(1, Number($('cwWandOpaTol').value) || 0.25));
    $('cwWandOpaTolVal').textContent = wandCfg.opacityTolerance.toFixed(2);
  };
  $('cwIslandRadius').onchange = () => {
    wandCfg.islandRadius = Math.max(0.005, Number($('cwIslandRadius').value) || 0.06);
  };
  $('cwIslandMaxSize').onchange = () => {
    wandCfg.maxIslandSize = Math.max(1, Math.floor(Number($('cwIslandMaxSize').value) || 300));
  };
  $('cwIslandSelect').onclick = e => runIsolatedIslands(resolveEffectiveSetOp(e), false);
  $('cwIslandDelete').onclick = () => runIsolatedIslands('set', true);

  // Phase 2: Eyedropper controls
  $('cwEyeSpace').onchange = () => {
    eyedropperCfg.colorSpace = $('cwEyeSpace').value;
    eyedropperCfg.tolerance = eyedropperCfg.colorSpace === 'lab' ? 20 : 0.16;
    syncPhase2ControlInputs();
  };
  $('cwEyeTol').oninput = () => {
    eyedropperCfg.tolerance = Math.max(0, Number($('cwEyeTol').value) || 0);
    $('cwEyeTolVal').textContent = eyedropperCfg.colorSpace === 'lab'
      ? ('ΔE ' + Math.round(eyedropperCfg.tolerance))
      : eyedropperCfg.tolerance.toFixed(2);
  };
  $('cwEyeMaxOpaEnable').onchange = () => { eyedropperCfg.useMaxOpacity = $('cwEyeMaxOpaEnable').checked; };
  $('cwEyeMaxOpa').onchange = () => {
    eyedropperCfg.maxOpacity = Math.max(0, Math.min(1, Number($('cwEyeMaxOpa').value) || 0.45));
  };
  $('cwEyeMinScaleEnable').onchange = () => { eyedropperCfg.useMinScale = $('cwEyeMinScaleEnable').checked; };
  $('cwEyeMinScale').onchange = () => {
    eyedropperCfg.minMaxScale = Math.max(0, Number($('cwEyeMinScale').value) || 0.015);
  };
  $('cwEyeScope').onchange = () => { eyedropperCfg.spatialScope = $('cwEyeScope').value; };
  $('cwEyedropperApply').onclick = e => runEyedropperAtSeed(lastSeed, resolveEffectiveSetOp(e), false);
  $('cwEyedropperDelete').onclick = () => runEyedropperAtSeed(lastSeed, 'set', true);

  $('cwSetOpButtons').onclick = e => {
    const btn = e.target.closest('button[data-op]');
    if (!btn) return;
    setOpOverride = btn.dataset.op;
    syncToolbarUi();
    redraw2DOverlay();
  };

  $('cwBrushRadius').oninput = e => {
    brushRadius = Math.max(6, Math.min(180, Number(e.target.value) || 36));
    syncToolbarUi();
    redraw2DOverlay();
  };

  // Top bar & panel quick commands
  $('cwToolDelete').onclick = $('cwDelSel').onclick = () => runStateCommand('delete');
  $('cwToolUndo').onclick = $('cwUndo').onclick = () => runStateCommand('undo');
  $('cwToolRedo').onclick = $('cwRedo').onclick = () => runStateCommand('redo');
  $('cwSelectAll').onclick = () => runStateCommand('select-all');
  $('cwSelectInvert').onclick = () => runStateCommand('invert');
  $('cwSelectClear').onclick = () => runStateCommand('clear');
  $('cwLockSel').onclick = () => runStateCommand('lock');
  $('cwUnlockAll').onclick = () => runStateCommand('unlock');
  $('cwHideSel').onclick = () => runStateCommand('hide');
  $('cwUnhideAll').onclick = () => runStateCommand('unhide');
  $('cwResetEdits').onclick = () => runStateCommand('reset');

  // 4D Time Scope Bar
  $('cwTimeModeButtons').onclick = e => {
    const btn = e.target.closest('button[data-tmode]');
    if (!btn) return;
    store.setTimeScope({ mode: btn.dataset.tmode });
    syncTimeScopeUi();
    refreshDataPanel();
  };
  $('cwTimeFStart').onchange = $('cwTimeFEnd').onchange = () => {
    const { seq } = getContext();
    const maxF = Math.max(1, seq?.frames?.length || 1);
    const s = Math.max(1, Math.min(maxF, Math.floor(Number($('cwTimeFStart').value) || 1))) - 1;
    const e = Math.max(1, Math.min(maxF, Math.floor(Number($('cwTimeFEnd').value) || maxF))) - 1;
    store.setTimeScope({ startFrame: Math.min(s, e), endFrame: Math.max(s, e) });
    syncTimeScopeUi();
    refreshDataPanel();
  };
  $('cwTimeTStart').onchange = $('cwTimeTEnd').onchange = () => {
    const { seq } = getContext();
    const dur = seq?.duration || 1;
    const s = Math.max(0, Math.min(dur, Number($('cwTimeTStart').value) || 0));
    const e = Math.max(0, Math.min(dur, Number($('cwTimeTEnd').value) || dur));
    store.setTimeScope({ tStart: Math.min(s, e), tEnd: Math.max(s, e) });
    syncTimeScopeUi();
    refreshDataPanel();
  };
  $('cwTimeSyncCurrent').onclick = () => {
    const { seq, actor } = getContext();
    if (!seq) return;
    if (seq.kind === 'ftc-file') {
      const t = actor?.time || 0;
      const half = Math.max(0.15, (seq.duration || 1) * 0.12);
      store.setTimeScope({
        mode: 'window',
        tStart: Math.max(0, t - half),
        tEnd: Math.min(seq.duration || 1, t + half),
      });
    } else {
      const cur = Math.max(0, currentFrameKey());
      store.setTimeScope({ mode: 'window', startFrame: cur, endFrame: cur });
    }
    syncTimeScopeUi();
    refreshDataPanel();
  };

  // 3D Volume Controls
  $('cwVolTypeButtons').onclick = e => {
    const btn = e.target.closest('button[data-vtype]');
    if (!btn) return;
    volume.type = btn.dataset.vtype;
    volume.visible = true;
    syncVolumeInputs();
    onInvalidate();
  };
  $('cwVolShow').onchange = () => {
    volume.visible = $('cwVolShow').checked;
    onInvalidate();
  };
  $('cwVolFit').onclick = () => fitVolumeToSubject();
  const bindVolNum = (id, setter) => {
    $(id).oninput = $(id).onchange = () => {
      const v = Number($(id).value);
      if (!Number.isFinite(v)) return;
      setter(v);
      volume.visible = true;
      $('cwVolShow').checked = true;
      onInvalidate();
    };
  };
  bindVolNum('cwVolCx', v => { volume.center[0] = v; });
  bindVolNum('cwVolCy', v => { volume.center[1] = v; });
  bindVolNum('cwVolCz', v => { volume.center[2] = v; });
  bindVolNum('cwVolSx', v => { volume.size[0] = Math.max(0.05, v); });
  bindVolNum('cwVolSy', v => { volume.size[1] = Math.max(0.05, v); });
  bindVolNum('cwVolSz', v => { volume.size[2] = Math.max(0.05, v); });
  bindVolNum('cwVolRadius', v => { volume.radius = Math.max(0.05, v); });
  bindVolNum('cwVolRx', v => { volume.rotationDeg[0] = v; });
  bindVolNum('cwVolRy', v => { volume.rotationDeg[1] = v; });
  bindVolNum('cwVolRz', v => { volume.rotationDeg[2] = v; });

  $('cwVolSelectIn').onclick = () => runVolumeAction('select-inside');
  $('cwVolSelectOut').onclick = () => runVolumeAction('select-outside');
  $('cwVolCropOut').onclick = () => runVolumeAction('crop-outside');
  $('cwVolCropWindow').onclick = () => runVolumeAction('crop-outside-window');

  // 1D Histogram Controls
  $('cwHist1DMetric').onchange = () => {
    hist1DMetric = $('cwHist1DMetric').value;
    hist1DRange = hist1DMetric === 'opacity' ? { lo: 0, hi: 0.35 } : { lo: 0.65, hi: 1.0 };
    refreshDataPanel();
  };
  $('cwHist1DScope').onchange = () => {
    hist1DScope = $('cwHist1DScope').value;
    refreshDataPanel();
  };
  $('cwHist1DLog').onchange = () => {
    hist1DLogCounts = $('cwHist1DLog').checked;
    if (hist1DData) {
      render1DHistogramCanvas($('cwHist1DCanvas'), hist1DData, { logCounts: hist1DLogCounts, range: hist1DRange });
    }
  };
  const histCanvas = $('cwHist1DCanvas');
  const normHistX = e => {
    const r = histCanvas.getBoundingClientRect();
    return Math.max(0, Math.min(1, (e.clientX - r.left) / Math.max(1, r.width)));
  };
  histCanvas.onpointerdown = e => {
    e.preventDefault();
    histCanvas.setPointerCapture(e.pointerId);
    hist1DDragging = true;
    hist1DDragStart = normHistX(e);
    hist1DRange = { lo: hist1DDragStart, hi: hist1DDragStart };
    render1DHistogramCanvas(histCanvas, hist1DData, { logCounts: hist1DLogCounts, range: hist1DRange });
    updateHistogramReadout();
  };
  histCanvas.onpointermove = e => {
    if (!hist1DDragging) return;
    const x = normHistX(e);
    hist1DRange = { lo: Math.min(hist1DDragStart, x), hi: Math.max(hist1DDragStart, x) };
    render1DHistogramCanvas(histCanvas, hist1DData, { logCounts: hist1DLogCounts, range: hist1DRange });
    updateHistogramReadout();
  };
  histCanvas.onpointerup = histCanvas.onpointercancel = e => {
    if (!hist1DDragging) return;
    hist1DDragging = false;
    try { histCanvas.releasePointerCapture(e.pointerId); } catch {}
    if (Math.abs(hist1DRange.hi - hist1DRange.lo) < 0.01) {
      hist1DRange = { lo: Math.max(0, hist1DDragStart - 0.05), hi: Math.min(1, hist1DDragStart + 0.05) };
    }
    render1DHistogramCanvas(histCanvas, hist1DData, { logCounts: hist1DLogCounts, range: hist1DRange });
    updateHistogramReadout();
    apply1DSelection(resolveEffectiveSetOp(e), false);
  };
  $('cwHist1DApply').onclick = e => apply1DSelection(resolveEffectiveSetOp(e), false);
  $('cwHist1DDelete').onclick = () => apply1DSelection('set', true);

  // 2D Max Scale x Opacity Heatmap Controls
  const hmCanvas = $('cwHeatmapCanvas');
  const normHmXY = e => {
    const r = hmCanvas.getBoundingClientRect();
    const x = Math.max(0, Math.min(1, (e.clientX - r.left) / Math.max(1, r.width)));
    const y = Math.max(0, Math.min(1, 1 - (e.clientY - r.top) / Math.max(1, r.height)));
    return { x, y };
  };
  hmCanvas.onpointerdown = e => {
    e.preventDefault();
    hmCanvas.setPointerCapture(e.pointerId);
    heatmapDragging = true;
    heatmapDragStart = normHmXY(e);
    heatmapBox = { x0: heatmapDragStart.x, y0: heatmapDragStart.y, x1: heatmapDragStart.x, y1: heatmapDragStart.y };
    render2DHeatmapCanvas(hmCanvas, heatmapData, { selectionBox: heatmapBox });
    updateHeatmapReadout();
  };
  hmCanvas.onpointermove = e => {
    if (!heatmapDragging) return;
    const p = normHmXY(e);
    heatmapBox = { x0: heatmapDragStart.x, y0: heatmapDragStart.y, x1: p.x, y1: p.y };
    render2DHeatmapCanvas(hmCanvas, heatmapData, { selectionBox: heatmapBox });
    updateHeatmapReadout();
  };
  hmCanvas.onpointerup = hmCanvas.onpointercancel = e => {
    if (!heatmapDragging) return;
    heatmapDragging = false;
    try { hmCanvas.releasePointerCapture(e.pointerId); } catch {}
    if (Math.abs(heatmapBox.x1 - heatmapBox.x0) < 0.02 && Math.abs(heatmapBox.y1 - heatmapBox.y0) < 0.02) {
      heatmapBox = {
        x0: Math.max(0, heatmapDragStart.x - 0.1), x1: Math.min(1, heatmapDragStart.x + 0.1),
        y0: Math.max(0, heatmapDragStart.y - 0.1), y1: Math.min(1, heatmapDragStart.y + 0.1),
      };
    }
    render2DHeatmapCanvas(hmCanvas, heatmapData, { selectionBox: heatmapBox });
    updateHeatmapReadout();
    apply2DHeatmapSelection(resolveEffectiveSetOp(e), false);
  };
  $('cwHeatmapFloaterPreset').onclick = e => {
    heatmapBox = { x0: 0.58, y0: 0.0, x1: 1.0, y1: 0.35 };
    render2DHeatmapCanvas(hmCanvas, heatmapData, { selectionBox: heatmapBox });
    updateHeatmapReadout();
    apply2DHeatmapSelection(resolveEffectiveSetOp(e), false);
  };
  $('cwHeatmapApply').onclick = e => apply2DHeatmapSelection(resolveEffectiveSetOp(e), false);
  $('cwHeatmapDelete').onclick = () => apply2DHeatmapSelection('set', true);

  // Clean Export Controls
  if ($('cwCleanMergeEnable')) {
    $('cwCleanMergeEnable').onchange = () => {
      if ($('cwCleanMergeEnable').checked && !cleanMergeBudgetDirty) {
        const cfg = getMergeExportConfig?.();
        if (cfg?.maxPoints > 0 && $('cwCleanMergeBudget')) {
          $('cwCleanMergeBudget').value = String(cfg.maxPoints);
        }
      }
      if (!cleanExportNameDirty) $('cwCleanExportName').value = defaultCleanExportName();
      syncStatsUi();
    };
  }
  if ($('cwCleanMergeBudget')) {
    $('cwCleanMergeBudget').oninput = $('cwCleanMergeBudget').onchange = () => {
      cleanMergeBudgetDirty = true;
      if (!cleanExportNameDirty) $('cwCleanExportName').value = defaultCleanExportName();
    };
  }
  $('cwCleanExportName').oninput = () => {
    cleanExportNameDirty = $('cwCleanExportName').value.trim().length > 0;
  };
  $('cwCleanExportBtn').onclick = () => runCleanExport();
  $('cwCleanReplayBtn').onclick = () => replayCleanExport();

  // Keyboard shortcuts
  function handleKeyDown(e) {
    if (!active) return false;
    if (e.target.matches('select, input, textarea')) return false;
    if (e.code === 'Space') {
      if (!spaceHeld) {
        spaceHeld = true;
        syncToolbarUi();
        redraw2DOverlay();
      }
      e.preventDefault();
      return true;
    }
    const key = e.key.toLowerCase();
    if ((e.ctrlKey || e.metaKey) && key === 'z') {
      e.preventDefault();
      runStateCommand(e.shiftKey ? 'redo' : 'undo');
      return true;
    }
    if ((e.ctrlKey || e.metaKey) && key === 'y') {
      e.preventDefault();
      runStateCommand('redo');
      return true;
    }
    if ((e.ctrlKey || e.metaKey) && key === 'e') {
      e.preventDefault();
      tool = 'eyedropper';
      polygonPoints = [];
      syncToolbarUi();
      redraw2DOverlay();
      return true;
    }
    if (e.ctrlKey || e.metaKey || e.altKey) return false;

    if (e.key === 'Delete' || e.key === 'Backspace') {
      e.preventDefault();
      runStateCommand('delete');
      return true;
    }
    if (e.key === 'Escape') {
      e.preventDefault();
      if (polygonPoints.length) {
        polygonPoints = [];
        redraw2DOverlay();
      } else {
        runStateCommand('clear');
      }
      return true;
    }
    if (e.key === 'Enter' && tool === 'polygon' && polygonPoints.length >= 3) {
      e.preventDefault();
      const pts = polygonPoints.slice();
      polygonPoints = [];
      redraw2DOverlay();
      apply2DPolygonSelection(pts, setOpOverride, '2D Polygon Select');
      return true;
    }
    if (key === 'v') {
      e.preventDefault();
      setVizMode((vizMode + 1) % 4);
      return true;
    }
    const toolMap = { q: 'view', r: 'rect', b: 'brush', l: 'lasso', p: 'polygon', g: 'volume', o: 'wand' };
    if (toolMap[key]) {
      e.preventDefault();
      tool = toolMap[key];
      polygonPoints = [];
      if (tool === 'volume' && !volume.visible) fitVolumeToSubject();
      syncToolbarUi();
      redraw2DOverlay();
      return true;
    }
    if (key === '[') {
      e.preventDefault();
      brushRadius = Math.max(6, brushRadius - 6);
      syncToolbarUi();
      redraw2DOverlay();
      return true;
    }
    if (key === ']') {
      e.preventDefault();
      brushRadius = Math.min(180, brushRadius + 6);
      syncToolbarUi();
      redraw2DOverlay();
      return true;
    }
    if (key === 'a') { e.preventDefault(); runStateCommand('select-all'); return true; }
    if (key === 'i') { e.preventDefault(); runStateCommand('invert'); return true; }
    if (key === 'h') { e.preventDefault(); runStateCommand('hide'); return true; }
    return false;
  }

  function handleKeyUp(e) {
    if (e.code === 'Space' && spaceHeld) {
      spaceHeld = false;
      syncToolbarUi();
      redraw2DOverlay();
    }
  }
  window.addEventListener('keyup', handleKeyUp);

  // Public lifecycle API + read-only cleanup state bridge + diagnostic hook for tests
  const api = {
    isActive: () => active,
    setActive,
    shouldBypassOrbit,
    onWheel,
    handleKeyDown,
    hasDeletions: () => store.hasDeletions(),
    getDeletedCount: frameIndex => store.getDeletedCount(frameIndex),
    getTotalDeletedCount: () => store.totalDeletedAcrossFrames().totalDeleted,
    getTotalDeletedFrames: () => store.getTotalDeletedFrames(),
    getFrameState: frameIndex => store.getFrameState(frameIndex),
    getDeletionRevision: () => store.deletionRevision,
    onMutation: listener => store.onMutation(listener),
    onAssetLoaded(seq) {
      soaCache.clear();
      cachedGrid = null;
      cachedGridKey = '';
      lastSeed = null;
      lastWandInfo = lastIslandInfo = lastEyedropperInfo = null;
      lastSyncedKey = null;
      lastSyncedCount = 0;
      lastCleanExport = null;
      cleanMergeBudgetDirty = false;
      cleanExportNameDirty = false;
      if ($('cwCleanMergeEnable')) $('cwCleanMergeEnable').checked = false;
      setCleanExportStatus('', '');
      store.reset(seq?.frames?.length || 1, seq?.duration || (seq?.frames?.length || 1) / (seq?.fps || 25));
      $('cleanupToggle').disabled = false;
      $('cwCleanExportName').value = defaultCleanExportName();
      syncTimeScopeUi();
      syncSeedUi();
      if (active) {
        const renderer = getContext().actor?.renderer;
        if (renderer) renderer.inspectVizMode = vizMode;
        uploadStateToGpu(true);
        syncStatsUi();
        refreshDataPanel();
      }
    },
    onAssetClosed() {
      soaCache.clear();
      cachedGrid = null;
      cachedGridKey = '';
      lastSeed = null;
      vizMode = 0;
      store.reset(1, 1);
      lastSyncedKey = null;
      lastSyncedCount = 0;
      lastCleanExport = null;
      cleanMergeBudgetDirty = false;
      cleanExportNameDirty = false;
      if ($('cwCleanMergeEnable')) $('cwCleanMergeEnable').checked = false;
      polygonPoints = [];
      pointerState = null;
      volume.visible = false;
      $('cleanupToggle').disabled = true;
      setCleanExportStatus('', '');
      syncSeedUi();
      if (active) setActive(false);
    },
    syncCurrentFrame() {
      if (!active) return;
      const key = currentFrameKey();
      const count = currentFrameCount();
      if (key < 0 || !(count > 0)) return;
      if (key !== lastSyncedKey || count !== lastSyncedCount) {
        uploadStateToGpu(true);
        syncStatsUi();
        refreshDataPanel();
      }
    },
    drawOverlay3D(projection, view) {
      if (!active) return;
      if (volume.visible) {
        ensureGizmo()?.draw(projection, view, volume);
        cachedHandles = computeVolumeHandles(volume, projection, view, canvas.clientWidth, canvas.clientHeight);
      } else {
        cachedHandles = [];
      }
      redraw2DOverlay();
    },
    dispose() {
      window.removeEventListener('keyup', handleKeyUp);
      canvas.removeEventListener('pointerdown', onPointerDown, true);
      canvas.removeEventListener('pointermove', onPointerMove, true);
      canvas.removeEventListener('pointerup', onPointerUp, true);
      canvas.removeEventListener('pointercancel', onPointerUp, true);
      canvas.removeEventListener('dblclick', onDoubleClick, true);
      gizmoRenderer?.dispose();
      gizmoRenderer = null;
      soaCache.clear();
    },
    // Automation & telemetry introspection
    getTelemetry() {
      const key = currentFrameKey();
      const count = currentFrameCount();
      const buf = key >= 0 && count > 0 ? store.getFrame(key) : null;
      return {
        active,
        tool,
        vizMode,
        setOpOverride,
        brushRadius,
        frameKey: key,
        counts: buf ? buf.getCounts() : null,
        deletionRevision: store.deletionRevision,
        totalDeleted: store.totalDeletedAcrossFrames().totalDeleted,
        totalDeletedFrames: store.getTotalDeletedFrames(),
        lastStateUploadMs,
        lastSelectionMs,
        lastPickMs,
        lastSeed,
        lastWandInfo,
        lastIslandInfo,
        lastEyedropperInfo,
        undoDepth: store.history.undoDepth,
        redoDepth: store.history.redoDepth,
        historyBytes: store.history.memoryBytes(),
        volume: { ...volume, center: [...volume.center], size: [...volume.size], rotationDeg: [...volume.rotationDeg] },
        timeScope: { ...store.timeScope },
        hist1DMetric,
        hist1DLogCounts,
        hist1DScope,
        lastCleanExport: lastCleanExport ? {
          ok: lastCleanExport.ok,
          format: lastCleanExport.format,
          merged: Boolean(lastCleanExport.merged),
          maxPoints: lastCleanExport.maxPoints ?? null,
          fileName: lastCleanExport.fileName,
          backendUsed: lastCleanExport.backendUsed ?? null,
          sourceTotalPoints: lastCleanExport.sourceTotalPoints,
          cleanedTotalPoints: lastCleanExport.cleanedTotalPoints,
          outputTotalPoints: lastCleanExport.outputTotalPoints ?? lastCleanExport.cleanedTotalPoints,
          deletedTotalPoints: lastCleanExport.deletedTotalPoints,
          writeMode: lastCleanExport.writeMode,
        } : null,
      };
    },
    // Direct helpers for automated E2E precision & performance benchmarking
    store,
    volume,
    wandCfg,
    eyedropperCfg,
    setTool: t => { tool = t; syncToolbarUi(); redraw2DOverlay(); },
    setVizMode,
    setSetOp: op => { setOpOverride = op; syncToolbarUi(); },
    fitVolumeToSubject,
    runVolumeAction,
    runStateCommand,
    apply1DSelection,
    apply2DHeatmapSelection,
    pickAtNormalized,
    runMagicWandAtSeed,
    runIsolatedIslands,
    runEyedropperAtSeed,
    runCleanExport,
    replayCleanExport,
    refreshDataPanel,
  };

  if (typeof window !== 'undefined') {
    window.__cleanupWorkbench = api;
  }

  return api;
}

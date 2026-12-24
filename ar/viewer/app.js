import {ActorPlayer} from '../actor.js';
import {inspectGsseqFile, inspectLocalPlySequence} from '../ply-sequence-source.js';
import {localEntry} from '../xr/premiere/remote-sequence.js';
import {ground, orbit} from './viewport.js';
import {clearPanel, computeImageMetrics, distribution, filterSummary, formatBudgetLabel, frameInfo, renderImageMetrics, resolveFilterUniforms, sequenceInfo} from './inspect.js';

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
let metricTimer = null, metricDirty = false, refReadBuf = null, testReadBuf = null;
let sampleStart = 0, samples = 0;
const fps = () => Number($('rate').value) || seq.fps;
const camera = orbit(canvas, () => { scheduleMetrics(160); invalidate(); });
const LEFT_IDS = {value:'leftAlphaValue', kept:'leftAlphaKept', ratio:'leftAlphaRatio'};
const RIGHT_IDS = {value:'rightAlphaValue', kept:'rightAlphaKept', ratio:'rightAlphaRatio'};

const isCfgActive = cfg => cfg.mode === 'budget' ? cfg.maxPoints > 0 : cfg.alpha > 0;
const cfgSignature = cfg => cfg.mode === 'budget' ? 'b:' + cfg.maxPoints : 'a:' + cfg.alpha.toFixed(3);
const cfgShortLabel = cfg => cfg.mode === 'budget'
 ? (cfg.maxPoints > 0 ? formatBudgetLabel(cfg.maxPoints) : '原图')
 : (cfg.alpha > 0 ? 'α' + cfg.alpha.toFixed(3) : '原图');

function applyFilterToRenderer(cfg, comparing = false) {
 if (!actor?.renderer) return;
 const u = resolveFilterUniforms(lastFrame?.slot, actor.metrics.points, cfg, comparing);
 actor.renderer.minAlpha = u.minAlpha;
 actor.renderer.pruneScore = u.pruneScore;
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
 if (vis > 0) {
  const ua = resolveFilterUniforms(lastFrame?.slot, vis, a, false);
  const ub = resolveFilterUniforms(lastFrame?.slot, vis, b, false);
  if (!ua.active && !ub.active) return true;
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
 const clearAndDraw = (cfg, dst) => {
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  gl.disable(gl.SCISSOR_TEST);
  gl.disable(gl.DEPTH_TEST);
  gl.viewport(0, 0, W, H);
  gl.clearColor(background[0] / 255, background[1] / 255, background[2] / 255, 1);
  gl.clear(gl.COLOR_BUFFER_BIT);
  applyFilterToRenderer(cfg, false);
  actor.drawView(projection, view, frame, {accumulation});
  gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
  gl.readPixels(0, 0, W, H, gl.RGBA, gl.UNSIGNED_BYTE, dst);
 };
 clearAndDraw(pair.ref, refReadBuf);
 clearAndDraw(pair.test, testReadBuf);
 renderImageMetrics(computeImageMetrics(refReadBuf, testReadBuf, W, H, background), pair.scope);
}

function setAlphaControlsDisabled(disabled) {
 $('budgetSlider').disabled = $('alphaSlider').disabled = $('splitToggle').disabled = disabled;
 $('budgetInput').disabled = $('alphaInput').disabled = disabled;
 $('filterModeBudget').disabled = $('filterModeAlpha').disabled = disabled;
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
 $('leftBudgetBox').hidden = leftCfg.mode !== 'budget';
 $('leftAlphaBox').hidden = leftCfg.mode !== 'alpha';
 syncSliderAndInput('leftBudgetSlider', 'leftBudgetInput', leftCfg.maxPoints, budgetSliderBase, v => String(v));
 syncSliderAndInput('leftAlphaSlider', 'leftAlphaInput', leftCfg.alpha, .25, v => v > 0 ? v.toFixed(3).replace(/\.?0+$/, '') : '0');
 syncPresets('leftBudgetPresets', 'budget', leftCfg.maxPoints);
 syncPresets('leftAlphaPresets', 'alpha', leftCfg.alpha);

 syncModePills('rightModePills', rightCfg.mode);
 $('rightBudgetBox').hidden = rightCfg.mode !== 'budget';
 $('rightAlphaBox').hidden = rightCfg.mode !== 'alpha';
 syncSliderAndInput('rightBudgetSlider', 'rightBudgetInput', rightCfg.maxPoints, budgetSliderBase, v => String(v));
 syncSliderAndInput('rightAlphaSlider', 'rightAlphaInput', rightCfg.alpha, .25, v => v > 0 ? v.toFixed(3).replace(/\.?0+$/, '') : '0');
 syncPresets('rightBudgetPresets', 'budget', rightCfg.maxPoints);
 syncPresets('rightAlphaPresets', 'alpha', rightCfg.alpha);

 if (active) {
  $('alphaValue').textContent = cfgShortLabel(leftCfg) + ' | ' + cfgShortLabel(rightCfg);
  filterSummary(lastFrame?.slot, actor.metrics.points, leftCfg, false, LEFT_IDS);
  filterSummary(lastFrame?.slot, actor.metrics.points, rightCfg, false, RIGHT_IDS);
 }
}

function syncAlphaUi() {
 const budgetSliderBase = Math.max(250000, seq?.frames?.[peak]?.points ?? 0);
 syncModePills('filterModeTabs', singleCfg.mode);
 $('budgetControlBox').hidden = singleCfg.mode !== 'budget';
 $('alphaControlBox').hidden = singleCfg.mode !== 'alpha';
 syncSliderAndInput('budgetSlider', 'budgetInput', singleCfg.maxPoints, budgetSliderBase, v => String(v));
 syncSliderAndInput('alphaSlider', 'alphaInput', singleCfg.alpha, .25, v => v > 0 ? v.toFixed(3).replace(/\.?0+$/, '') : '0');
 syncPresets('budgetPresets', 'budget', singleCfg.maxPoints);
 syncPresets('alphaPresets', 'alpha', singleCfg.alpha);
 $('budgetCompare').disabled = !actor?.metrics.ready || singleCfg.maxPoints <= 0;
 $('alphaCompare').disabled = !actor?.metrics.ready || singleCfg.alpha <= 0;
 $('budgetCompare').classList.toggle('active', comparingAlpha && singleCfg.mode === 'budget');
 $('alphaCompare').classList.toggle('active', comparingAlpha && singleCfg.mode === 'alpha');
 applyFilterToRenderer(singleCfg, comparingAlpha);
 syncSplitUi();
 if (!splitCompare) {
  if (actor?.metrics.ready) filterSummary(lastFrame?.slot, actor.metrics.points, singleCfg, comparingAlpha);
  else $('alphaValue').textContent = singleCfg.mode === 'budget'
   ? (singleCfg.maxPoints > 0 ? '≤ ' + formatBudgetLabel(singleCfg.maxPoints) : '不限')
   : (singleCfg.alpha > 0 ? '≥ ' + singleCfg.alpha.toFixed(3) : '关 (≥ 0.000)');
 }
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
   const accumulation = $('path').value;
   if (splitCompare) {
    const W = canvas.width, H = canvas.height;
    const splitPx = Math.max(1, Math.min(W - 1, Math.round(W * splitRatio)));
    const viewport = {x:0, y:0, width:W, height:H};
    applyFilterToRenderer(leftCfg, false);
    actor.drawView(projection, view, frame, {
     framebuffer:null, viewport, scissor:{x:0, y:0, width:splitPx, height:H}, accumulation,
    });
    applyFilterToRenderer(rightCfg, false);
    actor.drawView(projection, view, frame, {
     framebuffer:null, viewport, scissor:{x:splitPx, y:0, width:W - splitPx, height:H}, accumulation,
    });
    gl.disable(gl.SCISSOR_TEST);
   } else {
    applyFilterToRenderer(singleCfg, comparingAlpha);
    actor.drawView(projection, view, frame, {accumulation});
   }
   const m = actor.metrics, draw = actor.renderer.lastDrawStats;
   if (m.currentFrame === pending) pending = null;
   if (lastIndex !== m.currentFrame) {
    lastIndex = m.currentFrame;
    frameInfo(seq, actor, frame, fps(), singleCfg, comparingAlpha);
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
 session?.abort();
 session = null;
 actor?.dispose();
 actor = seq = lastIndex = lastFrame = pending = null;
 comparingAlpha = false;
 sampleStart = samples = 0;
 $('transport').disabled = $('close').hidden = $('filterRow').hidden = true;
 $('filter').checked = false;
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
 await player.load({id:'viewer', name:seq.name, type:'4dgs', localSequence:seq});
 if (signal.aborted || player !== actor) return;
 if (!player.metrics.ready) throw Error(player.metrics.error || '无法加载序列');
 player.playbackRate = fps() / seq.fps;
 lastIndex = null;
 lastFrame = null;
 $('transport').disabled = $('filter').disabled = false;
 setAlphaControlsDisabled(false);
 syncAlphaUi();
 seek(pending ?? index);
 if (resume) play(true);
 notice();
 invalidate();
}

async function openAsset(read, name, mediaId = '') {
 release();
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
  height = seq.actorCalibration?.referenceHeight ?? 1.6;
  camera.reset('reset', height);
  $('name').textContent = $('name').title = name || seq.name;
  $('total').textContent = seq.frames.length;
  $('timeline').max = seq.frames.length - 1;
  $('rate').options[0].text = '默认 ' + seq.fps + ' fps';
  $('filterRow').hidden = seq.codec !== 'sog-quantized';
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
 openAsset(signal => single && /\.(gsseq|gseq)$/i.test(single.name)
  ? inspectGsseqFile(single, {signal}) : inspectLocalPlySequence(list), single?.name);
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
  cfg.mode = field === 'maxPoints' ? 'budget' : 'alpha';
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
 singleCfg.mode = 'budget';
 singleCfg.maxPoints = clampBudget(e.target.valueAsNumber);
 comparingAlpha = false;
 syncAlphaUi();
};
$('budgetPresets').onclick = e => {
 const btn = e.target.closest('button[data-budget]');
 if (!btn || btn.disabled) return;
 singleCfg.mode = 'budget';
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
  if (singleCfg.mode === 'budget') rightCfg.maxPoints = singleCfg.maxPoints;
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
$('leftBudgetSlider').oninput = e => { leftCfg.mode = 'budget'; leftCfg.maxPoints = clampBudget(e.target.valueAsNumber); syncAlphaUi(); };
$('rightBudgetSlider').oninput = e => { rightCfg.mode = 'budget'; rightCfg.maxPoints = clampBudget(e.target.valueAsNumber); syncAlphaUi(); };
$('leftBudgetPresets').onclick = e => { const b = e.target.closest('button[data-budget]'); if (b) { leftCfg.mode = 'budget'; leftCfg.maxPoints = Number(b.dataset.budget); syncAlphaUi(); } };
$('rightBudgetPresets').onclick = e => { const b = e.target.closest('button[data-budget]'); if (b) { rightCfg.mode = 'budget'; rightCfg.maxPoints = Number(b.dataset.budget); syncAlphaUi(); } };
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
window.onkeydown = e => {
 if (!actor?.metrics.ready || e.target.matches('select, input[type=checkbox], input[type=number], textarea') || e.altKey || e.ctrlKey || e.metaKey) return;
 if (e.code === 'Space') play(!actor.playing);
 else if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && !e.target.matches('#alphaSlider, #budgetSlider, #leftAlphaSlider, #rightAlphaSlider, #leftBudgetSlider, #rightBudgetSlider, #splitDivider')) step(e.key === 'ArrowRight' ? 1 : -1);
 else return;
 e.preventDefault();
};

function listMedia() {
 const id = new URLSearchParams(location.search).get('media');
 const worker = new Worker(new URL('./media-index.js', import.meta.url));
 worker.onmessage = ({data:rows}) => {
  worker.terminate();
  for (const row of rows) $('media').add(new Option(row.id + ' · v' + row.version, row.id));
  $('media').hidden = !rows.length;
  function choose(value) {
   const row = rows.find(item => item.id === value);
   if (!row) return fail(Error('未找到本机序列，请检查索引或打开本地文件'));
   openAsset(async signal => (await localEntry(value, signal, row)).localSequence, value, value);
  }
  $('media').onchange = e => { if (e.target.value) choose(e.target.value); };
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
syncAlphaUi();
listMedia();

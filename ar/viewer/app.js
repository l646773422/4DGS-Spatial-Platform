import {ActorPlayer} from '../actor.js';
import {inspectGsseqFile, inspectLocalPlySequence} from '../ply-sequence-source.js';
import {localEntry} from '../xr/premiere/remote-sequence.js';
import {ground, orbit} from './viewport.js';
import {clearPanel, distribution, frameInfo, sequenceInfo} from './inspect.js';

const $ = id => document.getElementById(id);
const canvas = $('view');
const gl = canvas.getContext('webgl2', {alpha:false, antialias:false, depth:true});
const origin = {x:0, y:0, z:0};
let grid, background = [11, 17, 23], request, session;
let actor, seq, height, peak, lastIndex, pending, errorCode = 0;
let sampleStart = 0, samples = 0;
const fps = () => Number($('rate').value) || seq.fps;
const camera = orbit(canvas, invalidate);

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
   actor.drawView(projection, view, frame, {accumulation:$('path').value});
   const m = actor.metrics, draw = actor.renderer.lastDrawStats;
   if (m.currentFrame === pending) pending = null;
   if (lastIndex !== m.currentFrame) {
    lastIndex = m.currentFrame;
    frameInfo(seq, actor, frame, fps());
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
 session?.abort();
 session = null;
 actor?.dispose();
 actor = seq = lastIndex = pending = null;
 sampleStart = samples = 0;
 $('transport').disabled = $('close').hidden = $('filterRow').hidden = true;
 $('filter').checked = false;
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
 if (gl) checkGL();
}

function closeAsset() {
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
 $('transport').disabled = $('filter').disabled = false;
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
 if (e.target.dataset.view) camera.reset(e.target.dataset.view);
};
for (const button of $('colors').children) {
 const color = button.dataset.color;
 button.style.background = color;
 button.onclick = () => {
  for (const b of $('colors').children) b.setAttribute('aria-pressed', b === button);
   $('stage').classList.toggle('light', color === '#e6ebf0');
  background = color.match(/\w\w/g).map(hex => parseInt(hex, 16));
  invalidate();
 };
}
$('grid').onchange = $('path').onchange = invalidate;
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
 if (!actor?.metrics.ready || e.target.matches('select, input[type=checkbox]') || e.altKey || e.ctrlKey || e.metaKey) return;
 if (e.code === 'Space') play(!actor.playing);
 else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') step(e.key === 'ArrowRight' ? 1 : -1);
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

new ResizeObserver(invalidate).observe(canvas);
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
listMedia();

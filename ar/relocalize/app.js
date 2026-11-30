import { drawCamera, drawDeskCube, imageDifference } from './projection.js';
import { beginStartupBenchmark } from '../startup-benchmark.js';

const $ = id => document.getElementById(id);
const video = $('video');
const view = $('view');
const display = view.getContext('2d');
const capture = document.createElement('canvas');
const pixels = capture.getContext('2d', { willReadFrequently: true });
const preview = document.createElement('canvas');
preview.width = 36;
preview.height = 64;
const small = preview.getContext('2d', { willReadFrequently: true });
const runtimeUrl = new URL('../vendor/web-slam/relocalizer.js', import.meta.url);
const mapUrl = new URL('./maps/case1.json', import.meta.url);
const MOTION_LIMIT = 11;
const REFRESH_MS = 1800;
let prepared, session, lastReport;

function status(text) {
  if ($('status').textContent !== text) $('status').textContent = text;
}

function prepare() {
  if (prepared) return prepared;
  prepared = (async () => {
    const started = performance.now();
    const [module, response] = await Promise.all([import(runtimeUrl.href), fetch(mapUrl)]);
    if (!response.ok) throw new Error(`找不到本机 case1 地图（${response.status}）`);
    const map = await response.json();
    const client = module.createRelocalizer();
    try {
      const setup = await client.setMap(map);
      return { client, camera: map.camera, setup, readyAt: performance.now(), setupMs: performance.now() - started };
    } catch (error) {
      client.dispose();
      throw error;
    }
  })();
  prepared.catch(() => { prepared = null; });
  return prepared;
}

function diagnostics() {
  return session?.report ?? lastReport;
}

function resultText(report) {
  if (report.firstVisibleMs !== null) return '本轮已显示过桌面方块';
  if (report.firstOffscreenMs !== null) return '已找到位姿 · 方块未投进画面';
  if (report.firstFrameChangedMs !== null) return '已找到位姿 · 匹配后画面有变化';
  if (report.firstMapPoseMs !== null) return '已找到位姿 · 等待显示方块';
  if (report.error) return report.error;
  return report.endedMs === undefined ? '等待匹配旧地图' : '本轮未匹配到地图位姿';
}

function showResults(report) {
  const result = $('run-result');
  const text = resultText(report);
  if (result.textContent !== text) result.textContent = text;
  for (const [id, key] of [['first-camera', 'firstCameraMs'], ['first-pose', 'firstMapPoseMs'], ['first-draw', 'firstVisibleMs']]) {
    $(id).textContent = report[key] === null ? '—' : `${(report[key] / 1000).toFixed(2)} s`;
  }
}

function finishBenchmark(run, outcome, leaving = false) {
  if (!run.benchmark?.open) return;
  const report = run.report;
  const match = report.attempts.find(attempt => attempt.reason === null);
  void run.benchmark.finish(report.firstVisibleMs === null ? outcome : 'ready', {
    firstCameraMs: report.firstCameraMs, firstMapPoseMs: report.firstMapPoseMs,
    firstOffscreenMs: report.firstOffscreenMs, firstFrameChangedMs: report.firstFrameChangedMs,
    firstVisibleMs: report.firstVisibleMs, elapsedMs: elapsed(run), mapReadyMs: report.mapReadyMs,
    mapSetupMs: report.mapSetupMs, videoSize: report.videoSize, attempts: report.attempts.length,
    solverMs: match?.solverMs ?? null, inliers: match?.inliers ?? null, error: report.error ?? null,
  }, { leaving }).then(saved => {
    if (!leaving && session === run) $('saved-note').textContent = saved ? '本次对照记录已收集' : '自动收集失败，可手动保存记录';
  });
}

function stop(text = '相机已停止', outcome = 'stopped', leaving = false) {
  const run = session;
  if (!run) return;
  session = null;
  cancelAnimationFrame(run.raf);
  run.stream?.getTracks().forEach(track => track.stop());
  video.srcObject = null;
  display.clearRect(0, 0, view.width, view.height);
  run.report.endedMs = elapsed(run);
  if (outcome === 'error') run.report.error = text;
  finishBenchmark(run, outcome, leaving);
  lastReport = run.report;
  $('start').disabled = false;
  $('stop').disabled = true;
  $('save').disabled = false;
  status(text);
  showResults(run.report);
}

function elapsed(run) { return Math.round(performance.now() - run.started); }

function frameSignature() {
  small.drawImage(capture, 0, 0, preview.width, preview.height);
  return small.getImageData(0, 0, preview.width, preview.height).data;
}

function submit(run, signature, now) {
  const { client, camera } = run.map;
  const input = pixels.getImageData(0, 0, camera.width, camera.height);
  const rotation = run.rotation;
  const capturedMs = elapsed(run);
  run.pending = true;
  client.relocalize(input, { camera }).then(result => {
    if (session !== run) return;
    const resolvedMs = elapsed(run);
    const { inliers, totalMs } = result.diagnostics;
    run.report.attempts.push({ capturedMs, resolvedMs, inliers: inliers ?? null,
      solverMs: Math.round(totalMs), reason: result.reason, rotation });
    if (run.report.attempts.length > 120) run.report.attempts.shift();
    if (!result.pose) {
      if (run.rotation && !run.match && ++run.rotatedMisses % 2 === 0) run.rotation *= -1;
      return;
    }
    run.match = { pose: result.pose, signature, at: performance.now(), rotation };
    if (run.report.firstMapPoseMs === null) {
      run.report.firstMapPoseMs = resolvedMs;
      showResults(run.report);
    }
  }).catch(error => {
    if (session === run) stop(`定位模块出错 · ${error.message}`, 'error');
  }).finally(() => { run.pending = false; });
  run.next = now + 380;
}

function tick(run, now) {
  if (session !== run) return;
  run.raf = requestAnimationFrame(time => tick(run, time));
  if (video.readyState < 2 || !video.videoWidth || now - run.lastFrame < 32) return;
  run.lastFrame = now;
  if (run.report.firstCameraMs === null) {
    run.report.firstCameraMs = elapsed(run);
    showResults(run.report);
  }

  const dimensions = `${video.videoWidth}x${video.videoHeight}`;
  if (run.report.videoSize !== dimensions) {
    run.report.videoSize = dimensions;
    run.rotation = video.videoWidth > video.videoHeight ? 90 : 0;
    run.match = null;
  }
  drawCamera(pixels, video, capture.width, capture.height, run.rotation);
  display.drawImage(capture, 0, 0);
  if (!run.map) {
    status('相机已开启 · 正在准备旧地图');
    return;
  }

  if (now - run.lastSignature >= 80 || !run.signature) {
    run.signature = frameSignature();
    run.lastSignature = now;
  }
  const signature = run.signature;
  const match = run.match;
  const recent = match && match.rotation === run.rotation && now - match.at < REFRESH_MS * 2;
  const fresh = recent && imageDifference(signature, match.signature) <= MOTION_LIMIT;
  const visible = fresh && drawDeskCube(display, match.pose, run.map.camera);
  if (recent && !fresh && run.report.firstFrameChangedMs === null) {
    run.report.firstFrameChangedMs = elapsed(run);
    showResults(run.report);
  }
  if (fresh && !visible && run.report.firstOffscreenMs === null) {
    run.report.firstOffscreenMs = elapsed(run);
    showResults(run.report);
  }
  if (visible && run.report.firstVisibleMs === null) {
    run.report.firstVisibleMs = elapsed(run);
    showResults(run.report);
    finishBenchmark(run, 'ready');
  }
  status(visible ? '已定位 · 方块固定在桌面' : fresh ? '已定位 · 桌面落点在画面外' :
    '正在匹配旧地图 · 请稳住手机');
  if (!run.pending && now >= run.next && (!fresh || now - match.at >= REFRESH_MS)) {
    submit(run, frameSignature(), now);
  }
}

async function start() {
  if (session) return;
  if (!isSecureContext || !navigator.mediaDevices?.getUserMedia) {
    status('相机需要可信 HTTPS。请使用已有的 4DGS HTTPS 地址。');
    return;
  }
  const report = { kind: '4dgs-case1-live-relocalization', createdAt: new Date().toISOString(), browser: navigator.userAgent,
    firstCameraMs: null, firstMapPoseMs: null, firstFrameChangedMs: null, firstOffscreenMs: null,
    firstVisibleMs: null, mapReadyMs: null, mapSetupMs: null,
    videoSize: null, attempts: [] };
  const run = { report, started: performance.now(), benchmark: beginStartupBenchmark('map'), lastFrame: -Infinity, lastSignature: -Infinity, next: 0,
    rotation: 0, rotatedMisses: 0 };
  session = run;
  $('start').disabled = true;
  $('stop').disabled = false;
  $('save').disabled = false;
  $('saved-note').textContent = '';
  showResults(report);
  status('正在请求后置相机');
  capture.width = view.width = 720;
  capture.height = view.height = 1280;
  const load = prepare();
  load.then(value => {
    if (session !== run) return;
    const { camera, readyAt, setupMs, setup } = value;
    run.map = value;
    report.mapReadyMs = Math.max(0, Math.round(readyAt - run.started));
    report.mapSetupMs = Math.round(setupMs);
    report.mapKeyframes = setup.keyframes;
    capture.width = view.width = camera.width;
    capture.height = view.height = camera.height;
    run.signature = null;
  }).catch(error => { if (session === run) stop(`旧地图未准备好 · ${error.message}`, 'error'); });
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' },
      width: { ideal: 1920 }, height: { ideal: 1080 } }, audio: false });
    if (session !== run) { stream.getTracks().forEach(track => track.stop()); return; }
    run.stream = stream;
    if (document.hidden) { stop('页面切到后台，相机已关闭', 'left-page', true); return; }
    for (const track of stream.getVideoTracks()) track.addEventListener('ended', () => {
      if (session === run) stop('相机连接已断开', 'error');
    }, { once: true });
    video.srcObject = stream;
    await video.play();
    if (session === run) run.raf = requestAnimationFrame(time => tick(run, time));
  } catch (error) {
    if (session === run) stop(`无法开启相机 · ${error.message}`, 'error');
  }
}

$('start').addEventListener('click', start);
$('stop').addEventListener('click', () => stop());
$('save').addEventListener('click', () => {
  const report = diagnostics();
  if (!report) return;
  const url = URL.createObjectURL(new Blob([JSON.stringify(report, null, 2)], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = '4dgs-case1-live.json';
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
});
document.addEventListener('visibilitychange', () => { if (document.hidden && session?.stream) stop('页面切到后台，相机已关闭', 'left-page', true); });
addEventListener('pagehide', event => {
  stop('相机已停止', 'left-page', true);
  if (!event.persisted) prepared?.then(value => value.client.dispose()).catch(() => {});
});
window.mapRelocalization = { report: () => structuredClone(diagnostics()) };

const cohort = new URLSearchParams(location.search).get('bench');
if (cohort) {
  const control = $('control-trial');
  const url = new URL(control.href);
  url.searchParams.set('bench', cohort);
  control.href = url.href;
}

if (isSecureContext) {
  prepare().then(() => { if (!session && !lastReport) status('case1 地图已准备好'); })
    .catch(error => { if (!session && !lastReport) status(`旧地图未准备好 · ${error.message}`); });
} else status('相机需要可信 HTTPS');

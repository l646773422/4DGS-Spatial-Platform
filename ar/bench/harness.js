// Unified browser benchmark harness for 3DGS / 4DGS rendering & playback kernels.
// Implements Mode A (realtime 1x + workload guard) & Mode B (deterministic microbench + K-draw),
// 3-layer event capture (frameSamples / sortEvents / pipelineEvents), state-converged checkpoints,
// and direct multipart reporting to serve.py (/ar/bench/report).

import { profile } from './features.js';
import { ActorPlayer } from '../actor.js';
import { lookAt } from '../gl-renderer.js';
import { ObjectRenderer } from '../objects/renderer.js';
import { detectGpuInfo, GpuTimerPool, OffscreenRenderTarget } from './gpu-timer.js';
import { computeRgbaStats, sha256Hex } from './image-metrics.js';
import {
  clearBrowserAssetCaches,
  loadBenchManifest,
  loadFtcBenchSource,
  loadGsseqRangeSequence,
  loadStaticPlyAsset,
  verifyGsseqContainerHeader,
} from './asset-loader.js';
import { applyRoll, makeProjection, selectScenarios, stereoViews } from './scenarios.js';

const ANCHOR_ORIGIN = { x: 0, y: 0, z: 0 };
const ACTOR_HEIGHT = 1.7;

function nextRaf() {
  return new Promise(resolve => requestAnimationFrame(ts => resolve(ts)));
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

// A headset can suspend the document after the last measured frame and
// resume past the deadline. The interval histogram cannot see that gap.
function sampleInterrupted(frames, wallSec, expectedMs, events) {
  const wallMs = wallSec * 1000;
  const last = frames.at(-1)?.tMs;
  return !Number.isFinite(last) || frames[0].tMs > 250 || wallMs - last > 250 ||
    (expectedMs != null && (wallMs > expectedMs * 1.1 || last < expectedMs * .9)) ||
    frames.some(f => f.frameIntervalMs > 250) || events.some(e => e.kind === 'visibility-warning');
}

function percentile(sorted, p) {
  if (!sorted.length) return null;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.floor((sorted.length - 1) * p)));
  return sorted[idx];
}

function summarizeSeries(values) {
  const clean = values.filter(v => Number.isFinite(v));
  if (!clean.length) return { count: 0, mean: null, p50: null, p95: null, p99: null, min: null, max: null };
  clean.sort((a, b) => a - b);
  let sum = 0;
  for (let i = 0; i < clean.length; i++) sum += clean[i];
  return {
    count: clean.length,
    mean: +(sum / clean.length).toFixed(4),
    p50: +percentile(clean, 0.50).toFixed(4),
    p95: +percentile(clean, 0.95).toFixed(4),
    p99: +percentile(clean, 0.99).toFixed(4),
    min: +clean[0].toFixed(4),
    max: +clean[clean.length - 1].toFixed(4),
  };
}

function dot3(a, b) {
  if (!a || !b) return null;
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function angleDegFromDot(d) {
  if (!Number.isFinite(d)) return null;
  const clamped = Math.max(-1, Math.min(1, d));
  return +(Math.acos(clamped) * 180 / Math.PI).toFixed(3);
}

function detectMobile() {
  const ua = navigator.userAgent || '';
  return /Android|iPhone|iPad|iPod|PICO|Quest|Oculus|Mobile/i.test(ua);
}

function makeStaticBody(x, y, z, yaw = 0) {
  const s = Math.sin(yaw * 0.5), c = Math.cos(yaw * 0.5);
  return {
    translation: () => ({ x, y, z }),
    rotation: () => ({ x: 0, y: s, z: 0, w: c }),
  };
}

function makeSyntheticHand(t) {
  const base = [0.22 + Math.sin(t * 2) * 0.05, 0.92, 0.55];
  const joints = Array.from({ length: 21 }, (_, i) => [
    base[0] + (i % 5) * 0.015,
    base[1] + Math.floor(i / 5) * 0.025,
    base[2] + (i % 3) * 0.01,
  ]);
  return { joints, color: [0.3, 0.85, 1.0] };
}

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function seededShuffle(items, seed) {
  const arr = [...items];
  const rng = mulberry32(seed);
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

export function probeEnvironment(gl) {
  const gpu = detectGpuInfo(gl);
  const mem = performance.memory
    ? {
        usedJSHeapMB: +(performance.memory.usedJSHeapSize / 1048576).toFixed(2),
        totalJSHeapMB: +(performance.memory.totalJSHeapSize / 1048576).toFixed(2),
        jsHeapLimitMB: +(performance.memory.jsHeapSizeLimit / 1048576).toFixed(2),
      }
    : null;
  return {
    userAgent: navigator.userAgent,
    platform: navigator.platform || null,
    isMobile: detectMobile(),
    hardwareConcurrency: navigator.hardwareConcurrency ?? null,
    deviceMemoryGB: navigator.deviceMemory ?? null,
    float16Array: typeof Float16Array !== 'undefined',
    crossOriginIsolated: Boolean(globalThis.crossOriginIsolated),
    visibilityState: document.visibilityState,
    devicePixelRatio: window.devicePixelRatio || 1,
    gpu,
    jsMemory: mem,
  };
}

function createFtcDirectSource(config, buffer) {
  const copy = buffer.slice(0);
  return {
    subscribe: () => () => {},
    abort() {},
    promise: Promise.resolve({ config, buffer: copy }),
  };
}

export class KernelBenchHarness {
  constructor(canvas, { onLog = () => {} } = {}) {
    this.canvas = canvas;
    this.onLog = onLog;
    this.gl = canvas.getContext('webgl2', {
      alpha: true,
      antialias: false,
      depth: false,
      stencil: false,
      preserveDrawingBuffer: false,
      powerPreference: 'high-performance',
    });
    if (!this.gl) throw new Error('WebGL2 context unavailable');
    this.gpuInfo = detectGpuInfo(this.gl);
    this.timerPool = new GpuTimerPool(this.gl, 32);
    this.fbo = new OffscreenRenderTarget(this.gl, 1080, 1920);
    this.glErrors = [];
  }

  log(msg) {
    this.onLog(msg);
  }

  checkGlError(contextLabel) {
    const err = this.gl.getError();
    if (err !== this.gl.NO_ERROR) {
      this.glErrors.push({ contextLabel, code: err, at: performance.now() });
      return err;
    }
    return 0;
  }

  async waitWarmupActor(actor, pipeline, pose, { minMs = 2000, minFrames = 30, maxMs = 8000 } = {}) {
    const start = performance.now();
    let frames = 0;
    const proj = makeProjection(this.fbo.width, this.fbo.height, 48);
    const view = applyRoll(lookAt(pose.eye, pose.target), pose.roll || 0);
    actor.playing = true;
    while (true) {
      const now = await nextRaf();
      const frame = actor.prepareFrame(view, ANCHOR_ORIGIN, ACTOR_HEIGHT, 0, now);
      this.fbo.clear(0, 0, 0, 0);
      if (frame) actor.drawView(proj, view, frame, this.fbo.target());
      frames++;
      const elapsed = performance.now() - start;
      let ready = true;
      if (pipeline === 'ftc') {
        const meta = actor.renderer?.lastDrawStats?.orderMeta;
        ready = Boolean(actor.renderer?.lastDrawStats?.drawn && meta);
      } else {
        const ctrl = actor.plySequence;
        ready = Boolean(ctrl?.activeSlot && !ctrl.activeSlot.uploading && ctrl.activeSlot.frameIndex >= 0 && actor.renderer?.lastDrawStats?.drawn);
      }
      if ((elapsed >= minMs && frames >= minFrames && ready) || elapsed >= maxMs) {
        return { warmupMs: +elapsed.toFixed(2), warmupFrames: frames, converged: ready };
      }
    }
  }

  async settleActorCheckpoint(actor, pipeline, cp, { stereo = false, resolution, maxMs = 4000, injectFault = null } = {}) {
    // Teleport from a far opposite pose first to bypass FINE_DOT / reuseSort tolerances.
    const farEye = [-cp.eye[0] - 1.5, cp.eye[1] + 0.8, -cp.eye[2] - 1.5];
    const farView = lookAt(farEye, cp.target);
    const cpView = lookAt(cp.eye, cp.target);
    const duration = actor.sequence?.duration || 1;
    const targetTime = Math.max(0, Math.min(duration - 1e-4, cp.time ?? 0));

    actor.playing = false;
    actor.playbackRate = 1;
    // Step 1: prime with far camera so direction delta forces a fresh sort on checkpoint.
    actor.prewarmFrame(farView, ANCHOR_ORIGIN, ACTOR_HEIGHT, 0, performance.now());
    await nextRaf();

    // Step 2: seek to exact target time and target camera.
    actor.seek(targetTime);
    const targetFrameIdx = pipeline === 'ftc'
      ? -1
      : Math.min(actor.plySequence.frameCount - 1, Math.floor(targetTime * actor.plySequence.fps));
    const targetSegmentIdx = pipeline === 'ftc'
      ? Math.max(0, actor.sequence.segments.findIndex(s => targetTime < s.start + s.duration))
      : 0;
    const targetLocalTime = pipeline === 'ftc'
      ? Math.max(0, targetTime - actor.sequence.segments[targetSegmentIdx].start)
      : 0;

    const deadline = performance.now() + maxMs;
    let settled = false;
    let lastFrame = null;
    while (performance.now() < deadline) {
      const now = await nextRaf();
      lastFrame = actor.prepareFrame(cpView, ANCHOR_ORIGIN, ACTOR_HEIGHT, 0, now);
      if (pipeline === 'ftc') {
        const entry = actor.resident?.entries?.[targetSegmentIdx];
        // ActorPlayer binds the frame's slot explicitly, including when the
        // renderer has no default resident (shared XR rendering device).
        const meta = lastFrame?.slot?.orderMeta;
        const dirDot = dot3(actor.camera?.back, meta?.cameraBack);
        const timeDiff = meta ? Math.abs((meta.time ?? -999) - targetLocalTime) : Infinity;
        if (
          entry && !entry.busy && meta && meta.purpose === 'live' &&
          meta.segment === targetSegmentIdx && timeDiff <= 0.02 && (dirDot ?? -1) >= 0.9995
        ) {
          settled = true;
          break;
        }
        // Explicitly re-request forced sort if still using warm or wrong time.
        if (entry && !entry.busy) {
          actor.resident.request(targetLocalTime, actor.camera, performance.now(), true);
        }
      } else {
        const ctrl = actor.plySequence;
        const active = ctrl?.activeSlot;
        const dirDot = dot3(actor.camera?.back, active?.sortedBack);
        if (
          active && !active.uploading && active.frameIndex === targetFrameIdx &&
          !ctrl.pendingSortResults?.size && !ctrl.sortBusy && (dirDot ?? -1) >= 0.999
        ) {
          settled = true;
          break;
        }
      }
    }

    if (!settled) {
      return { id: cp.id, settled: false, error: `Checkpoint timed out (${maxMs}ms) without state convergence` };
    }

    // Resize FBO & render settled frame cleanly.
    this.fbo.resize(resolution.width, resolution.height);
    this.fbo.clear(0, 0, 0, 0);
    const frameObj = { ...lastFrame };
    if (cp.revealProgress !== undefined) frameObj.revealProgress = cp.revealProgress;
    if (injectFault === 'degrade-shader') {
      frameObj.opacity = 0.45;
      frameObj.revealProgress = 0.5;
    }

    if (stereo) {
      const { leftView, rightView } = stereoViews(cp.eye, cp.target, resolution.ipd);
      const proj = makeProjection(resolution.eyeWidth, resolution.eyeHeight, resolution.fov);
      actor.drawView(proj, leftView, frameObj, this.fbo.target({ x: 0, y: 0, width: resolution.eyeWidth, height: resolution.eyeHeight }));
      actor.drawView(proj, rightView, frameObj, this.fbo.target({ x: resolution.eyeWidth, y: 0, width: resolution.eyeWidth, height: resolution.eyeHeight }));
    } else {
      const proj = makeProjection(resolution.width, resolution.height, resolution.fov);
      actor.drawView(proj, cpView, frameObj, this.fbo.target());
    }

    const glErr = this.checkGlError(`checkpoint:${pipeline}:${cp.id}`);
    const rgba = this.fbo.readPixelsRGBA();
    const stats = computeRgbaStats(rgba, this.fbo.width, this.fbo.height);
    const rawHash = await sha256Hex(rgba);
    const pngDataUrl = this.fbo.rgbaToPngDataUrl(rgba);

    // Hard correctness assertions (never waived even under --lossy).
    const failures = [];
    if (glErr !== 0) failures.push(`glError:${glErr}`);
    if (cp.expectEmpty) {
      if (stats.nonTransparentPixels !== 0) failures.push(`expected-empty-got-${stats.nonTransparentPixels}px`);
    } else {
      if (stats.nonTransparentPixels === 0) failures.push('unexpected-black-or-empty-frame');
      if (!actor.renderer?.lastDrawStats?.drawn || (actor.renderer?.lastDrawStats?.points ?? 0) <= 0) {
        failures.push('zero-drawn-points');
      }
    }

    return {
      id: cp.id,
      settled: true,
      width: this.fbo.width,
      height: this.fbo.height,
      expectEmpty: Boolean(cp.expectEmpty),
      stats,
      rawRgbaSha256: rawHash,
      pngDataUrl,
      glError: glErr,
      hardFailures: failures,
      orderMeta: actor.renderer?.lastDrawStats?.orderMeta || null,
    };
  }

  async settleStaticCheckpoint(renderer, instances, cp, { stereo = false, resolution, injectFault = null, withHand = false } = {}) {
    // Prime with far opposite pose so reuseSort 5e-4 tolerance cannot leak previous order.
    const farEye = [-cp.eye[0] - 1.5, cp.eye[1] + 0.8, -cp.eye[2] - 1.5];
    const farView = lookAt(farEye, cp.target);
    const cpView = lookAt(cp.eye, cp.target);
    const projMono = makeProjection(resolution.width, resolution.height, resolution.fov);

    this.fbo.resize(resolution.width, resolution.height);
    this.fbo.clear(0, 0, 0, 0);
    renderer.draw(projMono, farView, instances, null, this.fbo.target());

    this.fbo.clear(0, 0, 0, 0);
    const reveal = injectFault === 'degrade-shader' ? 0.5 : (cp.revealProgress ?? 1);
    const hand = withHand ? makeSyntheticHand(cp.time ?? 0) : null;
    const drawInstances = cp.zeroInstances ? [] : instances;
    if (stereo) {
      const { leftView, rightView } = stereoViews(cp.eye, cp.target, resolution.ipd);
      const proj = makeProjection(resolution.eyeWidth, resolution.eyeHeight, resolution.fov);
      renderer.draw(proj, leftView, drawInstances, hand, this.fbo.target({ x: 0, y: 0, width: resolution.eyeWidth, height: resolution.eyeHeight }), reveal);
      renderer.draw(proj, rightView, drawInstances, hand, this.fbo.target({ x: resolution.eyeWidth, y: 0, width: resolution.eyeWidth, height: resolution.eyeHeight }), reveal);
    } else {
      renderer.draw(projMono, cpView, drawInstances, hand, this.fbo.target(), reveal);
    }

    const glErr = this.checkGlError(`checkpoint:static:${cp.id}`);
    const rgba = this.fbo.readPixelsRGBA();
    const stats = computeRgbaStats(rgba, this.fbo.width, this.fbo.height);
    const rawHash = await sha256Hex(rgba);
    const pngDataUrl = this.fbo.rgbaToPngDataUrl(rgba);

    const failures = [];
    if (glErr !== 0) failures.push(`glError:${glErr}`);
    if (cp.expectEmpty) {
      if (stats.nonTransparentPixels !== 0) failures.push(`expected-empty-got-${stats.nonTransparentPixels}px`);
    } else if (stats.nonTransparentPixels === 0) {
      failures.push('unexpected-black-or-empty-frame');
    }

    return {
      id: cp.id,
      settled: true,
      width: this.fbo.width,
      height: this.fbo.height,
      expectEmpty: Boolean(cp.expectEmpty),
      stats,
      rawRgbaSha256: rawHash,
      pngDataUrl,
      glError: glErr,
      hardFailures: failures,
    };
  }

  async runActorScenario(actor, pipeline, scenario, {
    durationScale = 1.0,
    injectFault = null,
    captureCheckpoints = true,
    mixedStatic = null,
  } = {}) {
    const res = scenario.resolution;
    this.fbo.resize(res.width, res.height);
    this.timerPool.reset();

    // Optional fault injection for §10 meta-validation (never alters production defaults when null).
    const origSortHz = actor.sortHz;
    const origRendererSortHz = actor.renderer?.sortHz ?? 30;
    const origStepUploads = actor.plySequence?.stepUploads?.bind(actor.plySequence);
    if (injectFault === 'low-sort-hz') {
      actor.sortHz = 1;
      if (actor.renderer) actor.renderer.sortHz = 1;
    } else if (injectFault === 'throttle-upload' && actor.plySequence) {
      actor.plySequence.stepUploads = (idx, dir) => origStepUploads(idx, dir, 0.15);
    }

    const sortEvents = [];
    const pipelineEvents = [];
    actor.onTelemetry = ev => {
      if (ev.kind === 'sort') sortEvents.push(ev);
      else pipelineEvents.push(ev);
    };

    const firstPose = scenario.poseAt(0);
    const warmup = await this.waitWarmupActor(actor, pipeline, firstPose, {
      minMs: scenario.formal ? 2000 : scenario.id === 'canary-anchor' ? 500 : 1800,
      minFrames: !scenario.formal && scenario.id === 'canary-anchor' ? 15 : 30,
      maxMs: 6000,
    });
    // Reset events collected during warmup.
    sortEvents.length = 0;
    pipelineEvents.length = 0;
    this.timerPool.reset();

    const frameSamples = [];
    const recoveryEvents = [];
    let pendingRecovery = null;
    const firedSeeks = new Set();

    const isModeB = scenario.mode === 'B';
    const kDraws = Math.max(1, scenario.kDraws || 1);
    const targetDurationMs = (scenario.durationSec || 5.0) * 1000 * durationScale;
    const targetFrames = Math.max(15, Math.round((scenario.measureFrames || 60) * durationScale));

    if (isModeB) {
      // Mode B: pause and settle at exact time & pose before timing pure draw loop.
      actor.playing = false;
      const settleCp = { id: 'mode-b-init', time: 0.4, eye: firstPose.eye, target: firstPose.target };
      await this.settleActorCheckpoint(actor, pipeline, settleCp, { stereo: scenario.stereo, resolution: res, maxMs: 3000 });
      sortEvents.length = 0;
      pipelineEvents.length = 0;
      this.timerPool.reset();
    } else {
      actor.playing = true;
      actor.playbackRate = 1;
      actor.last = null;
    }

    const startTime = performance.now();
    let prevRaf = startTime;
    let frameIdx = 0;
    let presentedFrameChanges = 0;
    let lastPresentedFrame = null;
    let unreadyRepeatFrames = 0;
    let expectedPlaybackSec = 0;
    const initialPlaybackPos = actor.playbackPosition || 0;

    while (true) {
      const now = await nextRaf();
      const elapsedMs = now - startTime;
      const elapsedSec = elapsedMs / 1000;
      if (isModeB ? frameIdx >= targetFrames : elapsedMs >= targetDurationMs) break;
      if (document.visibilityState !== 'visible') {
        pipelineEvents.push({ kind: 'visibility-warning', state: document.visibilityState, at: now });
      }

      const frameIntervalMs = frameIdx === 0 ? null : now - prevRaf;
      prevRaf = now;
      const pose = scenario.poseAt(elapsedSec, frameIdx);

      // Handle seek script & reverse playback in edge-seek-wrap.
      if (!isModeB && scenario.seekScript) {
        const dur = actor.sequence?.duration || 1;
        for (const sk of scenario.seekScript) {
          if (elapsedSec >= sk.atSec && !firedSeeks.has(sk.tag)) {
            firedSeeks.add(sk.tag);
            const seekTarget = Math.max(0, Math.min(dur - 1e-3, sk.frac * dur));
            const tSeek = performance.now();
            actor.seek(seekTarget);
            pipelineEvents.push({ kind: 'seek', tag: sk.tag, targetTime: seekTarget, callMs: performance.now() - tSeek, at: tSeek });
            pendingRecovery = { tag: sk.tag, startedAt: now, targetTime: seekTarget };
          }
        }
      }
      if (!isModeB && scenario.reverseAtSec !== undefined && elapsedSec >= scenario.reverseAtSec && pipeline !== 'ftc') {
        actor.playbackRate = -1;
      }
      if (!isModeB && pose.paused !== undefined) {
        actor.playing = !pose.paused;
      }
      if (!isModeB && pose.eventTag) {
        pendingRecovery = { tag: pose.eventTag, startedAt: now };
      }

      const cpuStart = performance.now();
      let preparedFrame = null;
      let cpuUpdateMs = 0;
      let cpuUploadSubmitMs = 0;
      let cpuDrawSubmitMs = 0;

      if (scenario.stereo) {
        const { centerView, leftView, rightView } = stereoViews(pose.eye, pose.target, res.ipd);
        const proj = makeProjection(res.eyeWidth, res.eyeHeight, res.fov);
        const tPrep0 = performance.now();
        preparedFrame = actor.prepareFrame(centerView, ANCHOR_ORIGIN, ACTOR_HEIGHT, 0, now, null, 'surface', pose.zeroInstances ? 0 : 1);
        cpuUpdateMs = performance.now() - tPrep0;
        if (actor.plySequence) {
          cpuUploadSubmitMs = (actor.plySequence.lastPrepareStats?.stepUploadMs || 0) + (actor.plySequence.lastPrepareStats?.applySortMs || 0);
        }

        const tDraw0 = performance.now();
        this.fbo.clear(0, 0, 0, 0);
        const qStarted = this.timerPool.begin({ frameIdx, scope: 'stereo-draw', kDraws: 2 });
        if (preparedFrame && !pose.zeroInstances) {
          actor.drawView(proj, leftView, preparedFrame, this.fbo.target({ x: 0, y: 0, width: res.eyeWidth, height: res.eyeHeight }));
          actor.drawView(proj, rightView, preparedFrame, this.fbo.target({ x: res.eyeWidth, y: 0, width: res.eyeWidth, height: res.eyeHeight }));
        }
        if (qStarted) this.timerPool.end();
        cpuDrawSubmitMs = performance.now() - tDraw0;
      } else {
        const view = applyRoll(lookAt(pose.eye, pose.target), pose.roll || 0);
        const proj = makeProjection(res.width, res.height, res.fov);
        const tPrep0 = performance.now();
        preparedFrame = actor.prepareFrame(view, ANCHOR_ORIGIN, ACTOR_HEIGHT, 0, now, null, 'surface', pose.zeroInstances ? 0 : 1);
        cpuUpdateMs = performance.now() - tPrep0;
        if (actor.plySequence) {
          cpuUploadSubmitMs = (actor.plySequence.lastPrepareStats?.stepUploadMs || 0) + (actor.plySequence.lastPrepareStats?.applySortMs || 0);
        }
        const tDraw0 = performance.now();
        this.fbo.clear(0, 0, 0, 0);
        const qStarted = this.timerPool.begin({ frameIdx, scope: isModeB ? `mode-b-k${kDraws}` : 'mono-draw', kDraws });
        if (preparedFrame && !pose.zeroInstances) {
          const frameToDraw = injectFault === 'degrade-shader'
            ? { ...preparedFrame, opacity: 0.45, revealProgress: 0.5 }
            : preparedFrame;
          for (let k = 0; k < kDraws; k++) {
            actor.drawView(proj, view, frameToDraw, this.fbo.target());
          }
        }
        if (mixedStatic && !pose.zeroInstances) {
          mixedStatic.renderer.draw(proj, view, mixedStatic.instances, null, this.fbo.target());
        }
        if (qStarted) this.timerPool.end();
        cpuDrawSubmitMs = performance.now() - tDraw0;
      }

      const cpuFrameMs = performance.now() - cpuStart;
      this.timerPool.poll();

      // Track real bound order staleness from renderer.lastDrawStats.orderMeta.
      const drawStats = actor.renderer?.lastDrawStats;
      const meta = drawStats?.orderMeta || null;
      const dirDot = dot3(actor.camera?.back, meta?.cameraBack);
      const sortAngleDeg = angleDegFromDot(dirDot);
      const orderAgeMs = meta?.uploadedAt ? Math.max(0, now - meta.uploadedAt) : null;
      const orderTimeDeltaMs = (pipeline === 'ftc' && meta && Number.isFinite(meta.time) && preparedFrame)
        ? +(Math.abs(preparedFrame.local - meta.time) * 1000).toFixed(2)
        : null;

      // Track transient recovery after teleport / fast-turn stop / seek.
      if (pendingRecovery && (dirDot === null || dirDot >= 0.995)) {
        recoveryEvents.push({
          tag: pendingRecovery.tag,
          recoveryMs: +(now - pendingRecovery.startedAt).toFixed(2),
          angleDeg: sortAngleDeg,
        });
        pendingRecovery = null;
      }

      // Workload consistency tracking.
      const presentedFrame = pipeline === 'ftc'
        ? Math.round((preparedFrame?.time ?? 0) * 30)
        : (actor.plySequence?.lastPrepareStats?.presentedFrame ?? actor.metrics.currentFrame ?? 0);
      if (lastPresentedFrame !== null && presentedFrame !== lastPresentedFrame) {
        presentedFrameChanges++;
      }
      lastPresentedFrame = presentedFrame;
      const targetFrame = pipeline === 'gsseq-v3'
        ? Math.floor(actor.time * actor.plySequence.fps) % actor.plySequence.frameCount
        : actor.plySequence?.lastPrepareStats?.targetFrame ?? presentedFrame;
      const repeatedUnready = Boolean(actor.plySequence?.lastPrepareStats?.repeatedDueToUnready ?? (presentedFrame !== targetFrame));
      if (repeatedUnready) unreadyRepeatFrames++;
      if (frameIntervalMs !== null && actor.playing) {
        expectedPlaybackSec += Math.min(0.1, frameIntervalMs / 1000) * Math.abs(actor.playbackRate);
      }

      frameSamples.push({
        i: frameIdx,
        tMs: +elapsedMs.toFixed(2),
        subPhase: pose.subPhase || null,
        frameIntervalMs: frameIntervalMs !== null ? +frameIntervalMs.toFixed(3) : null,
        cpuFrameMs: +cpuFrameMs.toFixed(3),
        cpuUpdateMs: +cpuUpdateMs.toFixed(3),
        cpuUploadSubmitMs: +cpuUploadSubmitMs.toFixed(3),
        cpuDrawSubmitMs: +cpuDrawSubmitMs.toFixed(3),
        drawn: Boolean(drawStats?.drawn),
        points: drawStats?.points ?? 0,
        orderAgeMs: orderAgeMs !== null ? +orderAgeMs.toFixed(2) : null,
        orderTimeDeltaMs,
        sortDirDot: dirDot !== null ? +dirDot.toFixed(5) : null,
        sortAngleDeg,
        orderPurpose: meta?.purpose || null,
        presentedFrame,
        targetFrame,
        repeatedUnready,
        stepUploadBytes: actor.plySequence?.lastPrepareStats?.stepUploadBytes ?? 0,
      });
      frameIdx++;
    }

    const totalWallSec = Math.max(0.001, (performance.now() - startTime) / 1000);
    await this.timerPool.drain(300);

    // Checkpoint seeks must not affect the timed playback or workload guard.
    const actualPlaybackDelta = Math.abs((actor.playbackPosition || 0) - initialPlaybackPos);
    const effective = {
      floatAccum: actor.renderer.lastDrawStats.floatAccum ?? null,
      mip: actor.renderer.antialiasedOverride ?? !!actor.plySequence?.activeSlot?.resource?.antialiased,
      ...(pipeline === 'gsseq-v3' ? { mlpExpands: actor.metrics.mlpExpands,
        appearanceUpdates: actor.metrics.mlpAppearanceUpdates, appearanceHz: actor.metrics.appearanceHz } : {}),
    };

    // Restore any fault injection overrides before checkpoints unless degrade-shader (tested in checkpoint!).
    actor.sortHz = origSortHz;
    if (actor.renderer) actor.renderer.sortHz = origRendererSortHz;
    if (origStepUploads && actor.plySequence) actor.plySequence.stepUploads = origStepUploads;
    actor.playbackRate = 1;
    actor.onTelemetry = null;

    // Collect GPU render pass samples (normalize per single draw when kDraws > 1 in Mode B).
    const gpuRawMs = this.timerPool.samples.map(s => s.ms / Math.max(1, s.meta?.kDraws || 1));
    const gpuTotalPassMs = this.timerPool.samples.map(s => s.ms);
    const gpuTier = this.timerPool.classifyTier(this.gpuInfo);

    // Capture post-timing state-converged checkpoints.
    const checkpoints = [];
    if (captureCheckpoints && scenario.checkpoints?.length) {
      for (const cp of scenario.checkpoints) {
        const resCp = await this.settleActorCheckpoint(actor, pipeline, cp, {
          stereo: scenario.stereo,
          resolution: res,
          injectFault,
        });
        checkpoints.push(resCp);
      }
    }

    const playbackAdvanceRatio = expectedPlaybackSec > 0.1
      ? +(actualPlaybackDelta / expectedPlaybackSec).toFixed(4)
      : 1;

    const memLedger = actor.renderer?.getMemoryLedger?.() || null;
    const sortCounters = pipeline === 'ftc'
      ? { ...(actor.resident?.stats || {}) }
      : { ...(actor.plySequence?.stats || {}) };

    const totalUploadBytes = frameSamples.reduce((s, f) => s + (f.stepUploadBytes || 0), 0);
    const validFrames = frameSamples.filter(f => f.frameIntervalMs !== null);
    const jank16 = validFrames.filter(f => f.frameIntervalMs > 16.7).length;
    const jank33 = validFrames.filter(f => f.frameIntervalMs > 33.3).length;

    return {
      pipeline,
      scenarioId: scenario.id,
      category: scenario.category,
      mode: scenario.mode,
      stereo: Boolean(scenario.stereo),
      resolution: { width: res.width, height: res.height },
      kDraws,
      injectFault: injectFault || null,
      warmup, effective,
      interrupted: sampleInterrupted(frameSamples, totalWallSec, isModeB ? null : targetDurationMs, pipelineEvents),
      wallDurationSec: +totalWallSec.toFixed(3),
      gpuCapabilityTier: gpuTier,
      gpuTimerStats: { ...this.timerPool.stats, validityRate: +this.timerPool.getValidityRate().toFixed(4) },
      metrics: {
        frameIntervalMs: summarizeSeries(frameSamples.map(f => f.frameIntervalMs)),
        jankOver16msRatio: validFrames.length ? +(jank16 / validFrames.length).toFixed(4) : 0,
        jankOver33msRatio: validFrames.length ? +(jank33 / validFrames.length).toFixed(4) : 0,
        cpuFrameMs: summarizeSeries(frameSamples.map(f => f.cpuFrameMs)),
        cpuUpdateMs: summarizeSeries(frameSamples.map(f => f.cpuUpdateMs)),
        cpuUploadSubmitMs: summarizeSeries(frameSamples.map(f => f.cpuUploadSubmitMs)),
        cpuDrawSubmitMs: summarizeSeries(frameSamples.map(f => f.cpuDrawSubmitMs)),
        gpuRenderPassMs: gpuTier === 'A' ? summarizeSeries(gpuRawMs) : { count: gpuRawMs.length, mean: null, p50: null, p95: null, p99: null, min: null, max: null, unavailableReason: gpuTier === 'B' ? 'timer-query-unavailable-or-low-validity' : 'software-gpu' },
        gpuTotalPassMs: gpuTier === 'A' ? summarizeSeries(gpuTotalPassMs) : null,
        sortWorkerMs: summarizeSeries(sortEvents.map(e => e.sortWorkerMs)),
        orderUploadMs: summarizeSeries(sortEvents.map(e => e.orderUploadMs)),
        applyLatencyMs: summarizeSeries(sortEvents.map(e => e.applyLatencyMs)),
        orderAgeMs: summarizeSeries(frameSamples.map(f => f.orderAgeMs)),
        orderTimeDeltaMs: summarizeSeries(frameSamples.map(f => f.orderTimeDeltaMs)),
        sortAngleDeg: summarizeSeries(frameSamples.map(f => f.sortAngleDeg)),
        uploadBytesPerFrame: frameSamples.length ? Math.round(totalUploadBytes / frameSamples.length) : 0,
        uploadMiBPerSec: +((totalUploadBytes / 1048576) / totalWallSec).toFixed(3),
      },
      workloadGuard: {
        framesMeasured: frameSamples.length,
        drawnFrames: frameSamples.filter(f => f.drawn).length,
        meanSubmittedPoints: summarizeSeries(frameSamples.map(f => f.points)).mean,
        presentedFrameChanges,
        effectiveAnimHz: +(presentedFrameChanges / totalWallSec).toFixed(2),
        unreadyRepeatFrames,
        unreadyRepeatRatio: frameSamples.length ? +(unreadyRepeatFrames / frameSamples.length).toFixed(4) : 0,
        playbackAdvanceRatio,
        sortEventsCount: sortEvents.length,
        sortCounters,
        recoveryEvents,
      },
      memoryLedger: {
        ...(memLedger || {}),
        renderTargetBytes: this.fbo.byteLength,
        poolTopology: actor.plySequence?.poolTopology || null,
      },
      checkpoints,
      // Keep raw 3-layer stream for runs/run-k.json archival.
      streams: {
        frameSamples,
        sortEvents,
        pipelineEvents,
      },
    };
  }

  async runStaticScenario(renderer, instances, scenario, {
    durationScale = 1.0,
    injectFault = null,
    captureCheckpoints = true,
    withHand = false,
    extraMeta = null,
  } = {}) {
    const res = scenario.resolution;
    this.fbo.resize(res.width, res.height);
    this.timerPool.reset();

    // Give each formal paired trial a separate 2 s / 30 frame warmup.
    const warmStart = performance.now();
    let warmFrames = 0;
    const warmPose = scenario.poseAt(0);
    const warmView = lookAt(warmPose.eye, warmPose.target);
    const warmProj = makeProjection(res.width, res.height, res.fov);
    while (warmFrames < (scenario.formal ? 30 : 20) || performance.now() - warmStart < (scenario.formal ? 2000 : 500)) {
      await nextRaf();
      this.fbo.clear(0, 0, 0, 0);
      renderer.draw(warmProj, warmView, instances, null, this.fbo.target());
      warmFrames++;
    }
    this.timerPool.reset();

    const frameSamples = [];
    const sortEvents = [];
    const pipelineEvents = [];
    const isModeB = scenario.mode === 'B';
    const kDraws = Math.max(1, scenario.kDraws || 1);
    const targetDurationMs = (scenario.durationSec || 5.0) * 1000 * durationScale;
    const targetFrames = Math.max(15, Math.round((scenario.measureFrames || 60) * durationScale));

    let reuseHitsCrossFrame = 0;
    let reuseHitsRightEye = 0;
    let totalEyeDraws = 0;
    let sortCount = 0;
    let degenerateDepthCount = 0;

    const startTime = performance.now();
    let prevRaf = startTime;
    let frameIdx = 0;

    while (true) {
      const now = await nextRaf();
      const elapsedMs = now - startTime;
      const elapsedSec = elapsedMs / 1000;
      if (isModeB ? frameIdx >= targetFrames : elapsedMs >= targetDurationMs) break;

      const frameIntervalMs = frameIdx === 0 ? null : now - prevRaf;
      prevRaf = now;
      if (document.visibilityState !== 'visible') {
        pipelineEvents.push({ kind: 'visibility-warning', state: document.visibilityState, at: now });
      }
      const pose = scenario.poseAt(elapsedSec, frameIdx);
      const drawInstances = pose.zeroInstances ? [] : instances;
      const hand = withHand ? makeSyntheticHand(elapsedSec) : null;
      const reveal = injectFault === 'degrade-shader' ? 0.5 : 1;

      const cpuStart = performance.now();
      let frameSortMs = 0;
      let frameOrderUploadMs = 0;
      let framePoseUploadMs = 0;
      let drawn = false;
      let points = 0;
      let reusedCross = false;
      let reusedRight = false;

      this.fbo.clear(0, 0, 0, 0);
      if (scenario.stereo) {
        const { leftView, rightView } = stereoViews(pose.eye, pose.target, res.ipd);
        const proj = makeProjection(res.eyeWidth, res.eyeHeight, res.fov);
        const qStarted = this.timerPool.begin({ frameIdx, scope: 'static-stereo', kDraws: 2 });
        renderer.draw(proj, leftView, drawInstances, hand, this.fbo.target({ x: 0, y: 0, width: res.eyeWidth, height: res.eyeHeight }), reveal);
        const sL = { ...renderer.lastDrawStats };
        renderer.draw(proj, rightView, drawInstances, hand, this.fbo.target({ x: res.eyeWidth, y: 0, width: res.eyeWidth, height: res.eyeHeight }), reveal);
        const sR = { ...renderer.lastDrawStats };
        if (qStarted) this.timerPool.end();

        drawn = sL.drawn || sR.drawn;
        points = sL.points;
        frameSortMs = sL.sortMs + sR.sortMs;
        frameOrderUploadMs = sL.orderUploadMs + sR.orderUploadMs;
        framePoseUploadMs = sL.poseUploadMs + sR.poseUploadMs;
        reusedCross = sL.reusedSort;
        reusedRight = sR.reusedSort;
        if (sL.reusedSort) reuseHitsCrossFrame++;
        if (sR.reusedSort) reuseHitsRightEye++;
        totalEyeDraws += 2;
        if (!sL.reusedSort && sL.drawn) {
          sortCount++;
          sortEvents.push({ kind: 'sort', pipeline: 'static', eye: 'left', sortWorkerMs: sL.sortMs, orderUploadMs: sL.orderUploadMs, applyLatencyMs: 0, active: sL.points, at: now });
        }
        if (!sR.reusedSort && sR.drawn) {
          sortCount++;
          sortEvents.push({ kind: 'sort', pipeline: 'static', eye: 'right', sortWorkerMs: sR.sortMs, orderUploadMs: sR.orderUploadMs, applyLatencyMs: 0, active: sR.points, at: now });
        }
        if (sL.degenerateDepth || sR.degenerateDepth) degenerateDepthCount++;
      } else {
        const view = applyRoll(lookAt(pose.eye, pose.target), pose.roll || 0);
        const proj = makeProjection(res.width, res.height, res.fov);
        const qStarted = this.timerPool.begin({ frameIdx, scope: isModeB ? `static-mode-b-k${kDraws}` : 'static-mono', kDraws });
        for (let k = 0; k < kDraws; k++) {
          renderer.draw(proj, view, drawInstances, hand, this.fbo.target(), reveal);
          const s = renderer.lastDrawStats;
          if (k === 0) {
            drawn = s.drawn;
            points = s.points;
            reusedCross = s.reusedSort;
            if (s.reusedSort) reuseHitsCrossFrame++;
            if (!s.reusedSort && s.drawn) {
              sortCount++;
              sortEvents.push({ kind: 'sort', pipeline: 'static', sortWorkerMs: s.sortMs, orderUploadMs: s.orderUploadMs, applyLatencyMs: 0, active: s.points, failReason: s.reuseFailReason, at: now });
            }
            if (s.degenerateDepth) degenerateDepthCount++;
          }
          frameSortMs += s.sortMs;
          frameOrderUploadMs += s.orderUploadMs;
          framePoseUploadMs += s.poseUploadMs;
          totalEyeDraws++;
        }
        if (qStarted) this.timerPool.end();
      }
      const cpuFrameMs = performance.now() - cpuStart;
      this.timerPool.poll();

      frameSamples.push({
        i: frameIdx,
        tMs: +elapsedMs.toFixed(2),
        subPhase: pose.subPhase || null,
        frameIntervalMs: frameIntervalMs !== null ? +frameIntervalMs.toFixed(3) : null,
        cpuFrameMs: +cpuFrameMs.toFixed(3),
        cpuUpdateMs: 0,
        cpuUploadSubmitMs: +(frameOrderUploadMs + framePoseUploadMs).toFixed(3),
        cpuDrawSubmitMs: +Math.max(0, cpuFrameMs - frameSortMs - frameOrderUploadMs - framePoseUploadMs).toFixed(3),
        sortMs: +frameSortMs.toFixed(3),
        drawn,
        points,
        reusedCross,
        reusedRight,
      });
      frameIdx++;
    }

    const totalWallSec = Math.max(0.001, (performance.now() - startTime) / 1000);
    await this.timerPool.drain(300);

    const gpuRawMs = this.timerPool.samples.map(s => s.ms / Math.max(1, s.meta?.kDraws || 1));
    const gpuTier = this.timerPool.classifyTier(this.gpuInfo);

    const checkpoints = [];
    if (captureCheckpoints && scenario.checkpoints?.length) {
      for (const cp of scenario.checkpoints) {
        checkpoints.push(await this.settleStaticCheckpoint(renderer, instances, cp, {
          withHand,
          stereo: scenario.stereo,
          resolution: res,
          injectFault,
        }));
      }
    }

    const validFrames = frameSamples.filter(f => f.frameIntervalMs !== null);
    const jank16 = validFrames.filter(f => f.frameIntervalMs > 16.7).length;
    const jank33 = validFrames.filter(f => f.frameIntervalMs > 33.3).length;
    const memLedger = renderer.getMemoryLedger();

    return {
      pipeline: 'static',
      scenarioId: scenario.id,
      category: scenario.category,
      mode: scenario.mode,
      stereo: Boolean(scenario.stereo),
      resolution: { width: res.width, height: res.height },
      kDraws,
      withHand,
      extraMeta,
      injectFault: injectFault || null,
      effective: { shHalf: renderer.halfFloat, mip: renderer.antialiasedOverride ?? instances.some(i => i.asset.gaussians.antialiased) },
      interrupted: sampleInterrupted(frameSamples, totalWallSec, isModeB ? null : targetDurationMs, pipelineEvents),
      warmup: { warmupMs: +(startTime - warmStart).toFixed(2), warmupFrames: warmFrames, converged: true },
      wallDurationSec: +totalWallSec.toFixed(3),
      gpuCapabilityTier: gpuTier,
      gpuTimerStats: { ...this.timerPool.stats, validityRate: +this.timerPool.getValidityRate().toFixed(4) },
      metrics: {
        frameIntervalMs: summarizeSeries(frameSamples.map(f => f.frameIntervalMs)),
        jankOver16msRatio: validFrames.length ? +(jank16 / validFrames.length).toFixed(4) : 0,
        jankOver33msRatio: validFrames.length ? +(jank33 / validFrames.length).toFixed(4) : 0,
        cpuFrameMs: summarizeSeries(frameSamples.map(f => f.cpuFrameMs)),
        cpuUploadSubmitMs: summarizeSeries(frameSamples.map(f => f.cpuUploadSubmitMs)),
        cpuDrawSubmitMs: summarizeSeries(frameSamples.map(f => f.cpuDrawSubmitMs)),
        gpuRenderPassMs: gpuTier === 'A' ? summarizeSeries(gpuRawMs) : { count: gpuRawMs.length, mean: null, p50: null, p95: null, p99: null, min: null, max: null, unavailableReason: gpuTier === 'B' ? 'timer-query-unavailable-or-low-validity' : 'software-gpu' },
        sortWorkerMs: summarizeSeries(sortEvents.map(e => e.sortWorkerMs)),
        orderUploadMs: summarizeSeries(sortEvents.map(e => e.orderUploadMs)),
        reuseSortCrossFrameRate: frameSamples.length ? +(reuseHitsCrossFrame / frameSamples.length).toFixed(4) : 0,
        reuseSortRightEyeRate: scenario.stereo && frameSamples.length ? +(reuseHitsRightEye / frameSamples.length).toFixed(4) : null,
      },
      workloadGuard: {
        framesMeasured: frameSamples.length,
        drawnFrames: frameSamples.filter(f => f.drawn).length,
        meanSubmittedPoints: summarizeSeries(frameSamples.map(f => f.points)).mean,
        sortEventsCount: sortCount,
        totalEyeDraws,
        degenerateDepthCount,
        instanceCount: instances.length,
        uniqueAssetCount: memLedger.uniqueAssetCount,
      },
      memoryLedger: {
        ...memLedger,
        renderTargetBytes: this.fbo.byteLength,
      },
      checkpoints,
      streams: {
        frameSamples,
        sortEvents,
        pipelineEvents,
      },
    };
  }

  async runSuite(options = {}) {
    const {
      tier = 'standard',
      pipelines = ['ftc', 'gsseq-v2', 'gsseq-v1', 'static'],
      scenarioFilter = null,
      durationScale = 1.0,
      seed = 42,
      cold = false,
      gsseqRegime = 'streaming', // 'streaming' | 'resident'
      injectFault = null,
      captureCheckpoints = true,
      allowSoftwareGpu = false,
    } = options;

    const env = probeEnvironment(this.gl);
    const features = profile(options.features);
    if (!allowSoftwareGpu && env.gpu.isSoftware) {
      throw new Error(`Software WebGL detected (${env.gpu.renderer}). Pass allowSoftwareGpu=true only for diagnostics.`);
    }

    const manifest = await loadBenchManifest();
    const assetById = new Map(manifest.assets.map(a => [a.id, a]));
    const selected = selectScenarios({ tier, pipelines, scenarioFilter, isMobile: env.isMobile });
    if (options.trial?.pairs === 5) for (const sc of selected) sc.formal = true;
    const canaryDef = selected.find(s => s.id === 'canary-anchor');
    const regularScenarios = seededShuffle(selected.filter(s => s.id !== 'canary-anchor'), seed);

    const results = [];
    const coldStarts = [];
    const containerChecks = [];

    for (const pipeline of pipelines) {
      const pipeScenarios = regularScenarios.filter(s => s.pipelines.includes(pipeline));
      if (!pipeScenarios.length) continue;

      this.log(`[${pipeline}] Loading benchmark asset(s)...`);
      if (cold) await clearBrowserAssetCaches();

      if (pipeline === 'static') {
        const humanEntry = assetById.get('static-human-100k');
        if (!humanEntry?.exists) {
          for (const sc of pipeScenarios) results.push({ pipeline, scenarioId: sc.id, skipped: 'asset-missing' });
          continue;
        }
        const smallIds = ['static-jake', 'static-kunkun', 'static-shiba', 'static-squirtle', 'static-yes-hand'];
        const tCold0 = performance.now();
        const humanLoaded = await loadStaticPlyAsset(humanEntry, { cold, plyFast: features.plyFast, alignFixture: !!options.alignFixture, pruneFloaters: features.pruneFloaters });
        const smallLoaded = [];
        for (const id of smallIds) {
          const entry = assetById.get(id);
          if (entry?.exists) smallLoaded.push(await loadStaticPlyAsset(entry, { cold, plyFast: features.plyFast, pruneFloaters: features.pruneFloaters }));
        }
        const renderer = new ObjectRenderer(this.gl, features);
        const tAdd0 = performance.now();
        renderer.addAll([humanLoaded.asset, ...smallLoaded.map(s => s.asset)]);
        const addAllMs = performance.now() - tAdd0;
        const baseInstances = [
          { asset: humanLoaded.asset, body: makeStaticBody(0, 0, 0, 0), sizeScale: 1 },
        ];
        // First non-empty draw timing.
        const proj0 = makeProjection(1080, 1920, 48);
        const view0 = lookAt([0, 1.05, 2.35], [0, 0.88, 0]);
        this.fbo.resize(1080, 1920);
        this.fbo.clear(0, 0, 0, 0);
        renderer.draw(proj0, view0, baseInstances, null, this.fbo.target());
        const ttfrMs = performance.now() - tCold0;
        coldStarts.push({
          pipeline: 'static',
          assetId: humanEntry.id,
          etag: humanLoaded.etag,
          cold,
          fetchMs: +humanLoaded.fetchMs.toFixed(2),
          plyReader: humanLoaded.plyReader,
          parseMs: +humanLoaded.parseMs.toFixed(2),
          addAllMs: +addAllMs.toFixed(2),
          syncGetErrorMs: +renderer.lastAddAllGetErrorMs.toFixed(2),
          ttfrMs: +ttfrMs.toFixed(2),
          points: humanLoaded.points,
          memoryLedger: renderer.getMemoryLedger(),
        });

        try {
          if (canaryDef) {
            this.log(`[static] canary-start`);
            const c0 = await this.runStaticScenario(renderer, baseInstances, canaryDef, { durationScale: 1, captureCheckpoints: false });
            c0.scenarioId = 'canary-start';
            results.push(c0);
          }

          for (const sc of pipeScenarios) {
            if (sc.skippedMobile) {
              results.push({ pipeline: 'static', scenarioId: sc.id, skipped: 'mobile-oom-guard' });
              continue;
            }
            this.log(`[static] ${sc.id}`);
            if (sc.id === 'stress-scale-instances') {
              for (const mult of sc.instanceMultipliers) {
                const insts = [];
                for (let m = 0; m < mult; m++) {
                  insts.push({ asset: humanLoaded.asset, body: makeStaticBody((m - (mult - 1) * 0.5) * 0.85, 0, 0, 0), sizeScale: 1 });
                }
                for (let k = 0; k < smallLoaded.length; k++) {
                  insts.push({ asset: smallLoaded[k].asset, body: makeStaticBody((k - 2) * 0.45, 0, 0.75, 0), sizeScale: 0.35 });
                }
                const r = await this.runStaticScenario(renderer, insts, sc, { durationScale, injectFault, captureCheckpoints: false, extraMeta: { multiplier: mult } });
                r.scenarioId = `${sc.id}-${mult}x`;
                results.push(r);
              }
            } else if (sc.id === 'stress-scale-assets') {
              const distRenderer = new ObjectRenderer(this.gl, features);
              const distinctAssets = [humanLoaded.asset];
              for (let c = 1; c < sc.distinctAssetCopies; c++) {
                const loadedCopy = await loadStaticPlyAsset(humanEntry, { cold: false, cloneIndex: c, plyFast: features.plyFast, pruneFloaters: features.pruneFloaters });
                distinctAssets.push(loadedCopy.asset);
              }
              const addTimes = [];
              for (const a of distinctAssets) {
                const tA = performance.now();
                distRenderer.add(a);
                addTimes.push(+(performance.now() - tA).toFixed(2));
              }
              const insts = distinctAssets.map((a, idx) => ({ asset: a, body: makeStaticBody((idx - 1) * 0.85, 0, 0, 0), sizeScale: 1 }));
              const r = await this.runStaticScenario(distRenderer, insts, sc, { durationScale, injectFault, captureCheckpoints: false, extraMeta: { incrementalAddMs: addTimes } });
              distRenderer.dispose();
              results.push(r);
            } else if (sc.id === 'stress-resolution-sweep') {
              for (const sweepRes of sc.sweepResolutions) {
                const r = await this.runStaticScenario(renderer, baseInstances, { ...sc, resolution: sweepRes }, { durationScale, injectFault, captureCheckpoints: false, extraMeta: { sweepLabel: sweepRes.label } });
                r.scenarioId = `${sc.id}-${sweepRes.label}`;
                results.push(r);
              }
            } else {
              const r = await this.runStaticScenario(renderer, baseInstances, sc, { durationScale, injectFault, captureCheckpoints });
              results.push(r);
              if (sc.id === 'core-stereo') {
                const rHand = await this.runStaticScenario(renderer, baseInstances, sc, { durationScale: sc.formal ? durationScale : durationScale * 0.5, injectFault, captureCheckpoints, withHand: true });
                rHand.scenarioId = 'core-stereo-with-hand';
                results.push(rHand);
              }
            }
          }

          if (canaryDef) {
            this.log(`[static] canary-end`);
            const c1 = await this.runStaticScenario(renderer, baseInstances, canaryDef, { durationScale: 1, captureCheckpoints: false });
            c1.scenarioId = 'canary-end';
            results.push(c1);
          }
        } finally {
          renderer.dispose();
        }
        continue;
      }

      // Dynamic actor pipelines: FTC and GSSEQ v1–v4
      let actor = null;
      let mixedStatic = null;
      try {
        const tCold0 = performance.now();
        let assetEntry = null;
        let fetchMs = 0;
        let loadExtra = {};

        if (pipeline === 'ftc') {
          assetEntry = assetById.get(tier === 'full' ? 'ftc-id01' : 'ftc-id01');
          const src = await loadFtcBenchSource(assetEntry, { cold });
          fetchMs = src.fetchMs;
          actor = new ActorPlayer(this.gl, () => {}, 'high', null, features);
          const tLoad0 = performance.now();
          await actor.load(src.content, createFtcDirectSource(src.config, src.buffer));
          if (!actor.metrics.ready || actor.metrics.error) {
            throw new Error(`FTC load failed: ${actor.metrics.error || 'not ready'}`);
          }
          loadExtra = { shHalf: features.shHalf && env.float16Array && actor.resident.entries.some(e => e.live.shCoeffs > 0), decodeAndUploadMs: +(performance.now() - tLoad0).toFixed(2), bytes: src.bytes, etag: src.etag };
        } else {
          assetEntry = assetById.get(pipeline + '-latin');
          if (!assetEntry?.exists) {
            this.log(`[${pipeline}] Skipped: asset missing (${assetEntry?.path})`);
            for (const sc of pipeScenarios) {
              results.push({ pipeline, scenarioId: sc.id, skipped: 'asset-missing' });
            }
            continue;
          }
          // Run lightweight container header verification once per gsseq asset.
          containerChecks.push({ pipeline, assetId: assetEntry.id, ...(await verifyGsseqContainerHeader(assetEntry)) });

          const maxFrames = env.isMobile
            ? (assetEntry.mobileFrames || 6)
            : (tier === 'full' && pipeline !== 'gsseq-v4' ? assetEntry.frames : (assetEntry.standardFrames || assetEntry.frames));
          const controlledMaxSlots = gsseqRegime === 'streaming' ? (assetEntry.controlledMaxSlots || null) : null;
          const seqSrc = await loadGsseqRangeSequence(assetEntry, { maxFrames, controlledMaxSlots, cold });
          fetchMs = seqSrc.networkSliceMs;
          actor = new ActorPlayer(this.gl, () => {}, 'high', null, features);
          const tLoad0 = performance.now();
          await actor.load(seqSrc.content);
          if (!actor.metrics.ready || actor.metrics.error || !actor.plySequence) {
            throw new Error(`${pipeline} load failed: ${actor.metrics.error || 'plySequence unavailable'}`);
          }
          loadExtra = {
            decodeAndUploadMs: +(performance.now() - tLoad0).toFixed(2),
            selectedFrames: seqSrc.selectedFrames,
            totalFramesAvailable: seqSrc.totalFramesAvailable,
            payloadBytes: seqSrc.payloadBytes,
            controlledMaxSlots: seqSrc.controlledMaxSlots,
            regime: gsseqRegime,
            etag: seqSrc.etag,
          };
        }

        // Measure first non-empty draw TTFR.
        const proj0 = makeProjection(1080, 1920, 48);
        const view0 = lookAt([0, 1.05, 2.35], [0, 0.88, 0]);
        this.fbo.resize(1080, 1920);
        this.fbo.clear(0, 0, 0, 0);
        const f0 = actor.prepareFrame(view0, ANCHOR_ORIGIN, ACTOR_HEIGHT, 0, performance.now());
        if (f0) actor.drawView(proj0, view0, f0, this.fbo.target());
        const ttfrMs = performance.now() - tCold0;

        coldStarts.push({
          pipeline,
          assetId: assetEntry.id,
          cold,
          fetchMs: +fetchMs.toFixed(2),
          ttfrMs: +ttfrMs.toFixed(2),
          syncGetErrorMs: +(actor.renderer?.lastUploadStats?.syncGetErrorMs ?? 0).toFixed(2),
          ...loadExtra,
          memoryLedger: actor.renderer?.getMemoryLedger?.() || null,
          poolTopology: actor.plySequence?.poolTopology || null,
        });

        if (canaryDef) {
          this.log(`[${pipeline}] canary-start`);
          const c0 = await this.runActorScenario(actor, pipeline, canaryDef, { durationScale: 1, captureCheckpoints: false });
          c0.scenarioId = 'canary-start';
          results.push(c0);
        }

        for (const sc of pipeScenarios) {
          if (sc.skippedMobile) {
            results.push({ pipeline, scenarioId: sc.id, skipped: 'mobile-oom-guard' });
            continue;
          }
          this.log(`[${pipeline}] ${sc.id}`);
          if (sc.mixedStaticObjects && !mixedStatic) {
            const smallIds = ['static-jake', 'static-kunkun', 'static-shiba', 'static-squirtle', 'static-yes-hand'];
            const loaded = [];
            for (const id of smallIds) {
              const e = assetById.get(id);
              if (e?.exists) loaded.push(await loadStaticPlyAsset(e, { cold: false, plyFast: features.plyFast, pruneFloaters: features.pruneFloaters }));
            }
            const sr = new ObjectRenderer(this.gl, features);
            sr.addAll(loaded.map(x => x.asset));
            const insts = loaded.map((x, idx) => ({ asset: x.asset, body: makeStaticBody((idx - 2) * 0.45, 0, 0.65, 0), sizeScale: 0.35 }));
            mixedStatic = { renderer: sr, instances: insts };
          }

          if (sc.id === 'stress-resolution-sweep') {
            for (const sweepRes of sc.sweepResolutions) {
              const r = await this.runActorScenario(actor, pipeline, { ...sc, resolution: sweepRes }, { durationScale, injectFault, captureCheckpoints: false });
              r.scenarioId = `${sc.id}-${sweepRes.label}`;
              results.push(r);
            }
          } else {
            const r = await this.runActorScenario(actor, pipeline, sc, {
              durationScale,
              injectFault,
              captureCheckpoints,
              mixedStatic: sc.mixedStaticObjects ? mixedStatic : null,
            });
            results.push(r);
          }
        }

        if (canaryDef) {
          this.log(`[${pipeline}] canary-end`);
          const c1 = await this.runActorScenario(actor, pipeline, canaryDef, { durationScale: 1, captureCheckpoints: false });
          c1.scenarioId = 'canary-end';
          results.push(c1);
        }
      } finally {
        if (mixedStatic) {
          mixedStatic.renderer.dispose();
          mixedStatic = null;
        }
        if (actor) {
          actor.dispose();
          actor = null;
        }
        // Brief pause between pipelines to let GPU/GC settle.
        await sleep(150);
      }
    }

    return {
      schemaVersion: 2,
      createdAt: new Date().toISOString(),
      environment: env,
      features,
      trial: options.trial ?? null,
      options: { tier, pipelines, scenarioFilter, durationScale, seed, cold, gsseqRegime, injectFault, alignFixture: !!options.alignFixture },
      coldStarts,
      containerChecks,
      results,
      glErrors: [...this.glErrors],
    };
  }

  dispose() {
    this.timerPool.dispose();
    this.fbo.dispose();
  }
}

export { uploadBenchReportToServer } from './report.js';

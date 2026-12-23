// Opt-in bidirectional Gaussian count sweep for PICO XR performance curves.
// Loaded only when ?stressSweep=1 is present in premiere.html.
import {multiply,translated} from '../../spatial/math.js';

export const DEFAULT_TIERS = [50000, 100000, 150000, 200000, 300000, 400000, 500000];
export const FRAMES_PER_TIER = 3;
export const DEFAULT_FPS = 25;

function formatEta(sec) {
  const s = Math.max(0, Math.round(sec / 5) * 5);
  const m = Math.floor(s / 60);
  const r = s % 60;
  return m > 0 ? `${m} 分 ${String(r).padStart(2, '0')} 秒` : `${r} 秒`;
}

function formatPoints(pts) {
  if (pts === 0) return '空载基线（0 点）';
  return pts >= 1000 ? `${Math.round(pts / 1000)}k 点` : `${pts} 点`;
}

function quantile(sorted, q) {
  if (!sorted.length) return null;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * q) - 1));
  return sorted[idx];
}

function round2(v) {
  return Number.isFinite(v) ? Math.round(v * 100) / 100 : null;
}

export function buildSweepSchedule({
  tiers = DEFAULT_TIERS,
  framesPerTier = FRAMES_PER_TIER,
  warmupSec = 2.0,
  stepSec = 3.0,
  settleSec = 0.6,
  maxWaitSec = 20.0,
  bidirectional = false,
} = {}) {
  const tierStart = new Map();
  tiers.forEach((pts, idx) => tierStart.set(pts, idx * framesPerTier));

  const warmupPts = tiers.includes(100000) ? 100000 : tiers[0];
  const steps = [
    {
      index: 0,
      phase: 'warmup',
      points: warmupPts,
      startFrame: tierStart.get(warmupPts),
      frameCount: framesPerTier,
      measureSec: warmupSec,
      settleSec: 0.6,
      maxWaitSec,
      measured: false,
    },
  ];

  const ascend = [0, ...tiers];
  const descend = bidirectional ? [...tiers.slice(0, -1).reverse(), 0] : [0];
  let idx = 1;
  for (const [phase, list] of [['ascend', ascend], ['descend', descend]]) {
    for (const points of list) {
      steps.push({
        index: idx++,
        phase,
        points,
        startFrame: points > 0 ? tierStart.get(points) : 0,
        frameCount: points > 0 ? framesPerTier : 0,
        measureSec: stepSec,
        settleSec,
        maxWaitSec,
        measured: true,
      });
    }
  }
  return steps;
}

class StepAccumulator {
  constructor(step, nowMs, baseHold, baseErrors) {
    this.step = step;
    this.enteredMs = nowMs;
    this.matchedMs = null;
    this.measureStartMs = null;
    this.prevTime = null;
    this.baseHold = baseHold;
    this.baseErrors = baseErrors;
    this.lastHold = baseHold;
    this.lastErrors = baseErrors;
    this.dts = [];
    this.sorts = [];
    this.drawnPts = [];
    this.peakTracked = 0;
    this.peakActor = 0;
    this.peakStage = 0;
    this.thermalLock = false;
    this.refreshHz = null;
    this.timedOut = false;
    this.mismatchFrames = 0;
  }

  summary(nowMs) {
    const dts = this.dts.slice().sort((a, b) => a - b);
    const sorts = this.sorts.slice().sort((a, b) => a - b);
    const pts = this.drawnPts.slice().sort((a, b) => a - b);
    const totalDt = dts.reduce((s, x) => s + x, 0);
    return {
      index: this.step.index,
      phase: this.step.phase,
      measured: this.step.measured,
      targetPoints: this.step.points,
      actualPointsMed: pts.length ? quantile(pts, 0.5) : 0,
      frames: dts.length,
      meanHz: totalDt > 0 ? round2((1000 * dts.length) / totalDt) : null,
      p50Ms: round2(quantile(dts, 0.5)),
      p95Ms: round2(quantile(dts, 0.95)),
      p99Ms: round2(quantile(dts, 0.99)),
      maxMs: dts.length ? round2(dts[dts.length - 1]) : null,
      over13_89: dts.filter(x => x > 13.89).length,
      over22_22: dts.filter(x => x > 22.22).length,
      over27_78: dts.filter(x => x > 27.78).length,
      sortSamples: sorts.length,
      sortMedMs: round2(quantile(sorts, 0.5)),
      sortP95Ms: round2(quantile(sorts, 0.95)),
      peakTrackedMiB: round2(this.peakTracked / 1048576),
      peakActorMiB: round2(this.peakActor / 1048576),
      peakStageMiB: round2(this.peakStage / 1048576),
      thermalLock: this.thermalLock,
      holdFramesDelta: Math.max(0, this.lastHold - this.baseHold),
      errorsDelta: Math.max(0, this.lastErrors - this.baseErrors),
      refreshHz: this.refreshHz,
      waitMs: this.matchedMs != null ? Math.round(this.matchedMs - this.enteredMs) : null,
      durationMs: Math.round(nowMs - this.enteredMs),
      timedOut: this.timedOut,
      mismatchFrames: this.mismatchFrames,
    };
  }
}

export class StressSweepController {
  constructor({
    tiers = DEFAULT_TIERS,
    framesPerTier = FRAMES_PER_TIER,
    fps = DEFAULT_FPS,
    warmupSec = 2.0,
    stepSec = 3.0,
    settleSec = 0.6,
    maxWaitSec = 20.0,
    bidirectional = false,
    finishHoldSec = 0,
    sceneKind = 'steppe-horizon',
    shLabel = 'SH0',
    requireStereo = true,
    onStepComplete = null,
    onComplete = null,
  } = {}) {
    this.fps = fps;
    this.finishHoldSec = finishHoldSec;
    this.sceneKind = sceneKind;
    this.shLabel = shLabel;
    this.requireStereo = requireStereo;
    this.onStepComplete = onStepComplete;
    this.onComplete = onComplete;
    this.schedule = buildSweepSchedule({ tiers, framesPerTier, warmupSec, stepSec, settleSec, maxWaitSec, bidirectional });
    this.cursor = 0;
    this.active = null;
    this.results = [];
    this.finishingAt = null;
    this.done = false;
    this.startedAt = null;
  }

  get currentStep() {
    return this.cursor < this.schedule.length ? this.schedule[this.cursor] : null;
  }

  estimateRemainingSec(measuring) {
    let sec = 0;
    for (let i = this.cursor; i < this.schedule.length; i++) {
      const s = this.schedule[i];
      if (i === this.cursor && measuring) sec += s.measureSec;
      else sec += s.measureSec + s.settleSec + 0.6;
    }
    return sec + this.finishHoldSec;
  }

  buildHudState(ready) {
    const total = this.schedule.length;
    const tag = `${this.sceneKind === 'empty' ? '空场景' : '舞台'} · ${this.shLabel}`;
    if (this.done || this.finishingAt != null) {
      return {
        hudKey: 'stress-done',
        tone: 'done',
        badge: `压测完成 · ${total} / ${total} 阶 · ${tag}`,
        title: '压测已全部完成，即将自动退场',
        detail: '数据正在自动上传至电脑，退场后可返回实验台测下一组',
        progress: 1,
      };
    }
    if (!ready || !this.active) {
      return {
        hudKey: 'stress-prep',
        tone: 'prep',
        badge: `PICO 自动压测 · ${tag}`,
        title: '压测准备中 · 请保持佩戴',
        detail: `等待场景与序列就绪，就绪后自动开始（共 ${total} 阶）`,
        progress: 0,
      };
    }
    const step = this.active.step;
    const idx = step.index;
    const measuring = this.active.measureStartMs != null;
    const eta = formatEta(this.estimateRemainingSec(measuring));
    const last = this.results.length ? this.results[this.results.length - 1] : null;
    const lastHz = last?.meanHz != null ? ` · 上阶 ${last.meanHz.toFixed(1)} Hz` : '';
    const progress = (idx + (measuring ? 0.5 : 0.1)) / total;
    if (step.phase === 'warmup') {
      return {
        hudKey: `s-0-${measuring ? 'meas' : 'wait'}`,
        tone: 'warmup',
        badge: `压测已开始 · 第 1 / ${total} 阶 · 预热（不计分）· ${tag}`,
        title: measuring ? `预热中 · ${formatPoints(step.points)}` : `切档预热 → ${formatPoints(step.points)}`,
        detail: measuring
          ? `预热约 ${step.measureSec} 秒后自动进入正式扫频 · 预计总剩余 ${eta}`
          : `正在载入测试点云并等待稳定 · 预计总剩余 ${eta}`,
        progress,
      };
    }
    const dir = step.phase === 'ascend' ? '上行加压' : (step.points === 0 ? '末尾热校验' : '下行验证');
    const zeroHint = step.points === 0 ? ' · 黑屏属正常空载' : '';
    return {
      hudKey: `s-${idx}-${measuring ? 'meas' : 'wait'}`,
      tone: measuring ? 'measure' : 'wait',
      badge: `压测进行中 · 第 ${idx + 1} / ${total} 阶 · ${dir} · ${tag}`,
      title: measuring ? (step.points === 0 ? '空载基线 · 0 点（请勿退出）' : formatPoints(step.points)) : `切档 → ${formatPoints(step.points)}`,
      detail: measuring
        ? `正式采集中（${step.measureSec}s）${lastHz} · 剩余约 ${eta}${zeroHint}`
        : `正在切换点云并等待稳定${lastHz} · 剩余约 ${eta}`,
      progress,
    };
  }

  attachHud(output, frame, ready) {
    if (!output || output.state?.arrival || output.focusPanel) return;
    const stressHud = this.buildHudState(ready);
    output.state = { ...(output.state || {}), hudKey: stressHud.hudKey, stressHud };
    if (frame?.viewerMatrix) {
      output.panel = multiply(frame.viewerMatrix, translated(0, 0.34, -1.75));
      output.panelSize = [0.96, 0.75];
      output.panelOpacity = 0.96;
    }
  }

  applyOutput(output, scene, nowMs, frame = null) {
    if (!output || this.done) return output;
    if (this.finishingAt != null) {
      output.motions = [];
      this.attachHud(output, frame, true);
      if ((nowMs - this.finishingAt) / 1000 >= this.finishHoldSec) {
        this.done = true;
        this.onComplete?.(this.report());
      }
      return output;
    }
    if (output.state?.arrival || scene?.stageStatus !== 'ready' || !scene?.canPerform) {
      this.attachHud(output, frame, false);
      return output;
    }

    // Keep the stage clock inside steady main-show playback (never intro, freeze, or dissolve).
    const d = scene.director;
    if (d?.clock) {
      if (scene.standby) {
        scene.standby = false;
        d.playing = true;
      }
      const line = d.clock.line;
      const minT = (line?.awakenAtSec ?? 6) + 1.0;
      const maxT = Math.max(minT + 4.0, (line?.freezeAtSec ?? 16) - 1.0);
      if (d.clock.time < minT || d.clock.time >= maxT) {
        d.clock.seek(minT);
        d.playing = true;
      }
    }

    const step = this.currentStep;
    if (!step) return output;

    if (!this.active) {
      this.startedAt ??= nowMs;
      this.active = new StepAccumulator(step, nowMs, 0, 0);
    }

    if (step.points === 0) {
      output.motions = [];
    } else {
      const elapsedSec = Math.max(0, (nowMs - this.active.enteredMs) / 1000);
      const cyc = Math.max(1, step.frameCount * 2 - 2);
      const p = (elapsedSec * this.fps) % cyc;
      const localFrame = step.frameCount <= 1 ? 0 : (p < step.frameCount ? p : cyc - p);
      output.actorTime = (step.startFrame + Math.min(step.frameCount - 0.05, localFrame)) / this.fps;
      output.entryOpacity = 1;
      if (output.stageState) {
        output.stageState = Object.freeze({ ...output.stageState, reveal: 1, house: 1 });
      }
    }

    output.stressStep = {
      index: step.index,
      total: this.schedule.length,
      phase: step.phase,
      points: step.points,
      measuring: this.active.measureStartMs != null,
    };
    this.attachHud(output, frame, true);
    return output;
  }

  sample(timeMs, views, scene, renderer, focused = true, sessionDiag = null) {
    if (this.done || !this.active) return;
    if (!focused || (this.requireStereo && views !== 2) || (!this.requireStereo && views < 1)) {
      this.active.prevTime = null;
      return;
    }

    const acc = this.active;
    const step = acc.step;
    const diag = renderer?.diagnosticsSnapshot?.();
    const mot = diag?.motions?.[0];
    const draw = renderer?.motionFrames?.[0]?.actor?.renderer?.lastDrawStats;
    const hold = mot?.stats?.holdFrames ?? 0;
    const errs = sessionDiag?.errors?.length ?? 0;

    if (acc.matchedMs === null && acc.dts.length === 0) {
      acc.baseHold = hold;
      acc.baseErrors = errs;
    }
    acc.lastHold = hold;
    acc.lastErrors = errs;

    const drawnPoints = step.points === 0 ? 0 : (draw?.drawn ? (draw.points ?? 0) : -1);
    const tierMatched = step.points === 0 ? true : drawnPoints === step.points;
    const waitedSec = (timeMs - acc.enteredMs) / 1000;

    if (acc.matchedMs === null) {
      if (tierMatched) {
        acc.matchedMs = timeMs;
      } else if (waitedSec >= step.maxWaitSec) {
        acc.timedOut = true;
        acc.matchedMs = timeMs;
      } else {
        acc.prevTime = null;
        return;
      }
    }

    if (acc.measureStartMs === null) {
      if (!tierMatched && !acc.timedOut) {
        acc.matchedMs = null;
        acc.prevTime = null;
        return;
      }
      if ((timeMs - acc.matchedMs) / 1000 < step.settleSec) {
        acc.prevTime = timeMs;
        return;
      }
      acc.measureStartMs = timeMs;
      acc.prevTime = timeMs;
      acc.baseHold = hold;
      acc.baseErrors = errs;
      return;
    }

    if (!tierMatched) acc.mismatchFrames++;
    if (acc.prevTime != null) {
      const dt = timeMs - acc.prevTime;
      if (dt > 0 && dt < 5000 && (tierMatched || acc.timedOut)) acc.dts.push(dt);
    }
    acc.prevTime = timeMs;

    if (step.points > 0 && draw?.drawn && Number.isFinite(draw.points)) {
      acc.drawnPts.push(draw.points);
    }
    if (step.points > 0 && Number.isFinite(mot?.sortMs) && mot.sortMs > 0) {
      acc.sorts.push(mot.sortMs);
    }
    if (diag?.ledger) {
      acc.peakTracked = Math.max(acc.peakTracked, diag.ledger.trackedBytes || 0);
      acc.peakActor = Math.max(acc.peakActor, diag.ledger.actorBytes || 0);
      acc.peakStage = Math.max(acc.peakStage, diag.ledger.stageBytes || 0);
    }
    if (diag?.adaptive?.thermalLock) acc.thermalLock = true;
    if (sessionDiag?.refreshHz) acc.refreshHz = sessionDiag.refreshHz;

    if ((timeMs - acc.measureStartMs) / 1000 >= step.measureSec) {
      const result = acc.summary(timeMs);
      this.results.push(result);
      this.onStepComplete?.(result, this.report());
      this.cursor++;
      if (this.cursor >= this.schedule.length) {
        this.active = null;
        if (this.finishHoldSec > 0) {
          this.finishingAt = timeMs;
        } else {
          this.done = true;
          this.onComplete?.(this.report());
        }
      } else {
        this.active = new StepAccumulator(this.schedule[this.cursor], timeMs, hold, errs);
      }
    }
  }

  report() {
    return {
      schemaVersion: 1,
      sceneKind: this.sceneKind,
      shLabel: this.shLabel,
      fps: this.fps,
      totalSteps: this.schedule.length,
      completedSteps: this.results.length,
      done: this.done,
      steps: this.results.slice(),
    };
  }
}

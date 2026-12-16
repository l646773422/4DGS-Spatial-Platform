// Loaded only by /ar/xr/?bench=1. No pose, room geometry, joint data or
// pixel readbacks are needed to measure the application's delivery cadence.
import { deviceName, openBenchRun, saveBenchFile } from './report.js';
import { features, overrides, queryProfile } from './features.js';

const columns = ['frame', 'elapsedMs', 'intervalMs', 'visibility', 'tracking', 'views',
  'phase', 'turning', 'refreshHz', 'environment', 'reveal', 'actors', 'actorFrame',
  'points', 'sortMs', 'float', 'actorScale', 'contentId', 'playbackTime', 'mip', 'mlpUpdates'];
const round = n => Math.round(n * 100) / 100;

function stats(gaps) {
  const n = gaps.length;
  if (!n) return { intervals: 0, meanHz: null };
  gaps.sort((a,b) => a-b);
  const p = k => round(gaps[Math.ceil(n*k)-1]);
  return {
    intervals: n, meanHz: round(1000*n/gaps.reduce((a,b) => a+b,0)),
    p50Ms: p(.5), p95Ms: p(.95), p99Ms: p(.99), maxMs: p(1),
    over20Ms: gaps.filter(x => x>20).length, over33Ms: gaps.filter(x => x>33.33).length,
  };
}

class XRRun {
  constructor(meta, parent) {
    this.meta = { schemaVersion: 1, kind: 'webxr', device: deviceName(), userAgent: navigator.userAgent,
      startedAt: new Date().toISOString(), ...meta };
    this.visible = [];
    this.playback = [];
    this.turning = [];
    this.lastTurn = 0;
    this.invalidTimestamps = 0;
    this.rows = [];
    this.files = [];
    this.pending = [];
    this.message = document.createElement('p');
    this.message.className = 'lead';
    this.message.style.overflowWrap = 'anywhere';
    this.message.setAttribute('role', 'status');
    parent.prepend(this.message);
    this.message.textContent = '实测采样中，退出沉浸模式后将自动汇总。';
    this.enqueue('session.json', this.meta);
  }

  suspend() {
    this.lastTime = undefined;
    this.wasPlaying = false;
  }

  sample(time, views, host, scene) {
    const cur = host.state.current;
    const active = cur.visibility === 'visible' && cur.tracking;
    // A visibility change on PICO can deliver an invalid negative XR timestamp.
    const valid = Number.isFinite(time) && time >= 0;
    if (!valid) this.invalidTimestamps++;
    const dt = time - this.lastTime;
    const gap = active && valid && dt > 0 ? dt : null;
    this.lastTime = active && valid ? time : undefined;
    const turns = cur.turnIntervals || 0;
    const turning = turns > this.lastTurn;
    this.lastTurn = turns;
    const renderer = host.renderer;
    const actors = active ? renderer.motionFrames : null;
    const actor = actors?.[0]?.actor;
    const m = actor?.metrics;
    const phase = scene.display.phase;
    this.refreshHz = host.session.frameRate ?? null;
    const playing = phase === 'visible' && !!actor && scene.playbackRate !== 0;
    if (gap !== null) {
      this.visible.push(gap);
      if (playing && this.wasPlaying) {
        this.playback.push(gap);
        if (turning) this.turning.push(gap);
      }
    }
    this.wasPlaying = playing;
    const now = performance.now();
    this.start ??= now;
    this.chunkStart ??= now;
    this.rows.push([cur.frames, round(now-this.start), gap === null ? null : round(gap),
      cur.visibility, cur.tracking, views, phase, turning, this.refreshHz,
      scene.vrEnv.id, round(scene.vrEnv.reveal), actors?.length ?? 0,
      m?.currentFrame ?? null, m?.points ?? null, m?.sortMs ?? null,
      actor?.renderer.lastDrawStats?.floatAccum ?? null, renderer.actorScale,
      m?.contentId ?? null, m?.time ?? null, actor ? actor.renderer.antialiasedOverride ??
        !!actor.plySequence?.activeSlot?.resource?.antialiased : null, m?.mlpAppearanceUpdates ?? null]);
    if (now-this.chunkStart >= 10000) this.flush();
  }

  flush() {
    if (!this.rows.length) return;
    const name = 'runs/frames-' + String(this.files.length + 1).padStart(4, '0') + '.json';
    this.files.push(name);
    this.enqueue(name, { columns, rows: this.rows });
    this.rows = [];
    this.chunkStart = null;
  }

  finish(cur) {
    this.flush();
    this.message.textContent = '实测结束，正在保存到服务器…';
    const playback = stats(this.playback);
    this.summary = { ...this.meta, endedAt: cur.endedAt, framebuffer: cur.framebuffer,
      frames: cur.frames, renderedViews: cur.renderedViews, refreshHz: this.refreshHz,
      invalidTimestamps: this.invalidTimestamps, incompleteStereo: cur.incompleteStereo ?? 0, errors: cur.errors.length,
      visible: stats(this.visible), playback, turning: stats(this.turning), files: this.files };
    this.enqueue('summary.json', this.summary);
  }

  enqueue(path, data) {
    this.pending.push({ path, data });
    if (!this.saving) setTimeout(() => this.save(), 0);
  }

  async save() {
    if (this.saving || !this.pending.length) return;
    this.saving = true;
    try {
      this.run ??= await openBenchRun(this.meta.device, 'xr-' + this.meta.tag);
      while (this.pending.length) {
        const { path, data } = this.pending[0];
        if (path === 'summary.json') data.runId = this.run.runId;
        await saveBenchFile(this.run, path, data);
        this.pending.shift();
      }
      if (this.summary) {
        const p = this.summary.playback;
        const t = this.summary.turning;
        const result = p.intervals ? `人物播放回调 ${p.meanHz} Hz，P95 间隔 ${p.p95Ms} ms。` : '未采集到连续的人物播放帧。';
        const turns = t.intervals ? `转头时有 ${t.over20Ms} / ${t.intervals} 个帧间隔超过 20 ms。` : '';
        this.message.textContent = result + turns + '报告已保存到 ' + this.run.dir;
      } else {
        this.message.textContent = '实测采样中，已同步到 ' + this.run.dir;
      }
    } catch (error) {
      this.message.textContent = '数据暂未保存完整，请保留本页。' + error.message + ' ';
      const retry = document.createElement('button');
      retry.type = 'button';
      retry.textContent = '重新保存';
      retry.onclick = () => this.save();
      this.message.append(retry);
    } finally {
      this.saving = false;
      if (this.summary) this.message.scrollIntoView({ block: 'center' });
    }
  }
}

export function setupXRBench(tag) {
  const params = new URLSearchParams(location.search);
  const config = queryProfile(params);
  const changed = overrides(config);
  const fixture = params.get('fixture');
  const distance = fixture === 'near' ? 1.1 : fixture === 'far' ? 2.5 : 0;
  const preset = distance ? {
    version: 1, tables: [], objects: [], consoles: [],
    environment: { id: 'mr', transition: 'rift', yaw: 0, grounded: true },
    effects: { entrance: 'gather', exit: 'ash' },
    motions: [{ asset: 'id01', pose: [1,0,0,0,0,1,0,0,0,0,1,0,0,0,-distance,1], height: 1.6, yaw: 0, onFloor: true }],
  } : null;
  if (preset) {
    const button = document.getElementById('start-ar');
    button.textContent = '透视实测 · ID01 · ' + distance + ' m';
    document.querySelector('.launch-actions').prepend(button);
    changed.fixture = fixture;
  }
  const active = features.filter(([key]) => key in changed).map(([key, name]) =>
    name + (config[key] ? '开' : '关')).join('、');
  const intro = document.querySelector('.asset-intro > div');
  intro.querySelector('h1').textContent = '沉浸式性能实测';
  intro.querySelector('.lead').textContent = '标签「' + tag + '」 · ' + (active ? active + '。' : '') +
    '进入场景后开始采样。请播放人物并尝试左右转头，正常退出后等待保存确认。';
  const results = document.createElement('div');
  results.id = 'benchResults';
  intro.append(results);
  const back = document.querySelector('.header-actions .back-link');
  back.href = '../bench/?' + new URLSearchParams({ tag, ...changed });
  back.textContent = '← 返回性能 Bench';
  return { config, preset, start: meta => new XRRun({ tag, features: config,
    fixture: preset && meta.mode === 'hands' && meta.sessionMode === 'immersive-ar' ? fixture : null, ...meta }, results) };
}

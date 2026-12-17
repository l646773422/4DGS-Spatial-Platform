// Lightweight XR crash flight-recorder ("black box").
// Streams breadcrumbs, JS/WASM/WebGL/WebXR errors, memory snapshots, and
// pre-crash state to POST /ar/report (saved in test-results/ar-reports/)
// and persists the latest snapshot to localStorage so even an instant native
// OOM/GPU-process kill leaves forensic evidence on the server and on reload.

import {diagnosticField,offline} from '../offline/api.js';

const STORAGE_KEY = '4dgs-xr-flight-recorder-v1';
const MAX_BREADCRUMBS = 50;
const HEARTBEAT_MS = 3000;
const SNAPSHOT_SAVE_MS = 1000;

function safeError(err) {
  if (!err) return null;
  if (typeof err === 'string') return { name: 'Error', message: err.slice(0, 500) };
  return {
    name: String(err.name || 'Error').slice(0, 80),
    message: String(err.message || err).slice(0, 600),
    stack: typeof err.stack === 'string' ? err.stack.slice(0, 1400) : undefined,
  };
}

function readMemory() {
  const mem = globalThis.performance?.memory;
  if (!mem) return null;
  const mb = v => Math.round((v / 1048576) * 10) / 10;
  return {
    usedMB: mb(mem.usedJSHeapSize),
    totalMB: mb(mem.totalJSHeapSize),
    limitMB: mb(mem.jsHeapSizeLimit),
  };
}

function readGlCaps(gl) {
  if (!gl) return null;
  try {
    const lost = typeof gl.isContextLost === 'function' ? gl.isContextLost() : false;
    if (lost) return { contextLost: true };
    const dbg = gl.getExtension?.('WEBGL_debug_renderer_info');
    return {
      contextLost: false,
      version: gl.getParameter(gl.VERSION),
      renderer: dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER),
      maxTex: gl.getParameter(gl.MAX_TEXTURE_SIZE),
      maxCubeTex: gl.getParameter(gl.MAX_CUBE_MAP_TEXTURE_SIZE),
      maxDrawBuffers: gl.getParameter(gl.MAX_DRAW_BUFFERS),
      colorBufferFloat: !!gl.getExtension?.('EXT_color_buffer_float'),
      floatLinear: !!gl.getExtension?.('OES_texture_float_linear'),
      drawingBuffer: [gl.drawingBufferWidth, gl.drawingBufferHeight],
    };
  } catch (e) {
    return { probeError: String(e?.message || e) };
  }
}

export class XRCrashRecorder {
  constructor({ build, reportUrl, getSnapshot } = {}) {
    this.build = build || 'unknown';
    this.reportUrl = reportUrl || null;
    this.getSnapshot = typeof getSnapshot === 'function' ? getSnapshot : () => ({});
    this.sessionId = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    this.startedAt = Date.now();
    this.seq = 0;
    this.breadcrumbs = [];
    this.errors = [];
    this.glCaps = null;
    this.heartbeatTimer = null;
    this.inFlightHeartbeat = false;
    this.lastPersistAt = 0;
    this.cleanExit = false;
    this.installed = false;
  }

  install() {
    if (this.installed || typeof globalThis.addEventListener !== 'function') return;
    this.installed = true;
    globalThis.__xrRecorder = this;

    // 1. Recover any unfinished previous run (catches instant browser/tab OOM or GPU kills).
    this.recoverPreviousCrash();

    // 2. Global uncaught JS errors and unhandled promise rejections.
    this._onError = event => {
      const err = safeError(event?.error || event?.message || 'window.error');
      if (event?.filename) err.source = `${event.filename}:${event.lineno}:${event.colno}`;
      this.recordError('window-error', err, true);
    };
    this._onRejection = event => {
      this.recordError('unhandledrejection', safeError(event?.reason || 'unhandledrejection'), true);
    };
    this._onVisibility = () => {
      const vis = globalThis.document?.visibilityState || 'unknown';
      this.mark('doc-visibility', { visibilityState: vis }, vis === 'hidden');
    };
    this._onPageHide = event => {
      this.cleanExit = true;
      this.mark('pagehide', { persisted: !!event?.persisted });
      this.persistLocal(true);
      this.flush('pagehide', { beacon: true });
    };

    globalThis.addEventListener('error', this._onError);
    globalThis.addEventListener('unhandledrejection', this._onRejection);
    globalThis.document?.addEventListener('visibilitychange', this._onVisibility);
    globalThis.addEventListener('pagehide', this._onPageHide);

    this.mark('boot', {
      href: offline ? undefined : globalThis.location?.href,
      deviceMemory: globalThis.navigator?.deviceMemory ?? null,
      hardwareConcurrency: globalThis.navigator?.hardwareConcurrency ?? null,
      hasFloat16Array: typeof Float16Array !== 'undefined',
    });
    this.persistLocal(true);
    this.flush('boot');
  }

  recoverPreviousCrash() {
    try {
      const raw = globalThis.localStorage?.getItem(STORAGE_KEY);
      if (!raw) return;
      const prev = JSON.parse(raw);
      if (prev && prev.sessionId && prev.sessionId !== this.sessionId && !prev.cleanExit) {
        if (offline) { this.previous = prev; return; }
        this.sendPayload({
          kind: 'xr-crash-survivor',
          schemaVersion: 1,
          build: this.build,
          recoveredBy: this.sessionId,
          recoveredAt: new Date().toISOString(),
          previousRun: prev,
        });
      }
    } catch {}
  }

  captureGl(gl) {
    if (!gl) return;
    this.glCaps = readGlCaps(gl);
    this.mark('gl-ready', this.glCaps);
  }

  mark(tag, data = null, flushNow = false) {
    const entry = {
      t: Date.now() - this.startedAt,
      at: new Date().toISOString(),
      tag,
    };
    if (data && typeof data === 'object') {
      entry.data = data;
    } else if (data !== null && data !== undefined) {
      entry.data = String(data).slice(0, 300);
    }
    this.breadcrumbs.push(entry);
    if (this.breadcrumbs.length > MAX_BREADCRUMBS) {
      this.breadcrumbs.splice(0, this.breadcrumbs.length - MAX_BREADCRUMBS);
    }
    this.persistLocal(flushNow);
    if (flushNow) this.flush(tag);
  }

  recordError(stage, error, flushNow = true) {
    const detail = {
      t: Date.now() - this.startedAt,
      at: new Date().toISOString(),
      stage,
      ...(safeError(error) || { name: 'Error', message: 'unknown' }),
    };
    this.errors.push(detail);
    if (this.errors.length > 20) this.errors.shift();
    this.mark(`error:${stage}`, { name: detail.name, message: detail.message });
    this.persistLocal(true);
    if (flushNow) this.flush(`error:${stage}`, { beacon: stage === 'webgl-context-lost' });
  }

  startHeartbeat() {
    this.stopHeartbeat();
    this.heartbeatTimer = setInterval(() => {
      if (this.inFlightHeartbeat) return;
      this.persistLocal(true);
      this.flush('heartbeat', { isHeartbeat: true });
    }, HEARTBEAT_MS);
  }

  stopHeartbeat() {
    if (this.heartbeatTimer !== null) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  buildPayload(trigger) {
    let snap = null;
    try { snap = this.getSnapshot(); } catch (e) { snap = { snapshotError: String(e?.message || e) }; }
    const payload = {
      kind: 'xr-crash-log',
      schemaVersion: 1,
      build: this.build,
      sessionId: this.sessionId,
      seq: ++this.seq,
      trigger,
      uptimeMs: Date.now() - this.startedAt,
      at: new Date().toISOString(),
      userAgent: globalThis.navigator?.userAgent || '',
      deviceMemory: globalThis.navigator?.deviceMemory ?? null,
      hardwareConcurrency: globalThis.navigator?.hardwareConcurrency ?? null,
      memory: readMemory(),
      glCaps: this.glCaps,
      snapshot: snap,
      errors: this.errors.slice(-10),
      breadcrumbs: this.breadcrumbs.slice(-40),
    };
    return payload;
  }

  persistLocal(force = false) {
    const now = Date.now();
    if (!force && now - this.lastPersistAt < SNAPSHOT_SAVE_MS) return;
    this.lastPersistAt = now;
    try {
      let snap = null;
      try { snap = this.getSnapshot(); } catch {}
      const compact = {
        sessionId: this.sessionId,
        build: this.build,
        at: new Date().toISOString(),
        uptimeMs: now - this.startedAt,
        cleanExit: this.cleanExit,
        memory: readMemory(),
        glCaps: this.glCaps,
        snapshot: snap,
        errors: this.errors.slice(-6),
        breadcrumbs: this.breadcrumbs.slice(-25),
      };
      globalThis.localStorage?.setItem(STORAGE_KEY, JSON.stringify(compact, offline ? diagnosticField : null));
    } catch {}
  }

  flush(trigger, { beacon = false, isHeartbeat = false } = {}) {
    if (!this.reportUrl) return;
    const payload = this.buildPayload(trigger);
    this.sendPayload(payload, { beacon, isHeartbeat });
  }

  sendPayload(payload, { beacon = false, isHeartbeat = false } = {}) {
    if (!this.reportUrl) return;
    let body;
    try {
      body = JSON.stringify(payload);
      if (body.length > 60000) {
        payload.breadcrumbs = (payload.breadcrumbs || []).slice(-15);
        payload.truncated = true;
        body = JSON.stringify(payload);
      }
      if (body.length > 62000) {
        payload.snapshot = { truncated: true };
        body = JSON.stringify(payload);
      }
    } catch {
      return;
    }

    if (beacon && typeof globalThis.navigator?.sendBeacon === 'function') {
      try {
        const blob = new Blob([body], { type: 'application/json' });
        if (globalThis.navigator.sendBeacon(this.reportUrl, blob)) return;
      } catch {}
    }

    if (typeof globalThis.fetch !== 'function') return;
    if (isHeartbeat) this.inFlightHeartbeat = true;
    try {
      globalThis.fetch(this.reportUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body,
        keepalive: beacon,
      })
        .catch(() => {})
        .finally(() => {
          if (isHeartbeat) this.inFlightHeartbeat = false;
        });
    } catch {
      if (isHeartbeat) this.inFlightHeartbeat = false;
    }
  }
}

export function xrDiagMark(tag, data = null, flushNow = false) {
  try {
    globalThis.__xrRecorder?.mark(tag, data, flushNow);
  } catch {}
}

export function xrDiagError(stage, error, flushNow = true) {
  try {
    globalThis.__xrRecorder?.recordError(stage, error, flushNow);
  } catch {}
}

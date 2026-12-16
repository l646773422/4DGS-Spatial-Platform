import {actorTransform, localCamera} from './actor.js';

const DEFAULT_ANCHOR_SLOTS = 10;
const DEFAULT_APPEARANCE_HZ = 30;
const EYE_MOVE_EPS_SQ = 1e-4; // ~1 cm fine deadzone for 30 Hz cadence
const EYE_DIR_FINE_COS = Math.cos((0.4 * Math.PI) / 180); // ~0.4 deg fine deadzone
const APPEARANCE_IMMEDIATE_ANGLE_DEG = 3.0; // Bypass 30 Hz timer immediately on >= 3 deg rotation
const APPEARANCE_IMMEDIATE_DIST = 0.08; // Bypass 30 Hz timer immediately on >= 0.08 local displacement

const MOBILE_APPEARANCE_HZ = { low: 10, medium: 15, high: 20 };

function isMobilePhone() {
  const ua = globalThis.navigator?.userAgent || '';
  if (/PICO|Quest|Oculus|VR|Headset/i.test(ua)) return false;
  const isIpadOs = /Macintosh/i.test(ua) && (globalThis.navigator?.maxTouchPoints || 0) > 1;
  return /Android|iPhone|iPad|iPod|Mobile/i.test(ua) || isIpadOs;
}

function isConstrainedXrDevice() {
  const ua = globalThis.navigator?.userAgent || '';
  const mem = globalThis.navigator?.deviceMemory;
  return isMobilePhone() || /PICO|Quest|Oculus|VR/i.test(ua) || (Number.isFinite(mem) && mem <= 6);
}

function modelCenterFromConfig(config) {
  const pivot = config?.pivot || [0, 0, 0];
  const up = config?.sourceUp || [0, 1, 0];
  const halfH = (Number.isFinite(config?.referenceHeight) ? config.referenceHeight : 1.6) * 0.5;
  return [pivot[0] + up[0] * halfH, pivot[1] + up[1] * halfH, pivot[2] + up[2] * halfH];
}

function viewDirFromCenter(eye, center) {
  const dx = eye[0] - center[0];
  const dy = eye[1] - center[1];
  const dz = eye[2] - center[2];
  const len = Math.hypot(dx, dy, dz);
  return len > 1e-6 ? [dx / len, dy / len, dz / len] : [0, 0, 1];
}

function eyeDeltaMetrics(eye, lastEye, dir, lastDir) {
  if (!eye || !lastEye || !dir || !lastDir) {
    return { distSq: Infinity, dirDot: -1 };
  }
  const dx = eye[0] - lastEye[0];
  const dy = eye[1] - lastEye[1];
  const dz = eye[2] - lastEye[2];
  const distSq = dx * dx + dy * dy + dz * dz;
  const dirDot = dir[0] * lastDir[0] + dir[1] * lastDir[1] + dir[2] * lastDir[2];
  return { distSq, dirDot };
}

function reverseUint32(arr) {
  const out = new Uint32Array(arr.length);
  for (let i = 0, j = arr.length - 1; i < arr.length; i++, j--) out[i] = arr[j];
  return out;
}

export class AnchorSequenceController {
  constructor(actor, sequence) {
    this.actor = actor;
    this.sequence = sequence;
    this.disposed = false;
    this.slots = [];
    this.activeSlot = null;
    this.decodeWorkers = [];
    this.sortWorker = null;
    this.requestSeq = 0;
    this.pendingDecodes = new Map();
    this.pendingSorts = new Map();
    this.inFlightDecodes = new Map();
    this.decodedQueue = new Map();
    this.uploadJob = null;
    this.pendingSortResult = null;
    this.sortBusy = false;
    this.lastSortSent = -Infinity;
    this.targetFrameHint = 0;
    this.hasRealCamera = false;
    this.viewReady = false;

    const defaultAppHz = isMobilePhone()
      ? (MOBILE_APPEARANCE_HZ[actor?.modelQuality] ?? 15)
      : DEFAULT_APPEARANCE_HZ;
    this.appearanceHz = Number.isFinite(sequence?.appearanceHz) && sequence.appearanceHz > 0
      ? sequence.appearanceHz
      : defaultAppHz;
    const immediateAngleDeg = Number.isFinite(sequence?.appearanceImmediateAngleDeg) && sequence.appearanceImmediateAngleDeg > 0
      ? sequence.appearanceImmediateAngleDeg
      : APPEARANCE_IMMEDIATE_ANGLE_DEG;
    this.immediateDirCos = Math.cos((immediateAngleDeg * Math.PI) / 180);
    const immediateDist = Number.isFinite(sequence?.appearanceImmediateDist) && sequence.appearanceImmediateDist > 0
      ? sequence.appearanceImmediateDist
      : APPEARANCE_IMMEDIATE_DIST;
    this.immediateDistSq = immediateDist * immediateDist;
    this.expandedKey = null;
    this.lastAppearanceAt = -Infinity;
    this.lastAppearanceEye = null;
    this.lastAppearanceDir = null;
    this.mlpExpands = 0;
    this.mlpAppearanceUpdates = 0;
    this.mlpImmediateUpdates = 0;
    this.lastExpandMs = 0;
    this.lastAppearanceMs = 0;
  }

  dotBack(a, b) {
    if (!a || !b) return -1;
    return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  }

  get fps() {
    return Math.max(1, Number(this.sequence?.fps) || 25);
  }

  get frameCount() {
    return this.sequence?.frames?.length || 0;
  }

  get duration() {
    return this.frameCount / this.fps;
  }

  spawnWorkers() {
    const workerUrl = new URL('./anchor-sequence-worker.js?v=2', import.meta.url);
    const phone = isMobilePhone();
    const constrained = isConstrainedXrDevice();
    const decodeCount = constrained
      ? 1
      : Math.min(4, Math.max(2, (globalThis.navigator?.hardwareConcurrency || 4) - 2));
    for (let i = 0; i < decodeCount; i++) {
      const worker = new Worker(workerUrl);
      const entry = { worker, busyCount: 0 };
      worker.onerror = event => {
        const err = new Error(event.message || 'Anchor 解码 Worker 出错');
        for (const [reqId, pending] of this.pendingDecodes) {
          if (pending.workerEntry === entry) {
            this.pendingDecodes.delete(reqId);
            pending.reject(err);
          }
        }
        entry.busyCount = 0;
        if (this.actor.metrics.ready && !this.disposed) this.actor.runtimeError(err);
      };
      worker.onmessage = ({ data }) => {
        const pending = this.pendingDecodes.get(data.requestId);
        if (!pending) return;
        this.pendingDecodes.delete(data.requestId);
        entry.busyCount = Math.max(0, entry.busyCount - 1);
        if (data.type === 'error') pending.reject(Object.assign(new Error(data.message || 'Anchor 解码失败'), { name: data.errorName || 'Error' }));
        else pending.resolve(data);
      };
      this.decodeWorkers.push(entry);
    }

    this.sortWorker = new Worker(workerUrl);
    this.sortWorker.onerror = event => {
      const err = new Error(event.message || 'Anchor 排序 Worker 出错');
      for (const [, pending] of this.pendingSorts) pending.reject(err);
      this.pendingSorts.clear();
      this.sortBusy = false;
      if (this.actor.metrics.ready && !this.disposed) this.actor.runtimeError(err);
    };
    this.sortWorker.onmessage = ({ data }) => {
      const pending = this.pendingSorts.get(data.requestId);
      if (!pending) return;
      this.pendingSorts.delete(data.requestId);
      if (data.type === 'error') pending.reject(new Error(data.message || 'Anchor 排序失败'));
      else pending.resolve(data);
    };
  }

  pickDecodeWorker() {
    let best = this.decodeWorkers[0];
    for (let i = 1; i < this.decodeWorkers.length; i++) {
      if (this.decodeWorkers[i].busyCount < best.busyCount) best = this.decodeWorkers[i];
    }
    return best;
  }

  async decodeFrame(frameIndex, cameraBack, needCalibration = false) {
    if (this.disposed) return Promise.reject(new DOMException('Disposed', 'AbortError'));
    const frame = this.sequence.frames[frameIndex];
    if (!frame) return Promise.reject(new Error(`帧索引越界: ${frameIndex}`));
    const reader = this.sequence.reader;
    const signal = reader?.epoch.signal;
    const payload = reader ? await reader.frame(frameIndex) : null;
    signal?.throwIfAborted();
    const workerEntry = this.pickDecodeWorker();
    const requestId = ++this.requestSeq;
    workerEntry.busyCount++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (!this.pendingDecodes.delete(requestId)) return;
        workerEntry.busyCount = Math.max(0, workerEntry.busyCount - 1);
        reject(new Error(`读取第 ${frameIndex + 1} 帧超时`));
      }, 30000);
      this.pendingDecodes.set(requestId, {
        workerEntry,
        resolve: value => { clearTimeout(timer); resolve(value); },
        reject: error => { clearTimeout(timer); reject(error); },
      });
      workerEntry.worker.postMessage({
        type: payload ? 'decode-remote' : 'decode',
        payload,
        requestId,
        frameIndex,
        file: frame.file,
        offset: frame.offset,
        byteLength: frame.byteLength,
        cameraBack: [...cameraBack],
        needCalibration,
      }, payload ? [payload] : []);
    });
  }

  sortSlot(slot, cameraBack) {
    if (this.disposed) return Promise.reject(new DOMException('Disposed', 'AbortError'));
    const requestId = ++this.requestSeq;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (!this.pendingSorts.delete(requestId)) return;
        reject(new Error('深度排序超时'));
      }, 15000);
      this.pendingSorts.set(requestId, {
        resolve: value => { clearTimeout(timer); resolve(value); },
        reject: error => { clearTimeout(timer); reject(error); },
      });
      this.sortWorker.postMessage({
        type: 'sort',
        requestId,
        slotId: slot.slotId,
        frameIndex: slot.frameIndex,
        cameraBack: [...cameraBack],
      });
    });
  }

  registerSlotInSortWorker(slot, targetFrame, decoded) {
    // Copy only the small deterministic subset before transferring the full sort arrays.
    const optics = this.actor.renderer.optics;
    if (optics) slot.resource.subset = optics.select(decoded.visibleIds, decoded.sortPositions, null, slot.resource.subset);
    this.sortWorker.postMessage(
      {
        type: 'register',
        slotId: slot.slotId,
        frameIndex: targetFrame,
        visibleIds: decoded.visibleIds,
        sortPositions: decoded.sortPositions,
      },
      [decoded.visibleIds.buffer, decoded.sortPositions.buffer]
    );
  }

  async uploadToSlot(slot, decoded, cameraBack, onProgress) {
    slot.frameIndex = -1;
    slot.sortedBack = null;
    slot.uploading = true;
    slot.uploadGen++;
    slot.resource.frameIndex = -1;
    slot.resource.uploadGen = slot.uploadGen;
    const targetFrame = decoded.frameIndex;
    this.registerSlotInSortWorker(slot, targetFrame, decoded);
    try {
      await this.actor.renderer.uploadAnchorSlot(slot.resource, decoded, onProgress);
      if (this.disposed) return;
      slot.frameIndex = targetFrame;
      slot.resource.frameIndex = targetFrame;
      slot.sortedBack = [...cameraBack];
    } finally {
      slot.uploading = false;
    }
  }

  activateSlot(slot) {
    if (!slot || this.disposed) return;
    this.activeSlot = slot;
    slot.lastUsed = performance.now();
  }

  slotKey(slot) {
    return slot ? `${slot.slotId}:${slot.frameIndex}:${slot.uploadGen}` : null;
  }

  /**
   * Synchronize GPU MLP expansion / appearance update on primary view.
   * Runs immediately when frame switches OR when view rotation/displacement exceeds
   * immediate thresholds (>= 3 deg or >= 0.08 local units); otherwise updates at appearanceHz (30 Hz).
   * Called once per display frame BEFORE left/right eye draws.
   */
  syncGpuMlp(eye, now, forceAppearance = false) {
    const slot = this.activeSlot;
    if (!slot || slot.uploading || slot.frameIndex < 0 || this.disposed) return;
    const center = modelCenterFromConfig(this.actor.config);
    const viewDir = viewDirFromCenter(eye, center);
    const key = this.slotKey(slot);
    if (key !== this.expandedKey) {
      // Guard against flashing 180-deg backwards depth order when switching slots during a fast spin
      if (slot.resource.order && this.dotBack(this.actor.camera.back, slot.sortedBack) < -0.25) {
        slot.resource.order = reverseUint32(slot.resource.order);
        slot.sortedBack = [-slot.sortedBack[0], -slot.sortedBack[1], -slot.sortedBack[2]];
      }
      const t0 = performance.now();
      this.actor.renderer.expandAnchorSlot(slot.resource, eye);
      this.lastExpandMs = +(performance.now() - t0).toFixed(2);
      this.mlpExpands++;
      this.expandedKey = key;
      this.lastAppearanceAt = now;
      this.lastAppearanceEye = [eye[0], eye[1], eye[2]];
      this.lastAppearanceDir = viewDir;
      return;
    }
    const { distSq, dirDot } = eyeDeltaMetrics(eye, this.lastAppearanceEye, viewDir, this.lastAppearanceDir);
    const immediateMotion = dirDot < this.immediateDirCos || distSq >= this.immediateDistSq;
    const fineMotion = dirDot < EYE_DIR_FINE_COS || distSq >= EYE_MOVE_EPS_SQ;
    const minIntervalMs = 1000 / this.appearanceHz;
    const elapsed = now - this.lastAppearanceAt;
    const timerDue = elapsed >= minIntervalMs || elapsed < 0;
    if (forceAppearance || this.actor.bench?.appearance===false || immediateMotion || (timerDue && fineMotion)) {
      const t0 = performance.now();
      this.actor.renderer.updateAnchorAppearance(slot.resource, eye);
      this.lastAppearanceMs = +(performance.now() - t0).toFixed(2);
      this.mlpAppearanceUpdates++;
      if (immediateMotion && !timerDue && !forceAppearance) this.mlpImmediateUpdates++;
      this.lastAppearanceAt = now;
      this.lastAppearanceEye = [eye[0], eye[1], eye[2]];
      this.lastAppearanceDir = viewDir;
    }
  }

  findSlotForFrame(frameIndex) {
    for (const slot of this.slots) {
      if (!slot.uploading && slot.frameIndex === frameIndex) return slot;
    }
    return null;
  }

  pickEvictSlot(currentIndex, dir = 1) {
    for (const slot of this.slots) {
      if (slot.frameIndex === -1 && slot !== this.activeSlot && !slot.uploading) return slot;
    }
    const N = this.frameCount;
    let best = null;
    let bestScore = -1;
    for (const slot of this.slots) {
      if (slot === this.activeSlot || slot.uploading) continue;
      const ahead = (((slot.frameIndex - currentIndex) * dir) % N + N) % N;
      if (ahead > bestScore) {
        bestScore = ahead;
        best = slot;
      }
    }
    return best || null;
  }

  get maxDecodedQueue() {
    if (isMobilePhone()) return 1;
    const cap = isConstrainedXrDevice() ? 2 : 4;
    return Math.min(cap, Math.max(2, Math.floor(this.slots.length / 2)));
  }

  nextPrefetchTarget(currentIndex, dir = 1) {
    const N = this.frameCount;
    const lookahead = Math.min(N, this.slots.length + this.maxDecodedQueue);
    for (let step = 0; step < lookahead; step++) {
      const idx = ((currentIndex + step * dir) % N + N) % N;
      if (
        !this.findSlotForFrame(idx) &&
        this.uploadJob?.targetFrame !== idx &&
        !this.decodedQueue.has(idx) &&
        !this.inFlightDecodes.has(idx)
      ) {
        return idx;
      }
    }
    return -1;
  }

  async load() {
    const actor = this.actor;
    const N = this.frameCount;
    if (!N) throw new Error('Anchor 序列没有可用帧');
    // Verify WebGL2 GPU MLP support up front and yield between shader compiles to avoid XR stalls.
    await actor.renderer.ensureAnchorEngineAsync();
    if (this.disposed) return;
    globalThis.__xrRecorder?.mark?.('anchor-gl-ready', { frames: N }, true);
    this.spawnWorkers();
    globalThis.__xrRecorder?.mark?.('anchor-workers-ready', { decodeWorkers: this.decodeWorkers.length }, true);

    const phone = isMobilePhone();
    const constrained = isConstrainedXrDevice();
    const frame0Info = this.sequence.frames[0];
    const initialDecodeCount = this.sequence.reader ? 1 : Math.min(N, constrained ? 2 : 3);
    actor.failureStage = 'download';
    actor.report('config', { state: 'done', detail: `${this.sequence.name} · ${N} 帧 (Anchor GPU MLP)` });
    actor.report('download', { completed: 0, total: this.sequence.totalBytes, detail: `正在准备前 ${initialDecodeCount} 帧…` });

    const back0 = [...actor.camera.back];
    actor.failureStage = 'decode';
    let initialDecoded;
    if (constrained) {
      // Decode sequentially on mobile/XR headsets to cut peak RAM/IPC spikes by 3x.
      initialDecoded = [];
      for (let k = 0; k < initialDecodeCount; k++) {
        if (this.disposed) return;
        const decoded = await this.decodeFrame(k, back0, k === 0);
        if (this.disposed) return;
        initialDecoded.push(decoded);
        if (k === 0) {
          globalThis.__xrRecorder?.mark?.('anchor-frame0-decoded', { anchors: decoded.anchorCount, splats: decoded.survivingSplats, decodeMs: decoded.decodeMs }, true);
        }
      }
    } else {
      initialDecoded = await Promise.all(
        Array.from({ length: initialDecodeCount }, (_, k) => this.decodeFrame(k, back0, k === 0))
      );
    }
    if (this.disposed) return;

    const decoded0 = initialDecoded[0];
    actor.config = {
      ...decoded0.calibration,
      groundingTime: 0,
      ...this.sequence.actorCalibration,
      local: true,
    };

    const configuredSlots = Number.isSafeInteger(this.sequence.maxSlots) && this.sequence.maxSlots >= 1
      ? this.sequence.maxSlots
      : DEFAULT_ANCHOR_SLOTS;
    // Premiere reserves space for the second actor and stage on a headset.
    const optics = actor.renderer.optics;
    const limit = optics?.reserveAnchorLoop(this.sequence.frames, decoded0) ?? Infinity;
    let poolSize = Math.min(N, configuredSlots, limit);
    if (constrained && !optics?.tightLoop) {
      const posCap = Math.max(decoded0.posRows, Math.ceil(decoded0.posRows * 1.15));
      const featCap = Math.max(decoded0.featRows, Math.ceil(decoded0.featRows * 1.15));
      const splatCap = Math.max(decoded0.splatRows, Math.ceil(decoded0.splatRows * 1.15));
      const slotBytes = 1024 * posCap * 16 + 1024 * featCap * 8 + 1024 * splatCap * 4 + 16 * 340 * 16;
      const engineBytes = 4 * 832 * featCap * 8 + 1024 * splatCap * (16 + 16 + 8 + 8 + 4);
      const totalBudgetMiB = phone ? 72 : 120;
      const budgetBytes = Math.max(slotBytes * 2, totalBudgetMiB * 1048576 - engineBytes);
      const budgetSlots = Math.max(2, Math.floor(budgetBytes / Math.max(1, slotBytes)));
      poolSize = Math.min(poolSize, budgetSlots, phone ? 5 : configuredSlots);
    }
    const initialBuffer = Math.min(initialDecodeCount, poolSize);
    globalThis.__xrRecorder?.mark?.('anchor-seq-pool',{name:this.sequence.name,frames:N,poolSize,anchors:decoded0.anchorCount,splats:decoded0.survivingSplats,constrained},true);

    for (let i = 0; i < poolSize; i++) {
      this.slots.push({
        slotId: i,
        frameIndex: -1,
        lastUsed: 0,
        sortedBack: null,
        uploading: false,
        uploadGen: 0,
        resource: actor.renderer.createAnchorSlot(),
      });
    }

    actor.failureStage = 'render';
    for (let k = 0; k < initialBuffer; k++) {
      if (this.disposed) return;
      await this.uploadToSlot(this.slots[k], initialDecoded[k], back0, ({ completed, total }) => {
        actor.report('render', { completed, total, detail: `准备第 ${k + 1}/${initialBuffer} 帧 Anchor 数据…` });
      });
      if (k === 0 && !this.disposed) {
        this.activateSlot(this.slots[0]);
        this.syncGpuMlp(actor.camera.eye, performance.now(), true);
      }
    }
    if (this.disposed) return;

    for (let k = initialBuffer; k < initialDecoded.length; k++) {
      this.decodedQueue.set(k, { decoded: initialDecoded[k], cameraBack: [...back0] });
    }

    actor.report('download', { state: 'done', completed: this.sequence.totalBytes, total: this.sequence.totalBytes, detail: 'Anchor 序列读取就绪' });
    actor.report('decode', { state: 'done', completed: initialBuffer, total: initialBuffer, detail: `已预解码 ${initialBuffer} 帧` });
    actor.report('render', { state: 'done', completed: initialBuffer, total: initialBuffer, detail: 'GPU MLP 渲染就绪' });

    const duration = this.duration;
    this.sequence.duration = duration;
    actor.sequence = { duration, segments: [{ start: 0, duration }] };
    actor.time = 0;
    actor.playbackPosition = 0;
    actor.last = null;

    Object.assign(actor.metrics, {
      ready: true,
      loading: false,
      viewReady: false,
      warmedSlots: 0,
      targetSlots: poolSize,
      duration,
      fps: this.fps,
      frameCount: N,
      currentFrame: 0,
      sourceFrame: frame0Info.sourceFrame,
      segment: 0,
      anchors: decoded0.anchorCount,
      points: decoded0.survivingSplats,
      modelCount: decoded0.totalSlots,
      shCoeffs: 0,
      sortMs: decoded0.sortMs,
      appearanceHz: this.appearanceHz,
      mlpExpandMs: this.lastExpandMs,
      mlpAppearanceMs: this.lastAppearanceMs,
      mlpExpands: this.mlpExpands,
      mlpAppearanceUpdates: this.mlpAppearanceUpdates,
      mlpImmediateUpdates: this.mlpImmediateUpdates,
      gpuTextureMiB: +(actor.renderer.gpuBytes / 1048576).toFixed(1),
    });

    if (!this.hasRealCamera && decoded0.calibration?.sourceFront) {
      actor.camera = { ...actor.camera, back: [...decoded0.calibration.sourceFront] };
    }

    actor.report('ready', {
      state: 'done',
      detail: `${actor.content?.name || this.sequence.name}已就绪 · ${N} 帧 (${this.fps} fps · ${poolSize} 槽位 GPU MLP)`,
    });

    // For remote clips the first render supplies the show's actual time.
    if (!this.sequence.reader) this.pumpPrefetch(0);
  }

  pumpPrefetch(currentIndex = this.targetFrameHint) {
    this.targetFrameHint = currentIndex;
    if (this.disposed) return;
    if (this.slots.length >= this.frameCount && this.slots.every(s => !s.uploading && s.frameIndex >= 0)) return;

    const dir = this.actor.playbackRate < 0 ? -1 : 1;
    const maxTotal = this.decodeWorkers.length + this.maxDecodedQueue;

    while (this.inFlightDecodes.size < this.decodeWorkers.length && this.decodedQueue.size + this.inFlightDecodes.size < maxTotal) {
      const nextIdx = this.nextPrefetchTarget(currentIndex, dir);
      if (nextIdx < 0) break;
      const cameraBack = [...this.actor.camera.back];
      const promise = this.decodeFrame(nextIdx, cameraBack, false)
        .then(decoded => {
          if (this.inFlightDecodes.get(nextIdx) !== promise) return;
          this.inFlightDecodes.delete(nextIdx);
          if (this.disposed) return;
          this.decodedQueue.set(nextIdx, { decoded, cameraBack });
          this.pumpPrefetch(this.targetFrameHint);
        })
        .catch(error => {
          if (this.inFlightDecodes.get(nextIdx) !== promise) return;
          this.inFlightDecodes.delete(nextIdx);
          if (!this.disposed && error?.name !== 'AbortError') {
            this.actor.runtimeError(error);
          }
        });
      this.inFlightDecodes.set(nextIdx, promise);
    }
  }

  pickNextDecodedFrame(currentIdx, dir) {
    if (!this.decodedQueue.size) return -1;
    const N = this.frameCount;
    let best = -1;
    let bestAhead = Infinity;
    for (const idx of this.decodedQueue.keys()) {
      const ahead = (((idx - currentIdx) * dir) % N + N) % N;
      if (ahead < bestAhead) {
        bestAhead = ahead;
        best = idx;
      }
    }
    return best;
  }

  stepUploads(currentIdx, dir, budgetMs = 4.5) {
    const renderer = this.actor.renderer;
    if (!renderer || this.disposed) return;

    const startMs = performance.now();
    while (performance.now() - startMs < budgetMs) {
      if (!this.uploadJob) {
        if (!this.decodedQueue.size) break;
        const targetFrame = this.pickNextDecodedFrame(currentIdx, dir);
        if (targetFrame < 0) break;
        const slot = this.pickEvictSlot(currentIdx, dir);
        if (!slot) break;
        if (slot.frameIndex >= 0) {
          const N = this.frameCount;
          const evictAhead = (((slot.frameIndex - currentIdx) * dir) % N + N) % N;
          const targetAhead = (((targetFrame - currentIdx) * dir) % N + N) % N;
          if (evictAhead <= targetAhead) break;
        }

        const { decoded, cameraBack } = this.decodedQueue.get(targetFrame);
        this.decodedQueue.delete(targetFrame);
        slot.frameIndex = -1;
        slot.sortedBack = null;
        slot.uploading = true;
        slot.uploadGen++;
        slot.resource.frameIndex = -1;
        slot.resource.uploadGen = slot.uploadGen;
        this.registerSlotInSortWorker(slot, targetFrame, decoded);
        try {
          const glJob = renderer.beginAnchorSlotUpload(slot.resource, decoded);
          this.uploadJob = { slot, targetFrame, cameraBack, glJob };
        } catch (error) {
          slot.uploading = false;
          if (!this.disposed && error?.name !== 'AbortError') this.actor.runtimeError(error);
          return;
        }
        this.pumpPrefetch(currentIdx);
      }

      if (this.uploadJob) {
        const remaining = budgetMs - (performance.now() - startMs);
        if (remaining <= 0.5) break;
        try {
          const status = renderer.stepAnchorSlotUpload(this.uploadJob.glJob, remaining, false);
          if (status.done) {
            const { slot, targetFrame, cameraBack } = this.uploadJob;
            slot.frameIndex = targetFrame;
            slot.resource.frameIndex = targetFrame;
            slot.sortedBack = [...cameraBack];
            slot.uploading = false;
            this.uploadJob = null;
            this.actor.metrics.gpuTextureMiB = +(renderer.gpuBytes / 1048576).toFixed(1);
            this.pumpPrefetch(currentIdx);
          } else {
            break;
          }
        } catch (error) {
          this.uploadJob.slot.uploading = false;
          this.uploadJob = null;
          if (!this.disposed && error?.name !== 'AbortError') this.actor.runtimeError(error);
          return;
        }
      }
    }
  }

  applyPendingSort(now) {
    if (!this.pendingSortResult) return;
    const msg = this.pendingSortResult;
    this.pendingSortResult = null;
    const targetSlot = this.slots[msg.slotId];
    if (targetSlot && !targetSlot.uploading && targetSlot.frameIndex === msg.frameIndex && targetSlot.uploadGen === msg.uploadGen) {
      targetSlot.resource.order = msg.order;
      targetSlot.sortedBack = msg.sentBack;
      if (targetSlot === this.activeSlot) {
        this.actor.renderer.uploadAnchorOrder(msg.order);
      }
      Object.assign(this.actor.metrics, {
        sortMs: msg.ms,
        roundTripMs: +(now - msg.sentAt).toFixed(2),
        points: msg.order.length,
      });
    }
  }

  dispatchSort(slot, cameraBack, now) {
    const slotId = slot.slotId;
    const frameIndex = slot.frameIndex;
    const uploadGen = slot.uploadGen;
    const sentBack = [...cameraBack];
    const sentAt = performance.now();
    this.sortBusy = true;
    this.lastSortSent = now;

    this.sortSlot(slot, sentBack)
      .then(msg => {
        if (this.disposed || msg.type !== 'sorted') return;
        this.pendingSortResult = { slotId, frameIndex, uploadGen, sentBack, sentAt, order: msg.order, ms: msg.ms };
      })
      .catch(error => {
        if (!this.disposed && error?.name !== 'AbortError') {
          this.actor.runtimeError(error);
        }
      })
      .finally(() => {
        this.sortBusy = false;
      });
  }

  requestNextSort(currentIdx, dir, cameraBack, now) {
    if (this.disposed || this.sortBusy) return;
    const URGENT_DOT = 0.995; // ~5.7 deg: prioritize active slot immediately
    const STALE_DOT = 0.998;  // ~3.6 deg: pre-sort upcoming slots before fine-polishing active
    const FINE_DOT = 0.9999;

    const active = this.activeSlot;
    const activeValid = active && !active.uploading && active.frameIndex >= 0;
    const activeDot = activeValid ? this.dotBack(cameraBack, active.sortedBack) : 1;

    // 1. If active slot is visibly stale (> ~5.7 deg), re-sort it immediately
    if (activeValid && activeDot < URGENT_DOT) {
      if (activeDot < -0.25 && active.resource.order) {
        active.resource.order = reverseUint32(active.resource.order);
        active.sortedBack = [-active.sortedBack[0], -active.sortedBack[1], -active.sortedBack[2]];
        this.actor.renderer.uploadAnchorOrder(active.resource.order);
      }
      this.dispatchSort(active, cameraBack, now);
      return;
    }

    // 2. Pre-sort the immediately upcoming frames (next 2 frames) so fast rotation never flashes stale order on frame switch
    const N = this.frameCount;
    const lookahead = Math.min(N, 3);
    for (let step = 1; step < lookahead; step++) {
      const idx = ((currentIdx + step * dir) % N + N) % N;
      const slot = this.findSlotForFrame(idx);
      if (!slot || slot === active || slot.uploading) continue;
      if (this.dotBack(cameraBack, slot.sortedBack) < STALE_DOT) {
        this.dispatchSort(slot, cameraBack, now);
        return;
      }
    }

    // 3. Fine-polish active slot if mildly drifted
    if (activeValid && activeDot < FINE_DOT && now - this.lastSortSent >= 1000 / this.actor.sortHz) {
      this.dispatchSort(active, cameraBack, now);
      return;
    }

    // 4. Pre-sort remaining resident slots
    for (let step = lookahead; step < N; step++) {
      const idx = ((currentIdx + step * dir) % N + N) % N;
      const slot = this.findSlotForFrame(idx);
      if (!slot || slot === active || slot.uploading) continue;
      if (this.dotBack(cameraBack, slot.sortedBack) < STALE_DOT) {
        this.dispatchSort(slot, cameraBack, now);
        return;
      }
    }
  }

  updateViewReadyMetrics(currentIdx, dir) {
    const N = this.frameCount;
    const targetSlots = Math.min(N, this.slots.length);
    let warmedSlots = 0;
    for (let step = 0; step < targetSlots; step++) {
      const idx = ((currentIdx + step * dir) % N + N) % N;
      const slot = this.findSlotForFrame(idx);
      if (slot && !slot.uploading && this.dotBack(this.actor.camera.back, slot.sortedBack) >= 0.99) {
        warmedSlots++;
      }
    }
    const activeReady = !!this.activeSlot && !this.activeSlot.uploading && this.activeSlot.frameIndex >= 0 &&
      this.dotBack(this.actor.camera.back, this.activeSlot.sortedBack) >= 0.99;
    this.viewReady = this.hasRealCamera && activeReady && warmedSlots === targetSlots;
    Object.assign(this.actor.metrics, {
      viewReady: this.viewReady,
      warmedSlots,
      targetSlots,
    });
  }

  prewarmFrame(view, anchor, height, yaw, now, surface = null, alignment = 'surface', orientation = {}) {
    const actor = this.actor;
    if (!actor.metrics.ready || this.disposed) return;

    this.applyPendingSort(now);

    const N = this.frameCount;
    const fps = this.fps;
    const duration = N / fps;
    this.sequence.duration = duration;
    if (!(actor.time >= 0 && actor.time < duration)) {
      actor.time = ((actor.time % duration) + duration) % duration;
    }
    const currentIdx = Math.min(N - 1, Math.floor(actor.time * fps));
    const dir = actor.playbackRate >= 0 ? 1 : -1;

    const model = actorTransform(actor.config, anchor, height, yaw, surface, alignment, orientation);
    actor.camera = localCamera(model, view);
    this.hasRealCamera = true;

    this.stepUploads(currentIdx, dir, 8);
    const resident = this.findSlotForFrame(currentIdx);
    if (resident && resident !== this.activeSlot) {
      this.activateSlot(resident);
    }
    this.syncGpuMlp(actor.camera.eye, now);
    this.pumpPrefetch(currentIdx);
    this.requestNextSort(currentIdx, dir, actor.camera.back, now);
    this.updateViewReadyMetrics(currentIdx, dir);
  }

  prepareFrame(view, anchor, height, yaw, now, surface = null, alignment = 'surface', opacity = 1, orientation = {}) {
    const actor = this.actor;
    if (!actor.metrics.ready || this.disposed) return null;

    this.applyPendingSort(now);

    const N = this.frameCount;
    const fps = this.fps;
    const duration = N / fps;
    this.sequence.duration = duration;

    if (!(actor.time >= 0 && actor.time < duration)) {
      actor.time = ((actor.time % duration) + duration) % duration;
    }
    let currentIdx = Math.min(N - 1, Math.floor(actor.time * fps));
    const dir = actor.playbackRate >= 0 ? 1 : -1;

    this.stepUploads(currentIdx, dir);

    if (actor.last !== null && actor.playing && actor.playbackRate !== 0) {
      const elapsed = Math.min(0.1, Math.max(0, (now - actor.last) / 1000));
      const rawNext = actor.playbackPosition + elapsed * actor.playbackRate;
      const candidateTime = ((rawNext % duration) + duration) % duration;
      const candidateIdx = Math.min(N - 1, Math.floor(candidateTime * fps));
      if (candidateIdx === currentIdx) {
        actor.playbackPosition = rawNext >= 0 ? rawNext : candidateTime;
        actor.time = candidateTime;
      } else {
        const candidateSlot = this.findSlotForFrame(candidateIdx);
        const stepIdx = ((currentIdx + dir) % N + N) % N;
        const stepSlot = stepIdx !== candidateIdx ? this.findSlotForFrame(stepIdx) : candidateSlot;
        if (candidateSlot) {
          actor.playbackPosition = rawNext >= 0 ? rawNext : candidateTime;
          actor.time = candidateTime;
          currentIdx = candidateIdx;
          this.activateSlot(candidateSlot);
        } else if (stepSlot) {
          const nextTime = (stepIdx + (dir > 0 ? 0.01 : 0.99)) / fps;
          const stepDelta = dir > 0 ? ((nextTime - actor.time + duration) % duration) : -((actor.time - nextTime + duration) % duration);
          actor.playbackPosition = Math.max(0, actor.playbackPosition + stepDelta);
          actor.time = nextTime;
          currentIdx = stepIdx;
          this.activateSlot(stepSlot);
        } else {
          const holdTime = (currentIdx + (dir > 0 ? 0.999 : 0.001)) / fps;
          actor.playbackPosition = Math.max(0, actor.playbackPosition + (holdTime - actor.time));
          actor.time = holdTime;
        }
      }
    }
    actor.last = now;

    const resident = this.findSlotForFrame(currentIdx);
    if (resident && resident !== this.activeSlot) {
      this.activateSlot(resident);
    }

    this.pumpPrefetch(currentIdx);

    const model = actorTransform(actor.config, anchor, height, yaw, surface, alignment, orientation);
    actor.camera = localCamera(model, view);
    this.hasRealCamera = true;

    // Run GPU MLP once per display frame on primary eye (before stereo eye draws)
    this.syncGpuMlp(actor.camera.eye, now);

    // Run depth sort once per display frame on primary back vector
    this.requestNextSort(currentIdx, dir, actor.camera.back, now);
    this.updateViewReadyMetrics(currentIdx, dir);

    const activeIdx = this.activeSlot?.frameIndex >= 0 ? this.activeSlot.frameIndex : currentIdx;
    const sourceFrame = this.sequence.frames[activeIdx]?.sourceFrame ?? activeIdx;
    Object.assign(actor.metrics, {
      time: +actor.time.toFixed(3),
      playbackPosition: actor.playbackPosition,
      duration,
      fps,
      frameCount: N,
      currentFrame: activeIdx,
      sourceFrame,
      segment: activeIdx,
      anchors: this.activeSlot?.resource.anchorCount ?? 0,
      drawnFrames: actor.renderer.drawnFrames,
      playing: actor.playing,
      sortHz: actor.renderer.sortHz,
      appearanceHz: this.appearanceHz,
      mlpExpandMs: this.lastExpandMs,
      mlpAppearanceMs: this.lastAppearanceMs,
      mlpExpands: this.mlpExpands,
      mlpAppearanceUpdates: this.mlpAppearanceUpdates,
      mlpImmediateUpdates: this.mlpImmediateUpdates,
      points: actor.renderer.resource?.active ?? 0,
      shCoeffs: 0,
      gpuTextureMiB: +(actor.renderer.gpuBytes / 1048576).toFixed(1),
    });

    return {
      slot: actor.renderer.anchorEngine?.activeResource,
      model,
      local: 0,
      time: actor.time,
      opacity,
      sampledGeometry: this.activeSlot?.resource.sampledGeometry ?? actor.config.sampledGeometry ?? null,
    };
  }

  seek(time) {
    const actor = this.actor;
    if (!actor.metrics.ready || !Number.isFinite(time) || this.disposed) return;
    const N = this.frameCount;
    const fps = this.fps;
    const duration = N / fps;
    const clamped = Math.max(0, Math.min(duration - 1e-4, time));
    actor.time = clamped;
    actor.playbackPosition = clamped;
    actor.last = null;

    const dir = actor.playbackRate >= 0 ? 1 : -1;
    const targetIdx = Math.min(N - 1, Math.floor(clamped * fps));
    const scheduled = this.findSlotForFrame(targetIdx) || this.uploadJob?.targetFrame === targetIdx ||
      this.decodedQueue.has(targetIdx) || this.inFlightDecodes.has(targetIdx);
    if (this.sequence.reader && !scheduled && targetIdx !== this.targetFrameHint) {
      this.sequence.reader.abort();
      this.inFlightDecodes.clear();
      this.decodedQueue.clear();
    }
    const slot = this.findSlotForFrame(targetIdx);
    if (slot) {
      this.activateSlot(slot);
      this.syncGpuMlp(actor.camera.eye, performance.now());
    }
    this.pumpPrefetch(targetIdx);
    this.requestNextSort(targetIdx, dir, actor.camera.back, performance.now());
    this.updateViewReadyMetrics(targetIdx, dir);

    const activeIdx = this.activeSlot?.frameIndex >= 0 ? this.activeSlot.frameIndex : targetIdx;
    Object.assign(actor.metrics, {
      time: +actor.time.toFixed(3),
      playbackPosition: actor.playbackPosition,
      currentFrame: activeIdx,
      sourceFrame: this.sequence.frames[activeIdx]?.sourceFrame ?? activeIdx,
      segment: activeIdx,
    });
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.sequence.reader?.abort();
    const abort = new DOMException('Disposed', 'AbortError');
    for (const [, pending] of this.pendingDecodes) pending.reject(abort);
    for (const [, pending] of this.pendingSorts) pending.reject(abort);
    this.pendingDecodes.clear();
    this.pendingSorts.clear();
    this.inFlightDecodes.clear();
    this.decodedQueue.clear();
    this.uploadJob = null;
    this.pendingSortResult = null;
    for (const entry of this.decodeWorkers) entry.worker.terminate();
    this.decodeWorkers = [];
    this.sortWorker?.terminate();
    this.sortWorker = null;
    if (this.slots.length && this.actor.renderer) {
      this.actor.renderer.releaseAnchorSlots(this.slots.map(s => s.resource));
    }
    this.slots = [];
    this.activeSlot = null;
    this.expandedKey = null;
  }
}

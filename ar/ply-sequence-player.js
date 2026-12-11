import {actorTransform, localCamera} from './actor.js';

function isConstrainedXrDevice() {
  const ua = globalThis.navigator?.userAgent || '';
  const mem = globalThis.navigator?.deviceMemory;
  return /Android|Mobile|PICO|Quest|Oculus|VR/i.test(ua) || (Number.isFinite(mem) && mem <= 6);
}

export class PlySequenceController {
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
    const workerUrl = new URL('./ply-sequence-worker.js?v=44', import.meta.url);
    const maxDecode = isConstrainedXrDevice() ? 2 : 4;
    const decodeCount = Math.min(maxDecode, Math.max(2, (globalThis.navigator?.hardwareConcurrency || 4) - 2));
    for (let i = 0; i < decodeCount; i++) {
      const worker = new Worker(workerUrl);
      const entry = { worker, busyCount: 0 };
      worker.onerror = event => {
        const err = new Error(event.message || 'PLY 解码 Worker 出错');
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
        if (data.type === 'error') pending.reject(new Error(data.message || 'PLY 解码失败'));
        else pending.resolve(data);
      };
      this.decodeWorkers.push(entry);
    }

    this.sortWorker = new Worker(workerUrl);
    this.sortWorker.onerror = event => {
      const err = new Error(event.message || 'PLY 排序 Worker 出错');
      for (const [, pending] of this.pendingSorts) pending.reject(err);
      this.pendingSorts.clear();
      this.sortBusy = false;
      if (this.actor.metrics.ready && !this.disposed) this.actor.runtimeError(err);
    };
    this.sortWorker.onmessage = ({ data }) => {
      const pending = this.pendingSorts.get(data.requestId);
      if (!pending) return;
      this.pendingSorts.delete(data.requestId);
      if (data.type === 'error') pending.reject(new Error(data.message || 'PLY 排序失败'));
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

  decodeFrame(frameIndex, cameraBack, needCalibration = false) {
    if (this.disposed) return Promise.reject(new DOMException('Disposed', 'AbortError'));
    const frame = this.sequence.frames[frameIndex];
    if (!frame) return Promise.reject(new Error(`帧索引越界: ${frameIndex}`));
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
        type: 'decode',
        requestId,
        frameIndex,
        codec: frame.codec || this.sequence.codec || 'ply',
        file: frame.file,
        offset: frame.offset,
        byteLength: frame.byteLength,
        cameraBack: [...cameraBack],
        needCalibration,
      });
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
    const targetFrame = decoded.frameIndex;
    this.registerSlotInSortWorker(slot, targetFrame, decoded);
    try {
      await this.actor.renderer.uploadStaticSlot(slot.resource, decoded, onProgress);
      if (this.disposed) return;
      slot.frameIndex = targetFrame;
      slot.sortedBack = [...cameraBack];
    } finally {
      slot.uploading = false;
    }
  }

  activateSlot(slot) {
    if (!slot || this.disposed) return;
    this.activeSlot = slot;
    slot.lastUsed = performance.now();
    this.actor.renderer.useResident(slot.resource);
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
    if (!N) throw new Error('3DGS 序列没有可用帧');
    this.spawnWorkers();

    const frame0Info = this.sequence.frames[0];
    const initialDecodeCount = Math.min(N, 3);
    actor.failureStage = 'download';
    actor.report('config', { state: 'done', detail: `${this.sequence.name} · ${N} 帧` });
    actor.report('download', { completed: 0, total: this.sequence.totalBytes, detail: `正在并行准备前 ${initialDecodeCount} 帧…` });

    const back0 = [...actor.camera.back];
    actor.failureStage = 'decode';
    const initialDecoded = await Promise.all(
      Array.from({ length: initialDecodeCount }, (_, k) => this.decodeFrame(k, back0, k === 0))
    );
    if (this.disposed) return;

    const decoded0 = initialDecoded[0];
    actor.config = {
      ...decoded0.calibration,
      groundingTime: 0,
      local: true,
    };

    const constrained = isConstrainedXrDevice();
    const highMem = !constrained && (globalThis.navigator?.deviceMemory ?? 4) >= 6;
    const capRows = Math.max(decoded0.rows, Math.ceil(decoded0.rows * 1.15));
    const shCapRows = decoded0.shCoeffs > 0 ? Math.max(decoded0.shRows, Math.ceil(decoded0.shRows * 1.15)) : 0;
    const attrBytesPerTexel = decoded0.halfFloat ? 8 : 16;
    const slotBytes = decoded0.quantized
      ? (1024 * capRows * 20 + 1024 * shCapRows * 4 + 4096)
      : (1024 * capRows * (16 + 3 * attrBytesPerTexel) + 1024 * shCapRows * attrBytesPerTexel);
    const budgetBytes = (constrained ? 140 : highMem ? 320 : 200) * 1048576;
    const budgetSlots = Math.max(2, Math.floor(budgetBytes / Math.max(1, slotBytes)));
    const maxSlots = constrained
      ? (decoded0.quantized ? 14 : 12)
      : (decoded0.quantized ? 16 : (decoded0.shCoeffs === 0 ? 20 : 14));
    let poolSize;
    if (Number.isSafeInteger(this.sequence.maxSlots) && this.sequence.maxSlots >= 1) {
      poolSize = Math.min(N, this.sequence.maxSlots);
    } else {
      poolSize = Math.min(N, maxSlots, budgetSlots);
    }
    const initialBuffer = Math.min(initialDecodeCount, poolSize);

    for (let i = 0; i < poolSize; i++) {
      this.slots.push({
        slotId: i,
        frameIndex: -1,
        lastUsed: 0,
        sortedBack: null,
        uploading: false,
        uploadGen: 0,
        resource: actor.renderer.createStaticSlot(),
      });
    }

    actor.failureStage = 'render';
    for (let k = 0; k < initialBuffer; k++) {
      if (this.disposed) return;
      await this.uploadToSlot(this.slots[k], initialDecoded[k], back0, ({ completed, total }) => {
        actor.report('render', { completed, total, detail: `准备第 ${k + 1}/${initialBuffer} 帧画面…` });
      });
      if (k === 0 && !this.disposed) this.activateSlot(this.slots[0]);
    }
    if (this.disposed) return;

    for (let k = initialBuffer; k < initialDecoded.length; k++) {
      this.decodedQueue.set(k, { decoded: initialDecoded[k], cameraBack: [...back0] });
    }

    actor.report('download', { state: 'done', completed: this.sequence.totalBytes, total: this.sequence.totalBytes, detail: '本地序列读取就绪' });
    actor.report('decode', { state: 'done', completed: initialBuffer, total: initialBuffer, detail: `已预解码 ${initialBuffer} 帧` });
    actor.report('render', { state: 'done', completed: initialBuffer, total: initialBuffer, detail: '画面已就绪' });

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
      points: decoded0.visibleCount,
      modelCount: decoded0.count,
      shCoeffs: decoded0.shCoeffs,
      sortMs: decoded0.sortMs,
      gpuTextureMiB: +(actor.renderer.gpuBytes / 1048576).toFixed(1),
    });

    if (!this.hasRealCamera && decoded0.calibration?.sourceFront) {
      actor.camera = { ...actor.camera, back: [...decoded0.calibration.sourceFront] };
    }

    actor.report('ready', {
      state: 'done',
      detail: `${actor.content?.name || this.sequence.name}已就绪 · ${N} 帧 (${this.fps} fps)`,
    });

    this.pumpPrefetch(0);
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
          this.inFlightDecodes.delete(nextIdx);
          if (this.disposed) return;
          this.decodedQueue.set(nextIdx, { decoded, cameraBack });
          this.pumpPrefetch(this.targetFrameHint);
        })
        .catch(error => {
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
        this.registerSlotInSortWorker(slot, targetFrame, decoded);
        try {
          const glJob = renderer.beginStaticSlotUpload(slot.resource, decoded);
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
          const status = renderer.stepStaticSlotUpload(this.uploadJob.glJob, remaining, false);
          if (status.done) {
            const { slot, targetFrame, cameraBack } = this.uploadJob;
            slot.frameIndex = targetFrame;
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
      this.actor.renderer.uploadOrderImmediate(targetSlot.resource, msg.order);
      targetSlot.sortedBack = msg.sentBack;
      Object.assign(this.actor.metrics, {
        sortMs: msg.ms,
        roundTripMs: +(now - msg.sentAt).toFixed(2),
        points: targetSlot.resource.active,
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
    const STALE_DOT = 0.995;
    const FINE_DOT = 0.9999;

    const active = this.activeSlot;
    if (active && !active.uploading && active.frameIndex >= 0) {
      const dot = this.dotBack(cameraBack, active.sortedBack);
      if (dot < STALE_DOT) {
        this.dispatchSort(active, cameraBack, now);
        return;
      }
      if (dot < FINE_DOT && now - this.lastSortSent >= 1000 / this.actor.sortHz) {
        this.dispatchSort(active, cameraBack, now);
        return;
      }
    }

    const N = this.frameCount;
    for (let step = 0; step < N; step++) {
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
      drawnFrames: actor.renderer.drawnFrames,
      playing: actor.playing,
      sortHz: actor.renderer.sortHz,
      points: this.activeSlot?.resource.active ?? 0,
      shCoeffs: this.activeSlot?.resource.shCoeffs ?? 0,
      gpuTextureMiB: +(actor.renderer.gpuBytes / 1048576).toFixed(1),
    });

    return {
      model,
      local: 0,
      time: actor.time,
      opacity,
      sampledGeometry: this.activeSlot?.resource.sampledGeometry ?? null,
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
    const slot = this.findSlotForFrame(targetIdx);
    if (slot) {
      this.activateSlot(slot);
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
      this.actor.renderer.releaseResidents(this.slots.map(s => s.resource));
    }
    this.slots = [];
    this.activeSlot = null;
  }
}

import {actorTransform, localCamera} from './actor.js';
import {fitSogFloor, contactPatches} from './sog-floor.js';

export const URGENT_ACTIVE_DOT = 0.94;
export const UPCOMING_DOT = 0.96;
export const STALE_DOT = 0.995;
export const FINE_DOT = 0.9999;
export const SWITCH_MIN_DOT = 0.85;
export const SWITCH_HOLD_MAX_MS = 120;
export const UPCOMING_LOOKAHEAD = 3;
export const MAX_PENDING_SORTS = 4;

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
    this.pendingSortResults = new Map();
    this.sortBusy = false;
    this.lastSortSent = -Infinity;
    this.lastSortDir = 1;
    this.lastFrameNow = 0;
    this.pendingSwitchIdx = -1;
    this.switchHoldSince = null;
    this.targetFrameHint = 0;
    this.hasRealCamera = false;
    this.viewReady = false;
    this.poolTopology = null;
    this.stats = {
      sortsRequested: 0,
      sortsDispatched: 0,
      sortsSkippedBusy: 0,
      sortsSkippedByWorker: 0,
      sortsDroppedStale: 0,
      decodeSorts: 0,
      evictions: 0,
      frameSwitches: 0,
      holdFrames: 0,
      holdReleasedTimeout: 0,
      activeOrderUploads: 0,
      lookaheadOrderUploads: 0,
      activeOrderUploadBytes: 0,
      lookaheadOrderUploadBytes: 0,
      slotUploadBytes: 0,
    };
    this.lastPrepareStats = {
      targetFrame: 0,
      presentedFrame: 0,
      sourceFrame: 0,
      held: false,
      repeatedDueToUnready: false,
      stepUploadBytes: 0,
      stepUploadMs: 0,
      applySortMs: 0,
      activeOrderUploaded: false,
    };
  }

  dotBack(a, b) {
    if (!a || !b) return -1;
    return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  }

  effectiveSortedBack(slot) {
    if (!slot || slot.uploading || slot.frameIndex < 0) return null;
    const pending = this.pendingSortResults.get(slot.slotId);
    if (pending && pending.frameIndex === slot.frameIndex && pending.uploadGen === slot.uploadGen) {
      return pending.sentBack;
    }
    return slot.sortedBack;
  }

  markSwitchHold(frameIndex, now) {
    if (this.switchHoldSince === null) {
      this.switchHoldSince = now;
    }
    this.pendingSwitchIdx = frameIndex;
  }

  clearSwitchHold() {
    this.pendingSwitchIdx = -1;
    this.switchHoldSince = null;
  }

  canActivateSlot(slot, cameraBack, now) {
    if (!slot || slot.uploading || slot.frameIndex < 0) return false;
    if (!this.hasRealCamera) return true;
    const active = this.activeSlot;
    if (!active || active === slot || active.uploading || active.frameIndex < 0) return true;
    const slotDot = this.dotBack(cameraBack, slot.sortedBack);
    if (slotDot >= SWITCH_MIN_DOT) return true;
    const activeDot = this.dotBack(cameraBack, active.sortedBack);
    if (activeDot <= slotDot + 0.05) return true;
    if (this.switchHoldSince !== null && now - this.switchHoldSince >= SWITCH_HOLD_MAX_MS) {
      this.stats.holdReleasedTimeout++;
      return true;
    }
    return false;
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
    const phone = isMobilePhone();
    const maxDecode = phone ? 1 : (isConstrainedXrDevice() ? 2 : 4);
    const decodeCount = phone ? 1 : Math.min(maxDecode, Math.max(2, (globalThis.navigator?.hardwareConcurrency || 4) - 2));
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
        if (data.type === 'error') pending.reject(Object.assign(new Error(data.message || 'PLY 解码失败'), { name: data.errorName || 'Error' }));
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
        type: 'decode',
        payload,
        ...(this.actor.bench?.plyHalf === false ? { forceFloat32: true } : {}),
        requestId,
        frameIndex,
        codec: frame.codec || this.sequence.codec || 'ply',
        filterIsolated: this.sequence.filterIsolated === true,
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
    if (this.sogFloor) slot.contactPatches = contactPatches(decoded, this.sogFloor);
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
    this.pendingSortResults.delete(slot.slotId);
    const targetFrame = decoded.frameIndex;
    this.registerSlotInSortWorker(slot, targetFrame, decoded);
    try {
      const uploadedAt0 = performance.now();
      slot.resource.orderMeta = {
        requestId: 0,
        frameIndex: targetFrame,
        sourceFrame: this.sequence.frames[targetFrame]?.sourceFrame ?? targetFrame,
        uploadGen: slot.uploadGen,
        purpose: 'decoded-initial',
        cameraBack: [...cameraBack],
        requestedAt: uploadedAt0,
        receivedAt: uploadedAt0,
        sortWorkerMs: decoded.sortMs ?? 0,
      };
      await this.actor.renderer.uploadStaticSlot(slot.resource, decoded, onProgress);
      if (this.disposed) return;
      slot.frameIndex = targetFrame;
      slot.sortedBack = [...cameraBack];
      this.stats.decodeSorts++;
    } finally {
      slot.uploading = false;
    }
  }

  activateSlot(slot) {
    if (!slot || this.disposed) return;
    if (this.activeSlot && this.activeSlot !== slot) this.stats.frameSwitches++;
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
    if (!N) throw new Error('3DGS 序列没有可用帧');
    this.spawnWorkers();

    const phone = isMobilePhone();
    const constrained = isConstrainedXrDevice();
    const frame0Info = this.sequence.frames[0];
    const initialDecodeCount = Math.min(N, constrained ? 2 : 3);
    actor.failureStage = 'download';
    actor.report('config', { state: 'done', detail: `${this.sequence.name} · ${N} 帧` });
    actor.report('download', { completed: 0, total: this.sequence.totalBytes, detail: `正在准备前 ${initialDecodeCount} 帧…` });

    const back0 = [...actor.camera.back];
    actor.failureStage = 'decode';
    let initialDecoded;
    if (constrained) {
      initialDecoded = [];
      for (let k = 0; k < initialDecodeCount; k++) {
        if (this.disposed) return;
        const decoded = await this.decodeFrame(k, back0, k === 0);
        if (this.disposed) return;
        initialDecoded.push(decoded);
      }
    } else {
      initialDecoded = await Promise.all(
        Array.from({ length: initialDecodeCount }, (_, k) => this.decodeFrame(k, back0, k === 0))
      );
    }
    if (this.disposed) return;

    const decoded0 = initialDecoded[0];
    this.sogFloor = (this.sequence.reader || this.sequence.fitSogFloor === true) ? fitSogFloor(this.sequence, initialDecoded) : null;
    actor.config = {
      ...(this.sogFloor ?? decoded0.calibration),
      groundingTime: 0,
      ...this.sequence.actorCalibration,
      local: true,
    };

    const highMem = !constrained && (globalThis.navigator?.deviceMemory ?? 4) >= 6;
    let peakPoints = decoded0.count;
    for (const f of this.sequence.frames) {
      if (Number.isFinite(f.points) && f.points > peakPoints) peakPoints = f.points;
    }
    const peakRows = Math.max(decoded0.rows, Math.ceil(peakPoints / 1024));
    const capRows = Math.max(peakRows, Math.ceil(peakRows * 1.15));
    const peakShRows = decoded0.shCoeffs > 0
      ? (decoded0.chunk4dv
        ? Math.max(decoded0.shRows, Math.ceil((peakPoints * decoded0.shCoeffs * 3) / 4096))
        : decoded0.quantized
        ? decoded0.shRows
        : Math.max(decoded0.shRows, Math.ceil((peakPoints * decoded0.shStride) / 1024)))
      : 0;
    const shCapRows = peakShRows > 0 ? Math.max(peakShRows, Math.ceil(peakShRows * 1.15)) : 0;
    const peakChunkRows = decoded0.chunk4dv
      ? Math.max(decoded0.chunkRows, Math.ceil(Math.ceil(peakPoints / 256) / 256))
      : 0;
    const chunkCapRows = peakChunkRows > 0 ? Math.max(peakChunkRows, Math.ceil(peakChunkRows * 1.15)) : 0;
    const attrBytesPerTexel = decoded0.halfFloat ? 8 : 16;
    const isCompact = !!(decoded0.quantized || decoded0.chunk4dv);
    const slotBytes = decoded0.chunk4dv
      ? (1024 * capRows * 16 + 1280 * chunkCapRows * 16 + 1024 * shCapRows * 4)
      : decoded0.quantized
      ? (1024 * capRows * 20 + 1024 * shCapRows * 4 + 4096)
      : (1024 * capRows * (16 + 3 * attrBytesPerTexel) + 1024 * shCapRows * attrBytesPerTexel);
    const budgetBytes = (phone ? 72 : constrained ? 140 : highMem ? 320 : 200) * 1048576;
    const budgetSlots = Math.max(2, Math.floor(budgetBytes / Math.max(1, slotBytes)));
    const maxSlots = phone
      ? (isCompact ? 8 : 6)
      : constrained
      ? (isCompact ? 14 : 12)
      : (isCompact ? 16 : (decoded0.shCoeffs === 0 ? 20 : 14));
    let poolSize;
    if (Number.isSafeInteger(this.sequence.maxSlots) && this.sequence.maxSlots >= 1) {
      poolSize = phone
        ? Math.min(N, this.sequence.maxSlots, maxSlots, budgetSlots)
        : Math.min(N, this.sequence.maxSlots);
    } else {
      poolSize = Math.min(N, maxSlots, budgetSlots);
    }
    const initialBuffer = Math.min(initialDecodeCount, poolSize);
    this.poolTopology = {
      poolSize,
      decodeCount: this.decodeWorkers.length,
      budgetBytes,
      slotBytes,
      peakPoints,
      maxSlots: this.sequence.maxSlots ?? null,
      frameCount: N,
      quantized: !!decoded0.quantized,
      chunk4dv: !!decoded0.chunk4dv,
      halfFloat: !!decoded0.halfFloat,
      constrained,
      phone,
    };
    globalThis.__xrRecorder?.mark?.('ply-seq-pool',{name:this.sequence.name,frames:N,poolSize,slotMiB:+(slotBytes/1048576).toFixed(2),quantized:!!decoded0.quantized,chunk4dv:!!decoded0.chunk4dv,halfFloat:!!decoded0.halfFloat,points:decoded0.count,peakPoints,shCoeffs:decoded0.shCoeffs,constrained},true);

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
      poolTopology: this.poolTopology,
    });

    if (!this.hasRealCamera && decoded0.calibration?.sourceFront) {
      actor.camera = { ...actor.camera, back: [...decoded0.calibration.sourceFront] };
    }

    actor.report('ready', {
      state: 'done',
      detail: `${actor.content?.name || this.sequence.name}已就绪 · ${N} 帧 (${this.fps} fps)`,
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
    let stepBytesTotal = 0;
    while (performance.now() - startMs < budgetMs) {
      if (!this.uploadJob) {
        if (!this.decodedQueue.size) break;
        const targetFrame = this.pickNextDecodedFrame(currentIdx, dir);
        if (targetFrame < 0) break;
        const slot = this.pickEvictSlot(currentIdx, dir);
        if (!slot) break;
        const evictedFrame = slot.frameIndex;
        if (evictedFrame >= 0) {
          const N = this.frameCount;
          const evictAhead = (((evictedFrame - currentIdx) * dir) % N + N) % N;
          const targetAhead = (((targetFrame - currentIdx) * dir) % N + N) % N;
          if (evictAhead <= targetAhead) break;
          this.stats.evictions++;
          this.actor.onTelemetry?.({ kind: 'evict', pipeline: this.sequence.codec, slotId: slot.slotId, evictedFrame, targetFrame, at: performance.now() });
        }

        const { decoded, cameraBack } = this.decodedQueue.get(targetFrame);
        this.decodedQueue.delete(targetFrame);
        slot.frameIndex = -1;
        slot.sortedBack = null;
        slot.uploading = true;
        slot.uploadGen++;
        this.pendingSortResults.delete(slot.slotId);
        this.registerSlotInSortWorker(slot, targetFrame, decoded);
        try {
          const tMeta = performance.now();
          slot.resource.orderMeta = {
            requestId: 0,
            frameIndex: targetFrame,
            sourceFrame: this.sequence.frames[targetFrame]?.sourceFrame ?? targetFrame,
            uploadGen: slot.uploadGen,
            purpose: 'decoded-initial',
            cameraBack: [...cameraBack],
            requestedAt: tMeta,
            receivedAt: tMeta,
            sortWorkerMs: decoded.sortMs ?? 0,
          };
          const glJob = renderer.beginStaticSlotUpload(slot.resource, decoded);
          this.uploadJob = { slot, targetFrame, cameraBack, glJob, startedAt: tMeta, sortMs: decoded.sortMs ?? 0 };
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
          stepBytesTotal += status.stepBytes || 0;
          this.stats.slotUploadBytes += status.stepBytes || 0;
          if (status.done) {
            const { slot, targetFrame, cameraBack, startedAt, sortMs } = this.uploadJob;
            slot.frameIndex = targetFrame;
            slot.sortedBack = [...cameraBack];
            slot.uploading = false;
            this.uploadJob = null;
            this.stats.decodeSorts++;
            const doneAt = performance.now();
            this.actor.onTelemetry?.({ kind: 'slot-upload', pipeline: this.sequence.codec, slotId: slot.slotId, frameIndex: targetFrame, bytes: status.total, wallMs: doneAt - startedAt, decodeSortMs: sortMs, at: doneAt });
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
    this.lastPrepareStats.stepUploadBytes = stepBytesTotal;
    this.lastPrepareStats.stepUploadMs = performance.now() - startMs;
  }

  applyPendingSort() {
    this.lastPrepareStats.applySortMs = 0;
    this.lastPrepareStats.activeOrderUploaded = false;
    if (!this.pendingSortResults.size) return;
    const tStart = performance.now();
    const results = [...this.pendingSortResults.values()];
    this.pendingSortResults.clear();
    const nowMs = performance.now();
    for (const msg of results) {
      const targetSlot = this.slots[msg.slotId];
      if (targetSlot && !targetSlot.uploading && targetSlot.frameIndex === msg.frameIndex && targetSlot.uploadGen === msg.uploadGen) {
        const isActive = targetSlot === this.activeSlot;
        const orderMeta = {
          requestId: msg.requestId,
          slotId: msg.slotId,
          frameIndex: msg.frameIndex,
          sourceFrame: this.sequence.frames[msg.frameIndex]?.sourceFrame ?? msg.frameIndex,
          uploadGen: msg.uploadGen,
          purpose: isActive ? 'active' : 'lookahead',
          cameraBack: msg.sentBack,
          requestedAt: msg.sentAt,
          receivedAt: msg.receivedAt,
          sortWorkerMs: msg.ms,
        };
        const orderUploadMs = this.actor.renderer.uploadOrderImmediate(targetSlot.resource, msg.order, orderMeta);
        const appliedAt = performance.now();
        const applyLatencyMs = Math.max(0, tStart - msg.receivedAt);
        const roundTripMs = +Math.max(0, appliedAt - msg.sentAt).toFixed(2);
        targetSlot.sortedBack = msg.sentBack;
        if (isActive) {
          this.stats.activeOrderUploads++;
          this.stats.activeOrderUploadBytes += msg.order.byteLength;
          this.lastPrepareStats.activeOrderUploaded = true;
        } else {
          this.stats.lookaheadOrderUploads++;
          this.stats.lookaheadOrderUploadBytes += msg.order.byteLength;
        }
        this.actor.onTelemetry?.({
          kind: 'sort',
          pipeline: this.sequence.codec,
          purpose: orderMeta.purpose,
          slotId: msg.slotId,
          frameIndex: msg.frameIndex,
          requestId: msg.requestId,
          sortWorkerMs: msg.ms,
          orderUploadMs,
          applyLatencyMs,
          roundTripMs,
          active: targetSlot.resource.active,
          applied: true,
          at: appliedAt,
        });
        Object.assign(this.actor.metrics, {
          sortMs: msg.ms,
          roundTripMs,
          points: this.activeSlot?.resource.active ?? targetSlot.resource.active,
        });
      } else {
        this.stats.sortsDroppedStale++;
      }
    }
    this.lastPrepareStats.applySortMs = performance.now() - tStart;
  }

  dispatchSort(slot, cameraBack, now) {
    const slotId = slot.slotId;
    const frameIndex = slot.frameIndex;
    const uploadGen = slot.uploadGen;
    const sentBack = [...cameraBack];
    const sentAt = performance.now();
    const requestId = this.requestSeq + 1;
    this.sortBusy = true;
    this.lastSortSent = now;
    this.stats.sortsDispatched++;

    this.sortSlot(slot, sentBack)
      .then(msg => {
        if (this.disposed) return;
        if (msg.type === 'sort-skipped') {
          this.stats.sortsSkippedByWorker++;
          return;
        }
        if (msg.type !== 'sorted') return;
        const curSlot = this.slots[slotId];
        if (curSlot && !curSlot.uploading && curSlot.frameIndex === frameIndex && curSlot.uploadGen === uploadGen) {
          this.pendingSortResults.set(slotId, { requestId, slotId, frameIndex, uploadGen, sentBack, sentAt, receivedAt: performance.now(), order: msg.order, ms: msg.ms });
        } else {
          this.stats.sortsDroppedStale++;
        }
      })
      .catch(error => {
        if (!this.disposed && error?.name !== 'AbortError') {
          this.actor.runtimeError(error);
        }
      })
      .finally(() => {
        this.sortBusy = false;
        if (
          !this.disposed &&
          this.hasRealCamera &&
          this.actor.metrics.ready &&
          this.pendingSortResults.size < Math.min(MAX_PENDING_SORTS, this.slots.length)
        ) {
          this.requestNextSort(this.targetFrameHint, this.lastSortDir, this.actor.camera.back, this.lastFrameNow);
        }
      });
  }

  requestNextSort(currentIdx, dir, cameraBack, now) {
    this.lastSortDir = dir;
    if (Number.isFinite(now)) this.lastFrameNow = now;
    if (this.disposed) return;
    if (this.sortBusy) {
      this.stats.sortsSkippedBusy++;
      return;
    }
    this.stats.sortsRequested++;

    const N = this.frameCount;
    const active = this.activeSlot;

    // Priority 1: Active slot urgently stale (> ~20 deg off) -> re-sort immediately
    if (active && !active.uploading && active.frameIndex >= 0) {
      if (this.dotBack(cameraBack, this.effectiveSortedBack(active)) < URGENT_ACTIVE_DOT) {
        this.dispatchSort(active, cameraBack, now);
        return;
      }
    }

    // Priority 2: Held switch target or imminent upcoming frames (< UPCOMING_DOT) must not starve
    if (this.pendingSwitchIdx >= 0) {
      const heldSlot = this.findSlotForFrame(this.pendingSwitchIdx);
      if (heldSlot && heldSlot !== active && !heldSlot.uploading && this.dotBack(cameraBack, this.effectiveSortedBack(heldSlot)) < UPCOMING_DOT) {
        this.dispatchSort(heldSlot, cameraBack, now);
        return;
      }
    }
    const lookaheadSteps = Math.min(UPCOMING_LOOKAHEAD, N - 1);
    for (let step = 1; step <= lookaheadSteps; step++) {
      const idx = ((currentIdx + step * dir) % N + N) % N;
      const slot = this.findSlotForFrame(idx);
      if (slot && slot !== active && !slot.uploading && this.dotBack(cameraBack, this.effectiveSortedBack(slot)) < UPCOMING_DOT) {
        this.dispatchSort(slot, cameraBack, now);
        return;
      }
    }

    // Priority 3: Active normal / fine tracking
    if (active && !active.uploading && active.frameIndex >= 0) {
      const dot = this.dotBack(cameraBack, this.effectiveSortedBack(active));
      if (dot < STALE_DOT) {
        this.dispatchSort(active, cameraBack, now);
        return;
      }
      if (dot < FINE_DOT && now - this.lastSortSent >= 1000 / this.actor.sortHz) {
        this.dispatchSort(active, cameraBack, now);
        return;
      }
    }

    // Priority 4: Remaining lookahead slots in ring buffer
    for (let step = 0; step < N; step++) {
      const idx = ((currentIdx + step * dir) % N + N) % N;
      const slot = this.findSlotForFrame(idx);
      if (!slot || slot === active || slot.uploading) continue;
      if (this.dotBack(cameraBack, this.effectiveSortedBack(slot)) < STALE_DOT) {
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

    this.lastFrameNow = now;
    this.applyPendingSort();

    const N = this.frameCount;
    const fps = this.fps;
    const duration = N / fps;
    this.sequence.duration = duration;
    if (!(actor.time >= 0 && actor.time < duration)) {
      actor.time = ((actor.time % duration) + duration) % duration;
    }
    const currentIdx = Math.min(N - 1, Math.floor(actor.time * fps));
    const dir = actor.playbackRate >= 0 ? 1 : -1;
    this.lastSortDir = dir;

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

    const model = actorTransform(actor.config, anchor, height, yaw, surface, alignment, orientation);
    actor.camera = localCamera(model, view);
    this.hasRealCamera = true;
    this.lastFrameNow = now;

    this.applyPendingSort();

    const N = this.frameCount;
    const fps = this.fps;
    const duration = N / fps;
    this.sequence.duration = duration;

    if (!(actor.time >= 0 && actor.time < duration)) {
      actor.time = ((actor.time % duration) + duration) % duration;
    }
    let currentIdx = Math.min(N - 1, Math.floor(actor.time * fps));
    const dir = actor.playbackRate >= 0 ? 1 : -1;
    const cameraBack = actor.camera.back;
    this.lastSortDir = dir;

    this.stepUploads(currentIdx, dir);

    let desiredIdx = currentIdx;
    let repeatedDueToUnready = false;
    if (actor.last !== null && actor.playing && actor.playbackRate !== 0) {
      const elapsed = Math.min(0.1, Math.max(0, (now - actor.last) / 1000));
      const rawNext = actor.playbackPosition + elapsed * actor.playbackRate;
      const candidateTime = ((rawNext % duration) + duration) % duration;
      const candidateIdx = Math.min(N - 1, Math.floor(candidateTime * fps));
      desiredIdx = candidateIdx;
      if (candidateIdx === currentIdx) {
        actor.playbackPosition = rawNext >= 0 ? rawNext : candidateTime;
        actor.time = candidateTime;
        if (this.pendingSwitchIdx === currentIdx) this.clearSwitchHold();
      } else {
        const candidateSlot = this.findSlotForFrame(candidateIdx);
        const stepIdx = ((currentIdx + dir) % N + N) % N;
        const stepSlot = stepIdx !== candidateIdx ? this.findSlotForFrame(stepIdx) : candidateSlot;
        const candidateReady = candidateSlot && this.canActivateSlot(candidateSlot, cameraBack, now);
        const stepReady = stepSlot && this.canActivateSlot(stepSlot, cameraBack, now);
        if (candidateReady) {
          actor.playbackPosition = rawNext >= 0 ? rawNext : candidateTime;
          actor.time = candidateTime;
          currentIdx = candidateIdx;
          this.activateSlot(candidateSlot);
          this.clearSwitchHold();
        } else if (stepReady) {
          const nextTime = (stepIdx + (dir > 0 ? 0.01 : 0.99)) / fps;
          const stepDelta = dir > 0 ? ((nextTime - actor.time + duration) % duration) : -((actor.time - nextTime + duration) % duration);
          actor.playbackPosition = Math.max(0, actor.playbackPosition + stepDelta);
          actor.time = nextTime;
          currentIdx = stepIdx;
          this.activateSlot(stepSlot);
          this.clearSwitchHold();
        } else {
          repeatedDueToUnready = true;
          this.stats.holdFrames++;
          if (candidateSlot) this.markSwitchHold(candidateIdx, now);
          else if (stepSlot) this.markSwitchHold(stepIdx, now);
          else this.clearSwitchHold();
          const holdTime = (currentIdx + (dir > 0 ? 0.999 : 0.001)) / fps;
          actor.playbackPosition = Math.max(0, actor.playbackPosition + (holdTime - actor.time));
          actor.time = holdTime;
        }
      }
    }
    actor.last = now;

    const resident = this.findSlotForFrame(currentIdx);
    if (resident && resident !== this.activeSlot) {
      if (this.canActivateSlot(resident, cameraBack, now)) {
        this.activateSlot(resident);
        this.clearSwitchHold();
      } else {
        this.markSwitchHold(currentIdx, now);
      }
    }

    this.pumpPrefetch(currentIdx);
    this.requestNextSort(currentIdx, dir, cameraBack, now);
    this.updateViewReadyMetrics(currentIdx, dir);

    const activeIdx = this.activeSlot?.frameIndex >= 0 ? this.activeSlot.frameIndex : currentIdx;
    const sourceFrame = this.sequence.frames[activeIdx]?.sourceFrame ?? activeIdx;
    this.lastPrepareStats.targetFrame = desiredIdx;
    this.lastPrepareStats.presentedFrame = activeIdx;
    this.lastPrepareStats.sourceFrame = sourceFrame;
    this.lastPrepareStats.held = this.pendingSwitchIdx >= 0;
    this.lastPrepareStats.repeatedDueToUnready = repeatedDueToUnready || activeIdx !== desiredIdx;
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
      slot: this.activeSlot?.resource,
      model,
      local: 0,
      time: actor.time,
      opacity,
      sampledGeometry: this.activeSlot?.resource.sampledGeometry ?? actor.config.sampledGeometry ?? null,
      contactPatches: this.activeSlot?.contactPatches,
    };
  }

  seek(time) {
    const actor = this.actor;
    if (!actor.metrics.ready || !Number.isFinite(time) || this.disposed) return;
    this.applyPendingSort();
    this.clearSwitchHold();

    const N = this.frameCount;
    const fps = this.fps;
    const duration = N / fps;
    const clamped = Math.max(0, Math.min(duration - 1e-4, time));
    actor.time = clamped;
    actor.playbackPosition = clamped;
    actor.last = null;

    const dir = actor.playbackRate >= 0 ? 1 : -1;
    const now = performance.now();
    this.lastFrameNow = now;
    this.lastSortDir = dir;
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
    }
    this.pumpPrefetch(targetIdx);
    this.requestNextSort(targetIdx, dir, actor.camera.back, now);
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
    this.pendingSortResults.clear();
    this.clearSwitchHold();
    this.sortBusy = false;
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

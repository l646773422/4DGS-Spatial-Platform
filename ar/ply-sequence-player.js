import {SequenceWorkerClient} from './sequence-workers.js';
import {actorTransform, localCamera} from './actor.js';
import {isMobilePhone, isConstrainedXrDevice, sequencePeaks, sequencePlan} from './sequence-layout.js';
import {fitSogFloor, contactPatches} from './sog-floor.js';

export const URGENT_ACTIVE_DOT = 0.94;
export const UPCOMING_DOT = 0.96;
export const STALE_DOT = 0.995;
export const FINE_DOT = 0.9999;
export const SWITCH_MIN_DOT = 0.85;
export const SWITCH_HOLD_MAX_MS = 120;
export const UPCOMING_LOOKAHEAD = 3;
export const MAX_PENDING_SORTS = 4;
export const SLOT_COOLDOWN_FRAMES = 5;

export class PlySequenceController extends SequenceWorkerClient {
  constructor(actor, sequence) {
    super(actor, sequence);
    this.slots = [];
    this.activeSlot = null;
    this.uploadJob = null;
    this.pendingSortResults = new Map();
    this.sortBusy = false;
    this.lastSortSent = -Infinity;
    this.lastSortDir = 1;
    this.lastFrameNow = 0;
    this.frameSeq = 0;
    this.pendingSwitchIdx = -1;
    this.switchHoldSince = null;
    this.targetFrameHint = 0;
    this.hasRealCamera = false;
    this.viewReady = false;
    this.initialViewWarmed = false;
    this.poolTopology = null;
    this.avgDecodeMs = 0;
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
    const workerUrl = new URL('./ply-sequence-worker.js?v=49', import.meta.url);
    const phone = isMobilePhone();
    const cores = globalThis.navigator?.hardwareConcurrency || 4;
    // Cap headset decode workers to 2 so 4DV1 decoding (>100 fps on 2 workers)
    // leaves mobile big-core headroom for Chromium's XR render & GPU threads.
    const maxDecode = phone ? 1 : (isConstrainedXrDevice() ? 2 : 4);
    const decodeCount = phone ? 1 : Math.min(maxDecode, Math.max(2, cores - 2));
    this.startWorkers(workerUrl, decodeCount);
  }

  registerSlotInSortWorker(slot, targetFrame, decoded) {
    if (this.sogFloor) slot.contactPatches = contactPatches(decoded, this.sogFloor);
    super.registerSlotInSortWorker(slot, targetFrame, decoded);
  }

  async uploadToSlot(slot, decoded, cameraBack, onProgress) {
    slot.frameIndex = -1;
    slot.sortedBack = null;
    slot.uploading = true;
    slot.uploadGen++;
    this.pendingSortResults.delete(slot.slotId);
    const targetFrame = decoded.frameIndex;
    try {
      this.registerSlotInSortWorker(slot, targetFrame, decoded);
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
    if (this.activeSlot && this.activeSlot !== slot) {
      this.activeSlot.lastActiveFrame = this.frameSeq;
      this.stats.frameSwitches++;
    }
    this.activeSlot = slot;
    slot.lastUsed = performance.now();
    slot.lastActiveFrame = this.frameSeq;
    this.actor.renderer.useResident(slot.resource);
  }

  isSlotCooling(slot) {
    return slot.lastActiveFrame >= 0 && (this.frameSeq - slot.lastActiveFrame) <= SLOT_COOLDOWN_FRAMES;
  }

  findSlotForFrame(frameIndex) {
    for (const slot of this.slots) {
      if (!slot.uploading && slot.frameIndex === frameIndex) return slot;
    }
    return null;
  }

  pickEvictSlot(currentIndex, dir = 1) {
    let coolingEmpty = null;
    for (const slot of this.slots) {
      if (slot.frameIndex === -1 && slot !== this.activeSlot && !slot.uploading) {
        if (!this.isSlotCooling(slot)) return slot;
        if (!coolingEmpty) coolingEmpty = slot;
      }
    }
    if (coolingEmpty) return coolingEmpty;
    const N = this.frameCount;
    let best = null;
    let bestScore = -1;
    let bestCooling = null;
    let bestCoolingScore = -1;
    for (const slot of this.slots) {
      if (slot === this.activeSlot || slot.uploading) continue;
      const ahead = (((slot.frameIndex - currentIndex) * dir) % N + N) % N;
      if (this.isSlotCooling(slot)) {
        if (ahead > bestCoolingScore) {
          bestCoolingScore = ahead;
          bestCooling = slot;
        }
      } else if (ahead > bestScore) {
        bestScore = ahead;
        best = slot;
      }
    }
    return best || bestCooling || null;
  }

  get maxDecodedQueue() {
    if (isMobilePhone()) return 1;
    const cap = isConstrainedXrDevice() ? 2 : 4;
    return Math.min(cap, Math.max(2, Math.floor(this.slots.length / 2)));
  }

  keepWindow() {
    return Math.min(this.frameCount, this.slots.length + this.maxDecodedQueue + 2);
  }

  pruneStaleDecoded(currentIndex, dir = 1) {
    if (!this.decodedQueue.size) return;
    const N = this.frameCount;
    const window = this.keepWindow();
    if (window >= N) return;
    const hasForwardReady = !!this.findSlotForFrame(currentIndex) || this.uploadJob?.targetFrame === currentIndex;
    const activeIdx = this.activeSlot?.frameIndex >= 0 ? this.activeSlot.frameIndex : -1;
    const activeBehind = activeIdx >= 0 ? (((currentIndex - activeIdx) * dir) % N + N) % N : N;
    const maxCatchup = Math.min(N - 1, Math.max(this.slots.length * 2, 48));
    let bestCatchup = -1;
    let bestBehind = Math.min(activeBehind, maxCatchup + 1);
    let hasForwardDecoded = false;
    const stale = [];
    for (const idx of this.decodedQueue.keys()) {
      const ahead = (((idx - currentIndex) * dir) % N + N) % N;
      if (ahead < window) {
        hasForwardDecoded = true;
      } else {
        stale.push(idx);
        const behind = N - ahead;
        if (behind < bestBehind) {
          bestBehind = behind;
          bestCatchup = idx;
        }
      }
    }
    const keepCatchup = !hasForwardReady && !hasForwardDecoded ? bestCatchup : -1;
    for (const idx of stale) {
      if (idx !== keepCatchup) this.decodedQueue.delete(idx);
    }
  }

  pickEvictSlotForCatchup(currentIndex, targetFrame, dir = 1) {
    let coolingEmpty = null;
    for (const slot of this.slots) {
      if (slot.frameIndex === -1 && slot !== this.activeSlot && !slot.uploading) {
        if (!this.isSlotCooling(slot)) return slot;
        if (!coolingEmpty) coolingEmpty = slot;
      }
    }
    if (coolingEmpty) return coolingEmpty;
    const N = this.frameCount;
    const window = this.keepWindow();
    const targetBehind = (((currentIndex - targetFrame) * dir) % N + N) % N;
    let bestOlder = null;
    let bestOlderBehind = targetBehind;
    let bestFarFuture = null;
    let bestFarAhead = UPCOMING_LOOKAHEAD;
    let coolOlder = null;
    let coolOlderBehind = targetBehind;
    let coolFarFuture = null;
    let coolFarAhead = UPCOMING_LOOKAHEAD;
    for (const slot of this.slots) {
      if (slot === this.activeSlot || slot.uploading) continue;
      const cooling = this.isSlotCooling(slot);
      const ahead = (((slot.frameIndex - currentIndex) * dir) % N + N) % N;
      if (ahead >= window) {
        const behind = N - ahead;
        if (cooling) {
          if (behind > coolOlderBehind) { coolOlderBehind = behind; coolOlder = slot; }
        } else if (behind > bestOlderBehind) {
          bestOlderBehind = behind;
          bestOlder = slot;
        }
      } else if (ahead > (cooling ? coolFarAhead : bestFarAhead)) {
        if (cooling) { coolFarAhead = ahead; coolFarFuture = slot; }
        else { bestFarAhead = ahead; bestFarFuture = slot; }
      }
    }
    return bestOlder || bestFarFuture || coolOlder || coolFarFuture;
  }

  findNearestBehindSlot(currentIndex, dir = 1) {
    const N = this.frameCount;
    const activeIdx = this.activeSlot?.frameIndex >= 0 ? this.activeSlot.frameIndex : -1;
    const activeBehind = activeIdx >= 0 ? (((currentIndex - activeIdx) * dir) % N + N) % N : N;
    const maxCatchup = Math.min(N - 1, Math.max(this.slots.length * 2, 48));
    let best = null;
    let bestBehind = Math.min(activeBehind, maxCatchup + 1);
    for (const slot of this.slots) {
      if (slot.uploading || slot.frameIndex < 0) continue;
      const behind = (((currentIndex - slot.frameIndex) * dir) % N + N) % N;
      if (behind < bestBehind) {
        bestBehind = behind;
        best = slot;
      }
    }
    return best;
  }

  nextPrefetchTarget(currentIndex, dir = 1) {
    const N = this.frameCount;
    const lookahead = Math.min(N, this.slots.length + this.maxDecodedQueue);
    let startStep = 0;
    const rate = Math.abs(this.actor.playbackRate || 0);
    const frameMs = 1000 / this.fps;
    const externalDriven = this.actor.externalClock != null;
    if (!externalDriven && this.actor.playing && rate > 0 && this.avgDecodeMs > frameMs * 1.5 && !this.findSlotForFrame(currentIndex)) {
      const maxLead = Math.min(Math.floor(N / 3), Math.max(1, this.slots.length - 2));
      startStep = Math.min(maxLead, Math.floor((this.avgDecodeMs / frameMs) * rate));
    }
    const isMissing = (idx) =>
      !this.findSlotForFrame(idx) &&
      this.uploadJob?.targetFrame !== idx &&
      !this.decodedQueue.has(idx) &&
      !this.inFlightDecodes.has(idx);
    for (let step = startStep; step < lookahead; step++) {
      const idx = ((currentIndex + step * dir) % N + N) % N;
      if (isMissing(idx)) return idx;
    }
    for (let step = 0; step < startStep; step++) {
      const idx = ((currentIndex + step * dir) % N + N) % N;
      if (isMissing(idx)) return idx;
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

    const peaks = sequencePeaks(this.sequence, initialDecoded);
    const plan = sequencePlan(this.sequence, peaks, { phone, constrained, halfFloat: decoded0.halfFloat });
    const { poolSize } = plan;
    const initialBuffer = Math.min(initialDecodeCount, poolSize);
    this.poolTopology = {
      ...plan, ...peaks, decodeCount: this.decodeWorkers.length, frameCount: N, maxSlots: this.sequence.maxSlots ?? null,
      quantized: !!decoded0.quantized, chunk4dv: !!decoded0.chunk4dv, constrained, phone,
    };
    globalThis.__xrRecorder?.mark?.('ply-seq-pool', this.poolTopology, true);

    for (let i = 0; i < poolSize; i++) {
      this.slots.push({
        slotId: i,
        frameIndex: -1,
        lastUsed: 0,
        lastActiveFrame: -1,
        sortedBack: null,
        uploading: false,
        gpuTouched: false,
        uploadGen: 0,
        resource: actor.renderer.createStaticSlot(i, plan.rows),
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
    this.pruneStaleDecoded(currentIndex, dir);
    const maxTotal = this.decodeWorkers.length + this.maxDecodedQueue;

    while (this.inFlightDecodes.size < this.decodeWorkers.length && this.decodedQueue.size + this.inFlightDecodes.size < maxTotal) {
      const nextIdx = this.nextPrefetchTarget(currentIndex, dir);
      if (nextIdx < 0) break;
      const cameraBack = [...this.actor.camera.back];
      const sentAt = performance.now();
      const promise = this.decodeFrame(nextIdx, cameraBack, false)
        .then(decoded => {
          if (this.inFlightDecodes.get(nextIdx) !== promise) return;
          this.inFlightDecodes.delete(nextIdx);
          if (this.disposed) return;
          const elapsedMs = Math.max(0, performance.now() - sentAt);
          this.avgDecodeMs = this.avgDecodeMs > 0 ? this.avgDecodeMs * 0.7 + elapsedMs * 0.3 : elapsedMs;
          this.decodedQueue.set(nextIdx, { decoded, cameraBack });
          this.pruneStaleDecoded(this.targetFrameHint, this.actor.playbackRate < 0 ? -1 : 1);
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

  stepUploads(currentIdx, dir, budgetMs = null) {
    const renderer = this.actor.renderer;
    if (!renderer || this.disposed) return;
    const constrained = isConstrainedXrDevice();
    if (budgetMs == null) budgetMs = constrained ? 1.6 : 3.0;
    // Spread 120k chunk4dv uploads (~1.93 MiB packed) smoothly across 2 XR frames
    // (1.0 MiB steady, 2.0 MiB when <=2 frames ahead) to avoid single-frame Chromium
    // command-buffer IPC spikes while sustaining >30 fps upload headroom at 72 Hz.
    const baseMaxBytes = constrained ? 1048576 : Infinity;
    const urgentMaxBytes = constrained ? 2097152 : Infinity;

    this.pruneStaleDecoded(currentIdx, dir);
    const startMs = performance.now();
    let stepBytesTotal = 0;
    const N = this.frameCount;
    const window = this.keepWindow();
    while (performance.now() - startMs < budgetMs && stepBytesTotal < urgentMaxBytes) {
      if (!this.uploadJob) {
        if (!this.decodedQueue.size) break;
        const targetFrame = this.pickNextDecodedFrame(currentIdx, dir);
        if (targetFrame < 0) break;
        const targetAhead = (((targetFrame - currentIdx) * dir) % N + N) % N;
        const isCatchup = targetAhead >= window;
        const slot = isCatchup
          ? this.pickEvictSlotForCatchup(currentIdx, targetFrame, dir)
          : this.pickEvictSlot(currentIdx, dir);
        if (!slot) break;
        const evictedFrame = slot.frameIndex;
        if (evictedFrame >= 0) {
          if (!isCatchup) {
            const evictAhead = (((evictedFrame - currentIdx) * dir) % N + N) % N;
            if (evictAhead <= targetAhead) break;
          }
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
        try {
          this.registerSlotInSortWorker(slot, targetFrame, decoded);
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
        const jobAhead = (((this.uploadJob.targetFrame - currentIdx) * dir) % N + N) % N;
        const maxStepBytes = jobAhead <= 2 ? urgentMaxBytes : baseMaxBytes;
        const remaining = budgetMs - (performance.now() - startMs);
        const remainingBytes = maxStepBytes - stepBytesTotal;
        // Never let registerSlotInSortWorker starve the first upload batch of a frame.
        if (remainingBytes <= 0 || (stepBytesTotal > 0 && remaining <= 0.4)) break;
        const stepBudget = stepBytesTotal === 0 ? Math.max(0.6, remaining) : remaining;
        try {
          const status = renderer.stepStaticSlotUpload(this.uploadJob.glJob, stepBudget, false, remainingBytes);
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
    const entries = [...this.pendingSortResults.entries()];
    // Prioritize active and held switch slots first; cap extra lookahead uploads per frame
    // once live so one frame never stalls uploading multiple megabytes of index buffers.
    entries.sort(([, a], [, b]) => {
      const pa = this.slots[a.slotId] === this.activeSlot ? 0 : (a.frameIndex === this.pendingSwitchIdx ? 1 : 2);
      const pb = this.slots[b.slotId] === this.activeSlot ? 0 : (b.frameIndex === this.pendingSwitchIdx ? 1 : 2);
      return pa - pb;
    });
    const maxLookaheadPerFrame = this.initialViewWarmed ? 1 : entries.length;
    let lookaheadApplied = 0;
    for (const [slotKey, msg] of entries) {
      const targetSlot = this.slots[msg.slotId];
      const valid = targetSlot && !targetSlot.uploading && targetSlot.frameIndex === msg.frameIndex && targetSlot.uploadGen === msg.uploadGen;
      if (valid) {
        const isActive = targetSlot === this.activeSlot;
        const isUrgent = isActive || msg.frameIndex === this.pendingSwitchIdx;
        if (!isUrgent && lookaheadApplied >= maxLookaheadPerFrame) continue;
        this.pendingSortResults.delete(slotKey);
        if (!isUrgent) lookaheadApplied++;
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
        this.pendingSortResults.delete(slotKey);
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
    const playingXr = this.actor.playing && isConstrainedXrDevice();
    const sortMinInterval = 1000 / (playingXr ? Math.min(12, this.actor.sortHz) : this.actor.sortHz);

    // Priority 1: Active slot urgently stale (> ~20 deg off) -> re-sort immediately
    if (active && !active.uploading && active.frameIndex >= 0) {
      if (this.dotBack(cameraBack, this.effectiveSortedBack(active)) < URGENT_ACTIVE_DOT) {
        this.dispatchSort(active, cameraBack, now);
        return;
      }
    }

    // Priority 2: Held switch target or imminent upcoming frames (< UPCOMING_DOT) must not starve
    const upcomingDot = playingXr ? 0.94 : UPCOMING_DOT;
    if (this.pendingSwitchIdx >= 0) {
      const heldSlot = this.findSlotForFrame(this.pendingSwitchIdx);
      if (heldSlot && heldSlot !== active && !heldSlot.uploading && this.dotBack(cameraBack, this.effectiveSortedBack(heldSlot)) < upcomingDot) {
        this.dispatchSort(heldSlot, cameraBack, now);
        return;
      }
    }
    const lookaheadSteps = Math.min(UPCOMING_LOOKAHEAD, N - 1);
    for (let step = 1; step <= lookaheadSteps; step++) {
      const idx = ((currentIdx + step * dir) % N + N) % N;
      const slot = this.findSlotForFrame(idx);
      if (slot && slot !== active && !slot.uploading && this.dotBack(cameraBack, this.effectiveSortedBack(slot)) < upcomingDot) {
        this.dispatchSort(slot, cameraBack, now);
        return;
      }
    }

    // Priority 3: Active normal / fine tracking. During active 25 fps playback on
    // constrained XR, fresh frames arrive pre-sorted every 40 ms so normal head
    // motion (<10 deg) should not spam extra 480 KiB order-buffer uploads.
    if (active && !active.uploading && active.frameIndex >= 0) {
      const dot = this.dotBack(cameraBack, this.effectiveSortedBack(active));
      const staleDot = playingXr ? 0.985 : STALE_DOT;
      if (dot < staleDot && (!playingXr || now - this.lastSortSent >= sortMinInterval)) {
        this.dispatchSort(active, cameraBack, now);
        return;
      }
      if (!playingXr && dot < FINE_DOT && now - this.lastSortSent >= sortMinInterval) {
        this.dispatchSort(active, cameraBack, now);
        return;
      }
    }

    // Priority 4: Remaining lookahead slots in ring buffer.
    // Warm every resident slot to STALE_DOT during initial prewarm so viewReady finishes cleanly;
    // once warmed, only refresh near-upcoming slots when noticeably stale so minor head sway
    // does not spam GPU uploads across all dormant slots.
    const warming = !this.initialViewWarmed;
    const p4Dot = warming ? STALE_DOT : URGENT_ACTIVE_DOT;
    const p4Steps = warming ? N : Math.min(N, UPCOMING_LOOKAHEAD + 3);
    if (!warming && now - this.lastSortSent < sortMinInterval) return;
    for (let step = 0; step < p4Steps; step++) {
      const idx = ((currentIdx + step * dir) % N + N) % N;
      const slot = this.findSlotForFrame(idx);
      if (!slot || slot === active || slot.uploading) continue;
      if (this.dotBack(cameraBack, this.effectiveSortedBack(slot)) < p4Dot) {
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
    if (this.viewReady) this.initialViewWarmed = true;
    Object.assign(this.actor.metrics, {
      viewReady: this.viewReady,
      warmedSlots,
      targetSlots,
    });
  }

  prewarmFrame(view, anchor, height, yaw, now, surface = null, alignment = 'surface', orientation = {}) {
    const actor = this.actor;
    if (!actor.metrics.ready || this.disposed) return;

    this.frameSeq++;
    if (this.activeSlot) this.activeSlot.lastActiveFrame = this.frameSeq;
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

    this.stepUploads(currentIdx, dir, isConstrainedXrDevice() ? 2.0 : 8);
    const resident = this.findSlotForFrame(currentIdx);
    if (resident && resident !== this.activeSlot) {
      this.activateSlot(resident);
    }
    // Commit/tile at most one preloaded slot's GPU textures per prologue frame so
    // Adreno/ANGLE does not stall 50-190 ms per slot when awaken starts advancing frames.
    if (actor.renderer?.touchStaticSlot) {
      for (const slot of this.slots) {
        if (!slot.gpuTouched && !slot.uploading && slot.frameIndex >= 0 && slot.resource.active > 0) {
          if (actor.renderer.touchStaticSlot(slot.resource)) slot.gpuTouched = true;
          break;
        }
      }
    }
    this.pumpPrefetch(currentIdx);
    this.requestNextSort(currentIdx, dir, actor.camera.back, now);
    this.updateViewReadyMetrics(currentIdx, dir);
  }

  prepareFrame(view, anchor, height, yaw, now, surface = null, alignment = 'surface', opacity = 1, orientation = {}) {
    const actor = this.actor;
    if (!actor.metrics.ready || this.disposed) return null;

    this.frameSeq++;
    if (this.activeSlot) this.activeSlot.lastActiveFrame = this.frameSeq;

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
    const externalDriven = actor.externalClock !== null;
    actor.last = now;

    const resident = this.findSlotForFrame(currentIdx) || (externalDriven ? this.findNearestBehindSlot(currentIdx, dir) : null);
    if (resident && resident !== this.activeSlot) {
      if (this.canActivateSlot(resident, cameraBack, now)) {
        this.activateSlot(resident);
        this.clearSwitchHold();
      } else {
        this.markSwitchHold(resident.frameIndex, now);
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
      const ahead = (((targetIdx - this.targetFrameHint) * dir) % N + N) % N;
      const behind = (N - ahead) % N;
      const keepHorizon = Math.min(N, this.slots.length + this.maxDecodedQueue + 4);
      if (ahead > keepHorizon && behind > 2) {
        this.sequence.reader.abort();
        this.inFlightDecodes.clear();
        this.decodedQueue.clear();
      }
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
    this.releaseWorkers();
    this.uploadJob = null;
    this.pendingSortResults.clear();
    this.clearSwitchHold();
    this.sortBusy = false;
    if (this.slots.length && this.actor.renderer) {
      this.actor.renderer.releaseResidents(this.slots.map(s => s.resource));
    }
    this.slots = [];
    this.activeSlot = null;
  }
}

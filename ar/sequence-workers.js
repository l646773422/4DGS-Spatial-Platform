// Decode and sort use independent Workers. Only the owner of a pending
// request may reject it and initiate the player's normal recovery.
export class SequenceWorkerClient {
  constructor(actor, sequence) {
    this.actor = actor;
    this.sequence = sequence;
    this.disposed = false;
    this.decodeWorkers = [];
    this.sortWorker = null;
    this.requestSeq = 0;
    this.pendingDecodes = new Map();
    this.pendingSorts = new Map();
    this.inFlightDecodes = new Map();
    this.decodedQueue = new Map();
  }

  workerSnapshot() {
    const now = performance.now();
    const pending = [...this.pendingDecodes.values(), ...this.pendingSorts.values()];
    return {
      pendingDecodes: this.pendingDecodes.size, pendingSorts: this.pendingSorts.size,
      inFlight: [...this.inFlightDecodes.keys()], decoded: [...this.decodedQueue.keys()],
      pending: pending.map(({meta}) => ({...meta, ageMs: Math.round(now - meta.sentAt)})),
      uploading: this.uploadJob?.targetFrame ?? null, target: this.targetFrameHint,
      active: this.activeSlot?.frameIndex, slotId: this.activeSlot?.slotId,
      pendingSwitch: this.pendingSwitchIdx, sortBusy: this.sortBusy,
      lastDecode: this.lastDecode, lastSort: this.lastSort, lastRegister: this.lastRegister,
    };
  }

  workerError(source, meta, event) {
    if (source?.name === 'AbortError') return source;
    const error = new Error(source?.message || String(source || '序列 Worker 失败'));
    error.name = source?.errorName || source?.name || 'Error';
    if (source?.stack) error.stack = source.stack;
    if (source?.sourceExhausted) error.sourceExhausted = true;
    if (source instanceof Error && source.stage) error.stage = source.stage;
    if (source?.cause != null) error.cause = source.cause;
    error.context = {...meta, event, queue: this.workerSnapshot()};
    return error;
  }

  startWorkers(url, count) {
    for (let i = 0; i < count; i++) {
      this.decodeWorkers.push(this.bindWorker(url, 'decode-' + i, this.pendingDecodes));
    }
    this.sortEntry = this.bindWorker(url, 'sort-0', this.pendingSorts);
    this.sortWorker = this.sortEntry.worker;
  }

  bindWorker(url, workerId, requests) {
    const worker = new Worker(url);
    const entry = {worker, workerId, busyCount: 0};
    const fail = event => {
      if (this.disposed) return;
      event.preventDefault?.();
      const source = event.error || event.message || '无法传递序列 Worker 消息';
      const info = {workerId, line: event.lineno, column: event.colno};
      const pending = [...requests.values()].filter(job => job.entry === entry);
      for (const job of pending) job.reject(this.workerError(source, {...job.meta, ...info}, event.type));
      if (event.type === 'error') entry.failure = source;
      if (!pending.length && this.actor.metrics.ready) {
        this.actor.runtimeError(this.workerError(source, {...entry.last, ...info}, event.type));
      }
    };
    worker.onerror = worker.onmessageerror = fail;
    worker.onmessage = ({data}) => {
      if (this.disposed) return;
      if (data?.type === 'messageerror') return fail(data);
      const job = requests.get(data?.requestId);
      if (data?.type === 'error' && data.stage === 'register') {
        const {requestId, frameIndex, slotId, uploadGen, byteLength} = data;
        this.actor.runtimeError(this.workerError(data,
          {stage: 'register', workerId, requestId, frameIndex, slotId, uploadGen, byteLength}, 'reply'));
        return;
      }
      if (!job || job.entry !== entry) return;
      if (data.type === 'error') job.reject(this.workerError(data, job.meta, 'reply'));
      else {
        const key = requests === this.pendingDecodes ? 'lastDecode' : 'lastSort';
        this[key] = {...job.meta, receivedAt: performance.now()};
        job.resolve(data);
      }
    };
    return entry;
  }

  request(entry, requests, message, transfer, timeoutMs) {
    const {requestId, frameIndex, slotId, uploadGen, byteLength} = message;
    const decode = requests === this.pendingDecodes;
    const meta = entry.last = {stage: decode ? 'decode' : 'sort', workerId: entry.workerId,
      requestId, frameIndex, slotId, uploadGen, byteLength, sentAt: performance.now()};
    if (entry.failure) return Promise.reject(this.workerError(entry.failure, meta, 'error'));
    entry.busyCount++;
    return new Promise((resolve, reject) => {
      const finish = (settle, value) => {
        if (!requests.delete(requestId)) return;
        clearTimeout(timer);
        entry.busyCount--;
        settle(value);
      };
      const timer = setTimeout(() => {
        const reason = decode ? '读取第 ' + (frameIndex + 1) + ' 帧超时' : '深度排序超时';
        finish(reject, this.workerError(reason, {...meta, timeoutMs}, 'timeout'));
      }, timeoutMs);
      requests.set(requestId, {entry, meta, resolve: value => finish(resolve, value), reject: e => finish(reject, e)});
      try { entry.worker.postMessage(message, transfer); }
      catch (error) { finish(reject, this.workerError(error, meta, 'postMessage')); }
    });
  }

  async decodeFrame(frameIndex, cameraBack, needCalibration = false) {
    if (this.disposed) throw new DOMException('Disposed', 'AbortError');
    const frame = this.sequence.frames[frameIndex];
    if (!frame) throw new Error('帧索引越界: ' + frameIndex);
    const {reader, codec} = this.sequence;
    const requestId = ++this.requestSeq;
    let payload = null;
    if (reader) {
      const signal = reader.epoch.signal;
      try {
        payload = await reader.frame(frameIndex);
        signal.throwIfAborted();
      } catch (error) {
        throw this.workerError(error, {stage: 'read', workerId: 'range', requestId, frameIndex, byteLength: frame.byteLength}, 'range');
      }
    }
    if (this.disposed) throw new DOMException('Disposed', 'AbortError');
    const entry = this.decodeWorkers.reduce((a, b) => b.busyCount < a.busyCount ? b : a);
    return this.request(entry, this.pendingDecodes, {
      type: payload && codec === 'i3dv-anchor' ? 'decode-remote' : 'decode',
      payload, requestId, frameIndex, codec: frame.codec || codec || 'ply',
      forceFloat32: this.actor.bench?.plyHalf === false,
      filterIsolated: this.sequence.filterIsolated === true,
      pruneFloaters: this.actor.bench?.pruneFloaters === true,
      file: frame.file, offset: frame.offset, byteLength: payload && reader?.transcoded ? payload.byteLength : frame.byteLength,
      cameraBack: [...cameraBack], needCalibration,
    }, payload ? [payload] : [], 30000);
  }

  sortSlot(slot, cameraBack) {
    if (this.disposed) return Promise.reject(new DOMException('Disposed', 'AbortError'));
    return this.request(this.sortEntry, this.pendingSorts, {
      type: 'sort', requestId: ++this.requestSeq, slotId: slot.slotId, frameIndex: slot.frameIndex,
      uploadGen: slot.uploadGen, cameraBack: [...cameraBack],
    }, [], 15000);
  }

  registerSlotInSortWorker(slot, frameIndex, decoded) {
    const {visibleIds, sortPositions} = decoded;
    const entry = this.sortEntry;
    const meta = entry.last = {stage: 'register', workerId: entry.workerId, requestId: ++this.requestSeq,
      slotId: slot.slotId, frameIndex, uploadGen: slot.uploadGen, sentAt: performance.now(),
      byteLength: visibleIds.byteLength + sortPositions.byteLength};
    try {
      if (entry.failure) throw entry.failure;
      // Optics needs its small subset before transferring the full sort arrays.
      const optics = this.actor.renderer.optics;
      if (optics) slot.resource.subset = optics.select(visibleIds, sortPositions, null, slot.resource.subset);
      entry.worker.postMessage({type: 'register', ...meta, visibleIds, sortPositions}, [visibleIds.buffer, sortPositions.buffer]);
      this.lastRegister = meta;
    } catch (error) {
      throw this.workerError(error, meta, 'register');
    }
  }

  releaseWorkers() {
    const abort = new DOMException('Disposed', 'AbortError');
    for (const pending of this.pendingDecodes.values()) pending.reject(abort);
    for (const pending of this.pendingSorts.values()) pending.reject(abort);
    this.inFlightDecodes.clear();
    this.decodedQueue.clear();
    for (const entry of this.decodeWorkers) entry.worker.terminate();
    this.decodeWorkers = [];
    this.sortWorker?.terminate();
    this.sortEntry = this.sortWorker = null;
  }
}

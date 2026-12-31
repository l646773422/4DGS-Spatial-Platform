'use strict';

/**
 * Node.js bridge for the Clean-Room CUDA 3DGS moment-matching merge engine.
 *
 * Manages a persistent `moment_merge_gpu` worker process over a binary stdin/stdout
 * pipe so multi-frame sequences pay zero per-frame process startup or cudaMalloc
 * overhead, while guaranteeing clean VRAM teardown and zero zombie processes.
 */

const { spawn } = require('node:child_process');
const fs = require('node:fs');
const { DEFAULTS } = require('./merge-gaussians.cjs');
const { BIN_PATH, isBinaryUpToDate, buildGpuBinary, findNvcc, detectLocalSm } = require('./gpu/build-moment-merge-gpu.cjs');

const PROTO_MAGIC = 0x47504D4D; // 'MMPG'
const CMD_INFO = 0;
const CMD_MERGE_4DV1 = 1;
const CMD_MERGE_SOA = 2;
const CMD_PROCESS_V4_SLICE = 3;
const CMD_SHUTDOWN = 255;

const OPACITY_MODE_TO_ID = Object.freeze({
  'optical-area': 0,
  'linear-area': 1,
  'transmittance': 2,
  'damped-trans': 3,
  'weighted-avg': 4,
});

function packMergeParams(maxPoints, opts = {}) {
  const cfg = { ...DEFAULTS, ...(opts || {}) };
  const buf = Buffer.alloc(96);
  const opacityId = OPACITY_MODE_TO_ID[cfg.opacityMode] ?? 0;
  buf.writeUInt32LE(Math.max(0, Math.floor(Number(maxPoints) || 0)), 0);
  buf.writeUInt32LE(opacityId, 4);
  buf.writeUInt32LE(Math.max(1, Math.floor(Number(cfg.maxCellChecks) || 12)), 8);
  buf.writeUInt32LE(Math.max(1, Math.floor(Number(cfg.maxRounds) || 14)), 12);
  buf.writeFloatLE(Number(cfg.stage1MinAlpha), 16);
  buf.writeFloatLE(Number(cfg.stage1MaxPruneFrac), 20);
  buf.writeFloatLE(Number(cfg.floaterScaleRatio), 24);
  buf.writeFloatLE(Number(cfg.floaterMaxAlpha), 28);
  buf.writeFloatLE(Number(cfg.hardScaleRatio), 32);
  buf.writeFloatLE(Number(cfg.outlierBoxMargin), 36);
  buf.writeFloatLE(Number(cfg.outlierMaxAlpha), 40);
  buf.writeFloatLE(Number(cfg.cellScaleFactor), 44);
  buf.writeFloatLE(Number(cfg.cellGrowthFactor), 48);
  buf.writeFloatLE(Number(cfg.maxRoundMergeFrac), 52);
  buf.writeFloatLE(Number(cfg.opacityBoost), 56);
  buf.writeFloatLE(Number(cfg.geomWeight), 60);
  buf.writeFloatLE(Number(cfg.colorWeight), 64);
  buf.writeFloatLE(Number(cfg.shWeight), 68);
  buf.writeFloatLE(Number(cfg.massPower), 72);
  buf.writeFloatLE(Number(cfg.maxMergedScaleRatio), 76);
  buf.writeFloatLE(Number(cfg.klRegScaleRatio), 80);
  buf.writeUInt32LE(cfg.filterIsolated ? 1 : 0, 84);
  return buf;
}

function parseFrameResultHeader(buf) {
  return {
    inPoints: buf.readUInt32LE(0),
    outPoints: buf.readUInt32LE(4),
    pruned: buf.readUInt32LE(8) !== 0,
    stage1Pruned: buf.readUInt32LE(12),
    stage3Merges: buf.readUInt32LE(16),
    rounds: buf.readUInt32LE(20),
    outBytes: buf.readUInt32LE(24),
    h2dMs: buf.readDoubleLE(32),
    decodeMs: buf.readDoubleLE(40),
    mergeMs: buf.readDoubleLE(48),
    repackMs: buf.readDoubleLE(56),
    d2hMs: buf.readDoubleLE(64),
    peakVramBytes: Number(buf.readBigUInt64LE(72)),
  };
}

class BinaryPipeReader {
  constructor(stream) {
    this._chunks = [];
    this._total = 0;
    this._waiter = null;
    this._ended = false;
    this._err = null;

    stream.on('data', chunk => {
      this._chunks.push(chunk);
      this._total += chunk.length;
      this._tryResolve();
    });
    stream.on('error', err => {
      this._err = err;
      this._tryReject();
    });
    stream.on('end', () => {
      this._ended = true;
      this._tryReject();
    });
    stream.on('close', () => {
      this._ended = true;
      this._tryReject();
    });
  }

  _tryResolve() {
    if (!this._waiter || this._total < this._waiter.need) return;
    const { need, resolve } = this._waiter;
    this._waiter = null;
    resolve(this._consume(need));
  }

  _tryReject() {
    if (!this._waiter) return;
    if (this._total >= this._waiter.need) {
      this._tryResolve();
      return;
    }
    const { reject } = this._waiter;
    this._waiter = null;
    reject(this._err || new Error('GPU worker stdout closed unexpectedly'));
  }

  _consume(need) {
    if (need === 0) return Buffer.alloc(0);
    if (this._chunks.length === 1 && this._chunks[0].length === need) {
      const out = this._chunks.pop();
      this._total = 0;
      return out;
    }
    const out = Buffer.allocUnsafe(need);
    let off = 0;
    while (off < need) {
      const head = this._chunks[0];
      const take = Math.min(need - off, head.length);
      head.copy(out, off, 0, take);
      off += take;
      if (take === head.length) {
        this._chunks.shift();
      } else {
        this._chunks[0] = head.subarray(take);
      }
    }
    this._total -= need;
    return out;
  }

  readExact(need) {
    if (this._total >= need) return Promise.resolve(this._consume(need));
    if (this._err) return Promise.reject(this._err);
    if (this._ended) return Promise.reject(new Error('GPU worker stdout closed before response completed'));
    return new Promise((resolve, reject) => {
      this._waiter = { need, resolve, reject };
    });
  }
}

function writeAllStream(stream, buffers) {
  return new Promise((resolve, reject) => {
    let idx = 0;
    const onErr = err => {
      cleanup();
      reject(err);
    };
    const onDrain = () => pump();
    const cleanup = () => {
      stream.off('error', onErr);
      stream.off('drain', onDrain);
    };
    const pump = () => {
      while (idx < buffers.length) {
        const chunk = buffers[idx++];
        if (!chunk || chunk.length === 0) continue;
        if (!stream.write(chunk)) return;
      }
      cleanup();
      resolve();
    };
    stream.on('error', onErr);
    stream.on('drain', onDrain);
    pump();
  });
}

function ensureGpuBinary({ allowAutoBuild = true } = {}) {
  if (process.env.GS_MOMENT_MERGE_DISABLE_GPU === '1') {
    return { available: false, binPath: null, reason: 'GPU backend disabled by GS_MOMENT_MERGE_DISABLE_GPU=1' };
  }
  const overridePath = process.env.GS_MOMENT_MERGE_GPU_BIN;
  if (overridePath) {
    if (fs.existsSync(overridePath)) return { available: true, binPath: overridePath, reason: null };
    return { available: false, binPath: null, reason: `Configured GPU binary not found: ${overridePath}` };
  }
  if (isBinaryUpToDate()) {
    return { available: true, binPath: BIN_PATH, reason: null };
  }
  if (fs.existsSync(BIN_PATH) && !allowAutoBuild) {
    return { available: true, binPath: BIN_PATH, reason: null };
  }
  if (!allowAutoBuild) {
    return { available: false, binPath: null, reason: 'GPU binary not built yet' };
  }
  const sm = detectLocalSm();
  if (!sm) {
    return { available: false, binPath: null, reason: 'No NVIDIA CUDA GPU detected via nvidia-smi' };
  }
  if (!findNvcc()) {
    if (fs.existsSync(BIN_PATH)) return { available: true, binPath: BIN_PATH, reason: null };
    return { available: false, binPath: null, reason: 'CUDA Toolkit (nvcc) not found to build GPU binary' };
  }
  try {
    buildGpuBinary({ force: false, quiet: true });
    return { available: true, binPath: BIN_PATH, reason: null };
  } catch (err) {
    if (fs.existsSync(BIN_PATH)) return { available: true, binPath: BIN_PATH, reason: null };
    return { available: false, binPath: null, reason: `Failed to build CUDA binary: ${err?.message || err}` };
  }
}

class GpuMergeSession {
  constructor(binPath) {
    this.binPath = binPath;
    this.proc = spawn(binPath, [], {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    this.reader = new BinaryPipeReader(this.proc.stdout);
    this.stderrChunks = [];
    this.closed = false;
    this.exited = false;
    this.exitCode = null;
    this._queue = Promise.resolve();

    this.proc.stderr.on('data', d => {
      if (this.stderrChunks.length < 32) this.stderrChunks.push(d.toString('utf8'));
    });
    this.proc.on('exit', code => {
      this.exited = true;
      this.exitCode = code;
    });
  }

  _stderrSummary() {
    const s = this.stderrChunks.join('').trim();
    return s ? ` (${s})` : '';
  }

  _enqueue(fn) {
    const next = this._queue.then(fn, fn);
    this._queue = next.then(() => {}, () => {});
    return next;
  }

  async _readStatusOrThrow() {
    let hdr;
    try {
      hdr = await this.reader.readExact(8);
    } catch (err) {
      throw new Error(`GPU worker response failed${this._stderrSummary()}: ${err.message}`);
    }
    const magic = hdr.readUInt32LE(0);
    const status = hdr.readUInt32LE(4);
    if (magic !== PROTO_MAGIC) {
      throw new Error(`GPU worker protocol desync (magic=0x${magic.toString(16)})${this._stderrSummary()}`);
    }
    if (status !== 0) {
      const lenBuf = await this.reader.readExact(4);
      const errLen = lenBuf.readUInt32LE(0);
      const errMsg = errLen > 0 ? (await this.reader.readExact(errLen)).toString('utf8') : `status=${status}`;
      const e = new Error(errMsg);
      e.gpuStatus = status;
      if (status === 4 || errMsg === 'EMPTY_CROP') e.code = 'EMPTY_CROP';
      throw e;
    }
  }

  info() {
    return this._enqueue(async () => {
      const req = Buffer.allocUnsafe(8);
      req.writeUInt32LE(PROTO_MAGIC, 0);
      req.writeUInt32LE(CMD_INFO, 4);
      await writeAllStream(this.proc.stdin, [req]);
      await this._readStatusOrThrow();
      const lenBuf = await this.reader.readExact(4);
      const jsonLen = lenBuf.readUInt32LE(0);
      const jsonBuf = await this.reader.readExact(jsonLen);
      return JSON.parse(jsonBuf.toString('utf8'));
    });
  }

  merge4dv1Frame(rawBuf, maxPoints, opts = {}) {
    return this._enqueue(async () => {
      const req = Buffer.allocUnsafe(8);
      req.writeUInt32LE(PROTO_MAGIC, 0);
      req.writeUInt32LE(CMD_MERGE_4DV1, 4);
      const paramsBuf = packMergeParams(maxPoints, opts);
      const lenBuf = Buffer.allocUnsafe(4);
      lenBuf.writeUInt32LE(rawBuf.length, 0);
      await writeAllStream(this.proc.stdin, [req, paramsBuf, lenBuf, rawBuf]);
      await this._readStatusOrThrow();
      const frBuf = await this.reader.readExact(80);
      const fr = parseFrameResultHeader(frBuf);
      const frameBuf = await this.reader.readExact(fr.outBytes);
      return {
        frameBuf,
        inPoints: fr.inPoints,
        outPoints: fr.outPoints,
        pruned: fr.pruned,
        stage1Pruned: fr.stage1Pruned,
        stage3Merges: fr.stage3Merges,
        rounds: fr.rounds,
        peakVramBytes: fr.peakVramBytes,
        timings: {
          h2dMs: fr.h2dMs,
          decodeMs: fr.decodeMs,
          mergeMs: fr.mergeMs,
          repackMs: fr.repackMs,
          d2hMs: fr.d2hMs,
        },
      };
    });
  }

  mergeSoaFrame({
    count,
    pos,
    scale = null,
    logScale = null,
    quat,
    rgb,
    alpha,
    shN = null,
    shDim = 0,
    shStride = 0,
    shLabels = null,
    maxPoints = 0,
    ...opts
  }) {
    return this._enqueue(async () => {
      const t0 = performance.now();
      const activeShDim = shN && shDim > 0 ? shDim : 0;
      const isLogScale = !scale && Boolean(logScale);
      const scaleArr = isLogScale ? logScale : scale;
      if (!scaleArr) throw new Error('mergeSoaFrame requires either scale or logScale');
      const hasShLabels = Boolean(shLabels);
      const flags = (isLogScale ? 1 : 0) | (hasShLabels ? 2 : 0);

      const asBuf = (ta, expectedElems) => {
        const sub = ta.length === expectedElems ? ta : ta.subarray(0, expectedElems);
        return Buffer.from(sub.buffer, sub.byteOffset, sub.byteLength);
      };

      let shCompactBuf = null;
      if (activeShDim > 0) {
        const inStride = shStride > 0 ? shStride : activeShDim;
        if (inStride === activeShDim) {
          shCompactBuf = asBuf(shN, count * activeShDim);
        } else {
          const compact = new Float32Array(count * activeShDim);
          for (let i = 0; i < count; i++) {
            const sb = i * inStride, db = i * activeShDim;
            for (let d = 0; d < activeShDim; d++) compact[db + d] = shN[sb + d];
          }
          shCompactBuf = Buffer.from(compact.buffer);
        }
      }

      const req = Buffer.allocUnsafe(8);
      req.writeUInt32LE(PROTO_MAGIC, 0);
      req.writeUInt32LE(CMD_MERGE_SOA, 4);
      const paramsBuf = packMergeParams(maxPoints, opts);
      const metaBuf = Buffer.allocUnsafe(12);
      metaBuf.writeUInt32LE(count, 0);
      metaBuf.writeUInt32LE(activeShDim, 4);
      metaBuf.writeUInt32LE(flags, 8);

      const parts = [
        req, paramsBuf, metaBuf,
        asBuf(pos, count * 3),
        asBuf(scaleArr, count * 3),
        asBuf(quat, count * 4),
        asBuf(rgb, count * 3),
        asBuf(alpha, count),
      ];
      if (shCompactBuf) parts.push(shCompactBuf);
      if (hasShLabels) parts.push(asBuf(shLabels, count));

      await writeAllStream(this.proc.stdin, parts);
      await this._readStatusOrThrow();

      const frBuf = await this.reader.readExact(80);
      const fr = parseFrameResultHeader(frBuf);
      const payload = await this.reader.readExact(fr.outBytes);

      const M = fr.outPoints;
      // Copy into aligned ArrayBuffer so Float32Array/Uint32Array views are always 4-byte aligned
      const aligned = new ArrayBuffer(payload.length);
      Buffer.from(aligned).set(payload);
      let off = 0;
      const takeF32 = n => { const a = new Float32Array(aligned, off, n); off += n * 4; return a; };
      const takeU32 = n => { const a = new Uint32Array(aligned, off, n); off += n * 4; return a; };

      const outPos = takeF32(M * 3);
      const outScale = takeF32(M * 3);
      const outLogScale = takeF32(M * 3);
      const outQuat = takeF32(M * 4);
      const outRgb = takeF32(M * 3);
      const outAlpha = takeF32(M);
      const outShN = activeShDim > 0 ? takeF32(M * activeShDim) : null;
      const outShLabels = hasShLabels ? takeU32(M) : null;

      const elapsedMs = +(performance.now() - t0).toFixed(2);
      const cfg = { ...DEFAULTS, ...opts };
      return {
        count: M,
        pos: outPos,
        scale: outScale,
        logScale: outLogScale,
        quat: outQuat,
        rgb: outRgb,
        alpha: outAlpha,
        shN: outShN,
        shLabels: outShLabels,
        stats: {
          backend: 'gpu',
          inputCount: count,
          outputCount: M,
          targetBudget: Math.floor(Number(maxPoints) || 0),
          stage1Pruned: fr.stage1Pruned,
          stage3Merges: fr.stage3Merges,
          rounds: fr.rounds,
          elapsedMs,
          h2dMs: +fr.h2dMs.toFixed(2),
          decodeMs: +fr.decodeMs.toFixed(2),
          mergeMs: +fr.mergeMs.toFixed(2),
          repackMs: +fr.repackMs.toFixed(2),
          d2hMs: +fr.d2hMs.toFixed(2),
          peakVramBytes: fr.peakVramBytes,
          opacityMode: cfg.opacityMode,
          geomWeight: cfg.geomWeight,
          colorWeight: cfg.colorWeight,
        },
      };
    });
  }

  processV4Slice({ inputPath, outputTmpPath, reservedDataStart, frames, maxPoints, mergeOpts = {} }) {
    return this._enqueue(async () => {
      const req = Buffer.allocUnsafe(8);
      req.writeUInt32LE(PROTO_MAGIC, 0);
      req.writeUInt32LE(CMD_PROCESS_V4_SLICE, 4);
      const paramsBuf = packMergeParams(maxPoints, mergeOpts);
      const inPathBuf = Buffer.from(inputPath, 'utf8');
      const outPathBuf = Buffer.from(outputTmpPath, 'utf8');
      const hdrBuf = Buffer.allocUnsafe(20);
      hdrBuf.writeBigUInt64LE(BigInt(reservedDataStart), 0);
      hdrBuf.writeUInt32LE(frames.length, 8);
      hdrBuf.writeUInt32LE(inPathBuf.length, 12);
      hdrBuf.writeUInt32LE(outPathBuf.length, 16);

      const frameTable = Buffer.allocUnsafe(frames.length * 16);
      for (let i = 0; i < frames.length; i++) {
        frameTable.writeBigUInt64LE(BigInt(frames[i].offset), i * 16);
        frameTable.writeUInt32LE(frames[i].byteLength, i * 16 + 8);
        frameTable.writeUInt32LE(0, i * 16 + 12);
      }

      await writeAllStream(this.proc.stdin, [req, paramsBuf, hdrBuf, inPathBuf, outPathBuf, frameTable]);
      await this._readStatusOrThrow();

      const sumBuf = await this.reader.readExact(64);
      const timings = {
        diskReadMs: sumBuf.readDoubleLE(0),
        h2dMs: sumBuf.readDoubleLE(8),
        decodeMs: sumBuf.readDoubleLE(16),
        mergeMs: sumBuf.readDoubleLE(24),
        repackMs: sumBuf.readDoubleLE(32),
        d2hMs: sumBuf.readDoubleLE(40),
        diskWriteMs: sumBuf.readDoubleLE(48),
        peakVramBytes: Number(sumBuf.readBigUInt64LE(56)),
      };
      const resBuf = await this.reader.readExact(frames.length * 24);
      const results = new Array(frames.length);
      for (let i = 0; i < frames.length; i++) {
        const off = i * 24;
        results[i] = {
          outOffset: Number(resBuf.readBigUInt64LE(off)),
          outByteLength: resBuf.readUInt32LE(off + 8),
          inPoints: resBuf.readUInt32LE(off + 12),
          outPoints: resBuf.readUInt32LE(off + 16),
          pruned: resBuf.readUInt32LE(off + 20) !== 0,
        };
      }
      return { results, timings };
    });
  }

  async close() {
    if (this.closed) return;
    this.closed = true;
    if (this.exited) return;
    try {
      const req = Buffer.allocUnsafe(8);
      req.writeUInt32LE(PROTO_MAGIC, 0);
      req.writeUInt32LE(CMD_SHUTDOWN, 4);
      this.proc.stdin.write(req);
      this.proc.stdin.end();
    } catch {}
    await new Promise(resolve => {
      if (this.exited) return resolve();
      const timer = setTimeout(() => {
        try { this.proc.kill('SIGKILL'); } catch {}
        resolve();
      }, 3000);
      this.proc.once('exit', () => {
        clearTimeout(timer);
        resolve();
      });
    });
  }
}

let cachedProbe = null;
let cachedProbeKey = null;

async function probeGpuBackend({ allowAutoBuild = true, refresh = false } = {}) {
  const key = `${process.env.GS_MOMENT_MERGE_DISABLE_GPU || ''}|${process.env.GS_MOMENT_MERGE_GPU_BIN || ''}`;
  if (!refresh && cachedProbe && cachedProbeKey === key) return cachedProbe;

  const bin = ensureGpuBinary({ allowAutoBuild });
  if (!bin.available) {
    const res = { available: false, binPath: null, reason: bin.reason };
    cachedProbe = res;
    cachedProbeKey = key;
    return res;
  }

  const session = new GpuMergeSession(bin.binPath);
  try {
    const info = await session.info();
    const res = { available: true, binPath: bin.binPath, ...info };
    cachedProbe = res;
    cachedProbeKey = key;
    return res;
  } catch (err) {
    const res = { available: false, binPath: bin.binPath, reason: err?.message || String(err) };
    cachedProbe = res;
    cachedProbeKey = key;
    return res;
  } finally {
    await session.close();
  }
}

async function createGpuSession({ allowAutoBuild = true } = {}) {
  const bin = ensureGpuBinary({ allowAutoBuild });
  if (!bin.available) {
    throw new Error(bin.reason || 'GPU backend unavailable');
  }
  const session = new GpuMergeSession(bin.binPath);
  try {
    const info = await session.info();
    session.deviceInfo = info;
    return session;
  } catch (err) {
    await session.close();
    throw err;
  }
}

async function mergeGaussiansToBudgetGpu(input) {
  const session = await createGpuSession();
  try {
    return await session.mergeSoaFrame(input);
  } finally {
    await session.close();
  }
}

module.exports = {
  OPACITY_MODE_TO_ID,
  packMergeParams,
  ensureGpuBinary,
  probeGpuBackend,
  createGpuSession,
  GpuMergeSession,
  mergeGaussiansToBudgetGpu,
};

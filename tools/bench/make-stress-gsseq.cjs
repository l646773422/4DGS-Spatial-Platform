#!/usr/bin/env node
'use strict';

/**
 * Build deterministic multi-tier Gaussian stress-ladder .gsseq v4 (chunk-4dv)
 * fixtures for PICO performance curve sweeps (SH0 and SH3 with bit-identical
 * positions, scales, rotations, RGB, and opacities at every tier).
 *
 * Each tier contains 3 consecutive real animated frames resampled to exact
 * target Gaussian counts: [50k, 100k, 150k, 200k, 300k, 400k, 500k].
 *   - target <= srcCount: stratified deterministic subsample across the body
 *   - target >  srcCount: stratified replication with deterministic ±2 mm jitter
 */

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { mortonOrder, packFrameTo4dv1 } = require('../converters/pack-gs4d-gsseq-v4.cjs');
const { parseChunk4dvFrame } = require('../../ar/ply-sequence-worker.js');

const GSEQ_MAGIC = Buffer.from('GSEQ', 'ascii');
const DEFAULT_TIERS = [50000, 100000, 150000, 200000, 300000, 400000, 500000];
const FRAMES_PER_TIER = 3;
const SQRT2 = Math.SQRT2;
const INV_2047 = 1 / 2047;
const INV_1023 = 1 / 1023;
const INV_255 = 1 / 255;

function align8(v) {
  const rem = v % 8;
  return rem === 0 ? v : v + (8 - rem);
}

function hashUnit(seed) {
  let x = (seed ^ 0x9e3779b9) >>> 0;
  x = Math.imul(x ^ (x >>> 16), 0x85ebca6b) >>> 0;
  x = Math.imul(x ^ (x >>> 13), 0xc2b2ae35) >>> 0;
  x = (x ^ (x >>> 16)) >>> 0;
  return x / 4294967295;
}

function decode4dv1ToEval(buf) {
  const d = parseChunk4dvFrame(buf, [0, 0, 1], false);
  const n = d.count;
  const pos = new Float32Array(n * 3);
  const logScale = new Float32Array(n * 3);
  const quat = new Float32Array(n * 4);
  const rgb = new Float32Array(n * 3);
  const alpha = new Float32Array(n);
  const shN = new Float32Array(n * 45);
  const { chunks, packed, shData, shCoeffs, shStride } = d;
  const shDim = shCoeffs * 3;
  const shRowBytes = shStride * 4;

  for (let i = 0; i < n; i++) {
    const c = (i >>> 8) * 20;
    const p4 = i * 4;
    const p3 = i * 3;

    const pw = packed[p4];
    pos[p3] = chunks[c] + (chunks[c + 3] - chunks[c]) * ((pw >>> 21) * INV_2047);
    pos[p3 + 1] = chunks[c + 1] + (chunks[c + 4] - chunks[c + 1]) * (((pw >>> 11) & 1023) * INV_1023);
    pos[p3 + 2] = chunks[c + 2] + (chunks[c + 5] - chunks[c + 2]) * ((pw & 2047) * INV_2047);

    const rw = packed[p4 + 1];
    const largest = rw >>> 30;
    const s0 = (((rw >>> 20) & 1023) * INV_1023 - 0.5) * SQRT2;
    const s1 = (((rw >>> 10) & 1023) * INV_1023 - 0.5) * SQRT2;
    const s2 = ((rw & 1023) * INV_1023 - 0.5) * SQRT2;
    const m = Math.sqrt(Math.max(0, 1 - (s0 * s0 + s1 * s1 + s2 * s2)));
    if (largest === 0) { quat[p4] = m; quat[p4 + 1] = s0; quat[p4 + 2] = s1; quat[p4 + 3] = s2; }
    else if (largest === 1) { quat[p4] = s0; quat[p4 + 1] = m; quat[p4 + 2] = s1; quat[p4 + 3] = s2; }
    else if (largest === 2) { quat[p4] = s0; quat[p4 + 1] = s1; quat[p4 + 2] = m; quat[p4 + 3] = s2; }
    else { quat[p4] = s0; quat[p4 + 1] = s1; quat[p4 + 2] = s2; quat[p4 + 3] = m; }

    const sw = packed[p4 + 2];
    logScale[p3] = chunks[c + 6] + (chunks[c + 9] - chunks[c + 6]) * ((sw >>> 21) * INV_2047);
    logScale[p3 + 1] = chunks[c + 7] + (chunks[c + 10] - chunks[c + 7]) * (((sw >>> 11) & 1023) * INV_1023);
    logScale[p3 + 2] = chunks[c + 8] + (chunks[c + 11] - chunks[c + 8]) * ((sw & 2047) * INV_2047);

    const cw = packed[p4 + 3];
    rgb[p3] = chunks[c + 12] + (chunks[c + 15] - chunks[c + 12]) * ((cw >>> 24) * INV_255);
    rgb[p3 + 1] = chunks[c + 13] + (chunks[c + 16] - chunks[c + 13]) * (((cw >>> 16) & 255) * INV_255);
    rgb[p3 + 2] = chunks[c + 14] + (chunks[c + 17] - chunks[c + 14]) * (((cw >>> 8) & 255) * INV_255);
    alpha[i] = Math.max(INV_255, (cw & 255) * INV_255);

    if (shDim > 0) {
      const shLo = chunks[c + 18];
      const shScale = (chunks[c + 19] - shLo) * INV_255;
      const srcBase = i * shRowBytes;
      const dstBase = i * 45;
      for (let dIdx = 0; dIdx < shDim; dIdx++) {
        shN[dstBase + dIdx] = shLo + shData[srcBase + dIdx] * shScale;
      }
    }
  }
  return { count: n, pos, logScale, quat, rgb, alpha, shN };
}

function resampleFrame(src, targetCount, jitterMeters = 0.002) {
  const n = src.count;
  const srcIdx = new Uint32Array(targetCount);
  const pos = new Float32Array(targetCount * 3);
  const logScale = new Float32Array(targetCount * 3);
  const quat = new Float32Array(targetCount * 4);
  const rgb = new Float32Array(targetCount * 3);
  const alpha = new Float32Array(targetCount);

  for (let k = 0; k < targetCount; k++) {
    let si;
    let copyIdx = 0;
    if (targetCount <= n) {
      si = Math.min(n - 1, Math.floor((k * n) / targetCount));
    } else {
      si = k % n;
      copyIdx = Math.floor(k / n);
    }
    srcIdx[k] = si;
    const s3 = si * 3;
    const s4 = si * 4;
    const k3 = k * 3;
    const k4 = k * 4;

    if (copyIdx === 0) {
      pos[k3] = src.pos[s3];
      pos[k3 + 1] = src.pos[s3 + 1];
      pos[k3 + 2] = src.pos[s3 + 2];
    } else {
      const baseSeed = Math.imul(k + 1, 2654435761) ^ Math.imul(copyIdx + 17, 2246822519);
      pos[k3] = src.pos[s3] + (hashUnit(baseSeed) * 2 - 1) * jitterMeters;
      pos[k3 + 1] = src.pos[s3 + 1] + (hashUnit(baseSeed + 1) * 2 - 1) * jitterMeters;
      pos[k3 + 2] = src.pos[s3 + 2] + (hashUnit(baseSeed + 2) * 2 - 1) * jitterMeters;
    }
    logScale[k3] = src.logScale[s3];
    logScale[k3 + 1] = src.logScale[s3 + 1];
    logScale[k3 + 2] = src.logScale[s3 + 2];
    quat[k4] = src.quat[s4];
    quat[k4 + 1] = src.quat[s4 + 1];
    quat[k4 + 2] = src.quat[s4 + 2];
    quat[k4 + 3] = src.quat[s4 + 3];
    rgb[k3] = src.rgb[s3];
    rgb[k3 + 1] = src.rgb[s3 + 1];
    rgb[k3 + 2] = src.rgb[s3 + 2];
    alpha[k] = src.alpha[si];
  }

  return { count: targetCount, srcIdx, pos, logScale, quat, rgb, alpha };
}

function readSourceFrames(sourceGsseqPath, count) {
  const fd = fs.openSync(sourceGsseqPath, 'r');
  try {
    const prefix = Buffer.alloc(8);
    fs.readSync(fd, prefix, 0, 8, 0);
    if (prefix.subarray(0, 4).toString('ascii') !== 'GSEQ') {
      throw new Error(`Not a .gsseq file: ${sourceGsseqPath}`);
    }
    const headerLen = prefix.readUInt32LE(4);
    const headerBuf = Buffer.alloc(headerLen);
    fs.readSync(fd, headerBuf, 0, headerLen, 8);
    const header = JSON.parse(headerBuf.toString('utf8'));
    if (header.version !== 4 || header.codec !== 'chunk-4dv') {
      throw new Error(`Expected v4 chunk-4dv source, got v${header.version} ${header.codec}`);
    }
    const frames = [];
    for (let i = 0; i < count; i++) {
      const f = header.frames[i];
      const buf = Buffer.allocUnsafe(f.byteLength);
      let pos = 0;
      while (pos < f.byteLength) {
        pos += fs.readSync(fd, buf, pos, f.byteLength - pos, f.offset + pos);
      }
      const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
      frames.push(decode4dv1ToEval(ab));
    }
    return { fps: header.fps || 25, frames };
  } finally {
    fs.closeSync(fd);
  }
}

function buildStressFixtures(sourceGsseqPath, outRoot, opts = {}) {
  const tiers = opts.tiers || DEFAULT_TIERS;
  const framesPerTier = opts.framesPerTier || FRAMES_PER_TIER;
  const { fps, frames: srcFrames } = readSourceFrames(sourceGsseqPath, framesPerTier);
  const totalFrames = tiers.length * framesPerTier;
  const reservedDataStart = align8(8 + totalFrames * 160 + 4096);
  const reservedHeaderLen = reservedDataStart - 8;

  const outputs = [
    { id: 'stress-sh0', shBands: 0, name: 'StressLadder_SH0' },
    { id: 'stress-sh3', shBands: 3, name: 'StressLadder_SH3' },
  ];

  const writers = [];
  const mortonScratch = {};
  const t0 = Date.now();

  try {
    for (const cfg of outputs) {
      const outPath = path.join(outRoot, cfg.id, 'actor.gsseq');
      fs.mkdirSync(path.dirname(outPath), { recursive: true });
      const tmpPath = `${outPath}.${crypto.randomUUID()}.tmp`;
      const fd = fs.openSync(tmpPath, 'wx');
      fs.writeSync(fd, Buffer.alloc(reservedDataStart), 0, reservedDataStart, 0);
      writers.push({
        ...cfg,
        outPath,
        tmpPath,
        fd,
        cursor: reservedDataStart,
        frameMeta: [],
      });
    }

    let globalIdx = 0;
    for (let ti = 0; ti < tiers.length; ti++) {
      const targetCount = tiers[ti];
      for (let fi = 0; fi < framesPerTier; fi++) {
        const src = srcFrames[fi];
        const resampled = resampleFrame(src, targetCount);
        const order = mortonOrder(resampled.pos, resampled.count, mortonScratch);

        for (const w of writers) {
          const frameBuf = packFrameTo4dv1(resampled, order, src.shN, w.shBands);
          let written = 0;
          while (written < frameBuf.length) {
            written += fs.writeSync(w.fd, frameBuf, written, frameBuf.length - written, w.cursor + written);
          }
          const nextCursor = align8(w.cursor + frameBuf.length);
          if (nextCursor > w.cursor + frameBuf.length) {
            const pad = nextCursor - (w.cursor + frameBuf.length);
            fs.writeSync(w.fd, Buffer.alloc(pad), 0, pad, w.cursor + frameBuf.length);
          }
          w.frameMeta.push({
            sourceFrame: globalIdx,
            offset: w.cursor,
            byteLength: frameBuf.length,
            points: resampled.count,
          });
          w.cursor = nextCursor;
        }
        globalIdx++;
      }
      console.log(`[Tier ${ti + 1}/${tiers.length}] ${targetCount.toLocaleString()} pts x ${framesPerTier} frames`);
    }

    const summaries = [];
    for (const w of writers) {
      const headerObj = {
        version: 4,
        codec: 'chunk-4dv',
        compression: 'none',
        name: w.name,
        fps,
        frameCount: w.frameMeta.length,
        frames: w.frameMeta,
        stressTiers: tiers.map((points, idx) => ({
          points,
          startFrame: idx * framesPerTier,
          frameCount: framesPerTier,
        })),
      };
      const jsonBuf = Buffer.from(JSON.stringify(headerObj), 'utf8');
      if (jsonBuf.length > reservedHeaderLen) {
        throw new Error(`Header JSON (${jsonBuf.length}) exceeded reserved (${reservedHeaderLen})`);
      }
      const headerBuf = Buffer.alloc(reservedHeaderLen, 0x20);
      jsonBuf.copy(headerBuf, 0);
      const lenBuf = Buffer.allocUnsafe(4);
      lenBuf.writeUInt32LE(reservedHeaderLen, 0);
      fs.writeSync(w.fd, GSEQ_MAGIC, 0, 4, 0);
      fs.writeSync(w.fd, lenBuf, 0, 4, 4);
      fs.writeSync(w.fd, headerBuf, 0, headerBuf.length, 8);
      fs.closeSync(w.fd);
      w.fd = null;
      fs.renameSync(w.tmpPath, w.outPath);

      const size = fs.statSync(w.outPath).size;
      summaries.push({
        id: w.id,
        shBands: w.shBands,
        frames: w.frameMeta.length,
        tiers,
        bytes: size,
        MiB: +(size / 1048576).toFixed(2),
        output: w.outPath,
      });
    }

    console.log(JSON.stringify({ elapsedSec: +((Date.now() - t0) / 1000).toFixed(2), outputs: summaries }, null, 2));
    return summaries;
  } finally {
    for (const w of writers) {
      if (w.fd !== null) try { fs.closeSync(w.fd); } catch {}
      if (fs.existsSync(w.tmpPath)) try { fs.unlinkSync(w.tmpPath); } catch {}
    }
  }
}

function main() {
  const args = process.argv.slice(2);
  let sourcePath = path.resolve(__dirname, '../../dist/Latin_Solo_Person4D_GOP00-07_SH3_v4.gsseq');
  let outRoot = path.resolve(__dirname, '../../local-media/sequences');
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--source') sourcePath = path.resolve(args[++i]);
    else if (args[i] === '--out-root') outRoot = path.resolve(args[++i]);
  }
  buildStressFixtures(sourcePath, outRoot);
}

if (require.main === module) main();
module.exports = { buildStressFixtures, DEFAULT_TIERS, FRAMES_PER_TIER };

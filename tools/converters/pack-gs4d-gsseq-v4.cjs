#!/usr/bin/env node
'use strict';

/**
 * Bake LatinSolo-Person4D v1 (.gs4d) sequences into random-access .gsseq v4 containers
 * using 4DV-style Morton-ordered 256-point per-chunk quantization (codec: "chunk-4dv"):
 *   - position: 11/10/11 bit per-chunk min/max
 *   - scale:    11/10/11 bit per-chunk log-space min/max
 *   - rotation: 2+10+10+10 bit smallest-three quaternion on [-1/sqrt(2), 1/sqrt(2)]
 *   - color:    8/8/8 bit per-chunk per-channel RGB + 8-bit global [0,1] sigmoid alpha
 *   - sh_n:     per-point 8-bit per-chunk min/max (zero vector clustering loss!)
 *
 * Pure Node.js, zero external dependencies.
 */

const fs = require('node:fs');
const path = require('node:path');
const { planGs4dSequence, openGs4dOutputs, loadGs4dGop, evaluateGs4dAt } = require('./pack-gs4d-gsseq-v2.cjs');
const { pruneGaussians, pruneToBudget, compactEvaluatedFrame } = require('./prune-gaussians.cjs');

const GSEQ_MAGIC = Buffer.from('GSEQ', 'ascii');
const CHUNK4DV_MAGIC = 0x31564434; // '4DV1' little-endian
const CHUNK_SIZE = 256;
const CHUNK_FLOATS = 20; // 5 RGBA32F texels
const INV_SQRT2 = Math.SQRT1_2;
const SH_BAND_COEFFS = [0, 3, 8, 15];

function align8(v) {
  const rem = v % 8;
  return rem === 0 ? v : v + (8 - rem);
}

function part1By2(n) {
  n &= 0x3FF;
  n = (n | (n << 16)) & 0x030000FF;
  n = (n | (n << 8)) & 0x0300F00F;
  n = (n | (n << 4)) & 0x030C30C3;
  n = (n | (n << 2)) & 0x09249249;
  return n >>> 0;
}

/**
 * Fast O(N) 3D Morton ordering via 3-pass 10-bit LSD radix sort.
 */
function mortonOrder(pos, count, scratch) {
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let i = 0, p3 = 0; i < count; i++, p3 += 3) {
    const x = pos[p3], y = pos[p3 + 1], z = pos[p3 + 2];
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (y < minY) minY = y; if (y > maxY) maxY = y;
    if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
  }
  const invX = 1023 / Math.max(1e-8, maxX - minX);
  const invY = 1023 / Math.max(1e-8, maxY - minY);
  const invZ = 1023 / Math.max(1e-8, maxZ - minZ);

  if (!scratch.keys || scratch.keys.length < count) {
    scratch.keys = new Uint32Array(count);
    scratch.idxA = new Uint32Array(count);
    scratch.idxB = new Uint32Array(count);
    scratch.hist = new Uint32Array(1024);
  }
  const keys = scratch.keys;
  const idxA = scratch.idxA;
  const idxB = scratch.idxB;
  const hist = scratch.hist;

  for (let i = 0, p3 = 0; i < count; i++, p3 += 3) {
    let gx = ((pos[p3] - minX) * invX) | 0;
    let gy = ((pos[p3 + 1] - minY) * invY) | 0;
    let gz = ((pos[p3 + 2] - minZ) * invZ) | 0;
    if (gx < 0) gx = 0; else if (gx > 1023) gx = 1023;
    if (gy < 0) gy = 0; else if (gy > 1023) gy = 1023;
    if (gz < 0) gz = 0; else if (gz > 1023) gz = 1023;
    keys[i] = (part1By2(gx) | (part1By2(gy) << 1) | (part1By2(gz) << 2)) >>> 0;
    idxA[i] = i;
  }

  let src = idxA;
  let dst = idxB;
  for (let shift = 0; shift < 30; shift += 10) {
    hist.fill(0);
    for (let i = 0; i < count; i++) {
      hist[(keys[src[i]] >>> shift) & 1023]++;
    }
    let sum = 0;
    for (let b = 0; b < 1024; b++) {
      const c = hist[b];
      hist[b] = sum;
      sum += c;
    }
    for (let i = 0; i < count; i++) {
      const id = src[i];
      dst[hist[(keys[id] >>> shift) & 1023]++] = id;
    }
    const tmp = src; src = dst; dst = tmp;
  }
  return src;
}

/**
 * Pack one evaluated frame into a 4DV1 binary frame buffer (Morton-ordered 256-point chunks).
 */
function packFrameTo4dv1(evalFrame, order, shNFull, shBands) {
  const { count, srcIdx, pos, logScale, quat, rgb, alpha } = evalFrame;
  if (count <= 0) throw new Error('Frame evaluated to 0 active Gaussians');

  const shCoeffs = SH_BAND_COEFFS[shBands];
  const shDim = shCoeffs * 3;
  const chunkCount = Math.ceil(count / CHUNK_SIZE);
  const chunksBytes = chunkCount * CHUNK_FLOATS * 4;
  const packedBytes = count * 16;
  const shBytes = count * shDim;
  const totalBytes = 32 + chunksBytes + packedBytes + shBytes;

  const buf = Buffer.allocUnsafe(totalBytes);
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);

  // 32-byte 4DV1 header
  view.setUint32(0, CHUNK4DV_MAGIC, true);
  view.setUint32(4, count, true);
  view.setUint32(8, chunkCount, true);
  view.setUint8(12, shBands);
  view.setUint8(13, 0); // flags = 0 (classic rasterization)
  view.setUint8(14, CHUNK_FLOATS);
  view.setUint8(15, 0);
  view.setUint32(16, 0, true);
  view.setUint32(20, 0, true);
  view.setUint32(24, 0, true);
  view.setUint32(28, 0, true);

  let off = 32;
  const chunks = new Float32Array(buf.buffer, buf.byteOffset + off, chunkCount * CHUNK_FLOATS);
  off += chunksBytes;
  const packed = new Uint32Array(buf.buffer, buf.byteOffset + off, count * 4);
  off += packedBytes;
  const shOut = shDim > 0 ? new Uint8Array(buf.buffer, buf.byteOffset + off, shBytes) : null;

  for (let c = 0; c < chunkCount; c++) {
    const start = c * CHUNK_SIZE;
    const end = Math.min(count, start + CHUNK_SIZE);

    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    let minSx = Infinity, minSy = Infinity, minSz = Infinity;
    let maxSx = -Infinity, maxSy = -Infinity, maxSz = -Infinity;
    let minR = Infinity, minG = Infinity, minB = Infinity;
    let maxR = -Infinity, maxG = -Infinity, maxB = -Infinity;
    let minSh = Infinity, maxSh = -Infinity;

    for (let i = start; i < end; i++) {
      const k = order[i];
      const k3 = k * 3;
      const x = pos[k3], y = pos[k3 + 1], z = pos[k3 + 2];
      if (x < minX) minX = x; if (x > maxX) maxX = x;
      if (y < minY) minY = y; if (y > maxY) maxY = y;
      if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;

      const sx = logScale[k3], sy = logScale[k3 + 1], sz = logScale[k3 + 2];
      if (sx < minSx) minSx = sx; if (sx > maxSx) maxSx = sx;
      if (sy < minSy) minSy = sy; if (sy > maxSy) maxSy = sy;
      if (sz < minSz) minSz = sz; if (sz > maxSz) maxSz = sz;

      let r = rgb[k3], g = rgb[k3 + 1], b = rgb[k3 + 2];
      if (shBands === 0) {
        if (r < 0) r = 0; if (g < 0) g = 0; if (b < 0) b = 0;
      }
      if (r < minR) minR = r; if (r > maxR) maxR = r;
      if (g < minG) minG = g; if (g > maxG) maxG = g;
      if (b < minB) minB = b; if (b > maxB) maxB = b;

      if (shDim > 0) {
        const sBase = srcIdx[k] * 45;
        for (let d = 0; d < shDim; d++) {
          const v = shNFull[sBase + d];
          if (v < minSh) minSh = v;
          if (v > maxSh) maxSh = v;
        }
      }
    }

    if (!(maxX > minX)) maxX = minX + 1e-6;
    if (!(maxY > minY)) maxY = minY + 1e-6;
    if (!(maxZ > minZ)) maxZ = minZ + 1e-6;
    // Clamp per-chunk scale floor at -14 (exp(-14) < 1e-6 m) only if chunk contains both tiny & normal splats
    const loSx = Math.max(-14.0, minSx);
    const loSy = Math.max(-14.0, minSy);
    const loSz = Math.max(-14.0, minSz);
    const hiSx = Math.max(loSx + 1e-6, maxSx);
    const hiSy = Math.max(loSy + 1e-6, maxSy);
    const hiSz = Math.max(loSz + 1e-6, maxSz);
    if (!(maxR > minR)) maxR = minR + 1e-6;
    if (!(maxG > minG)) maxG = minG + 1e-6;
    if (!(maxB > minB)) maxB = minB + 1e-6;
    if (shDim > 0) {
      if (!(maxSh > minSh)) maxSh = minSh + 1e-6;
    } else {
      minSh = 0; maxSh = 0;
    }

    const cb = c * CHUNK_FLOATS;
    chunks[cb + 0] = minX; chunks[cb + 1] = minY; chunks[cb + 2] = minZ; chunks[cb + 3] = maxX;
    chunks[cb + 4] = maxY; chunks[cb + 5] = maxZ; chunks[cb + 6] = loSx; chunks[cb + 7] = loSy;
    chunks[cb + 8] = loSz; chunks[cb + 9] = hiSx; chunks[cb + 10] = hiSy; chunks[cb + 11] = hiSz;
    chunks[cb + 12] = minR; chunks[cb + 13] = minG; chunks[cb + 14] = minB; chunks[cb + 15] = maxR;
    chunks[cb + 16] = maxG; chunks[cb + 17] = maxB; chunks[cb + 18] = minSh; chunks[cb + 19] = maxSh;

    const invX = 2047 / (maxX - minX);
    const invY = 1023 / (maxY - minY);
    const invZ = 2047 / (maxZ - minZ);
    const invSx = 2047 / (hiSx - loSx);
    const invSy = 1023 / (hiSy - loSy);
    const invSz = 2047 / (hiSz - loSz);
    const invR = 255 / (maxR - minR);
    const invG = 255 / (maxG - minG);
    const invB = 255 / (maxB - minB);
    const invSh = shDim > 0 ? (255 / (maxSh - minSh)) : 0;

    for (let i = start; i < end; i++) {
      const k = order[i];
      const k3 = k * 3;
      const k4 = k * 4;
      const p4 = i * 4;

      // 1. packed_position (11/10/11)
      let px = Math.round((pos[k3] - minX) * invX);
      let py = Math.round((pos[k3 + 1] - minY) * invY);
      let pz = Math.round((pos[k3 + 2] - minZ) * invZ);
      if (px < 0) px = 0; else if (px > 2047) px = 2047;
      if (py < 0) py = 0; else if (py > 1023) py = 1023;
      if (pz < 0) pz = 0; else if (pz > 2047) pz = 2047;
      packed[p4] = ((px << 21) | (py << 11) | pz) >>> 0;

      // 2. packed_rotation (2+10+10+10 smallest-three on [-1/sqrt(2), 1/sqrt(2)])
      let q0 = quat[k4], q1 = quat[k4 + 1], q2 = quat[k4 + 2], q3 = quat[k4 + 3];
      const a0 = Math.abs(q0), a1 = Math.abs(q1), a2 = Math.abs(q2), a3 = Math.abs(q3);
      let largest = 0, maxA = a0;
      if (a1 > maxA) { maxA = a1; largest = 1; }
      if (a2 > maxA) { maxA = a2; largest = 2; }
      if (a3 > maxA) { largest = 3; }
      const sign = (largest === 0 ? q0 : largest === 1 ? q1 : largest === 2 ? q2 : q3) < 0 ? -1 : 1;
      q0 *= sign; q1 *= sign; q2 *= sign; q3 *= sign;
      let s0, s1, s2;
      if (largest === 0) { s0 = q1; s1 = q2; s2 = q3; }
      else if (largest === 1) { s0 = q0; s1 = q2; s2 = q3; }
      else if (largest === 2) { s0 = q0; s1 = q1; s2 = q3; }
      else { s0 = q0; s1 = q1; s2 = q2; }
      let r0 = Math.round((s0 * INV_SQRT2 + 0.5) * 1023);
      let r1 = Math.round((s1 * INV_SQRT2 + 0.5) * 1023);
      let r2 = Math.round((s2 * INV_SQRT2 + 0.5) * 1023);
      if (r0 < 0) r0 = 0; else if (r0 > 1023) r0 = 1023;
      if (r1 < 0) r1 = 0; else if (r1 > 1023) r1 = 1023;
      if (r2 < 0) r2 = 0; else if (r2 > 1023) r2 = 1023;
      packed[p4 + 1] = ((largest << 30) | (r0 << 20) | (r1 << 10) | r2) >>> 0;

      // 3. packed_scale (11/10/11 log-space)
      let sx = Math.round((logScale[k3] - loSx) * invSx);
      let sy = Math.round((logScale[k3 + 1] - loSy) * invSy);
      let sz = Math.round((logScale[k3 + 2] - loSz) * invSz);
      if (sx < 0) sx = 0; else if (sx > 2047) sx = 2047;
      if (sy < 0) sy = 0; else if (sy > 1023) sy = 1023;
      if (sz < 0) sz = 0; else if (sz > 2047) sz = 2047;
      packed[p4 + 2] = ((sx << 21) | (sy << 11) | sz) >>> 0;

      // 4. packed_color (8/8/8 per-chunk RGB + 8 global [0,1] alpha)
      let cr = rgb[k3], cg = rgb[k3 + 1], cbv = rgb[k3 + 2];
      if (shBands === 0) {
        if (cr < 0) cr = 0; if (cg < 0) cg = 0; if (cbv < 0) cbv = 0;
      }
      let qr = Math.round((cr - minR) * invR);
      let qg = Math.round((cg - minG) * invG);
      let qb = Math.round((cbv - minB) * invB);
      let qa = Math.round(alpha[k] * 255);
      if (qr < 0) qr = 0; else if (qr > 255) qr = 255;
      if (qg < 0) qg = 0; else if (qg > 255) qg = 255;
      if (qb < 0) qb = 0; else if (qb > 255) qb = 255;
      if (qa < 1) qa = 1; else if (qa > 255) qa = 255;
      packed[p4 + 3] = ((qr << 24) | (qg << 16) | (qb << 8) | qa) >>> 0;

      // 5. Optional per-point 8-bit SH (per-chunk adaptive minSh..maxSh)
      if (shDim > 0) {
        const sBase = srcIdx[k] * 45;
        const dBase = i * shDim;
        for (let d = 0; d < shDim; d++) {
          let q = Math.round((shNFull[sBase + d] - minSh) * invSh);
          if (q < 0) q = 0; else if (q > 255) q = 255;
          shOut[dBase + d] = q;
        }
      }
    }
  }

  return buf;
}

function packGs4dToV4(inputDir, outDir, opts = {}) {
  const fps = opts.fps ?? 25;
  const minAlpha = opts.minAlpha ?? (1 / 255);
  const shBandsList = opts.shBandsList ?? [0, 1, 3];
  const baseName = (opts.name && opts.name.trim()) || path.basename(path.resolve(inputDir));

  const { gops, reservedDataStart } = planGs4dSequence(inputDir, opts, shBandsList, fps, minAlpha);
  const reservedHeaderLen = reservedDataStart - 8;
  const needShN = shBandsList.some(b => b > 0);
  const writers = [];
  const tStart = Date.now();
  const evalScratch = {};
  const mortonScratch = {};

  try {
    openGs4dOutputs(writers, 4, shBandsList, baseName, outDir, opts.singleOutputPath, reservedDataStart);
    for (let gi = 0; gi < gops.length; gi++) {
      const gInfo = gops[gi];
      const tGop0 = Date.now();
      const gop = loadGs4dGop(gInfo.filePath, needShN);
      const tLoadMs = Date.now() - tGop0;
      const framesInGop = Math.round(gop.duration * fps);
      const srcStart = gop.manifest.source_start ?? (gInfo.gop * framesInGop);
      const srcStride = gop.manifest.source_stride ?? 1;
      const baseFps = gop.manifest.fps || 25;

      let gopPtsSum = 0;
      for (let f = 0; f < framesInGop; f++) {
        const localTime = f / fps;
        const sourceFrame = Math.round(srcStart + (localTime * baseFps) * srcStride);
        let evaluated = evaluateGs4dAt(gop, localTime, minAlpha, evalScratch);
        if (opts.prune) {
          const pruned = pruneGaussians({
            count: evaluated.count,
            pos: evaluated.pos,
            logScale: evaluated.logScale,
            alpha: evaluated.alpha,
            ...(opts.pruneMinAlpha != null ? { minAlpha: opts.pruneMinAlpha } : {}),
            ...(opts.pruneMaxScaleRatio != null ? { floaterScaleRatio: opts.pruneMaxScaleRatio } : {}),
          });
          evaluated = compactEvaluatedFrame(evaluated, pruned);
        }
        if (opts.maxPoints > 0 && evaluated.count > opts.maxPoints) {
          evaluated = compactEvaluatedFrame(evaluated, pruneToBudget({
            count: evaluated.count,
            pos: evaluated.pos,
            logScale: evaluated.logScale,
            alpha: evaluated.alpha,
            maxPoints: opts.maxPoints,
          }));
        }
        const order = mortonOrder(evaluated.pos, evaluated.count, mortonScratch);
        gopPtsSum += evaluated.count;

        for (const w of writers) {
          const frameBuf = packFrameTo4dv1(evaluated, order, gop.base.sh_n, w.bands);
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
            sourceFrame,
            offset: w.cursor,
            byteLength: frameBuf.length,
            points: evaluated.count,
          });
          w.cursor = nextCursor;
          w.totalPoints += evaluated.count;
          if (evaluated.count < w.minPoints) w.minPoints = evaluated.count;
          if (evaluated.count > w.maxPoints) w.maxPoints = evaluated.count;
        }
      }

      const elapsed = ((Date.now() - tStart) / 1000).toFixed(1);
      console.log(
        `[GOP ${String(gop.manifest.gop).padStart(2, '0')} (${gi + 1}/${gops.length})] ` +
        `srcN=${gop.points.toLocaleString()} -> ${framesInGop} frames, ` +
        `avg=${Math.round(gopPtsSum / framesInGop).toLocaleString()} pts/frame ` +
        `(load=${tLoadMs}ms, gop=${Date.now() - tGop0}ms, total=${elapsed}s)`
      );
    }

    const summaries = [];
    for (const w of writers) {
      const headerObj = {
        version: 4,
        codec: 'chunk-4dv',
        compression: 'none',
        name: w.seqName,
        fps,
        frameCount: w.frameMeta.length,
        frames: w.frameMeta,
      };
      const jsonBuf = Buffer.from(JSON.stringify(headerObj), 'utf8');
      if (jsonBuf.length > reservedHeaderLen) {
        throw new Error(`Header JSON (${jsonBuf.length}) exceeded reserved space (${reservedHeaderLen})`);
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

      const totalBytes = fs.statSync(w.outPath).size;
      summaries.push({
        version: 4,
        codec: 'chunk-4dv',
        shBands: w.bands,
        name: w.seqName,
        fps,
        frameCount: w.frameMeta.length,
        minSourceFrame: w.frameMeta[0].sourceFrame,
        maxSourceFrame: w.frameMeta[w.frameMeta.length - 1].sourceFrame,
        minPoints: w.minPoints,
        avgPoints: Math.round(w.totalPoints / w.frameMeta.length),
        maxPoints: w.maxPoints,
        totalBytes,
        totalMiB: +(totalBytes / 1048576).toFixed(2),
        output: w.outPath,
      });
    }

    console.log(JSON.stringify({ elapsedSec: +((Date.now() - tStart) / 1000).toFixed(2), outputs: summaries }, null, 2));
    return summaries;
  } finally {
    for (const w of writers) {
      if (w.fd !== null) {
        try { fs.closeSync(w.fd); } catch {}
      }
      if (fs.existsSync(w.tmpPath)) {
        try { fs.unlinkSync(w.tmpPath); } catch {}
      }
    }
  }
}

function main() {
  const args = process.argv.slice(2);
  let inputDir = null;
  let outDir = null;
  let singleOutputPath = null;
  let fps = 25;
  let minAlpha = 1 / 255;
  let shBandsList = [0, 1, 3];
  let name = null;
  let onlyGop = null;
  let maxGops = null;
  let prune = false;
  let pruneMinAlpha = null;
  let pruneMaxScaleRatio = null;
  let maxPoints = 0;

  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '-o' || a === '--out-dir') outDir = args[++i];
    else if (a === '--output') singleOutputPath = args[++i];
    else if (a === '--fps') fps = Number(args[++i]);
    else if (a === '--min-alpha') minAlpha = Number(args[++i]);
    else if (a === '--sh' || a === '--sh-bands') {
      shBandsList = args[++i].split(',').map(s => s.trim() === '' ? NaN : Number(s));
    }
    else if (a === '--name') name = args[++i];
    else if (a === '--gop') onlyGop = Number(args[++i]);
    else if (a === '--max-gops') maxGops = Number(args[++i]);
    else if (a === '--max-points') maxPoints = Math.floor(Number(args[++i]));
    else if (a === '--prune') prune = true;
    else if (a === '--prune-min-alpha') { prune = true; pruneMinAlpha = Number(args[++i]); }
    else if (a === '--prune-max-scale-ratio') { prune = true; pruneMaxScaleRatio = Number(args[++i]); }
    else if (!inputDir && !a.startsWith('-')) inputDir = a;
    else throw new Error(`Unexpected argument: ${a}`);
  }

  if (!inputDir || !(fps > 0) || !shBandsList.length || !Number.isFinite(maxPoints) || maxPoints < 0) {
    console.error(
      'Usage: node tools/converters/pack-gs4d-gsseq-v4.cjs <gs4d_dir> [-o <out_dir>] [--sh 0,1,3] ' +
      '[--fps 25] [--name <base_name>] [--max-points N] [--gop N] [--max-gops N]'
    );
    process.exit(2);
  }

  const resolvedIn = path.resolve(inputDir);
  const resolvedOutDir = path.resolve(outDir || path.dirname(resolvedIn));
  if (singleOutputPath && shBandsList.length > 1) {
    throw new Error('--output can only be used with a single --sh band');
  }
  packGs4dToV4(resolvedIn, resolvedOutDir, {
    fps,
    minAlpha,
    shBandsList,
    name,
    onlyGop,
    maxGops,
    maxPoints,
    prune,
    pruneMinAlpha,
    pruneMaxScaleRatio,
    singleOutputPath: singleOutputPath ? path.resolve(singleOutputPath) : null,
  });
}

if (require.main === module) main();
module.exports = { mortonOrder, packFrameTo4dv1, packGs4dToV4 };

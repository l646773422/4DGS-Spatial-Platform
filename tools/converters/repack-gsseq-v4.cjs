#!/usr/bin/env node
'use strict';

/**
 * Universal .gsseq (v1 PLY / v2 SOG2 / v4 4DV1) -> .gsseq v4 (chunk-4dv) repacker
 * with optional budget-driven visual-contribution pruning (`--max-points N`).
 *
 * Default (`--max-points 0` / omitted): no budget cap, direct conversion.
 * When `--max-points N` is set: frames with `count <= N` stay untouched; frames
 * exceeding `N` are pruned to the top `N` points by visual contribution score
 * (matching the GSSEQ Asset Viewer's live preview).
 *
 * Pure Node.js, zero external dependencies.
 */

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { mortonOrder, packFrameTo4dv1 } = require('./pack-gs4d-gsseq-v4.cjs');
const { pruneToBudget, compactEvaluatedFrame } = require('./prune-gaussians.cjs');

const GSEQ_MAGIC = Buffer.from('GSEQ', 'ascii');
const SH_C0 = 0.28209479177387814;
const SH_BAND_COEFFS = [0, 3, 8, 15];
const INV_SQRT2 = Math.SQRT1_2;
const PLY_TYPES = {
  char: [1, 'getInt8'], int8: [1, 'getInt8'],
  uchar: [1, 'getUint8'], uint8: [1, 'getUint8'],
  short: [2, 'getInt16'], int16: [2, 'getInt16'],
  ushort: [2, 'getUint16'], uint16: [2, 'getUint16'],
  int: [4, 'getInt32'], int32: [4, 'getInt32'],
  uint: [4, 'getUint32'], uint32: [4, 'getUint32'],
  float: [4, 'getFloat32'], float32: [4, 'getFloat32'],
  double: [8, 'getFloat64'], float64: [8, 'getFloat64'],
};

function align8(v) {
  const rem = v % 8;
  return rem === 0 ? v : v + (8 - rem);
}

function readGsseqHeader(fd) {
  const prefix = Buffer.alloc(8);
  fs.readSync(fd, prefix, 0, 8, 0);
  if (prefix.toString('ascii', 0, 4) !== 'GSEQ') throw new Error('Invalid .gsseq magic');
  const headerLen = prefix.readUInt32LE(4);
  const raw = Buffer.alloc(headerLen);
  fs.readSync(fd, raw, 0, headerLen, 8);
  return JSON.parse(raw.toString('utf8'));
}

function decodePlyFrame(buf) {
  const nl = buf.indexOf(Buffer.from('end_header\n'));
  const crlf = buf.indexOf(Buffer.from('end_header\r\n'));
  const endIdx = nl >= 0 && (crlf < 0 || nl < crlf) ? nl : crlf;
  if (endIdx < 0) throw new Error('Invalid PLY header');
  const dataStart = endIdx + (endIdx === nl ? 11 : 12);
  const lines = buf.subarray(0, endIdx).toString('ascii').split(/\r?\n/);
  let count = 0, inVertex = false, offset = 0, antialiased = false;
  const props = new Map();
  for (const line of lines) {
    const t = line.trim();
    if (/^comment\s+antialiased(\s+1)?$/i.test(t)) antialiased = true;
    else if (t.startsWith('element ')) {
      const parts = t.split(/\s+/);
      inVertex = parts[1] === 'vertex';
      if (inVertex) count = Number(parts[2]);
    } else if (inVertex && t.startsWith('property ')) {
      const parts = t.split(/\s+/);
      const spec = PLY_TYPES[parts[1]];
      if (!spec) throw new Error(`Unsupported PLY property type: ${parts[1]}`);
      props.set(parts[2], { offset, fn: spec[1] });
      offset += spec[0];
    }
  }
  const stride = offset;
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const read = (row, name) => {
    const p = props.get(name);
    if (!p) throw new Error(`Missing PLY property ${name}`);
    return p.fn.includes('8') ? view[p.fn](row + p.offset) : view[p.fn](row + p.offset, true);
  };
  let restCount = 0;
  while (props.has(`f_rest_${restCount}`)) restCount++;
  const shBands = restCount === 45 ? 3 : restCount === 24 ? 2 : restCount === 9 ? 1 : 0;
  const shCoeffs = SH_BAND_COEFFS[shBands];
  const shDim = shCoeffs * 3;

  const srcIdx = new Uint32Array(count);
  const pos = new Float32Array(count * 3);
  const logScale = new Float32Array(count * 3);
  const quat = new Float32Array(count * 4);
  const rgb = new Float32Array(count * 3);
  const alpha = new Float32Array(count);
  const shNFull = shDim > 0 ? new Float32Array(count * shDim) : null;

  for (let i = 0; i < count; i++) {
    const row = dataStart + i * stride;
    const p3 = i * 3, p4 = i * 4;
    srcIdx[i] = i;
    pos[p3] = read(row, 'x'); pos[p3 + 1] = read(row, 'y'); pos[p3 + 2] = read(row, 'z');
    logScale[p3] = read(row, 'scale_0'); logScale[p3 + 1] = read(row, 'scale_1'); logScale[p3 + 2] = read(row, 'scale_2');
    const q0 = read(row, 'rot_0'), q1 = read(row, 'rot_1'), q2 = read(row, 'rot_2'), q3 = read(row, 'rot_3');
    const ql = Math.hypot(q0, q1, q2, q3) || 1;
    quat[p4] = q0 / ql; quat[p4 + 1] = q1 / ql; quat[p4 + 2] = q2 / ql; quat[p4 + 3] = q3 / ql;
    rgb[p3] = Math.min(1, Math.max(0, 0.5 + SH_C0 * read(row, 'f_dc_0')));
    rgb[p3 + 1] = Math.min(1, Math.max(0, 0.5 + SH_C0 * read(row, 'f_dc_1')));
    rgb[p3 + 2] = Math.min(1, Math.max(0, 0.5 + SH_C0 * read(row, 'f_dc_2')));
    const op = read(row, 'opacity');
    alpha[i] = op >= 0 ? 1 / (1 + Math.exp(-op)) : Math.exp(op) / (1 + Math.exp(op));
    if (shNFull) {
      const base = i * shDim;
      for (let k = 0; k < shCoeffs; k++) {
        shNFull[base + k * 3] = read(row, `f_rest_${k}`);
        shNFull[base + k * 3 + 1] = read(row, `f_rest_${shCoeffs + k}`);
        shNFull[base + k * 3 + 2] = read(row, `f_rest_${shCoeffs * 2 + k}`);
      }
    }
  }
  return { evaluated: { count, srcIdx, pos, logScale, quat, rgb, alpha }, shNFull, shBands, antialiased };
}

function decodeSog2Frame(buf) {
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  if (view.getUint32(0, true) !== 0x32474F53) throw new Error('Invalid SOG2 magic');
  const count = view.getUint32(4, true);
  const shNCount = view.getUint32(8, true);
  const shBands = view.getUint8(12);
  const quatEncoding = view.getUint8(13);
  const flags = view.getUint8(14);
  const antialiased = (flags & 2) !== 0;
  const min0 = view.getFloat32(16, true), min1 = view.getFloat32(20, true), min2 = view.getFloat32(24, true);
  const sp0 = view.getFloat32(28, true) - min0, sp1 = view.getFloat32(32, true) - min1, sp2 = view.getFloat32(36, true) - min2;
  const lut = new Float32Array(buf.buffer, buf.byteOffset + 48, 1024);

  let off = 48 + 4096;
  const meansLabel = new Uint16Array(buf.buffer, buf.byteOffset + off, count * 4); off += count * 8;
  const quatMeta = new Uint8Array(buf.buffer, buf.byteOffset + off, count * 4); off += count * 4;
  const scaleIdx = new Uint8Array(buf.buffer, buf.byteOffset + off, count * 4); off += count * 4;
  const sh0Idx = new Uint8Array(buf.buffer, buf.byteOffset + off, count * 4); off += count * 4;
  const shCoeffs = SH_BAND_COEFFS[shBands];
  const shDim = shCoeffs * 3;
  const shStrideBytes = shCoeffs > 0 ? Math.ceil(shDim / 4) * 4 : 0;
  const shNCentroids = shCoeffs > 0 ? new Uint8Array(buf.buffer, buf.byteOffset + off, shNCount * shStrideBytes) : null;

  const srcIdx = new Uint32Array(count);
  const pos = new Float32Array(count * 3);
  const logScale = new Float32Array(count * 3);
  const quat = new Float32Array(count * 4);
  const rgb = new Float32Array(count * 3);
  const alpha = new Float32Array(count);
  const shNFull = shDim > 0 ? new Float32Array(count * shDim) : null;
  const decAxis = (q, lo, sp) => { const v = lo + (q / 65535) * sp; return v >= 0 ? Math.expm1(v) : -Math.expm1(-v); };

  for (let i = 0; i < count; i++) {
    const p3 = i * 3, p4 = i * 4;
    srcIdx[i] = i;
    pos[p3] = decAxis(meansLabel[p4], min0, sp0);
    pos[p3 + 1] = decAxis(meansLabel[p4 + 1], min1, sp1);
    pos[p3 + 2] = decAxis(meansLabel[p4 + 2], min2, sp2);

    logScale[p3] = Math.log(Math.max(1e-7, lut[scaleIdx[p4] * 4]));
    logScale[p3 + 1] = Math.log(Math.max(1e-7, lut[scaleIdx[p4 + 1] * 4]));
    logScale[p3 + 2] = Math.log(Math.max(1e-7, lut[scaleIdx[p4 + 2] * 4]));

    // SOG2 LUT channel 1 (.g) already stores display RGB in [0, 1] (not f_dc).
    rgb[p3] = Math.min(1, Math.max(0, lut[sh0Idx[p4] * 4 + 1]));
    rgb[p3 + 1] = Math.min(1, Math.max(0, lut[sh0Idx[p4 + 1] * 4 + 1]));
    rgb[p3 + 2] = Math.min(1, Math.max(0, lut[sh0Idx[p4 + 2] * 4 + 1]));
    alpha[i] = Math.min(1, Math.max(0, lut[sh0Idx[p4 + 3] * 4 + 3]));

    if (quatEncoding === 0) {
      const ax = (quatMeta[p4] - 128) / 127, ay = (quatMeta[p4 + 1] - 128) / 127, az = (quatMeta[p4 + 2] - 128) / 127;
      const d = Math.hypot(ax, ay, az), n = d * (Math.PI / 2);
      const k = d > 1e-6 ? Math.sin(n) / d : Math.PI / 2;
      quat[p4] = Math.cos(n); quat[p4 + 1] = ax * k; quat[p4 + 2] = ay * k; quat[p4 + 3] = az * k;
    } else {
      const tx = (quatMeta[p4] / 255 - 0.5) * Math.SQRT2;
      const ty = (quatMeta[p4 + 1] / 255 - 0.5) * Math.SQRT2;
      const tz = (quatMeta[p4 + 2] / 255 - 0.5) * Math.SQRT2;
      const d = Math.sqrt(Math.max(0, 1 - (tx * tx + ty * ty + tz * tz)));
      const m = quatMeta[p4 + 3] - 252;
      if (m === 0) { quat[p4] = d; quat[p4 + 1] = tx; quat[p4 + 2] = ty; quat[p4 + 3] = tz; }
      else if (m === 1) { quat[p4] = tx; quat[p4 + 1] = d; quat[p4 + 2] = ty; quat[p4 + 3] = tz; }
      else if (m === 2) { quat[p4] = tx; quat[p4 + 1] = ty; quat[p4 + 2] = d; quat[p4 + 3] = tz; }
      else { quat[p4] = tx; quat[p4 + 1] = ty; quat[p4 + 2] = tz; quat[p4 + 3] = d; }
    }

    if (shNFull) {
      const label = meansLabel[p4 + 3] + ((flags & 1) ? (quatMeta[p4 + 3] << 16) : 0);
      const sBase = label * shStrideBytes;
      const dBase = i * shDim;
      for (let k = 0; k < shDim; k++) {
        shNFull[dBase + k] = lut[shNCentroids[sBase + k] * 4 + 2];
      }
    }
  }
  return { evaluated: { count, srcIdx, pos, logScale, quat, rgb, alpha }, shNFull, shBands, antialiased };
}

function decode4dv1Frame(buf) {
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  if (view.getUint32(0, true) !== 0x31564434) throw new Error('Invalid 4DV1 magic');
  const count = view.getUint32(4, true);
  const chunkCount = view.getUint32(8, true);
  const shBands = view.getUint8(12);
  const flags = view.getUint8(13);
  const antialiased = (flags & 2) !== 0;
  const shCoeffs = SH_BAND_COEFFS[shBands];
  const shDim = shCoeffs * 3;
  let off = 32;
  const chunks = new Float32Array(buf.buffer, buf.byteOffset + off, chunkCount * 20); off += chunkCount * 80;
  const packed = new Uint32Array(buf.buffer, buf.byteOffset + off, count * 4); off += count * 16;
  const rawSh = shDim > 0 ? new Uint8Array(buf.buffer, buf.byteOffset + off, count * shDim) : null;

  const srcIdx = new Uint32Array(count);
  const pos = new Float32Array(count * 3);
  const logScale = new Float32Array(count * 3);
  const quat = new Float32Array(count * 4);
  const rgb = new Float32Array(count * 3);
  const alpha = new Float32Array(count);
  const shNFull = shDim > 0 ? new Float32Array(count * shDim) : null;

  for (let i = 0; i < count; i++) {
    const c = (i >>> 8) * 20;
    const p3 = i * 3, p4 = i * 4;
    srcIdx[i] = i;
    const pw = packed[p4];
    pos[p3] = chunks[c] + (chunks[c + 3] - chunks[c]) * ((pw >>> 21) / 2047);
    pos[p3 + 1] = chunks[c + 1] + (chunks[c + 4] - chunks[c + 1]) * (((pw >>> 11) & 1023) / 1023);
    pos[p3 + 2] = chunks[c + 2] + (chunks[c + 5] - chunks[c + 2]) * ((pw & 2047) / 2047);

    const sw = packed[p4 + 2];
    logScale[p3] = chunks[c + 6] + (chunks[c + 9] - chunks[c + 6]) * ((sw >>> 21) / 2047);
    logScale[p3 + 1] = chunks[c + 7] + (chunks[c + 10] - chunks[c + 7]) * (((sw >>> 11) & 1023) / 1023);
    logScale[p3 + 2] = chunks[c + 8] + (chunks[c + 11] - chunks[c + 8]) * ((sw & 2047) / 2047);

    const rw = packed[p4 + 1];
    const kMax = rw >>> 30;
    const q0 = (((rw >>> 20) & 1023) / 1023 - 0.5) * 2 * INV_SQRT2;
    const q1 = (((rw >>> 10) & 1023) / 1023 - 0.5) * 2 * INV_SQRT2;
    const q2 = ((rw & 1023) / 1023 - 0.5) * 2 * INV_SQRT2;
    const m = Math.sqrt(Math.max(0, 1 - (q0 * q0 + q1 * q1 + q2 * q2)));
    if (kMax === 0) { quat[p4] = m; quat[p4 + 1] = q0; quat[p4 + 2] = q1; quat[p4 + 3] = q2; }
    else if (kMax === 1) { quat[p4] = q0; quat[p4 + 1] = m; quat[p4 + 2] = q1; quat[p4 + 3] = q2; }
    else if (kMax === 2) { quat[p4] = q0; quat[p4 + 1] = q1; quat[p4 + 2] = m; quat[p4 + 3] = q2; }
    else { quat[p4] = q0; quat[p4 + 1] = q1; quat[p4 + 2] = q2; quat[p4 + 3] = m; }

    const cw = packed[p4 + 3];
    rgb[p3] = chunks[c + 12] + (chunks[c + 15] - chunks[c + 12]) * ((cw >>> 24) / 255);
    rgb[p3 + 1] = chunks[c + 13] + (chunks[c + 16] - chunks[c + 13]) * (((cw >>> 16) & 255) / 255);
    rgb[p3 + 2] = chunks[c + 14] + (chunks[c + 17] - chunks[c + 14]) * (((cw >>> 8) & 255) / 255);
    alpha[i] = (cw & 255) / 255;

    if (shNFull) {
      const shLo = chunks[c + 18], shSc = (chunks[c + 19] - shLo) / 255;
      const base = i * shDim;
      for (let k = 0; k < shDim; k++) shNFull[base + k] = shLo + rawSh[base + k] * shSc;
    }
  }
  return { evaluated: { count, srcIdx, pos, logScale, quat, rgb, alpha }, shNFull, shBands, antialiased };
}

function repackGsseqToV4(inputPath, outputPath, opts = {}) {
  const maxPoints = Math.floor(Number(opts.maxPoints) || 0);
  if (!(maxPoints >= 0)) throw new Error('maxPoints must be >= 0');
  const inFd = fs.openSync(inputPath, 'r');
  let outFd = null;
  const tmpPath = `${outputPath}.${crypto.randomUUID()}.tmp`;
  const t0 = Date.now();
  try {
    const hdr = readGsseqHeader(inFd);
    if (!['ply', 'sog-quantized', 'chunk-4dv'].includes(hdr.codec)) {
      throw new Error(`Unsupported source codec for v4 repack: ${hdr.codec}`);
    }
    let frames = hdr.frames.slice();
    if (opts.maxFrames > 0) frames = frames.slice(0, opts.maxFrames);
    if (!frames.length) throw new Error('Input .gsseq has 0 frames');

    const reservedDataStart = align8(8 + frames.length * 160 + (hdr.actorCalibration ? 8192 : 4096));
    const reservedHeaderLen = reservedDataStart - 8;
    fs.mkdirSync(path.dirname(outputPath), { recursive: true });
    outFd = fs.openSync(tmpPath, 'wx');
    let cursor = reservedDataStart;
    const outFrames = [];
    const mortonScratch = {};
    let totalIn = 0, totalOut = 0, minPts = Infinity, maxPts = 0, prunedFrames = 0;

    for (let i = 0; i < frames.length; i++) {
      const f = frames[i];
      const raw = Buffer.allocUnsafe(f.byteLength);
      fs.readSync(inFd, raw, 0, f.byteLength, f.offset);
      const dec = hdr.codec === 'ply' ? decodePlyFrame(raw)
        : hdr.codec === 'sog-quantized' ? decodeSog2Frame(raw)
        : decode4dv1Frame(raw);
      let evaluated = dec.evaluated;
      totalIn += evaluated.count;
      if (maxPoints > 0 && evaluated.count > maxPoints) {
        const res = pruneToBudget({
          count: evaluated.count,
          pos: evaluated.pos,
          logScale: evaluated.logScale,
          alpha: evaluated.alpha,
          maxPoints,
        });
        evaluated = compactEvaluatedFrame(evaluated, res);
        prunedFrames++;
      }
      const shBands = opts.shBands != null ? Math.min(dec.shBands, opts.shBands) : dec.shBands;
      const order = mortonOrder(evaluated.pos, evaluated.count, mortonScratch);
      const frameBuf = packFrameTo4dv1(evaluated, order, dec.shNFull, shBands);
      if (dec.antialiased) frameBuf[13] |= 2;

      let written = 0;
      while (written < frameBuf.length) {
        written += fs.writeSync(outFd, frameBuf, written, frameBuf.length - written, cursor + written);
      }
      const nextCursor = align8(cursor + frameBuf.length);
      if (nextCursor > cursor + frameBuf.length) {
        const pad = nextCursor - (cursor + frameBuf.length);
        fs.writeSync(outFd, Buffer.alloc(pad), 0, pad, cursor + frameBuf.length);
      }
      outFrames.push({
        sourceFrame: f.sourceFrame ?? i,
        offset: cursor,
        byteLength: frameBuf.length,
        points: evaluated.count,
      });
      cursor = nextCursor;
      totalOut += evaluated.count;
      if (evaluated.count < minPts) minPts = evaluated.count;
      if (evaluated.count > maxPts) maxPts = evaluated.count;
      if ((i + 1) % 25 === 0 || i === frames.length - 1) {
        console.log(`[repack ${i + 1}/${frames.length}] ${dec.evaluated.count.toLocaleString()} -> ${evaluated.count.toLocaleString()} pts (${((Date.now() - t0) / 1000).toFixed(1)}s)`);
      }
    }

    const outHdr = {
      version: 4,
      codec: 'chunk-4dv',
      compression: 'none',
      name: (opts.name && opts.name.trim()) || hdr.name || path.basename(outputPath, '.gsseq'),
      fps: opts.fps || hdr.fps || 25,
      frameCount: outFrames.length,
      ...(hdr.actorCalibration ? { actorCalibration: hdr.actorCalibration } : {}),
      frames: outFrames,
    };
    const jsonBuf = Buffer.from(JSON.stringify(outHdr), 'utf8');
    if (jsonBuf.length > reservedHeaderLen) throw new Error('Repack header overflow');
    const headerBuf = Buffer.alloc(reservedHeaderLen, 0x20);
    jsonBuf.copy(headerBuf, 0);
    const lenBuf = Buffer.allocUnsafe(4);
    lenBuf.writeUInt32LE(reservedHeaderLen, 0);
    fs.writeSync(outFd, GSEQ_MAGIC, 0, 4, 0);
    fs.writeSync(outFd, lenBuf, 0, 4, 4);
    fs.writeSync(outFd, headerBuf, 0, headerBuf.length, 8);
    fs.closeSync(outFd);
    outFd = null;
    fs.renameSync(tmpPath, outputPath);

    const outBytes = fs.statSync(outputPath).size;
    const summary = {
      version: 4,
      codec: 'chunk-4dv',
      name: outHdr.name,
      fps: outHdr.fps,
      frameCount: outFrames.length,
      maxPointsBudget: maxPoints,
      prunedFrames,
      avgInPoints: Math.round(totalIn / outFrames.length),
      avgOutPoints: Math.round(totalOut / outFrames.length),
      minPoints: minPts,
      maxPoints: maxPts,
      totalBytes: outBytes,
      totalMiB: +(outBytes / 1048576).toFixed(2),
      elapsedSec: +((Date.now() - t0) / 1000).toFixed(2),
      output: outputPath,
    };
    console.log(JSON.stringify(summary, null, 2));
    return summary;
  } finally {
    try { fs.closeSync(inFd); } catch {}
    if (outFd !== null) try { fs.closeSync(outFd); } catch {}
    if (fs.existsSync(tmpPath)) try { fs.unlinkSync(tmpPath); } catch {}
  }
}

function main() {
  const args = process.argv.slice(2);
  let inputPath = null, outputPath = null, maxPoints = 0, fps = null, name = null, shBands = null, maxFrames = 0;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '-o' || a === '--output') outputPath = args[++i];
    else if (a === '--max-points') maxPoints = Math.floor(Number(args[++i]));
    else if (a === '--fps') fps = Number(args[++i]);
    else if (a === '--name') name = args[++i];
    else if (a === '--sh' || a === '--sh-bands') shBands = Number(args[++i]);
    else if (a === '--max-frames') maxFrames = Math.floor(Number(args[++i]));
    else if (!inputPath && !a.startsWith('-')) inputPath = a;
    else throw new Error(`Unexpected argument: ${a}`);
  }
  if (!inputPath || !Number.isFinite(maxPoints) || maxPoints < 0) {
    console.error('Usage: node tools/converters/repack-gsseq-v4.cjs <in.gsseq> [-o <out.gsseq>] [--max-points N] [--sh 0..3] [--fps N] [--name <name>] [--max-frames N]');
    process.exit(2);
  }
  const resolvedIn = path.resolve(inputPath);
  const suffix = maxPoints > 0 ? `_max${Math.round(maxPoints / 1000)}k_v4.gsseq` : '_v4.gsseq';
  const resolvedOut = path.resolve(outputPath || resolvedIn.replace(/\.(gsseq|gseq)$/i, '') + suffix);
  if (resolvedIn === resolvedOut) throw new Error('Output path must differ from input path');
  repackGsseqToV4(resolvedIn, resolvedOut, { maxPoints, fps, name, shBands, maxFrames });
}

if (require.main === module) main();
module.exports = { repackGsseqToV4, decodePlyFrame, decodeSog2Frame, decode4dv1Frame };

#!/usr/bin/env node
'use strict';

/**
 * Pack a folder of i3DV anchor frames (.i3dv, magic I3V1) into a single
 * random-access .gsseq v3 container (codec: "i3dv-anchor", compression: "none"),
 * using compact GPU-ready I3A1 frame payloads:
 *   - FP32 anchor positions
 *   - FP16 anchor features + offset/cov scales (16 RGBA16F texels/anchor, 1024-wide aligned)
 *   - Uint8 normalized crop weights & scale multipliers (RGBA8, 10 per anchor)
 *   - FP32 packed MLP weights texture (16 x 340 RGBA32F)
 */

const fs = require('node:fs');
const path = require('node:path');

const GSEQ_MAGIC = Buffer.from('GSEQ', 'ascii');
const I3V1_MAGIC = 0x31563349; // 'I3V1' little-endian
const I3A1_MAGIC = 0x31413349; // 'I3A1' little-endian
const FLAG_HAS_SORT_DELTAS = 1;
const FEATURE_COUNT = 50;
const SLOT_COUNT = 10;
const ANCHOR_SIZE = 59;
const WEIGHT_TEX_WIDTH = 16;
const WEIGHT_TEX_HEIGHT = 340;
const WEIGHT_FLOATS = WEIGHT_TEX_WIDTH * WEIGHT_TEX_HEIGHT * 4; // 21760 floats = 87040 bytes
const I3A1_HEADER_BYTES = 32;

const FRAME_PATTERN = /frame[_-]?(\d+)/gi;
const NATURAL_SPLIT = /(\d+)/;

const f32Scratch = new Float32Array(1);
const u32Scratch = new Uint32Array(f32Scratch.buffer);

function float32ToFloat16(val) {
  if (!Number.isFinite(val)) {
    return Number.isNaN(val) ? 0x7e00 : (val < 0 ? 0xfbff : 0x7bff);
  }
  f32Scratch[0] = val;
  const x = u32Scratch[0];
  const sign = (x >>> 16) & 0x8000;
  let exp = ((x >>> 23) & 0xff) - 127 + 15;
  let mant = x & 0x007fffff;

  if (exp <= 0) {
    if (exp < -10) return sign;
    mant = (mant | 0x00800000) >>> (1 - exp);
    if (mant & 0x00001000) mant += 0x00002000;
    return sign | (mant >>> 13);
  }
  if (exp >= 31) {
    return sign | 0x7bff; // clamp to max finite half-float (65504)
  }
  // Round to nearest even
  const lsb = (mant >>> 13) & 1;
  mant += 0x00000fff + lsb;
  if (mant & 0x00800000) {
    mant = 0;
    exp += 1;
    if (exp >= 31) return sign | 0x7bff;
  }
  return sign | (exp << 10) | (mant >>> 13);
}

function naturalKey(text) {
  return text.split(NATURAL_SPLIT).map(part => (/^\d+$/.test(part) ? Number(part) : part.toLowerCase()));
}

function compareNatural(a, b) {
  const ka = naturalKey(a);
  const kb = naturalKey(b);
  const len = Math.min(ka.length, kb.length);
  for (let i = 0; i < len; i++) {
    if (ka[i] === kb[i]) continue;
    if (typeof ka[i] === 'number' && typeof kb[i] === 'number') return ka[i] - kb[i];
    return String(ka[i]).localeCompare(String(kb[i]));
  }
  return ka.length - kb.length;
}

function extractFrameNumber(relPath) {
  const norm = relPath.replace(/\\/g, '/');
  let match;
  let lastFrame = null;
  FRAME_PATTERN.lastIndex = 0;
  while ((match = FRAME_PATTERN.exec(norm)) !== null) {
    lastFrame = Number(match[1]);
  }
  if (Number.isSafeInteger(lastFrame)) return lastFrame;
  const stem = path.posix.basename(norm, path.posix.extname(norm));
  const stemNums = stem.match(/\d+/g);
  if (stemNums?.length) return Number(stemNums.at(-1));
  return null;
}

function align8(value) {
  const rem = value % 8;
  return rem === 0 ? value : value + (8 - rem);
}

function buildI3a1FrameSize(anchorCount, survivingSplats = 0) {
  return (
    I3A1_HEADER_BYTES +
    anchorCount * 3 * 4 +
    anchorCount * 64 * 2 +
    anchorCount * SLOT_COUNT * 4 +
    WEIGHT_FLOATS * 4 +
    survivingSplats * 4
  );
}

function computeSubGaussianDeltas(anchorCount, anchors, crop, offsets) {
  let survivingSplats = 0;
  const totalSlots = anchorCount * SLOT_COUNT;
  for (let i = 0; i < totalSlots; i++) {
    if (crop[i * 4] > 0) survivingSplats++;
  }
  const deltas = new Float32Array(survivingSplats * 3);
  const hidden = new Float32Array(FEATURE_COUNT);
  const w1 = offsets.first;
  const b1 = offsets.bias;
  const w2 = offsets.second;
  const b2 = offsets.outputBias;
  let maxDelta = 0;
  let out = 0;

  for (let a = 0; a < anchorCount; a++) {
    const base = a * ANCHOR_SIZE;
    const featStart = base + 3;
    for (let h = 0; h < FEATURE_COUNT; h++) {
      let acc = b1[h];
      const row = h * FEATURE_COUNT;
      for (let f = 0; f < FEATURE_COUNT; f++) {
        acc += anchors[featStart + f] * w1[row + f];
      }
      hidden[h] = acc > 0 ? acc : 0;
    }
    const sx = anchors[base + 53];
    const sy = anchors[base + 54];
    const sz = anchors[base + 55];
    for (let s = 0; s < SLOT_COUNT; s++) {
      if (crop[(a * SLOT_COUNT + s) * 4] <= 0) continue;
      let ox = b2[s * 3];
      let oy = b2[s * 3 + 1];
      let oz = b2[s * 3 + 2];
      const r0 = (s * 3) * FEATURE_COUNT;
      const r1 = (s * 3 + 1) * FEATURE_COUNT;
      const r2 = (s * 3 + 2) * FEATURE_COUNT;
      for (let h = 0; h < FEATURE_COUNT; h++) {
        const hv = hidden[h];
        if (hv === 0) continue;
        ox += hv * w2[r0 + h];
        oy += hv * w2[r1 + h];
        oz += hv * w2[r2 + h];
      }
      const dx = ox * sx;
      const dy = oy * sy;
      const dz = oz * sz;
      deltas[out] = dx;
      deltas[out + 1] = dy;
      deltas[out + 2] = dz;
      const absMax = Math.max(Math.abs(dx), Math.abs(dy), Math.abs(dz));
      if (absMax > maxDelta) maxDelta = absMax;
      out += 3;
    }
  }
  return { survivingSplats, deltas, maxDelta: maxDelta > 1e-6 ? maxDelta : 1.0 };
}

function packLayerRows(dst, startRow, inputs, outputs, first, bias, second, outputBias, secondStartRow) {
  // Layer 1: FEATURE_COUNT hidden neurons, each row has 16 vec4 = 64 floats
  for (let h = 0; h < FEATURE_COUNT; h++) {
    const rowBase = (startRow + h) * 64;
    const wBase = h * inputs;
    for (let f = 0; f < FEATURE_COUNT; f++) {
      dst[rowBase + f] = first[wBase + f];
    }
    dst[rowBase + 52] = bias[h];
    if (inputs === FEATURE_COUNT + 3) {
      dst[rowBase + 56] = first[wBase + FEATURE_COUNT];
      dst[rowBase + 57] = first[wBase + FEATURE_COUNT + 1];
      dst[rowBase + 58] = first[wBase + FEATURE_COUNT + 2];
    }
  }
  // Layer 2: outputs neurons
  for (let o = 0; o < outputs; o++) {
    const rowBase = (secondStartRow + o) * 64;
    const wBase = o * FEATURE_COUNT;
    for (let h = 0; h < FEATURE_COUNT; h++) {
      dst[rowBase + h] = second[wBase + h];
    }
    dst[rowBase + 52] = outputBias[o];
  }
}

function convertI3dvToI3a1(rawBuffer) {
  const ab = rawBuffer instanceof ArrayBuffer
    ? rawBuffer
    : rawBuffer.buffer.slice(rawBuffer.byteOffset, rawBuffer.byteOffset + rawBuffer.byteLength);
  if (ab.byteLength < 16) throw new Error('i3DV 文件过短');
  const header = new DataView(ab);
  if (header.getUint32(0, true) !== I3V1_MAGIC) {
    throw new Error('不支持的 i3DV 魔数 (期望 I3V1)');
  }
  const anchorCount = header.getUint32(4, true);
  const featCount = header.getUint32(8, true);
  const slotCount = header.getUint32(12, true);
  if (!anchorCount || featCount !== FEATURE_COUNT || slotCount !== SLOT_COUNT) {
    throw new Error(`不支持的 i3DV 参数: anchors=${anchorCount}, features=${featCount}, slots=${slotCount}`);
  }

  let offset = 16;
  const take = length => {
    const byteLen = length * 4;
    if (offset + byteLen > ab.byteLength) throw new Error('i3DV 文件长度不足');
    const data = new Float32Array(ab, offset, length);
    offset += byteLen;
    return data;
  };

  const anchors = take(anchorCount * ANCHOR_SIZE);
  const crop = take(anchorCount * SLOT_COUNT * 4);
  const takeLayer = (inputs, outputs) => ({
    inputs,
    outputs,
    first: take(FEATURE_COUNT * inputs),
    bias: take(FEATURE_COUNT),
    second: take(outputs * FEATURE_COUNT),
    outputBias: take(outputs),
  });
  const offsets = takeLayer(50, 30);
  const covariance = takeLayer(50, 70);
  const color = takeLayer(53, 30);
  const opacity = takeLayer(53, 10);
  if (offset !== ab.byteLength) {
    throw new Error(`i3DV 文件长度不匹配: 读取 ${offset} != 文件 ${ab.byteLength}`);
  }

  const { survivingSplats, deltas, maxDelta } = computeSubGaussianDeltas(anchorCount, anchors, crop, offsets);
  const outBytes = buildI3a1FrameSize(anchorCount, survivingSplats);
  const outBuf = Buffer.alloc(outBytes);
  const outAb = outBuf.buffer;
  const outBase = outBuf.byteOffset;

  const posOff = I3A1_HEADER_BYTES;
  const featOff = posOff + anchorCount * 12;
  const cropOff = featOff + anchorCount * 128;
  const weightsOff = cropOff + anchorCount * SLOT_COUNT * 4;
  const sortDeltasOff = weightsOff + WEIGHT_FLOATS * 4;

  const posOut = new Float32Array(outAb, outBase + posOff, anchorCount * 3);
  const featOut = new Uint16Array(outAb, outBase + featOff, anchorCount * 64);
  const cropOut = new Uint8Array(outAb, outBase + cropOff, anchorCount * SLOT_COUNT * 4);
  const weightsOut = new Float32Array(outAb, outBase + weightsOff, WEIGHT_FLOATS);
  const sortDeltasOut = new Uint32Array(outAb, outBase + sortDeltasOff, survivingSplats);

  for (let a = 0; a < anchorCount; a++) {
    const src = a * ANCHOR_SIZE;
    const p3 = a * 3;
    posOut[p3] = anchors[src];
    posOut[p3 + 1] = anchors[src + 1];
    posOut[p3 + 2] = anchors[src + 2];

    const fBase = a * 64;
    for (let f = 0; f < FEATURE_COUNT; f++) {
      featOut[fBase + f] = float32ToFloat16(anchors[src + 3 + f]);
    }
    featOut[fBase + 52] = float32ToFloat16(anchors[src + 53]);
    featOut[fBase + 53] = float32ToFloat16(anchors[src + 54]);
    featOut[fBase + 54] = float32ToFloat16(anchors[src + 55]);
    featOut[fBase + 56] = float32ToFloat16(anchors[src + 56]);
    featOut[fBase + 57] = float32ToFloat16(anchors[src + 57]);
    featOut[fBase + 58] = float32ToFloat16(anchors[src + 58]);
  }

  const totalSlots = anchorCount * SLOT_COUNT;
  for (let i = 0; i < totalSlots; i++) {
    const c4 = i * 4;
    const w = crop[c4];
    if (w > 0) {
      cropOut[c4] = Math.max(1, Math.min(255, Math.round(w * 255)));
      cropOut[c4 + 1] = Math.max(0, Math.min(255, Math.round(crop[c4 + 1] * 255)));
      cropOut[c4 + 2] = Math.max(0, Math.min(255, Math.round(crop[c4 + 2] * 255)));
      cropOut[c4 + 3] = Math.max(0, Math.min(255, Math.round(crop[c4 + 3] * 255)));
    }
  }

  const invDelta = 511 / maxDelta;
  for (let i = 0; i < survivingSplats; i++) {
    const d3 = i * 3;
    const qx = Math.max(-511, Math.min(511, Math.round(deltas[d3] * invDelta))) + 511;
    const qy = Math.max(-511, Math.min(511, Math.round(deltas[d3 + 1] * invDelta))) + 511;
    const qz = Math.max(-511, Math.min(511, Math.round(deltas[d3 + 2] * invDelta))) + 511;
    sortDeltasOut[i] = (qx | (qy << 10) | (qz << 20)) >>> 0;
  }

  packLayerRows(weightsOut, 0, 50, 30, offsets.first, offsets.bias, offsets.second, offsets.outputBias, 200);
  packLayerRows(weightsOut, 50, 50, 70, covariance.first, covariance.bias, covariance.second, covariance.outputBias, 230);
  packLayerRows(weightsOut, 100, 53, 30, color.first, color.bias, color.second, color.outputBias, 300);
  packLayerRows(weightsOut, 150, 53, 10, opacity.first, opacity.bias, opacity.second, opacity.outputBias, 330);

  outBuf.writeUInt32LE(I3A1_MAGIC, 0);
  outBuf.writeUInt32LE(anchorCount, 4);
  outBuf.writeUInt32LE(survivingSplats, 8);
  outBuf.writeUInt32LE(FEATURE_COUNT, 12);
  outBuf.writeUInt32LE(SLOT_COUNT, 16);
  outBuf.writeUInt32LE(FLAG_HAS_SORT_DELTAS, 20);
  outBuf.writeFloatLE(maxDelta, 24);
  outBuf.writeUInt32LE(0, 28);

  return {
    buffer: outBuf,
    anchorCount,
    survivingSplats,
    totalSlots,
    byteLength: outBytes,
  };
}

function discoverI3dvFiles(inputDir, { minFrame = null, maxFrame = null } = {}) {
  const entries = [];
  const manifestPath = path.join(inputDir, 'frames.json');
  let manifestFps = null;

  if (fs.existsSync(manifestPath)) {
    try {
      const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
      if (Number.isFinite(manifest.fps) && manifest.fps > 0) manifestFps = manifest.fps;
      if (Array.isArray(manifest.frames) && manifest.frames.length) {
        for (const item of manifest.frames) {
          const filePath = path.resolve(inputDir, item.file);
          if (!fs.existsSync(filePath)) continue;
          const sf = Number.isFinite(item.frame) ? item.frame : extractFrameNumber(item.file);
          entries.push({ filePath, rel: item.file, name: path.basename(filePath), sourceFrame: sf });
        }
      }
    } catch {
      // Fallback to directory walk
    }
  }

  if (!entries.length) {
    const walk = dir => {
      for (const dirent of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, dirent.name);
        if (dirent.isDirectory()) walk(full);
        else if (/\.i3dv$/i.test(dirent.name)) {
          const rel = path.relative(inputDir, full).replace(/\\/g, '/');
          entries.push({ filePath: full, rel, name: dirent.name, sourceFrame: extractFrameNumber(rel) });
        }
      }
    };
    walk(inputDir);
  }

  entries.sort((a, b) => {
    const aHas = Number.isFinite(a.sourceFrame);
    const bHas = Number.isFinite(b.sourceFrame);
    if (aHas && bHas && a.sourceFrame !== b.sourceFrame) return a.sourceFrame - b.sourceFrame;
    if (aHas !== bHas) return aHas ? -1 : 1;
    return compareNatural(a.rel, b.rel);
  });

  const filtered = entries.filter((entry, idx) => {
    const sf = Number.isFinite(entry.sourceFrame) ? entry.sourceFrame : idx;
    if (minFrame !== null && sf < minFrame) return false;
    if (maxFrame !== null && sf > maxFrame) return false;
    return true;
  });

  return { entries: filtered, manifestFps };
}

function peekI3dvFrameMeta(filePath) {
  const fd = fs.openSync(filePath, 'r');
  try {
    const head = Buffer.alloc(16);
    if (fs.readSync(fd, head, 0, 16, 0) !== 16) throw new Error(`文件过短: ${filePath}`);
    if (head.readUInt32LE(0) !== I3V1_MAGIC) throw new Error(`非 I3V1 文件: ${filePath}`);
    const anchorCount = head.readUInt32LE(4);
    const featCount = head.readUInt32LE(8);
    const slotCount = head.readUInt32LE(12);
    if (!anchorCount || featCount !== FEATURE_COUNT || slotCount !== SLOT_COUNT) {
      throw new Error(`不支持的 i3DV 头参数: ${filePath}`);
    }
    const cropOffset = 16 + anchorCount * ANCHOR_SIZE * 4;
    const cropBytes = anchorCount * SLOT_COUNT * 16;
    const cropBuf = Buffer.allocUnsafe(cropBytes);
    let read = 0;
    while (read < cropBytes) {
      const n = fs.readSync(fd, cropBuf, read, cropBytes - read, cropOffset + read);
      if (n <= 0) throw new Error(`i3DV crop 数据截断: ${filePath}`);
      read += n;
    }
    const cropFloats = new Float32Array(cropBuf.buffer, cropBuf.byteOffset, anchorCount * SLOT_COUNT * 4);
    let survivingSplats = 0;
    for (let i = 0; i < cropFloats.length; i += 4) {
      if (cropFloats[i] > 0) survivingSplats++;
    }
    return { anchorCount, survivingSplats };
  } finally {
    fs.closeSync(fd);
  }
}

function packI3dvDirectory(inputDir, outputPath, {
  fps = null,
  name = null,
  maxSlots = 10,
  minFrame = null,
  maxFrame = null,
} = {}) {
  const inResolved = path.resolve(inputDir);
  const outResolved = path.resolve(outputPath);
  const { entries, manifestFps } = discoverI3dvFiles(inResolved, { minFrame, maxFrame });
  if (!entries.length) {
    throw new Error(`在 ${inResolved} 中未找到可打包的 .i3dv 文件`);
  }

  const finalFps = Number.isFinite(fps) && fps > 0 ? fps : (manifestFps || 25);
  const seqName = name || path.basename(inResolved === path.dirname(entries[0].filePath) ? inResolved : inResolved);
  const slotCap = Math.max(2, Math.min(20, Math.floor(Number(maxSlots) || 10)));

  // First pass: peek anchor & surviving splat counts for exact header offsets
  const preMeta = entries.map((entry, idx) => {
    const { anchorCount, survivingSplats } = peekI3dvFrameMeta(entry.filePath);
    const byteLength = buildI3a1FrameSize(anchorCount, survivingSplats);
    const sourceFrame = Number.isFinite(entry.sourceFrame) ? entry.sourceFrame : idx;
    return {
      entry,
      sourceFrame,
      anchorCount,
      points: survivingSplats,
      byteLength,
      offset: 0,
    };
  });

  // Compute stable header byte length with iterative offset convergence
  let headerBytes = 0;
  let headerBuf = null;
  for (let pass = 0; pass < 4; pass++) {
    let cursor = align8(8 + headerBytes);
    for (const m of preMeta) {
      m.offset = cursor;
      cursor = align8(cursor + m.byteLength);
    }
    const headerObj = {
      version: 3,
      codec: 'i3dv-anchor',
      compression: 'none',
      name: seqName,
      fps: finalFps,
      maxSlots: slotCap,
      frames: preMeta.map(m => ({
        sourceFrame: m.sourceFrame,
        offset: m.offset,
        byteLength: m.byteLength,
        anchors: m.anchorCount,
        points: m.points,
      })),
    };
    const jsonBuf = Buffer.from(JSON.stringify(headerObj), 'utf8');
    if (jsonBuf.length === headerBytes) {
      headerBuf = jsonBuf;
      break;
    }
    headerBytes = jsonBuf.length;
    headerBuf = jsonBuf;
  }

  // Re-verify final offsets match serialized headerBuf length
  let verifyCursor = align8(8 + headerBuf.length);
  for (const m of preMeta) {
    if (m.offset !== verifyCursor) {
      // Pad JSON with trailing spaces to stabilize length if boundary crossed
      let cursor = align8(8 + headerBuf.length + 64);
      for (const f of preMeta) {
        f.offset = cursor;
        cursor = align8(cursor + f.byteLength);
      }
      const headerObj = {
        version: 3,
        codec: 'i3dv-anchor',
        compression: 'none',
        name: seqName,
        fps: finalFps,
        maxSlots: slotCap,
        frames: preMeta.map(f => ({
          sourceFrame: f.sourceFrame,
          offset: f.offset,
          byteLength: f.byteLength,
          anchors: f.anchorCount,
          points: f.points,
        })),
      };
      const rawJson = Buffer.from(JSON.stringify(headerObj), 'utf8');
      const targetLen = preMeta[0].offset - 8;
      if (rawJson.length > targetLen) throw new Error('Header offset convergence failed');
      headerBuf = Buffer.concat([rawJson, Buffer.alloc(targetLen - rawJson.length, 0x20)]);
      break;
    }
    verifyCursor = align8(verifyCursor + m.byteLength);
  }

  fs.mkdirSync(path.dirname(outResolved), { recursive: true });
  const tmpPath = `${outResolved}.tmp.${process.pid}`;
  const fd = fs.openSync(tmpPath, 'w');
  const t0 = Date.now();
  let totalAnchors = 0;
  let totalSurviving = 0;

  try {
    const prefix = Buffer.alloc(8);
    GSEQ_MAGIC.copy(prefix, 0);
    prefix.writeUInt32LE(headerBuf.length, 4);
    fs.writeSync(fd, prefix, 0, 8, 0);
    fs.writeSync(fd, headerBuf, 0, headerBuf.length, 8);
    const firstPad = preMeta[0].offset - (8 + headerBuf.length);
    if (firstPad > 0) {
      fs.writeSync(fd, Buffer.alloc(firstPad), 0, firstPad, 8 + headerBuf.length);
    }

    for (let i = 0; i < preMeta.length; i++) {
      const m = preMeta[i];
      const raw = fs.readFileSync(m.entry.filePath);
      const converted = convertI3dvToI3a1(raw);
      if (converted.byteLength !== m.byteLength) {
        throw new Error(`帧 ${m.sourceFrame} 长度不匹配: ${converted.byteLength} != ${m.byteLength}`);
      }
      totalAnchors += converted.anchorCount;
      totalSurviving += converted.survivingSplats;

      let written = 0;
      while (written < converted.buffer.length) {
        written += fs.writeSync(fd, converted.buffer, written, converted.buffer.length - written, m.offset + written);
      }
      if (i < preMeta.length - 1) {
        const padLen = preMeta[i + 1].offset - (m.offset + m.byteLength);
        if (padLen > 0) {
          fs.writeSync(fd, Buffer.alloc(padLen), 0, padLen, m.offset + m.byteLength);
        }
      }
      if ((i + 1) % 10 === 0 || i + 1 === preMeta.length) {
        const elapsed = ((Date.now() - t0) / 1000).toFixed(1);
        console.log(
          `[${i + 1}/${preMeta.length}] ${m.entry.name} -> ${converted.anchorCount} anchors, ${converted.survivingSplats} splats (${(converted.byteLength / 1048576).toFixed(2)} MiB) [${elapsed}s]`
        );
      }
    }

    fs.closeSync(fd);
    fs.renameSync(tmpPath, outResolved);
  } catch (error) {
    try { fs.closeSync(fd); } catch {}
    try { if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath); } catch {}
    throw error;
  }

  const summary = {
    version: 3,
    codec: 'i3dv-anchor',
    compression: 'none',
    name: seqName,
    fps: finalFps,
    maxSlots: slotCap,
    frameCount: preMeta.length,
    sourceFrames: preMeta.map(m => m.sourceFrame),
    totalAnchors,
    totalSurvivingSplats: totalSurviving,
    output: outResolved,
    totalBytes: fs.statSync(outResolved).size,
  };
  console.log(JSON.stringify(summary, null, 2));
  return summary;
}

function main() {
  const args = process.argv.slice(2);
  let inputDir = null;
  let outputPath = null;
  let fps = null;
  let name = null;
  let maxSlots = 10;
  let minFrame = null;
  let maxFrame = null;

  for (let i = 0; i < args.length; i++) {
    if (args[i] === '-o' || args[i] === '--output') outputPath = args[++i];
    else if (args[i] === '--fps') fps = Number(args[++i]);
    else if (args[i] === '--name') name = args[++i];
    else if (args[i] === '--max-slots') maxSlots = Number(args[++i]);
    else if (args[i] === '--min-frame') minFrame = Number(args[++i]);
    else if (args[i] === '--max-frame') maxFrame = Number(args[++i]);
    else if (!inputDir) inputDir = args[i];
  }

  if (!inputDir) {
    console.error('Usage: node tools/pack-i3dv-gsseq-v3.cjs <i3dv_dir> [-o <out.gsseq>] [--fps 25] [--name <name>] [--max-slots 10] [--min-frame N] [--max-frame N]');
    process.exit(2);
  }
  const resolvedIn = path.resolve(inputDir);
  const resolvedOut = path.resolve(outputPath || `${resolvedIn}_v3.gsseq`);
  packI3dvDirectory(resolvedIn, resolvedOut, {
    fps: Number.isFinite(fps) ? fps : null,
    name,
    maxSlots,
    minFrame: Number.isFinite(minFrame) ? minFrame : null,
    maxFrame: Number.isFinite(maxFrame) ? maxFrame : null,
  });
}

if (require.main === module) main();
module.exports = {
  packI3dvDirectory,
  convertI3dvToI3a1,
  buildI3a1FrameSize,
  float32ToFloat16,
  I3V1_MAGIC,
  I3A1_MAGIC,
  WEIGHT_TEX_WIDTH,
  WEIGHT_TEX_HEIGHT,
};

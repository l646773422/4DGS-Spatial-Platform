'use strict';

const I3V1_MAGIC = 0x31563349; // 'I3V1'
const I3A1_MAGIC = 0x31413349; // 'I3A1'
const FLAG_HAS_SORT_DELTAS = 1;
const FEATURE_COUNT = 50;
const SLOT_COUNT = 10;
const ANCHOR_SIZE = 59;
const I3A1_HEADER_BYTES = 32;
const ANCHOR_POS_WIDTH = 1024;
const ANCHOR_FEAT_WIDTH = 1024; // 64 anchors * 16 texels
const SPLAT_WIDTH = 1024;
const WEIGHT_TEX_WIDTH = 16;
const WEIGHT_TEX_HEIGHT = 340;
const WEIGHT_FLOATS = WEIGHT_TEX_WIDTH * WEIGHT_TEX_HEIGHT * 4;

const slots = new Map();
const sortScratch = {};
const decodeScratch = {};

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
  if (exp >= 31) return sign | 0x7bff;
  const lsb = (mant >>> 13) & 1;
  mant += 0x00000fff + lsb;
  if (mant & 0x00800000) {
    mant = 0;
    exp += 1;
    if (exp >= 31) return sign | 0x7bff;
  }
  return sign | (exp << 10) | (mant >>> 13);
}

function packLayerRows(dst, startRow, inputs, outputs, first, bias, second, outputBias, secondStartRow) {
  for (let h = 0; h < FEATURE_COUNT; h++) {
    const rowBase = (startRow + h) * 64;
    const wBase = h * inputs;
    for (let f = 0; f < FEATURE_COUNT; f++) dst[rowBase + f] = first[wBase + f];
    dst[rowBase + 52] = bias[h];
    if (inputs === FEATURE_COUNT + 3) {
      dst[rowBase + 56] = first[wBase + FEATURE_COUNT];
      dst[rowBase + 57] = first[wBase + FEATURE_COUNT + 1];
      dst[rowBase + 58] = first[wBase + FEATURE_COUNT + 2];
    }
  }
  for (let o = 0; o < outputs; o++) {
    const rowBase = (secondStartRow + o) * 64;
    const wBase = o * FEATURE_COUNT;
    for (let h = 0; h < FEATURE_COUNT; h++) dst[rowBase + h] = second[wBase + h];
    dst[rowBase + 52] = outputBias[o];
  }
}

function calibrateAnchors(pointCount, positions) {
  const xs = [];
  const ys = [];
  const zs = [];
  const stride = Math.max(1, Math.ceil(pointCount / 8192));
  for (let i = 0; i < pointCount; i += stride) {
    const p3 = i * 3;
    const x = positions[p3];
    const y = positions[p3 + 1];
    const z = positions[p3 + 2];
    if (!Number.isFinite(x + y + z)) continue;
    xs.push(x);
    ys.push(y);
    zs.push(z);
  }
  if (!xs.length) {
    return {
      sourceRight: [1, 0, 0],
      sourceUp: [0, 1, 0],
      sourceFront: [0, 0, 1],
      pivot: [0, 0, 0],
      referenceHeight: 1.6,
    };
  }
  xs.sort((a, b) => a - b);
  ys.sort((a, b) => a - b);
  zs.sort((a, b) => a - b);
  const q = (arr, pct) => arr[Math.floor((arr.length - 1) * pct)];
  const p50x = q(xs, 0.5);
  const p005y = q(ys, 0.005);
  const p50y = q(ys, 0.5);
  const p995y = q(ys, 0.995);
  const p50z = q(zs, 0.5);
  const span = Math.max(q(xs, 0.995) - q(xs, 0.005), p995y - p005y, q(zs, 0.995) - q(zs, 0.005));
  const referenceHeight = Math.max(0.05, p995y - p005y, span * 0.25);
  const yDown = p50y < 0 && Math.abs(p005y) > Math.abs(p995y) * 1.5;
  if (yDown) {
    return {
      sourceRight: [1, 0, 0],
      sourceUp: [0, -1, 0],
      sourceFront: [0, 0, -1],
      pivot: [p50x, p995y, p50z],
      referenceHeight,
    };
  }
  return {
    sourceRight: [1, 0, 0],
    sourceUp: [0, 1, 0],
    sourceFront: [0, 0, 1],
    pivot: [p50x, p005y, p50z],
    referenceHeight,
  };
}

function sampleAshGeometry(pointCount, positions) {
  const size = Math.min(pointCount, 3072);
  const samples = new Float32Array(size * 10);
  for (let i = 0; i < size; i++) {
    const k = Math.floor(((i + 0.5) * pointCount) / size) * 3;
    const j = i * 10;
    samples[j] = positions[k];
    samples[j + 1] = positions[k + 1];
    samples[j + 2] = positions[k + 2];
    samples[j + 6] = 1;
    samples[j + 9] = 1;
  }
  return samples;
}

/**
 * Exact per-sub-gaussian 4096-bucket counting sort back-to-front along cameraBack.
 */
function sortSplatsExact(visibleIds, sortPositions, count, cameraBack, scratch = {}) {
  if (count <= 0) return new Uint32Array(0);
  const bx = cameraBack?.[0] ?? 0;
  const by = cameraBack?.[1] ?? 0;
  const bz = cameraBack?.[2] ?? 1;

  if (!scratch.depths || scratch.depths.length < count) {
    scratch.depths = new Float32Array(count);
    scratch.buckets = new Uint16Array(count);
  }
  const hist = scratch.hist || (scratch.hist = new Uint32Array(4096));
  const depths = scratch.depths;
  const buckets = scratch.buckets;

  let minD = Infinity;
  let maxD = -Infinity;
  for (let j = 0; j < count; j++) {
    const p3 = j * 3;
    const d = -(bx * sortPositions[p3] + by * sortPositions[p3 + 1] + bz * sortPositions[p3 + 2]);
    depths[j] = d;
    if (d < minD) minD = d;
    if (d > maxD) maxD = d;
  }

  const range = maxD - minD;
  if (!(range > 1e-6)) return visibleIds.slice(0, count);

  const scale = 4095 / range;
  hist.fill(0);
  for (let j = 0; j < count; j++) {
    let b = ((depths[j] - minD) * scale) | 0;
    if (b < 0) b = 0;
    else if (b > 4095) b = 4095;
    buckets[j] = b;
    hist[b]++;
  }

  let sum = 0;
  for (let b = 4095; b >= 0; b--) {
    const n = hist[b];
    hist[b] = sum;
    sum += n;
  }

  const order = new Uint32Array(count);
  for (let j = 0; j < count; j++) {
    order[hist[buckets[j]]++] = visibleIds[j];
  }
  return order;
}

function parseI3a1Frame(buffer, cameraBack = [0, 0, 1], needCalibration = false) {
  const t0 = performance.now();
  if (buffer.byteLength < I3A1_HEADER_BYTES) throw new Error('I3A1 帧数据过短');
  const view = new DataView(buffer);
  const magic = view.getUint32(0, true);
  if (magic !== I3A1_MAGIC) throw new Error('无效的 I3A1 魔数');
  const anchorCount = view.getUint32(4, true);
  const expectedSurviving = view.getUint32(8, true);
  const featCount = view.getUint32(12, true);
  const slotCount = view.getUint32(16, true);
  const flags = view.getUint32(20, true);
  const maxDelta = view.getFloat32(24, true);
  if (!anchorCount || featCount !== FEATURE_COUNT || slotCount !== SLOT_COUNT) {
    throw new Error(`不支持的 I3A1 帧参数: anchors=${anchorCount}, features=${featCount}, slots=${slotCount}`);
  }

  const posBytes = anchorCount * 12;
  const featBytes = anchorCount * 128;
  const cropBytes = anchorCount * SLOT_COUNT * 4;
  const weightsBytes = WEIGHT_FLOATS * 4;
  const hasSortDeltas = Boolean((flags & FLAG_HAS_SORT_DELTAS) && maxDelta > 0);
  const sortDeltaBytes = hasSortDeltas ? expectedSurviving * 4 : 0;
  const totalExpected = I3A1_HEADER_BYTES + posBytes + featBytes + cropBytes + weightsBytes + sortDeltaBytes;
  if (buffer.byteLength < totalExpected) {
    throw new Error(`I3A1 帧长度不足: ${buffer.byteLength} < ${totalExpected}`);
  }

  const posOff = I3A1_HEADER_BYTES;
  const featOff = posOff + posBytes;
  const cropOff = featOff + featBytes;
  const weightsOff = cropOff + cropBytes;
  const deltasOff = weightsOff + weightsBytes;

  const rawPos = new Float32Array(buffer, posOff, anchorCount * 3);
  const rawFeat = new Uint16Array(buffer, featOff, anchorCount * 64);
  const rawCrop = new Uint8Array(buffer, cropOff, anchorCount * SLOT_COUNT * 4);
  const rawWeights = new Float32Array(buffer, weightsOff, WEIGHT_FLOATS);
  const rawDeltas = hasSortDeltas ? new Uint32Array(buffer, deltasOff, expectedSurviving) : null;

  const posRows = Math.max(1, Math.ceil(anchorCount / ANCHOR_POS_WIDTH));
  const featRows = Math.max(1, Math.ceil(anchorCount / 64));
  const totalSlots = anchorCount * SLOT_COUNT;
  const splatRows = Math.max(1, Math.ceil(totalSlots / SPLAT_WIDTH));

  const anchorPos = new Float32Array(posRows * ANCHOR_POS_WIDTH * 4);
  for (let a = 0; a < anchorCount; a++) {
    const s3 = a * 3;
    const d4 = a * 4;
    anchorPos[d4] = rawPos[s3];
    anchorPos[d4 + 1] = rawPos[s3 + 1];
    anchorPos[d4 + 2] = rawPos[s3 + 2];
  }

  const anchorFeat = new Uint16Array(featRows * ANCHOR_FEAT_WIDTH * 4);
  anchorFeat.set(rawFeat, 0);

  const crop = new Uint8Array(splatRows * SPLAT_WIDTH * 4);
  crop.set(rawCrop, 0);

  let survivingSplats = expectedSurviving;
  if (!hasSortDeltas) {
    survivingSplats = 0;
    for (let i = 0; i < totalSlots; i++) {
      if (rawCrop[i * 4] > 0) survivingSplats++;
    }
  }

  const visibleIds = new Uint32Array(survivingSplats);
  const sortPositions = new Float32Array(survivingSplats * 3);
  const deltaScale = hasSortDeltas ? maxDelta / 511 : 0;
  let out = 0;

  if (hasSortDeltas) {
    for (let a = 0; a < anchorCount; a++) {
      const p3 = a * 3;
      const ax = rawPos[p3];
      const ay = rawPos[p3 + 1];
      const az = rawPos[p3 + 2];
      const slotBase = a * SLOT_COUNT;
      for (let s = 0; s < SLOT_COUNT; s++) {
        const splatId = slotBase + s;
        if (rawCrop[splatId * 4] === 0) continue;
        const packed = rawDeltas[out];
        visibleIds[out] = splatId;
        const o3 = out * 3;
        sortPositions[o3] = ax + ((packed & 1023) - 511) * deltaScale;
        sortPositions[o3 + 1] = ay + (((packed >>> 10) & 1023) - 511) * deltaScale;
        sortPositions[o3 + 2] = az + (((packed >>> 20) & 1023) - 511) * deltaScale;
        out++;
      }
    }
  } else {
    for (let a = 0; a < anchorCount; a++) {
      const p3 = a * 3;
      const ax = rawPos[p3];
      const ay = rawPos[p3 + 1];
      const az = rawPos[p3 + 2];
      const slotBase = a * SLOT_COUNT;
      for (let s = 0; s < SLOT_COUNT; s++) {
        const splatId = slotBase + s;
        if (rawCrop[splatId * 4] === 0) continue;
        visibleIds[out] = splatId;
        const o3 = out * 3;
        sortPositions[o3] = ax;
        sortPositions[o3 + 1] = ay;
        sortPositions[o3 + 2] = az;
        out++;
      }
    }
  }

  const weights = new Float32Array(WEIGHT_FLOATS);
  weights.set(rawWeights, 0);

  const t1 = performance.now();
  const order = sortSplatsExact(visibleIds, sortPositions, out, cameraBack, decodeScratch);
  const t2 = performance.now();

  return {
    anchorCount,
    survivingSplats: out,
    totalSlots,
    posRows,
    featRows,
    splatRows,
    exactSort: hasSortDeltas,
    anchorPos,
    anchorFeat,
    crop,
    weights,
    visibleIds,
    sortPositions,
    order,
    sampledGeometry: sampleAshGeometry(out, sortPositions),
    calibration: needCalibration ? calibrateAnchors(out, sortPositions) : null,
    decodeMs: +(t1 - t0).toFixed(2),
    sortMs: +(t2 - t1).toFixed(2),
  };
}

function parseI3v1Frame(buffer, cameraBack = [0, 0, 1], needCalibration = false) {
  const t0 = performance.now();
  if (buffer.byteLength < 16) throw new Error('i3DV 文件过短');
  const view = new DataView(buffer);
  if (view.getUint32(0, true) !== I3V1_MAGIC) throw new Error('无效的 I3V1 魔数');
  const anchorCount = view.getUint32(4, true);
  const featCount = view.getUint32(8, true);
  const slotCount = view.getUint32(12, true);
  if (!anchorCount || featCount !== FEATURE_COUNT || slotCount !== SLOT_COUNT) {
    throw new Error(`不支持的 i3DV 参数: anchors=${anchorCount}, features=${featCount}, slots=${slotCount}`);
  }

  let offset = 16;
  const take = length => {
    const byteLen = length * 4;
    if (offset + byteLen > buffer.byteLength) throw new Error('i3DV 文件长度不足');
    const arr = new Float32Array(buffer, offset, length);
    offset += byteLen;
    return arr;
  };
  const anchors = take(anchorCount * ANCHOR_SIZE);
  const rawCrop = take(anchorCount * SLOT_COUNT * 4);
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

  const posRows = Math.max(1, Math.ceil(anchorCount / ANCHOR_POS_WIDTH));
  const featRows = Math.max(1, Math.ceil(anchorCount / 64));
  const totalSlots = anchorCount * SLOT_COUNT;
  const splatRows = Math.max(1, Math.ceil(totalSlots / SPLAT_WIDTH));

  const anchorPos = new Float32Array(posRows * ANCHOR_POS_WIDTH * 4);
  const anchorFeat = new Uint16Array(featRows * ANCHOR_FEAT_WIDTH * 4);
  const crop = new Uint8Array(splatRows * SPLAT_WIDTH * 4);

  let survivingSplats = 0;
  for (let i = 0; i < totalSlots; i++) {
    const c4 = i * 4;
    const w = rawCrop[c4];
    if (w > 0) {
      survivingSplats++;
      crop[c4] = Math.max(1, Math.min(255, Math.round(w * 255)));
      crop[c4 + 1] = Math.max(0, Math.min(255, Math.round(rawCrop[c4 + 1] * 255)));
      crop[c4 + 2] = Math.max(0, Math.min(255, Math.round(rawCrop[c4 + 2] * 255)));
      crop[c4 + 3] = Math.max(0, Math.min(255, Math.round(rawCrop[c4 + 3] * 255)));
    }
  }

  const visibleIds = new Uint32Array(survivingSplats);
  const sortPositions = new Float32Array(survivingSplats * 3);
  const offHidden = new Float32Array(FEATURE_COUNT);
  const w1 = offsets.first;
  const b1 = offsets.bias;
  const w2 = offsets.second;
  const b2 = offsets.outputBias;
  let out = 0;

  for (let a = 0; a < anchorCount; a++) {
    const src = a * ANCHOR_SIZE;
    const p4 = a * 4;
    const ax = anchors[src];
    const ay = anchors[src + 1];
    const az = anchors[src + 2];
    anchorPos[p4] = ax;
    anchorPos[p4 + 1] = ay;
    anchorPos[p4 + 2] = az;

    const fBase = a * 64;
    for (let f = 0; f < FEATURE_COUNT; f++) anchorFeat[fBase + f] = float32ToFloat16(anchors[src + 3 + f]);
    const sx = anchors[src + 53];
    const sy = anchors[src + 54];
    const sz = anchors[src + 55];
    anchorFeat[fBase + 52] = float32ToFloat16(sx);
    anchorFeat[fBase + 53] = float32ToFloat16(sy);
    anchorFeat[fBase + 54] = float32ToFloat16(sz);
    anchorFeat[fBase + 56] = float32ToFloat16(anchors[src + 56]);
    anchorFeat[fBase + 57] = float32ToFloat16(anchors[src + 57]);
    anchorFeat[fBase + 58] = float32ToFloat16(anchors[src + 58]);

    // Compute exact sub-gaussian positions for raw .i3dv sorting parity
    for (let h = 0; h < FEATURE_COUNT; h++) {
      let acc = b1[h];
      const row = h * FEATURE_COUNT;
      for (let f = 0; f < FEATURE_COUNT; f++) acc += anchors[src + 3 + f] * w1[row + f];
      offHidden[h] = acc > 0 ? acc : 0;
    }
    const slotBase = a * SLOT_COUNT;
    for (let s = 0; s < SLOT_COUNT; s++) {
      const splatId = slotBase + s;
      if (rawCrop[splatId * 4] <= 0) continue;
      let ox = b2[s * 3];
      let oy = b2[s * 3 + 1];
      let oz = b2[s * 3 + 2];
      const r0 = (s * 3) * FEATURE_COUNT;
      const r1 = (s * 3 + 1) * FEATURE_COUNT;
      const r2 = (s * 3 + 2) * FEATURE_COUNT;
      for (let h = 0; h < FEATURE_COUNT; h++) {
        const hv = offHidden[h];
        if (hv === 0) continue;
        ox += hv * w2[r0 + h];
        oy += hv * w2[r1 + h];
        oz += hv * w2[r2 + h];
      }
      visibleIds[out] = splatId;
      const o3 = out * 3;
      sortPositions[o3] = ax + ox * sx;
      sortPositions[o3 + 1] = ay + oy * sy;
      sortPositions[o3 + 2] = az + oz * sz;
      out++;
    }
  }

  const weights = new Float32Array(WEIGHT_FLOATS);
  packLayerRows(weights, 0, 50, 30, offsets.first, offsets.bias, offsets.second, offsets.outputBias, 200);
  packLayerRows(weights, 50, 50, 70, covariance.first, covariance.bias, covariance.second, covariance.outputBias, 230);
  packLayerRows(weights, 100, 53, 30, color.first, color.bias, color.second, color.outputBias, 300);
  packLayerRows(weights, 150, 53, 10, opacity.first, opacity.bias, opacity.second, opacity.outputBias, 330);

  const t1 = performance.now();
  const order = sortSplatsExact(visibleIds, sortPositions, out, cameraBack, decodeScratch);
  const t2 = performance.now();

  return {
    anchorCount,
    survivingSplats: out,
    totalSlots,
    posRows,
    featRows,
    splatRows,
    exactSort: true,
    anchorPos,
    anchorFeat,
    crop,
    weights,
    visibleIds,
    sortPositions,
    order,
    sampledGeometry: sampleAshGeometry(out, sortPositions),
    calibration: needCalibration ? calibrateAnchors(out, sortPositions) : null,
    decodeMs: +(t1 - t0).toFixed(2),
    sortMs: +(t2 - t1).toFixed(2),
  };
}

function parseAnchorFrame(buffer, cameraBack = [0, 0, 1], needCalibration = false) {
  if (buffer.byteLength < 16) throw new Error('Anchor 帧数据过短');
  const magic = new DataView(buffer).getUint32(0, true);
  if (magic === I3A1_MAGIC) return parseI3a1Frame(buffer, cameraBack, needCalibration);
  if (magic === I3V1_MAGIC) return parseI3v1Frame(buffer, cameraBack, needCalibration);
  throw new Error(`不支持的 Anchor 帧魔数: 0x${magic.toString(16)}`);
}

if (typeof self !== 'undefined' && typeof self.postMessage === 'function') {
  self.onmessage = async ({ data }) => {
    try {
      if (data.type === 'decode' || data.type === 'decode-remote') {
        const { requestId, frameIndex, file, offset, byteLength, cameraBack, needCalibration } = data;
        let buffer;
        if (data.type === 'decode-remote') {
          if (!(data.payload instanceof ArrayBuffer) || data.payload.byteLength > 32 * 1048576)
            throw new Error('Invalid remote block');
          buffer = data.payload;
        } else {
          const blob = offset === 0 && byteLength === file.size
            ? file
            : file.slice(offset, offset + byteLength);
          buffer = await blob.arrayBuffer();
        }
        const result = parseAnchorFrame(buffer, cameraBack, needCalibration);
        self.postMessage(
          { type: 'decoded', requestId, frameIndex, ...result },
          [
            result.anchorPos.buffer,
            result.anchorFeat.buffer,
            result.crop.buffer,
            result.weights.buffer,
            result.visibleIds.buffer,
            result.sortPositions.buffer,
            result.order.buffer,
            result.sampledGeometry.buffer,
          ]
        );
      } else if (data.type === 'register') {
        slots.set(data.slotId, {
          frameIndex: data.frameIndex,
          visibleIds: data.visibleIds,
          sortPositions: data.sortPositions,
        });
      } else if (data.type === 'release') {
        slots.delete(data.slotId);
      } else if (data.type === 'sort') {
        const slot = slots.get(data.slotId);
        if (!slot || slot.frameIndex !== data.frameIndex) {
          self.postMessage({ type: 'sort-skipped', requestId: data.requestId, slotId: data.slotId, frameIndex: data.frameIndex });
          return;
        }
        const t0 = performance.now();
        const order = sortSplatsExact(
          slot.visibleIds,
          slot.sortPositions,
          slot.visibleIds.length,
          data.cameraBack,
          sortScratch
        );
        self.postMessage(
          {
            type: 'sorted',
            requestId: data.requestId,
            slotId: data.slotId,
            frameIndex: data.frameIndex,
            order,
            ms: +(performance.now() - t0).toFixed(2),
          },
          [order.buffer]
        );
      } else if (data.type === 'clear') {
        slots.clear();
      }
    } catch (error) {
      self.postMessage({
        type: 'error',
        errorName: error?.name,
        requestId: data?.requestId,
        frameIndex: data?.frameIndex,
        message: error?.message || String(error),
      });
    }
  };
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    parseAnchorFrame,
    parseI3a1Frame,
    parseI3v1Frame,
    sortSplatsExact,
    calibrateAnchors,
    sampleAshGeometry,
  };
}

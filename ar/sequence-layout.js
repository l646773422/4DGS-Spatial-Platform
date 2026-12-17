import {ANCHOR_WEIGHT_BYTES} from './sequence-format.js';

export function isMobilePhone() {
  const ua = globalThis.navigator?.userAgent || '';
  if (/PICO|Quest|Oculus|VR|Headset/i.test(ua)) return false;
  const isIpadOs = /Macintosh/i.test(ua) && (globalThis.navigator?.maxTouchPoints || 0) > 1;
  return /Android|iPhone|iPad|iPod|Mobile/i.test(ua) || isIpadOs;
}

export function isConstrainedXrDevice() {
  const ua = globalThis.navigator?.userAgent || '';
  const mem = globalThis.navigator?.deviceMemory;
  return isMobilePhone() || /PICO|Quest|Oculus|VR|Headset/i.test(ua) || (Number.isFinite(mem) && mem <= 6);
}

export const capacityRows = rows => Math.ceil(rows * 1.15);
export const velocityRows = rows => Math.ceil(rows * 1.25);

export function sequencePeaks(sequence, samples) {
  const {frames, layout} = sequence;
  let peakPoints = layout?.peakPoints ?? 0, peakAnchors = layout?.peakAnchors ?? 0;
  let shCoeffs = layout?.shCoeffs ?? 0, shNCount = layout?.shNCount ?? 0;
  for (const frame of frames) {
    peakPoints = Math.max(peakPoints, frame.points || 0);
    peakAnchors = Math.max(peakAnchors, frame.anchors || 0);
  }
  for (const frame of samples) {
    peakPoints = Math.max(peakPoints, frame.count ?? frame.survivingSplats ?? frame.expectedSurviving ?? 0);
    peakAnchors = Math.max(peakAnchors, frame.anchorCount || 0);
    shCoeffs = Math.max(shCoeffs, frame.shCoeffs || 0);
    shNCount = Math.max(shNCount, frame.shNCount || 0);
  }
  const first = samples[0];
  return {peakPoints, peakAnchors, shCoeffs, shNCount,
    firstAnchors: first.anchorCount, firstPoints: first.count ?? first.survivingSplats ?? first.expectedSurviving ?? null};
}

function anchorRows(anchors, tight) {
  const cap = n => tight ? Math.ceil(n) : capacityRows(Math.ceil(n));
  return {position: cap(anchors / 1024), features: cap(anchors / 64), crop: cap(anchors * 10 / 1024)};
}

function anchorTextures(rows) {
  return rows.position * 16384 + rows.features * 8192 + rows.crop * 4096 + ANCHOR_WEIGHT_BYTES;
}

export function anchorLoop(frames, firstAnchors) {
  const peak = frames.reduce((n, f) => Math.max(n, f.anchors || 0), firstAnchors);
  if (frames.length > 10 || peak > firstAnchors * 1.16 || frames.some(f => !(f.anchors > 0))) return null;
  const bytes = frames.reduce((sum, f) => sum + anchorTextures(anchorRows(f.anchors, true)), 0);
  const {features, crop} = anchorRows(peak, true);
  if (bytes + features * 832 * 32 + crop * 1024 * 44 > 101 * 1048576) return null;
  return {bytes, peak};
}

export function sequencePlan(sequence, peaks, {
  phone = isMobilePhone(), constrained = isConstrainedXrDevice(), premiere = false, headset = false,
  halfFloat = typeof Float16Array !== 'undefined', positionBytes = 16,
} = {}) {
  const {frames, codec, maxSlots} = sequence;
  const {peakPoints, peakAnchors, firstAnchors, shCoeffs, shNCount} = peaks;
  const anchor = codec === 'i3dv-anchor', compact = codec !== 'ply';
  const loop = anchor && premiere && headset && anchorLoop(frames, firstAnchors);
  const highMem = !constrained && (globalThis.navigator?.deviceMemory ?? 4) >= 6;
  let budgetMiB = phone ? 72 : constrained ? 140 : highMem ? 320 : 200;
  let rows, textureBytes, sharedBytes = 0, indexBytes = 0, limit;
  if (anchor) {
    if (!phone && (headset || constrained)) budgetMiB = 120;
    limit = phone ? 5 : premiere && headset && !loop ? 4 : 10;
    rows = anchorRows(peakAnchors, !!loop);
    textureBytes = anchorTextures(rows);
    // The expanded Gaussian textures and both sort buffers are shared across anchors.
    sharedBytes = 832 * rows.features * 32 + 1024 * rows.crop * (positionBytes + 20) + 16 + peakAnchors * 10 * 8;
    if (!premiere) sharedBytes += 16384 * velocityRows(rows.crop);
  } else {
    limit = phone ? (compact ? 8 : 6) : constrained ? (compact ? 14 : 12) : compact ? 16 : shCoeffs ? 14 : 20;
    const base = Math.ceil(peakPoints / 1024);
    const stride = Math.ceil(3 * shCoeffs / 4);
    const entries = codec === 'sog-quantized' ? shNCount : peakPoints;
    rows = {base: capacityRows(base), sh: capacityRows(Math.ceil(entries * stride / 1024))};
    indexBytes = peakPoints * 8;
    if (codec === 'chunk-4dv') {
      rows.chunks = capacityRows(Math.ceil(peakPoints / 65536));
      textureBytes = rows.base * 16384 + rows.chunks * 20480 + (rows.sh * 4096 || 4);
    } else if (codec === 'sog-quantized') {
      textureBytes = rows.base * 20480 + (rows.sh * 4096 || 4) + 4096;
    } else {
      const attr = halfFloat ? 8 : 16;
      rows.velocity = velocityRows(base);
      textureBytes = rows.base * 1024 * (16 + 3 * attr) + (rows.sh * 1024 * attr || 16);
      sharedBytes = rows.velocity * 16384;
    }
  }
  const budgetBytes = budgetMiB * 1048576, slotBytes = textureBytes + indexBytes;
  const budgetSlots = Math.floor((budgetBytes - sharedBytes) / slotBytes);
  const requested = Number.isSafeInteger(maxSlots) && maxSlots > 0 ? maxSlots : limit;
  // During uploads the active slot must stay resident. A one-frame capture never rotates.
  const poolSize = Math.min(frames.length, Math.max(2, Math.min(requested, limit, budgetSlots)));
  const estimatedBytes = sharedBytes + (loop && poolSize === frames.length ? loop.bytes : poolSize * slotBytes);
  return {rows, poolSize, budgetBytes, textureBytes, indexBytes, slotBytes, sharedBytes, estimatedBytes,
    overBudget: estimatedBytes > budgetBytes, tightLoop: !!loop, halfFloat: !compact && halfFloat,
    maxDimension: Math.max(codec === 'chunk-4dv' ? 1280 : 1024, ...Object.values(rows))};
}

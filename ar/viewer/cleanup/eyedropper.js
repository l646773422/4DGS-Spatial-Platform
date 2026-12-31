/**
 * Color-Tolerance Eyedropper for 3DGS / 4DGS Cleanup Workbench.
 *
 * Clean-Room standalone ESM implementation (zero external dependencies):
 *   - Standard sRGB -> Linear -> XYZ (D65) -> CIE L*a*b* conversion + CIE76 Delta-E
 *   - Fast weighted RGB distance option
 *   - Joint constraints: optional Max Opacity ceiling, Min Max-Scale floor,
 *     and Spatial Scope ('all' | 'outside-volume' | 'frustum')
 *   - Full LOCKED | HIDDEN | DELETED protection & 4D Time Scope integration
 */

import { SPLAT_NON_SELECTABLE } from './state-store.js';
import { selectByVolumeMask } from './selection-tools.js';

function srgbToLinear(c) {
  const v = c <= 0 ? 0 : (c >= 1 ? 1 : c);
  return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
}

function labF(t) {
  return t > 0.008856451679035631 ? Math.cbrt(t) : (7.787037037037037 * t + 0.13793103448275862);
}

/**
 * Convert sRGB [0..1]^3 to CIE L*a*b* (D65 reference white).
 */
export function rgbToLab(r, g, b) {
  const rl = srgbToLinear(r);
  const gl = srgbToLinear(g);
  const bl = srgbToLinear(b);
  // sRGB -> XYZ D65 normalized by D65 white (0.95047, 1.00000, 1.08883)
  const x = (0.4124564 * rl + 0.3575761 * gl + 0.1804375 * bl) / 0.95047;
  const y = (0.2126729 * rl + 0.7151522 * gl + 0.0721750 * bl);
  const z = (0.0193339 * rl + 0.1191920 * gl + 0.9503041 * bl) / 1.08883;
  const fx = labF(x);
  const fy = labF(y);
  const fz = labF(z);
  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
}

export function deltaE76(labA, labB) {
  const dL = labA[0] - labB[0];
  const da = labA[1] - labB[1];
  const db = labA[2] - labB[2];
  return Math.sqrt(dL * dL + da * da + db * db);
}

export function rgbDistance(r1, g1, b1, r2, g2, b2) {
  // Redmean perceptual weighted RGB Euclidean distance normalized to [0, ~1]
  const dr = r1 - r2;
  const dg = g1 - g2;
  const db = b1 - b2;
  const rBar = 0.5 * (r1 + r2);
  const wR = 2 + rBar;
  const wG = 4;
  const wB = 3 - rBar;
  return Math.sqrt((wR * dr * dr + wG * dg * dg + wB * db * db) / 9);
}

export function rgbToHex(r, g, b) {
  const h = v => Math.max(0, Math.min(255, Math.round(v * 255))).toString(16).padStart(2, '0');
  return '#' + h(r) + h(g) + h(b);
}

/**
 * Sample full display attributes of a picked splat for swatch & telemetry readout.
 */
export function sampleSplatAttributes(soa, index, posOverride = null) {
  if (!soa || index < 0 || index >= soa.count) return null;
  const p3 = index * 3;
  const posArr = posOverride || soa.pos;
  const r = Math.max(0, Math.min(1, soa.rgb[p3]));
  const g = Math.max(0, Math.min(1, soa.rgb[p3 + 1]));
  const b = Math.max(0, Math.min(1, soa.rgb[p3 + 2]));
  const sx = soa.scale[p3], sy = soa.scale[p3 + 1], sz = soa.scale[p3 + 2];
  return {
    index,
    rgb: [r, g, b],
    hex: rgbToHex(r, g, b),
    lab: rgbToLab(r, g, b),
    alpha: soa.alpha[index],
    maxScale: Math.max(sx, sy, sz),
    pos: [posArr[p3], posArr[p3 + 1], posArr[p3 + 2]],
  };
}

function isInFrustum(pos, i, mvp) {
  const p3 = i * 3;
  const x = pos[p3], y = pos[p3 + 1], z = pos[p3 + 2];
  const cw = mvp[3] * x + mvp[7] * y + mvp[11] * z + mvp[15];
  if (!(cw > 1e-5)) return false;
  const cz = mvp[2] * x + mvp[6] * y + mvp[10] * z + mvp[14];
  if (cz < -cw || cz > cw) return false;
  const cx = mvp[0] * x + mvp[4] * y + mvp[8] * z + mvp[12];
  if (cx < -cw || cx > cw) return false;
  const cy = mvp[1] * x + mvp[5] * y + mvp[9] * z + mvp[13];
  return cy >= -cw && cy <= cw;
}

/**
 * Select all eligible splats matching the sampled color within tolerance and optional
 * opacity ceiling, scale floor, spatial scope, and 4D time window.
 *
 * Strictly skips LOCKED | HIDDEN | DELETED splats.
 */
export function selectByEyedropper(soa, stateData, seedSample, opts = {}) {
  const t0 = performance.now();
  const count = soa?.count | 0;
  if (!(count > 0) || !seedSample) {
    return { indices: new Uint32Array(0), count: 0, elapsedMs: 0 };
  }

  const colorSpace = opts.colorSpace === 'rgb' ? 'rgb' : 'lab';
  const tolerance = Math.max(0, Number(opts.tolerance) ?? (colorSpace === 'lab' ? 18 : 0.15));
  const useMaxOpacity = Boolean(opts.useMaxOpacity);
  const maxOpacity = Math.max(0, Math.min(1, Number(opts.maxOpacity) ?? 1));
  const useMinScale = Boolean(opts.useMinScale);
  const minMaxScale = Math.max(0, Number(opts.minMaxScale) || 0);
  const spatialScope = opts.spatialScope || 'all'; // 'all' | 'outside-volume' | 'frustum'
  const pos = opts.pos || soa.pos;
  const mvp = opts.mvp || null;
  const timeMask = opts.timeMask || null;

  let outsideVolMask = null;
  if (spatialScope === 'outside-volume' && opts.volume) {
    outsideVolMask = selectByVolumeMask(pos, count, opts.volume, opts.modelMatrix || null, true);
  }

  const rgb = soa.rgb;
  const alpha = soa.alpha;
  const scale = soa.scale;
  const [sr, sg, sb] = seedSample.rgb;
  const seedLab = seedSample.lab || rgbToLab(sr, sg, sb);
  const tolSq = tolerance * tolerance;

  const out = new Uint32Array(count);
  let matched = 0;

  for (let i = 0, p3 = 0; i < count; i++, p3 += 3) {
    if (stateData && (stateData[i] & SPLAT_NON_SELECTABLE)) continue;
    if (timeMask && !timeMask[i]) continue;
    if (outsideVolMask && !outsideVolMask[i]) continue;
    if (spatialScope === 'frustum' && mvp && !isInFrustum(pos, i, mvp)) continue;
    if (useMaxOpacity && alpha[i] > maxOpacity) continue;
    if (useMinScale) {
      const sMax = Math.max(scale[p3], scale[p3 + 1], scale[p3 + 2]);
      if (sMax < minMaxScale) continue;
    }

    const r = Math.max(0, Math.min(1, rgb[p3]));
    const g = Math.max(0, Math.min(1, rgb[p3 + 1]));
    const b = Math.max(0, Math.min(1, rgb[p3 + 2]));

    if (colorSpace === 'rgb') {
      if (rgbDistance(r, g, b, sr, sg, sb) > tolerance) continue;
    } else {
      const lab = rgbToLab(r, g, b);
      const dL = lab[0] - seedLab[0];
      const da = lab[1] - seedLab[1];
      const db = lab[2] - seedLab[2];
      if (dL * dL + da * da + db * db > tolSq) continue;
    }

    out[matched++] = i;
  }

  return {
    indices: out.slice(0, matched),
    count: matched,
    elapsedMs: performance.now() - t0,
  };
}

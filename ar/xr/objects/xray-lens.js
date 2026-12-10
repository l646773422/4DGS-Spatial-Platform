import {add,sub,scale,dot,cross,norm,unit} from '../../objects/hand-space.js';
import {LENS_MODES} from '../../gaussian-effects.js';

export const LENS_SOURCES = {
 off: '关闭',
 hand: '双手成环',
 sweep: '自动扫描镜',
};

export const LENS_RADIUS_MIN = 0.045;
export const LENS_RADIUS_MAX = 0.175;
export const LENS_RADIUS_SWEEP = 0.24;
export const LENS_BRIDGE_MAX = 0.088;
export const LENS_TRACKING_GRACE_MS = 180;
export const LENS_OPEN_MS = 320;
export const LENS_CLOSE_MS = 260;

const clamp01 = v => Math.max(0, Math.min(1, v));
const easeOutCubic = t => 1 - (1 - t) ** 3;
const easeInOutQuad = t => t < 0.5 ? 2 * t * t : 1 - ((-2 * t + 2) ** 2) / 2;

const mid = (a, b) => scale(add(a, b), 0.5);
const valid = p => p?.length === 3 && p.every(Number.isFinite);

function basisFromNormal(normal) {
 const n = unit(normal);
 const ref = Math.abs(n[1]) > 0.92 ? [0, 0, -1] : [0, 1, 0];
 const right = unit(cross(ref, n));
 const up = unit(cross(n, right));
 return {right, up, normal: n};
}

// Detect a circular aperture formed by both hands:
// left/right thumb tips meet at the bottom AND left/right index tips meet at the top.
export function twoHandLensRing(leftJoints, rightJoints, viewer = [0, 1.6, 0]) {
 const lThumb = leftJoints?.[4], rThumb = rightJoints?.[4];
 const lIndex = leftJoints?.[8], rIndex = rightJoints?.[8];
 if (!valid(lThumb) || !valid(rThumb) || !valid(lIndex) || !valid(rIndex)) return null;

 const thumbGap = norm(sub(lThumb, rThumb));
 const indexGap = norm(sub(lIndex, rIndex));
 if (thumbGap > LENS_BRIDGE_MAX || indexGap > LENS_BRIDGE_MAX) return null;

 const bottom = mid(lThumb, rThumb);
 const top = mid(lIndex, rIndex);
 const lSide = valid(leftJoints[5]) ? leftJoints[5] : valid(leftJoints[0]) ? mid(leftJoints[0], lIndex) : mid(lThumb, lIndex);
 const rSide = valid(rightJoints[5]) ? rightJoints[5] : valid(rightJoints[0]) ? mid(rightJoints[0], rIndex) : mid(rThumb, rIndex);

 const vertical = sub(top, bottom);
 const horizontal = sub(rSide, lSide);
 const dV = norm(vertical), dH = norm(horizontal);
 // Reject flat/closed hands or implausibly wide poses.
 if (dV < 0.04 || dV > 0.34 || dH < 0.045 || dH > 0.38) return null;

 const center = scale(add(add(top, bottom), add(lSide, rSide)), 0.25);
 const radius = Math.max(LENS_RADIUS_MIN, Math.min(LENS_RADIUS_MAX, 0.5 * (dV * 0.55 + dH * 0.45)));

 const toViewer = sub(viewer, center);
 const fallbackNormal = norm(toViewer) > 1e-4 ? unit(toViewer) : [0, 0, 1];
 const rawNormal = cross(horizontal, vertical);
 let normal = norm(rawNormal) > 1e-4 ? unit(rawNormal) : fallbackNormal;
 if (dot(normal, fallbackNormal) < 0) normal = scale(normal, -1);
 const {right, up, normal: n} = basisFromNormal(normal);
 return {center, normal: n, right, up, radius};
}

function sweepAnchor({motions, instances, tables, viewer, viewerMatrix}) {
 if (motions?.length) {
  const actor = motions[0].transform;
  return {
   center: [actor.anchor.x, actor.anchor.y + actor.height * 0.52, actor.anchor.z],
   span: actor.height,
  };
 }
 if (instances?.length) {
  const p = instances[0].body.translation();
  return {center: [p.x, p.y + 0.06, p.z], span: Math.max(0.55, (instances[0].asset?.size ?? 0.2) * (instances[0].sizeScale ?? 1) * 2.4)};
 }
 if (tables?.length) {
  const t = tables[0].fixedPose;
  return {center: [t[12], t[13] + 0.78, t[14]], span: 1.1};
 }
 const fx = viewerMatrix ? -viewerMatrix[8] : 0;
 const fy = viewerMatrix ? Math.max(-0.5, Math.min(0.5, -viewerMatrix[9])) : 0;
 const fz = viewerMatrix ? -viewerMatrix[10] : -1;
 const fLen = Math.hypot(fx, fy, fz) || 1;
 return {
  center: [viewer[0] + (fx / fLen) * 1.15, viewer[1] + (fy / fLen) * 1.15 - 0.05, viewer[2] + (fz / fLen) * 1.15],
  span: 1.15,
 };
}

// Compute active world-space lens pose with smooth iris-open / iris-close transitions
// (supports both 4DGS actors & static 3DGS props, plus MR->VR passthrough cutouts).
export function computeLensPose({source, style, leftHand, rightHand, viewerMatrix, motions, instances, tables, time, elapsed = 16, held, snapActive, state, enabled = true, allowEmpty = false}) {
 const hasTarget = enabled && (allowEmpty || (motions?.length ?? 0) > 0 || (instances?.length ?? 0) > 0 || (tables?.length ?? 0) > 0);
 const modeInfo = LENS_MODES[style] ?? LENS_MODES.core;
 const clock = (time ?? 0) / 1000;
 const viewer = viewerMatrix ? viewerMatrix.slice(12, 15) : [0, 1.6, 0];
 const dt = Math.max(1, Math.min(100, Number.isFinite(elapsed) && elapsed > 0 ? elapsed : 16));

 let targetRing = null;
 if (hasTarget && source === 'hand') {
  const raw = !held && !snapActive ? twoHandLensRing(leftHand?.joints, rightHand?.joints, viewer) : null;
  if (raw) {
   const prev = state?.ring;
   const smoothCenter = prev ? add(prev.center, scale(sub(raw.center, prev.center), 0.42)) : raw.center;
   const smoothRadius = prev ? prev.radius + (raw.radius - prev.radius) * 0.38 : raw.radius;
   const smoothNormal = prev ? unit(add(scale(prev.normal, 0.55), scale(raw.normal, 0.45))) : raw.normal;
   const {right, up, normal} = basisFromNormal(smoothNormal);
   targetRing = {center: smoothCenter, normal, right, up, radius: smoothRadius, time};
   if (state) state.ring = targetRing;
  } else if (state?.ring && !held && !snapActive && time - state.ring.time <= LENS_TRACKING_GRACE_MS) {
   targetRing = state.ring;
  } else if (state) {
   state.ring = null;
  }
 } else if (hasTarget && source === 'sweep') {
  const {center: targetCenter, span} = sweepAnchor({motions, instances, tables, viewer, viewerMatrix});
  const toViewer = sub(viewer, targetCenter);
  const dist = Math.max(0.4, norm(toViewer));
  const normal = unit(toViewer);
  const {right, up} = basisFromNormal(normal);
  const frontOffset = Math.min(0.42, dist * 0.28);
  const sweepX = Math.sin(clock * 0.95) * span * 0.24;
  const sweepY = Math.cos(clock * 0.62) * span * 0.26;
  const center = add(
   add(targetCenter, scale(normal, frontOffset)),
   add(scale(right, sweepX), scale(up, sweepY))
  );
  const radius = Math.max(0.11, Math.min(LENS_RADIUS_SWEEP, span * 0.18));
  targetRing = {center, normal, right, up, radius, time};
 } else if (state) {
  state.ring = null;
 }

 // Stateless call fallback (unit helpers without state object).
 if (!state) {
  return targetRing ? {mode: modeInfo.code, style: modeInfo.id, ...targetRing, clock, open: 1, opacity: 1} : null;
 }

 const prevOpen = state.open ?? 0;
 let nextOpen = prevOpen;
 if (targetRing) {
  state.lastPose = {...targetRing, mode: modeInfo.code, style: modeInfo.id};
  // Start opening smoothly (ensure tiny visible seed on the very first activation frame).
  nextOpen = clamp01(Math.max(prevOpen === 0 ? 0.08 : prevOpen, prevOpen + dt / LENS_OPEN_MS));
 } else {
  nextOpen = clamp01(prevOpen - dt / LENS_CLOSE_MS);
  if (nextOpen <= 0) state.lastPose = null;
 }
 state.open = nextOpen;

 if (nextOpen <= 0 || !state.lastPose) return null;
 const pose = targetRing ? {...targetRing, mode: modeInfo.code, style: modeInfo.id} : state.lastPose;
 const opening = !!targetRing;
 const eased = opening ? easeOutCubic(nextOpen) : easeInOutQuad(nextOpen);
 // Smooth iris aperture expansion/contraction: radius scales cleanly 14% -> 100% with slight overshoot glow.
 const radiusScale = 0.14 + 0.86 * eased;
 const opacity = clamp01(eased * 1.15);
 return {
  ...pose,
  radius: pose.radius * radiusScale,
  baseRadius: pose.radius,
  open: nextOpen,
  opacity,
  spinBoost: (1 - eased) * (opening ? 1.8 : -1.4),
  clock,
 };
}

export function lensMatrix(lens, spin = 0) {
 const d = lens.radius * 2 * 1.12;
 const c = Math.cos(spin), s = Math.sin(spin);
 const rx = add(scale(lens.right, c), scale(lens.up, s));
 const ry = add(scale(lens.right, -s), scale(lens.up, c));
 return new Float32Array([
  rx[0] * d, rx[1] * d, rx[2] * d, 0,
  ry[0] * d, ry[1] * d, ry[2] * d, 0,
  lens.normal[0], lens.normal[1], lens.normal[2], 0,
  lens.center[0], lens.center[1], lens.center[2], 1,
 ]);
}

const TAU = Math.PI * 2;

function paintLensReticle(ctx, {rim, glow, tick}) {
 const g = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
 g.addColorStop(0, 'rgba(0,0,0,0)');
 g.addColorStop(0.76, 'rgba(0,0,0,0)');
 g.addColorStop(0.84, glow);
 g.addColorStop(0.89, rim);
 g.addColorStop(0.95, glow);
 g.addColorStop(1, 'rgba(0,0,0,0)');
 ctx.fillStyle = g;
 ctx.fillRect(-1, -1, 2, 2);

 ctx.strokeStyle = rim;
 ctx.lineWidth = 0.026;
 ctx.beginPath();
 ctx.arc(0, 0, 0.89, 0, TAU);
 ctx.stroke();

 ctx.strokeStyle = tick;
 ctx.lineCap = 'round';
 for (let i = 0; i < 24; i++) {
  const a = (i * TAU) / 24;
  const major = i % 6 === 0;
  const r0 = major ? 0.78 : 0.83;
  const r1 = major ? 0.96 : 0.92;
  ctx.lineWidth = major ? 0.028 : 0.014;
  ctx.beginPath();
  ctx.moveTo(Math.cos(a) * r0, Math.sin(a) * r0);
  ctx.lineTo(Math.cos(a) * r1, Math.sin(a) * r1);
  ctx.stroke();
 }
}

function makeTexture(overlay, palette) {
 const canvas = document.createElement('canvas');
 canvas.width = canvas.height = 256;
 const ctx = canvas.getContext('2d');
 ctx.translate(128, 128);
 ctx.scale(128, 128);
 paintLensReticle(ctx, palette);
 return overlay.texture(canvas);
}

const RETICLES = {
 core: {rim: 'rgba(148, 246, 255, 0.98)', glow: 'rgba(42, 206, 255, 0.36)', tick: 'rgba(218, 252, 255, 0.85)'},
 depth: {rim: 'rgba(255, 224, 126, 0.98)', glow: 'rgba(255, 168, 42, 0.36)', tick: 'rgba(255, 242, 198, 0.85)'},
 grid: {rim: 'rgba(242, 138, 255, 0.98)', glow: 'rgba(182, 68, 255, 0.38)', tick: 'rgba(148, 244, 255, 0.88)'},
};

export class XRLensOverlay {
 constructor(overlay) {
  this.overlay = overlay;
  this.textures = {};
 }

 draw(vp, lens) {
  if (!lens || !(lens.mode > 0)) return;
  const style = lens.style ?? 'core';
  if (!this.textures[style]) this.textures[style] = makeTexture(this.overlay, RETICLES[style] ?? RETICLES.core);
  const gl = this.overlay.gl;
  const depthWrite = gl.getParameter(gl.DEPTH_WRITEMASK);
  const spin = lens.clock * 0.45 + (lens.spinBoost ?? 0);
  const alpha = 0.94 * (lens.opacity ?? 1);
  gl.depthMask(false);
  gl.blendFunc(gl.SRC_ALPHA, gl.ONE);
  try {
   this.overlay.drawTexture(this.textures[style], vp, lensMatrix(lens, spin), alpha);
  } finally {
   gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
   gl.depthMask(depthWrite);
  }
 }
}

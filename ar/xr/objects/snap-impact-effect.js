import {scaled} from '../../spatial/math.js';

export const SNAP_VACUUM_MS = 50;
export const SNAP_BURST_MS = 320;
export const SNAP_SHOCK_MS = 700;
export const SNAP_TOTAL_MS = SNAP_VACUUM_MS + SNAP_SHOCK_MS;

const clamp01 = v => Math.max(0, Math.min(1, v));
const smoothstep = (a, b, x) => {
 const t = clamp01((x - a) / (b - a));
 return t * t * (3 - 2 * t);
};

export function createSnapImpact({origin, target, floorY = 0, kind = 'summon', time = 0}) {
 const from = origin ? [...origin] : [0, 1.3, -0.5];
 const center = target ? [...target] : [from[0], floorY, from[2] - 1.1];
 return {origin: from, target: center, floorY, kind, startTime: time, impulseApplied: false};
}

export function snapImpactState(impact, time) {
 if (!impact || !Number.isFinite(time)) return null;
 const elapsed = time - impact.startTime;
 if (elapsed < 0 || elapsed >= SNAP_TOTAL_MS) return null;
 if (elapsed < SNAP_VACUUM_MS) {
  return {stage: 'vacuum', elapsed, vacuum: elapsed / SNAP_VACUUM_MS, burst: 0, shock: 0, active: true};
 }
 const afterVacuum = elapsed - SNAP_VACUUM_MS;
 const burst = clamp01(afterVacuum / SNAP_BURST_MS);
 const shock = clamp01(afterVacuum / SNAP_SHOCK_MS);
 const stage = afterVacuum < SNAP_BURST_MS ? 'impact' : 'followthrough';
 return {stage, elapsed, vacuum: 1, burst, shock, active: true};
}

// Stage 4 Follow-through: gentle omnidirectional radial shockwave impulse on nearby unlocked 3DGS props.
export function applySnapShockwave(physics, center, {radius = 2.8, maxDeltaV = 0.68, lift = 0.34} = {}) {
 if (!physics?.instances?.length || !center) return 0;
 let affected = 0;
 const heldItem = physics.held?.item;
 for (const item of physics.instances) {
  if (item === heldItem || !item.body?.isDynamic?.()) continue;
  const pos = item.body.translation();
  const delta = [pos.x - center[0], pos.y - center[1], pos.z - center[2]];
  const dist = Math.hypot(delta[0], delta[1], delta[2]);
  if (dist > radius) continue;
  const falloff = (1 - dist / radius) ** 1.35;
  const horizontal = Math.hypot(delta[0], delta[2]);
  const dir = horizontal > 0.01 ? [delta[0] / horizontal, 0, delta[2] / horizontal] : [0, 0, 1];
  const speed = maxDeltaV * falloff;
  const mass = item.body.mass();
  item.body.wakeUp?.();
  item.body.applyImpulse({x: dir[0] * speed * mass, y: lift * falloff * mass, z: dir[2] * speed * mass}, true);
  affected++;
 }
 return affected;
}

function makeTexture(overlay, size, paint) {
 const canvas = document.createElement('canvas');
 canvas.width = canvas.height = size;
 const ctx = canvas.getContext('2d');
 ctx.translate(size / 2, size / 2);
 ctx.scale(size / 2, size / 2);
 paint(ctx);
 return overlay.texture(canvas);
}

function paintFlash(ctx, inner, mid, outer) {
 const g = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
 g.addColorStop(0, inner);
 g.addColorStop(0.26, mid);
 g.addColorStop(0.65, outer);
 g.addColorStop(1, 'rgba(0,0,0,0)');
 ctx.fillStyle = g;
 ctx.fillRect(-1, -1, 2, 2);
}

function paintShockRing(ctx, core, glow) {
 const g = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
 g.addColorStop(0, 'rgba(0,0,0,0)');
 g.addColorStop(0.64, 'rgba(0,0,0,0)');
 g.addColorStop(0.79, glow);
 g.addColorStop(0.88, core);
 g.addColorStop(0.95, glow);
 g.addColorStop(1, 'rgba(0,0,0,0)');
 ctx.fillStyle = g;
 ctx.fillRect(-1, -1, 2, 2);
}

function billboard(viewer, pos, size) {
 const m = new Float32Array(viewer);
 m[12] = pos[0]; m[13] = pos[1]; m[14] = pos[2];
 return scaled(m, size, size, 1);
}

function floorRingMatrix(x, y, z, diameter) {
 return new Float32Array([
  diameter, 0, 0, 0,
  0, 0, -diameter, 0,
  0, 1, 0, 0,
  x, y + 0.008, z, 1,
 ]);
}

export class XRSnapImpactEffect {
 constructor(overlay) {
  this.overlay = overlay;
  this.textures = null;
 }

 ensureTextures() {
  if (this.textures) return this.textures;
  this.textures = {
   goldFlash: makeTexture(this.overlay, 96, ctx => paintFlash(ctx, 'rgba(255,252,226,1)', 'rgba(255,204,88,.85)', 'rgba(255,148,38,.20)')),
   cyanFlash: makeTexture(this.overlay, 96, ctx => paintFlash(ctx, 'rgba(232,254,255,1)', 'rgba(98,232,255,.85)', 'rgba(54,148,255,.20)')),
   goldRing: makeTexture(this.overlay, 128, ctx => paintShockRing(ctx, 'rgba(255,244,196,.96)', 'rgba(255,180,62,.42)')),
   cyanRing: makeTexture(this.overlay, 128, ctx => paintShockRing(ctx, 'rgba(218,252,255,.96)', 'rgba(72,220,255,.42)')),
  };
  return this.textures;
 }

 // Non-directional omnidirectional snap shockwave: fingertip vacuum -> radial hand rings -> expanding floor ripple.
 draw(vp, viewerMatrix, impact, time) {
  const state = snapImpactState(impact, time);
  if (!state) return;
  const tex = this.ensureTextures();
  const warm = impact.kind !== 'exit';
  const flash = warm ? tex.goldFlash : tex.cyanFlash;
  const ring = warm ? tex.goldRing : tex.cyanRing;
  const gl = this.overlay.gl;
  gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE, gl.ZERO, gl.ONE);
  try {
   if (state.stage === 'vacuum') {
    // Tight compressed spark pinching inward at the fingertips during the 50ms silence vacuum.
    const size = 0.095 * (1 - state.vacuum * 0.45);
    this.overlay.drawTexture(flash, vp, billboard(viewerMatrix, impact.origin, size), 0.92);
    return;
   }
   if (state.burst < 1) {
    // Instantaneous omnidirectional double ring + soft flash radiating from the snapping hand.
    const ease = 1 - (1 - state.burst) ** 2;
    const flashAlpha = (1 - smoothstep(0, 0.55, state.burst)) * 0.85;
    if (flashAlpha > 0.01) {
     this.overlay.drawTexture(flash, vp, billboard(viewerMatrix, impact.origin, 0.14 + ease * 0.24), flashAlpha);
    }
    const ringAlpha = smoothstep(0, 0.1, state.burst) * (1 - smoothstep(0.35, 1, state.burst));
    this.overlay.drawTexture(ring, vp, billboard(viewerMatrix, impact.origin, 0.08 + ease * 0.72), ringAlpha * 0.9);
    const echo = clamp01((state.burst - 0.18) / 0.82);
    if (echo > 0) {
     const echoEase = 1 - (1 - echo) ** 2;
     const echoAlpha = (1 - echo) * 0.52;
     this.overlay.drawTexture(ring, vp, billboard(viewerMatrix, impact.origin, 0.06 + echoEase * 0.52), echoAlpha);
    }
   }
   if (state.shock > 0) {
    // Expanding ground shockwave ripple radiating outward from beneath the stage.
    const ease = 1 - (1 - state.shock) * (1 - state.shock);
    const diameter = 0.32 + ease * 2.95;
    const alpha = smoothstep(0, 0.1, state.shock) * (1 - smoothstep(0.28, 1, state.shock));
    const ringMat = floorRingMatrix(impact.target[0], impact.floorY, impact.target[2], diameter);
    this.overlay.drawTexture(ring, vp, ringMat, alpha * 0.88);
   }
  } finally {
   gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  }
 }
}

import {scaled} from '../../spatial/math.js';

const TAU = Math.PI * 2;
const FLOOR_CLEARANCE = 0.006;

function makeTexture(overlay, size, paint) {
 const canvas = document.createElement('canvas');
 canvas.width = canvas.height = size;
 const ctx = canvas.getContext('2d');
 ctx.translate(size / 2, size / 2);
 ctx.scale(size / 2, size / 2);
 paint(ctx);
 return overlay.texture(canvas);
}

function paintPalmHalo(ctx) {
 const glow = ctx.createRadialGradient(0, 0, 0.1, 0, 0, 1);
 glow.addColorStop(0, 'rgba(218, 255, 224, 0.55)');
 glow.addColorStop(0.36, 'rgba(116, 236, 248, 0.34)');
 glow.addColorStop(0.68, 'rgba(116, 236, 248, 0.08)');
 glow.addColorStop(1, 'rgba(0, 0, 0, 0)');
 ctx.fillStyle = glow;
 ctx.fillRect(-1, -1, 2, 2);

 ctx.beginPath();
 ctx.arc(0, 0, 0.68, 0, TAU);
 ctx.strokeStyle = 'rgba(182, 248, 255, 0.92)';
 ctx.lineWidth = 0.065;
 ctx.stroke();

 ctx.beginPath();
 ctx.arc(0, 0, 0.44, 0, TAU);
 ctx.strokeStyle = 'rgba(232, 255, 194, 0.52)';
 ctx.lineWidth = 0.03;
 ctx.stroke();
}

function paintFloorRing(ctx) {
 const glow = ctx.createRadialGradient(0, 0, 0.52, 0, 0, 1);
 glow.addColorStop(0, 'rgba(0, 0, 0, 0)');
 glow.addColorStop(0.64, 'rgba(98, 228, 242, 0.10)');
 glow.addColorStop(0.79, 'rgba(156, 244, 255, 0.42)');
 glow.addColorStop(0.86, 'rgba(230, 255, 190, 0.88)');
 glow.addColorStop(0.93, 'rgba(116, 232, 246, 0.24)');
 glow.addColorStop(1, 'rgba(0, 0, 0, 0)');
 ctx.fillStyle = glow;
 ctx.fillRect(-1, -1, 2, 2);

 // Segmented outer compass ring.
 ctx.strokeStyle = 'rgba(220, 252, 255, 0.78)';
 ctx.lineWidth = 0.026;
 ctx.lineCap = 'round';
 for (let i = 0; i < 4; i++) {
  const start = i * (TAU / 4) + 0.16;
  const end = (i + 1) * (TAU / 4) - 0.16;
  ctx.beginPath();
  ctx.arc(0, 0, 0.82, start, end);
  ctx.stroke();
 }

 // Subtle forward orientation chevron (canvas top -Y maps to quad +Y -> character forward +Z rotated by yaw).
 ctx.beginPath();
 ctx.moveTo(-0.11, -0.70);
 ctx.lineTo(0, -0.92);
 ctx.lineTo(0.11, -0.70);
 ctx.strokeStyle = 'rgba(242, 255, 186, 0.96)';
 ctx.lineWidth = 0.044;
 ctx.lineJoin = 'round';
 ctx.stroke();
}

// Proper right-handed (det = +1) floor quad matrix:
// quad +Y (canvas top, chevron) -> character forward [sin(yaw), 0, cos(yaw)]
// quad +X -> [-cos(yaw), 0, sin(yaw)] so cross(+X, +Y) = +Y (upward normal).
export function floorRingMatrix(anchor, diameter, yaw) {
 const c = Math.cos(yaw), s = Math.sin(yaw);
 return new Float32Array([
  -c * diameter, 0, s * diameter, 0,
  s * diameter, 0, c * diameter, 0,
  0, 1, 0, 0,
  anchor.x, anchor.y + FLOOR_CLEARANCE, anchor.z, 1,
 ]);
}

export class XRTelekinesisEffect {
 constructor(overlay) {
  this.overlay = overlay;
  this.textures = null;
 }

 ensureTextures() {
  if (this.textures) return this.textures;
  this.textures = {
   palm: makeTexture(this.overlay, 128, paintPalmHalo),
   floor: makeTexture(this.overlay, 256, paintFloorRing),
  };
  return this.textures;
 }

 drawFloor(vp, telekinesis, time = 0, previousDepthWrite) {
  if (!telekinesis?.anchor) return;
  const priming = telekinesis.phase === 'priming';
  const visibility = priming ? (telekinesis.primeProgress ?? 0) * 0.42 : (telekinesis.strength ?? 0);
  if (!(visibility > 0.01)) return;
  const tex = this.ensureTextures();
  const ease = 1 - (1 - Math.min(1, visibility)) ** 3;
  const pulse = 1 + 0.03 * Math.sin(time * 0.005) + 0.05 * (telekinesis.activity ?? 0);
  const diameter = Math.max(0.42, (telekinesis.height ?? 1.6) * 0.46) * (priming ? 0.90 + 0.10 * ease : 0.82 + 0.18 * ease) * pulse;
  const model = floorRingMatrix(telekinesis.anchor, diameter, telekinesis.yaw ?? 0);
  const gl = this.overlay.gl;
  const restoreDepth = previousDepthWrite ?? gl.getParameter(gl.DEPTH_WRITEMASK);
  gl.depthMask(false);
  gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE, gl.ZERO, gl.ONE);
  try {
   this.overlay.drawTexture(tex.floor, vp, model, (priming ? 0.45 : 0.72) * ease);
  } finally {
   gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
   gl.depthMask(restoreDepth);
  }
 }

 drawPalm(vp, viewerMatrix, telekinesis, time = 0) {
  if (!telekinesis?.palm) return;
  const priming = telekinesis.phase === 'priming';
  const visibility = priming ? (telekinesis.primeProgress ?? 0) * 0.55 : (telekinesis.strength ?? 0);
  if (!(visibility > 0.01)) return;
  const tex = this.ensureTextures();
  const ease = 1 - (1 - Math.min(1, visibility)) ** 3;
  const pulse = 1 + 0.06 * Math.sin(time * 0.007) + 0.12 * (telekinesis.activity ?? 0);
  const diameter = (priming ? 0.052 + 0.024 * (telekinesis.primeProgress ?? 0) : 0.084) * pulse;
  const billboard = new Float32Array(viewerMatrix);
  billboard.set(telekinesis.palm, 12);
  const gl = this.overlay.gl;
  gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE, gl.ZERO, gl.ONE);
  try {
   this.overlay.drawTexture(tex.palm, vp, scaled(billboard, diameter, diameter, 1), (priming ? 0.52 : 0.78) * ease);
  } finally {
   gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  }
 }
}

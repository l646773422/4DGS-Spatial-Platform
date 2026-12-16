import {program} from '../../spatial/webgl-scene.js';
import {surfaceMatrix} from '../../surfaces.js';

export const DUST_COUNT = 48;
export const STAGE_PULSE_MS = 1350;

const TAU = Math.PI * 2;
const FLOOR_CLEARANCE = 0.004;

function fract(x) { return x - Math.floor(x); }
function hash(i, salt) { return fract(Math.sin(i * 127.1 + salt * 311.7) * 43758.5453123); }

export function stageLightState(enabled, time, lastSnapTime = -Infinity, displayProgress = 1) {
 if (!enabled || !(displayProgress > 0)) return {enabled: false, strength: 0, clock: 0, pulse: 0};
 const clock = (time ?? 0) / 1000;
 const sinceSnap = (time ?? 0) - (lastSnapTime ?? -Infinity);
 const pulse = sinceSnap >= 0 && sinceSnap < STAGE_PULSE_MS
  ? Math.exp(-sinceSnap / 420) * (1 - sinceSnap / STAGE_PULSE_MS)
  : 0;
 return {enabled: true, strength: Math.max(0, Math.min(1, displayProgress)), clock, pulse};
}

// Deterministic ambient volumetric dust motes orbiting within ~2 m around the dancer,
// swirling gently with playback and surging outward when a snap wave hits.
export function sampleAmbientDust(anchor, height, clock, pulse = 0, playing = true, count = DUST_COUNT) {
 const motes = [];
 const volumeScale = Math.max(0.22, height / 1.55);
 const lightAngle = clock * 0.48;
 const swirlRate = playing ? 1 : 0.35;
 for (let i = 0; i < count; i++) {
  const s0 = hash(i, 1), s1 = hash(i, 2), s2 = hash(i, 3), s3 = hash(i, 4);
  const baseRadius = (0.26 + Math.sqrt(s0) * 0.92) * volumeScale;
  const gustRadius = pulse * (0.28 + s1 * 0.34) * volumeScale;
  const r = baseRadius + gustRadius;
  const speed = (0.14 + s2 * 0.24) * (i % 2 === 0 ? 1 : -1) * swirlRate;
  const theta = s1 * TAU + clock * speed + pulse * (0.45 + s3 * 0.4);
  const floatY = ((s3 + clock * (0.028 + s0 * 0.032) * swirlRate) % 1) * height * 1.18 + 0.04 * height;
  const bobY = Math.sin(clock * (0.9 + s2 * 1.1) + s1 * TAU) * 0.045 * volumeScale + pulse * 0.12 * volumeScale * s2;
  const x = anchor.x + Math.cos(theta) * r;
  const y = anchor.y + floatY + bobY;
  const z = anchor.z + Math.sin(theta) * r;

  // Color follows which half of the slowly rotating dual-color stage spotlight the mote drifts through.
  const litSide = Math.cos(theta - lightAngle);
  const tone = litSide >= 0 ? 'warm' : 'cool';
  const twinkle = 0.45 + 0.55 * Math.sin(clock * (1.6 + s0 * 2.2) + s2 * TAU);
  const size = (0.015 + s3 * s3 * 0.028) * Math.max(0.45, Math.min(1.15, volumeScale));
  const opacity = (0.24 + 0.42 * twinkle) * (1 + pulse * 0.55);
  motes.push({pos: [x, y, z], size, opacity: Math.min(0.95, opacity), tone});
 }
 return motes;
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

function paintBokeh(ctx, inner, mid, outer) {
 const g = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
 g.addColorStop(0, inner);
 g.addColorStop(0.32, mid);
 g.addColorStop(0.70, outer);
 g.addColorStop(1, 'rgba(0,0,0,0)');
 ctx.fillStyle = g;
 ctx.fillRect(-1, -1, 2, 2);
}

function paintShadow(ctx) {
 const g = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
 g.addColorStop(0, 'rgba(6, 10, 18, 0.42)');
 g.addColorStop(0.48, 'rgba(6, 10, 18, 0.22)');
 g.addColorStop(0.82, 'rgba(6, 10, 18, 0.05)');
 g.addColorStop(1, 'rgba(6, 10, 18, 0)');
 ctx.fillStyle = g;
 ctx.fillRect(-1, -1, 2, 2);
}

function paintDualFloorPool(ctx) {
 // Left cool cyan pool & right warm gold pool smoothly blended across the floor.
 const left = ctx.createRadialGradient(-0.34, 0, 0, -0.34, 0, 0.68);
 left.addColorStop(0, 'rgba(46, 206, 255, 0.42)');
 left.addColorStop(0.55, 'rgba(34, 152, 232, 0.16)');
 left.addColorStop(1, 'rgba(0, 0, 0, 0)');
 ctx.fillStyle = left;
 ctx.fillRect(-1, -1, 2, 2);

 const right = ctx.createRadialGradient(0.34, 0, 0, 0.34, 0, 0.68);
 right.addColorStop(0, 'rgba(255, 188, 76, 0.42)');
 right.addColorStop(0.55, 'rgba(242, 136, 46, 0.16)');
 right.addColorStop(1, 'rgba(0, 0, 0, 0)');
 ctx.fillStyle = right;
 ctx.fillRect(-1, -1, 2, 2);
}

function floorQuad({anchor, surface}, diameter, rotation = 0) {
 const matrix = surfaceMatrix(anchor, 1, rotation, surface);
 for (let axis = 0; axis < 3; axis++) {
  const normal = matrix[4 + axis];
  matrix[axis] *= diameter;
  matrix[4 + axis] = -diameter * matrix[8 + axis];
  matrix[8 + axis] = normal;
  matrix[12 + axis] += normal * FLOOR_CLEARANCE;
 }
 return matrix;
}

function dustProgram(overlay) {
 const gl = overlay.gl;
 const shader = program(gl, `#version 300 es
 layout(location=0) in vec3 position;
 uniform mat4 vp, viewer;
 uniform vec4 motes[${DUST_COUNT}];
 uniform float levels[${DUST_COUNT}];
 out vec2 uv;
 out float level;
 void main(){
  vec4 mote=motes[gl_InstanceID];
  vec3 p=mote.xyz+mat3(viewer)*position*mote.w;
  gl_Position=vp*vec4(p,1.);
  uv=vec2(position.x+.5,.5-position.y);
  level=levels[gl_InstanceID];
 }`, `#version 300 es
 precision mediump float;
 uniform sampler2D cool,warm;
 uniform vec3 tint;
 in vec2 uv;
 in float level;
 out vec4 color;
 void main(){
  color=mix(texture(cool,uv),texture(warm,uv),step(0.,level));
  color.rgb*=tint;
  color.a*=abs(level);
 }`);
 overlay.programs.push(shader);
 const locations = Object.fromEntries(['vp','viewer','motes','levels','warm','cool','tint'].map(
  name => [name, gl.getUniformLocation(shader, name)]));
 return {shader, locations, motes: new Float32Array(DUST_COUNT * 4), levels: new Float32Array(DUST_COUNT)};
}

export class XRStageLighting {
 constructor(overlay) {
  this.overlay = overlay;
  this.textures = null;
 }

 ensureTextures() {
  if (this.textures) return this.textures;
  this.textures = {
   shadow: makeTexture(this.overlay, 128, paintShadow),
   pool: makeTexture(this.overlay, 128, paintDualFloorPool),
   coolDust: makeTexture(this.overlay, 64, ctx => paintBokeh(ctx, 'rgba(210,250,255,0.95)', 'rgba(84,218,255,0.52)', 'rgba(38,142,240,0.12)')),
   warmDust: makeTexture(this.overlay, 64, ctx => paintBokeh(ctx, 'rgba(255,246,214,0.95)', 'rgba(255,194,88,0.52)', 'rgba(245,128,36,0.12)')),
  };
  return this.textures;
 }

 drawFloor(vp, motions, lightState) {
  if (!lightState?.enabled || !(lightState.strength > 0) || !motions?.length) return;
  const tex = this.ensureTextures();
  const gl = this.overlay.gl;
  const rot = lightState.clock * 0.48;
  gl.depthMask(false);
  try {
   for (const {transform} of motions) {
    // Contact grounding shadow right beneath the dancer's feet.
    this.overlay.drawTexture(tex.shadow, vp, floorQuad(transform, transform.height * 0.56, transform.yaw), lightState.strength * 0.85);
    // Subtle orbiting dual-color stage bounce pool on the real floor.
    gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE, gl.ZERO, gl.ONE);
    const poolAlpha = lightState.strength * (0.42 + lightState.pulse * 0.28);
    this.overlay.drawTexture(tex.pool, vp, floorQuad(transform, transform.height * 1.18, transform.yaw + rot), poolAlpha);
    gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
   }
  } finally {
   gl.depthMask(false);
  }
 }

 drawDust(vp, viewerMatrix, motions, lightState, playing = true) {
  if (!lightState?.enabled || !(lightState.strength > 0) || !motions?.length) return 0;
  const tex = this.ensureTextures(), gl = this.overlay.gl;
  const {shader, locations: u, motes, levels} = this.dust ??= dustProgram(this.overlay);
  gl.depthMask(false);
  gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE, gl.ZERO, gl.ONE);
  try {
   gl.useProgram(shader);
   gl.bindBuffer(gl.ARRAY_BUFFER, this.overlay.quad.handle);
   gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0);
   gl.uniformMatrix4fv(u.vp, false, vp);
   gl.uniformMatrix4fv(u.viewer, false, viewerMatrix);
   gl.uniform3fv(u.tint, lightState.color ?? [1,1,1]);
   gl.activeTexture(gl.TEXTURE0);
   gl.bindTexture(gl.TEXTURE_2D, tex.coolDust);
   gl.uniform1i(u.cool, 0);
   gl.activeTexture(gl.TEXTURE1);
   gl.bindTexture(gl.TEXTURE_2D, tex.warmDust);
   gl.uniform1i(u.warm, 1);
   for (const {transform} of motions) {
    const samples = sampleAmbientDust(transform.anchor, transform.height, lightState.clock, lightState.pulse, playing);
    for (const [i, mote] of samples.entries()) {
     motes.set(mote.pos, 4*i);
     motes[4*i+3] = mote.size;
     levels[i] = (mote.tone === 'warm' ? 1 : -1) * mote.opacity * lightState.strength;
    }
    gl.uniform4fv(u.motes, motes);
    gl.uniform1fv(u.levels, levels);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, DUST_COUNT);
   }
   return motions.length;
  } finally {
   gl.activeTexture(gl.TEXTURE0);
   gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  }
 }
}

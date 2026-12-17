import {program} from '../../spatial/webgl-scene.js';
import {multiply,scaled,translated} from '../../spatial/math.js';
import {
 CONSOLE_BUTTON_RADIUS,CONSOLE_BUTTON_REST,CONSOLE_BUTTON_TRAVEL,
 CONSOLE_DECK_LOCAL,CONSOLE_DECK_NORMAL,CONSOLE_DECK_RIGHT,CONSOLE_DECK_UP,
 consoleButtonWorld,
} from './console.js';

const CONSOLE_VERTEX = `#version 300 es
precision highp float;
layout(location=0) in vec3 aPos;
layout(location=1) in vec3 aNormal;
layout(location=2) in float aPart;
uniform mat4 uVp;
uniform mat4 uModel;
uniform float uScale;
uniform float uPress;
uniform vec3 uDeckNormal;
out vec3 vNormal;
out vec3 vWorldPos;
out float vPart;
void main(){
 vec3 local=aPos;
 if(aPart>1.5){
  local+=uDeckNormal*(-uPress*${CONSOLE_BUTTON_TRAVEL.toFixed(4)});
 }
 vec4 world=uModel*vec4(local*uScale,1.);
 vWorldPos=world.xyz;
 vNormal=normalize(mat3(uModel)*aNormal);
 vPart=aPart;
 gl_Position=uVp*world;
}`;

const CONSOLE_FRAGMENT = `#version 300 es
precision highp float;
in vec3 vNormal;
in vec3 vWorldPos;
in float vPart;
uniform vec3 uEyePos;
uniform vec3 uAccent;
uniform float uHover;
uniform float uPress;
uniform float uPulse;
uniform float uTime;
uniform float uAlpha;
out vec4 outColor;
void main(){
 vec3 n=normalize(vNormal);
 vec3 v=normalize(uEyePos-vWorldPos);
 float ndv=clamp(dot(n,v),0.,1.);
 float fresnel=pow(1.-ndv,2.6);
 if(vPart>.5&&vPart<1.5){
  // Emissive trim ribs and bezel rings.
  float scan=.78+.22*sin(uTime*3.4+vWorldPos.y*9.);
  vec3 glow=uAccent*(scan*(.95+.45*uHover+.95*uPulse));
  outColor=vec4(glow,uAlpha);
  return;
 }
 vec3 lightDir=normalize(vec3(.38,.86,.42));
 float ndl=max(dot(n,lightDir),0.);
 vec3 halfVec=normalize(lightDir+v);
 float spec=pow(max(dot(n,halfVec),0.),34.);
 float hemi=.5+.5*n.y;
 if(vPart>=1.5){
  // Luminous push button cap with bright center core and crisp rim.
  vec3 base=mix(uAccent*.45,uAccent*1.12,.38+.62*hemi);
  vec3 lit=base*(.45+.55*ndl)+uAccent*(fresnel*(.55+.45*uHover)+uPulse*.85+uPress*.38)+vec3(1.)*(spec*.32);
  outColor=vec4(lit,uAlpha);
  return;
 }
 // Sculpted brushed dark titanium pedestal housing.
 vec3 metal=mix(vec3(.055,.075,.095),vec3(.16,.20,.24),hemi);
 vec3 rgb=metal*(.42+.68*ndl)+vec3(.55,.68,.78)*(spec*.48)+uAccent*(fresnel*(.22+.18*uHover+.30*uPulse));
 outColor=vec4(rgb,uAlpha);
}`;

const RING_VERTEX = `#version 300 es
precision highp float;
layout(location=0) in vec3 position;
uniform mat4 mvp;
out vec2 vUv;
void main(){
 vUv=position.xy*2.;
 gl_Position=mvp*vec4(position,1.);
}`;

const RING_FRAGMENT = `#version 300 es
precision highp float;
in vec2 vUv;
uniform vec3 uAccent;
uniform float uProgress;
out vec4 outColor;
void main(){
 float r=length(vUv);
 if(r>1.)discard;
 float target=mix(.36,1.,uProgress);
 float ring=exp(-pow((r-target)/.07,2.))*(1.-uProgress);
 if(ring<.01)discard;
 outColor=vec4(uAccent*(ring*1.4),ring*.9);
}`;

const TAU = Math.PI * 2;
const addVec = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const scaleVec = (a, s) => [a[0] * s, a[1] * s, a[2] * s];

function deckPoint(u, v, w) {
 return [
  CONSOLE_DECK_LOCAL[0] + CONSOLE_DECK_RIGHT[0] * u + CONSOLE_DECK_UP[0] * v + CONSOLE_DECK_NORMAL[0] * w,
  CONSOLE_DECK_LOCAL[1] + CONSOLE_DECK_RIGHT[1] * u + CONSOLE_DECK_UP[1] * v + CONSOLE_DECK_NORMAL[1] * w,
  CONSOLE_DECK_LOCAL[2] + CONSOLE_DECK_RIGHT[2] * u + CONSOLE_DECK_UP[2] * v + CONSOLE_DECK_NORMAL[2] * w,
 ];
}

function deckDir(u, v, w) {
 return [
  CONSOLE_DECK_RIGHT[0] * u + CONSOLE_DECK_UP[0] * v + CONSOLE_DECK_NORMAL[0] * w,
  CONSOLE_DECK_RIGHT[1] * u + CONSOLE_DECK_UP[1] * v + CONSOLE_DECK_NORMAL[1] * w,
  CONSOLE_DECK_RIGHT[2] * u + CONSOLE_DECK_UP[2] * v + CONSOLE_DECK_NORMAL[2] * w,
 ];
}

function buildMeshData() {
 const verts = [];
 const indices = [];
 const pushVertex = (p, n, part) => {
  const len = Math.hypot(n[0], n[1], n[2]) || 1;
  verts.push(p[0], p[1], p[2], n[0] / len, n[1] / len, n[2] / len, part);
  return verts.length / 7 - 1;
 };
 const addQuad = (a, b, c, d, part) => {
  const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
  const vx = d[0] - a[0], vy = d[1] - a[1], vz = d[2] - a[2];
  const n = [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
  const ia = pushVertex(a, n, part), ib = pushVertex(b, n, part);
  const ic = pushVertex(c, n, part), id = pushVertex(d, n, part);
  indices.push(ia, ib, ic, ia, ic, id);
 };
 const addLoft = (segs, rings, pointAt, part, phase = 0) => {
  for (let r = 0; r < rings.length - 1; r++) {
   const r0 = rings[r], r1 = rings[r + 1];
   for (let i = 0; i < segs; i++) {
    const a0 = phase + (i * TAU) / segs;
    const a1 = phase + ((i + 1) * TAU) / segs;
    addQuad(pointAt(r0, a0), pointAt(r0, a1), pointAt(r1, a1), pointAt(r1, a0), part);
   }
  }
 };
 const addBox = (center, half, part, basis = [[1, 0, 0], [0, 1, 0], [0, 0, 1]]) => {
  const [rx, ry, rz] = basis;
  const pt = (sx, sy, sz) => addVec(center, addVec(scaleVec(rx, sx * half[0]), addVec(scaleVec(ry, sy * half[1]), scaleVec(rz, sz * half[2]))));
  const faces = [
   [[-1, -1, 1], [1, -1, 1], [1, 1, 1], [-1, 1, 1]],
   [[1, -1, -1], [-1, -1, -1], [-1, 1, -1], [1, 1, -1]],
   [[1, -1, 1], [1, -1, -1], [1, 1, -1], [1, 1, 1]],
   [[-1, -1, -1], [-1, -1, 1], [-1, 1, 1], [-1, 1, -1]],
   [[-1, 1, 1], [1, 1, 1], [1, 1, -1], [-1, 1, -1]],
   [[-1, -1, -1], [1, -1, -1], [1, -1, 1], [-1, -1, 1]],
  ];
  for (const f of faces) addQuad(pt(...f[0]), pt(...f[1]), pt(...f[2]), pt(...f[3]), part);
 };

 // 1. Floor plinth + luminous halo ring (yRingPt uses -sin so increasing angle is CCW around +Y).
 const yRingPt = ([r, y], a) => [Math.cos(a) * r, y, -Math.sin(a) * r];
 addLoft(16, [
  [0.215, 0.0],
  [0.215, 0.018],
  [0.185, 0.042],
  [0.115, 0.058],
 ], yRingPt, 0);
 addLoft(24, [
  [0.222, 0.004],
  [0.222, 0.016],
  [0.198, 0.022],
 ], yRingPt, 1);

 // 2. Tapered 12-sided central pedestal column + 4 glowing spine ribs.
 addLoft(12, [
  [0.105, 0.056],
  [0.072, 0.42],
  [0.098, 0.80],
 ], yRingPt, 0);
 for (let i = 0; i < 4; i++) {
  const a = (i * TAU) / 4 + Math.PI / 4;
  const cx = Math.cos(a), cz = Math.sin(a);
  const bx = [cx, 0, cz], by = [0, 1, 0], bz = [-cz, 0, cx];
  addBox([cx * 0.088, 0.43, cz * 0.088], [0.014, 0.34, 0.010], 1, [bx, by, bz]);
 }

 // 3. Tilted octagonal console head + dark metallic collar + luminous bezel ring.
 const deckRingPt = ([r, w], a) => deckPoint(Math.cos(a) * r, -Math.sin(a) * r, w);
 addLoft(8, [
  [0.001, -0.13],
  [0.085, -0.13],
  [0.155, -0.095],
  [0.178, -0.024],
  [0.160, 0.0],
  [0.088, 0.0],
 ], deckRingPt, 0, Math.PI / 8);
 addLoft(24, [
  [0.106, 0.0],
  [0.106, 0.010],
  [0.084, 0.010],
  [0.084, 0.0],
 ], deckRingPt, 0);
 addLoft(24, [
  [0.128, 0.001],
  [0.128, 0.006],
  [0.108, 0.006],
  [0.108, 0.001],
 ], deckRingPt, 1);

 // 4. Domed tactile push-button cap (partId = 2 -> physically depresses along uDeckNormal).
 const bR = CONSOLE_BUTTON_RADIUS, bH = CONSOLE_BUTTON_REST;
 addLoft(24, [
  [bR, 0.004],
  [bR, bH - 0.010],
  [bR * 0.86, bH - 0.002],
  [bR * 0.45, bH],
  [0.001, bH + 0.002],
 ], deckRingPt, 2);

 return {vertices: new Float32Array(verts), indices: new Uint16Array(indices)};
}

function makeLabelTexture(overlay, text, isVr) {
 const canvas = document.createElement('canvas');
 canvas.width = 512;
 canvas.height = 144;
 const ctx = canvas.getContext('2d');
 ctx.clearRect(0, 0, canvas.width, canvas.height);

 const accent = isVr ? '#ffc86b' : '#7aefff';
 const bg = isVr ? 'rgba(34, 24, 14, 0.90)' : 'rgba(13, 30, 42, 0.90)';
 ctx.fillStyle = bg;
 ctx.strokeStyle = accent;
 ctx.lineWidth = 5;
 ctx.beginPath();
 ctx.roundRect(14, 14, canvas.width - 28, canvas.height - 28, 34);
 ctx.fill();
 ctx.stroke();

 ctx.fillStyle = '#eff8fb';
 ctx.font = 'bold 40px "Microsoft YaHei", sans-serif';
 ctx.textAlign = 'center';
 ctx.textBaseline = 'middle';
 ctx.fillText(text, canvas.width / 2, canvas.height / 2 + 2, canvas.width - 68);
 return overlay.texture(canvas);
}

export class XRConsoleRenderer {
 constructor(overlay) {
  this.overlay = overlay;
  this.gl = overlay.gl;
  this.program = null;
  this.ringProgram = null;
  this.vao = null;
  this.vbo = null;
  this.ibo = null;
  this.indexCount = 0;
  this.u = null;
  this.ru = null;
  this.labels = new Map();
 }

 ensureResources() {
  if (this.program) return;
  const gl = this.gl;
  this.program = program(gl, CONSOLE_VERTEX, CONSOLE_FRAGMENT);
  this.overlay.programs.push(this.program);
  this.u = Object.fromEntries(
   ['uVp', 'uModel', 'uScale', 'uPress', 'uDeckNormal', 'uEyePos', 'uAccent', 'uHover', 'uPulse', 'uTime', 'uAlpha']
    .map(name => [name, gl.getUniformLocation(this.program, name)])
  );
  this.ringProgram = program(gl, RING_VERTEX, RING_FRAGMENT);
  this.overlay.programs.push(this.ringProgram);
  this.ru = {
   mvp: gl.getUniformLocation(this.ringProgram, 'mvp'),
   uAccent: gl.getUniformLocation(this.ringProgram, 'uAccent'),
   uProgress: gl.getUniformLocation(this.ringProgram, 'uProgress'),
  };
  const {vertices, indices} = buildMeshData();
  this.indexCount = indices.length;
  this.vao = gl.createVertexArray();
  this.vbo = gl.createBuffer();
  this.ibo = gl.createBuffer();
  gl.bindVertexArray(this.vao);
  gl.bindBuffer(gl.ARRAY_BUFFER, this.vbo);
  gl.bufferData(gl.ARRAY_BUFFER, vertices, gl.STATIC_DRAW);
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.ibo);
  gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, indices, gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 28, 0);
  gl.enableVertexAttribArray(1);
  gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 28, 12);
  gl.enableVertexAttribArray(2);
  gl.vertexAttribPointer(2, 1, gl.FLOAT, false, 28, 24);
  gl.bindVertexArray(this.overlay.vao);
 }

 accentFor(scene) {
  return scene?.consoleAccent ?? (scene?.isInVr ? [1.18, 0.76, 0.22] : [0.18, 0.88, 1.18]);
 }

 drawConsoleMesh(vp, eyePos, item, scene, time, alpha = 1) {
  const gl = this.gl, u = this.u;
  const accent = this.accentFor(scene);
  const pulse = item.pulseAt > -Infinity ? Math.max(0, 1 - (time - item.pulseAt) / 480) : 0;
  gl.uniformMatrix4fv(u.uVp, false, vp);
  gl.uniformMatrix4fv(u.uModel, false, item.fixedPose);
  gl.uniform1f(u.uScale, item.sizeScale ?? 1);
  gl.uniform1f(u.uPress, item.press ?? 0);
  gl.uniform3f(u.uDeckNormal, CONSOLE_DECK_NORMAL[0], CONSOLE_DECK_NORMAL[1], CONSOLE_DECK_NORMAL[2]);
  gl.uniform3f(u.uEyePos, eyePos[0], eyePos[1], eyePos[2]);
  const gain = scene?.consoleAccent ? 1 / (1 + 0.5 * pulse + 0.18 * item.press + 0.08 * item.hover) : 1;
  gl.uniform3f(u.uAccent, accent[0] * gain, accent[1] * gain, accent[2] * gain);
  gl.uniform1f(u.uHover, item.hover ?? 0);
  gl.uniform1f(u.uPulse, pulse);
  gl.uniform1f(u.uTime, (time ?? 0) / 1000);
  gl.uniform1f(u.uAlpha, alpha);
  gl.drawElements(gl.TRIANGLES, this.indexCount, gl.UNSIGNED_SHORT, 0);
 }

 drawOpaque(view, scene, time) {
  const list = scene?.consoles;
  if (!list?.length || !view?.projection || !view?.viewMatrix || !view?.matrix) return false;
  this.ensureResources();
  const gl = this.gl;
  const vp = multiply(view.projection, view.viewMatrix);
  const eye = view.matrix.slice(12, 15);
  gl.useProgram(this.program);
  gl.bindVertexArray(this.vao);
  gl.enable(gl.DEPTH_TEST);
  gl.depthMask(true);
  gl.disable(gl.BLEND);
  gl.enable(gl.CULL_FACE);
  gl.cullFace(gl.BACK);
  for (const item of list) this.drawConsoleMesh(vp, eye, item, scene, time, 1);
  gl.bindVertexArray(this.overlay.vao);
  gl.disable(gl.CULL_FACE);
  gl.enable(gl.BLEND);
  gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  return true;
 }

 labelTexture(scene) {
  const isVr = !!scene?.isInVr;
  const target = scene?.nextVrShort || (scene?.environment?.id && scene.environment.id !== 'mr' ? scene.environment?.entry?.short : null) || 'VR 场景';
  const text = isVr ? '返回现实 · MR' : `进入 · ${target}`;
  const key = `${isVr ? 'vr' : 'mr'}:${text}`;
  if (!this.labels.has(key)) this.labels.set(key, makeLabelTexture(this.overlay, text, isVr));
  return this.labels.get(key);
 }

 drawOverlay(vp, viewerMatrix, scene, time) {
  const list = scene?.consoles;
  const preview = scene?.consolePreview;
  if (!list?.length && !preview) return;
  this.ensureResources();
  const gl = this.gl;
  const eye = viewerMatrix.slice(12, 15);
  gl.depthMask(false);
  try {
   if (preview) {
    gl.useProgram(this.program);
    gl.bindVertexArray(this.vao);
    gl.enable(gl.BLEND);
    gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    this.drawConsoleMesh(vp, eye, preview, scene, time, 0.54);
    gl.bindVertexArray(this.overlay.vao);
   }

   if (!list?.length) return;
   const accent = this.accentFor(scene);
   for (const item of list) {
    const s = item.sizeScale ?? 1;
    const btn = consoleButtonWorld(item);
    const opacity = item.labelOpacity ?? 1;
    if (opacity > 0) {
     const billboard = new Float32Array(viewerMatrix);
     billboard[12] = btn.center[0];
     billboard[13] = btn.center[1] + 0.145 * s + (item.hover ?? 0) * 0.012 * s;
     billboard[14] = btn.center[2];
     this.overlay.drawTexture(this.labelTexture(scene), vp, scaled(billboard, 0.32 * s, 0.09 * s, 1), 0.92 * opacity);
    }

    if (item.pulseAt > -Infinity) {
     const progress = (time - item.pulseAt) / 520;
     if (progress >= 0 && progress < 1) {
      const rx = [item.fixedPose[0], item.fixedPose[1], item.fixedPose[2]];
      const upVec = deckDir(0, 1, 0);
      const m = item.fixedPose;
      const wUp = [
       m[0] * upVec[0] + m[4] * upVec[1] + m[8] * upVec[2],
       m[1] * upVec[0] + m[5] * upVec[1] + m[9] * upVec[2],
       m[2] * upVec[0] + m[6] * upVec[1] + m[10] * upVec[2],
      ];
      const d = (0.36 + 0.52 * progress) * s;
      const ringMat = new Float32Array([
       rx[0] * d, rx[1] * d, rx[2] * d, 0,
       wUp[0] * d, wUp[1] * d, wUp[2] * d, 0,
       btn.normal[0], btn.normal[1], btn.normal[2], 0,
       btn.center[0] + btn.normal[0] * 0.01 * s,
       btn.center[1] + btn.normal[1] * 0.01 * s,
       btn.center[2] + btn.normal[2] * 0.01 * s,
       1,
      ]);
      gl.useProgram(this.ringProgram);
      gl.bindVertexArray(this.overlay.vao);
      gl.uniformMatrix4fv(this.ru.mvp, false, multiply(vp, ringMat));
      gl.uniform3f(this.ru.uAccent, accent[0], accent[1], accent[2]);
      gl.uniform1f(this.ru.uProgress, progress);
      gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE, gl.ZERO, gl.ONE);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.overlay.quad.handle);
      gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
     }
    }
   }
  } finally {
   gl.depthMask(false);
  }
 }

 dispose() {
  if (this.vbo) this.gl.deleteBuffer(this.vbo);
  if (this.ibo) this.gl.deleteBuffer(this.ibo);
  if (this.vao) this.gl.deleteVertexArray(this.vao);
  this.labels.clear();
  this.vbo = null;
  this.ibo = null;
  this.vao = null;
 }
}

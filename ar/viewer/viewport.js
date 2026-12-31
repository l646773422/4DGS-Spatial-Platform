import {lookAt, perspective, multiply} from '../gl-renderer.js';

const clamp = (n, min, max) => Math.min(max, Math.max(min, n));
const fov = 38;
const tangent = Math.tan(fov * Math.PI / 360);

export function orbit(canvas, invalidate, hooks = {}) {
 const pointers = new Map();
 let yaw, pitch, center, distance, height = 1.6;
 function reset(angle = 'reset', h = height) {
  height = h;
  center = [0, h / 2, 0];
  yaw = ({side: Math.PI / 2, back: Math.PI})[angle] ?? 0;
  pitch = angle === 'top' ? 1.57 : angle === 'reset' ? .13 : 0;
  distance = h * .67 / tangent * Math.max(1, .82 * canvas.clientHeight / canvas.clientWidth);
  invalidate();
 }
 function view() {
  const direction = [Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), Math.cos(yaw) * Math.cos(pitch)];
  return lookAt(center.map((v, i) => v + direction[i] * distance), center);
 }
 function zoom(factor) {
  distance = clamp(distance * factor, .06, 50);
  invalidate();
 }
 function pan(dx, dy) {
  const m = view(), scale = 2 * distance * tangent / canvas.clientHeight;
  center = center.map((v, i) => v + (dy * m[i * 4 + 1] - dx * m[i * 4]) * scale);
 }
 canvas.oncontextmenu = e => e.preventDefault();
 canvas.ondblclick = () => {
  if (hooks.shouldBypassDblClick?.()) return;
  reset();
 };
 canvas.onwheel = e => {
  if (hooks.onWheel?.(e)) return;
  e.preventDefault();
  zoom(Math.exp(clamp(e.deltaY * (e.deltaMode ? .03 : .001), -.5, .5)));
 };
 canvas.onpointerdown = e => {
  if (hooks.shouldBypassPointer?.(e)) return;
  canvas.setPointerCapture(e.pointerId);
  pointers.set(e.pointerId, e);
 };
 canvas.onlostpointercapture = e => pointers.delete(e.pointerId);
 canvas.onpointermove = e => {
  const prev = pointers.get(e.pointerId);
  if (!prev) return;
  pointers.set(e.pointerId, e);
  const dx = e.clientX - prev.clientX, dy = e.clientY - prev.clientY;
  if (pointers.size > 1) {
   const other = [...pointers.values()].find(p => p.pointerId !== e.pointerId);
   const length = p => Math.max(1, Math.hypot(p.clientX - other.clientX, p.clientY - other.clientY));
   zoom(length(prev) / length(e));
   pan(dx / 2, dy / 2);
  } else if (e.shiftKey || e.buttons & 2) {
   pan(dx, dy);
  } else {
   yaw -= dx * .008;
   pitch = clamp(pitch + dy * .008, -1.57, 1.57);
  }
  invalidate();
 };
 reset();
 return {
  reset,
  matrices() {
   const dpr = Math.min(devicePixelRatio, 2);
   const w = Math.max(1, Math.round(canvas.clientWidth * dpr));
   const h = Math.max(1, Math.round(canvas.clientHeight * dpr));
   if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
   }
   return {projection: perspective(w / h, fov), view: view()};
  },
 };
}

// Draw the metric ground before the splats, into the same opaque framebuffer.
export function ground(gl) {
 const program = gl.createProgram();
 function shader(type, source) {
  const shader = gl.createShader(type);
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  gl.attachShader(program, shader);
  gl.deleteShader(shader);
 }
 shader(gl.VERTEX_SHADER, `#version 300 es
 uniform mat4 vp;
 out vec3 position;
 out vec4 tint;
 void main() {
  int line = gl_VertexID / 2;
  float end = gl_VertexID % 2 == 0 ? -8. : 8.;
  float offset = float(line / 2 - 40) * .2;
  position = line % 2 == 0 ? vec3(end,0.,offset) : vec3(offset,0.,end);
  tint = vec4(.47,.57,.66,line / 2 % 5 == 0 ? .36 : .105);
  if (line==80) tint=vec4(.96,.42,.37,.64);
  if (line==81) tint=vec4(.37,.65,1.,.7);
  if (line==162) {
   position = vec3(0.,end>0.?1.:0.,0.);
   tint=vec4(.56,.85,.45,.65);
  }
  gl_Position = vp * vec4(position,1.);
 }`);
 shader(gl.FRAGMENT_SHADER, `#version 300 es
 precision highp float;
 in vec3 position;
 in vec4 tint;
 out vec4 color;
 void main() {
  color=vec4(tint.rgb,tint.a*(1.-smoothstep(1.,8.,length(position))));
 }`);
 gl.linkProgram(program);
 if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw Error(gl.getProgramInfoLog(program));
 const vp = gl.getUniformLocation(program, 'vp');
 return {
  draw(projection, view) {
   gl.useProgram(program);
   gl.bindVertexArray(null);
   gl.uniformMatrix4fv(vp, false, multiply(projection, view));
   gl.enable(gl.BLEND);
   gl.blendEquation(gl.FUNC_ADD);
   gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
   gl.drawArrays(gl.LINES, 0, 326);
   gl.disable(gl.BLEND);
  },
  dispose() { gl.deleteProgram(program); },
 };
}

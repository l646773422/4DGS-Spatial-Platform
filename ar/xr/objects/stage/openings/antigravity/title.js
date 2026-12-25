import {smoothstep} from './timeline.js';

const WIDTH = 2048, HEIGHT = 640;
const SERIF = '"LuminaSC","Noto Serif CJK SC","Songti SC","SimSun",serif';

function line(ctx, text, y, font, tracking, limit) {
 ctx.font = font;
 const glyphs = Array.from(text);
 const widths = glyphs.map(ch => ctx.measureText(ch).width);
 const width = widths.reduce((a, b) => a + b, 0) + tracking * (glyphs.length - 1);
 const scale = Math.min(1, limit / Math.max(1, width));
 const box = ctx.measureText(text);
 const baseline = (box.actualBoundingBoxAscent - box.actualBoundingBoxDescent) / 2;
 ctx.save();
 ctx.translate(WIDTH / 2, y);
 ctx.scale(scale, scale);
 for (let i = 0, x = -width / 2; i < glyphs.length; i++) {
  ctx.fillText(glyphs[i], x, baseline);
  x += widths[i] + tracking;
 }
 ctx.restore();
}

function paint(ctx, title, subtitle) {
 ctx.clearRect(0, 0, WIDTH, HEIGHT);
 ctx.fillStyle = 'red';
 line(ctx, title, 239, '600 312px ' + SERIF, 78, 1712);
 line(ctx, subtitle, 515, '400 64px Georgia,"Times New Roman",' + SERIF, 17, 1632);

 ctx.save();
 ctx.translate(WIDTH / 2, 438);
 for (const side of [-1, 1]) {
  const taper = ctx.createLinearGradient(0, 0, side * 528, 0);
  taper.addColorStop(0, 'red');
  taper.addColorStop(1, 'rgba(255,0,0,0)');
  ctx.fillStyle = taper;
  ctx.fillRect(side * 31, -1.5, side * 497, 3);
 }
 ctx.rotate(Math.PI / 4);
 ctx.strokeStyle = 'red';
 ctx.lineWidth = 3;
 ctx.strokeRect(-9, -9, 18, 18);
 ctx.restore();

 // Keep the sharp mask and its optical diffusion in separate channels.
 ctx.save();
 ctx.globalCompositeOperation = 'lighter';
 ctx.shadowColor = 'lime';
 ctx.shadowBlur = 34;
 ctx.shadowOffsetX = WIDTH;
 ctx.drawImage(ctx.canvas, -WIDTH, 0);
 ctx.restore();
 ctx.save();
 ctx.globalCompositeOperation = 'destination-over';
 ctx.fillStyle = 'black';
 ctx.fillRect(0, 0, WIDTH, HEIGHT);
 ctx.restore();
}

const vertexShader = /* glsl */`
 varying vec2 vUv;
 void main() {
  vUv = uv;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
 }
`;

const fragmentShader = /* glsl */`
 varying vec2 vUv;
 uniform sampler2D uInk, uCloud;
 uniform float uFocus, uVapor, uSheen, uGain;
 uniform bool uStill, uLite;

 // A wider mip gathers neighbouring strokes without tracing individual glyphs.
 float ink(vec2 p, float bias) {
  return texture2D(uInk, p, bias).r;
 }
 float defocus(vec2 p, float blur) {
  float bias = 2.6 * blur;
  float a = ink(p, bias);
  if (uLite || blur < 0.001) return a;
  vec2 d = vec2(0.0032, 0.010) * blur;
  return 0.4 * a + 0.15 * (ink(p + d, bias) + ink(p - d, bias)
    + ink(p + vec2(d.x, -d.y), bias) + ink(p - vec2(d.x, -d.y), bias));
 }

 void main() {
  vec2 p = vUv - 0.5;
  float iris = smoothstep(-0.27, 0.06, uFocus * 0.85 - abs(p.x) - abs(p.y) * 0.18);
  float envelope = iris * smoothstep(0.0, 0.60, uFocus);
  float blur = uStill ? 0.0 : 1.0 - uFocus;
  float halo = texture2D(uInk, vUv).g;
  float coverage = mix(defocus(vUv, blur), halo, blur * blur);
  float vapor = 0.0;
  if (uVapor > 0.0 && !uStill) {
   vec2 flow = vUv * vec2(1.32, 0.47) - vec2(0.0, uVapor * 0.14);
   vec2 bend = texture2D(uCloud, flow).ra - 0.5;
   vec2 fog = texture2D(uCloud, flow * 1.8 + 0.34 * bend).rg;
   float turbulence = 4.0 * uVapor * (1.0 - uVapor);
   float front = uVapor + turbulence * (0.68 * bend.x + 0.42 * (fog.x - 0.5) + 0.21 * p.y);
   float lift = smoothstep(0.08, 0.76, front);
   vec2 drift = vec2(0.13 * p.x, 0.20) + bend * vec2(0.21, 0.32);
   vec2 source = vUv - drift * uVapor * uVapor;
   float mist = texture2D(uInk, source).g;
   if (!uLite) {
    vec2 spread = vec2(0.014, 0.042) * uVapor;
    mist = 0.5 * mist + 0.25 * (texture2D(uInk, source + spread).g + texture2D(uInk, source - spread).g);
   }
   vapor = mist * lift * (0.30 + 0.98 * fog.x + 0.48 * fog.y);
   vapor *= 1.0 - smoothstep(0.36, 0.50, abs(p.y));
   coverage *= 1.0 - lift;
   halo *= 1.0 - lift;
  }
  float sweep = p.x + 0.065 * p.y - uSheen;
  float sheen = exp(-sweep * sweep * 145.0);
  vec3 pearl = mix(vec3(0.39, 0.55, 0.76), vec3(0.94, 0.98, 1.05), smoothstep(0.38, 0.82, vUv.y));
  vec3 silverGold = vec3(0.79, 0.68, 0.51);
  vec3 pigment = mix(silverGold, pearl, smoothstep(0.34, 0.38, vUv.y));
  pigment += vec3(0.21, 0.18, 0.12) * sheen;
  float ray = exp(-abs(p.y - 0.10) * 23.0 - p.x * p.x * 17.0);
  vec3 light = vec3(0.68, 0.83, 1.0) * (vapor + halo * (0.05 + 0.075 * sheen) + ray * blur * 0.18);
  float fade = envelope * (1.0 - uVapor);
  float alpha = coverage * fade;
  vec3 color = linearToOutputTexel(vec4(pigment * uGain, 1.0)).rgb * alpha;
  gl_FragColor = vec4(color + light * fade * uGain, alpha);
 }
`;

export function createInscription(THREE, parent, cloud, initialConfig = null) {
 const canvas = document.createElement('canvas');
 canvas.width = WIDTH;
 canvas.height = HEIGHT;
 const ctx = canvas.getContext('2d');
 const ink = new THREE.CanvasTexture(canvas);
 ink.name = 'Antigravity inscription mask';
 ink.minFilter = THREE.LinearMipmapLinearFilter;
 const uniforms = {
  uInk: {value: ink}, uCloud: {value: cloud},
  uFocus: {value: 0}, uVapor: {value: 0}, uSheen: {value: 0},
  uGain: {value: 1}, uStill: {value: false}, uLite: {value: false}
 };
 const material = new THREE.ShaderMaterial({
  name: 'Antigravity skylight inscription',
  vertexShader, fragmentShader, uniforms,
  transparent: true, depthWrite: false, premultipliedAlpha: true,
  toneMapped: false, forceSinglePass: true
 });
 const plane = new THREE.Mesh(new THREE.PlaneGeometry(3.2, 1), material);
 plane.renderOrder = 34;
 parent.add(plane);
 let lastTitle, lastSubtitle;
 const syncText = cfg => {
  const title = cfg?.title || '水月引';
  const subtitle = cfg?.subtitle || 'CELESTIAL PAVILION';
  if (title !== lastTitle || subtitle !== lastSubtitle) {
   paint(ctx, title, subtitle);
   ink.needsUpdate = true;
   lastTitle = title;
   lastSubtitle = subtitle;
  }
 };
 // Paint initial title eagerly so ThreeStageHost's loading-screen prime pass
 // uploads the 2048x640 CanvasTexture + mipmaps before playback starts.
 if (initialConfig) syncText(initialConfig);
 return {
  update(tl, config, gain, lite) {
   syncText(config);
   plane.visible = tl.focus > 0 && tl.evaporation < 1;
   if (!plane.visible) return;
   const breath = tl.still ? 0 : 0.009 * Math.sin((tl.t - 13.55) * 1.55);
   plane.position.set(0, 1.48 + breath, tl.still ? 1.05 : 0.85 + 0.20 * tl.focus);
   uniforms.uFocus.value = tl.focus;
   uniforms.uVapor.value = tl.evaporation;
   uniforms.uSheen.value = tl.still ? -1 : smoothstep(12.70, 15.10, tl.t) - 0.50;
   uniforms.uGain.value = gain;
   uniforms.uStill.value = tl.still;
   uniforms.uLite.value = lite;
  },
  dispose() {
   plane.removeFromParent();
   plane.geometry.dispose();
   material.dispose();
   ink.dispose();
   canvas.width = canvas.height = 0;
  }
 };
}

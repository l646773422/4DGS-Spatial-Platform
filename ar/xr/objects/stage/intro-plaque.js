import * as T from '../../../vendor/three/build/three.module.min.js';

export const PLAQUE_LOCAL = Object.freeze([0, 1.46, 1.78]);
const WIDTH = 1.44, HEIGHT = 0.74;
const PALETTE = ['#89edff', '#bd9aff', '#ffe3ac'];

function paintPlaque(canvas, {title = '星穹剧场', subtitle = '', artist} = {}) {
 const g = canvas.getContext('2d');
 const w = canvas.width, h = canvas.height;
 g.clearRect(0, 0, w, h);

 const r = 36;
 const rounded = (x, y, rw, rh, rad) => {
  g.beginPath();
  g.roundRect(x, y, rw, rh, rad);
 };

 // Minimalist deep obsidian frosted glass card
 const bg = g.createLinearGradient(0, 20, 0, h - 20);
 bg.addColorStop(0, 'rgba(10, 14, 28, 0.78)');
 bg.addColorStop(0.5, 'rgba(6, 9, 20, 0.76)');
 bg.addColorStop(1, 'rgba(8, 12, 24, 0.80)');
 rounded(20, 20, w - 40, h - 40, r);
 g.fillStyle = bg;
 g.fill();

 // Delicate hairline border
 rounded(20, 20, w - 40, h - 40, r);
 g.lineWidth = 1.8;
 g.strokeStyle = 'rgba(255, 227, 172, 0.38)';
 g.stroke();

 rounded(32, 32, w - 64, h - 64, r - 10);
 g.lineWidth = 1.0;
 g.strokeStyle = 'rgba(160, 215, 255, 0.16)';
 g.stroke();

 const star = (cx, cy, size, fill) => {
  g.save();
  g.translate(cx, cy);
  g.fillStyle = fill;
  g.beginPath();
  for (let i = 0; i < 8; i++) {
   const a = (i * Math.PI) / 4;
   const rad = i % 2 === 0 ? size : size * 0.24;
   if (i === 0) g.moveTo(Math.cos(a) * rad, Math.sin(a) * rad);
   else g.lineTo(Math.cos(a) * rad, Math.sin(a) * rad);
  }
  g.closePath();
  g.fill();
  g.restore();
 };

 // Eyebrow
 g.textAlign = 'center';
 g.textBaseline = 'middle';
 g.fillStyle = 'rgba(255, 227, 172, 0.72)';
 g.font = '500 20px "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif';
 g.fillText('L U M I N A   ·   星 穹 剧 场', w * 0.5, 96);

 // Main Title
 const cleanTitle = String(title || '星穹剧场').trim();
 let titleSize = cleanTitle.length > 8 ? 62 : cleanTitle.length > 5 ? 76 : 90;
 g.font = `600 ${titleSize}px "Songti SC", "STSong", "Noto Serif SC", "Microsoft YaHei", serif`;
 while (g.measureText(cleanTitle).width > w - 160 && titleSize > 42) {
  titleSize -= 4;
  g.font = `600 ${titleSize}px "Songti SC", "STSong", "Noto Serif SC", "Microsoft YaHei", serif`;
 }
 g.save();
 g.shadowColor = 'rgba(170, 220, 255, 0.24)';
 g.shadowBlur = 16;
 g.fillStyle = '#f8f9fc';
 g.fillText(cleanTitle, w * 0.5, 216);
 g.restore();

 // Subtitle / Artist
 const subParts = [];
 if (subtitle) subParts.push(String(subtitle).trim().toUpperCase());
 if (artist?.name) subParts.push(String(artist.name).trim());
 const subText = subParts.join('  ·  ') || 'IMMERSIVE SPATIAL STAGE';
 g.fillStyle = 'rgba(196, 218, 245, 0.72)';
 g.font = '400 22px "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif';
 g.fillText(subText.slice(0, 48), w * 0.5, 294);

 // Hairline divider
 const lineGrad = g.createLinearGradient(w * 0.26, 0, w * 0.74, 0);
 lineGrad.addColorStop(0, 'rgba(255, 227, 172, 0)');
 lineGrad.addColorStop(0.5, 'rgba(255, 227, 172, 0.45)');
 lineGrad.addColorStop(1, 'rgba(255, 227, 172, 0)');
 g.strokeStyle = lineGrad;
 g.lineWidth = 1.2;
 g.beginPath();
 g.moveTo(w * 0.26, 344);
 g.lineTo(w * 0.74, 344);
 g.stroke();
 star(w * 0.5, 344, 7, 'rgba(255, 227, 172, 0.75)');

 // Quiet CTA pill
 const pillW = 490, pillH = 62, pillX = (w - pillW) * 0.5, pillY = 392;
 rounded(pillX, pillY, pillW, pillH, 31);
 g.fillStyle = 'rgba(255, 255, 255, 0.05)';
 g.fill();
 g.lineWidth = 1.3;
 g.strokeStyle = 'rgba(200, 225, 255, 0.42)';
 g.stroke();

 g.fillStyle = 'rgba(244, 248, 255, 0.92)';
 g.font = '500 24px "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif';
 g.fillText('打响指  ·  捏合  ·  点击  启幕', w * 0.5, pillY + pillH * 0.5 + 1);
}

function curvedPlate() {
 const g = new T.PlaneGeometry(WIDTH, HEIGHT, 24, 1);
 const pos = g.attributes.position;
 for (let i = 0; i < pos.count; i++) {
  const x = pos.getX(i);
  pos.setZ(i, -0.042 * x * x);
 }
 pos.needsUpdate = true;
 return g;
}

const cardVertex = `
 uniform float clock, dissolve, still;
 varying vec2 vUv;
 void main() {
  vUv = uv;
  vec3 p = position;
  float ease = dissolve * dissolve * (3. - 2. * dissolve);
  float drift = still > .5 ? 0. : sin(clock * 1.1) * .010;
  // Gentle serene recession into deep darkness — no violent pop.
  p *= 1. - ease * .035;
  p.y += drift;
  p.z -= ease * .16;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.);
 }`;

const cardFragment = `
 uniform sampler2D map;
 uniform float clock, alpha, dissolve, gain, still;
 uniform vec3 ice, gold;
 varying vec2 vUv;
 void main() {
  vec4 tex = texture2D(map, vUv);
  if (tex.a < .004) discard;
  float ease = dissolve * dissolve * (3. - 2. * dissolve);
  float sweepPos = fract(clock * .16) * 2.6 - .8;
  float sweep = exp(-pow((vUv.x + vUv.y * .18 - sweepPos) * 7., 2.)) * (1. - still) * (1. - ease);
  vec2 ctaDist = (vUv - vec2(.5, .218)) * vec2(3.3, 11.0);
  float ctaGlow = exp(-dot(ctaDist, ctaDist) * .9) * (.55 + .45 * sin(clock * 2.2)) * (1. - ease);
  vec3 col = tex.rgb;
  col += mix(ice, gold, .48) * sweep * .09;
  col += mix(ice, gold, .35) * ctaGlow * .10;
  // Soft cinema fade cleanly into pure black
  float fade = pow(clamp(1. - ease, 0., 1.), 1.65);
  float outAlpha = tex.a * alpha * fade;
  if (outAlpha < .004) discard;
  gl_FragColor = vec4(col * gain * (.45 + .55 * fade), outAlpha);
  #include <colorspace_fragment>
 }`;

export function createPlaque(group) {
 const root = new T.Group();
 root.name = 'Opening plaque';
 root.visible = false;
 root.position.fromArray(PLAQUE_LOCAL);
 root.rotation.x = -0.03;
 group.add(root);

 const canvas = document.createElement('canvas');
 canvas.width = 1024;
 canvas.height = 544;
 const texture = new T.CanvasTexture(canvas);
 texture.colorSpace = T.SRGBColorSpace;
 texture.minFilter = T.LinearMipmapLinearFilter;
 texture.magFilter = T.LinearFilter;

 const colors = PALETTE.map(hex => new T.Color(hex));
 const uniforms = {
  map: {value: texture},
  clock: {value: 0},
  alpha: {value: 0},
  dissolve: {value: 0},
  gain: {value: 1},
  still: {value: 0},
  ice: {value: colors[0]},
  gold: {value: colors[2]}
 };

 const plateMat = new T.ShaderMaterial({
  name: 'Opening plaque glass',
  uniforms,
  vertexShader: cardVertex,
  fragmentShader: cardFragment,
  transparent: true,
  depthWrite: false,
  side: T.DoubleSide,
  toneMapped: false
 });
 plateMat.forceSinglePass = true;
 const plate = new T.Mesh(curvedPlate(), plateMat);
 plate.name = 'Opening plaque card';
 plate.renderOrder = 80;
 plate.frustumCulled = false;
 root.add(plate);

 let key = '', disposed = false;
 const previous = PALETTE.slice();
 return {
  update(state) {
   if (disposed) return;
   const alpha = Math.max(0, Math.min(1, state?.plaqueAlpha ?? 0));
   root.visible = alpha > 0.002;
   if (!root.visible) return;
   const cfg = state.config ?? {};
   const nextKey = `${cfg.title ?? ''}|${cfg.subtitle ?? ''}|${cfg.artist?.name ?? ''}`;
   if (nextKey !== key) {
    key = nextKey;
    paintPlaque(canvas, cfg);
    texture.needsUpdate = true;
   }
   for (let i = 0; i < 3; i++) {
    const hex = cfg.colors?.[i] ?? PALETTE[i];
    if (hex !== previous[i]) {
     colors[i].set(hex);
     previous[i] = hex;
    }
   }
   uniforms.alpha.value = alpha;
   uniforms.dissolve.value = Math.max(0, Math.min(1, state.plaqueDissolve ?? 0));
   uniforms.clock.value = state.reducedMotion ? 0 : (state.standbyClock ?? state.time ?? 0);
   uniforms.still.value = state.reducedMotion ? 1 : 0;
   uniforms.gain.value = state.gain ?? 1;
  },
  dispose() {
   if (disposed) return;
   disposed = true;
   root.removeFromParent();
   plate.geometry.dispose();
   plateMat.dispose();
   texture.dispose();
   root.clear();
  }
 };
}

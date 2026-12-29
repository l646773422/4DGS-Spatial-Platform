import * as T from '../../vendor/three/build/three.module.min.js';

const CANVAS_W = 1280;
const CANVAS_H = 248;
const METRES_H = 0.204;
const TOP_Y = -0.064; // rows[0] bottom is -0.049m; 0.015m clean gap

const GESTURE_ROWS = Object.freeze({
 snap: 0,
 swap: 1,
 move: 2,
 lens: 3,
 palm: 4,
 wave: 5,
 grab: 6,
 ignite: 7,
});
const ROW_COUNT = 8;
const FRAME_COUNT = 20;
const PLAY_FPS = 14;
const ATLAS_URL = new URL('./gesture-sprites.png', import.meta.url).href;

export function buildInteractionItems(view) {
 const cap = view?.interactions;
 if (!cap) return [];
 const items = [];
 if (cap.snap) items.push({ key: 'snap', label: '响指', standbyReady: true });
 if (cap.ignite) items.push({ key: 'ignite', label: '点亮星核', standbyReady: false });
 if (cap.swap) items.push({ key: 'swap', label: '横扫换装', standbyReady: false });
 if (cap.move) items.push({ key: 'move', label: '半拳移转', standbyReady: false });
 if (cap.lens) items.push({ key: 'lens', label: '透视镜', standbyReady: false });
 if (cap.palm) items.push({ key: 'palm', label: '掌上舞者', standbyReady: false });
 if (cap.grab) items.push({ key: 'grab', label: '抓取道具', standbyReady: false });
 return items;
}

function tileMetrics(count) {
 const padX = 16;
 const padY = 14;
 const gap = 12;
 const maxTileW = 286;
 const availW = CANVAS_W - padX * 2 - gap * (count - 1);
 const tileW = Math.min(maxTileW, availW / count);
 const tileH = CANVAS_H - padY * 2;
 const totalInnerW = tileW * count + gap * (count - 1);
 const trayW = Math.min(CANVAS_W - 4, totalInnerW + padX * 2);
 const trayX = (CANVAS_W - trayW) / 2;
 const startX = (CANVAS_W - totalInnerW) / 2;
 return { padY, gap, tileW, tileH, trayW, trayX, startX };
}

// Static frosted-glass tray + short gesture names only (redrawn ONLY when show/standby changes)
function paintStaticBackdrop(c, items, view) {
 c.clearRect(0, 0, CANVAS_W, CANVAS_H);
 if (!items.length) return;
 const { padY, gap, tileW, tileH, trayW, trayX, startX } = tileMetrics(items.length);

 c.save();
 const bg = c.createLinearGradient(0, 0, 0, CANVAS_H);
 bg.addColorStop(0, 'rgba(10, 20, 33, 0.88)');
 bg.addColorStop(1, 'rgba(13, 25, 40, 0.92)');
 c.fillStyle = bg;
 c.beginPath();
 c.roundRect(trayX, 2, trayW, CANVAS_H - 4, 30);
 c.fill();
 c.strokeStyle = 'rgba(226, 240, 255, 0.40)';
 c.lineWidth = 2;
 c.stroke();

 const sheen = c.createLinearGradient(trayX + 36, 0, trayX + trayW - 36, 0);
 sheen.addColorStop(0, 'rgba(255,255,255,0)');
 sheen.addColorStop(0.5, 'rgba(255,255,255,0.28)');
 sheen.addColorStop(1, 'rgba(255,255,255,0)');
 c.fillStyle = sheen;
 c.fillRect(trayX + 36, 3, trayW - 72, 2);

 for (let i = 0; i < items.length; i++) {
  const item = items[i];
  const x = startX + i * (tileW + gap);
  const y = padY;
  const dimmed = !!(view.standby && !item.standbyReady);
  const highlight = !!(view.standby && item.standbyReady);

  c.save();
  if (dimmed) c.globalAlpha = 0.52;

  c.fillStyle = highlight ? 'rgba(245, 185, 76, 0.14)' : 'rgba(255, 255, 255, 0.055)';
  c.strokeStyle = highlight ? 'rgba(251, 191, 36, 0.78)' : 'rgba(226, 240, 255, 0.16)';
  c.lineWidth = highlight ? 2.2 : 1.5;
  c.beginPath();
  c.roundRect(x, y, tileW, tileH, 22);
  c.fill();
  c.stroke();

  c.textAlign = 'center';
  c.textBaseline = 'middle';
  c.fillStyle = highlight ? '#fef3c7' : '#f1f5f9';
  c.font = '700 24px "Microsoft YaHei","Noto Sans CJK SC",sans-serif';
  c.fillText(item.label, x + tileW / 2, y + tileH - 22, tileW - 18);
  c.restore();
 }
 c.restore();
}

const MAX_CARDS = 8;

function createSpriteGeometry() {
 const positions = new Float32Array(MAX_CARDS * 4 * 3);
 const uvs = new Float32Array(MAX_CARDS * 4 * 2);
 const rowsAttr = new Float32Array(MAX_CARDS * 4);
 const phaseAttr = new Float32Array(MAX_CARDS * 4);
 const alphaAttr = new Float32Array(MAX_CARDS * 4);
 const indices = new Uint16Array(MAX_CARDS * 6);
 for (let i = 0; i < MAX_CARDS; i++) {
  const v = i * 4;
  uvs.set([0, 0, 1, 0, 1, 1, 0, 1], v * 2);
  indices.set([v, v + 1, v + 2, v, v + 2, v + 3], i * 6);
 }
 const geo = new T.BufferGeometry();
 geo.setAttribute('position', new T.BufferAttribute(positions, 3));
 geo.setAttribute('uv', new T.BufferAttribute(uvs, 2));
 geo.setAttribute('aRow', new T.BufferAttribute(rowsAttr, 1));
 geo.setAttribute('aPhase', new T.BufferAttribute(phaseAttr, 1));
 geo.setAttribute('aAlpha', new T.BufferAttribute(alphaAttr, 1));
 geo.setIndex(new T.BufferAttribute(indices, 1));
 geo.setDrawRange(0, 0);
 return geo;
}

function updateSpriteGeometry(geo, items, view, width) {
 const count = Math.min(MAX_CARDS, items.length);
 const { padY, gap, tileW, tileH, startX } = tileMetrics(count || 1);
 const pxToX = px => (px / CANVAS_W - 0.5) * width;
 const pxToY = py => (0.5 - py / CANVAS_H) * METRES_H;

 const pos = geo.attributes.position;
 const rowA = geo.attributes.aRow;
 const phA = geo.attributes.aPhase;
 const alA = geo.attributes.aAlpha;

 const stageH = tileH - 46;
 const spritePx = Math.min(tileW - 12, stageH + 8);

 for (let i = 0; i < count; i++) {
  const item = items[i];
  const cx = startX + i * (tileW + gap) + tileW / 2;
  const cy = padY + stageH * 0.5 + 2;
  const x0 = pxToX(cx - spritePx / 2);
  const x1 = pxToX(cx + spritePx / 2);
  const y0 = pxToY(cy + spritePx / 2);
  const y1 = pxToY(cy - spritePx / 2);
  const z = 0.0012;

  const v = i * 4;
  pos.array.set([x0, y0, z, x1, y0, z, x1, y1, z, x0, y1, z], v * 3);

  const row = GESTURE_ROWS[item.key] ?? 0;
  const phase = (i * 0.17) % 1;
  const a = view.standby && !item.standbyReady ? 0.52 : 1.0;
  for (let k = 0; k < 4; k++) {
   rowA.array[v + k] = row;
   phA.array[v + k] = phase;
   alA.array[v + k] = a;
  }
 }
 pos.needsUpdate = true;
 rowA.needsUpdate = true;
 phA.needsUpdate = true;
 alA.needsUpdate = true;
 geo.setDrawRange(0, count * 6);
}

const SPRITE_VERT = `
 attribute float aRow;
 attribute float aPhase;
 attribute float aAlpha;
 varying vec2 vUv;
 varying float vRow;
 varying float vPhase;
 varying float vAlpha;
 void main() {
  vUv = uv;
  vRow = aRow;
  vPhase = aPhase;
  vAlpha = aAlpha;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
 }
`;

const SPRITE_FRAG = `
 uniform sampler2D uAtlas;
 uniform float uTime;
 uniform float uOpacity;
 uniform float uFrames;
 uniform float uRows;
 uniform float uFps;
 varying vec2 vUv;
 varying float vRow;
 varying float vPhase;
 varying float vAlpha;
 void main() {
  float frame = floor(mod(uTime * uFps + vPhase * uFrames, uFrames));
  // Clamp UV slightly inward from cell edges to prevent bilinear bleed between adjacent frames
  vec2 cellUv = clamp(vUv, vec2(0.006), vec2(0.994));
  float u = (frame + cellUv.x) / uFrames;
  // flipY=true: row 0 sits at top of texture (v in [1 - 1/uRows, 1])
  float v = 1.0 - (vRow + 1.0 - cellUv.y) / uRows;
  vec4 tex = texture2D(uAtlas, vec2(u, v));
  gl_FragColor = vec4(tex.rgb, tex.a * vAlpha * uOpacity);
  #include <colorspace_fragment>
 }
`;

export function createDockGuide(parent, width) {
 const root = new T.Group();
 root.name = 'Premiere dock interactions';
 root.position.y = TOP_Y - METRES_H / 2;
 root.visible = false;
 parent.add(root);

 // 1. Static frosted-glass tray & short labels (0 per-frame redraws)
 const canvas = document.createElement('canvas');
 canvas.width = CANVAS_W;
 canvas.height = CANVAS_H;
 const ctx = canvas.getContext('2d');
 const bgMap = new T.CanvasTexture(canvas);
 bgMap.colorSpace = T.SRGBColorSpace;
 bgMap.minFilter = T.LinearMipmapLinearFilter;
 bgMap.magFilter = T.LinearFilter;
 bgMap.anisotropy = 4;

 const bgMat = new T.MeshBasicMaterial({
  map: bgMap,
  transparent: true,
  depthWrite: false,
  toneMapped: false,
 });
 const bgMesh = new T.Mesh(new T.PlaneGeometry(width, METRES_H), bgMat);
 bgMesh.name = 'Premiere dock guide backdrop';
 bgMesh.renderOrder = 991;
 root.add(bgMesh);

 // 2. Pre-baked GPU sprite-sheet playback (0 CPU cost, 0 texture uploads per frame)
 const atlas = new T.TextureLoader().load(ATLAS_URL);
 atlas.colorSpace = T.SRGBColorSpace;
 atlas.generateMipmaps = false;
 atlas.minFilter = T.LinearFilter;
 atlas.magFilter = T.LinearFilter;
 atlas.wrapS = T.ClampToEdgeWrapping;
 atlas.wrapT = T.ClampToEdgeWrapping;

 const spriteUniforms = {
  uAtlas: { value: atlas },
  uTime: { value: 0 },
  uOpacity: { value: 1 },
  uFrames: { value: FRAME_COUNT },
  uRows: { value: ROW_COUNT },
  uFps: { value: PLAY_FPS },
 };
 const spriteMat = new T.ShaderMaterial({
  uniforms: spriteUniforms,
  vertexShader: SPRITE_VERT,
  fragmentShader: SPRITE_FRAG,
  transparent: true,
  depthWrite: false,
  toneMapped: false,
 });
 const spriteMesh = new T.Mesh(createSpriteGeometry(), spriteMat);
 spriteMesh.name = 'Premiere dock gesture sprites';
 spriteMesh.renderOrder = 992;
 spriteMesh.frustumCulled = false;
 root.add(spriteMesh);

 let lastKey = null;
 return (view, blend, nowMs) => {
  const items = buildInteractionItems(view);
  root.visible = items.length > 0 && view.opacity > 0;
  if (!root.visible) return;

  const opacity = view.opacity * (blend === 'additive' ? 0.78 : 1);
  bgMat.opacity = opacity;
  spriteUniforms.uOpacity.value = opacity;
  const t = Number.isFinite(nowMs) ? nowMs : performance.now();
  spriteUniforms.uTime.value = t / 1000;

  const key = `${view.standby ? 1 : 0}|${items.map(it => it.key).join(',')}`;
  if (key === lastKey) return;
  lastKey = key;

  paintStaticBackdrop(ctx, items, view);
  bgMap.needsUpdate = true;
  updateSpriteGeometry(spriteMesh.geometry, items, view, width);
 };
}

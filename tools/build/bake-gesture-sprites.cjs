'use strict';
/**
 * Bake pre-rendered dynamic 3D hand-gesture animations using the REAL rigged WebXR
 * hand meshes (ar/vendor/hands/left.glb & right.glb) and XRVirtualHands WebGL2 PBR shader:
 *  1) ar/xr/premiere/gesture-sprites.png  (3200x1280 = 20 frames x 8 gestures @ 160x160, 2x MSAA)
 *     Played on PICO via zero-CPU GPU ShaderMaterial UV frame-stepping.
 *  2) dist/gesture-gifs/<gesture>.gif     (palette-optimized animated GIF previews via ffmpeg)
 */
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.resolve(__dirname, '../..');
const PW_PATH = process.env.PLAYWRIGHT_MODULE || path.join(ROOT, 'dist/object-deps/playwright/package');
const { chromium } = require(PW_PATH);

const GESTURES = ['snap', 'swap', 'move', 'lens', 'palm', 'wave', 'grab', 'ignite'];
const FRAMES = 20;
const CELL = 160;
const FPS = 14;
const OUT_ATLAS = path.join(ROOT, 'ar/xr/premiere/gesture-sprites.png');
const OUT_GIFS = path.join(ROOT, 'dist/gesture-gifs');
const FFMPEG = fs.existsSync('D:/Projects/i3DV/ffmpeg.exe') ? 'D:/Projects/i3DV/ffmpeg.exe' : 'ffmpeg';

async function browserBake3DHands({ gestures, frames, cell }) {
 const { XRVirtualHands, loadHandProfile } = await import('/ar/xr/objects/virtual-hand.js');
 const { XR_HAND_JOINTS } = await import('/ar/spatial/hand-joints.js');
 const T = await import('/ar/vendor/three/build/three.module.min.js');

 const clamp01 = x => Math.max(0, Math.min(1, x));
 const ease = x => { const t = clamp01(x); return t * t * (3 - 2 * t); };

 // Parent hierarchy matching XR_HAND_JOINTS (0..24)
 const PARENT = [
  -1,            // 0 wrist
  0, 1, 2, 3,    // 1..4 thumb
  0, 5, 6, 7, 8, // 5..9 index
  0, 10, 11, 12, 13, // 10..14 middle
  0, 15, 16, 17, 18, // 15..19 ring
  0, 20, 21, 22, 23, // 20..24 pinky
 ];

 // Load rest bind matrices from left.glb and right.glb so we can compute exact local FK bones
 const profiles = {
  left: await loadHandProfile('left'),
  right: await loadHandProfile('right'),
 };

 function extractRestRig(profile) {
  // bindWorld[jointIdx] = inv(inverseBindMatrix for jointIdx)
  const bindWorld = new Array(25);
  for (let i = 0; i < profile.jointOrder.length; i++) {
   const j = profile.jointOrder[i];
   const ibm = new T.Matrix4().fromArray(profile.inverseBindings[i]);
   bindWorld[j] = ibm.clone().invert();
  }
  // Compute rest local matrix for each joint relative to its parent
  const restLocal = new Array(25);
  for (let j = 0; j < 25; j++) {
   const p = PARENT[j];
   if (p < 0) {
    restLocal[j] = new T.Matrix4(); // identity; wrist is placed by canonical root
   } else {
    restLocal[j] = bindWorld[p].clone().invert().multiply(bindWorld[j]);
   }
  }
  return { restLocal };
 }

 const rigs = {
  left: extractRestRig(profiles.left),
  right: extractRestRig(profiles.right),
 };

 // Canonical hand basis: maps wrist-local (-Z=fingers, -Y=palm, +X=pinky[R]/thumb[L])
 // into (+Y=fingers up, +Z=palm facing viewer, -X=pinky[R]/thumb[L]).
 // Columns: X_w -> (-1,0,0), Y_w -> (0,0,-1), Z_w -> (0,-1,0)
 const CANON = new T.Matrix4().set(
  -1,  0,  0, 0,
   0,  0, -1, 0,
   0, -1,  0, 0,
   0,  0,  0, 1
 );

 // Build 25 WebXR joint world matrices for one hand using anatomical FK.
 // pose = {
 //   pos: [x,y,z], rot: [rx,ry,rz] (XYZ Euler in world space, where canonical hand has palm=+Z, fingers=+Y),
 //   thumb: [cmcCurl, cmcOppose, mcpCurl, ipCurl, cmcSpread],
 //   index: [mcpCurl, pipCurl, dipCurl, spread],
 //   middle: [...], ring: [...], pinky: [...]
 // }
 function poseHand(side, pose) {
  const { restLocal } = rigs[side];
  const world = new Array(25);
  const s = side === 'right' ? 1 : -1;

  // Root transform in world space
  const rootM = new T.Matrix4();
  const qRoot = new T.Quaternion().setFromEuler(new T.Euler(pose.rot[0], pose.rot[1], pose.rot[2], 'YXZ'));
  rootM.compose(
   new T.Vector3(pose.pos[0], pose.pos[1], pose.pos[2]),
   qRoot,
   new T.Vector3(1, 1, 1)
  );
  // Shift slightly so palm center (approx -0.075m along wrist -Z -> +0.075m along canonical +Y) is near origin
  const centerShift = new T.Matrix4().makeTranslation(0, -0.078, 0);
  world[0] = rootM.clone().multiply(centerShift).multiply(CANON);

  const fMap = {
   index: [6, 7, 8],
   middle: [11, 12, 13],
   ring: [16, 17, 18],
   pinky: [21, 22, 23],
  };

  // Pre-build per-joint local delta rotations
  const deltas = new Array(25).fill(null);

  // Thumb joints: 1=metacarpal, 2=proximal, 3=distal
  const th = pose.thumb || [0, 0, 0, 0, 0];
  // Local X negative curls toward palm; local Y spreads; local Z rolls thumb into opposition
  deltas[1] = new T.Quaternion().setFromEuler(new T.Euler(-th[0], s * (th[4] || 0), s * (th[1] || 0), 'XYZ'));
  deltas[2] = new T.Quaternion().setFromEuler(new T.Euler(-(th[2] || 0), 0, 0, 'XYZ'));
  deltas[3] = new T.Quaternion().setFromEuler(new T.Euler(-(th[3] || 0), 0, 0, 'XYZ'));

  for (const [name, ids] of Object.entries(fMap)) {
   const cfg = pose[name] || [0, 0, 0, 0];
   // Negative local X curls finger inward toward palm on both left and right GLBs!
   deltas[ids[0]] = new T.Quaternion().setFromEuler(new T.Euler(-(cfg[0] || 0), s * (cfg[3] || 0), 0, 'XYZ'));
   deltas[ids[1]] = new T.Quaternion().setFromEuler(new T.Euler(-(cfg[1] || 0), 0, 0, 'XYZ'));
   deltas[ids[2]] = new T.Quaternion().setFromEuler(new T.Euler(-(cfg[2] || 0), 0, 0, 'XYZ'));
  }

  const tmp = new T.Matrix4();
  for (let j = 1; j < 25; j++) {
   const local = restLocal[j].clone();
   if (deltas[j]) {
    tmp.makeRotationFromQuaternion(deltas[j]);
    local.multiply(tmp);
   }
   world[j] = world[PARENT[j]].clone().multiply(local);
  }
  return world.map(m => new Float32Array(m.elements));
 }

 // Setup offscreen WebGL2 renderer for XRVirtualHands (2x supersampled: 320x320)
 const hiSize = cell * 2;
 const glCanvas = document.createElement('canvas');
 glCanvas.width = hiSize;
 glCanvas.height = hiSize;
 const gl = glCanvas.getContext('webgl2', { alpha: true, antialias: true, premultipliedAlpha: false, preserveDrawingBuffer: true });
 const hands = new XRVirtualHands(gl);
 // Frosted pearl crystal with bright studio key/sky lighting so 3D hands pop cleanly on dark glass!
 hands.setSkin('frosted');
 hands.setEnvironment({ id: 'snow-sunrise', reveal: 0.45 });
 await hands.load();
 hands.status = 'ready';
 hands.keyDir.set([-0.32, 0.78, 0.68]);
 hands.keyColor.set([1.65, 1.72, 1.82]);
 hands.skyColor.set([1.05, 1.15, 1.28]);
 hands.groundColor.set([0.58, 0.66, 0.78]);

 // Studio camera looking at origin from +Z slightly above
 const cam = new T.PerspectiveCamera(34, 1, 0.05, 5);
 cam.position.set(0, 0.03, 0.44);
 cam.lookAt(0, 0, 0);
 cam.updateMatrixWorld();
 cam.updateProjectionMatrix();

 const viewObj = {
  projection: new Float32Array(cam.projectionMatrix.elements),
  viewMatrix: new Float32Array(cam.matrixWorldInverse.elements),
  matrix: new Float32Array(cam.matrixWorld.elements),
 };

 // Project 3D world point -> 2D overlay pixel coordinates on hiSize x hiSize canvas
 function project3D(pt) {
  const v = new T.Vector3(pt[0], pt[1], pt[2]).project(cam);
  return [(v.x * 0.5 + 0.5) * hiSize, (0.5 - v.y * 0.5) * hiSize];
 }

 function renderHands3D(handEntries, camPos = [0, 0.03, 0.44], lookAt = [0, 0, 0]) {
  cam.position.set(camPos[0], camPos[1], camPos[2]);
  cam.lookAt(lookAt[0], lookAt[1], lookAt[2]);
  cam.updateMatrixWorld();
  viewObj.viewMatrix.set(cam.matrixWorldInverse.elements);
  viewObj.matrix.set(cam.matrixWorld.elements);

  gl.viewport(0, 0, hiSize, hiSize);
  gl.clearColor(0, 0, 0, 0);
  gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
  hands.prepare(true, handEntries);
  hands.draw(viewObj, false);
 }

 // Clean 2D graphic effects composited cleanly behind/over the real 3D rendered hands
 function drawArrow(c, x1, y1, cx, cy, x2, y2, color, lw = 6, alpha = 1) {
  c.save();
  c.globalAlpha *= alpha;
  c.strokeStyle = color;
  c.lineWidth = lw;
  c.lineCap = 'round';
  c.lineJoin = 'round';
  c.beginPath(); c.moveTo(x1, y1); c.quadraticCurveTo(cx, cy, x2, y2); c.stroke();
  const ang = Math.atan2(y2 - cy, x2 - cx);
  const head = 17;
  c.beginPath();
  c.moveTo(x2, y2); c.lineTo(x2 - head * Math.cos(ang - 0.52), y2 - head * Math.sin(ang - 0.52));
  c.moveTo(x2, y2); c.lineTo(x2 - head * Math.cos(ang + 0.52), y2 - head * Math.sin(ang + 0.52));
  c.stroke();
  c.restore();
 }

 function drawMiniDancer(c, x, y, scale, rotT, alpha = 1) {
  c.save();
  c.globalAlpha *= alpha;
  c.translate(x, y);
  c.scale(scale, scale);
  const spinW = Math.max(0.42, Math.abs(Math.cos(rotT * 1.15)));
  const g = c.createRadialGradient(0, 14, 2, 0, 14, 34);
  g.addColorStop(0, 'rgba(56, 189, 248, 0.55)');
  g.addColorStop(1, 'rgba(56, 189, 248, 0)');
  c.fillStyle = g;
  c.beginPath(); c.ellipse(0, 18, 32, 10, 0, 0, Math.PI * 2); c.fill();

  c.strokeStyle = '#e0f2fe';
  c.fillStyle = 'rgba(56, 189, 248, 0.48)';
  c.lineWidth = 3.2; c.lineCap = 'round';
  c.beginPath(); c.arc(0, -24, 7.5, 0, Math.PI * 2); c.fill(); c.stroke();
  c.beginPath();
  c.moveTo(0, -15);
  c.quadraticCurveTo(13 * spinW + rotT * 5, 2, 17 * spinW, 18);
  c.lineTo(-17 * spinW, 18);
  c.quadraticCurveTo(-13 * spinW + rotT * 5, 2, 0, -15);
  c.closePath(); c.fill(); c.stroke();
  c.beginPath();
  c.moveTo(-20 * spinW, -12 + rotT * 6);
  c.quadraticCurveTo(0, -21, 20 * spinW, -12 - rotT * 6);
  c.stroke();
  c.restore();
 }

 // Solve exact anatomical thumb+middle angles on right.glb so thumb pad & middle pad physically press together!
 const snapBaseRot = [0.06, -0.78, -0.06];
 const snapBasePos = [0.004, -0.014, 0];
 function evalSnapContact(th, mid) {
  const jm = poseHand('right', {
   pos: snapBasePos,
   rot: snapBaseRot,
   thumb: th,
   index: [0.14, 0.16, 0.08, -0.14],
   middle: mid,
   ring: [1.22, 1.38, 0.74, 0.04],
   pinky: [1.30, 1.42, 0.76, 0.08],
  });
  const lerp3 = (a, b, t) => [a[12] + (b[12] - a[12]) * t, a[13] + (b[13] - a[13]) * t, a[14] + (b[14] - a[14]) * t];
  const tPad = lerp3(jm[3], jm[4], 0.72);
  const mPad = lerp3(jm[13], jm[14], 0.78);
  const d = Math.hypot(tPad[0] - mPad[0], tPad[1] - mPad[1], tPad[2] - mPad[2]);
  return { d, tPad, mPad, jm };
 }
 // Natural bounds for thumb [cmcCurl, cmcOppose, mcpCurl, ipCurl, cmcSpread] and middle [mcp, pip, dip, spread]
 const snapContactTh = [0.42, 0.68, 0.28, 0.18, -0.25];
 const snapContactMid = [0.68, 0.78, 0.32, 0.0];
 const thLo = [0.0, -0.2, 0.0, 0.0, -0.95], thHi = [1.15, 1.45, 0.85, 0.75, 0.45];
 const midLo = [0.25, 0.25, 0.08, -0.22], midHi = [1.15, 1.25, 0.75, 0.22];
 for (let step of [0.18, 0.07, 0.025, 0.008]) {
  for (let pass = 0; pass < 4; pass++) {
   for (let i = 0; i < 5; i++) {
    let bestV = snapContactTh[i], bestD = evalSnapContact(snapContactTh, snapContactMid).d;
    for (const dir of [-1, 1]) {
     const v = Math.max(thLo[i], Math.min(thHi[i], snapContactTh[i] + dir * step));
     snapContactTh[i] = v;
     const d = evalSnapContact(snapContactTh, snapContactMid).d;
     if (d < bestD) { bestD = d; bestV = v; }
     snapContactTh[i] = bestV;
    }
   }
   for (let i = 0; i < 4; i++) {
    let bestV = snapContactMid[i], bestD = evalSnapContact(snapContactTh, snapContactMid).d;
    for (const dir of [-1, 1]) {
     const v = Math.max(midLo[i], Math.min(midHi[i], snapContactMid[i] + dir * step));
     snapContactMid[i] = v;
     const d = evalSnapContact(snapContactTh, snapContactMid).d;
     if (d < bestD) { bestD = d; bestV = v; }
     snapContactMid[i] = bestV;
    }
   }
  }
 }
 const contactCheck = evalSnapContact(snapContactTh, snapContactMid);
 const snapContactPoint = [
  (contactCheck.tPad[0] + contactCheck.mPad[0]) * 0.5,
  (contactCheck.tPad[1] + contactCheck.mPad[1]) * 0.5,
  (contactCheck.tPad[2] + contactCheck.mPad[2]) * 0.5,
 ];
 const snapContactMm = +(contactCheck.d * 1000).toFixed(2);
 // Approach pose (open slightly before pressing) & post-snap pose (middle slams down to palm, thumb flicks out-up)
 const snapOpenTh = [snapContactTh[0] * 0.55, snapContactTh[1] * 0.75, snapContactTh[2] * 0.4, snapContactTh[3] * 0.4, snapContactTh[4] + 0.22];
 const snapOpenMid = [snapContactMid[0] * 0.45, snapContactMid[1] * 0.45, snapContactMid[2] * 0.4, 0];
 const snapAfterTh = [snapContactTh[0] * 0.45, snapContactTh[1] * 0.50, 0.05, 0.04, snapContactTh[4] + 0.34];
 const snapAfterMid = [1.45, 1.55, 0.95, 0.04];

 // Solve exact symmetrical 3D two-hand HOLLOW CYLINDER / TELESCOPE TUBE pose:
 // palms facing inward, all 4 stacked fingers forming a HIGH wide semicircular arch across the top,
 // both thumbs forming a LOW semicircular arch across the bottom (~85-95mm wide open circular barrel!).
 const lensRotL = [0.06, 1.56, -0.04];
 const lensRotR = [0.06, -1.56, 0.04];
 const lensFingerArch = [0.22, 0.45, 0.38, 0.0];
 function evalLensCylinder(hx, th) {
  const f = {
   thumb: th,
   index: lensFingerArch,
   middle: [0.22, 0.45, 0.38, 0.0],
   ring: [0.24, 0.47, 0.40, 0.0],
   pinky: [0.26, 0.49, 0.40, 0.0],
  };
  const jmL = poseHand('left', { pos: [-hx, -0.024, 0], rot: lensRotL, ...f });
  const jmR = poseHand('right', { pos: [hx, -0.024, 0], rot: lensRotR, ...f });
  const dist3 = (a, b) => Math.hypot(a[12] - b[12], a[13] - b[13], a[14] - b[14]);
  const topGap = dist3(jmL[9], jmR[9]);   // index tips meet at top-center of cylinder
  const botGap = dist3(jmL[4], jmR[4]);   // thumb tips meet at bottom-center of cylinder
  const topMid = [(jmL[9][12] + jmR[9][12]) * 0.5, (jmL[9][13] + jmR[9][13]) * 0.5, (jmL[9][14] + jmR[9][14]) * 0.5];
  const botMid = [(jmL[4][12] + jmR[4][12]) * 0.5, (jmL[4][13] + jmR[4][13]) * 0.5, (jmL[4][14] + jmR[4][14]) * 0.5];
  const center = [(topMid[0] + botMid[0]) * 0.5, (topMid[1] + botMid[1]) * 0.5, (topMid[2] + botMid[2]) * 0.5];
  const radius = Math.abs(topMid[1] - botMid[1]) * 0.5;
  return { topGap, botGap, topMid, botMid, center, radius, jmL, jmR };
 }
 // Pick hx so left & right index tips kiss cleanly at top-center of the wide cylinder
 let lensHx = 0.072;
 for (const step of [0.015, 0.005, 0.0015]) {
  for (let pass = 0; pass < 4; pass++) {
   let best = lensHx, bestG = evalLensCylinder(lensHx, [0.0, 0.0, 0.1, 0.1, 0.0]).topGap;
   for (const dir of [-1, 1]) {
    const v = Math.max(0.045, Math.min(0.115, lensHx + dir * step));
    const g = evalLensCylinder(v, [0.0, 0.0, 0.1, 0.1, 0.0]).topGap;
    if (g < bestG) { bestG = g; best = v; }
   }
   lensHx = best;
  }
 }
 // Tune thumb pose so thumb tips kiss at bottom-center while keeping a WIDE open circular barrel (~88mm tall!)
 const lensTh = [-0.20, 0.10, 0.15, 0.15, 0.30];
 const lThLo = [-0.75, -0.75, -0.15, -0.15, -0.75], lThHi = [0.65, 0.75, 0.65, 0.60, 0.85];
 for (const step of [0.16, 0.06, 0.02, 0.006]) {
  for (let pass = 0; pass < 4; pass++) {
   for (let i = 0; i < 5; i++) {
    let bestV = lensTh[i];
    const score = () => {
     const r = evalLensCylinder(lensHx, lensTh);
     // Strongly enforce a wide ~46mm radius (92mm diameter) hollow round cylinder!
     return r.botGap * 1.5 + Math.abs(r.radius - 0.046) * 2.5;
    };
    let bestS = score();
    for (const dir of [-1, 1]) {
     const v = Math.max(lThLo[i], Math.min(lThHi[i], lensTh[i] + dir * step));
     lensTh[i] = v;
     const s = score();
     if (s < bestS) { bestS = s; bestV = v; }
     lensTh[i] = bestV;
    }
   }
  }
 }
 const lensCheck = evalLensCylinder(lensHx, lensTh);
 const lensDiag = {
  hxMm: +(lensHx * 1000).toFixed(1),
  topGapMm: +(lensCheck.topGap * 1000).toFixed(2),
  botGapMm: +(lensCheck.botGap * 1000).toFixed(2),
  radiusMm: +(lensCheck.radius * 1000).toFixed(1),
 };

 // Render one gesture frame: returns composited hiSize x hiSize canvas
 const comp = document.createElement('canvas');
 comp.width = hiSize;
 comp.height = hiSize;
 const cc = comp.getContext('2d');

 function renderGestureFrame(key, p) {
  cc.clearRect(0, 0, hiSize, hiSize);

  if (key === 'snap') {
   // Real 3D right hand: approach (0..0.18) -> pressed pad-to-pad contact (0.18..0.46) -> sharp snap into palm (0.46..0.60) -> hold/reset
   const mixArr = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);
   let th, mid, rotY = snapBaseRot[1];
   if (p < 0.18) {
    const t = ease(p / 0.18);
    th = mixArr(snapOpenTh, snapContactTh, t);
    mid = mixArr(snapOpenMid, snapContactMid, t);
   } else if (p < 0.46) {
    // Firm physical pad-to-pad contact (subtle pressure build)
    th = snapContactTh;
    mid = snapContactMid;
   } else if (p < 0.62) {
    const t = ease((p - 0.46) / 0.16);
    th = mixArr(snapContactTh, snapAfterTh, t);
    mid = mixArr(snapContactMid, snapAfterMid, t);
    rotY = snapBaseRot[1] + t * 0.14;
   } else if (p < 0.88) {
    th = snapAfterTh;
    mid = snapAfterMid;
    rotY = snapBaseRot[1] + 0.14;
   } else {
    const t = ease((p - 0.88) / 0.12);
    th = mixArr(snapAfterTh, snapOpenTh, t);
    mid = mixArr(snapAfterMid, snapOpenMid, t);
    rotY = snapBaseRot[1] + (1 - t) * 0.14;
   }
   const burst = p >= 0.46 && p < 0.90 ? (p - 0.46) / 0.44 : 0;

   const jm = poseHand('right', {
    pos: snapBasePos,
    rot: [snapBaseRot[0], rotY, snapBaseRot[2]],
    thumb: th,
    index: [0.14, 0.16, 0.08, -0.14],
    middle: mid,
    ring: [1.22, 1.38, 0.74, 0.04],
    pinky: [1.30, 1.42, 0.76, 0.08],
   });
   renderHands3D([{ kind: 'hand', handedness: 'right', jointMatrices: jm }], [0, 0.02, 0.34], [0, 0.012, 0]);
   cc.drawImage(glCanvas, 0, 0);

   // Glow & snap burst anchored at the exact 3D thumb-middle contact point!
   const [sx, sy] = project3D(snapContactPoint);
   if (p >= 0.18 && p < 0.47) {
    const g = 0.5 + 0.5 * Math.sin(p * 32);
    const rg = cc.createRadialGradient(sx, sy, 2, sx, sy, 26);
    rg.addColorStop(0, `rgba(254, 240, 138, ${0.85 * (0.55 + 0.45 * g)})`);
    rg.addColorStop(1, 'rgba(251, 191, 36, 0)');
    cc.fillStyle = rg;
    cc.beginPath(); cc.arc(sx, sy, 26, 0, Math.PI * 2); cc.fill();
   }
   if (burst > 0) {
    const a = 1 - burst;
    cc.save();
    cc.strokeStyle = `rgba(253, 224, 71, ${a})`;
    cc.lineWidth = 5;
    cc.beginPath(); cc.arc(sx, sy, 12 + burst * 54, 0, Math.PI * 2); cc.stroke();
    cc.strokeStyle = `rgba(255, 251, 214, ${a})`;
    cc.lineWidth = 5.5; cc.lineCap = 'round';
    for (let i = 0; i < 8; i++) {
     const ang = i * (Math.PI / 4) + 0.2;
     cc.beginPath();
     cc.moveTo(sx + Math.cos(ang) * (16 + burst * 20), sy + Math.sin(ang) * (16 + burst * 20));
     cc.lineTo(sx + Math.cos(ang) * (36 + burst * 46), sy + Math.sin(ang) * (36 + burst * 46));
     cc.stroke();
    }
    cc.restore();
   }
  } else if (key === 'swap') {
   // Real 3D flat open palm sweeping swiftly horizontally left <-> right (slap-swipe)
   let dir = 1, sweep = 0;
   if (p < 0.5) { dir = 1; sweep = ease((p - 0.06) / 0.36); }
   else { dir = -1; sweep = 1 - ease((p - 0.56) / 0.36); }
   const hx = -0.068 + sweep * 0.136;
   const glow = Math.sin(sweep * Math.PI);
   const tiltZ = -dir * glow * 0.28;
   const yawY = -0.42 + dir * glow * 0.26;

   // Back motion arrows & sweeping wind streaks
   drawArrow(cc, 54, 74, 160, 52, 266, 74, '#38bdf8', 5.5, p < 0.5 ? 0.95 : 0.32);
   drawArrow(cc, 266, 254, 160, 274, 54, 254, '#fbbf24', 5.5, p >= 0.5 ? 0.95 : 0.32);
   if (glow > 0.06) {
    const [px, py] = project3D([hx, 0, 0]);
    cc.save();
    cc.strokeStyle = p < 0.5 ? '#38bdf8' : '#fbbf24';
    cc.lineCap = 'round';
    for (let i = -1; i <= 1; i++) {
     cc.globalAlpha = glow * (0.9 - Math.abs(i) * 0.22);
     cc.lineWidth = 7.5 - Math.abs(i) * 1.4;
     const sy = py + i * 28;
     cc.beginPath(); cc.moveTo(px - dir * 32, sy); cc.lineTo(px - dir * (105 + glow * 34), sy); cc.stroke();
    }
    cc.restore();
   }

   const jm = poseHand('right', {
    pos: [hx, -0.008, 0],
    rot: [0.08, yawY, tiltZ],
    thumb: [0.06, 0.05, 0.05, 0.04, -0.06],
    index: [0.06, 0.08, 0.05, -0.03],
    middle: [0.06, 0.08, 0.05, 0.0],
    ring: [0.08, 0.09, 0.06, 0.03],
    pinky: [0.10, 0.10, 0.06, 0.06],
   });
   renderHands3D([{ kind: 'hand', handedness: 'right', jointMatrices: jm }], [0, 0.02, 0.44], [0, 0, 0]);
   cc.drawImage(glCanvas, 0, 0);
  } else if (key === 'move') {
   // Real 3D right hand PALM-UP HALF-CLENCHED CLAW ("半捏拳") underneath!
   // Matches detectClawPose(): palm facing UP, 4 fingers curled ~65 deg inward, thumb abducted OUT!
   // Phase 0..0.5: slide left <-> right (平移)
   // Phase 0.5..1.0: twist wrist left <-> right (旋转)
   const isSlide = p < 0.5;
   const slideT = isSlide ? Math.sin((p / 0.5) * Math.PI * 2) : 0;
   const rotT = !isSlide ? Math.sin(((p - 0.5) / 0.5) * Math.PI * 2) : 0;
   const hx = slideT * 0.058;
   const yawY = rotT * 0.62;

   // Back: motion arrows + floating dancer hologram above the cupped half-fist!
   const [cx, cy] = project3D([hx, -0.045, 0]);
   if (isSlide) {
    drawArrow(cc, 128, 168, 86, 168, 44, 168, '#7dd3fc', 5.5, slideT < 0 ? 1.0 : 0.40);
    drawArrow(cc, 192, 168, 234, 168, 276, 168, '#7dd3fc', 5.5, slideT >= 0 ? 1.0 : 0.40);
   } else {
    drawArrow(cc, 60, 178, 160, 148, 260, 178, '#fcd34d', 5.5, rotT >= 0 ? 1.0 : 0.40);
    drawArrow(cc, 260, 276, 160, 304, 60, 276, '#fcd34d', 5.5, rotT < 0 ? 1.0 : 0.40);
   }

   // Telekinesis glow pool + dancer silhouette floating right above the 3D palm-up claw
   drawMiniDancer(cc, cx, 84, 1.45, rotT, 0.96);

   // Real 3D right hand PALM-UP HALF-CLENCHED CLAW ("半捏拳") viewed from 3/4 side-front so curl & palm-up are unmistakable!
   const jm = poseHand('right', {
    pos: [hx, -0.065, 0.015],
    rot: [-1.46, yawY - 0.32, 0.04],
    // Thumb clearly ABDUCTED outward away from fingers (NOT pinching!)
    thumb: [0.14, 0.08, 0.22, 0.16, 0.30],
    // All 4 fingers clearly curled halfway inward ("半捏拳")
    index: [0.68, 0.92, 0.60, -0.05],
    middle: [0.72, 0.96, 0.62, 0.0],
    ring: [0.75, 0.98, 0.64, 0.04],
    pinky: [0.78, 1.00, 0.64, 0.08],
   });
   renderHands3D([{ kind: 'hand', handedness: 'right', jointMatrices: jm }], [0.05, 0.11, 0.38], [0, -0.018, 0]);
   cc.drawImage(glCanvas, 0, 0);
  } else if (key === 'lens') {
   // Real 3D LEFT + RIGHT hands cupped symmetrically to form a HOLLOW 3D CYLINDER / TELESCOPE TUBE!
   // All 4 fingers stacked neatly together form the cylindrical wall; thumbs close the bottom rim.
   const close = p < 0.16 ? ease(p / 0.16) : (p > 0.88 ? 1 - ease((p - 0.88) / 0.12) : 1);
   const spread = (1 - close) * 0.032;
   const portal = 0.30 + 0.70 * close;
   // Gentle 3/4 peering sway while closed so the 3D cylindrical depth of the hands reads unmistakably!
   const peerYaw = close > 0.8 ? Math.sin(((p - 0.16) / 0.72) * Math.PI * 2) * 0.16 : 0;

   const cylFingers = {
    thumb: lensTh,
    index: lensFingerArch,
    middle: [0.22, 0.45, 0.38, 0.0],
    ring: [0.24, 0.47, 0.40, 0.0],
    pinky: [0.26, 0.49, 0.40, 0.0],
   };
   const jmL = poseHand('left', {
    pos: [-lensHx - spread, -0.024, 0],
    rot: [lensRotL[0], lensRotL[1], lensRotL[2]],
    ...cylFingers,
   });
   const jmR = poseHand('right', {
    pos: [lensHx + spread, -0.024, 0],
    rot: [lensRotR[0], lensRotR[1], lensRotR[2]],
    ...cylFingers,
   });

   // Slight 3/4 front-top camera peering cleanly through the wide 3D hand cylinder!
   const camX = 0.068 + Math.sin(peerYaw) * 0.045;
   const camZ = 0.42;
   renderHands3D([
    { kind: 'hand', handedness: 'left', jointMatrices: jmL },
    { kind: 'hand', handedness: 'right', jointMatrices: jmR },
   ], [camX, 0.04, camZ], [0, lensCheck.center[1] + 0.002, 0]);

   // Fit the glowing X-Ray ring cleanly INSIDE the actual projected 3D inner cylinder aperture!
   const [pcx, pcy] = project3D([0, lensCheck.center[1], lensCheck.center[2] - 0.01]);
   const [, topY] = project3D(lensCheck.topMid);
   const [, botY] = project3D(lensCheck.botMid);
   const innerR = Math.max(24, Math.min(54, Math.abs(botY - topY) * 0.46));
   const r = innerR * portal * (1 + 0.04 * Math.sin(p * Math.PI * 6));
   const g = cc.createRadialGradient(pcx, pcy, 4, pcx, pcy, r + 16);
   g.addColorStop(0, `rgba(186, 230, 253, ${0.46 * portal})`);
   g.addColorStop(0.68, `rgba(56, 189, 248, ${0.28 * portal})`);
   g.addColorStop(1, 'rgba(56, 189, 248, 0)');
   cc.fillStyle = g;
   cc.beginPath(); cc.arc(pcx, pcy, r + 16, 0, Math.PI * 2); cc.fill();

   // Draw glowing X-Ray ring + Gaussian dots INSIDE the cylinder, then composite 3D hands cleanly over the rim
   cc.strokeStyle = `rgba(186, 230, 253, ${0.95 * portal})`;
   cc.lineWidth = 4.5;
   cc.beginPath(); cc.arc(pcx, pcy, r, 0, Math.PI * 2); cc.stroke();
   for (let i = 0; i < 8; i++) {
    const ang = i * 0.8 + p * Math.PI * 2;
    const rr = r * (0.24 + (i % 3) * 0.24);
    cc.fillStyle = i % 2 ? `rgba(244, 114, 182, ${0.95 * portal})` : `rgba(224, 242, 254, ${0.95 * portal})`;
    cc.beginPath(); cc.arc(pcx + Math.cos(ang) * rr, pcy + Math.sin(ang) * rr, 4.4, 0, Math.PI * 2); cc.fill();
   }
   cc.drawImage(glCanvas, 0, 0);
  } else if (key === 'palm') {
   // Real 3D LEFT + RIGHT flat open palms facing UP, pinky edges joined side-by-side!
   const join = p < 0.14 ? ease(p / 0.14) : (p > 0.90 ? 1 - ease((p - 0.90) / 0.10) : 1);
   const spread = (1 - join) * 0.032;
   const dancer = 0.45 + 0.55 * join;
   const sway = Math.sin(p * Math.PI * 4) * 0.25;

   const openFlat = {
    thumb: [0.06, 0.06, 0.06, 0.05, 0.14],
    index: [0.10, 0.10, 0.06, -0.04],
    middle: [0.10, 0.10, 0.06, 0.0],
    ring: [0.10, 0.10, 0.06, 0.03],
    pinky: [0.12, 0.12, 0.06, 0.06],
   };
   // Left hand on left (-X) with pinky (+X_inner) facing center; right hand on right (+X) with pinky (-X_inner) facing center!
   // Wait: in canonical frame, right pinky is at -X, left pinky is at +X! So placing Left at -X and Right at +X naturally puts BOTH pinky edges touching at x=0!!
   const jmL = poseHand('left', {
    pos: [-0.050 - spread, -0.058, 0.02],
    rot: [-1.42, 0.10, -0.10],
    ...openFlat,
   });
   const jmR = poseHand('right', {
    pos: [0.050 + spread, -0.058, 0.02],
    rot: [-1.42, -0.10, 0.10],
    ...openFlat,
   });
   renderHands3D([
    { kind: 'hand', handedness: 'left', jointMatrices: jmL },
    { kind: 'hand', handedness: 'right', jointMatrices: jmR },
   ], [0, 0.13, 0.42], [0, -0.015, 0]);
   cc.drawImage(glCanvas, 0, 0);

   // Glowing miniature dancer floating & dancing right above the two joined 3D palms!
   drawMiniDancer(cc, 160 + sway * 16, 128 - (1 - dancer) * 20, 1.72, sway, dancer);
  } else if (key === 'wave') {
   // Real 3D open hand waving side-to-side with expanding cyan light ripples
   const swing = Math.sin(p * Math.PI * 4) * 0.42;
   for (let i = 0; i < 3; i++) {
    const ph = (p * 2 + i / 3) % 1;
    const r = 34 + ph * 86;
    cc.strokeStyle = `rgba(125, 211, 252, ${(1 - ph) * 0.92})`;
    cc.lineWidth = 6.5 - ph * 2.5; cc.lineCap = 'round';
    cc.beginPath(); cc.arc(146, 150, r, -0.38 * Math.PI, 0.38 * Math.PI); cc.stroke();
   }
   drawArrow(cc, 84, 58, 134, 42, 184, 58, '#bae6fd', 5.2, 0.9);

   const jm = poseHand('right', {
    pos: [-0.018, -0.012, 0],
    rot: [0.05, -0.22, swing],
    thumb: [0.05, 0.05, 0.05, 0.05, 0.16],
    index: [0.05, 0.06, 0.04, -0.10],
    middle: [0.05, 0.06, 0.04, -0.02],
    ring: [0.06, 0.07, 0.04, 0.06],
    pinky: [0.08, 0.08, 0.05, 0.14],
   });
   renderHands3D([{ kind: 'hand', handedness: 'right', jointMatrices: jm }], [0, 0.02, 0.42], [0, 0, 0]);
   cc.drawImage(glCanvas, 0, 0);
  } else if (key === 'grab') {
   const close = Math.sin(p * Math.PI);
   const dy = -0.02 + close * 0.045;
   const [ox, oy] = project3D([0, dy - 0.025, 0.02]);
   cc.fillStyle = 'rgba(251, 191, 36, 0.38)';
   cc.strokeStyle = '#fcd34d'; cc.lineWidth = 5;
   cc.beginPath(); cc.arc(ox, oy, 26, 0, Math.PI * 2); cc.fill(); cc.stroke();
   drawArrow(cc, 248, 220, 256, 160, 248, 96, '#fcd34d', 5.5, 0.88);

   const jm = poseHand('right', {
    pos: [0, dy, 0],
    rot: [1.15, -0.25, 0],
    thumb: [0.2 + close * 0.35, 0.45, 0.25 + close * 0.4, 0.2 + close * 0.3, 0],
    index: [0.35 + close * 0.65, 0.45 + close * 0.75, 0.3 + close * 0.5, 0],
    middle: [0.35 + close * 0.65, 0.45 + close * 0.75, 0.3 + close * 0.5, 0],
    ring: [0.40 + close * 0.65, 0.50 + close * 0.75, 0.3 + close * 0.5, 0],
    pinky: [0.45 + close * 0.65, 0.55 + close * 0.75, 0.3 + close * 0.5, 0],
   });
   renderHands3D([{ kind: 'hand', handedness: 'right', jointMatrices: jm }], [0, 0.04, 0.42], [0, 0, 0]);
   cc.drawImage(glCanvas, 0, 0);
  } else {
   // ignite: index finger reaching forward to tap glowing star core
   const tap = Math.sin(p * Math.PI);
   const pulse = p > 0.45 && p < 0.88 ? (p - 0.45) / 0.43 : 0;
   const sx = 96, sy = 136;
   cc.fillStyle = '#fde68a'; cc.strokeStyle = '#fbbf24'; cc.lineWidth = 4;
   cc.beginPath();
   cc.moveTo(sx, sy - 28); cc.lineTo(sx + 8, sy - 8); cc.lineTo(sx + 28, sy);
   cc.lineTo(sx + 8, sy + 8); cc.lineTo(sx, sy + 28); cc.lineTo(sx - 8, sy + 8);
   cc.lineTo(sx - 28, sy); cc.lineTo(sx - 8, sy - 8); cc.closePath();
   cc.fill(); cc.stroke();
   if (pulse > 0) {
    cc.strokeStyle = `rgba(253, 224, 71, ${1 - pulse})`; cc.lineWidth = 5;
    cc.beginPath(); cc.arc(sx, sy, 22 + pulse * 48, 0, Math.PI * 2); cc.stroke();
   }
   const jm = poseHand('right', {
    pos: [0.055 - tap * 0.045, -0.025, 0],
    rot: [0.22, -0.95, 0.75],
    thumb: [0.35, 0.45, 0.35, 0.25, 0],
    index: [0.06, 0.08, 0.05, 0],
    middle: [1.15, 1.35, 0.75, 0],
    ring: [1.22, 1.40, 0.78, 0],
    pinky: [1.28, 1.42, 0.80, 0],
   });
   renderHands3D([{ kind: 'hand', handedness: 'right', jointMatrices: jm }], [0, 0.02, 0.42], [0, 0, 0]);
   cc.drawImage(glCanvas, 0, 0);
  }
  return comp;
 }

 // Bake sprite-sheet atlas + standalone GIF frames
 const atlas = document.createElement('canvas');
 atlas.width = frames * cell;
 atlas.height = gestures.length * cell;
 const ac = atlas.getContext('2d');
 ac.imageSmoothingEnabled = true;
 ac.imageSmoothingQuality = 'high';

 const gifFrame = document.createElement('canvas');
 gifFrame.width = cell;
 gifFrame.height = cell;
 const gc = gifFrame.getContext('2d');
 gc.imageSmoothingEnabled = true;
 gc.imageSmoothingQuality = 'high';

 const perGestureFrames = {};
 for (let row = 0; row < gestures.length; row++) {
  const key = gestures[row];
  perGestureFrames[key] = [];
  for (let f = 0; f < frames; f++) {
   const frameCanvas = renderGestureFrame(key, f / frames);
   ac.clearRect(f * cell, row * cell, cell, cell);
   ac.drawImage(frameCanvas, 0, 0, hiSize, hiSize, f * cell, row * cell, cell, cell);

   gc.fillStyle = '#0f1d2e';
   gc.fillRect(0, 0, cell, cell);
   gc.drawImage(frameCanvas, 0, 0, hiSize, hiSize, 0, 0, cell, cell);
   perGestureFrames[key].push(gifFrame.toDataURL('image/png').split(',')[1]);
  }
 }

 return {
  atlasBase64: atlas.toDataURL('image/png').split(',')[1],
  perGestureFrames,
  width: atlas.width,
  height: atlas.height,
  snapContactMm,
  snapContactTh,
  snapContactMid,
  lensDiag,
 };
}

(async () => {
 const browser = await chromium.launch({
  channel: 'chrome',
  headless: true,
  args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-webgl', '--ignore-gpu-blocklist'],
 });
 const page = await browser.newPage();
 page.on('pageerror', e => console.error('PAGEERR:', e));
 page.on('console', m => { if (m.type() === 'error') console.error('CONSOLE:', m.text()); });

 await page.route('http://127.0.0.1:8765/__bake_hands__', r => r.fulfill({
  status: 200,
  contentType: 'text/html',
  body: '<!doctype html><html><body style="margin:0;background:#000"></body></html>',
 }));
 await page.goto('http://127.0.0.1:8765/__bake_hands__', { waitUntil: 'domcontentloaded' });

 const res = await page.evaluate(browserBake3DHands, { gestures: GESTURES, frames: FRAMES, cell: CELL });
 await browser.close();

 console.log(`Snap 3D thumb-middle contact distance: ${res.snapContactMm} mm (thumb=[${res.snapContactTh.map(v=>v.toFixed(2))}], mid=[${res.snapContactMid.map(v=>v.toFixed(2))}])`);
 console.log(`Lens 3D cylinder diag:`, JSON.stringify(res.lensDiag));

 fs.writeFileSync(OUT_ATLAS, Buffer.from(res.atlasBase64, 'base64'));
 const stat = fs.statSync(OUT_ATLAS);
 console.log(`Baked REAL 3D hand GPU atlas: ${OUT_ATLAS} (${res.width}x${res.height}, ${(stat.size / 1024).toFixed(1)} KiB)`);

 fs.mkdirSync(OUT_GIFS, { recursive: true });
 const tmpDir = path.join(OUT_GIFS, '_tmp');
 fs.mkdirSync(tmpDir, { recursive: true });
 try {
  for (const key of GESTURES) {
   const framesB64 = res.perGestureFrames[key];
   for (let i = 0; i < framesB64.length; i++) {
    fs.writeFileSync(path.join(tmpDir, `${key}_${String(i).padStart(2, '0')}.png`), Buffer.from(framesB64[i], 'base64'));
   }
   const outGif = path.join(OUT_GIFS, `${key}.gif`);
   execFileSync(FFMPEG, [
    '-y', '-loglevel', 'error',
    '-framerate', String(FPS),
    '-i', path.join(tmpDir, `${key}_%02d.png`),
    '-vf', 'split[s0][s1];[s0]palettegen=max_colors=128:stats_mode=diff[p];[s1][p]paletteuse=dither=bayer:bayer_scale=3',
    '-loop', '0',
    outGif,
   ]);
   const gs = fs.statSync(outGif);
   console.log(`  3D Hand GIF: ${key}.gif (${(gs.size / 1024).toFixed(1)} KiB)`);
  }
 } finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
 }
})().catch(e => { console.error(e); process.exit(1); });

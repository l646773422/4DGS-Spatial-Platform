const assert = require('node:assert/strict');

function rotateAxisAngle(v, axis, angle) {
 const len = Math.hypot(...axis) || 1;
 const [ax, ay, az] = axis.map(c => c / len);
 const c = Math.cos(angle), s = Math.sin(angle), t = 1 - c;
 const dot = ax * v[0] + ay * v[1] + az * v[2];
 const cx = ay * v[2] - az * v[1];
 const cy = az * v[0] - ax * v[2];
 const cz = ax * v[1] - ay * v[0];
 return [
  v[0] * c + cx * s + ax * dot * t,
  v[1] * c + cy * s + ay * dot * t,
  v[2] * c + cz * s + az * dot * t,
 ];
}

// Build a kinematically accurate 21-joint right hand in world coordinates.
// Local hand frame: +X = pinky->index, +Y = wrist->middle (forward), +Z = palm normal (out of palm).
function makeRightHand({
 origin = [0.14, 1.38, -0.42],
 pitch = -Math.PI / 4, // tilted ~45 deg up & palm facing up/toward-viewer (matches photo)
 yaw = 0,
 twist = 0,
 fingerCurls = [0.78, 0.78, 0.78, 0.78],
 thumbTipLocal = [0.072, 0.085, 0.042],
 palmDown = false,
} = {}) {
 const toWorld = p => {
  let v = [...p];
  if (palmDown) v = rotateAxisAngle(v, [0, 1, 0], Math.PI);
  if (twist) v = rotateAxisAngle(v, [0, 1, 0], twist);
  if (pitch) v = rotateAxisAngle(v, [1, 0, 0], pitch);
  if (yaw) v = rotateAxisAngle(v, [0, 1, 0], yaw);
  return [origin[0] + v[0], origin[1] + v[1], origin[2] + v[2]];
 };

 const joints = Array(21).fill(null);
 joints[0] = toWorld([0, 0, 0]);
 joints[1] = toWorld([0.024, 0.022, 0.008]);
 joints[2] = toWorld([0.045, 0.042, 0.018]);
 joints[3] = toWorld([0.060, 0.064, 0.030]);
 joints[4] = toWorld(thumbTipLocal);

 const xs = [0.032, 0.010, -0.012, -0.034];
 const ys = [0.088, 0.092, 0.086, 0.076];
 const segs = [
  [0.038, 0.025, 0.020],
  [0.042, 0.028, 0.021],
  [0.038, 0.026, 0.020],
  [0.031, 0.021, 0.018],
 ];

 for (let f = 0; f < 4; f++) {
  const base = 5 + f * 4;
  const pip = fingerCurls[f];
  const dip = pip * 0.75;
  const [l1, l2, l3] = segs[f];
  const p0 = [xs[f], ys[f], 0];
  const a1 = pip * 0.3;
  const a2 = a1 + pip;
  const a3 = a2 + dip;
  const p1 = [p0[0], p0[1] + l1 * Math.cos(a1), p0[2] + l1 * Math.sin(a1)];
  const p2 = [p1[0], p1[1] + l2 * Math.cos(a2), p1[2] + l2 * Math.sin(a2)];
  const p3 = [p2[0], p2[1] + l3 * Math.cos(a3), p2[2] + l3 * Math.sin(a3)];
  joints[base] = toWorld(p0);
  joints[base + 1] = toWorld(p1);
  joints[base + 2] = toWorld(p2);
  joints[base + 3] = toWorld(p3);
 }

 return joints;
}

function lockHand(updateTelekinesis, joints, viewerMatrix, motions, startTime = 1000, dt = 20, extra = {}) {
 let state = null, time = startTime, step = null;
 for (let i = 0; i < Math.ceil(400 / dt); i++) {
  step = updateTelekinesis(state, {joints, viewerMatrix, motions, time, elapsed: dt, allowed: true, ...extra});
  state = step.state;
  time += dt;
  if (step.locked) break;
 }
 return {state, time, step};
}

async function testPureGestureAndMath() {
 const {
  detectClawPose,
  frameDeltaOmega,
  yawDeltaFromFrames,
  rightPalmFrame,
  pickTelekinesisTarget,
  updateTelekinesis,
  TK_LOCK_DWELL_MS,
  TK_TRACK_GRACE_MS,
  TK_YAW_GAIN,
  TK_MIN_VIEWER_DIST_M,
 } = await import('../../ar/xr/objects/telekinesis-gesture.js');
 const {translated} = await import('../../ar/spatial/math.js');
 const viewerMatrix = translated(0, 1.6, 0);

 // 1. Pose detection & false-positive rejection
 const claw = makeRightHand();
 assert.ok(detectClawPose(claw, viewerMatrix, false), 'Cupped claw pose in front FOV is detected');

 // Softly cupped hand matching the user's reference photo (index/middle ~35-45 deg bend, extension ~0.92-0.95!)
 const softPhotoClaw = makeRightHand({fingerCurls: [0.36, 0.38, 0.42, 0.52]});
 assert.ok(detectClawPose(softPhotoClaw, viewerMatrix, false), 'Softly cupped reference-photo hand (high extension, clear PIP+DIP bend) is detected');

 // Partial pinky occlusion (3 of 4 fingers tracked) still locks reliably on headset cameras
 const occludedPinky = makeRightHand();
 occludedPinky[18] = occludedPinky[19] = occludedPinky[20] = null;
 assert.ok(detectClawPose(occludedPinky, viewerMatrix, false), '3-of-4 tracked fingers still detects claw');

 assert.equal(detectClawPose(makeRightHand({fingerCurls: [0.05, 0.05, 0.05, 0.05]}), viewerMatrix, false), null, 'Flat open palm rejected');
 assert.equal(detectClawPose(makeRightHand({fingerCurls: [1.55, 1.55, 1.55, 1.55]}), viewerMatrix, false), null, 'Tight fist rejected');
 assert.equal(detectClawPose(makeRightHand({fingerCurls: [0.05, 1.15, 1.2, 1.25]}), viewerMatrix, false), null, 'Single-finger point rejected');

 const pinchJoints = makeRightHand();
 pinchJoints[4] = [...pinchJoints[8]];
 assert.equal(detectClawPose(pinchJoints, viewerMatrix, false), null, 'Thumb-index pinch rejected');

 const snapJoints = makeRightHand();
 snapJoints[4] = [...snapJoints[12]];
 assert.equal(detectClawPose(snapJoints, viewerMatrix, false), null, 'Thumb-middle snap rejected');

 const faceDown = makeRightHand({palmDown: true, pitch: -Math.PI / 2});
 assert.equal(detectClawPose(faceDown, viewerMatrix, false), null, 'Face-down resting palm rejected');

 const hanging = makeRightHand({origin: [0.22, 0.85, -0.25]});
 assert.equal(detectClawPose(hanging, viewerMatrix, false), null, 'Low hanging hand rejected');

 assert.ok(detectClawPose(makeRightHand({pitch: 0}), viewerMatrix, false), 'Forward-facing vertical claw detected');

 // Target behind viewer must NOT be selectable
 const behindMotion = {id: 99, kind: 'motion', transform: {anchor: {x: 0, y: 0, z: 2.0}, yaw: 0, height: 1.6}};
 assert.equal(pickTelekinesisTarget([behindMotion], null, viewerMatrix, claw[0]), null, 'Motion behind viewer is ignored');

 // 2. Exact 1:1 turntable & forearm-twist unity gain across elevations + C1 continuity across pf.y = -0.25
 for (const pitch of [-Math.PI / 2, -Math.PI / 3, -Math.PI / 4, 0]) {
  const f0 = rightPalmFrame(makeRightHand({pitch, yaw: 0, twist: 0}));
  const fTurn = rightPalmFrame(makeRightHand({pitch, yaw: 0.15, twist: 0}));
  const dyTurn = yawDeltaFromFrames(f0.axes, fTurn.axes);
  assert.ok(Math.abs(dyTurn - 0.15) < 0.002, `Turntable spin at pitch=${pitch.toFixed(2)} is strictly 1:1 (got ${dyTurn.toFixed(4)})`);

  // Exact twist around palmForward axis (axes[1]) must be strictly 1:1 (< 1e-5)
  const exactTwAxes = f0.axes.map(a => rotateAxisAngle(a, f0.axes[1], 0.15));
  const dyExactTw = yawDeltaFromFrames(f0.axes, exactTwAxes);
  assert.ok(Math.abs(dyExactTw - 0.15) < 1e-5, `Exact palmForward twist at pitch=${pitch.toFixed(2)} is strictly 1:1 (got ${dyExactTw.toFixed(6)})`);

  // Anatomical forearm twist (slightly oblique due to pinky/index knuckle slope) remains within 5%
  const fTw = rightPalmFrame(makeRightHand({pitch, yaw: 0, twist: 0.15}));
  const dyTw = yawDeltaFromFrames(f0.axes, fTw.axes);
  assert.ok(Math.abs(dyTw - 0.15) < 0.01, `Anatomical forearm twist at pitch=${pitch.toFixed(2)} stays accurate (got ${dyTw.toFixed(4)})`);
 }

 // Continuity sweep across pf.y from +0.2 down to -0.8 (no sign-flip discontinuity at -0.25!)
 let prevTwistOut = null;
 for (let deg = 10; deg >= -55; deg -= 2) {
  const pitch = -(Math.PI / 2 - (deg * Math.PI) / 180);
  const f0 = rightPalmFrame(makeRightHand({pitch, twist: 0}));
  const f1 = rightPalmFrame(makeRightHand({pitch, twist: 0.05}));
  const dy = yawDeltaFromFrames(f0.axes, f1.axes);
  if (prevTwistOut !== null) {
   assert.ok(Math.abs(dy - prevTwistOut) < 0.012, `No discontinuity at ${deg} deg (prev=${prevTwistOut.toFixed(4)}, cur=${dy.toFixed(4)})`);
  }
  prevTwistOut = dy;
 }

 // Near-pi basis flip must return null (rejected as untrusted)
 const fBase = rightPalmFrame(makeRightHand({pitch: 0, yaw: 0}));
 const fFlipped = rightPalmFrame(makeRightHand({pitch: 0, yaw: Math.PI}));
 assert.equal(frameDeltaOmega(fBase.axes, fFlipped.axes), null, '180-degree basis flip is explicitly rejected');

 // 3. Multi-framerate (50/72/90/120 Hz): slow precision turn (10 deg/s) works AND fast stop has 0% overshoot!
 for (const hz of [50, 72, 90, 120]) {
  const dt = 1000 / hz;
  // 3a. Slow 10 deg/s turn for 2 seconds -> ~0.349 rad hand turn -> must produce real smooth rotation at ALL frame rates
  const slowMotion = {id: 1, kind: 'motion', transform: {anchor: {x: 0, y: 0, z: -2.0}, yaw: 0, height: 1.6}};
  let {state, time} = lockHand(updateTelekinesis, claw, viewerMatrix, [slowMotion], 1000, dt);
  const steps = Math.round(2 * hz);
  const totalHandRad = (10 * Math.PI / 180) * 2;
  for (let i = 1; i <= steps; i++) {
   const h = makeRightHand({yaw: totalHandRad * (i / steps)});
   const res = updateTelekinesis(state, {joints: h, viewerMatrix, motions: [slowMotion], time, elapsed: dt, allowed: true});
   state = res.state;
   time += dt;
  }
  // Expected: (rate - deadzone) * duration * gain = (0.1745 - 0.045) * 2 * 1.65 ≈ 0.427 rad
  assert.ok(slowMotion.transform.yaw > 0.35 && slowMotion.transform.yaw < 0.50,
   `${hz}Hz slow 10 deg/s turn works accurately (got ${slowMotion.transform.yaw.toFixed(4)} rad)`);

  // 3b. Fast 0.5 rad turn over 100ms then dead stop for 400ms -> ZERO overshoot past 0.5 * TK_YAW_GAIN!
  const fastMotion = {id: 2, kind: 'motion', transform: {anchor: {x: 0, y: 0, z: -2.0}, yaw: 0, height: 1.6}};
  ({state, time} = lockHand(updateTelekinesis, claw, viewerMatrix, [fastMotion], 5000, dt));
  const moveSteps = Math.max(4, Math.round(0.1 * hz));
  for (let i = 1; i <= moveSteps; i++) {
   const h = makeRightHand({yaw: 0.5 * (i / moveSteps)});
   const res = updateTelekinesis(state, {joints: h, viewerMatrix, motions: [fastMotion], time, elapsed: dt, allowed: true});
   state = res.state;
   time += dt;
  }
  const stillHand = makeRightHand({yaw: 0.5});
  for (let i = 0; i < Math.round(0.4 * hz); i++) {
   const res = updateTelekinesis(state, {joints: stillHand, viewerMatrix, motions: [fastMotion], time, elapsed: dt, allowed: true});
   state = res.state;
   time += dt;
  }
  const maxExpected = 0.5 * TK_YAW_GAIN;
  assert.ok(fastMotion.transform.yaw <= maxExpected + 0.005 && fastMotion.transform.yaw >= maxExpected - 0.04,
   `${hz}Hz fast turn + stop has 0% overshoot (got ${fastMotion.transform.yaw.toFixed(4)}, expected <= ${maxExpected.toFixed(4)})`);
 }

 // 4. Single-frame pose spike & position jump (without dropout) -> rejected & re-anchored!
 {
  const m = {id: 3, kind: 'motion', transform: {anchor: {x: 0, y: 0.1, z: -2.0}, yaw: 0, height: 1.6}};
  const dt = 1000 / 90;
  let {state, time} = lockHand(updateTelekinesis, claw, viewerMatrix, [m], 1000, dt);
  // Single-frame +0.5 rad attitude jump (tracking glitch)
  const yawSpike = makeRightHand({yaw: 0.5});
  let res = updateTelekinesis(state, {joints: yawSpike, viewerMatrix, motions: [m], time, elapsed: dt, allowed: true});
  state = res.state;
  time += dt;
  assert.equal(m.transform.yaw, 0, 'Single-frame 0.5 rad orientation spike is rejected and re-anchored');

  // Single-frame +25cm position jump (without null dropout)
  const posSpike = makeRightHand({origin: [0.39, 1.38, -0.42], yaw: 0.5});
  res = updateTelekinesis(state, {joints: posSpike, viewerMatrix, motions: [m], time, elapsed: dt, allowed: true});
  state = res.state;
  assert.equal(m.transform.anchor.x, 0, 'Single-frame 25cm position jump is rejected and re-anchored');
 }

 // 5. Viewer walking 0.6m with hand held steady relative to body does NOT fling actor
 {
  const m = {id: 4, kind: 'motion', transform: {anchor: {x: 0, y: 0, z: -2.0}, yaw: 0, height: 1.6}};
  let {state, time} = lockHand(updateTelekinesis, claw, viewerMatrix, [m], 1000, 16);
  for (let i = 1; i <= 30; i++) {
   const shiftX = 0.6 * (i / 30);
   const walkedViewer = translated(shiftX, 1.6, 0);
   const walkedHand = makeRightHand({origin: [0.14 + shiftX, 1.38, -0.42]});
   const res = updateTelekinesis(state, {joints: walkedHand, viewerMatrix: walkedViewer, motions: [m], time, elapsed: 16, allowed: true});
   state = res.state;
   time += 16;
  }
  assert.ok(Math.abs(m.transform.anchor.x) < 1e-4, `Walking 0.6m does not move actor (got dx=${m.transform.anchor.x.toFixed(5)})`);
 }

 // 6. Floor-locked XZ translation, bounds clamping (personal space + stage radius), dropout grace & clutching
 {
  const m = {
   id: 5,
   kind: 'motion',
   transform: {
    anchor: {x: 0, y: 0.12, z: -1.0},
    yaw: 0,
    height: 1.6,
    surface: {origin: {x: 0, y: 0.12, z: -1.0}, right: [1, 0, 0], normal: [0, 1, 0], front: [0, 0, 1]},
   },
  };
  let {state, time} = lockHand(updateTelekinesis, claw, viewerMatrix, [m], 1000, 16, {stageBounds: {center: [0, 0, -1.0], radius: 2.0}});
  // Pull actor aggressively toward viewer (+Z) -> clamped at TK_MIN_VIEWER_DIST_M
  for (let i = 1; i <= 40; i++) {
   const h = makeRightHand({origin: [0.14, 1.38 + 0.2 * (i / 40), -0.42 + 0.35 * (i / 40)]});
   const res = updateTelekinesis(state, {joints: h, viewerMatrix, motions: [m], stageBounds: {center: [0, 0, -1.0], radius: 2.0}, time, elapsed: 16, allowed: true});
   state = res.state;
   time += 16;
  }
  const distToViewer = Math.hypot(m.transform.anchor.x, m.transform.anchor.z);
  assert.ok(distToViewer >= TK_MIN_VIEWER_DIST_M - 1e-4, `Actor cannot be pulled inside viewer personal space (dist=${distToViewer.toFixed(3)})`);
  assert.equal(m.transform.anchor.y, 0.12, 'Floor-locked XZ: anchor.y stays untouched');
  assert.equal(m.transform.surface.origin.z, m.transform.anchor.z, 'surface.origin stays synchronized with anchor XZ');

  // Short dropout (< TK_TRACK_GRACE_MS) followed by jumped hand -> no teleport
  const savedZ = m.transform.anchor.z;
  for (let i = 0; i < 4; i++) {
   const res = updateTelekinesis(state, {joints: null, viewerMatrix, motions: [m], time, elapsed: 20, allowed: true});
   state = res.state;
   time += 20;
  }
  assert.equal(state.phase, 'locked', `Survives 80ms tracking dropout (< ${TK_TRACK_GRACE_MS} ms)`);
  const jumped = makeRightHand({origin: [0.40, 1.38, -0.50]});
  const rec = updateTelekinesis(state, {joints: jumped, viewerMatrix, motions: [m], time, elapsed: 20, allowed: true});
  assert.equal(rec.locked, true);
  assert.equal(m.transform.anchor.z, savedZ, 'Dropout recovery re-anchors without jump');
 }

 // 7. Priming dropout grace (1-2 frames) & candidate switch resets dwell
 {
  const mA = {id: 10, kind: 'motion', transform: {anchor: {x: -0.9, y: 0, z: -2.0}, yaw: 0, height: 1.6}};
  const mB = {id: 11, kind: 'motion', transform: {anchor: {x: 0.9, y: 0, z: -2.0}, yaw: 0, height: 1.6}};
  const leftAimClaw = makeRightHand({origin: [-0.18, 1.38, -0.42]});
  const rightAimClaw = makeRightHand({origin: [0.18, 1.38, -0.42]});

  // Prime on mA for 180ms, lose 2 frames (40ms < TK_PRIME_GRACE_MS), then continue -> still locks mA!
  let state = null, time = 1000, res;
  for (let i = 0; i < 9; i++) {
   res = updateTelekinesis(state, {joints: leftAimClaw, viewerMatrix, motions: [mA, mB], time, elapsed: 20, allowed: true});
   state = res.state;
   time += 20;
  }
  assert.equal(state.phase, 'priming');
  assert.equal(state.primingTargetId, 10);
  // 2-frame blip (40ms)
  for (let i = 0; i < 2; i++) {
   res = updateTelekinesis(state, {joints: null, viewerMatrix, motions: [mA, mB], time, elapsed: 20, allowed: true});
   state = res.state;
   time += 20;
  }
  assert.equal(state.phase, 'priming', 'Priming survives brief 40ms tracking blip');
  // Switching aim to mB resets dwell so mB does NOT inherit mA's elapsed time!
  res = updateTelekinesis(state, {joints: rightAimClaw, viewerMatrix, motions: [mA, mB], time, elapsed: 20, allowed: true});
  state = res.state;
  time += 20;
  assert.equal(res.locked, false, 'Switching candidate mid-prime resets dwell timer');
  assert.equal(state.primingTargetId, 11, 'Priming target switched cleanly to mB');
  // Holding steady on mB for full TK_LOCK_DWELL_MS locks mB
  for (let i = 0; i < Math.ceil(TK_LOCK_DWELL_MS / 20) + 1; i++) {
   res = updateTelekinesis(state, {joints: rightAimClaw, viewerMatrix, motions: [mA, mB], time, elapsed: 20, allowed: true});
   state = res.state;
   time += 20;
  }
  assert.equal(res.locked, true);
  assert.equal(res.target.id, 11, 'Locks candidate mB only after full dwell on mB');
 }

 // 8. Crisp intentional exits (<= 60ms): palm-down flip, natural relaxed open hand, and normal fist
 {
  const exitCases = [
   ['palm-down flip', makeRightHand({palmDown: true, pitch: -Math.PI / 2})],
   ['relaxed open palm', makeRightHand({fingerCurls: [0.16, 0.16, 0.16, 0.16]})],
   ['normal fist', makeRightHand({fingerCurls: [1.45, 1.45, 1.45, 1.45]})],
   ['lowered resting hand', makeRightHand({origin: [0.18, 0.96, -0.35]})],
  ];
  for (const [label, exitJoints] of exitCases) {
   const m = {id: 20, kind: 'motion', transform: {anchor: {x: 0, y: 0, z: -2.0}, yaw: 0, height: 1.6}};
   let {state, time} = lockHand(updateTelekinesis, claw, viewerMatrix, [m], 1000, 20);
   assert.equal(state.phase, 'locked', `Locked before ${label}`);
   let released = false;
   // Must release crisply within 80ms (<= 4 frames at 50Hz), NOT drag out for 180ms!
   for (let i = 0; i < 4; i++) {
    const res = updateTelekinesis(state, {joints: exitJoints, viewerMatrix, motions: [m], time, elapsed: 20, allowed: true});
    state = res.state;
    time += 20;
    if (res.justReleased) {
     released = true;
     break;
    }
   }
   assert.equal(released, true, `Crisply releases on ${label} within 80ms`);
   assert.equal(state.phase, 'idle', `Returns to idle after ${label}`);
   assert.equal(m.transform.anchor.x, 0, `${label} does not kick actor position during release`);
   assert.equal(m.transform.yaw, 0, `${label} does not kick actor yaw during release`);
  }
 }
}

async function testSceneAndPresetLifecycle() {
 const [{default: R}, {XRObjectScene}, {demoObject}, {translated}] = await Promise.all([
  import('../../ar/vendor/objects/rapier.js'),
  import('../../ar/xr/objects/scene.js'),
  import('../../ar/objects/assets.js'),
  import('../../ar/spatial/math.js'),
 ]);
 await R.init();

 const audioCalls = [];
 const dancerEntry = {id: 'dancer', kind: 'motion', name: '舞者', defaultHeight: 1.6};
 const fakeMedia = {
  loadMotion: async () => Symbol('dancer'),
  readMotion: () => ({ready: true, time: 1.0, playbackPosition: 1.0}),
  releaseMotion: () => {},
  restartMotion: () => {},
 };
 const fakeAudio = {
  playLensToggle: active => audioCalls.push(active),
  updateListener: () => {},
  updateSnapCharge: () => {},
  stopCharge: () => {},
  stopAmbience: () => {},
  playSnapImpact: () => {},
 };

 // Real Show preset restored via loadPreset() -> verifies real showMotions capture (not hand-populated!)
 const preset = {
  version: 1,
  effects: {entrance: 'scan', exit: 'scan'},
  tables: [],
  objects: [],
  motions: [{
   asset: 'dancer',
   pose: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, -2.0, 1],
   height: 1.6,
   yaw: 0.25,
   onFloor: true,
  }],
 };

 const scene = new XRObjectScene(R, [dancerEntry], {
  virtual: true,
  show: true,
  preset,
  media: fakeMedia,
  audio: fakeAudio,
 });
 const viewerMatrix = translated(0, 1.6, 0);
 const handInput = (side, joints, ray = null) => ({id: side, kind: 'hand', handedness: side, joints, ray});
 const tick = (time, ...inputs) => scene.frame({time, viewerMatrix, spaceId: 'room', planes: [], inputs});

 try {
  // First frame triggers async loadPreset()
  tick(0);
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(scene.menu, 'show', 'Preset restored into show mode');
  assert.equal(scene.motions.length, 1, 'Preset restored 1 motion');
  assert.equal(scene.showMotions.length, 1, 'loadPreset automatically captured showMotions snapshot');

  const motion = scene.motions[0];
  const origX = motion.transform.anchor.x;
  const origZ = motion.transform.anchor.z;
  const origYaw = motion.transform.yaw;

  // 1. Left-hand claw must be ignored
  scene.display = {phase: 'visible', progress: 1, transition: null};
  scene.presentation = true;
  let time = 100;
  const baseClaw = makeRightHand();
  for (let i = 0; i < 20; i++) {
   tick(time, handInput('left', baseClaw));
   time += 20;
  }
  assert.equal(scene.ui.telekinesis, 'idle', 'Left-hand claw never triggers right-hand telekinesis');

  // 2. While hidden in Show mode, right-hand claw stays idle
  scene.display = {phase: 'hidden', progress: 0, transition: null};
  for (let i = 0; i < 20; i++) {
   tick(time, handInput('right', baseClaw));
   time += 20;
  }
  assert.equal(scene.ui.telekinesis, 'idle', 'Hidden show actor cannot be locked');

  // 3. During Show playback, right-hand claw locks, translates XZ + rotates Yaw, and resetShow() restores original pose!
  scene.display = {phase: 'visible', progress: 1, transition: null};
  for (let i = 0; i < 18; i++) {
   tick(time, handInput('right', baseClaw));
   time += 20;
  }
  assert.equal(scene.ui.telekinesis, 'locked', 'Locks during Show mode playback');
  assert.equal(audioCalls.at(-1), true);

  let lastFrame;
  for (let i = 1; i <= 25; i++) {
   const t = i / 25;
   const moved = makeRightHand({origin: [0.14 - 0.16 * t, 1.38 + 0.15 * t, -0.42 - 0.10 * t], twist: 0.4 * t});
   lastFrame = tick(time, handInput('right', moved));
   time += 20;
  }
  assert.ok(motion.transform.anchor.x < origX - 0.2, 'Actor translated in -X during Show');
  assert.ok(motion.transform.anchor.z < origZ - 0.1, 'Actor translated in -Z during Show');
  assert.equal(motion.transform.anchor.y, 0, 'Actor stays on floor during Show');
  assert.ok(motion.transform.yaw > origYaw + 0.45, 'Actor rotated around Y during Show');
  assert.ok(lastFrame.telekinesis && lastFrame.telekinesis.strength > 0.8);

  scene.resetShow();
  assert.equal(scene.ui.telekinesis, 'idle');
  assert.ok(Math.abs(motion.transform.anchor.x - origX) < 1e-6, 'resetShow restores anchor.x from loadPreset snapshot');
  assert.ok(Math.abs(motion.transform.anchor.z - origZ) < 1e-6, 'resetShow restores anchor.z from loadPreset snapshot');
  assert.ok(Math.abs(motion.transform.yaw - origYaw) < 1e-6, 'resetShow restores yaw from loadPreset snapshot');

  // 4. Priming suppresses natural grasp near a prop so cupping hand doesn't accidentally grab a nearby object
  scene.show = false;
  scene.menu = 'home';
  scene.presentation = false;
  scene.display = {phase: 'visible', progress: 1, transition: null};
  scene.physics.spawn(demoObject('ball'), [0.14, 1.42, -0.42], [0, 0, 0, 1], 1);
  // First open palm wide so graspArmed would normally become true, then cup into claw right next to ball
  const openPalm = makeRightHand({fingerCurls: [0.05, 0.05, 0.05, 0.05]});
  tick(time, handInput('right', openPalm, {origin: [-0.2, 1.38, -0.4], direction: [0, 0, -1]}));
  time += 20;
  const clawNextToBall = makeRightHand({fingerCurls: [0.95, 0.95, 0.95, 0.95]});
  for (let i = 0; i < 6; i++) {
   tick(time, handInput('right', clawNextToBall, {origin: [-0.2, 1.38, -0.4], direction: [0, 0, -1]}));
   time += 20;
  }
  assert.equal(scene.held, null, 'Priming telekinesis suppresses natural grasp on nearby prop');
  assert.equal(scene.ui.telekinesis, 'priming');

  // 5. Editor panel gating: aiming at panel with non-palm-up hand stays panel-first;
  //    lifting palm-up cupped claw (photo posture) locks even if the right-side panel sits behind the hand!
  scene.telekinesis = null;
  const panelAim = {origin: [0.43, 1.66, -0.3], direction: [0, 0, -1]};
  const forwardClaw = makeRightHand({pitch: 0});
  for (let i = 0; i < 18; i++) {
   tick(time, handInput('right', forwardClaw, panelAim));
   time += 20;
  }
  assert.equal(scene.ui.telekinesis, 'idle', 'Does not lock when aiming forward over editor panel');

  for (let i = 0; i < 14; i++) {
   lastFrame = tick(time, handInput('right', baseClaw, panelAim));
   time += 20;
  }
  assert.equal(scene.ui.telekinesis, 'locked', 'Palm-up cupped claw locks in editor mode even when panel sits on the right');
  assert.equal(lastFrame.rays.length, 0, 'Suppresses editing aim ray while locked');
  assert.match(scene.ui.hint, /隔空锁定/, 'Telekinesis hint takes priority over stale scene status');

  // 6. suspend() cleans up active lock
  scene.suspend();
  assert.equal(scene.ui.telekinesis, 'idle', 'suspend clears telekinesis state');
 } finally {
  scene.dispose();
 }
}

async function testEffectWebGLState() {
 const {XRTelekinesisEffect, floorRingMatrix} = await import('../../ar/xr/objects/telekinesis-effect.js');

 // 1. Verify floorRingMatrix is proper right-handed rotation (det > 0) and chevron points along +Z rotated by yaw
 for (const yaw of [0, Math.PI / 4, Math.PI / 2, -2.1]) {
  const m = floorRingMatrix({x: 1, y: 0, z: -2}, 0.8, yaw);
  // 3x3 determinant of columns [0..2], [4..6], [8..10]
  const det =
   m[0] * (m[5] * m[10] - m[6] * m[9]) -
   m[4] * (m[1] * m[10] - m[2] * m[9]) +
   m[8] * (m[1] * m[6] - m[2] * m[5]);
  assert.ok(det > 0, `floorRingMatrix has positive determinant (det=${det.toFixed(4)})`);
  assert.ok(Math.abs(m[4] - Math.sin(yaw) * 0.8) < 1e-6 && Math.abs(m[6] - Math.cos(yaw) * 0.8) < 1e-6,
   'floorRingMatrix quad +Y aligns with upright character forward [sin(yaw), 0, cos(yaw)]');
 }

 // 2. Mock WebGL check: drawFloor disables depthMask and restores initial DEPTH_WRITEMASK (both true and false + on exception)
 for (const initialMask of [true, false]) {
  for (const throwOnDraw of [false, true]) {
   const depthCalls = [];
   const blendCalls = [];
   const fakeGl = {
    DEPTH_WRITEMASK: 0x0B72,
    ZERO: 0,
    SRC_ALPHA: 1,
    ONE: 2,
    ONE_MINUS_SRC_ALPHA: 3,
    getParameter: param => (param === 0x0B72 ? initialMask : null),
    depthMask: v => depthCalls.push(v),
    blendFunc: (s, d) => blendCalls.push(['blendFunc', s, d]),
    blendFuncSeparate: (a, b, c, d) => blendCalls.push(['blendFuncSeparate', a, b, c, d]),
   };
   const fakeOverlay = {
    gl: fakeGl,
    drawTexture: () => {
     if (throwOnDraw) throw new Error('simulated draw error');
    },
   };
   const effect = new XRTelekinesisEffect(fakeOverlay);
   effect.textures = {floor: 'tex-floor', palm: 'tex-palm'};
   const tk = {phase: 'locked', strength: 1, primeProgress: 1, activity: 0.5, anchor: {x: 0, y: 0, z: -2}, yaw: 0, height: 1.6};
   try {
    effect.drawFloor(new Float32Array(16), tk, 100);
   } catch {}
   assert.deepEqual(depthCalls, [false, initialMask], `drawFloor disables then restores depthMask (${initialMask}, throw=${throwOnDraw})`);
   assert.deepEqual(blendCalls[0], ['blendFuncSeparate', fakeGl.SRC_ALPHA, fakeGl.ONE, fakeGl.ZERO, fakeGl.ONE], 'Additive floor glow preserves destination alpha');
   assert.equal(blendCalls.at(-1)[0], 'blendFuncSeparate', 'drawFloor restores default blendFuncSeparate');
  }
 }
}

async function testRealityRipMutexAndPlySequence() {
 const [{default: R}, {XRObjectScene}, {translated}] = await Promise.all([
  import('../../ar/vendor/objects/rapier.js'),
  import('../../ar/xr/objects/scene.js'),
  import('../../ar/spatial/math.js'),
 ]);
 await R.init();

 const makeFacingPalm = (side, [cx, cy, cz]) => {
  const j = Array(21).fill(null);
  j[0] = [cx, cy - 0.085, cz];
  for (let f = 0; f < 4; f++) {
   const base = 5 + f * 4;
   const z = cz + (1.5 - f) * 0.022;
   j[base] = [cx, cy, z];
   j[base + 1] = [cx, cy + 0.03, z];
   j[base + 2] = [cx, cy + 0.055, z];
   j[base + 3] = [cx, cy + 0.078, z];
  }
  j[4] = [cx, cy + 0.01, cz + 0.055];
  return {id: side, kind: 'hand', handedness: side, joints: j};
 };

 const localSeqEntry = {
  id: 'local-3dgs-sequence',
  kind: 'motion',
  type: '4dgs',
  name: 'latin_250_259 · 本地',
  defaultHeight: 1.6,
  localSequence: {kind: 'gsseq', name: 'latin_250_259', fps: 25, frames: [{index: 0, offset: 0, byteLength: 64}]},
 };
 const fakeMedia = {
  loadMotion: async () => Symbol('local-3dgs-seq'),
  readMotion: () => ({ready: true, viewReady: true, time: 0.4, playbackPosition: 0.4, frameCount: 10, fps: 25}),
  releaseMotion: () => {},
  restartMotion: () => {},
 };
 const scene = new XRObjectScene(R, [localSeqEntry], {virtual: false, media: fakeMedia});
 const viewerMatrix = translated(0, 1.6, 0);
 const handInput = (side, joints, ray = null) => ({id: side, kind: 'hand', handedness: side, joints, ray});
 const tick = (time, ...inputs) => scene.frame({time, viewerMatrix, spaceId: 'room', planes: [], inputs});

 try {
  scene.reset('room');
  scene.display = {phase: 'visible', progress: 1, transition: null};
  const seqMotion = {
   id: 1,
   kind: 'motion',
   entry: localSeqEntry,
   token: Symbol('local-3dgs-seq'),
   transform: {
    anchor: {x: 0, y: 0, z: -2.0},
    height: 1.6,
    yaw: 0,
    surface: {origin: {x: 0, y: 0, z: -2.0}, right: [1, 0, 0], normal: [0, 1, 0], front: [0, 0, 1]},
   },
   onFloor: true,
  };
  scene.motions.push(seqMotion);

  // 1. Local 3DGS PLY/gsseq sequence motion responds identically to right-hand claw translation & Yaw rotation
  let time = 100;
  const baseClaw = makeRightHand({origin: [0.06, 1.44, -0.45], pitch: 0, yaw: -Math.PI / 2});
  for (let i = 0; i < 18; i++) {
   tick(time, handInput('right', baseClaw));
   time += 20;
  }
  assert.equal(scene.ui.telekinesis, 'locked', 'Local 3DGS sequence motion locks cleanly');

  // 2. While telekinesis is locked, bringing left open palm close & ripping apart MUST NOT trigger reality-rip!
  const wasInVr = scene.isInVr;
  for (let i = 0; i < 12; i++) {
   const leftPalm = makeFacingPalm('left', [-0.06, 1.44, -0.45]);
   const out = tick(time, leftPalm, handInput('right', baseClaw));
   assert.equal(out.realityRip, null, 'Reality-rip cannot prime while telekinesis is locked');
   time += 20;
  }
  for (let i = 1; i <= 10; i++) {
   const sep = 0.06 + 0.25 * (i / 10);
   const leftPalm = makeFacingPalm('left', [-sep, 1.44, -0.45]);
   const movedClaw = makeRightHand({origin: [sep, 1.44, -0.45], pitch: 0, yaw: -Math.PI / 2 + 0.25 * (i / 10)});
   tick(time, leftPalm, handInput('right', movedClaw));
   time += 20;
  }
  assert.equal(scene.isInVr, wasInVr, 'Reality-rip does not toggle reality while telekinesis is locked');
  assert.ok(seqMotion.transform.anchor.x > 0.25, 'Local 3DGS sequence translated in +X');
  assert.equal(seqMotion.transform.anchor.y, 0, 'Local 3DGS sequence stays floor-locked');
  assert.ok(seqMotion.transform.yaw > 0.25, 'Local 3DGS sequence rotated around Y');

  // 3. Conversely, while two-hand reality-rip is actively primed, telekinesis stays idle!
  scene.telekinesis = null;
  scene.ripState = null;
  for (let i = 0; i < 12; i++) {
   const l = makeFacingPalm('left', [-0.06, 1.44, -0.45]);
   const r = makeFacingPalm('right', [0.06, 1.44, -0.45]);
   const out = tick(time, l, r);
   time += 20;
   if (i >= 8) {
    assert.ok(out.realityRip && out.realityRip.phase === 'primed', 'Reality-rip primes cleanly when telekinesis is idle');
    assert.equal(scene.ui.telekinesis, 'idle', 'Telekinesis stays idle while reality-rip is active');
   }
  }
 } finally {
  scene.dispose();
 }
}

(async () => {
 await testPureGestureAndMath();
 await testSceneAndPresetLifecycle();
 await testRealityRipMutexAndPlySequence();
 await testEffectWebGLState();
 console.log('PASS: telekinesis gesture, multi-Hz math, 3DGS sequence, rip mutex, scene lifecycle & WebGL state checks');
})().catch(error => {
 console.error(error);
 process.exit(1);
});

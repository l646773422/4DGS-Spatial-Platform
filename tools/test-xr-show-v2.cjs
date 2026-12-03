const assert = require('node:assert/strict');

const contact = [0.004, 0.044, 0.038], release = [-0.004, -0.012, 0.018];
const thumb = [-0.015, 0.047, 0.039], index = [0.026, 0.073, 0.020];

function snapJoints(middle = contact) {
 const joints = Array(21).fill(null);
 joints[0] = [-0.01, 1.28, -0.4];
 joints[4] = [thumb[0], thumb[1] + 1.35, thumb[2] - 0.4];
 joints[8] = [index[0], index[1] + 1.35, index[2] - 0.4];
 joints[9] = [0, 1.36, -0.4];
 joints[12] = [middle[0], middle[1] + 1.35, middle[2] - 0.4];
 return joints;
}

function twoHandCircle(center = [0, 1.45, -0.45], r = 0.09) {
 const [cx, cy, cz] = center;
 const left = Array(21).fill(null);
 const right = Array(21).fill(null);
 left[0] = [cx - r * 1.1, cy - r * 0.6, cz + 0.04];
 left[4] = [cx - 0.012, cy - r, cz];
 left[5] = [cx - r, cy, cz];
 left[8] = [cx - 0.012, cy + r, cz];
 left[9] = [cx - r * 0.9, cy + 0.01, cz];

 right[0] = [cx + r * 1.1, cy - r * 0.6, cz + 0.04];
 right[4] = [cx + 0.012, cy - r, cz];
 right[5] = [cx + r, cy, cz];
 right[8] = [cx + 0.012, cy + r, cz];
 right[9] = [cx + r * 0.9, cy + 0.01, cz];
 return [
  {id: 'left', kind: 'hand', handedness: 'left', joints: left},
  {id: 'right', kind: 'hand', handedness: 'right', joints: right},
 ];
}

function rightPinchHand(pos, closed) {
 const [x, y, z] = pos;
 const half = closed ? 0.008 : 0.032;
 const joints = Array(21).fill(null);
 joints[0] = [x, y - 0.08, z + 0.02];
 joints[4] = [x - half, y, z];
 joints[5] = [x - 0.025, y - 0.02, z + 0.01];
 joints[8] = [x + half, y, z];
 joints[9] = [x, y - 0.015, z + 0.01];
 joints[17] = [x + 0.035, y - 0.025, z + 0.01];
 return {id: 'right', kind: 'hand', handedness: 'right', joints, ray: {origin: [x, y, z], direction: [0, 0, -1]}};
}

async function testDefaultDirectSnapFlow() {
 const [
  {default: R}, {XRObjectScene}, {translated}, {surfaceFromPlane}
 ] = await Promise.all([
  import('../ar/vendor/objects/rapier.js'),
  import('../ar/xr/objects/scene.js'),
  import('../ar/spatial/math.js'),
  import('../ar/spatial/placement.js'),
 ]);
 await R.init();

 const audioEvents = [];
 const fakeAudio = {
  updateListener() {},
  updateSnapCharge() {},
  playSnapImpact(info) { audioEvents.push(`impact:${info.kind}`); },
  playStatueHold() {},
  playPortalWarp(pos, to) { audioEvents.push(`warp:${to}`); },
  playLensToggle() {},
  stopCharge() {},
 };
 const motionEntry = {id: 'menggu-dance', kind: 'motion', name: '蒙古舞', defaultHeight: 1.6};
 const scene = new XRObjectScene(R, [motionEntry], {
  virtual: true, show: true, snapMode: 'quick', audio: fakeAudio,
  media: {readMotion: () => ({playbackPosition: 0, time: 0, drawnFrames: 1}), releaseMotion() {}, restartMotion() {}},
 });
 const viewerMatrix = translated(0, 1.6, 0);
 const floorSurface = surfaceFromPlane({id: 'floor', spaceId: 'room', matrix: translated(0, 0, 0), orientation: 'horizontal'}, [0, 1.6, 0]);
 const frame = (time, ...inputs) => scene.frame({time, viewerMatrix, spaceId: 'room', planes: [], inputs});
 const leftHand = (middle = contact) => ({id: 'left', kind: 'hand', handedness: 'left', joints: snapJoints(middle)});

 try {
  frame(0);
  scene.menu = 'show';
  scene.motions.push({
   id: 1, kind: 'motion', entry: motionEntry, token: Symbol('m'), onFloor: true,
   transform: {anchor: {x: 0, y: 0, z: -1.4}, height: 1.6, yaw: 0, surface: floorSurface},
  });
  scene.resetDisplay();

  assert.equal(scene.statueHold, false, 'Statue mode is disabled by default');
  assert.equal(scene.display.phase, 'hidden', 'Starts hidden before snap');

  frame(100, leftHand(contact));
  const reveal = frame(120, leftHand(release));
  assert.equal(reveal.display.phase, 'revealing', 'Snap directly starts entrance');
  assert.ok(audioEvents.includes('impact:summon'));

  let t = 120;
  for (let i = 0; i < 60; i++) frame(t += 60);
  assert.equal(scene.display.phase, 'visible', 'Entrance completes directly into live playback (no statue stop)');
  assert.equal(scene.report().motions[0].playing, true);
 } finally {
  scene.dispose();
 }
}

async function testSeamlessDualClonePortals() {
 const [
  {default: R}, {XRObjectScene}, {demoObject}, {translated, multiply},
  {portalFromSurface, portalTransformMatrix, portalRenderInstances, stepPortals, PORTAL_MIN_EXIT_SPEED},
  {capturePreset, restorePreset},
  {gaussianVertex}
 ] = await Promise.all([
  import('../ar/vendor/objects/rapier.js'),
  import('../ar/xr/objects/scene.js'),
  import('../ar/objects/assets.js'),
  import('../ar/spatial/math.js'),
  import('../ar/xr/objects/portals.js'),
  import('../ar/xr/objects/scene-preset.js'),
  import('../ar/gaussian-renderer.js'),
 ]);
 await R.init();

 // Verify STATIC_INSTANCES shader contains portal clip plane + glowing seam logic.
 const staticSrc = gaussianVertex.replace('#version 300 es', '#version 300 es\n#define STATIC_INSTANCES');
 assert.ok(staticSrc.includes('clipPlane') && staticSrc.includes('clipDist') && staticSrc.includes('clipStyle'));

 const scene = new XRObjectScene(R, [{id: 'ball', kind: 'object', name: '对照球', demo: true}], {
  virtual: true, media: {}, load: async item => demoObject(item.id),
 });
 const viewerMatrix = translated(0, 1.6, 0);
 const frame = time => scene.frame({time, viewerMatrix, spaceId: 'room', planes: [], inputs: []});

 try {
  frame(0);
  const portalA = portalFromSurface('a', [-0.6, 0, -1.2], {normal: [0, 1, 0], front: [0, 0, -1]}, [0, 1.6, 0]);
  const portalB = portalFromSurface('b', [0.8, 1.0, -1.2], {normal: [-1, 0, 0]}, [0, 1.6, 0]);
  scene.portals = {a: portalA, b: portalB};

  // Verify exact inverse symmetry of portalTransformMatrix(a, b) and portalTransformMatrix(b, a)!
  const ab = portalTransformMatrix(portalA, portalB);
  const ba = portalTransformMatrix(portalB, portalA);
  const prod = multiply(ba, ab);
  for (let i = 0; i < 16; i++) {
   const expected = (i % 5 === 0) ? 1 : 0;
   assert.ok(Math.abs(prod[i] - expected) < 1e-5, `Expected identity at [${i}], got ${prod[i]}`);
  }

  // Place ball halfway through Portal A (center at d=+0.02, bottom already below portal plane).
  const ball = scene.physics.spawn(demoObject('ball'), [-0.6, 0.028, -1.2], [0, 0, 0, 1], 1);
  const rendered = portalRenderInstances(scene.physics.instances, scene.portals);
  assert.equal(rendered.length, 2, 'Prop straddling Portal A renders both primary clipped body AND Portal B clone');
  const [primary, clone] = rendered;
  assert.ok(primary.portalClip && clone.portalClip && clone.isPortalClone);
  // Clone center should be mirrored just behind Portal B's plane (d_B = -0.02 -> x = 0.8 + 0.012 = ~0.812).
  assert.ok(Math.abs(clone.fixedPose[12] - (portalB.center[0] + 0.02)) < 0.02,
   `Clone should emerge seamlessly from Portal B plane, got x=${clone.fixedPose[12]}`);

  // Let ball fall into floor Portal A: collider becomes sensor so it sinks straight through floor without bouncing!
  ball.body.setTranslation({x: -0.6, y: 0.06, z: -1.2}, true);
  ball.body.setLinvel({x: 0, y: -2.2, z: 0}, true);
  let sawSensor = false, warped = null, posAtWarp = null, velAtWarp = null;
  for (let t = 20; t <= 400; t += 20) {
   frame(t);
   if (ball.colliders[0].isSensor()) sawSensor = true;
   if (scene.lastWarp && !warped) {
    warped = {...scene.lastWarp};
    posAtWarp = {...ball.body.translation()};
    velAtWarp = {...ball.body.linvel()};
    break;
   }
  }
  assert.ok(sawSensor, 'Prop entering floor portal switches collider to sensor so it sinks seamlessly instead of bouncing');
  assert.ok(warped && warped.from === 'a' && warped.to === 'b');
  // Zero-seam handoff: emerges right at Portal B plane (x ≈ 0.78), still showing trailing clone on Portal A!
  assert.ok(posAtWarp.x > 0.68 && posAtWarp.x <= portalB.center[0], `Expected zero-seam handoff at Portal B, got x=${posAtWarp.x}`);
  assert.ok(velAtWarp.x < -PORTAL_MIN_EXIT_SPEED * 0.9, `Expected outward exit speed, got vx=${velAtWarp.x}`);
  const afterHandoffRender = portalRenderInstances(scene.physics.instances, scene.portals);
  assert.equal(afterHandoffRender.length, 2, 'Trailing half continues rendering at Portal A while emerging from Portal B');

  // After flying clear of Portal B, solid collision (sensor=false) is automatically restored!
  for (let i = 1; i <= 15; i++) frame(warped.time + i * 20);
  assert.equal(ball.colliders[0].isSensor(), false, 'Solid collider restores cleanly once prop clears exit portal');

  // Portal preset persistence (and legacy presets with statueHold:true must NOT re-enable statue mode).
  const preset = {...capturePreset(scene), statueHold: true};
  assert.ok(preset.portals?.a && preset.portals?.b);
  scene.reset('room');
  scene.entryPose = translated(0, 0, 0);
  await restorePreset(scene, preset, new AbortController().signal);
  assert.equal(scene.statueHold, false, 'Restoring a legacy preset with statueHold:true keeps statue mode disabled');
  assert.ok(scene.portals.a && scene.portals.b);
 } finally {
  scene.dispose();
 }
}

async function testPinchThrowNoVerticalDrop() {
 const [
  {default: R}, {XRObjectScene}, {demoObject}, {translated}
 ] = await Promise.all([
  import('../ar/vendor/objects/rapier.js'),
  import('../ar/xr/objects/scene.js'),
  import('../ar/objects/assets.js'),
  import('../ar/spatial/math.js'),
 ]);
 await R.init();

 const scene = new XRObjectScene(R, [], {virtual: true, media: {}});
 const viewerMatrix = translated(0, 1.6, 0);
 const frame = (time, ...inputs) => scene.frame({time, viewerMatrix, spaceId: 'room', planes: [], inputs});

 try {
  frame(0);
  scene.display = {phase: 'visible', progress: 1, transition: null};
  const ball = scene.physics.spawn(demoObject('ball'), [0, 1.15, -0.5], [0, 0, 0, 1], 1);

  // Case 1: Pinch-grab, swing forward (+X, -Z), then decelerate for 2 frames right as fingers open -> must still throw!
  frame(20, rightPinchHand([0, 1.15, -0.5], false));
  frame(40, rightPinchHand([0, 1.15, -0.5], true));
  assert.ok(scene.held, 'Right-hand pinch grabs the ball');
  frame(60, rightPinchHand([0.04, 1.17, -0.53], true));
  frame(80, rightPinchHand([0.10, 1.20, -0.58], true));
  frame(100, rightPinchHand([0.17, 1.23, -0.64], true));
  // Realistic hand slowdown right before opening fingers:
  frame(120, rightPinchHand([0.18, 1.23, -0.65], true));
  frame(140, rightPinchHand([0.18, 1.23, -0.65], false));
  assert.equal(scene.held, null, 'Opening fingers releases the ball');
  const vThrow = ball.body.linvel();
  assert.ok(vThrow.x > 1.0 && vThrow.z < -0.8, `Pinch throw with pre-release slowdown must NOT drop vertically (got ${JSON.stringify(vThrow)})`);

  // Case 2: Fast pinch swing where hand tracking drops out mid-swing -> must throw instead of vertical zero-velocity drop!
  ball.body.setTranslation({x: 0, y: 1.15, z: -0.5}, true);
  ball.body.setLinvel({x: 0, y: 0, z: 0}, true);
  scene.physics.world.propagateModifiedBodyPositionsToColliders();
  frame(300, rightPinchHand([0, 1.15, -0.5], false));
  frame(320, rightPinchHand([0, 1.15, -0.5], true));
  assert.ok(scene.held);
  frame(340, rightPinchHand([0.06, 1.18, -0.55], true));
  frame(360, rightPinchHand([0.13, 1.22, -0.62], true));
  // Tracking drops completely while hand is swinging fast!
  frame(380);
  assert.equal(scene.held, null);
  const vLost = ball.body.linvel();
  assert.ok(vLost.x > 1.0 && vLost.z < -0.8, `Tracking loss mid-swing must preserve throw velocity (got ${JSON.stringify(vLost)})`);

  // Case 3: Stationary pinch hold + open fingers -> gentle vertical drop (velocity ~0).
  ball.body.setTranslation({x: 0, y: 1.15, z: -0.5}, true);
  ball.body.setLinvel({x: 0, y: 0, z: 0}, true);
  scene.physics.world.propagateModifiedBodyPositionsToColliders();
  frame(600, rightPinchHand([0, 1.15, -0.5], false));
  frame(620, rightPinchHand([0, 1.15, -0.5], true));
  frame(660, rightPinchHand([0, 1.15, -0.5], true));
  frame(700, rightPinchHand([0, 1.15, -0.5], true));
  frame(720, rightPinchHand([0, 1.15, -0.5], false));
  const vStill = ball.body.linvel();
  assert.ok(Math.hypot(vStill.x, vStill.z) < 0.05, `Stationary release drops gently (got ${JSON.stringify(vStill)})`);
 } finally {
  scene.dispose();
 }
}

async function testTwoHandLensAndMenuHold() {
 const [
  {default: R}, {XRObjectScene}, {demoObject}, {translated},
  {twoHandLensRing}, {updateMenuPinch, MENU_HOLD_MS}, {performanceTransform}
 ] = await Promise.all([
  import('../ar/vendor/objects/rapier.js'),
  import('../ar/xr/objects/scene.js'),
  import('../ar/objects/assets.js'),
  import('../ar/spatial/math.js'),
  import('../ar/xr/objects/xray-lens.js'),
  import('../ar/xr/objects/menu-gesture.js'),
  import('../ar/xr/objects/performance.js'),
 ]);
 await R.init();

 assert.equal(performanceTransform({anchor: {x: 0, y: 0, z: -1}, height: 1.6, yaw: 0}, 'palm', [0, 1.2, -0.4], [0, 1.6, 0]).height, 0.15, 'Palm dancer height is 15 cm');

 const [leftCircle, rightCircle] = twoHandCircle([0.04, 1.48, -0.45], 0.09);
 assert.ok(twoHandLensRing(leftCircle.joints, rightCircle.joints, [0, 1.6, 0]));

 const scene = new XRObjectScene(R, [], {virtual: true, media: {}});
 const viewerMatrix = translated(0, 1.6, 0);
 try {
  scene.frame({time: 0, viewerMatrix, spaceId: 'room', planes: [], inputs: []});
  scene.physics.spawn(demoObject('ball'), [0, 1.1, -1.1], [0, 0, 0, 1], 1);
  scene.display = {phase: 'visible', progress: 1, transition: null};
  const withCircle = scene.frame({time: 40, viewerMatrix, spaceId: 'room', planes: [], inputs: [leftCircle, rightCircle]});
  assert.ok(withCircle.lens && withCircle.lens.mode === 1, 'Two-hand circle lens activates for static 3DGS objects');
 } finally {
  scene.dispose();
 }

 assert.ok(MENU_HOLD_MS >= 1800);
 const pinchJoints = gap => {
  const j = Array(21).fill(null);
  j[0] = [0, 1.2, -0.35]; j[4] = [0, 1.3, -0.35]; j[8] = [gap, 1.3, -0.35];
  return j;
 };
 let state = updateMenuPinch(null, pinchJoints(0.06), 0);
 for (let t = 40; t <= 1100; t += 40) state = updateMenuPinch(state, pinchJoints(0.012), t);
 assert.equal(state.phase, 'holding');
 for (let t = 1140; t <= 1900; t += 40) state = updateMenuPinch(state, pinchJoints(0.012), t);
 assert.equal(state.phase, 'latched');
}

async function testStageLightingAndDust() {
 const [
  {default: R}, {XRObjectScene}, {demoObject}, {translated},
  {stageLightState, sampleAmbientDust, DUST_COUNT},
  {gaussianVertex}, {buttons}
 ] = await Promise.all([
  import('../ar/vendor/objects/rapier.js'),
  import('../ar/xr/objects/scene.js'),
  import('../ar/objects/assets.js'),
  import('../ar/spatial/math.js'),
  import('../ar/xr/objects/stage-lighting.js'),
  import('../ar/gaussian-renderer.js'),
  import('../ar/xr/objects/panel.js'),
 ]);
 await R.init();

 // Verify dynamic rim & bounce shader uniforms/function exist in 4DGS vertex shader.
 for (const token of ['uStageLight', 'uStageClock', 'uStagePulse', 'vec3 applyStageLighting(']) {
  assert.ok(gaussianVertex.includes(token), `Vertex shader missing ${token}`);
 }

 // Verify stageLightState toggle & snap surge decay.
 assert.equal(stageLightState(false, 1000, 900, 1).enabled, false);
 const active = stageLightState(true, 1000, 900, 1);
 assert.equal(active.enabled, true);
 assert.ok(active.pulse > 0.5 && active.pulse <= 1, `Expected strong snap surge at +100ms, got ${active.pulse}`);
 assert.equal(stageLightState(true, 5000, 900, 1).pulse, 0, 'Snap surge decays cleanly back to 0');

 // Verify ambient dust motes include both cool cyan & warm gold tones and expand outward on snap gust.
 const calm = sampleAmbientDust({x: 0, y: 0, z: -1.5}, 1.6, 2.0, 0, true);
 const gust = sampleAmbientDust({x: 0, y: 0, z: -1.5}, 1.6, 2.0, 0.9, true);
 assert.equal(calm.length, DUST_COUNT);
 assert.ok(calm.some(m => m.tone === 'cool') && calm.some(m => m.tone === 'warm'), 'Dust reflects both cool and warm stage lights');
 const avgRadius = list => list.reduce((s, m) => s + Math.hypot(m.pos[0], m.pos[2] + 1.5), 0) / list.length;
 assert.ok(avgRadius(gust) > avgRadius(calm) + 0.15, 'Snap pulse swirls dust motes outward');

 // Verify live toggle in XRObjectScene and spatial panel button.
 const scene = new XRObjectScene(R, [], {virtual: true, media: {}});
 const viewerMatrix = translated(0, 1.6, 0);
 try {
  scene.frame({time: 0, viewerMatrix, spaceId: 'room', planes: [], inputs: []});
  scene.physics.spawn(demoObject('ball'), [0, 1, -1.2], [0, 0, 0, 1], 1);
  scene.display = {phase: 'visible', progress: 1, transition: null};
  assert.equal(scene.stageLight, false);
  scene.action({id: 'performance:stage-light', enabled: true});
  assert.equal(scene.stageLight, true, 'Panel button toggles stageLight ON');
  const frameOn = scene.frame({time: 500, viewerMatrix, spaceId: 'room', planes: [], inputs: []});
  assert.equal(frameOn.stageLight.enabled, true);
  scene.menu = 'effects'; scene.effectTab = 'performance';
  assert.ok(buttons(scene.ui).some(b => b.id === 'performance:stage-light'), 'Performance tab exposes stage light toggle');
  scene.action({id: 'performance:stage-light', enabled: true});
  assert.equal(scene.stageLight, false, 'Panel button toggles stageLight OFF');
 } finally {
  scene.dispose();
 }
}

(async () => {
 await testDefaultDirectSnapFlow();
 await testSeamlessDualClonePortals();
 await testPinchThrowNoVerticalDrop();
 await testTwoHandLensAndMenuHold();
 await testStageLightingAndDust();
 console.log('PASS: direct snap flow, seamless half-in/half-out dual-clone portals, pinch-throw peak velocity, two-hand circle lens, dynamic stage lighting & dust, and 1800ms menu hold');
})().catch(error => {
 console.error(error);
 process.exit(1);
});

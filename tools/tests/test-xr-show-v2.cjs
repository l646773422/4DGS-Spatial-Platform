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
  import('../../ar/vendor/objects/rapier.js'),
  import('../../ar/xr/objects/scene.js'),
  import('../../ar/spatial/math.js'),
  import('../../ar/spatial/placement.js'),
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
  const [{EFFECTS}, {FX_MODE_SPREAD}] = await Promise.all([
   import('../../ar/xr/objects/effects.js'),
   import('../../ar/gaussian-effects.js'),
  ]);
  const spreadPreset = EFFECTS.entrance.find(item => item.id === 'spread');
  assert.ok(spreadPreset && spreadPreset.mode === FX_MODE_SPREAD && spreadPreset.label === '稀疏点云补全', 'Spread entrance preset is registered');

  frame(0);
  scene.menu = 'effects';
  scene.effectTab = 'entrance';
  scene.action({id: 'effect:spread', enabled: true});
  assert.equal(scene.effects.entrance, 'spread', 'Selecting spread updates scene entrance effect');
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
  assert.equal(reveal.display.transition?.id, 'spread', 'Snap uses selected spread entrance transition');
  assert.ok(audioEvents.includes('impact:summon'));

  let t = 120;
  for (let i = 0; i < 70; i++) frame(t += 60);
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
  import('../../ar/vendor/objects/rapier.js'),
  import('../../ar/xr/objects/scene.js'),
  import('../../ar/objects/assets.js'),
  import('../../ar/spatial/math.js'),
  import('../../ar/xr/objects/portals.js'),
  import('../../ar/xr/objects/scene-preset.js'),
  import('../../ar/gaussian-renderer.js'),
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
  import('../../ar/vendor/objects/rapier.js'),
  import('../../ar/xr/objects/scene.js'),
  import('../../ar/objects/assets.js'),
  import('../../ar/spatial/math.js'),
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
  {twoHandLensRing}, {palmMenuAnchor}, {performanceTransform}
 ] = await Promise.all([
  import('../../ar/vendor/objects/rapier.js'),
  import('../../ar/xr/objects/scene.js'),
  import('../../ar/objects/assets.js'),
  import('../../ar/spatial/math.js'),
  import('../../ar/xr/objects/xray-lens.js'),
  import('../../ar/xr/objects/menu-gesture.js'),
  import('../../ar/xr/objects/performance.js'),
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
  assert.ok(withCircle.lens.open > 0 && withCircle.lens.open < 0.4, 'Lens starts smooth iris-open transition instead of popping');
  assert.ok(withCircle.lens.radius < withCircle.lens.baseRadius * 0.6, 'Opening lens radius begins contracted');
  let t = 40;
  for (let i = 0; i < 16; i++) scene.frame({time: (t += 30), viewerMatrix, spaceId: 'room', planes: [], inputs: [leftCircle, rightCircle]});
  const fullyOpen = scene.frame({time: (t += 30), viewerMatrix, spaceId: 'room', planes: [], inputs: [leftCircle, rightCircle]});
  assert.equal(fullyOpen.lens.open, 1, 'Lens reaches full open state smoothly');

  // Separate hands -> survives tracking grace, then smoothly contracts & fades out over LENS_CLOSE_MS!
  for (let i = 0; i < 8; i++) scene.frame({time: (t += 30), viewerMatrix, spaceId: 'room', planes: [], inputs: []});
  const closing = scene.frame({time: (t += 30), viewerMatrix, spaceId: 'room', planes: [], inputs: []});
  assert.ok(closing.lens && closing.lens.open > 0 && closing.lens.open < 1, 'Lens smoothly closes instead of vanishing abruptly');
  for (let i = 0; i < 12; i++) scene.frame({time: (t += 30), viewerMatrix, spaceId: 'room', planes: [], inputs: []});
  const closed = scene.frame({time: (t += 30), viewerMatrix, spaceId: 'room', planes: [], inputs: []});
  assert.equal(closed.lens, null, 'Lens vanishes cleanly after close transition completes');
 } finally {
  scene.dispose();
 }

 // Verify Scheme A: Left palm turned toward face shows menu button; right index poke toggles menu with zero false triggers.
 const makeOpenLeftPalm = (center, facing = 'face', curled = false) => {
  const [cx, cy, cz] = center;
  const j = Array(21).fill(null);
  const s = curled ? 0.3 : 1;
  if (facing === 'face') {
   // Palm facing +Z (toward viewer at origin), fingers pointing +Y, index on -X, little on +X.
   j[0] = [cx, cy - 0.08, cz];
   for (let f = 0; f < 4; f++) {
    const base = 5 + f * 4, x = cx + (f - 1.5) * 0.022;
    j[base] = [x, cy, cz];
    j[base + 1] = [x, cy + 0.03 * s, cz + (curled ? 0.02 : 0)];
    j[base + 2] = [x, cy + 0.055 * s, cz + (curled ? 0.03 : 0)];
    j[base + 3] = [x, cy + 0.078 * s, cz + (curled ? 0.015 : 0)];
   }
  } else if (facing === 'up') {
   // Palm facing +Y (palm dancer pose), fingers pointing -Z.
   j[0] = [cx, cy, cz + 0.08];
   for (let f = 0; f < 4; f++) {
    const base = 5 + f * 4, x = cx + (f - 1.5) * 0.022;
    j[base] = [x, cy, cz];
    j[base + 1] = [x, cy, cz - 0.03];
    j[base + 2] = [x, cy, cz - 0.055];
    j[base + 3] = [x, cy, cz - 0.078];
   }
  } else {
   // Palm facing away (-Z).
   j[0] = [cx, cy - 0.08, cz];
   for (let f = 0; f < 4; f++) {
    const base = 5 + f * 4, x = cx - (f - 1.5) * 0.022;
    j[base] = [x, cy, cz];
    j[base + 1] = [x, cy + 0.03, cz];
    j[base + 2] = [x, cy + 0.055, cz];
    j[base + 3] = [x, cy + 0.078, cz];
   }
  }
  return j;
 };

 assert.ok(palmMenuAnchor(makeOpenLeftPalm([-0.15, 1.52, -0.42], 'face'), viewerMatrix), 'Upright vertical left palm facing face activates menu anchor');
 assert.equal(palmMenuAnchor(makeOpenLeftPalm([-0.15, 1.52, -0.42], 'up'), viewerMatrix), null, 'Palm facing up (palm dancer) must NOT trigger menu');
 assert.equal(palmMenuAnchor(makeOpenLeftPalm([-0.15, 1.25, -0.35], 'up'), viewerMatrix), null, 'Flat horizontal palm held below eyes (looking down at palm) must NOT trigger menu');
 assert.equal(palmMenuAnchor(makeOpenLeftPalm([-0.15, 1.52, -0.42], 'away'), viewerMatrix), null, 'Palm facing away must NOT trigger menu');
 assert.equal(palmMenuAnchor(makeOpenLeftPalm([-0.15, 0.9, -0.3], 'face'), viewerMatrix), null, 'Hand lowered near hip must NOT trigger menu');
 assert.equal(palmMenuAnchor(makeOpenLeftPalm([-0.15, 1.52, -0.42], 'face', true), viewerMatrix), null, 'Curled/fist hand must NOT trigger menu');

 const menuScene = new XRObjectScene(R, [], {virtual: true, media: {}});
 try {
  const leftFace = {id: 'left', kind: 'hand', handedness: 'left', joints: makeOpenLeftPalm([-0.15, 1.52, -0.42], 'face')};
  const rightPoke = tip => {
   const j = Array(21).fill(null);
   j[0] = [tip[0] + 0.08, tip[1] - 0.06, tip[2] + 0.06];
   j[8] = tip;
   return {id: 'right', kind: 'hand', handedness: 'right', joints: j};
  };
  let mt = 0;
  let shown;
  for (let i = 0; i < 10; i++) shown = menuScene.frame({time: (mt += 30), viewerMatrix, spaceId: 'room', planes: [], inputs: [leftFace]});
  assert.ok(shown.palmMenu && shown.palmMenu.open >= 0.9, 'Palm menu button smoothly appears above left palm');
  assert.equal(menuScene.presentation, false);

  // Poke the hovering button with right index fingertip -> hides panel once!
  const btnPos = shown.palmMenu.position;
  const poked = menuScene.frame({time: (mt += 30), viewerMatrix, spaceId: 'room', planes: [], inputs: [leftFace, rightPoke(btnPos)]});
  assert.equal(menuScene.presentation, true, 'Right index poke hides the menu panel');
  assert.ok(poked.palmMenu.pulse > 0.8, 'Poking palm button triggers confirmation ripple');
  // Holding fingertip on button does NOT double-toggle.
  menuScene.frame({time: (mt += 30), viewerMatrix, spaceId: 'room', planes: [], inputs: [leftFace, rightPoke(btnPos)]});
  assert.equal(menuScene.presentation, true, 'Holding fingertip latched does not double-toggle');

  // Pull finger away past release distance + cooldown, then poke again -> restores panel!
  for (let i = 0; i < 18; i++) menuScene.frame({time: (mt += 30), viewerMatrix, spaceId: 'room', planes: [], inputs: [leftFace, rightPoke([btnPos[0] + 0.14, btnPos[1], btnPos[2]])]});
  menuScene.frame({time: (mt += 30), viewerMatrix, spaceId: 'room', planes: [], inputs: [leftFace, rightPoke(btnPos)]});
  assert.equal(menuScene.presentation, false, 'Second poke restores the menu panel');
 } finally {
  menuScene.dispose();
 }
}

async function testStageLightingAndDust() {
 const [
  {default: R}, {XRObjectScene}, {demoObject}, {translated},
  {stageLightState, sampleAmbientDust, DUST_COUNT},
  {gaussianVertex}, {buttons}
 ] = await Promise.all([
  import('../../ar/vendor/objects/rapier.js'),
  import('../../ar/xr/objects/scene.js'),
  import('../../ar/objects/assets.js'),
  import('../../ar/spatial/math.js'),
  import('../../ar/xr/objects/stage-lighting.js'),
  import('../../ar/gaussian-renderer.js'),
  import('../../ar/xr/objects/panel.js'),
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

async function testPersistentCacheAndProceduralShaders() {
 const [
  {AssetSource},
  {portalFragment},
  {snapChargeFragment},
 ] = await Promise.all([
  import('../../ar/asset-source.js'),
  import('../../ar/xr/objects/portal-renderer.js'),
  import('../../ar/xr/objects/snap-charge-effect.js'),
 ]);

 // Verify both new GLSL shaders use NaN-safe sq() and contain expected uniforms.
 assert.ok(portalFragment.includes('uParallax') && portalFragment.includes('uWarp') && portalFragment.includes('uHighlight') && portalFragment.includes('uReveal') && portalFragment.includes('scanGlow') && !portalFragment.includes('pow('),
  'Portal GLSL shader uses parallax, warp, highlight, holographic scan reveal and NaN-safe sq()');
 assert.ok(snapChargeFragment.includes('uProgress') && snapChargeFragment.includes('uTime') && snapChargeFragment.includes('uLayer') && snapChargeFragment.includes('evalWisp') && !snapChargeFragment.includes(',2.)'),
  'Snap charge GLSL shader evaluates 3D layered tendrils continuously with NaN-safe sq()');

 // Verify persistent Cache Storage caches 4DGS .ftc downloads across sessions and respects reload!
 const store = new Map();
 const origCaches = globalThis.caches;
 globalThis.caches = {
  async open() {
   return {
    async match(key) { return store.has(key) ? new Response(store.get(key).slice(0)) : undefined; },
    async put(key, response) { store.set(key, await response.arrayBuffer()); },
   };
  },
 };
 try {
  const content = {id: 'cached-demo', name: 'Demo', configUrl: 'https://example.test/demo/config.json'};
  const config = {asset: './model.ftc', sha256: 'b'.repeat(64), referenceHeight: 1.6, pivot: [0, 0, 0], sourceRight: [1, 0, 0], sourceUp: [0, 1, 0], sourceFront: [0, 0, 1]};
  let modelFetches = 0;
  const mockFetch = async url => {
   if (String(url).endsWith('config.json')) return Response.json(config);
   modelFetches++;
   return new Response(new Uint8Array([9, 8, 7, 6]), {headers: {'Content-Length': '4'}});
  };

  // First load: downloads once and populates persistent cache.
  const first = new AssetSource(content, {fetchImpl: mockFetch, persistentCache: true, delays: [0]});
  assert.deepEqual([...new Uint8Array((await first.promise).buffer)], [9, 8, 7, 6]);
  assert.equal(modelFetches, 1, 'First load downloads .ftc once');
  await new Promise(r => setTimeout(r, 10));
  assert.equal(store.size, 1, 'Downloaded .ftc is persisted in Cache Storage');

  // Second load: hits persistent cache with ZERO model network fetches!
  const second = new AssetSource(content, {fetchImpl: mockFetch, persistentCache: true, delays: [0]});
  assert.deepEqual([...new Uint8Array((await second.promise).buffer)], [9, 8, 7, 6]);
  assert.equal(modelFetches, 1, 'Second load serves .ftc straight from persistent local cache');

  // Explicit reload bypasses cache and re-fetches.
  const reloaded = new AssetSource(content, {fetchImpl: mockFetch, persistentCache: true, cache: 'reload', delays: [0]});
  await reloaded.promise;
  assert.equal(modelFetches, 2, 'Reload cache mode forces fresh download');
 } finally {
  if (origCaches === undefined) delete globalThis.caches;
  else globalThis.caches = origCaches;
 }
}

async function testPortal6DoFGrabAndRayPinchFeedback() {
 const [
  {default: R}, {XRObjectScene}, {demoObject}, {translated},
  {dot, norm, sub, unit}
 ] = await Promise.all([
  import('../../ar/vendor/objects/rapier.js'),
  import('../../ar/xr/objects/scene.js'),
  import('../../ar/objects/assets.js'),
  import('../../ar/spatial/math.js'),
  import('../../ar/objects/hand-space.js'),
 ]);
 await R.init();

 const scene = new XRObjectScene(R, [], {virtual: true, media: {}});
 const viewerMatrix = translated(0, 1.6, 0);
 const makeHand = (pos, gap, pitchRad = 0, rayTarget = null) => {
  const [x, y, z] = pos, half = gap / 2;
  const c = Math.cos(pitchRad), s = Math.sin(pitchRad);
  const rot = ([dx, dy, dz]) => [x + dx, y + dy * c - dz * s, z + dy * s + dz * c];
  const joints = Array(21).fill(null);
  joints[0] = rot([0, -0.08, 0.02]);
  joints[4] = rot([-half, 0, 0]);
  joints[5] = rot([-0.025, -0.02, 0.01]);
  joints[8] = rot([half, 0, 0]);
  joints[9] = rot([0, -0.015, 0.01]);
  joints[17] = rot([0.035, -0.025, 0.01]);
  const direction = rayTarget ? unit(sub(rayTarget, [x, y, z])) : [0, 0, -1];
  return {id: 'right', kind: 'hand', handedness: 'right', joints, ray: {origin: [x, y, z], direction}};
 };

 try {
  scene.frame({time: 0, viewerMatrix, spaceId: 'room', planes: [], inputs: []});
  scene.menu = 'portals';
  scene.action({id: 'portal:place-a', enabled: true});

  // Aim into open mid-air (no plane hit) -> should preview a floating portal!
  const aimOpen = scene.frame({time: 20, viewerMatrix, spaceId: 'room', planes: [], inputs: [makeHand([-0.2, 1.35, -0.35], 0.06)]});
  assert.ok(aimOpen.portalPreview && aimOpen.portalPreview.id === 'a', 'Placing portal in open mid-air previews floating portal');
  assert.equal(aimOpen.rays[0].pinched, false);

  // Fingers closing -> pinchClose rises smoothly before pinch triggers.
  const closing = scene.frame({time: 40, viewerMatrix, spaceId: 'room', planes: [], inputs: [makeHand([-0.2, 1.35, -0.35], 0.036)]});
  assert.ok(closing.rays[0].pinchClose > 0.5 && !closing.rays[0].pinched, 'Ray endpoint reports closing anticipation');

  // Pinch -> places floating Portal A + fires pinchPulse confirmation on ray endpoint + starts holographic scan-in!
  const placed = scene.frame({time: 60, viewerMatrix, spaceId: 'room', planes: [], inputs: [makeHand([-0.2, 1.35, -0.35], 0.014)]});
  assert.ok(scene.portals.a, 'Pinch places floating Portal A in mid-air');
  assert.ok(scene.portals.a.reveal < 0.2, 'Newly placed portal begins holographic scan-in from 0');
  assert.equal(placed.rays[0].pinched, true, 'Ray endpoint reports pinched=true');
  assert.equal(placed.rays[0].pinchPulse, 1, 'Pinch frame triggers full confirmation ripple pulse');

  // Advance scan-in to full materialization.
  let pt = 60;
  for (let i = 0; i < 20; i++) scene.frame({time: (pt += 40), viewerMatrix, spaceId: 'room', planes: [], inputs: []});
  assert.equal(scene.portals.a.reveal, 1, 'Portal completes holographic scan-in to reveal=1');

  // Cancel pending B so we can grab and rotate Portal A in 6DoF!
  scene.pendingPortal = null;
  const origCenter = [...scene.portals.a.center];
  const origNormal = [...scene.portals.a.normal];

  // Open fingers while aiming right at Portal A, then pinch to grab it.
  scene.frame({time: (pt += 40), viewerMatrix, spaceId: 'room', planes: [], inputs: [makeHand([origCenter[0], origCenter[1], origCenter[2] + 0.5], 0.06, 0)]});
  const grabbed = scene.frame({time: (pt += 20), viewerMatrix, spaceId: 'room', planes: [], inputs: [makeHand([origCenter[0], origCenter[1], origCenter[2] + 0.5], 0.014, 0)]});
  assert.equal(grabbed.portalHighlight.held, 'a', 'Right-hand pinch grabs Portal A');

  // Move hand +0.25m right and pitch wrist 45 deg -> Portal A translates AND tilts obliquely in 3D space!
  scene.frame({time: (pt += 20), viewerMatrix, spaceId: 'room', planes: [], inputs: [makeHand([origCenter[0] + 0.25, origCenter[1] + 0.1, origCenter[2] + 0.5], 0.014, Math.PI / 4)]});
  assert.ok(scene.portals.a.center[0] > origCenter[0] + 0.2, 'Grabbing portal translates it smoothly');
  assert.ok(Math.abs(dot(scene.portals.a.normal, origNormal)) < 0.85, 'Rotating hand tilts portal to an oblique 3D angle');
  assert.ok(Math.abs(norm(scene.portals.a.normal) - 1) < 1e-4 && Math.abs(dot(scene.portals.a.right, scene.portals.a.normal)) < 1e-4, 'Tilted portal basis stays orthonormal');

  // Open fingers -> releases portal at its new oblique 3D pose!
  scene.frame({time: (pt += 20), viewerMatrix, spaceId: 'room', planes: [], inputs: [makeHand([origCenter[0] + 0.25, origCenter[1] + 0.1, origCenter[2] + 0.5], 0.06, Math.PI / 4)]});
  assert.equal(scene.heldPortal, null, 'Opening fingers releases grabbed portal');

  // Verify Bug 3 fix: home + touch mode disables distant ray portal control while keeping near-touch;
  // ray mode enables distant portal control; show and presentation lock portals completely (near and ray).
  scene.physics.spawn(demoObject('ball'), [-2, 0.5, -3], [0, 0, 0, 1], 1);
  const curCenter = [...scene.portals.a.center];
  const curNormal = [...scene.portals.a.normal];
  // Aim from left side (x=-0.35) so the ray hits Portal A without crossing the right-side HUD panel.
  const farOrigin = [-0.35, curCenter[1], curCenter[2] + 0.5];
  scene.display = {phase: 'visible', progress: 1, transition: null};
  scene.menu = 'home';
  scene.mode = 'touch';
  const farAim = scene.frame({time: (pt += 20), viewerMatrix, spaceId: 'room', planes: [], inputs: [makeHand(farOrigin, 0.06, 0, curCenter)]});
  assert.equal(farAim.portalHighlight.aimed, null, 'Home touch mode does not aim portals from afar');
  assert.equal(farAim.rays[0].portalHit, false, 'Home touch ray does not highlight portals from afar');
  scene.frame({time: (pt += 20), viewerMatrix, spaceId: 'room', planes: [], inputs: [makeHand(farOrigin, 0.014, 0, curCenter)]});
  assert.equal(scene.heldPortal, null, 'Home touch mode blocks distant ray portal grab');

  // Near-touch grab still works in home + touch edit mode.
  scene.frame({time: (pt += 20), viewerMatrix, spaceId: 'room', planes: [], inputs: [makeHand([curCenter[0], curCenter[1], curCenter[2] + 0.06], 0.06, 0)]});
  scene.frame({time: (pt += 20), viewerMatrix, spaceId: 'room', planes: [], inputs: [makeHand([curCenter[0], curCenter[1], curCenter[2] + 0.06], 0.014, 0)]});
  assert.equal(scene.heldPortal?.portalId, 'a', 'Home touch mode still allows near-touch portal grab during editing');
  scene.frame({time: (pt += 20), viewerMatrix, spaceId: 'room', planes: [], inputs: [makeHand([curCenter[0], curCenter[1], curCenter[2] + 0.06], 0.06, 0)]});
  assert.equal(scene.heldPortal, null);

  // Explicit ray mode allows distant portal grab during editing; toggling presentation drops heldPortal immediately.
  scene.mode = 'ray';
  scene.frame({time: (pt += 20), viewerMatrix, spaceId: 'room', planes: [], inputs: [makeHand(farOrigin, 0.06, 0, curCenter)]});
  scene.frame({time: (pt += 20), viewerMatrix, spaceId: 'room', planes: [], inputs: [makeHand(farOrigin, 0.014, 0, curCenter)]});
  assert.equal(scene.heldPortal?.portalId, 'a', 'Ray edit mode allows distant portal grab');
  scene.action({id: 'presentation', enabled: true});
  assert.equal(scene.heldPortal, null, 'Entering presentation releases held portal immediately');
  scene.frame({time: (pt += 20), viewerMatrix, spaceId: 'room', planes: [], inputs: [makeHand([curCenter[0], curCenter[1], curCenter[2] + 0.06], 0.06, 0)]});
  scene.frame({time: (pt += 20), viewerMatrix, spaceId: 'room', planes: [], inputs: [makeHand([curCenter[0], curCenter[1], curCenter[2] + 0.06], 0.014, 0)]});
  assert.equal(scene.heldPortal, null, 'Presentation mode blocks near-touch portal grab');

  // Show mode locks portals even if show menu is open (presentation=false).
  scene.presentation = false;
  scene.show = true;
  scene.menu = 'show';
  scene.display = {phase: 'visible', progress: 1, transition: null};
  const showAim = scene.frame({time: (pt += 20), viewerMatrix, spaceId: 'room', planes: [], inputs: [makeHand(farOrigin, 0.06, 0, curCenter)]});
  assert.equal(showAim.portalHighlight.aimed, null, 'Show mode does not highlight portals');
  assert.equal(showAim.rays[0].portalHit, false);
  scene.frame({time: (pt += 20), viewerMatrix, spaceId: 'room', planes: [], inputs: [makeHand(farOrigin, 0.014, 0, curCenter)]});
  assert.equal(scene.heldPortal, null, 'Show mode blocks distant ray portal grab');
  scene.frame({time: (pt += 20), viewerMatrix, spaceId: 'room', planes: [], inputs: [makeHand([curCenter[0], curCenter[1], curCenter[2] + 0.06], 0.06, 0)]});
  scene.frame({time: (pt += 20), viewerMatrix, spaceId: 'room', planes: [], inputs: [makeHand([curCenter[0], curCenter[1], curCenter[2] + 0.06], 0.014, 0)]});
  assert.equal(scene.heldPortal, null, 'Show mode blocks near-touch portal grab');
  assert.deepEqual(scene.portals.a.center, curCenter, 'Locked portal center does not move in show mode');
  assert.deepEqual(scene.portals.a.normal, curNormal, 'Locked portal normal does not tilt in show mode');
  scene.show = false;
  scene.menu = 'portals';

  // Clear portal -> triggers reverse holographic scan-out in exitingPortals until reveal hits 0!
  scene.action({id: 'portal:clear', enabled: true});
  assert.equal(scene.portals.a, null, 'Active portal slot clears immediately');
  assert.equal(scene.exitingPortals.length, 1, 'Cleared portal enters reverse holographic scan-out queue');
  const midOut = scene.frame({time: (pt += 80), viewerMatrix, spaceId: 'room', planes: [], inputs: []});
  assert.ok(midOut.exitingPortals[0].reveal > 0 && midOut.exitingPortals[0].reveal < 1, 'Exiting portal reverse-scans smoothly');
  for (let i = 0; i < 16; i++) scene.frame({time: (pt += 40), viewerMatrix, spaceId: 'room', planes: [], inputs: []});
  assert.equal(scene.exitingPortals.length, 0, 'Exiting portal cleans up automatically after reverse scan completes');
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
 await testPersistentCacheAndProceduralShaders();
 await testPortal6DoFGrabAndRayPinchFeedback();
 console.log('PASS: direct snap flow, seamless portals + 6DoF grab & oblique tilt, ray pinch endpoint feedback, pinch-throw peak velocity, two-hand lens, stage lighting, persistent cache, and 1800ms menu hold');
})().catch(error => {
 console.error(error);
 process.exit(1);
});

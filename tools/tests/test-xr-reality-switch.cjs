const assert = require('node:assert/strict');

function makeFacingPalm(side, center, {orientation = 'facing', extScale = 1} = {}) {
 const [cx, cy, cz] = center;
 const j = Array(21).fill(null);
 if (orientation === 'facing') {
  // Upright palm facing sideways inward (+X for left, -X for right), fingers pointing +Y, thumb toward +Z (viewer).
  j[0] = [cx, cy - 0.085, cz];
  for (let f = 0; f < 4; f++) {
   const base = 5 + f * 4;
   const z = cz + (1.5 - f) * 0.022;
   j[base] = [cx, cy, z];
   j[base + 1] = [cx, cy + 0.03 * extScale, z];
   j[base + 2] = [cx, cy + 0.055 * extScale, z];
   j[base + 3] = [cx, cy + 0.078 * extScale, z];
  }
  j[4] = [cx, cy + 0.01, cz + 0.055];
 } else if (orientation === 'up') {
  // Palm-up pose (like palm dancer): fingers forward (-Z), thumb outward.
  j[0] = [cx, cy, cz + 0.08];
  const dir = side === 'left' ? -1 : 1;
  for (let f = 0; f < 4; f++) {
   const base = 5 + f * 4;
   const x = cx + dir * (1.5 - f) * 0.022;
   j[base] = [x, cy, cz];
   j[base + 1] = [x, cy, cz - 0.03];
   j[base + 2] = [x, cy, cz - 0.055];
   j[base + 3] = [x, cy, cz - 0.078];
  }
  j[4] = [cx + dir * 0.055, cy + 0.01, cz];
 } else if (orientation === 'face') {
  // Upright palm facing viewer (+Z, like palmMenuAnchor).
  j[0] = [cx, cy - 0.08, cz];
  for (let f = 0; f < 4; f++) {
   const base = 5 + f * 4;
   const x = cx + (f - 1.5) * 0.022;
   j[base] = [x, cy, cz];
   j[base + 1] = [x, cy + 0.03, cz];
   j[base + 2] = [x, cy + 0.055, cz];
   j[base + 3] = [x, cy + 0.078, cz];
  }
 }
 return {id: side, kind: 'hand', handedness: side, joints: j};
}

function twoHandCircle(center = [0, 1.52, -0.45], r = 0.09) {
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

function rightRayHand(pos, origin, dir, closed) {
 const [x, y, z] = pos;
 const half = closed ? 0.008 : 0.032;
 const joints = Array(21).fill(null);
 joints[0] = [x, y - 0.08, z + 0.02];
 joints[4] = [x - half, y, z];
 joints[5] = [x - 0.025, y - 0.02, z + 0.01];
 joints[8] = [x + half, y, z];
 joints[9] = [x, y - 0.015, z + 0.01];
 joints[17] = [x + 0.035, y - 0.025, z + 0.01];
 return {id: 'right', kind: 'hand', handedness: 'right', joints, ray: {origin, direction: dir}};
}

function rightPokeHand(tip) {
 const joints = Array(21).fill(null);
 joints[0] = [tip[0] + 0.06, tip[1] + 0.14, tip[2] + 0.12];
 joints[5] = [tip[0] + 0.03, tip[1] + 0.07, tip[2] + 0.04];
 joints[8] = [...tip];
 joints[12] = [tip[0] + 0.02, tip[1] + 0.05, tip[2] + 0.04];
 return {id: 'right', kind: 'hand', handedness: 'right', joints};
}

function snapHand(closed) {
 const j = Array(21).fill(null);
 j[0] = [-0.01, 1.28, -0.4];
 j[4] = [-0.015, 1.397, -0.361];
 j[8] = [0.026, 1.423, -0.38];
 j[9] = [0, 1.36, -0.4];
 j[12] = closed ? [0.004, 1.394, -0.362] : [-0.004, 1.338, -0.382];
 return {id: 'left', kind: 'hand', handedness: 'left', joints: j};
}

(async () => {
 const [
  {default: R},
  {XRObjectScene},
  {demoObject},
  {CONSOLE_ENTRY, consoleButtonWorld},
  {capturePreset, validatePreset, restorePreset},
  {translated},
  {buttons},
  {rectangularPlane},
  {BUILTIN_ENVIRONMENTS, VR_OPEN_MS, VR_CLOSE_MS},
 ] = await Promise.all([
  import('../../ar/vendor/objects/rapier.js'),
  import('../../ar/xr/objects/scene.js'),
  import('../../ar/objects/assets.js'),
  import('../../ar/xr/objects/console.js'),
  import('../../ar/xr/objects/scene-preset.js'),
  import('../../ar/spatial/math.js'),
  import('../../ar/xr/objects/panel.js'),
  import('../../ar/xr/objects/room.js'),
  import('../../ar/xr/objects/vr-environment.js'),
 ]);
 await R.init();

 const environments = [
  BUILTIN_ENVIRONMENTS[0],
  {...BUILTIN_ENVIRONMENTS[1], id: 'snow-sunrise', name: '雪原日出', short: '雪原日出'},
  BUILTIN_ENVIRONMENTS[1],
 ];
 const cup = demoObject('cup');
 const floorPlane = {...rectangularPlane('floor', translated(0, 0, 0), 3, 3, 'floor'), spaceId: 'room'};
 const viewerMatrix = translated(0, 1.6, 0);
 const scenes = [];

 try {
  // 1. Placeable console asset lifecycle: library -> stage -> floor place -> tune -> adjustFloor -> move -> save/restore -> remove.
  const audioLog = [];
  const fakeAudio = {
   updateListener() {},
   updateSnapCharge() {},
   playSnapImpact() {},
   playDimensionRift({entering}) { audioLog.push(`rift:${entering ? 'enter' : 'exit'}`); },
   playConsolePress(_pos, enteringVr) { audioLog.push(`console:${enteringVr ? 'vr' : 'mr'}`); },
   playRealityRip(_pos, enteringVr) { audioLog.push(`rip:${enteringVr ? 'vr' : 'mr'}`); },
   playLensToggle() {},
   updateEnvironmentAmbience() {},
   stopAmbience() {},
   stopCharge() {},
  };

  const scene = new XRObjectScene(R, [
   {id: 'cup', kind: 'object', name: '测试杯', demo: true},
   CONSOLE_ENTRY,
  ], {
   virtual: false, show: false, anchored: true, environments,
   environment: {id: 'mr', transition: 'rift', yaw: 0},
   audio: fakeAudio,
   media: {readMotion() {}, releaseMotion() {}, restartMotion() {}},
   load: async () => cup,
  });
  scenes.push(scene);
  let t = 0;
  const f = (dt, ...inputs) => scene.frame({time: (t += dt), viewerMatrix, spaceId: 'room', planes: [floorPlane], inputs});
  f(0);

  scene.menu = 'library';
  scene.tab = 'object';
  assert.ok(scene.options.some(o => o.id === 'console:dimension-console'), 'Console appears under interactive objects tab');

  await scene.stage(CONSOLE_ENTRY);
  assert.equal(scene.pending?.entry.kind, 'console', 'Staging console is synchronous with zero downloads');
  scene.menu = 'home';

  // Preview + pinch to place console at [0, 0, -0.9].
  const aimPos = [0.22, 1.35, -0.35];
  const aimDir = [-0.22 / 1.45, -1.35 / 1.45, -0.55 / 1.45];
  const previewFrame = f(20, rightRayHand(aimPos, aimPos, aimDir, false));
  assert.ok(previewFrame.consolePreview, 'Aiming at floor shows translucent console preview');
  f(20, rightRayHand(aimPos, aimPos, aimDir, true));
  assert.equal(scene.consoles.length, 1, 'Pinch places console into scene');
  assert.equal(scene.count, 1);

  const consoleItem = scene.consoles[0];
  const baseY = consoleItem.fixedPose[13];
  assert.ok(Math.abs(baseY) < 0.01, 'Console sits flush on floor');
  assert.equal(scene.tuning(consoleItem).cm, 92, 'Default console height reports 92 cm');

  // Tune size + turn, adjustFloor, move, preset save & restore.
  scene.selected = consoleItem;
  scene.fine = false;
  scene.tune(consoleItem, 'size-up');
  assert.equal(Math.round(consoleItem.sizeScale * 10), 11);
  scene.tune(consoleItem, 'size-down');
  assert.equal(consoleItem.sizeScale, 1);
  scene.adjustFloor(2);
  assert.ok(Math.abs(consoleItem.fixedPose[13] - 0.02) < 1e-5, 'adjustFloor moves floor-mounted console vertically');
  scene.adjustFloor(0);

  // Move console via UI action and place at [0.1, 0, -0.8].
  scene.action({id: 'move', enabled: true});
  assert.equal(scene.pending?.moving, consoleItem);
  scene.menu = 'home';
  const moveAimDir = [-0.12 / 1.42, -1.35 / 1.42, -0.45 / 1.42];
  f(20, rightRayHand(aimPos, aimPos, moveAimDir, false));
  f(20, rightRayHand(aimPos, aimPos, moveAimDir, true));
  assert.equal(scene.consoles.length, 1, 'Move updates existing console instead of duplicating');

  const btnWorld = consoleButtonWorld(consoleItem);
  // 2. Physical button push toggles MR -> snow-sunrise, ignores held press, re-press returns to MR.
  assert.equal(scene.isInVr, false);
  f(20, rightPokeHand([btnWorld.center[0], btnWorld.center[1] - 0.022, btnWorld.center[2]]));
  assert.equal(scene.isInVr, true, 'Physical push toggles MR -> VR');
  assert.equal(scene.vrEnv.id, 'snow-sunrise', 'MR toggle selects remembered/default VR scene');
  assert.ok(audioLog.includes('console:vr'));
  assert.ok(Math.hypot(scene.vrEnv.origin[0] - btnWorld.center[0], scene.vrEnv.origin[2] - btnWorld.center[2]) < 1e-4, 'Dimension rift originates at button center');

  for (let i = 0; i < Math.ceil((VR_OPEN_MS + 100) / 80); i++) {
   // Holding finger down on button during cooldown/latched must not bounce back!
   f(80, rightPokeHand([btnWorld.center[0], btnWorld.center[1] - 0.022, btnWorld.center[2]]));
  }
  assert.equal(scene.isInVr, true);
  assert.equal(scene.vrEnv.reveal, 1);

  // Lift hand away cleanly -> cooldown expires -> second press returns to MR!
  f(200);
  f(800);
  f(20, rightPokeHand([btnWorld.center[0], btnWorld.center[1] - 0.022, btnWorld.center[2]]));
  assert.equal(scene.isInVr, false, 'Second physical push returns VR -> MR');
  assert.ok(audioLog.includes('console:mr'));
  for (let i = 0; i < Math.ceil((VR_CLOSE_MS + 100) / 80); i++) f(80);
  assert.equal(scene.vrEnv.reveal, 0);

  // 3. Remote ray pinch on button cap triggers toggle even in presentation mode; lower ray selects pillar.
  const bCenter = consoleButtonWorld(consoleItem).center;
  const rayOrigin = [0.25, 1.35, -0.25];
  const rayToBtn = [bCenter[0] - rayOrigin[0], bCenter[1] - rayOrigin[1], bCenter[2] - rayOrigin[2]];
  scene.presentation = true;
  f(20, rightRayHand(rayOrigin, rayOrigin, rayToBtn, false));
  f(20, rightRayHand(rayOrigin, rayOrigin, rayToBtn, true));
  assert.equal(scene.isInVr, true, 'Ray pinch on console button cap switches MR -> VR in presentation mode');
  scene.presentation = false;
  for (let i = 0; i < 20; i++) f(80);
  assert.equal(scene.vrEnv.reveal, 1);

  // Aiming at pillar center in edit mode selects console instead of firing button press.
  const pillarCenter = [consoleItem.fixedPose[12], consoleItem.fixedPose[13] + 0.4, consoleItem.fixedPose[14]];
  const rayToPillar = [pillarCenter[0] - rayOrigin[0], pillarCenter[1] - rayOrigin[1], pillarCenter[2] - rayOrigin[2]];
  scene.selected = null;
  f(20, rightRayHand(rayOrigin, rayOrigin, rayToPillar, false));
  f(20, rightRayHand(rayOrigin, rayOrigin, rayToPillar, true));
  assert.equal(scene.selected, consoleItem, 'Aiming at pedestal column selects console asset');
  assert.equal(scene.isInVr, true, 'Selecting column does not toggle reality');

  // 4. Preset round-trip preserves console + show mode supports manual console override!
  scene.entryPose = translated(0, 0, 0);
  const saved = validatePreset(capturePreset(scene));
  assert.equal(saved.consoles.length, 1);
  // Also confirm existing empty-console presets omit `consoles`.
  const noConsolePreset = {...saved};
  delete noConsolePreset.consoles;
  validatePreset({...noConsolePreset, objects: [{asset: 'cup', size: 1, pose: saved.consoles[0].pose, table: null}]});

  const showScene = new XRObjectScene(R, [
   {id: 'cup', kind: 'object', name: '测试杯', demo: true},
   {id: 'dance', kind: 'motion', name: '舞', defaultHeight: 1.5},
   CONSOLE_ENTRY,
  ], {
   virtual: false, show: true, anchored: true, snapMode: 'quick', environments,
   preset: saved,
   media: {loadMotion: async () => Symbol(), readMotion: () => ({playbackPosition: 0, time: 0, drawnFrames: 1}), releaseMotion() {}, restartMotion() {}},
   load: async () => cup,
   loadTableAsset: async () => cup,
  });
  scenes.push(showScene);
  let st = 0;
  const fs = (dt, ...inputs) => showScene.frame({time: (st += dt), viewerMatrix, spaceId: 'room', planes: [floorPlane], inputs});
  showScene.entryPose = translated(0, 0, 0);
  showScene.spaceId = 'room';
  await restorePreset(showScene, saved, new AbortController().signal);
  assert.equal(showScene.consoles.length, 1, 'restorePreset restores console-only preset cleanly');
  assert.equal(showScene.vrEnv.reveal, 0, 'Show starts in MR before snap');

  // Add a motion performer + set menu='show' so snap enters VR, then console toggles manualOverride!
  showScene.motions.push({
   id: 1, kind: 'motion', entry: {id: 'dance', kind: 'motion', name: '舞', defaultHeight: 1.5},
   token: Symbol('d'), onFloor: true,
   transform: {anchor: {x: 0, y: 0, z: -1.4}, height: 1.5, yaw: 0, surface: {origin: {x: 0, y: 0, z: -1.4}, right: [1, 0, 0], normal: [0, 1, 0], front: [0, 0, 1]}},
  });
  showScene.menu = 'show';
  showScene.resetDisplay();

  // Start show with snap (enters VR snow-sunrise).
  fs(100, snapHand(true));
  fs(20, snapHand(false));
  for (let i = 0; i < 30; i++) fs(80);
  assert.equal(showScene.vrEnv.reveal, 1);
  assert.equal(showScene.isInVr, true);

  // Press restored console during active show -> returns smoothly to MR without ending show!
  const restoredBtn = consoleButtonWorld(showScene.consoles[0]).center;
  fs(20, rightPokeHand([restoredBtn[0], restoredBtn[1] - 0.022, restoredBtn[2]]));
  assert.equal(showScene.isInVr, false, 'Console toggles VR -> MR mid-show');
  for (let i = 0; i < 20; i++) fs(80);
  assert.equal(showScene.vrEnv.reveal, 0, 'Show manualOverride drops VR reveal to 0 cleanly');
  assert.equal(showScene.display.phase, 'visible', 'Manual reality switch keeps show performers active');

  // Remove console asset cleanly.
  scene.selected = consoleItem;
  scene.action({id: 'remove', enabled: true});
  scene.action({id: 'confirm-remove', enabled: true});
  assert.equal(scene.consoles.length, 0);

  // Return edit scene back to MR before testing Curtain Rip gesture.
  scene.setEnvironment({id: 'mr'});
  for (let i = 0; i < 25; i++) f(80);
  assert.equal(scene.isInVr, false);
  assert.equal(scene.vrEnv.reveal, 0);

  // 5. Curtain Rip gesture: prime -> pull apart toggles MR -> VR, then VR -> MR.
  f(16, makeFacingPalm('left', [-0.06, 1.42, -0.42]), makeFacingPalm('right', [0.06, 1.42, -0.42]));
  const primeHold = f(150, makeFacingPalm('left', [-0.06, 1.42, -0.42]), makeFacingPalm('right', [0.06, 1.42, -0.42]));
  assert.ok(primeHold.realityRip && primeHold.realityRip.phase === 'primed', 'Two facing upright palms prime Curtain Rip');

  const midPull = f(60, makeFacingPalm('left', [-0.15, 1.42, -0.42]), makeFacingPalm('right', [0.15, 1.42, -0.42]));
  assert.equal(midPull.realityRip?.phase, 'pulling');
  assert.equal(scene.isInVr, false, 'Mid-pull keeps preview energy without firing early');

  const ripped = f(80, makeFacingPalm('left', [-0.26, 1.42, -0.42]), makeFacingPalm('right', [0.26, 1.42, -0.42]));
  assert.equal(scene.isInVr, true, 'Full symmetrical pull opens remembered VR scene');
  assert.equal(scene.vrEnv.id, 'snow-sunrise');
  assert.equal(ripped.realityRip?.phase, 'burst');
  assert.ok(audioLog.includes('rip:vr'));
  for (let i = 0; i < 25; i++) f(80);
  assert.equal(scene.vrEnv.reveal, 1);

  // Second Curtain Rip returns VR -> MR.
  f(20, makeFacingPalm('left', [-0.06, 1.42, -0.42]), makeFacingPalm('right', [0.06, 1.42, -0.42]));
  f(150, makeFacingPalm('left', [-0.06, 1.42, -0.42]), makeFacingPalm('right', [0.06, 1.42, -0.42]));
  f(70, makeFacingPalm('left', [-0.26, 1.42, -0.42]), makeFacingPalm('right', [0.26, 1.42, -0.42]));
  assert.equal(scene.isInVr, false, 'Second Curtain Rip returns cleanly to MR');
  assert.ok(audioLog.includes('rip:mr'));

  // 6. Zero-conflict negative checks: none of these may trigger Curtain Rip!
  // 6a. Palm-up pose (joinedPalms / palm dancer) separated sideways.
  f(1500);
  f(20, makeFacingPalm('left', [-0.05, 1.35, -0.42], {orientation: 'up'}), makeFacingPalm('right', [0.05, 1.35, -0.42], {orientation: 'up'}));
  f(160, makeFacingPalm('left', [-0.05, 1.35, -0.42], {orientation: 'up'}), makeFacingPalm('right', [0.05, 1.35, -0.42], {orientation: 'up'}));
  f(70, makeFacingPalm('left', [-0.28, 1.35, -0.42], {orientation: 'up'}), makeFacingPalm('right', [0.28, 1.35, -0.42], {orientation: 'up'}));
  assert.equal(scene.isInVr, false, 'Palm-up pose must NOT trigger Curtain Rip');

  // 6b. Left upright face-facing menu palm + right hand swipe.
  f(200);
  f(20, makeFacingPalm('left', [-0.14, 1.48, -0.42], {orientation: 'face'}), makeFacingPalm('right', [0.02, 1.48, -0.42]));
  f(160, makeFacingPalm('left', [-0.14, 1.48, -0.42], {orientation: 'face'}), makeFacingPalm('right', [0.25, 1.48, -0.42]));
  assert.equal(scene.isInVr, false, 'Face-facing menu palm must NOT trigger Curtain Rip');

  // 6c. Two-hand X-Ray lens circle followed immediately by outward separation inside RIP_POST_LENS_COOLDOWN_MS.
  const [lLens, rLens] = twoHandCircle([0, 1.50, -0.42], 0.08);
  // Seed VR open then separate lens so lensState.ring activates & exits.
  scene.setEnvironment({id: 'snow-sunrise'});
  for (let i = 0; i < 25; i++) f(80);
  assert.equal(scene.isInVr, true);
  f(40, lLens, rLens);
  assert.ok(scene.lensState.ring, 'Lens ring engaged');
  // Release lens and immediately sweep open hands within 450 ms (< 650 ms post-lens cooldown).
  f(60, makeFacingPalm('left', [-0.06, 1.42, -0.42]), makeFacingPalm('right', [0.06, 1.42, -0.42]));
  f(150, makeFacingPalm('left', [-0.06, 1.42, -0.42]), makeFacingPalm('right', [0.06, 1.42, -0.42]));
  f(70, makeFacingPalm('left', [-0.28, 1.42, -0.42]), makeFacingPalm('right', [0.28, 1.42, -0.42]));
  assert.equal(scene.isInVr, true, 'Post-lens separation within 650ms must NOT accidentally rip out of VR');

  // 6d. Single-hand lateral wave (left hand stays still while right moves far right) must NOT rip.
  f(1500);
  f(20, makeFacingPalm('left', [-0.06, 1.42, -0.42]), makeFacingPalm('right', [0.06, 1.42, -0.42]));
  f(150, makeFacingPalm('left', [-0.06, 1.42, -0.42]), makeFacingPalm('right', [0.06, 1.42, -0.42]));
  f(70, makeFacingPalm('left', [-0.07, 1.42, -0.42]), makeFacingPalm('right', [0.41, 1.42, -0.42]));
  assert.equal(scene.isInVr, true, 'Single-hand lateral wave must NOT trigger Curtain Rip');

  // 6e. Downward vertical drop while separating must NOT trigger Curtain Rip.
  f(200);
  f(20, makeFacingPalm('left', [-0.06, 1.42, -0.42]), makeFacingPalm('right', [0.06, 1.42, -0.42]));
  f(150, makeFacingPalm('left', [-0.06, 1.42, -0.42]), makeFacingPalm('right', [0.06, 1.42, -0.42]));
  f(70, makeFacingPalm('left', [-0.26, 1.05, -0.42]), makeFacingPalm('right', [0.26, 1.05, -0.42]));
  assert.equal(scene.isInVr, true, 'Downward drop outside chest band must NOT trigger Curtain Rip');

  // 6f. Check environment HUD hint exists and includes our action controls.
  scene.menu = 'environment';
  assert.ok(buttons(scene.ui).some(b => b.id === 'back'));

  console.log('PASS: dimension-console asset lifecycle, physical push + ray pinch + show manualOverride, Curtain Rip gesture, and zero-conflict guards');
 } finally {
  for (const s of scenes) s.dispose();
 }
})().catch(error => { console.error(error); process.exitCode = 1; });

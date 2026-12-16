const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const contact = [0.004, 0.044, 0.038];
const release = [-0.004, -0.012, 0.018];
const thumb = [-0.015, 0.047, 0.039];
const indexTip = [0.026, 0.073, 0.020];

function snapJoints(middle = contact) {
 const joints = Array(21).fill(null);
 joints[0] = [-0.01, 1.28, -0.4];
 joints[4] = [thumb[0], thumb[1] + 1.35, thumb[2] - 0.4];
 joints[8] = [indexTip[0], indexTip[1] + 1.35, indexTip[2] - 0.4];
 joints[9] = [0, 1.36, -0.4];
 joints[12] = [middle[0], middle[1] + 1.35, middle[2] - 0.4];
 return joints;
}

function twoHandCircle(center = [0, 1.5, -0.45], r = 0.09) {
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
  { id: 'left', kind: 'hand', handedness: 'left', joints: left },
  { id: 'right', kind: 'hand', handedness: 'right', joints: right },
 ];
}

(async () => {
 const ROOT = path.resolve(__dirname, '../..');
 const envDir = path.join(ROOT, 'ar/content/environments');
 const catalogPath = path.join(envDir, 'catalog.json');
 assert.ok(fs.existsSync(catalogPath), 'VR environment catalog.json must exist');
 const catalog = JSON.parse(fs.readFileSync(catalogPath, 'utf8'));
 assert.equal(catalog.schemaVersion, 2);
 assert.ok(catalog.items.length >= 1, 'Must provide at least the core snow-sunrise 16K cubemap scene');
 assert.equal(catalog.items[0].id, 'snow-sunrise', 'Must prioritize snow-sunrise (雪原日出) first');
 assert.ok(!catalog.items.some(item => item.id === 'yangshuo' || item.stage), 'Must exclude removed 3D stage entries');

 for (const obsolete of ['starry-lake.jpg', 'golden-lake.jpg', 'alps-peak.jpg', 'grand-stage.jpg']) {
  assert.ok(!fs.existsSync(path.join(envDir, obsolete)), `Obsolete 8K file ${obsolete} must be deleted`);
 }

 const [
  { default: R },
  { XRObjectScene },
  { demoObject },
  { capturePreset, validatePreset, restorePreset },
  { multiply, translated, invert4 },
  { surfaceFromPlane },
  { buttons },
  { openingStatus },
  {
   BUILTIN_ENVIRONMENTS,
   CUBE_FACES,
   VR_OPEN_MS,
   normalizeEnvironmentConfig,
   resolveEnvironmentId,
  },
  { vrEnvironmentVertex, vrEnvironmentFragment, VR_REVEAL_GLSL, GROUND_MODES, TRANSITION_MODES, XRVREnvironmentRenderer },
 ] = await Promise.all([
  import('../../ar/vendor/objects/rapier.js'),
  import('../../ar/xr/objects/scene.js'),
  import('../../ar/objects/assets.js'),
  import('../../ar/xr/objects/scene-preset.js'),
  import('../../ar/spatial/math.js'),
  import('../../ar/spatial/placement.js'),
  import('../../ar/xr/objects/panel.js'),
  import('../../ar/xr/objects/curtain.js'),
  import('../../ar/xr/objects/vr-environment.js'),
  import('../../ar/xr/objects/vr-environment-renderer.js'),
 ]);
 await R.init();

 for (const item of catalog.items) {
  assert.equal(item.kind, 'cubemap');
  const faces = item.resources?.faces;
  assert.ok(faces, `${item.id} has cubemap faces resource`);
  for (const face of CUBE_FACES) {
   const meta = faces[face];
   assert.ok(meta, `${item.id} has face ${face}`);
   assert.equal(meta.size, 4096);
   const filePath = path.join(envDir, meta.path);
   assert.ok(fs.existsSync(filePath), `${meta.path} must exist on disk`);
   const bytes = fs.readFileSync(filePath);
   assert.ok(bytes.byteLength > 100_000, `${meta.path} must be > 100 KB`);
   assert.equal(bytes.byteLength, meta.bytes, `${meta.path} byte count matches catalog`);
   const digest = crypto.createHash('sha256').update(bytes).digest('hex');
   assert.equal(digest, meta.sha256, `${meta.path} SHA-256 matches catalog`);
  }
 }

 // 1. Verify invert4 accurately inverts asymmetric stereo WebXR projection matrices.
 const asymmetricProj = new Float32Array([
  1.3763819, 0, 0, 0,
  0, 1.3763819, 0, 0,
  0.032, 0.011, -1.0033389, -1,
  0, 0, -0.1001669, 0,
 ]);
 const invProj = invert4(asymmetricProj);
 assert.ok(invProj instanceof Float32Array && invProj.length === 16);
 const prod = multiply(asymmetricProj, invProj);
 for (let i = 0; i < 16; i++) {
  const expected = i % 5 === 0 ? 1 : 0;
  assert.ok(Math.abs(prod[i] - expected) < 1e-5, `invert4 identity mismatch at [${i}]: ${prod[i]}`);
 }
 assert.equal(invert4(new Float32Array(16)), null, 'Singular matrix returns null');

 // 2. Structural shader sanity checks (hardware samplerCube + clean 6DoF ground projection).
 assert.ok(vrEnvironmentVertex.includes('gl_VertexID') && vrEnvironmentVertex.includes('vNdc'));
 assert.ok(vrEnvironmentFragment.includes('uniform samplerCube uEnvCube;'), 'Uses hardware samplerCube');
 assert.ok(vrEnvironmentFragment.includes('texture(uEnvCube,d,-.35)'), 'Crisp LOD-biased cubemap sampling');
 assert.ok(vrEnvironmentFragment.includes('uTransitionStyle') && vrEnvironmentFragment.includes('transitionStyle==1'), 'Supports portal transition');
 assert.ok(vrEnvironmentFragment.includes('uGrounded==1') && vrEnvironmentFragment.includes('uTripodHeight'), 'Supports clean toggleable 6DoF ground projection');
 assert.ok(!vrEnvironmentFragment.includes('uGroundMode==1'), 'Removes fake procedural water/stone overlays from photo scenes');
 assert.ok(vrEnvironmentFragment.includes('float safeDown=min(worldDir.y,-.002);'), 'Uses branchless horizon projection to prevent dashed seams');
 assert.ok(VR_REVEAL_GLSL.includes('evalVrTransitionDelta') && VR_REVEAL_GLSL.includes('planeUv'), 'Uses pure ray-direction isotropic planeUv masking for ghost-free transitions');
 assert.ok(!VR_REVEAL_GLSL.includes('atan(') && !vrEnvironmentFragment.includes('rayShellDistance'), 'Avoids polar atan spoke-rays and depth shell ghosting');
 for (const uName of ['uLensMode', 'uLensCenter', 'uLensNormal', 'uLensRadius', 'uLensOpacity']) {
  assert.ok(vrEnvironmentFragment.includes(uName), `VR environment fragment declares ${uName} for passthrough lens cutout`);
 }
 const drawSrc = XRVREnvironmentRenderer.prototype.draw.toString();
 assert.ok(!drawSrc.includes('gl.isEnabled') && !drawSrc.includes('gl.getParameter'), 'Hot cubemap draw() avoids sync GPU queries');
 assert.ok(!drawSrc.includes('new Float32Array'), 'Hot cubemap draw() avoids per-eye Float32Array allocations');
 assert.equal(GROUND_MODES.grounded, 1);
 assert.equal(GROUND_MODES['obsidian-ring'], 4);
 assert.equal(TRANSITION_MODES.portal, 1);

 const optionalManifestPath = path.join(ROOT, 'ar/content/optional-assets.manifest.json');
 const optionalEnvs = fs.existsSync(optionalManifestPath)
  ? (JSON.parse(fs.readFileSync(optionalManifestPath, 'utf8')).environments || [])
  : [];
 const seenEnvIds = new Set(catalog.items.map(item => item.id));
 const environments = [
  BUILTIN_ENVIRONMENTS[0],
  ...catalog.items.map(item => ({ ...item })),
  ...optionalEnvs.filter(item => !seenEnvIds.has(item.id)).map(item => ({ ...item })),
  BUILTIN_ENVIRONMENTS[1],
 ];
 assert.equal(resolveEnvironmentId('yangshuo'), 'snow-sunrise');
 assert.deepEqual(
  normalizeEnvironmentConfig({ id: 'yangshuo' }, environments),
  { id: 'snow-sunrise', transition: 'rift', yaw: 0, grounded: true },
 );
 assert.deepEqual(
  normalizeEnvironmentConfig({ id: 'starry-lake', transition: 'portal', yaw: 0.5 }, environments),
  { id: 'milky-ridge', transition: 'portal', yaw: 0.5, grounded: true },
 );
 assert.deepEqual(
  normalizeEnvironmentConfig({ id: 'golden-lake', grounded: false }, environments),
  { id: 'sunset-lake', transition: 'rift', yaw: 0, grounded: false },
 );
 assert.deepEqual(
  normalizeEnvironmentConfig({ id: 'grand-stage' }, environments),
  { id: 'snow-sunrise', transition: 'rift', yaw: 0, grounded: true },
 );

 const cup = demoObject('cup');
 const motionEntry = { id: 'menggu-dance', kind: 'motion', name: '蒙古舞', defaultHeight: 1.6 };
 const propEntry = { id: 'cup', kind: 'object', name: '测试杯', demo: true };
 const viewerMatrix = translated(0, 1.6, 0);
 const floorSurface = surfaceFromPlane({ id: 'floor', spaceId: 'room', matrix: translated(0, 0, 0), orientation: 'horizontal' }, [0, 1.6, 0]);
 const leftHand = (middle = contact) => ({ id: 'left', kind: 'hand', handedness: 'left', joints: snapJoints(middle) });

 const scenes = [];
 try {
  // 3. MR baseline stays 100% unchanged (reveal === 0, no display delay).
  const mrScene = new XRObjectScene(R, [motionEntry, propEntry], {
   virtual: false, show: true, snapMode: 'quick', environments,
   media: { readMotion: () => ({ playbackPosition: 0, time: 0, drawnFrames: 1 }), releaseMotion() {}, restartMotion() {} },
   load: async () => cup,
  });
  scenes.push(mrScene);
  mrScene.frame({ time: 0, viewerMatrix, spaceId: 'room', planes: [], inputs: [] });
  mrScene.menu = 'show';
  mrScene.motions.push({
   id: 1, kind: 'motion', entry: motionEntry, token: Symbol('m'), onFloor: true,
   transform: { anchor: { x: 0, y: 0, z: -1.4 }, height: 1.6, yaw: 0, surface: floorSurface },
  });
  mrScene.resetDisplay();
  mrScene.frame({ time: 100, viewerMatrix, spaceId: 'room', planes: [], inputs: [leftHand(contact)] });
  const mrAfterSnap = mrScene.frame({ time: 120, viewerMatrix, spaceId: 'room', planes: [], inputs: [leftHand(release)] });
  assert.equal(mrAfterSnap.environment.id, 'mr');
  assert.equal(mrAfterSnap.environment.reveal, 0);
  assert.equal(mrAfterSnap.wantsVirtualHands, false);
  assert.equal(mrAfterSnap.display.phase, 'revealing');
  const mrNext = mrScene.frame({ time: 180, viewerMatrix, spaceId: 'room', planes: [], inputs: [] });
  assert.ok(mrNext.display.progress > 0, 'Pure MR reveals assets immediately without VR lead delay');

  // 4. Choreographed MR -> VR -> Assets show flow on milky-ridge!
  const audioLog = [];
  const fakeAudio = {
   updateListener() {},
   updateSnapCharge() {},
   playSnapImpact(info) { audioLog.push(`impact:${info.kind}`); },
   playDimensionRift({ entering }) { audioLog.push(`rift:${entering ? 'enter' : 'exit'}`); },
   updateEnvironmentAmbience(profile, level) { audioLog.push(`ambience:${profile}:${Math.round(level * 100)}`); },
   stopAmbience() { audioLog.push('ambience:stop'); },
   playPortalWarp() {},
   playLensToggle() {},
   stopCharge() {},
  };
  const showScene = new XRObjectScene(R, [motionEntry, propEntry], {
   virtual: false, show: true, snapMode: 'quick', environments,
   environment: { id: 'milky-ridge', transition: 'rift', yaw: 0 },
   audio: fakeAudio,
   media: { readMotion: () => ({ playbackPosition: 0, time: 0, drawnFrames: 1 }), releaseMotion() {}, restartMotion() {} },
   load: async () => cup,
  });
  scenes.push(showScene);
  const fShow = (time, ...inputs) => showScene.frame({ time, viewerMatrix, spaceId: 'room', planes: [], inputs });
  fShow(0);
  showScene.menu = 'show';
  showScene.motions.push({
   id: 1, kind: 'motion', entry: motionEntry, token: Symbol('m2'), onFloor: true,
   transform: { anchor: { x: 0, y: 0, z: -1.4 }, height: 1.6, yaw: 0, surface: floorSurface },
  });
  showScene.portals = {
   a: { id: 'a', center: [-0.6, 0.8, -1.3], normal: [0, 0, 1], right: [1, 0, 0], up: [0, 1, 0], radius: 0.25, reveal: 1 },
   b: { id: 'b', center: [0.6, 0.8, -1.3], normal: [0, 0, 1], right: [1, 0, 0], up: [0, 1, 0], radius: 0.25, reveal: 1 },
  };
  showScene.resetDisplay();

  const waitFrame = fShow(100, leftHand(contact));
  assert.equal(waitFrame.environment.reveal, 0, 'Waiting in show mode starts in transparent MR');
  assert.equal(waitFrame.wantsVirtualHands, false);
  assert.equal(showScene.openingOpacity, 1);

  let t = 120;
  fShow(t, leftHand(release));
  assert.ok(audioLog.includes('impact:summon'));
  assert.ok(audioLog.includes('rift:enter'));

  for (let i = 0; i < 4; i++) fShow(t += 100);
  const midLead = fShow(t += 20);
  assert.ok(midLead.environment.reveal > 0.2 && midLead.environment.reveal < 0.5, `VR reveal advancing: ${midLead.environment.reveal}`);
  assert.equal(midLead.display.progress, 0, 'Dancer waits during VR dimension opening lead');
  assert.equal(midLead.wantsVirtualHands, true, 'Virtual hands engage automatically once VR covers room');
  assert.ok(showScene.openingOpacity < 0.2, 'Opening plaque clears rapidly as dimension rift opens');

  for (let i = 0; i < 40; i++) fShow(t += 80);
  const fullShow = fShow(t += 20);
  assert.equal(fullShow.environment.reveal, 1);
  assert.equal(fullShow.display.phase, 'visible');
  assert.equal(fullShow.display.progress, 1);
  assert.ok(audioLog.some(e => e === 'ambience:starlight:100'), 'Ambience tracks full VR level');

  fShow(t += 20, leftHand(contact));
  fShow(t += 20, leftHand(release));
  assert.ok(audioLog.includes('impact:exit'));
  assert.equal(showScene.display.phase, 'hiding');

  for (let i = 0; i < 5; i++) fShow(t += 100);
  assert.equal(showScene.vrEnv.reveal, 1, 'VR stays open during early asset exit');
  assert.equal(showScene.showEnding, true);

  for (let i = 0; i < 45; i++) fShow(t += 100);
  const backToMr = fShow(t += 100);
  assert.ok(audioLog.includes('rift:exit'), 'Dimension close audio played when VR retreated');
  assert.equal(backToMr.environment.reveal, 0, 'VR returned cleanly to MR');
  assert.equal(backToMr.display.phase, 'hidden');
  assert.equal(showScene.showEnding, false);
  assert.equal(showScene.openingOpacity, 1, 'Opening plaque restored once MR returns');

  // 5. Preset save/load round-trip, edit HUD actions, grounded toggle, and virtual mode behavior
  let envLoadedId = null;
  const editor = new XRObjectScene(R, [motionEntry, propEntry], {
   virtual: false, show: false, anchored: true, environments,
   media: {
    readMotion: () => ({ playbackPosition: 0, time: 0, drawnFrames: 1 }),
    releaseMotion() {},
    restartMotion() {},
    loadEnvironment: async env => { envLoadedId = env.id; },
   },
   load: async () => cup,
  });
  scenes.push(editor);
  editor.frame({ time: 0, viewerMatrix, spaceId: 'room', planes: [], inputs: [] });
  editor.entryPose = translated(0, 0, 0);
  editor.motions.push({
   id: 1, kind: 'motion', entry: motionEntry, token: Symbol('e1'), onFloor: true,
   transform: { anchor: { x: 0, y: 0, z: -1.4 }, height: 1.6, yaw: 0, surface: floorSurface },
  });
  assert.ok(buttons(editor.ui).some(b => b.id === 'env'), 'Main HUD exposes VR scene button');
  editor.action({ id: 'env', enabled: true });
  assert.equal(editor.menu, 'environment');
  editor.action({ id: 'env:select:alps-peak', enabled: true });
  editor.action({ id: 'env:transition:portal', enabled: true });
  editor.action({ id: 'env:yaw-right', enabled: true });
  editor.action({ id: 'env:grounded', enabled: true });
  assert.equal(editor.vrEnv.id, 'alps-peak');
  assert.equal(editor.vrEnv.transition, 'portal');
  assert.equal(editor.vrEnv.grounded, false);
  assert.equal(editor.vrEnv.preview, true);

  editor.action({ id: 'env:preview', enabled: true });
  assert.equal(editor.vrEnv.preview, false);
  editor.action({ id: 'env:preview', enabled: true });
  assert.equal(editor.vrEnv.preview, true);

  editor.action({ id: 'env:replay', enabled: true });
  assert.equal(editor.vrEnv.reveal, 0);
  for (let i = 0; i < Math.ceil((VR_OPEN_MS + 100) / 80); i++) {
   editor.frame({ time: (i + 1) * 80, viewerMatrix, spaceId: 'room', planes: [], inputs: [] });
  }
  assert.equal(editor.vrEnv.reveal, 1);

  const saved = validatePreset(capturePreset(editor));
  assert.equal(saved.environment.id, 'alps-peak');
  assert.equal(saved.environment.transition, 'portal');
  assert.equal(saved.environment.grounded, false);
  assert.ok(Math.abs(saved.environment.yaw - Math.PI / 6) < 1e-5);

  const restoredShow = new XRObjectScene(R, [motionEntry, propEntry], {
   virtual: false, show: true, anchored: true, environments,
   preset: saved,
   media: {
    loadMotion: async () => Symbol('m3'),
    readMotion: () => ({ playbackPosition: 0, time: 0, drawnFrames: 1 }),
    releaseMotion() {},
    restartMotion() {},
    loadEnvironment: async env => { envLoadedId = env.id; },
   },
   load: async () => cup,
   loadTableAsset: async () => cup,
  });
  scenes.push(restoredShow);
  restoredShow.entryPose = translated(0, 0, 0);
  await restorePreset(restoredShow, saved, new AbortController().signal);
  assert.equal(envLoadedId, 'alps-peak', 'restorePreset preloads 4096x6 VR cubemap while opening plaque waits');
  assert.equal(restoredShow.vrEnv.id, 'alps-peak');
  assert.equal(restoredShow.vrEnv.transition, 'portal');
  assert.equal(restoredShow.vrEnv.grounded, false);
  assert.equal(restoredShow.vrEnv.reveal, 0, 'Show mode starts in MR until snap');

  restoredShow.menu = 'show';
  restoredShow.action({ id: 'env', enabled: true });
  assert.equal(restoredShow.menu, 'environment');
  restoredShow.action({ id: 'back', enabled: true });
  assert.equal(restoredShow.menu, 'show');

  // 6. immersive-vr practice mode maps legacy aliases and renders at reveal=1
  const vrPractice = new XRObjectScene(R, [motionEntry, propEntry], {
   virtual: true, show: false, environments,
   environment: { id: 'grand-stage', transition: 'rift', yaw: 0 },
   media: { readMotion: () => ({ playbackPosition: 0, time: 0, drawnFrames: 1 }), releaseMotion() {}, restartMotion() {} },
   load: async () => cup,
  });
  scenes.push(vrPractice);
  const vrFrame = vrPractice.frame({ time: 0, viewerMatrix, spaceId: 'vr', planes: [], inputs: [] });
  assert.equal(vrFrame.environment.id, 'snow-sunrise');
  assert.equal(vrFrame.environment.reveal, 1);

  // 7. MR + VR backdrop allows X-Ray lens passthrough cutout even with 0 placed assets (and stays off in pure MR or immersive-vr).
  const [lCircle, rCircle] = twoHandCircle([0, 1.52, -0.45], 0.09);
  assert.equal(vrPractice.canUseLens, false, 'Empty immersive-vr scene has no passthrough camera to punch through');
  const vrWithCircle = vrPractice.frame({ time: 40, viewerMatrix, spaceId: 'vr', planes: [], inputs: [lCircle, rCircle] });
  assert.equal(vrWithCircle.lens, null);

  const mrBackdrop = new XRObjectScene(R, [motionEntry, propEntry], {
   virtual: false, show: false, environments,
   environment: { id: 'snow-sunrise', transition: 'rift', yaw: 0 },
   media: { readMotion: () => ({ playbackPosition: 0, time: 0, drawnFrames: 1 }), releaseMotion() {}, restartMotion() {} },
   load: async () => cup,
  });
  scenes.push(mrBackdrop);
  let lt = 0;
  mrBackdrop.frame({ time: lt, viewerMatrix, spaceId: 'room', planes: [], inputs: [] });
  for (let i = 0; i < 30; i++) mrBackdrop.frame({ time: (lt += 80), viewerMatrix, spaceId: 'room', planes: [], inputs: [] });
  assert.equal(mrBackdrop.count, 0);
  assert.equal(mrBackdrop.vrEnv.reveal, 1, 'Previewing snow-sunrise in empty MR opens VR backdrop');
  assert.equal(mrBackdrop.canUseLens, true, 'Empty MR + VR backdrop enables X-Ray passthrough lens');

  mrBackdrop.menu = 'effects';
  mrBackdrop.effectTab = 'lens';
  assert.ok(buttons(mrBackdrop.ui).find(b => b.id === 'lens:hand')?.enabled, 'Effects->Lens hand button enabled when VR backdrop active');
  assert.ok(buttons(mrBackdrop.ui).find(b => b.id === 'lens:sweep')?.enabled, 'Effects->Lens sweep button enabled when VR backdrop active');

  const circleFrame = mrBackdrop.frame({ time: (lt += 40), viewerMatrix, spaceId: 'room', planes: [], inputs: [lCircle, rCircle] });
  assert.ok(circleFrame.lens && circleFrame.lens.mode === 1 && circleFrame.lens.opacity > 0, 'Two-hand ring activates passthrough lens over VR backdrop');

  mrBackdrop.action({ id: 'lens:sweep', enabled: true });
  const sweepFrame = mrBackdrop.frame({ time: (lt += 40), viewerMatrix, spaceId: 'room', planes: [], inputs: [] });
  assert.ok(sweepFrame.lens && sweepFrame.lens.mode === 1 && sweepFrame.lens.center[2] < 0, 'Sweep lens floats forward in front of viewer even with 0 assets');

  mrBackdrop.action({ id: 'env:select:mr', enabled: true });
  assert.equal(mrBackdrop.canUseLens, false, 'Returning to pure MR with 0 assets disables lens');
  for (let i = 0; i < 15; i++) mrBackdrop.frame({ time: (lt += 40), viewerMatrix, spaceId: 'room', planes: [], inputs: [lCircle, rCircle] });
  const closedMr = mrBackdrop.frame({ time: (lt += 40), viewerMatrix, spaceId: 'room', planes: [], inputs: [lCircle, rCircle] });
  assert.equal(closedMr.lens, null, 'Lens closes cleanly after returning to empty MR');

  // 8. Readiness gating: Show waits for cubemap & 3DGS prewarm, non-show/console hold VR reveal until cubemap ready, MR console preset preloads lastVrEnvId.
  const cubemapEnvs = environments.map(e => e.id === 'snow-sunrise' || e.id === 'alps-peak' ? { ...e, kind: 'cubemap' } : e);
  let envStatus = { status: 'loading', activeId: null, loadingId: 'snow-sunrise', error: null };
  let motionStatus = { playbackPosition: 0, time: 0, drawnFrames: 0, viewReady: false };
  const gatedShow = new XRObjectScene(R, [motionEntry, propEntry], {
   virtual: false, show: true, snapMode: 'quick', environments: cubemapEnvs,
   environment: { id: 'snow-sunrise', transition: 'rift', yaw: 0 },
   media: {
    readMotion: () => motionStatus,
    releaseMotion() {},
    restartMotion() {},
    environmentStatus: () => envStatus,
   },
   load: async () => cup,
  });
  scenes.push(gatedShow);
  let gt = 0;
  gatedShow.frame({ time: gt, viewerMatrix, spaceId: 'room', planes: [], inputs: [] });
  gatedShow.menu = 'show';
  gatedShow.motions.push({
   id: 1, kind: 'motion', entry: motionEntry, token: Symbol('g1'), onFloor: true,
   transform: { anchor: { x: 0, y: 0, z: -1.4 }, height: 1.6, yaw: 0, surface: floorSurface },
  });
  gatedShow.resetDisplay();

  const loadingEnvFrame = gatedShow.frame({ time: (gt += 40), viewerMatrix, spaceId: 'room', planes: [], inputs: [leftHand(contact)] });
  assert.equal(loadingEnvFrame.state.environmentReady, false);
  assert.equal(loadingEnvFrame.state.motionsViewReady, false);
  assert.equal(loadingEnvFrame.state.showAssetsReady, false);
  assert.equal(openingStatus(loadingEnvFrame.state), '正在加载高画质背景');
  const blockedSnap1 = gatedShow.frame({ time: (gt += 20), viewerMatrix, spaceId: 'room', planes: [], inputs: [leftHand(release)] });
  assert.equal(blockedSnap1.display.phase, 'hidden', 'Snap is gated while cubemap texture is still loading');

  envStatus = { status: 'ready', activeId: 'snow-sunrise', loadingId: null, error: null };
  const loadingMotionFrame = gatedShow.frame({ time: (gt += 40), viewerMatrix, spaceId: 'room', planes: [], inputs: [leftHand(contact)] });
  assert.equal(loadingMotionFrame.state.environmentReady, true);
  assert.equal(loadingMotionFrame.state.motionsViewReady, false);
  assert.equal(loadingMotionFrame.state.showAssetsReady, false);
  assert.equal(openingStatus(loadingMotionFrame.state), '等等演员就位');
  const blockedSnap2 = gatedShow.frame({ time: (gt += 20), viewerMatrix, spaceId: 'room', planes: [], inputs: [leftHand(release)] });
  assert.equal(blockedSnap2.display.phase, 'hidden', 'Snap stays gated while 3DGS sequence viewReady is false');

  motionStatus = { playbackPosition: 0, time: 0, drawnFrames: 0, viewReady: true };
  const readyFrame = gatedShow.frame({ time: (gt += 40), viewerMatrix, spaceId: 'room', planes: [], inputs: [leftHand(contact)] });
  assert.equal(readyFrame.state.showAssetsReady, true);
  assert.equal(openingStatus(readyFrame.state), null);
  const allowedSnap = gatedShow.frame({ time: (gt += 20), viewerMatrix, spaceId: 'room', planes: [], inputs: [leftHand(release)] });
  assert.equal(allowedSnap.display.phase, 'revealing', 'Snap triggers cleanly once both cubemap and 3DGS sequence are ready');

  // Non-show scene holds vrEnv.reveal === 0 while cubemap is loading, then sweeps smoothly once ready.
  let roomEnvStatus = { status: 'loading', activeId: null, loadingId: 'snow-sunrise', error: null };
  const gatedRoom = new XRObjectScene(R, [motionEntry, propEntry], {
   virtual: false, show: false, anchored: true, environments: cubemapEnvs,
   environment: { id: 'snow-sunrise', transition: 'rift', yaw: 0 },
   media: {
    readMotion: () => ({ playbackPosition: 0, time: 0, drawnFrames: 1 }),
    releaseMotion() {},
    restartMotion() {},
    environmentStatus: () => roomEnvStatus,
   },
   load: async () => cup,
  });
  scenes.push(gatedRoom);
  let rt = 0;
  for (let i = 0; i < 6; i++) gatedRoom.frame({ time: (rt += 80), viewerMatrix, spaceId: 'room', planes: [], inputs: [] });
  assert.equal(gatedRoom.vrEnv.reveal, 0, 'Preview VR stays at reveal=0 until cubemap texture is verified ready');
  assert.ok(gatedRoom.status.includes('正在加载高画质场景'));
  roomEnvStatus = { status: 'ready', activeId: 'snow-sunrise', loadingId: null, error: null };
  for (let i = 0; i < Math.ceil((VR_OPEN_MS + 160) / 80); i++) {
   gatedRoom.frame({ time: (rt += 80), viewerMatrix, spaceId: 'room', planes: [], inputs: [] });
  }
  assert.equal(gatedRoom.vrEnv.reveal, 1, 'Preview VR opens smoothly to 1 once cubemap is ready');

  // MR preset containing a console preloads lastVrEnvId during restorePreset.
  const preloadedIds = [];
  const consoleMrScene = new XRObjectScene(R, [motionEntry, propEntry], {
   virtual: false, show: true, anchored: true, environments: cubemapEnvs,
   environment: { id: 'mr', transition: 'rift', yaw: 0 },
   media: {
    loadMotion: async () => Symbol('mc'),
    readMotion: () => ({ playbackPosition: 0, time: 0, drawnFrames: 1, viewReady: true }),
    releaseMotion() {},
    restartMotion() {},
    loadEnvironment: async env => { preloadedIds.push(env.id); },
   },
   load: async () => cup,
   loadTableAsset: async () => cup,
  });
  scenes.push(consoleMrScene);
  consoleMrScene.entryPose = translated(0, 0, 0);
  const mrWithConsolePreset = validatePreset({
   version: 1,
   effects: { entrance: 'gather', exit: 'ash' },
   consoles: [{ pose: Array.from(translated(0.6, 0, -0.8)), size: 1, onFloor: true }],
   tables: [],
   objects: [{ asset: 'cup', size: 1, pose: Array.from(translated(0, 0, -1.2)), table: null }],
   motions: [],
  });
  await restorePreset(consoleMrScene, mrWithConsolePreset, new AbortController().signal);
  assert.equal(consoleMrScene.vrEnv.id, 'mr');
  assert.deepEqual(preloadedIds, ['snow-sunrise'], 'MR preset with console preloads target VR cubemap for instant switching');

  console.log('PASS: 4096x6 cubemap integrity, invert4, samplerCube shader, lens cutout uniforms & empty-MR+VR activation, MR->VR->Assets show choreography, virtual hands, presets, HUD controls, and readiness gating');
 } finally {
  for (const s of scenes) s.dispose();
 }
})().catch(error => { console.error(error); process.exitCode = 1; });

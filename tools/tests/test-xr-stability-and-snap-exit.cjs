const assert = require('node:assert/strict');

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

const leftHand = (middle = contact) => ({
 id: 'left',
 kind: 'hand',
 handedness: 'left',
 joints: snapJoints(middle),
});

(async () => {
 const [
  { default: R },
  { XRObjectScene },
  { demoObject },
  { readPly },
  { translated },
  { surfaceFromPlane },
  { BUILTIN_ENVIRONMENTS },
  { CONSOLE_ENTRY, createConsole, consoleButtonWorld },
  { SessionDiagnostics },
  { WebXRSessionHost },
 ] = await Promise.all([
  import('../../ar/vendor/objects/rapier.js'),
  import('../../ar/xr/objects/scene.js'),
  import('../../ar/objects/assets.js'),
  import('../../ar/objects/ply.js'),
  import('../../ar/spatial/math.js'),
  import('../../ar/spatial/placement.js'),
  import('../../ar/xr/objects/vr-environment.js'),
  import('../../ar/xr/objects/console.js'),
  import('../../ar/spatial/diagnostics.js'),
  import('../../ar/spatial/webxr-host.js'),
 ]);
 await R.init();

 const viewerMatrix = translated(0, 1.6, 0);
 const floorSurface = surfaceFromPlane(
  { id: 'floor', spaceId: 'room', matrix: translated(0, 0, 0), orientation: 'horizontal' },
  [0, 1.6, 0],
 );
 const motionEntry = { id: 'local-3dgs-sequence', kind: 'motion', name: '本地序列', defaultHeight: 1.6 };
 const environments = [
  BUILTIN_ENVIRONMENTS[0],
  { ...BUILTIN_ENVIRONMENTS[1], id: 'snow-sunrise', kind: 'cubemap', name: '雪原日出', short: '雪原日出' },
  { ...BUILTIN_ENVIRONMENTS[1], id: 'alps-peak', kind: 'cubemap', name: '阿尔卑斯', short: '阿尔卑斯' },
  BUILTIN_ENVIRONMENTS[1],
 ];

 // 1. Show mode snap-to-exit works even when 3DGS sequence viewReady drops to false during playback (charge & quick mode).
 {
  let viewReady = true;
  const scene = new XRObjectScene(R, [motionEntry], {
   virtual: true, show: true, snapMode: 'charge', environments,
   media: {
    readMotion: () => ({ playbackPosition: 0, time: 0, drawnFrames: 1, viewReady }),
    releaseMotion() {},
    restartMotion() {},
   },
  });
  try {
   const step = (time, ...inputs) => scene.frame({ time, viewerMatrix, spaceId: 'room', planes: [], inputs });
   step(0);
   scene.menu = 'show';
   scene.motions.push({
    id: 1, kind: 'motion', entry: motionEntry, token: Symbol('seq'), onFloor: true,
    transform: { anchor: { x: 0, y: 0, z: -1.4 }, height: 1.6, yaw: 0, surface: floorSurface },
   });
   scene.resetDisplay();

   // Charge snap #1 to start show
   let t = 100;
   for (let i = 0; i < 40; i++) step((t += 40), leftHand(contact));
   const start = step((t += 40), leftHand(release));
   assert.equal(start.snapDetected, true, 'First charge snap starts the show');
   assert.equal(start.display.phase, 'revealing');

   // Sequence starts streaming and head rotates -> viewReady flips false
   viewReady = false;
   for (let i = 0; i < 60; i++) step((t += 60));
   assert.equal(scene.display.phase, 'visible');

   // Charge snap #2 MUST succeed to exit show despite viewReady === false!
   for (let i = 0; i < 40; i++) step((t += 40), leftHand(contact));
   const exit = step((t += 40), leftHand(release));
   assert.equal(exit.snapDetected, true, 'Second charge snap exits show even when viewReady=false during playback');
   assert.equal(scene.showEnding, true);
   assert.equal(exit.display.phase, 'hiding');
  } finally {
   scene.dispose();
  }
 }

 // 2. Pre-show 5s warmup failsafe does NOT self-reset when viewReady stays false on opening curtain.
 {
  const scene = new XRObjectScene(R, [motionEntry], {
   virtual: true, show: true, snapMode: 'quick', environments,
   media: {
    readMotion: () => ({ playbackPosition: 0, time: 0, drawnFrames: 0, viewReady: false }),
    releaseMotion() {},
    restartMotion() {},
   },
  });
  try {
   const step = (time, ...inputs) => scene.frame({ time, viewerMatrix, spaceId: 'room', planes: [], inputs });
   step(0);
   scene.menu = 'show';
   scene.motions.push({
    id: 1, kind: 'motion', entry: motionEntry, token: Symbol('seq2'), onFloor: true,
    transform: { anchor: { x: 0, y: 0, z: -1.4 }, height: 1.6, yaw: 0, surface: floorSurface },
   });
   scene.resetDisplay();

   step(100);
   assert.equal(scene.showAssetsReady, false, 'Initially gated while viewReady=false');
   step(5200);
   assert.equal(scene.showAssetsReady, true, 'Unlocks cleanly after 5s warmup timeout without self-resetting');
   step(5240, leftHand(contact));
   const snap = step(5260, leftHand(release));
   assert.equal(snap.snapDetected, true, 'Opening snap succeeds once 5s failsafe expires');
   assert.equal(snap.display.phase, 'revealing');
  } finally {
   scene.dispose();
  }
 }

 // 3. Show mode snap-to-exit still works after opening VR environment submenu & failedIds does not deadlock readiness.
 {
  let envStatus = { status: 'ready', activeId: 'snow-sunrise', loadingId: null, error: null, failedIds: ['alps-peak'] };
  const scene = new XRObjectScene(R, [motionEntry], {
   virtual: false, show: true, snapMode: 'quick', environments,
   environment: { id: 'snow-sunrise', transition: 'rift', yaw: 0 },
   media: {
    readMotion: () => ({ playbackPosition: 0, time: 0, drawnFrames: 1, viewReady: true }),
    environmentStatus: () => envStatus,
    releaseMotion() {},
    restartMotion() {},
   },
  });
  try {
   const step = (time, ...inputs) => scene.frame({ time, viewerMatrix, spaceId: 'room', planes: [], inputs });
   step(0);
   scene.menu = 'show';
   scene.motions.push({
    id: 1, kind: 'motion', entry: motionEntry, token: Symbol('seq3'), onFloor: true,
    transform: { anchor: { x: 0, y: 0, z: -1.4 }, height: 1.6, yaw: 0, surface: floorSurface },
   });
   scene.resetDisplay();

   step(100, leftHand(contact));
   step(120, leftHand(release));
   let t = 120;
   for (let i = 0; i < 50; i++) step((t += 80));
   assert.equal(scene.display.phase, 'visible');

   // User opens VR menu and switches to a previously failed environment, then leaves menu on 'environment'.
   scene.action({ id: 'env', enabled: true });
   assert.equal(scene.menu, 'environment');
   scene.action({ id: 'env:select:alps-peak', enabled: true });
   assert.equal(scene.environmentReady, true, 'Previously failed cubemap in failedIds never deadlocks environmentReady');

   // User snaps without clicking Back first -> must still exit and restore menu='show'!
   step((t += 40), leftHand(contact));
   const exit = step((t += 20), leftHand(release));
   assert.equal(exit.snapDetected, true, 'Snap exits show even while menu is on environment submenu');
   assert.equal(scene.showEnding, true);
   for (let i = 0; i < 60; i++) step((t += 100));
   assert.equal(scene.showEnding, false);
   assert.equal(scene.menu, 'show', 'resetShow restores menu to show so opening curtain reappears');
   assert.equal(scene.openingOpacity, 1);
  } finally {
   scene.dispose();
  }
 }

 // 4. Console press during showEnding cannot lock manualOverride / stall resetShow.
 {
  const scene = new XRObjectScene(R, [motionEntry, CONSOLE_ENTRY], {
   virtual: false, show: true, snapMode: 'quick', environments,
   environment: { id: 'snow-sunrise', transition: 'rift', yaw: 0 },
   media: {
    readMotion: () => ({ playbackPosition: 0, time: 0, drawnFrames: 1, viewReady: true }),
    environmentStatus: () => ({ status: 'ready', activeId: 'snow-sunrise', loadingId: null, error: null, failedIds: [] }),
    releaseMotion() {},
    restartMotion() {},
   },
  });
  try {
   const step = (time, ...inputs) => scene.frame({ time, viewerMatrix, spaceId: 'room', planes: [], inputs });
   step(0);
   scene.menu = 'show';
   scene.motions.push({
    id: 1, kind: 'motion', entry: motionEntry, token: Symbol('seq4'), onFloor: true,
    transform: { anchor: { x: 0, y: 0, z: -1.4 }, height: 1.6, yaw: 0, surface: floorSurface },
   });
   const consoleItem = createConsole(1, translated(0, 0, -0.8));
   scene.consoles.push(consoleItem);
   scene.resetDisplay();

   step(100, leftHand(contact));
   step(120, leftHand(release));
   let t = 120;
   for (let i = 0; i < 50; i++) step((t += 80));
   step((t += 40), leftHand(contact));
   step((t += 20), leftHand(release));
   assert.equal(scene.showEnding, true);

   const btn = consoleButtonWorld(consoleItem);
   const poke = { id: 'right', kind: 'hand', handedness: 'right', joints: Array.from({ length: 21 }, (_, i) => i === 8 ? [btn.center[0], btn.center[1] - 0.022, btn.center[2]] : null) };
   step((t += 40), poke);
   assert.equal(scene.vrEnv.manualOverride, null, 'Console poke during showEnding does not override VR retreat');
   for (let i = 0; i < 60; i++) step((t += 100));
   assert.equal(scene.showEnding, false, 'Show exit completes cleanly');
  } finally {
   scene.dispose();
  }
 }

 // 5. Rapier WASM Use-After-Free fix: prop falling below y < -8 removed by physics.advance() does NOT crash resetShow()!
 {
  const cup = demoObject('cup');
  const propEntry = { id: 'cup', kind: 'object', name: '测试杯', demo: true };
  const scene = new XRObjectScene(R, [propEntry], {
   virtual: true, show: true, snapMode: 'quick',
   media: { readMotion: () => null, releaseMotion() {}, restartMotion() {} },
   load: async () => cup,
  });
  try {
   const step = (time, ...inputs) => scene.frame({ time, viewerMatrix, spaceId: 'room', planes: [], inputs });
   step(0);
   const prop = scene.physics.spawn(cup, [0, 1.0, -1.0], [0, 0, 0, 1], 1);
   scene.showProps = [{ item: prop, body: prop.body, position: prop.body.translation(), rotation: prop.body.rotation() }];
   scene.menu = 'show';
   scene.resetDisplay();

   // Drop prop far below y < -8 and let physics remove it
   prop.body.setTranslation({ x: 0, y: -12, z: -1.0 }, true);
   scene.physics.advance(100);
   assert.equal(scene.physics.instances.length, 0, 'Out-of-bounds prop was removed from Rapier world');

   // resetShow() must NOT throw Rapier unreachable panic and must respawn the prop!
   scene.resetShow();
   assert.equal(scene.physics.instances.length, 1, 'resetShow cleanly respawns removed prop without WASM panic');
   assert.ok(Math.abs(scene.physics.instances[0].body.translation().y - 1.0) < 1e-4);
  } finally {
   scene.dispose();
  }
 }

 // 6. SH0 PLY & demo objects skip allocating 192 bytes/splat of unused SH buffer.
 {
  const cup = demoObject('cup');
  assert.equal(cup.gaussians.shCoeffs, 0);
  assert.equal(cup.gaussians.sh.length, 0, 'demoObject SH0 allocates zero-length sh buffer');

  const header = new TextEncoder().encode(
   'ply\nformat binary_little_endian 1.0\nelement vertex 1\n' +
   ['x','y','z','rot_0','rot_1','rot_2','rot_3','scale_0','scale_1','scale_2','f_dc_0','f_dc_1','f_dc_2','opacity']
    .map(p => `property float ${p}`).join('\n') + '\nend_header\n'
  );
  const buf = new Uint8Array(header.length + 14 * 4);
  buf.set(header);
  const dv = new DataView(buf.buffer);
  const vals = [0, 1, 2, 1, 0, 0, 0, -4, -4, -4, 0, 0, 0, 2];
  vals.forEach((v, i) => dv.setFloat32(header.length + i * 4, v, true));
  const decoded = readPly(buf.buffer);
  assert.equal(decoded.shCoeffs, 0);
  assert.equal(decoded.sh.length, 0, 'readPly SH0 allocates zero-length sh buffer');
 }

 // 7. WebXRSessionHost: context loss canvas recovery and stop() catch cleanup.
 {
  const listeners = new Map();
  const makeFakeCanvas = (tag) => ({
   tag,
   addEventListener(type, fn) { listeners.set(`${tag}:${type}`, fn); },
   removeEventListener(type) { listeners.delete(`${tag}:${type}`); },
   cloneNode() { return makeFakeCanvas(`${tag}-fresh`); },
   parentNode: { replaceChild(next) { this.replacedWith = next; } },
  });
  const canvas = makeFakeCanvas('c1');
  const diag = new SessionDiagnostics('test');
  const host = new WebXRSessionHost(canvas, diag, {}, { rendererFactory: () => ({ render: () => 0, clear() {}, dispose() {} }) });
  listeners.get('c1:webglcontextlost')({ preventDefault() {} });
  assert.equal(host.contextLost, true);
  host.ensureHealthyCanvas();
  assert.equal(host.contextLost, false);
  assert.equal(host.canvas.tag, 'c1-fresh', 'ensureHealthyCanvas replaces lost canvas before next session');

  // stop() must still clean up phase='idle' even if session.end() rejects,
  // and must release the previous WebGL2 context and rotate canvas before next session.
  let loseContextCalled = 0;
  let flushCalled = 0;
  const fakeSession = {
   end: async () => { throw new Error('already ended'); },
   cancelAnimationFrame() {},
  };
  host.session = fakeSession;
  host.phase = 'running';
  host.renderer = { dispose() {} };
  host.gl = {
   isContextLost: () => false,
   flush: () => { flushCalled++; },
   getExtension: (name) => name === 'WEBGL_lose_context' ? { loseContext: () => { loseContextCalled++; } } : null,
  };
  const canvasBeforeStop = host.canvas.tag;
  await host.stop();
  assert.equal(host.phase, 'idle', 'stop() recovers to idle even when session.end() rejects');
  assert.equal(host.session, null);
  assert.equal(host.gl, null, 'ended() clears gl reference');
  assert.equal(flushCalled, 1, 'ended() flushes GL before releasing context');
  assert.equal(loseContextCalled, 1, 'ended() explicitly calls WEBGL_lose_context.loseContext()');
  assert.notEqual(host.canvas.tag, canvasBeforeStop, 'ended() rotates canvas so next XR session gets a clean WebGL2 context');
 }

 // 8. VR environment reveal must stay paused while menu === 'preset-load' so heavy fbm/virtualHands don't run during asset load.
 {
  const scene = new XRObjectScene(R, [], {
   virtual: false,
   show: false,
   anchored: true,
   media: {
    environmentStatus: () => ({ status: 'ready', activeId: 'snow-sunrise', loadingId: null, failedIds: [] }),
    readMotion: () => null,
    releaseMotion() {},
   },
   environments: [
    { id: 'mr', name: 'MR', short: 'MR', kind: 'mr', ground: 'none' },
    { id: 'snow-sunrise', name: 'Snow', short: '雪原', kind: 'cubemap', ground: 'grounded' },
   ],
   environment: { id: 'snow-sunrise', transition: 'rift', yaw: 0, grounded: true },
  });
  scene.menu = 'preset-load';
  scene.vrEnv.preview = true;
  scene.vrEnv.mode = 'opening';
  scene.vrEnv.target = 1;
  scene.vrEnv.reveal = 0;
  scene.advanceDisplay(100);
  scene.advanceDisplay(200);
  assert.equal(scene.vrEnv.reveal, 0, 'VR env reveal stays 0 during preset-load');
  assert.equal(scene.wantsVirtualHands, false, 'virtualHands stays off during preset-load');
  scene.menu = 'home';
  scene.advanceDisplay(250);
  assert.ok(scene.vrEnv.reveal > 0, 'VR env opens once preset-load finishes');
  scene.dispose();
 }

 console.log('PASS: test-xr-stability-and-snap-exit.cjs (snap-to-exit after show start, 5s warmup failsafe, env submenu & failedIds, showEnding console guard, Rapier UAF respawn, SH0 memory savings, WebXR context-lost/clean-teardown & stop recovery, preset-load VR reveal guard)');
})().catch(error => {
 console.error(error);
 process.exitCode = 1;
});

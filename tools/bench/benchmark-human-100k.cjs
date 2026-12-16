const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {chromium} = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const {mockXR} = require('../tests/test-xr-check-ui.cjs');

const origin = process.env.TEST_ORIGIN || 'http://127.0.0.1:18765';
const outDir = path.join(__dirname, '../../test-results/xr-assets');
fs.mkdirSync(outDir, {recursive: true});

function driveHands() {
 const f = window.fakeXR;
 const fingerNames = ['index', 'middle', 'ring', 'pinky'];
 const jointNames = ['phalanx-proximal', 'phalanx-intermediate', 'phalanx-distal', 'tip'];
 f.hand = (p, closed) => {
  const a = (x, y, z = 0) => [p[0] + x, p[1] + y, p[2] + z], gap = closed ? .006 : .030;
  const joints = {
   'wrist': a(-.02, -.075, .01), 'thumb-tip': a(-gap, 0), 'index-finger-tip': a(gap, 0),
   'thumb-metacarpal': a(-.04, -.045), 'thumb-phalanx-proximal': a(-.037, -.025), 'thumb-phalanx-distal': a(-.026, -.012)
  };
  for (const [i, finger] of fingerNames.entries()) {
   for (const [k, part] of jointNames.entries()) {
    joints[`${finger}-finger-${part}`] ??= a(.007 + i * .015, -.038 + k * .013);
   }
  }
  f.setHand(joints);
 };
}

async function pose(page, position, closed) {
 await page.evaluate(({position, closed}) => fakeXR.hand(position, closed), {position, closed});
 const before = await page.evaluate(() => xrAssets.report().session.current.frames);
 await page.waitForFunction(count => xrAssets.report().session.current.frames >= count + 2, before);
}

(async () => {
 const browser = await chromium.launch({
  headless: true,
  executablePath: process.env.CHROME_EXECUTABLE,
  args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader']
 });
 const errors = [];
 try {
  const page = await browser.newPage({ignoreHTTPSErrors: true});
  page.on('pageerror', e => errors.push(`pageerror: ${e.message}`));
  page.on('console', m => { if (m.type() === 'error') errors.push(`console: ${m.text()}`); });
  await page.addInitScript(mockXR);
  await page.addInitScript(driveHands);

  // Use spread entrance effect so sceneSpreadBounds + spread VFX are also exercised on 100k splats.
  await page.goto(`${origin}/ar/xr/?experience=ar&entrance=spread`, {waitUntil: 'networkidle'});

  const microBench = await page.evaluate(async () => {
   const {loadCatalog, loadObject} = await import('../objects/assets.js');
   const {readPly} = await import('../objects/ply.js');
   const {ObjectRenderer} = await import('../objects/renderer.js');
   const {perspective, cameraView} = await import('../gl-renderer.js');

   const tFetch0 = performance.now();
   const items = await loadCatalog();
   const humanItem = items.find(i => i.id === 'human_100k');
   const plyUrl = new URL(humanItem.resources.ply.path, new URL('../content/objects/catalog.json', location.href));
   plyUrl.searchParams.set('v', humanItem.resources.ply.sha256);
   const resp = await fetch(plyUrl);
   const bytes = await resp.arrayBuffer();
   const tFetch1 = performance.now();

   const tParse0 = performance.now();
   const parsed = readPly(bytes);
   const tParse1 = performance.now();

   const asset = await loadObject(humanItem);

   const canvas = document.createElement('canvas');
   canvas.width = 1024;
   canvas.height = 512;
   const gl = canvas.getContext('webgl2', {alpha: true, antialias: false});
   const renderer = new ObjectRenderer(gl);

   const tUpload0 = performance.now();
   renderer.addAll([asset]);
   gl.finish();
   const tUpload1 = performance.now();

   const width = 1024;
   const total = 1024 + parsed.count;
   const texBytes = [4, 4, 4, 4, 48].reduce((sum, stride) => sum + width * Math.ceil(total * stride / (4 * width)) * 16, 0);
   const orderBytes = parsed.count * 8;

   const proj = perspective(1.0);
   const body = {
    translation: () => ({x: 0, y: 0.85, z: -2.0}),
    rotation: () => ({x: 0, y: 0, z: 0, w: 1}),
   };
   const instances = [{asset, body, sizeScale: 1}];

   // Warmup one stereo pair
   renderer.draw(proj, cameraView({x: -0.032, y: 1.6, z: 0}, {x: 0, y: 0, z: 0, w: 1}), instances, null, {framebuffer: null, viewport: {x: 0, y: 0, width: 512, height: 512}});
   renderer.draw(proj, cameraView({x: 0.032, y: 1.6, z: 0}, {x: 0, y: 0, z: 0, w: 1}), instances, null, {framebuffer: null, viewport: {x: 512, y: 0, width: 512, height: 512}});
   gl.finish();

   let leftMs = 0, rightMs = 0, movingMs = 0;
   const N = 5;
   for (let i = 0; i < N; i++) {
    const yaw = 0.05 * i;
    const c = Math.cos(yaw / 2), s = Math.sin(yaw / 2);
    const lv = cameraView({x: -0.032 * Math.cos(yaw), y: 1.6, z: 0.032 * Math.sin(yaw)}, {x: 0, y: s, z: 0, w: c});
    const rv = cameraView({x: 0.032 * Math.cos(yaw), y: 1.6, z: -0.032 * Math.sin(yaw)}, {x: 0, y: s, z: 0, w: c});
    const t0 = performance.now();
    renderer.draw(proj, lv, instances, null, {framebuffer: null, viewport: {x: 0, y: 0, width: 512, height: 512}});
    const t1 = performance.now();
    renderer.draw(proj, rv, instances, null, {framebuffer: null, viewport: {x: 512, y: 0, width: 512, height: 512}});
    const t2 = performance.now();
    leftMs += (t1 - t0);
    rightMs += (t2 - t1);
   }

   for (let i = 0; i < N; i++) {
    const yaw = 0.2 * i;
    const mv = cameraView({x: 0, y: 1.6, z: 0}, {x: 0, y: Math.sin(yaw / 2), z: 0, w: Math.cos(yaw / 2)});
    const t0 = performance.now();
    renderer.draw(proj, mv, instances, null, {framebuffer: null, viewport: {x: 0, y: 0, width: 512, height: 512}});
    const t1 = performance.now();
    movingMs += (t1 - t0);
   }

   gl.finish();
   gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
   const glErr = gl.getError();
   renderer.dispose();
   return {
    splats: parsed.count,
    shCoeffs: parsed.shCoeffs,
    plyBytes: bytes.byteLength,
    fetchMs: +(tFetch1 - tFetch0).toFixed(2),
    readPlyMs: +(tParse1 - tParse0).toFixed(2),
    uploadMs: +(tUpload1 - tUpload0).toFixed(2),
    gpuMiB: +((texBytes + orderBytes) / 1048576).toFixed(2),
    leftEyeCpuMs: +(leftMs / N).toFixed(2),
    rightEyeCpuMs: +(rightMs / N).toFixed(2),
    movingCameraCpuMs: +(movingMs / N).toFixed(2),
    glError: glErr
   };
  });
  console.log('MicroBench:', JSON.stringify(microBench, null, 2));
  assert.equal(microBench.glError, 0);
  assert.equal(microBench.splats, 103031);

  // Verify off-center placement auto-faces viewer using XRObjectScene + Rapier
  const facingCheck = await page.evaluate(async () => {
   const {default: R} = await import('../vendor/objects/rapier.js');
   await R.init();
   const {XRObjectScene} = await import('./objects/scene.js');
   const {poseMatrix} = await import('../objects/physics.js');
   const {loadCatalog, loadObject} = await import('../objects/assets.js');
   const items = await loadCatalog();
   const humanEntry = {...items.find(i => i.id === 'human_100k'), kind: 'object'};
   const humanAsset = await loadObject(humanEntry);
   const s = new XRObjectScene(R, [humanEntry], {
    load: async () => humanAsset,
    virtual: true,
    media: {loadMotion: async () => 1, releaseMotion() {}, readMotion: () => null}
   });
   const viewer = [0, 1.6, 0], targetPos = [0.8, 0, -2.4];
   const viewerMat = new Float32Array([1,0,0,0, 0,1,0,0, 0,0,1,0, 0,1.6,0,1]);
   const plane = {id: 'floor', spaceId: null, matrix: [1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1], orientation: 'horizontal', polygon: [[-3,0,-3],[3,0,-3],[3,0,3],[-3,0,3]], label: 'floor'};
   s.frame({time: 16, spaceId: null, viewerMatrix: viewerMat, planes: [plane], inputs: []});
   await s.stage(humanEntry);
   s.pinch('r', {time: 32, pinch: [0, 1.5, -0.3]}, {hit: {planeId: 'floor', position: targetPos}}, [plane], viewer);
   const placed = s.physics.instances[0];
   const pose = poseMatrix(placed.body);
   const forward = [pose[8], pose[10]];
   const toViewer = [viewer[0] - targetPos[0], viewer[2] - targetPos[2]];
   const len = Math.hypot(...toViewer);
   const dotVal = (forward[0] * toViewer[0] + forward[1] * toViewer[1]) / len;
   s.dispose();
   return {forward, expected: [toViewer[0] / len, toViewer[1] / len], dot: dotVal};
  });
  console.log('FacingCheck:', JSON.stringify(facingCheck));
  assert.ok(facingCheck.dot > 0.999, `Off-center human must face viewer: dot=${facingCheck.dot}`);

  // Start WebXR AR session and test full UI + placement + spread reveal + stereo framebuffer render
  await page.click('#start-ar');
  await page.waitForFunction(() => xrAssets.report().scene?.planes >= 1);

  const pressButton = async id => {
   const target = await page.evaluate(async id => {
    const {buttons} = await import('./objects/panel.js');
    const scene = xrAssets.report().scene;
    const b = buttons(scene).find(item => item.id === id);
    if (!b) throw new Error(`Button ${id} missing in ${scene.menu} (options: ${scene.options?.map(o => o.id).join(',')})`);
    const u = b.x + b.w / 2, v = b.y + b.h / 2;
    return [0.43 + (u - 0.5) * 0.88, 1.6 + 0.06 + (0.5 - v) * 0.69, -1.22];
   }, id);
   await page.evaluate(t => fakeXR.aimAt(t), target);
   await pose(page, [-.26, 1.16, -.23], false);
   await pose(page, [-.26, 1.16, -.23], true);
   await pose(page, [-.26, 1.16, -.23], false);
  };

  await pressButton('add');
  await page.waitForFunction(() => xrAssets.report().scene.menu === 'library');
  const libraryReport = await page.evaluate(() => ({
   pages: xrAssets.report().scene.pages,
   options: xrAssets.report().scene.options.map(o => o.id)
  }));
  console.log('Library Page 0:', JSON.stringify(libraryReport));
  assert.equal(libraryReport.pages, 1, 'All 10 objects + table must fit on Page 0');
  assert.deepEqual(libraryReport.options, [
   'object:cup', 'object:ball', 'object:box', 'object:yes_hand', 'object:jake',
   'object:kunkun', 'object:shiba', 'object:squirtle', 'object:human_100k', 'table:display-table'
  ]);

  await pressButton('asset:object:human_100k');
  await page.waitForFunction(() => xrAssets.report().scene.pending === '人物 · 10万点', null, {timeout: 30000});

  await page.evaluate(() => fakeXR.aimAt([0, 0, -2.6]));
  await page.waitForFunction(() => xrAssets.report().scene.aimedSurface === '地面');
  await pose(page, [-.26, 1.16, -.23], false);
  await pose(page, [-.26, 1.16, -.23], true);
  await pose(page, [-.26, 1.16, -.23], false);

  await page.waitForFunction(() => xrAssets.report().scene.objects.length === 1);
  // Advance virtual time +100ms per frame during spread reveal so 3800ms finishes in 38 frames instead of 190.
  await page.evaluate(() => {
   let vTime = performance.now();
   fakeXR.beforeFrame = () => {
    const phase = xrAssets.report().scene?.display?.phase;
    vTime += phase === 'revealing' ? 100 : 20;
    return vTime;
   };
  });
  // Trigger spread entrance reveal so the 100k character becomes visible
  await pressButton('preview-entrance');
  await page.waitForFunction(() => {
   const s = xrAssets.report().scene;
   return s.display.phase === 'revealing' || s.display.phase === 'visible';
  }, null, {timeout: 15000});
  await page.waitForFunction(() => {
   const s = xrAssets.report().scene;
   return s.display.phase === 'visible' && s.display.progress === 1;
  }, null, {timeout: 90000});

  // Hide panel and capture clean stereo render
  await pressButton('presentation');
  await page.waitForFunction(() => xrAssets.report().scene.presentation === true);
  await page.evaluate(() => { fakeXR.aimAt([-2, 2, -2]); });
  const fAfterPres = await page.evaluate(() => xrAssets.report().session.current.frames);
  await page.waitForFunction(f => xrAssets.report().session.current.frames >= f + 2, fAfterPres);

  const placedReport = await page.evaluate(() => {
   fakeXR.session.ended = true;
   clearTimeout(fakeXR.session.timer);
   return {
    scene: xrAssets.report().scene,
    glError: xrAssets.host.gl.getError()
   };
  });
  const obj = placedReport.scene.objects[0];
  console.log('Placed XR Object:', JSON.stringify(obj));
  assert.equal(placedReport.glError, 0);
  assert.equal(obj.name, '人物 · 10万点');
  assert.ok(Math.abs(obj.size - 1.7) < 1e-4, `size=${obj.size}`);
  assert.ok(obj.position.y >= 0.84 && obj.position.y <= 0.87, `position.y=${obj.position.y}`);
  assert.ok(Math.abs(obj.position.x) < 0.05 && Math.abs(obj.position.z + 2.6) < 0.05, `pos=${JSON.stringify(obj.position)}`);
  assert.ok(Math.hypot(obj.velocity.x, obj.velocity.y, obj.velocity.z) < 0.02, `vel=${JSON.stringify(obj.velocity)}`);

  const frameCapture = await page.evaluate(() => {
   const t0 = performance.now();
   const gl = fakeXR.layer.gl;
   const w = fakeXR.layer.framebufferWidth, h = fakeXR.layer.framebufferHeight;
   const data = new Uint8Array(w * h * 4);
   gl.bindFramebuffer(gl.FRAMEBUFFER, fakeXR.layer.framebuffer);
   gl.finish();
   const t1 = performance.now();
   gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, data);
   const t2 = performance.now();
   let leftPixels = 0, rightPixels = 0;
   const mid = Math.floor(w / 2);
   for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
     const a = data[(y * w + x) * 4 + 3];
     if (a > 20) {
      if (x < mid) leftPixels++;
      else rightPixels++;
     }
    }
   }
   const t3 = performance.now();
   const c = document.createElement('canvas');
   c.width = w; c.height = h;
   const ctx = c.getContext('2d');
   const fg = document.createElement('canvas');
   fg.width = w; fg.height = h;
   const fgCtx = fg.getContext('2d');
   const im = fgCtx.createImageData(w, h);
   for (let y = 0; y < h; y++) im.data.set(data.subarray(y * w * 4, (y + 1) * w * 4), (h - 1 - y) * w * 4);
   fgCtx.putImageData(im, 0, 0);
   ctx.fillStyle = '#15201e';
   ctx.fillRect(0, 0, w, h);
   ctx.drawImage(fg, 0, 0);
   return {leftPixels, rightPixels, timing: {finish: +(t1 - t0).toFixed(1), read: +(t2 - t1).toFixed(1), count: +(t3 - t2).toFixed(1)}, png: c.toDataURL().split(',')[1]};
  });
  console.log('Stereo pixel counts:', {leftPixels: frameCapture.leftPixels, rightPixels: frameCapture.rightPixels, timing: frameCapture.timing});
  assert.ok(frameCapture.leftPixels > 2000, `Left eye pixel count too low: ${frameCapture.leftPixels}`);
  assert.ok(frameCapture.rightPixels > 2000, `Right eye pixel count too low: ${frameCapture.rightPixels}`);

  const previewPath = path.join(outDir, 'human-100k-preview.png');
  fs.writeFileSync(previewPath, Buffer.from(frameCapture.png, 'base64'));
  console.log('Saved stereo preview:', previewPath);

  assert.deepEqual(errors, [], `Console/page errors: ${errors.join('; ')}`);
  console.log('PASS: human_100k page-0 listing, 1.7m placement, facing check, spread reveal, stereo render, and 100k benchmark');
 } finally {
  await browser.close();
 }
})().catch(error => { console.error(error); process.exitCode = 1; });

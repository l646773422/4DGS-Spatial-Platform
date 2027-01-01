'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const ROOT = path.resolve(__dirname, '../..');
const DEMO_DIR = path.join(ROOT, 'dist', 'I3DV_Anchor_690_Windows');
const V3_PATH = path.join(ROOT, 'dist', 'I3DV_Anchor_690_v3.gsseq');
const OUT_DIR = path.join(ROOT, 'test-results', 'anchor-gsseq-v3');
const { tryLoadPlaywright } = require('./resolve-playwright.cjs');
const CHROME_PATH = process.env.CHROME_EXECUTABLE || 'C:/Program Files/Google/Chrome/Application/chrome.exe';

const anchorWorker = require('../../ar/anchor-sequence-worker.js');
const { packI3dvDirectory, convertI3dvToI3a1 } = require('../converters/pack-i3dv-gsseq-v3.cjs');

function requirePlaywright() {
  const pw = tryLoadPlaywright();
  if (!pw.ok) {
    console.log(`SKIP: test-anchor-gsseq-v3.cjs (${pw.reason})`);
    process.exit(0);
  }
  return pw.playwright;
}

function makeNodeFile(filePath, relPath = null) {
  const stat = fs.statSync(filePath);
  const name = path.basename(filePath);
  return {
    name,
    webkitRelativePath: relPath || name,
    size: stat.size,
    slice(start = 0, end = stat.size) {
      const clampedStart = Math.max(0, start);
      const clampedEnd = Math.min(stat.size, end);
      return {
        size: Math.max(0, clampedEnd - clampedStart),
        async arrayBuffer() {
          const len = Math.max(0, clampedEnd - clampedStart);
          const buf = Buffer.allocUnsafe(len);
          const fd = fs.openSync(filePath, 'r');
          try { fs.readSync(fd, buf, 0, len, clampedStart); } finally { fs.closeSync(fd); }
          return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
        },
      };
    },
  };
}

function startStaticServer(rootDir) {
  const mime = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'application/javascript; charset=utf-8',
    '.mjs': 'application/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.wasm': 'application/wasm',
    '.gsseq': 'application/octet-stream',
    '.i3dv': 'application/octet-stream',
  };
  const server = http.createServer((req, res) => {
    const cleanUrl = (req.url || '/').split('?')[0];
    let rel = decodeURIComponent(cleanUrl).replace(/^\/+/, '');
    if (!rel || rel.endsWith('/')) rel += 'index.html';
    const full = path.resolve(rootDir, rel);
    if (!full.startsWith(rootDir) || !fs.existsSync(full) || fs.statSync(full).isDirectory()) {
      res.writeHead(404).end('Not found');
      return;
    }
    const ext = path.extname(full).toLowerCase();
    res.writeHead(200, { 'Content-Type': mime[ext] || 'application/octet-stream' });
    fs.createReadStream(full).pipe(res);
  });
  return new Promise(resolve => {
    server.listen(0, '127.0.0.1', () => {
      resolve({ server, origin: `http://127.0.0.1:${server.address().port}` });
    });
  });
}

async function runUnitChecks() {
  if (!fs.existsSync(V3_PATH)) {
    packI3dvDirectory(DEMO_DIR, V3_PATH, { name: 'I3DV_Anchor_690', maxSlots: 10 });
  }
  const { inspectLocalPlySequence, describeSequence } = await import(
    pathToFileURL(path.join(ROOT, 'ar', 'ply-sequence-source.js')).href
  );

  // 1. Inspect .gsseq v3 container
  const v3File = makeNodeFile(V3_PATH);
  const seq = await inspectLocalPlySequence([v3File], { fps: 30 });
  assert.equal(seq.kind, 'gsseq');
  assert.equal(seq.version, 3);
  assert.equal(seq.codec, 'i3dv-anchor');
  assert.equal(seq.maxSlots, 10);
  assert.equal(seq.fps, 25);
  assert.equal(seq.frames.length, 10);
  assert.deepEqual(seq.frames.map(f => f.sourceFrame), [682, 684, 686, 688, 690, 692, 694, 696, 698, 700]);
  assert.equal(seq.frameStep, 2);
  assert.ok(describeSequence(seq).includes('10 帧'));

  // 2. Inspect raw .i3dv folder files
  const framesDir = path.join(DEMO_DIR, 'frames');
  const rawFiles = fs.readdirSync(framesDir)
    .filter(f => f.endsWith('.i3dv'))
    .map(f => makeNodeFile(path.join(framesDir, f), `frames/${f}`));
  const rawSeq = await inspectLocalPlySequence(rawFiles, { fps: 25 });
  assert.equal(rawSeq.kind, 'i3dv-files');
  assert.equal(rawSeq.codec, 'i3dv-anchor');
  assert.equal(rawSeq.maxSlots, 10);
  assert.equal(rawSeq.frames.length, 10);

  // 3. Worker I3A1 vs I3V1 decode parity & exact sub-gaussian sorting
  const f4 = seq.frames[4]; // frame 690
  const i3a1Buf = await v3File.slice(f4.offset, f4.offset + f4.byteLength).arrayBuffer();
  const parsedA1 = anchorWorker.parseAnchorFrame(i3a1Buf, [0, 0, -1], true);
  assert.equal(parsedA1.anchorCount, 38618);
  assert.equal(parsedA1.survivingSplats, 343202);
  assert.equal(parsedA1.order.length, 343202);
  assert.equal(parsedA1.exactSort, true);
  assert.ok(parsedA1.calibration);
  assert.deepEqual(parsedA1.calibration.sourceUp, [0, -1, 0]);
  assert.deepEqual(parsedA1.calibration.sourceFront, [0, 0, -1]);
  assert.ok(parsedA1.calibration.referenceHeight > 2.0 && parsedA1.calibration.referenceHeight < 3.0);

  const raw690 = fs.readFileSync(path.join(framesDir, 'frame000690.i3dv'));
  const rawAb = raw690.buffer.slice(raw690.byteOffset, raw690.byteOffset + raw690.byteLength);
  const parsedV1 = anchorWorker.parseAnchorFrame(rawAb, [0, 0, -1], true);
  assert.equal(parsedV1.anchorCount, parsedA1.anchorCount);
  assert.equal(parsedV1.survivingSplats, parsedA1.survivingSplats);
  assert.equal(parsedV1.order.length, parsedA1.order.length);
  assert.equal(parsedV1.exactSort, true);
  let maxSortPosErr = 0;
  for (let i = 0; i < parsedA1.sortPositions.length; i += 37) {
    maxSortPosErr = Math.max(maxSortPosErr, Math.abs(parsedV1.sortPositions[i] - parsedA1.sortPositions[i]));
  }
  assert.ok(maxSortPosErr < 1e-3, `Expected sub-mm sortPositions parity, got ${maxSortPosErr}`);
  for (let i = 0; i < 1000; i++) {
    assert.equal(parsedV1.crop[i], parsedA1.crop[i]);
    assert.equal(parsedV1.anchorFeat[i], parsedA1.anchorFeat[i]);
  }

  console.log(`PASS [Unit]: .gsseq v3 inspect + I3A1/I3V1 exact-sort parity (maxSortPosErr=${maxSortPosErr.toExponential(2)}, sort=${parsedA1.sortMs} ms, ${parsedA1.survivingSplats} splats)`);
}

async function runWebglGpuParityAndRender() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const { server, origin } = await startStaticServer(ROOT);
  const { chromium } = requirePlaywright();
  const browser = await chromium.launch({
    headless: true,
    executablePath: fs.existsSync(CHROME_PATH) ? CHROME_PATH : undefined,
    args: ['--enable-webgl', '--ignore-gpu-blocklist'],
  });

  try {
    // 1. Direct WebGL2 GPU MLP numerical parity vs inference.mjs CPU reference + visual render screenshot
    const page = await browser.newPage({ viewport: { width: 640, height: 640 } });
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));

    await page.goto(`${origin}/ar/xr/player.html`, { waitUntil: 'domcontentloaded' });

    const parityResult = await page.evaluate(async ({ origin }) => {
      const { decodeFrame, prepareGeometry, appearance } = await import(`${origin}/dist/I3DV_Anchor_690_Windows/inference.mjs`);
      const { ARGaussianRenderer } = await import(`${origin}/ar/gaussian-renderer.js`);
      const { AnchorSequenceController } = await import(`${origin}/ar/anchor-sequence-player.js`);

      // Fetch frame000690.i3dv and frame4 from v3 gsseq
      const rawResp = await fetch(`${origin}/dist/I3DV_Anchor_690_Windows/frames/frame000690.i3dv`);
      const rawBuf = await rawResp.arrayBuffer();
      const cpuFrame = decodeFrame(rawBuf);
      const cpuGeo = prepareGeometry(cpuFrame);
      const eye1 = [0.68, -1.28, -3.0];
      const eye2 = [-0.8, -1.0, 2.8];
      const cpuRgba1 = appearance(cpuGeo.state, eye1);
      const cpuRgba2 = appearance(cpuGeo.state, eye2);

      // Build canvas + WebGL2 renderer
      const canvas = document.createElement('canvas');
      canvas.width = 640;
      canvas.height = 640;
      canvas.style.cssText = 'position:fixed;inset:0;width:640px;height:640px;z-index:99999;background:#141a21;';
      document.body.appendChild(canvas);
      const gl = canvas.getContext('webgl2', { alpha: false, antialias: false, preserveDrawingBuffer: true });
      if (!gl) throw new Error('No WebGL2');

      const renderer = new ARGaussianRenderer(gl);

      // Decode frame via anchor-sequence-worker.js from v3 gsseq
      const v3Resp = await fetch(`${origin}/dist/I3DV_Anchor_690_v3.gsseq`);
      const v3Blob = await v3Resp.blob();
      const v3File = new File([v3Blob], 'I3DV_Anchor_690_v3.gsseq');
      const { inspectLocalPlySequence } = await import(`${origin}/ar/ply-sequence-source.js`);
      const seq = await inspectLocalPlySequence([v3File]);
      const frame4 = seq.frames[4]; // frame 690

      const worker = new Worker(`${origin}/ar/anchor-sequence-worker.js`);
      const decoded = await new Promise((resolve, reject) => {
        worker.onmessage = ({ data }) => (data.type === 'error' ? reject(new Error(data.message)) : resolve(data));
        worker.onerror = e => reject(new Error(e.message));
        worker.postMessage({
          type: 'decode',
          requestId: 1,
          frameIndex: 4,
          file: frame4.file,
          offset: frame4.offset,
          byteLength: frame4.byteLength,
          cameraBack: [0, 0, -1],
          needCalibration: true,
        });
      });
      worker.terminate();

      const slot = renderer.createAnchorSlot();
      slot.frameIndex = 4;
      slot.uploadGen = 1;
      await renderer.uploadAnchorSlot(slot, decoded);

      const tExp0 = performance.now();
      renderer.expandAnchorSlot(slot, eye1);
      gl.finish();
      const expandMs = +(performance.now() - tExp0).toFixed(2);

      const eng = renderer.anchorEngine;
      const splatRows = decoded.splatRows;
      const readTex = (tex, format, type, ArrayCtor) => {
        const fbo = gl.createFramebuffer();
        gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
        const out = new ArrayCtor(1024 * splatRows * 4);
        gl.readPixels(0, 0, 1024, splatRows, format, type, out);
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        gl.deleteFramebuffer(fbo);
        return out;
      };

      const gpuPos = readTex(eng.posTex, gl.RGBA, gl.FLOAT, Float32Array);
      const gpuQuat = readTex(eng.quatTex, gl.RGBA, gl.FLOAT, Float32Array);
      const gpuScale = readTex(eng.scaleTex, gl.RGBA, gl.FLOAT, Float32Array);
      const gpuRgba1 = readTex(eng.colorAlphaTex, gl.RGBA, gl.UNSIGNED_BYTE, Uint8Array);

      // Now update ONLY appearance for eye2
      const tApp0 = performance.now();
      renderer.updateAnchorAppearance(slot, eye2);
      gl.finish();
      const appearanceMs = +(performance.now() - tApp0).toFixed(2);
      const gpuRgba2 = readTex(eng.colorAlphaTex, gl.RGBA, gl.UNSIGNED_BYTE, Uint8Array);

      // Compare every surviving splat against CPU reference
      let maxPosErr = 0, maxScaleErr = 0, minQuatDot = 1;
      let maxColErr1 = 0, maxAlphaErr1 = 0, maxColErr2 = 0, maxAlphaErr2 = 0;
      let visible1 = 0, visible2 = 0, viewDiffCount = 0;
      let compactedIdx = 0;
      const { count, crop } = cpuFrame;
      for (let a = 0; a < count; a++) {
        for (let s = 0; s < 10; s++) {
          const splatId = a * 10 + s;
          if (crop[splatId * 4] <= 0) continue;
          const p4 = splatId * 4;
          const c4 = compactedIdx * 4;

          for (let k = 0; k < 3; k++) {
            maxPosErr = Math.max(maxPosErr, Math.abs(gpuPos[p4 + k] - cpuGeo.geometry[k][compactedIdx]));
            maxScaleErr = Math.max(maxScaleErr, Math.abs(gpuScale[p4 + k] - cpuGeo.geometry[3 + k][compactedIdx]));
          }
          const qDot = Math.abs(
            gpuQuat[p4] * cpuGeo.geometry[6][compactedIdx] +
            gpuQuat[p4 + 1] * cpuGeo.geometry[7][compactedIdx] +
            gpuQuat[p4 + 2] * cpuGeo.geometry[8][compactedIdx] +
            gpuQuat[p4 + 3] * cpuGeo.geometry[9][compactedIdx]
          );
          if (qDot < minQuatDot) minQuatDot = qDot;

          const ga1 = gpuRgba1[p4 + 3] / 255;
          const ca1 = cpuRgba1[c4 + 3];
          maxAlphaErr1 = Math.max(maxAlphaErr1, Math.abs(ga1 - ca1));
          if (ca1 > 0.02 && ga1 > 0.02) {
            visible1++;
            for (let k = 0; k < 3; k++) {
              maxColErr1 = Math.max(maxColErr1, Math.abs(gpuRgba1[p4 + k] / 255 - cpuRgba1[c4 + k]));
            }
          }

          const ga2 = gpuRgba2[p4 + 3] / 255;
          const ca2 = cpuRgba2[c4 + 3];
          maxAlphaErr2 = Math.max(maxAlphaErr2, Math.abs(ga2 - ca2));
          if (ca2 > 0.02 && ga2 > 0.02) {
            visible2++;
            for (let k = 0; k < 3; k++) {
              maxColErr2 = Math.max(maxColErr2, Math.abs(gpuRgba2[p4 + k] / 255 - cpuRgba2[c4 + k]));
            }
          }
          if (Math.abs(ga1 - ga2) > 0.1) viewDiffCount++;
          compactedIdx++;
        }
      }

      // Render GPU MLP + .gsseq v3 exact-sorted frame vs CPU FP32 exact-sorted reference for pixel-level parity!
      const { actorTransform, localCamera } = await import(`${origin}/ar/actor.js`);
      const config = { ...decoded.calibration, groundingTime: 0, local: true };
      const model = actorTransform(config, { x: 0, y: -0.8, z: -2.2 }, 1.6, 0.45);
      const proj = new Float32Array(16);
      const f = 1 / Math.tan((48 * Math.PI) / 360);
      const near = 0.05, far = 50;
      proj[0] = f; proj[5] = f; proj[10] = (far + near) / (near - far); proj[11] = -1; proj[14] = (2 * far * near) / (near - far);
      const view = new Float32Array([1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1]);
      const renderCam = localCamera(model, view);

      // Re-sort slot using anchor-sequence-worker's exact sort for renderCam.back
      const sWorker = new Worker(`${origin}/ar/anchor-sequence-worker.js`);
      sWorker.postMessage({ type: 'register', slotId: 0, frameIndex: 4, visibleIds: decoded.visibleIds, sortPositions: decoded.sortPositions });
      slot.order = await new Promise((res, rej) => {
        sWorker.onmessage = ({ data }) => (data.type === 'error' ? rej(new Error(data.message)) : res(data.order));
        sWorker.postMessage({ type: 'sort', requestId: 9, slotId: 0, frameIndex: 4, cameraBack: renderCam.back });
      });
      sWorker.terminate();

      renderer.expandAnchorSlot(slot, renderCam.eye);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.viewport(0, 0, 640, 640);
      gl.clearColor(0.08, 0.10, 0.13, 1.0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      renderer.draw(proj, view, model, renderCam.eye, 0, 1);

      const pixels = new Uint8Array(640 * 640 * 4);
      gl.readPixels(0, 0, 640, 640, gl.RGBA, gl.UNSIGNED_BYTE, pixels);

      // Render CPU FP32 exact-sorted reference for pixel-level MAE check
      const cpuRgbaRender = appearance(cpuGeo.state, renderCam.eye);
      const cpuCount = cpuGeo.state.splats;
      const cpuRows = Math.ceil(cpuCount / 1024);
      const cpuTexels = cpuRows * 1024;
      const posOpa = new Float32Array(cpuTexels * 4);
      const quatArr = new Float32Array(cpuTexels * 4);
      const scaleArr = new Float32Array(cpuTexels * 4);
      const colArr = new Float32Array(cpuTexels * 4);
      const bx = renderCam.back[0], by = renderCam.back[1], bz = renderCam.back[2];
      const visCpu = [];
      for (let i = 0; i < cpuCount; i++) {
        const p4 = i * 4;
        const a = cpuRgbaRender[p4 + 3];
        posOpa[p4] = cpuGeo.geometry[0][i]; posOpa[p4 + 1] = cpuGeo.geometry[1][i]; posOpa[p4 + 2] = cpuGeo.geometry[2][i]; posOpa[p4 + 3] = a;
        scaleArr[p4] = cpuGeo.geometry[3][i]; scaleArr[p4 + 1] = cpuGeo.geometry[4][i]; scaleArr[p4 + 2] = cpuGeo.geometry[5][i];
        quatArr[p4] = cpuGeo.geometry[6][i]; quatArr[p4 + 1] = cpuGeo.geometry[7][i]; quatArr[p4 + 2] = cpuGeo.geometry[8][i]; quatArr[p4 + 3] = cpuGeo.geometry[9][i];
        colArr[p4] = cpuRgbaRender[p4]; colArr[p4 + 1] = cpuRgbaRender[p4 + 1]; colArr[p4 + 2] = cpuRgbaRender[p4 + 2];
        if (a >= 1 / 255) {
          visCpu.push([i, -(bx * posOpa[p4] + by * posOpa[p4 + 1] + bz * posOpa[p4 + 2])]);
        }
      }
      visCpu.sort((a, b) => b[1] - a[1]);
      const cpuOrder = new Uint32Array(visCpu.length);
      for (let i = 0; i < visCpu.length; i++) cpuOrder[i] = visCpu[i][0];
      const refSlot = renderer.createStaticSlot();
      await renderer.uploadStaticSlot(refSlot, {
        count: cpuCount, rows: cpuRows, shCoeffs: 0, shStride: 1, shRows: 1, halfFloat: false,
        posOpa, quat: quatArr, scaleSigma: scaleArr, colorCenter: colArr, shData: new Float32Array(4), order: cpuOrder, sampledGeometry: null,
      });
      renderer.useResident(refSlot);
      gl.clearColor(0.08, 0.10, 0.13, 1.0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      renderer.draw(proj, view, model, renderCam.eye, 0, 1);
      const refPixels = new Uint8Array(640 * 640 * 4);
      gl.readPixels(0, 0, 640, 640, gl.RGBA, gl.UNSIGNED_BYTE, refPixels);
      renderer.releaseResidents([refSlot]);

      let nonBgPixels = 0, fgAbsErr = 0;
      for (let i = 0; i < pixels.length; i += 4) {
        const isFg = Math.abs(refPixels[i] - 20) > 10 || Math.abs(refPixels[i + 1] - 26) > 10 || Math.abs(refPixels[i + 2] - 33) > 10;
        if (isFg) {
          nonBgPixels++;
          fgAbsErr += (Math.abs(pixels[i] - refPixels[i]) + Math.abs(pixels[i + 1] - refPixels[i + 1]) + Math.abs(pixels[i + 2] - refPixels[i + 2])) / 3;
        }
      }
      const fgMae255 = nonBgPixels ? +(fgAbsErr / nonBgPixels).toFixed(3) : 999;

      const singleSlotMiB = +(renderer.gpuBytes / 1048576).toFixed(2);
      // Also test ActorPlayer + AnchorSequenceController with synthetic 25-frame sequence to verify 10-slot cap & 10 Hz throttling!
      const { ActorPlayer } = await import(`${origin}/ar/actor.js`);
      const bigFrames = Array.from({ length: 25 }, (_, i) => ({
        ...seq.frames[i % seq.frames.length],
        index: i,
        sourceFrame: 682 + i * 2,
      }));
      const bigSeq = { ...seq, name: 'Synth25', frames: bigFrames, maxSlots: 10 };
      const actor = new ActorPlayer(gl);
      await actor.load({ id: 'test-anchor-25', name: 'Synth25', type: '4dgs', localSequence: bigSeq });

      // Simulate 60 Hz display loop over 800 ms while smoothly rotating head & advancing playback
      const ctrl = actor.plySequence;
      assert = (cond, msg) => { if (!cond) throw new Error(msg); };
      assert(ctrl instanceof AnchorSequenceController, 'Expected AnchorSequenceController');
      assert(ctrl.slots.length === 10, `Expected exactly 10 slots, got ${ctrl.slots.length}`);

      // Pause to test BOTH gentle 30 Hz cadence AND fast-rotation immediate MLP trigger!
      actor.playing = false;
      // 1) Gentle motion (~0.8 deg/frame at 60 Hz over 500 ms) -> should stay throttled to 30 Hz (~15 updates)
      let t = performance.now() + 200;
      actor.prepareFrame(view, { x: 0, y: -0.8, z: -2.4 }, 1.6, 0, t);
      const startAppUpdates = ctrl.mlpAppearanceUpdates;
      const startImmediate = ctrl.mlpImmediateUpdates;
      let gentleYaw = 0;
      for (let step = 0; step < 30; step++) {
        t += 16.67; // 60 Hz over 500 ms
        gentleYaw += 0.014; // ~0.8 deg/frame (< 3 deg immediate threshold)
        const fr = actor.prepareFrame(view, { x: 0, y: -0.8, z: -2.4 }, 1.6, gentleYaw, t);
        // Simulate stereo draw: 2 eyes per display frame (MLP should NOT re-run in drawView!)
        actor.drawView(proj, view, fr);
        actor.drawView(proj, view, fr);
      }
      const appUpdatesIn500ms = ctrl.mlpAppearanceUpdates - startAppUpdates;
      const gentleImmediate = ctrl.mlpImmediateUpdates - startImmediate;

      // 2) Fast gesture spin (~10 deg/frame at 60 Hz = 600 deg/s for 6 frames = 100 ms) -> MUST trigger immediately EVERY frame!
      const fastStartUpdates = ctrl.mlpAppearanceUpdates;
      const fastStartImmediate = ctrl.mlpImmediateUpdates;
      for (let step = 0; step < 6; step++) {
        t += 16.67;
        gentleYaw += 0.18; // ~10.3 deg/frame (> 3 deg immediate threshold)
        const fr = actor.prepareFrame(view, { x: 0, y: -0.8, z: -2.4 }, 1.6, gentleYaw, t);
        actor.drawView(proj, view, fr);
        actor.drawView(proj, view, fr);
      }
      const fastSpinUpdates = ctrl.mlpAppearanceUpdates - fastStartUpdates;
      const fastSpinImmediate = ctrl.mlpImmediateUpdates - fastStartImmediate;
      const tenSlotVramMiB = +(actor.renderer.gpuBytes / 1048576).toFixed(1);

      // Resume playback and step through frames to verify slot eviction & streaming across >10 frames
      actor.playing = true;
      const seenFrames = new Set();
      for (let step = 0; step < 45; step++) {
        t += 40; // advance 40 ms per tick
        actor.prepareFrame(view, { x: 0, y: -0.8, z: -2.4 }, 1.6, 0, t);
        seenFrames.add(actor.metrics.currentFrame);
        await new Promise(r => setTimeout(r, 15));
      }

      const finalMetrics = { ...actor.metrics };
      const fullTenSlotVramMiB = finalMetrics.gpuTextureMiB;
      actor.dispose();

      // Re-draw clean GPU MLP + exact-sorted view for visual screenshot inspection
      renderer.expandAnchorSlot(slot, renderCam.eye);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.viewport(0, 0, 640, 640);
      gl.clearColor(0.08, 0.10, 0.13, 1.0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      renderer.draw(proj, view, model, renderCam.eye, 0, 1);
      renderer.dispose();

      return {
        compactedIdx,
        expandMs,
        appearanceMs,
        singleSlotMiB,
        tenSlotVramMiB: fullTenSlotVramMiB,
        initialVramMiB: tenSlotVramMiB,
        fgMae255,
        maxPosErr: +maxPosErr.toExponential(2),
        maxScaleErr: +maxScaleErr.toExponential(2),
        minQuatDot: +minQuatDot.toFixed(6),
        maxColErr1: +maxColErr1.toFixed(4),
        maxAlphaErr1: +maxAlphaErr1.toFixed(4),
        maxColErr2: +maxColErr2.toFixed(4),
        maxAlphaErr2: +maxAlphaErr2.toFixed(4),
        visible1,
        visible2,
        viewDiffCount,
        nonBgPixels,
        poolSlots: 10,
        appUpdatesIn500ms,
        gentleImmediate,
        fastSpinUpdates,
        fastSpinImmediate,
        streamedUniqueFrames: seenFrames.size,
        finalMetrics,
      };
    }, { origin });

    await page.screenshot({ path: path.join(OUT_DIR, 'anchor-gpu-render.png') });
    assert.equal(errors.length, 0, `Page errors: ${errors.join('; ')}`);

    assert.equal(parityResult.compactedIdx, 343202);
    assert.ok(parityResult.maxPosErr < 1e-3, `Position error too high: ${parityResult.maxPosErr}`);
    assert.ok(parityResult.maxScaleErr < 5e-3, `Scale error too high: ${parityResult.maxScaleErr}`);
    assert.ok(parityResult.minQuatDot > 0.998, `Quaternion dot too low: ${parityResult.minQuatDot}`);
    assert.ok(parityResult.maxColErr1 < 0.02, `Color1 error too high: ${parityResult.maxColErr1}`);
    assert.ok(parityResult.maxAlphaErr1 < 0.02, `Alpha1 error too high: ${parityResult.maxAlphaErr1}`);
    assert.ok(parityResult.maxColErr2 < 0.02, `Color2 error too high: ${parityResult.maxColErr2}`);
    assert.ok(parityResult.maxAlphaErr2 < 0.02, `Alpha2 error too high: ${parityResult.maxAlphaErr2}`);
    assert.ok(parityResult.viewDiffCount > 5000, `Expected view-dependent opacity change, got ${parityResult.viewDiffCount}`);
    assert.ok(parityResult.nonBgPixels > 15000, `Expected rendered dancer pixels, got ${parityResult.nonBgPixels}`);
    assert.ok(parityResult.fgMae255 < 1.5, `Expected pixel parity fgMAE < 1.5/255 vs CPU FP32 exact sort, got ${parityResult.fgMae255}/255`);
    assert.ok(parityResult.appUpdatesIn500ms >= 13 && parityResult.appUpdatesIn500ms <= 16, `Expected ~15 appearance updates in 500ms at 30 Hz, got ${parityResult.appUpdatesIn500ms}`);
    assert.equal(parityResult.gentleImmediate, 0, `Expected 0 immediate updates during gentle motion, got ${parityResult.gentleImmediate}`);
    assert.equal(parityResult.fastSpinUpdates, 6, `Expected all 6 fast-spin frames to update MLP immediately, got ${parityResult.fastSpinUpdates}`);
    assert.ok(parityResult.fastSpinImmediate >= 3, `Expected timer-bypassing immediate updates during fast spin, got ${parityResult.fastSpinImmediate}`);
    assert.ok(parityResult.streamedUniqueFrames >= 12, `Expected streaming across >10 frames, saw ${parityResult.streamedUniqueFrames}`);
    assert.ok(parityResult.tenSlotVramMiB < 130, `Expected 10-slot VRAM < 130 MiB for PICO, got ${parityResult.tenSlotVramMiB} MiB`);

    console.log('PASS [WebGL2 GPU MLP Parity + 10-Slot Streaming + 30Hz/Immediate Appearance]:', JSON.stringify({
      expandMs: parityResult.expandMs,
      appearanceMs: parityResult.appearanceMs,
      tenSlotVramMiB: parityResult.tenSlotVramMiB,
      fgMae255: parityResult.fgMae255,
      maxPosErr: parityResult.maxPosErr,
      maxScaleErr: parityResult.maxScaleErr,
      minQuatDot: parityResult.minQuatDot,
      maxColErr1: parityResult.maxColErr1,
      maxAlphaErr1: parityResult.maxAlphaErr1,
      maxColErr2: parityResult.maxColErr2,
      maxAlphaErr2: parityResult.maxAlphaErr2,
      nonBgPixels: parityResult.nonBgPixels,
      appUpdatesIn500ms: parityResult.appUpdatesIn500ms,
      fastSpinUpdates: parityResult.fastSpinUpdates,
      fastSpinImmediate: parityResult.fastSpinImmediate,
      streamedUniqueFrames: parityResult.streamedUniqueFrames,
    }, null, 2));

    // 2. /ar/xr/ landing page UI file picker test with .gsseq v3
    const xrPage = await browser.newPage({ viewport: { width: 1024, height: 768 } });
    const xrErrors = [];
    xrPage.on('pageerror', e => xrErrors.push(e.message));
    await xrPage.goto(`${origin}/ar/xr/`, { waitUntil: 'networkidle' });
    await xrPage.setInputFiles('#local-seq-files', V3_PATH);
    await xrPage.waitForFunction(
      () => (document.getElementById('local-seq-status')?.textContent || '').includes('I3DV_Anchor_690'),
      { timeout: 10000 }
    );
    const xrStatus = await xrPage.textContent('#local-seq-status');
    assert.ok(xrStatus.includes('10 帧'), `Unexpected /ar/xr/ status: ${xrStatus}`);
    assert.equal(xrErrors.length, 0, `/ar/xr/ errors: ${xrErrors.join('; ')}`);
    console.log(`PASS [/ar/xr/ UI]: ${xrStatus}`);

    // 3. /ar/xr/player.html UI file picker test with .gsseq v3
    const playerPage = await browser.newPage({ viewport: { width: 1024, height: 768 } });
    const playerErrors = [];
    playerPage.on('pageerror', e => playerErrors.push(e.message));
    await playerPage.goto(`${origin}/ar/xr/player.html`, { waitUntil: 'networkidle' });
    await playerPage.setInputFiles('#local-seq-files', V3_PATH);
    await playerPage.waitForFunction(
      () => (document.getElementById('local-seq-status')?.textContent || '').includes('I3DV_Anchor_690'),
      { timeout: 10000 }
    );
    const playerStatus = await playerPage.textContent('#local-seq-status');
    assert.ok(playerStatus.includes('10 帧'), `Unexpected /ar/xr/player.html status: ${playerStatus}`);
    assert.equal(playerErrors.length, 0, `/ar/xr/player.html errors: ${playerErrors.join('; ')}`);
    console.log(`PASS [/ar/xr/player.html UI]: ${playerStatus}`);
  } finally {
    await browser.close();
    server.close();
  }
}

(async () => {
  await runUnitChecks();
  await runWebglGpuParityAndRender();
  console.log('ALL ANCHOR GSSEQ V3 CHECKS PASSED');
})().catch(err => {
  console.error(err);
  process.exit(1);
});

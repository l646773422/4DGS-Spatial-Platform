'use strict';
// Structural regression guard against Adreno/ANGLE Vulkan VkPipeline stalls,
// lazy mid-show texture uploads, and rAF main-thread stalls:
//   1. ThreeStageHost must NOT merely linkProgram() — it must primePipelines() via real 1x1
//      gl.draw* calls (real RGBA colorWriteMask, MSAA RenderPass, depth/blend states) during
//      loading so standby -> snap -> tunnel -> grotto -> title -> stage unveil triggers:
//        - 0 runtime gl.linkProgram calls
//        - 0 cold (program, depthTest, depthWrite, blend) VkPipeline draws after warmup
//        - 0 late large (>= 256x256) gl.texImage2D / gl.generateMipmap uploads mid-show
//   2. XRObjectRenderer.prewarmOverlays() must prime ALL native overlays (snapCharge, snapImpact,
//      realityRip, portals, palmMenuButton, telekinesis) via real 1x1 draws on the first FBO so
//      first snap/exit triggers 0 cold pipelines and 0 late texture uploads.
//   3. sunShadow shader + FBO + touchStaticSlot must prewarm cleanly.
//   4. XRCrashRecorder.checkpoint() must NOT synchronously write localStorage during immersive XR rAF.

const assert = require('node:assert/strict');
const { run } = require('./show-browser.cjs');

run('prewarm-zero-compiles', async ({ page, origin }) => {
  await page.goto(origin + '/ar/content/catalog.json');
  const result = await page.evaluate(async () => {
    const T = await import('/ar/vendor/three/build/three.module.min.js');
    const { ThreeStageHost } = await import('/ar/xr/objects/stage/three-stage-host.js');
    const { XRCrashRecorder } = await import('/ar/xr/objects/crash-recorder.js');
    const { ARGaussianRenderer } = await import('/ar/gaussian-renderer.js');
    const { ActorOptics } = await import('/ar/xr/objects/stage/optics-v2.js');
    const { XRObjectRenderer } = await import('/ar/xr/objects/renderer.js');

    const gl = document.createElement('canvas').getContext('webgl2', { antialias: false, alpha: true, depth: true });
    const W = 256, H = 144;
    const fb = gl.createFramebuffer(), crb = gl.createRenderbuffer(), drb = gl.createRenderbuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.bindRenderbuffer(gl.RENDERBUFFER, crb); gl.renderbufferStorage(gl.RENDERBUFFER, gl.RGBA8, W, H);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, crb);
    gl.bindRenderbuffer(gl.RENDERBUFFER, drb); gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT24, W, H);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, drb);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);

    // Instrument WebGL2 to simulate ANGLE/Adreno VkPipeline cache keying and lazy texture uploads.
    let nextProgId = 1;
    const progIds = new WeakMap();
    const progId = p => {
      if (!p) return 0;
      let id = progIds.get(p);
      if (!id) { id = nextProgId++; progIds.set(p, id); }
      return id;
    };
    const orig = {
      drawArrays: gl.drawArrays.bind(gl),
      drawElements: gl.drawElements.bind(gl),
      drawArraysInstanced: gl.drawArraysInstanced.bind(gl),
      drawElementsInstanced: gl.drawElementsInstanced.bind(gl),
      linkProgram: gl.linkProgram.bind(gl),
      texImage2D: gl.texImage2D.bind(gl),
      generateMipmap: gl.generateMipmap.bind(gl),
    };
    let recordingPhase = 'warmup';
    let currentStep = 'init';
    let warmedPipelines = new Set();
    let coldPipelines = [];
    let lateLinks = [];
    let lateLargeUploads = [];

    function pipelineKey() {
      const p = progId(gl.getParameter(gl.CURRENT_PROGRAM));
      const dt = gl.isEnabled(gl.DEPTH_TEST) ? 1 : 0;
      const dw = gl.getParameter(gl.DEPTH_WRITEMASK) ? 1 : 0;
      const cm = gl.getParameter(gl.COLOR_WRITEMASK).map(v => v ? 1 : 0).join('');
      const bl = gl.isEnabled(gl.BLEND) ? 1 : 0;
      const bState = bl
        ? [
            gl.getParameter(gl.BLEND_SRC_RGB),
            gl.getParameter(gl.BLEND_DST_RGB),
            gl.getParameter(gl.BLEND_SRC_ALPHA),
            gl.getParameter(gl.BLEND_DST_ALPHA),
          ].join(',')
        : 'none';
      return `p${p}:dt${dt}:dw${dw}:cm${cm}:bl${bState}`;
    }

    function onDraw(fn, args) {
      const key = pipelineKey();
      if (recordingPhase === 'warmup') {
        warmedPipelines.add(key);
      } else if (recordingPhase === 'live' && !warmedPipelines.has(key)) {
        coldPipelines.push({ step: currentStep, key });
        warmedPipelines.add(key);
      }
      return fn(...args);
    }

    gl.drawArrays = (...a) => onDraw(orig.drawArrays, a);
    gl.drawElements = (...a) => onDraw(orig.drawElements, a);
    gl.drawArraysInstanced = (...a) => onDraw(orig.drawArraysInstanced, a);
    gl.drawElementsInstanced = (...a) => onDraw(orig.drawElementsInstanced, a);
    gl.linkProgram = (...a) => {
      if (recordingPhase === 'live') lateLinks.push({ step: currentStep, prog: progId(a[0]) });
      return orig.linkProgram(...a);
    };
    gl.texImage2D = (...a) => {
      if (recordingPhase === 'live') {
        // Check both 9-arg (width=a[3], height=a[4]) and 6-arg Canvas/ImageData (src=a[5]) overloads.
        const w = a.length >= 9 ? a[3] : (a[5]?.width ?? 0);
        const h = a.length >= 9 ? a[4] : (a[5]?.height ?? 0);
        if (Math.max(w, h) >= 256) lateLargeUploads.push({ step: currentStep, op: 'texImage2D', w, h });
      }
      return orig.texImage2D(...a);
    };
    gl.generateMipmap = (...a) => {
      if (recordingPhase === 'live') lateLargeUploads.push({ step: currentStep, op: 'generateMipmap' });
      return orig.generateMipmap(...a);
    };

    const cam = new T.PerspectiveCamera(78, W / H, 0.05, 220);
    cam.position.set(0, 1.55, 4.2); cam.lookAt(0, 1.05, 0); cam.updateMatrixWorld();
    const view = {
      eye: 'left', viewport: { x: 0, y: 0, width: W, height: H },
      matrix: cam.matrixWorld.elements,
      viewMatrix: cam.matrixWorldInverse.elements,
      projection: cam.projectionMatrix.elements,
    };
    const vp = new Float32Array(16);
    {
      const m = new T.Matrix4().multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);
      vp.set(m.elements);
    }

    const stageResults = {};
    const stageIds = ['snow-sunrise-16k', 'steppe-horizon', 'dunhuang-grotto', 'snowfield-sunrise', 'neon-arena'];
    const openingCfg = { variant: 'antigravity', title: '冰原烈焰', subtitle: 'SNOWFIELD SUNRISE' };
    const timeline = [
      { label: 'standby', opening: { ...openingCfg, config: openingCfg, standby: true, standbyClock: 0.5, time: 0, plaqueAlpha: 1, plaqueDissolve: 0, tunnelAlpha: 0, vaultAlpha: 0, standbyAlpha: 1, gain: 1, quality: 'lite' }, reveal: 0, t: 0 },
      { label: 'snap-t=0.3', opening: { ...openingCfg, config: openingCfg, standby: false, time: 0.3, plaqueAlpha: 1, plaqueDissolve: 0.4, tunnelAlpha: 0, vaultAlpha: 0, standbyAlpha: 0.6, gain: 1, quality: 'lite' }, reveal: 0, t: 0.3 },
      { label: 'tunnel-t=2.0', opening: { ...openingCfg, config: openingCfg, standby: false, time: 2.0, plaqueAlpha: 0, plaqueDissolve: 1, tunnelAlpha: 1, vaultAlpha: 0, standbyAlpha: 0, gain: 1, quality: 'lite' }, reveal: 0, t: 2.0 },
      { label: 'tunnel-t=4.1', opening: { ...openingCfg, config: openingCfg, standby: false, time: 4.1, plaqueAlpha: 0, plaqueDissolve: 1, tunnelAlpha: 1, vaultAlpha: 0, standbyAlpha: 0, gain: 1, quality: 'lite' }, reveal: 0, t: 4.1 },
      { label: 'grotto-t=8.5', opening: { ...openingCfg, config: openingCfg, standby: false, time: 8.5, plaqueAlpha: 0, plaqueDissolve: 1, tunnelAlpha: 0.5, vaultAlpha: 0.5, standbyAlpha: 0, gain: 1, quality: 'lite' }, reveal: 0, t: 8.5 },
      { label: 'grotto-t=10.5', opening: { ...openingCfg, config: openingCfg, standby: false, time: 10.5, plaqueAlpha: 0, plaqueDissolve: 1, tunnelAlpha: 0, vaultAlpha: 1, standbyAlpha: 0, gain: 1, quality: 'lite' }, reveal: 0, t: 10.5 },
      { label: 'title-t=13.5', opening: { ...openingCfg, config: openingCfg, standby: false, time: 13.5, plaqueAlpha: 0, plaqueDissolve: 1, tunnelAlpha: 0, vaultAlpha: 1, titleAlpha: 1, standbyAlpha: 0, gain: 1, quality: 'lite' }, reveal: 0, t: 13.5 },
      { label: 'unveil-t=17.6', opening: { ...openingCfg, config: openingCfg, standby: false, time: 17.6, plaqueAlpha: 0, plaqueDissolve: 1, tunnelAlpha: 0, vaultAlpha: 0, titleAlpha: 0, standbyAlpha: 0, gain: 1, quality: 'lite' }, reveal: 0.4, t: 17.6 },
      { label: 'stage-t=22.5', opening: null, reveal: 1, t: 22.5 },
    ];

    for (const sid of stageIds) {
      warmedPipelines = new Set();
      coldPipelines = [];
      lateLinks = [];
      lateLargeUploads = [];
      recordingPhase = 'warmup';
      currentStep = 'load';

      const host = new ThreeStageHost(gl, { production: true });
      await host.load(sid, new AbortController().signal, {
        profile: 'premiere-v2',
        opening: openingCfg,
      });

      const makeScene = (step) => ({
        stageRoot: { center: [0, 0, 0], yaw: 0, matrix: new T.Matrix4().elements },
        intro: { reducedMotion: false },
        motions: [],
        opening: step.opening,
        line: { entryMode: sid === 'neon-arena' ? 'spotlight-reveal' : 'first-light', awakenAtSec: 18, bpm: 120 },
        stageState: {
          id: sid, light: 1, reveal: step.reveal, target: 1, pulse: 0,
          prologue: true, age: Math.max(0, step.t - 18), solarAge: step.t - 18,
          quality: 'lite',
          effects: { bloom: false, beams: true, fog: true, particles: true, reflection: false, rings: true },
          opticsV2: { reflection: false, coreDepth: false, detailPbr: 1, normalMaps: false, sunShadow: false },
        },
        clock: { time: step.t, stageTime: step.t, bass: 0.2, mid: 0.2, high: 0.2, pulse: 0.1, onset: 0, hold: 0 },
      });

      // Warmup behind loading panel: link programs + run the 1x1 primePipelines pass for both A & C!
      let fid = 0;
      const standbyScene = makeScene(timeline[0]);
      while ((!host.warmed || host.pipelinePrimedKeys.size < 2) && fid < 24) {
        host.update({ frameId: fid++, time: fid * 14, framebufferWidth: W, framebufferHeight: H }, standbyScene, 'opaque');
        host.draw('A', view, fb);
        host.draw('C', view, fb);
        if (!host.warmed) await new Promise(requestAnimationFrame);
      }
      const warmedDiag = host.diagnostics();

      // Switch to LIVE playback: ZERO cold pipelines, ZERO links, ZERO late large uploads!
      recordingPhase = 'live';
      let maxRuntimeCompiles = 0;
      const newPrograms = [];
      for (const step of timeline) {
        currentStep = step.label;
        const before = host.renderer.info.programs.length;
        const sc = makeScene(step);
        host.update({ frameId: fid++, time: step.t * 1000, framebufferWidth: W, framebufferHeight: H }, sc, 'opaque');
        host.draw('A', view, fb);
        host.draw('C', view, fb);
        const after = host.renderer.info.programs.length;
        if (after > before) {
          newPrograms.push({ step: step.label, before, after, last: host.diagnostics().lastProgram });
        }
        maxRuntimeCompiles = Math.max(maxRuntimeCompiles, host.diagnostics().runtimeCompiles);
      }
      const finalDiag = host.diagnostics();
      stageResults[sid] = {
        warmed: host.warmed,
        primedPipelines: warmedDiag.primedPipelines,
        warmedPipelineKeys: warmedPipelines.size,
        warmedProgramCount: warmedDiag.warmedProgramCount,
        finalProgramCount: finalDiag.programCount,
        runtimeCompiles: finalDiag.runtimeCompiles,
        maxRuntimeCompiles,
        newPrograms,
        coldPipelines,
        lateLinks,
        lateLargeUploads,
        glErr: gl.getError(),
      };
      host.dispose();
    }

    // 2. Verify XRObjectRenderer.prewarmOverlays() primes EVERY native overlay VkPipeline & texture
    //    via real 1x1 draws on the first FBO, so snap charge/impact/exit trigger 0 cold pipelines!
    warmedPipelines = new Set();
    coldPipelines = [];
    lateLinks = [];
    lateLargeUploads = [];
    recordingPhase = 'warmup';
    currentStep = 'overlay-prewarm';

    const osr = new XRObjectRenderer(gl, { premiere: true });
    osr.enablePremiere({ ActorOptics, mirrorHeights: {}, mirrorView: () => ({}) });
    osr.prewarmOverlays(fb, view);

    recordingPhase = 'live';
    const at = [0, 1.4, 3.0];
    const left = [-0.15, 1.4, 3.0], right = [0.15, 1.4, 3.0];
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.viewport(0, 0, W, H);
    gl.enable(gl.SCISSOR_TEST); gl.scissor(0, 0, W, H);
    gl.bindVertexArray(osr.vao);
    gl.colorMask(true, true, true, true);
    gl.enable(gl.BLEND);
    gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.depthMask(false);

    // Depth-tested overlays
    gl.enable(gl.DEPTH_TEST);
    currentStep = 'live-portals';
    osr.portals.draw(vp, view.matrix, { a: { center: at, normal: [0, 0, 1], right: [1, 0, 0], up: [0, 1, 0], radius: 0.4, reveal: 1, id: 'a' }, b: null }, null, 100, null, [], 1);
    currentStep = 'live-telekinesis-floor';
    osr.telekinesis.drawFloor(vp, { anchor: { x: 0, y: 0, z: 0 }, phase: 'active', strength: 0.8, height: 1.6, yaw: 0 }, 100, false);

    // Non-depth-tested overlays (exact snap-charge -> snap-impact -> reality-rip -> palm-menu -> telekinesis-palm!)
    gl.disable(gl.DEPTH_TEST);
    currentStep = 'live-snap-charge';
    osr.snapCharge.draw(vp, view.matrix, { phase: 'charging', progress: 0.7, position: at }, 100);
    osr.snapCharge.draw(vp, view.matrix, { phase: 'ready', progress: 1, readyFor: 120, position: at }, 200);
    osr.snapCharge.draw(vp, view.matrix, { phase: 'released', progress: 0.4, position: at }, 300);
    currentStep = 'live-snap-impact';
    osr.snapImpact.draw(vp, view.matrix, { origin: at, target: [0, 0, 0], floorY: 0, kind: 'summon', startTime: 0 }, 20);
    osr.snapImpact.draw(vp, view.matrix, { origin: at, target: [0, 0, 0], floorY: 0, kind: 'exit', startTime: 0 }, 120);
    currentStep = 'live-reality-rip';
    osr.realityRip.draw(vp, view.matrix, { left, right, center: at, progress: 0.6, burst: 0.3, primeRatio: 1 }, true, 100);
    currentStep = 'live-palm-menu';
    osr.palmMenuButton.draw(vp, view.matrix, { position: at, radius: 0.05, open: 1, proximity: 0.5, pulse: 0.6 }, true);
    currentStep = 'live-telekinesis-palm';
    osr.telekinesis.drawPalm(vp, view.matrix, { palm: at, phase: 'active', strength: 0.8 }, 100);

    const overlayPrewarmed = {
      overlaysPrimed: osr.overlaysPrimed,
      primedOverlayCount: osr.primedOverlayCount,
      warmedPipelineKeys: warmedPipelines.size,
      coldPipelines: [...coldPipelines],
      lateLinks: [...lateLinks],
      lateLargeUploads: [...lateLargeUploads],
      glErr: gl.getError(),
    };
    osr.dispose();

    // 3. Verify XRCrashRecorder does NOT synchronously touch localStorage on immersive checkpoints
    recordingPhase = 'off';
    let syncWrites = 0;
    const origSetItem = Storage.prototype.setItem;
    const rec = new XRCrashRecorder({ app: 'test-prewarm', getSnapshot: () => ({ phase: 'running' }) });
    const runId = rec.startRun({ mode: 'immersive-vr', showId: 'snow-sunrise-16k' }, null);
    Storage.prototype.setItem = function (...a) { syncWrites++; return origSetItem.apply(this, a); };
    let writesDuringCheckpoints = 0, cpCount = 0, writesOnStop = 0;
    try {
      rec.checkpoint('awaken-0.5', { intervalMs: 13.8 });
      rec.checkpoint('awaken', { intervalMs: 13.9 });
      rec.checkpoint('first-frame-change', { intervalMs: 13.8 });
      rec.checkpoint('awaken+0.5', { intervalMs: 13.8 });
      writesDuringCheckpoints = syncWrites;
      cpCount = rec.checkpoints.length;
      rec.stopIntent({ stopReason: 'user-exit' });
      writesOnStop = syncWrites - writesDuringCheckpoints;
    } finally {
      Storage.prototype.setItem = origSetItem;
      rec.stopHeartbeat();
      localStorage.removeItem('4dgs-xr-v2:test-prewarm:' + runId);
    }
    const persistedCheckpoints = rec.reportFor(runId)?.checkpoints?.map(c => c.tag) || [];

    // 4. Verify sunShadow prewarm path compiles coverageProgram & creates shadow FBO cleanly
    const gaussian = new ARGaussianRenderer(gl, null);
    gaussian.floatAccum = false;
    gaussian.optics = new ActorOptics(gaussian, { desktop: false });
    const slot = gaussian.createStaticSlot(0);
    const n = 16;
    const packed = new Uint32Array(1024 * 4);
    const chunks = new Float32Array(1280 * 4);
    chunks[3] = 1; chunks[4] = 1; chunks[5] = 1; chunks[9] = -3; chunks[10] = -3; chunks[11] = -3;
    chunks[15] = 1; chunks[16] = 1; chunks[17] = 1;
    await gaussian.uploadStaticSlot(slot, {
      chunk4dv: true, count: n, rows: 1, chunkRows: 1, shCoeffs: 0, shStride: 0,
      packed, chunks, order: Uint32Array.from({ length: n }, (_, i) => i),
    });
    slot.subset = gaussian.optics.select(Uint32Array.from({ length: n }, (_, i) => i), new Float32Array(n * 3), null, null);
    const idMat = new Float32Array([1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1]);
    const touched = gaussian.touchStaticSlot(slot);
    gaussian.drawSlot(slot, view.projection, view.viewMatrix, idMat, [0, 1.5, 4], 0, 0, { pass: 'shadow' });
    const shadowPrewarmed = {
      touched,
      hasShadowFbo: !!gaussian.optics.shadow,
      hasShadowProgram: gaussian.optics.coverageVariants.has('SUN_SHADOWCHUNK_4DV'),
      glErr: gl.getError(),
    };
    gaussian.optics.dispose();
    gaussian.dispose();

    gl.deleteFramebuffer(fb); gl.deleteRenderbuffer(crb); gl.deleteRenderbuffer(drb);
    return {
      stageResults,
      overlayPrewarmed,
      recorderCheck: { writesDuringCheckpoints, cpCount, writesOnStop, persistedCheckpoints },
      shadowPrewarmed,
    };
  });

  for (const [sid, r] of Object.entries(result.stageResults)) {
    assert.equal(r.warmed, true, `${sid} failed to warm`);
    assert.ok(r.primedPipelines > 0, `${sid} did not run primePipelines()`);
    assert.equal(r.runtimeCompiles, 0, `${sid} compiled shaders after warmup: ${JSON.stringify(r.newPrograms)}`);
    assert.equal(r.maxRuntimeCompiles, 0, `${sid} had mid-timeline shader compiles: ${JSON.stringify(r.newPrograms)}`);
    assert.deepEqual(r.coldPipelines, [], `${sid} had cold VkPipeline draws during live playback: ${JSON.stringify(r.coldPipelines)}`);
    assert.deepEqual(r.lateLinks, [], `${sid} called gl.linkProgram during live playback: ${JSON.stringify(r.lateLinks)}`);
    assert.deepEqual(r.lateLargeUploads, [], `${sid} had late large texture/mipmap uploads during live playback: ${JSON.stringify(r.lateLargeUploads)}`);
    assert.equal(r.glErr, 0, `${sid} GL error: ${r.glErr}`);
  }
  assert.equal(result.overlayPrewarmed.overlaysPrimed, true, 'XRObjectRenderer overlays not primed');
  assert.ok(result.overlayPrewarmed.primedOverlayCount >= 7, 'Not all native overlays primed');
  assert.deepEqual(result.overlayPrewarmed.coldPipelines, [], `Native overlays had cold VkPipeline draws on first snap/use: ${JSON.stringify(result.overlayPrewarmed.coldPipelines)}`);
  assert.deepEqual(result.overlayPrewarmed.lateLinks, [], `Native overlays linked programs at runtime: ${JSON.stringify(result.overlayPrewarmed.lateLinks)}`);
  assert.deepEqual(result.overlayPrewarmed.lateLargeUploads, [], `Native overlays uploaded large textures at runtime: ${JSON.stringify(result.overlayPrewarmed.lateLargeUploads)}`);
  assert.equal(result.overlayPrewarmed.glErr, 0, 'overlay prewarm GL error');
  assert.equal(result.recorderCheck.writesDuringCheckpoints, 0, 'XRCrashRecorder synchronously wrote localStorage during immersive checkpoints');
  assert.equal(result.recorderCheck.cpCount, 4, 'XRCrashRecorder missed in-memory checkpoints');
  assert.ok(result.recorderCheck.writesOnStop >= 1, 'XRCrashRecorder did not persist synchronously on stopIntent');
  assert.deepEqual(result.recorderCheck.persistedCheckpoints, ['awaken-0.5', 'awaken', 'first-frame-change', 'awaken+0.5']);
  assert.equal(result.shadowPrewarmed.touched, true, 'touchStaticSlot failed');
  assert.equal(result.shadowPrewarmed.hasShadowFbo, true, 'sunShadow FBO not prewarmed');
  assert.equal(result.shadowPrewarmed.hasShadowProgram, true, 'sunShadow shader not prewarmed');
  assert.equal(result.shadowPrewarmed.glErr, 0, 'sunShadow prewarm GL error');
  return result;
}).catch(err => { console.error(err); process.exitCode = 1; });

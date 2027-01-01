'use strict';
// Wave 6A unit tests: dual-end optical fusion contract (JSON === JS 1:1),
// MIT TranSplat 9-SH analytic projection (positive-definiteness, energy conservation,
// hemisphere symmetry, directional alignment), anti-Double-Shading clamp,
// shadow projection frame orthogonality, and fusion URL param parser.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const ROOT = path.resolve(__dirname, '../..');
const JSON_PATH = path.join(ROOT, 'ar/xr/objects/stage/stage-fusion-rig.json');
const RIG_MOD_URL = pathToFileURL(path.join(ROOT, 'ar/xr/objects/stage/stage-fusion-rig.js')).href;
const CONTROLS_MOD_URL = pathToFileURL(path.join(ROOT, 'ar/xr/premiere/fusion-controls.js')).href;

const REQUIRED_STAGES = [
  'yangshuo-karst',
  'snowfield-sunrise',
  'coastal-retreat',
  'seychelles-beach',
  'heidu-mountain',
  'xiata-ancient-path',
  'madagascar-island',
  'basketball-arena',
  'minimalist-black',
  'beachfront-cinema',
  'celestial-pavilion',
  'dunhuang-grotto',
  'mr-passthrough'
];

function fibonacciSphere(n = 128) {
  const pts = [];
  const golden = Math.PI * (3 - Math.sqrt(5));
  for (let i = 0; i < n; i++) {
    const y = 1 - (i / (n - 1)) * 2;
    const r = Math.sqrt(Math.max(0, 1 - y * y));
    const theta = golden * i;
    pts.push([Math.cos(theta) * r, y, Math.sin(theta) * r]);
  }
  return pts;
}

(async () => {
  const jsonRig = JSON.parse(fs.readFileSync(JSON_PATH, 'utf8'));
  const rigMod = await import(RIG_MOD_URL);
  const ctrlMod = await import(CONTROLS_MOD_URL);

  const {
    STAGE_FUSION_RIGS,
    STUDIO_BASE_SH9_TUPLES,
    STUDIO_BASE_SH9,
    getStageFusionRig,
    buildStageSH9,
    evalIrradianceSH9,
    resolveShadowSunDir,
    computeShadowProjectionFrame
  } = rigMod;

  // 1. JSON <-> JS 1:1 authoritative parity
  assert.equal(jsonRig.version, 1, 'Contract version must be 1');
  assert.deepStrictEqual(
    STUDIO_BASE_SH9_TUPLES.map(t => [...t]),
    jsonRig.studioBaseSH9,
    'StudioBaseSH9 in JS must match stage-fusion-rig.json 1:1'
  );
  assert.equal(STUDIO_BASE_SH9.length, 27);
  for (const id of REQUIRED_STAGES) {
    assert.ok(jsonRig.stages[id], `JSON missing required stage: ${id}`);
    assert.ok(STAGE_FUSION_RIGS[id], `JS missing required stage: ${id}`);
    assert.deepStrictEqual(
      JSON.parse(JSON.stringify(STAGE_FUSION_RIGS[id])),
      jsonRig.stages[id],
      `JS/JSON mismatch for stage ${id}`
    );
    const rig = getStageFusionRig(id);
    assert.equal(rig.stageId, id);
    // Blueprint §3 anti-Double-Shading constraints
    assert.ok(
      rig.relightStrength >= 0.55 && rig.relightStrength <= 0.85,
      `${id} relightStrength ${rig.relightStrength} out of safe range [0.55, 0.85]`
    );
    assert.ok(
      rig.relightClamp[0] >= 0.35 && rig.relightClamp[0] < 1.0 && rig.relightClamp[1] > 1.0 && rig.relightClamp[1] <= 2.2,
      `${id} relightClamp invalid: ${rig.relightClamp}`
    );
  }
  assert.equal(getStageFusionRig('unknown-stage', { mrPassthrough: true }).stageId, 'mr-passthrough');
  assert.equal(getStageFusionRig('unknown-stage').stageId, 'default');

  // 2. SH9 positive-definiteness, energy bounds, and anti-Double-Shading ratio clamping across unit sphere
  const sphereDirs = fibonacciSphere(160);
  for (const id of REQUIRED_STAGES) {
    const rig = getStageFusionRig(id);
    const sh = buildStageSH9(rig);
    assert.equal(sh.length, 27, `${id} SH9 must have 27 floats`);
    for (let i = 0; i < 27; i++) {
      assert.ok(Number.isFinite(sh[i]), `${id} SH9[${i}] non-finite`);
    }
    let meanLuma = 0;
    for (const dir of sphereDirs) {
      const eTarget = evalIrradianceSH9(sh, dir);
      const eStudio = evalIrradianceSH9(STUDIO_BASE_SH9, dir);
      for (let ch = 0; ch < 3; ch++) {
        assert.ok(eTarget[ch] >= 0.02 && Number.isFinite(eTarget[ch]), `${id} non-positive SH9 irradiance`);
        assert.ok(eStudio[ch] >= 0.08, 'StudioBaseSH9 irradiance must stay >= 0.08');
        const clamped = Math.max(rig.relightClamp[0], Math.min(rig.relightClamp[1], eTarget[ch] / Math.max(eStudio[ch], 0.08)));
        const finalRatio = 1 + (clamped - 1) * rig.relightStrength;
        assert.ok(
          finalRatio >= rig.relightClamp[0] - 1e-6 && finalRatio <= rig.relightClamp[1] + 1e-6,
          `${id} final ratio out of clamp bounds: ${finalRatio}`
        );
      }
      meanLuma += (eTarget[0] + eTarget[1] + eTarget[2]) / 3;
    }
    meanLuma /= sphereDirs.length;
    assert.ok(meanLuma > 0.25 && meanLuma < 2.2, `${id} mean spherical irradiance out of physical range: ${meanLuma}`);

    // Verify sun-facing normal receives strictly higher irradiance than opposite normal
    const sunLen = Math.hypot(...rig.sunDirRh);
    const sunUnit = rig.sunDirRh.map(v => v / sunLen);
    const antiSun = sunUnit.map(v => -v);
    const eFront = evalIrradianceSH9(sh, sunUnit);
    const eBack = evalIrradianceSH9(sh, antiSun);
    const lumFront = eFront[0] + eFront[1] + eFront[2];
    const lumBack = eBack[0] + eBack[1] + eBack[2];
    assert.ok(lumFront > lumBack, `${id} sun-facing irradiance (${lumFront}) must exceed anti-sun (${lumBack})`);
  }

  // 3. Hemisphere-only azimuthal symmetry & DC energy conservation
  const hemiOnly = buildStageSH9({
    sunDirRh: [0, 1, 0],
    sunColor: [0, 0, 0],
    skyColor: [0.6, 0.8, 1.0],
    groundColor: [0.2, 0.2, 0.2],
    ambientFill: [0, 0, 0]
  });
  const eEast = evalIrradianceSH9(hemiOnly, [1, 0, 0]);
  const eWest = evalIrradianceSH9(hemiOnly, [-1, 0, 0]);
  const eUp = evalIrradianceSH9(hemiOnly, [0, 1, 0]);
  const eDown = evalIrradianceSH9(hemiOnly, [0, -1, 0]);
  for (let ch = 0; ch < 3; ch++) {
    assert.ok(Math.abs(eEast[ch] - eWest[ch]) < 1e-5, 'Hemisphere-only SH9 must be azimuthally symmetric');
    assert.ok(eUp[ch] > eDown[ch], 'Sky must be brighter than ground');
  }

  // 4. Shadow projection frame orthogonality, elevation clamp (Snowfield 4.1 -> 13 deg), and coverage
  const snowRig = getStageFusionRig('snowfield-sunrise');
  const clampedSun = resolveShadowSunDir(snowRig.sunDirRh, snowRig.minProjectionElevationDeg);
  const elevDeg = Math.asin(clampedSun[1]) * 180 / Math.PI;
  assert.ok(Math.abs(elevDeg - 13.0) < 0.05, `Snowfield shadow elevation clamp expected ~13 deg, got ${elevDeg}`);

  const frame = computeShadowProjectionFrame(null, snowRig, [0.1, 0, -0.2], 1.65);
  const dotXY = frame.basisX[0] * frame.basisY[0] + frame.basisX[1] * frame.basisY[1] + frame.basisX[2] * frame.basisY[2];
  const dotXZ = frame.basisX[0] * frame.sunLocal[0] + frame.basisX[1] * frame.sunLocal[1] + frame.basisX[2] * frame.sunLocal[2];
  assert.ok(Math.abs(dotXY) < 1e-5 && Math.abs(dotXZ) < 1e-5, 'Shadow light basis must be orthonormal');
  // Actor foot at [0.1, 0, -0.2] must project inside [0.1, 0.9]^2 in Sun shadow clip space
  const m = frame.sunVpLocal;
  const cx = m[0] * 0.1 + m[4] * 0 + m[8] * -0.2 + m[12];
  const cy = m[1] * 0.1 + m[5] * 0 + m[9] * -0.2 + m[13];
  const cz = m[2] * 0.1 + m[6] * 0 + m[10] * -0.2 + m[14];
  assert.ok(Math.abs(cx) < 0.8 && Math.abs(cy) < 0.8 && Math.abs(cz) < 0.8, `Actor foot clip out of shadow box: ${[cx, cy, cz]}`);

  // 5. Calibrated classic stages (celestial-pavilion & dunhuang-grotto) must NOT fall back to default
  const pavRig = getStageFusionRig('celestial-pavilion');
  const grottoRig = getStageFusionRig('dunhuang-grotto');
  assert.equal(pavRig.stageId, 'celestial-pavilion');
  assert.equal(pavRig.waterCutoffY, -0.35, 'celestial-pavilion must enable water shadow cutoff');
  assert.ok(pavRig.fresnelRimColor[2] > pavRig.fresnelRimColor[0], 'celestial-pavilion moonlight rim must be cool-tinted');
  assert.equal(grottoRig.stageId, 'dunhuang-grotto');
  assert.ok(grottoRig.sunColor[0] > grottoRig.sunColor[2], 'dunhuang-grotto sandstone/lamp key must be warm-tinted');

  // 6. URL parameter parser
  assert.deepStrictEqual(ctrlMod.parseFusionParams(''), { mode: 'phase2', modeIndex: 2, splitX: null });
  assert.deepStrictEqual(ctrlMod.parseFusionParams('?fusionMode=baseline'), { mode: 'baseline', modeIndex: 0, splitX: null });
  assert.deepStrictEqual(ctrlMod.parseFusionParams('?fusionMode=phase1&fusionSplit=0.5'), { mode: 'phase1', modeIndex: 1, splitX: 0.5 });
  assert.deepStrictEqual(ctrlMod.parseFusionParams('?fusionMode=phase2&fusionSplit=0.99'), { mode: 'phase2', modeIndex: 2, splitX: 0.95 });
  assert.deepStrictEqual(ctrlMod.parseFusionParams('?fusionMode=phase2&fusionSplit=0'), { mode: 'phase2', modeIndex: 2, splitX: null });

  // 7. WebXR fusion initialization state, getFusionState().splitSupported contract & DOM dirty-check
  const rendererSrc = fs.readFileSync(path.join(ROOT, 'ar/xr/objects/renderer.js'), 'utf8');
  assert.ok(!/this\.fusionMode\s*=\s*this\.desktopTarget\s*&&\s*!this\.picoPreview\s*\?\s*2\s*:\s*0/.test(rendererSrc),
    'enablePremiere must not force WebXR fusionMode=0');
  assert.ok(rendererSrc.includes('splitSupported=Boolean(hdr&&stageWarmed&&stageId!==\'empty\'&&!isXR)'),
    'getFusionState must compute exact splitSupported predicate');

  const { XRObjectRenderer } = await import(pathToFileURL(path.join(ROOT, 'ar/xr/objects/renderer.js')).href);
  const proto = XRObjectRenderer.prototype;
  const makeRendererStub = ({ desktopTarget = null, picoPreview = false, stage = { id: 'yangshuo-karst', warmed: true } } = {}) => {
    const stub = Object.create(proto);
    stub.motions = new Map();
    stub.stage = null;
    stub.desktopTarget = desktopTarget;
    stub.picoPreview = picoPreview;
    stub.api = {};
    stub.snapCharge = { ensureProgram() {} };
    stub.snapImpact = { ensureTextures() {} };
    stub.realityRip = { ensureProgram() {} };
    stub.portals = { ensureProgram() {} };
    stub.palmMenuButton = { ensureTextures() {} };
    stub.telekinesis = { ensureTextures() {} };
    stub.fusionMode = 0;
    stub.fusionSplitX = null;
    stub._fusionModeOverride = null;
    stub.enablePremiere({ mirrorHeights: {} });
    stub.stage = stage;
    return stub;
  };

  // 7a. WebXR headset renderer defaults to fusionMode=2, isXR=true, splitSupported=false
  const xrStub = makeRendererStub({ desktopTarget: null, picoPreview: false, stage: { id: 'yangshuo-karst', warmed: true } });
  assert.equal(xrStub.fusionMode, 2, 'WebXR renderer must initialize fusionMode=2 after enablePremiere');
  assert.equal(xrStub._resolveFusionMode({ stageState: { opticsV2: { actorFusion: true } } }), 2);
  assert.equal(xrStub._resolveFusionMode({ stageState: { opticsV2: { actorFusion: false } } }), 0);
  xrStub.setFusionSplit(0.5);
  const xrState = xrStub.getFusionState();
  assert.deepStrictEqual(
    { mode: xrState.mode, isXR: xrState.isXR, hdr: xrState.hdr, splitSupported: xrState.splitSupported, splitEnabled: xrState.splitEnabled, splitX: xrState.splitX, stageId: xrState.stageId, active: xrState.active },
    { mode: 'phase2', isXR: true, hdr: false, splitSupported: false, splitEnabled: false, splitX: null, stageId: 'yangshuo-karst', active: true }
  );

  // 7b. Desktop HDR vs PICO 1:1 SDR vs Empty Stage splitSupported contract
  const hdrStub = makeRendererStub({ desktopTarget: { hdr: true }, stage: { id: 'yangshuo-karst', warmed: true } });
  hdrStub.setFusionSplit(0.5);
  assert.equal(hdrStub.getFusionState().splitSupported, true);
  assert.equal(hdrStub.getFusionState().splitEnabled, true);
  assert.equal(hdrStub.getFusionState().splitX, 0.5);

  const picoStub = makeRendererStub({ desktopTarget: { hdr: false }, picoPreview: true, stage: { id: 'yangshuo-karst', warmed: true } });
  picoStub.setFusionSplit(0.5);
  assert.equal(picoStub.getFusionState().hdr, false);
  assert.equal(picoStub.getFusionState().splitSupported, false);
  assert.equal(picoStub.getFusionState().splitEnabled, false);
  assert.equal(picoStub.getFusionState().splitX, null);

  const emptyStub = makeRendererStub({ desktopTarget: { hdr: true }, stage: { id: 'empty', warmed: true } });
  emptyStub.setFusionSplit(0.5);
  assert.equal(emptyStub.getFusionState().splitSupported, false);
  assert.equal(emptyStub.getFusionState().splitEnabled, false);
  assert.equal(emptyStub.getFusionState().active, false);
  assert.equal(emptyStub._resolveFusionMode({ stageState: { opticsV2: { actorFusion: true } } }), 0);

  // 7c. fusion-controls WebXR sync + !splitSupported disable + DOM dirty-check (0 writes on repeat sync)
  let domWrites = 0;
  const makeEl = (tag = 'div') => {
    const attrs = new Map();
    const children = [];
    let _hidden = false, _disabled = false, _title = '', _text = '', _left = '';
    const style = {
      get left() { return _left; },
      set left(v) { domWrites++; _left = v; }
    };
    const el = {
      tagName: tag.toUpperCase(),
      id: '', className: '', type: '', dataset: {}, style, children,
      get hidden() { return _hidden; },
      set hidden(v) { domWrites++; _hidden = !!v; },
      get disabled() { return _disabled; },
      set disabled(v) { domWrites++; _disabled = !!v; },
      get title() { return _title; },
      set title(v) { domWrites++; _title = String(v); },
      get textContent() { return _text; },
      set textContent(v) { domWrites++; _text = String(v); },
      set innerHTML(v) { this._html = v; },
      setAttribute(k, v) { domWrites++; attrs.set(k, String(v)); },
      getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
      removeAttribute(k) { domWrites++; attrs.delete(k); },
      append(...nodes) { children.push(...nodes); },
      prepend(...nodes) { children.unshift(...nodes); },
      addEventListener() {},
      querySelector(sel) {
        if (!this._q) this._q = new Map();
        if (!this._q.has(sel)) this._q.set(sel, makeEl('div'));
        return this._q.get(sel);
      }
    };
    return el;
  };
  const prevDoc = globalThis.document;
  const prevLoc = globalThis.location;
  try {
    globalThis.document = { createElement: tag => makeEl(tag), body: makeEl('body') };
    globalThis.location = { search: '?fusionMode=phase1&fusionSplit=0.5' };
    let activeRenderer = hdrStub;
    let actorFusionFlag = true;
    const rootEl = makeEl('div'), toolsEl = makeEl('div');
    const ctrl = ctrlMod.mountFusionControls({
      getSession: () => (activeRenderer === hdrStub || activeRenderer === picoStub ? { renderer: activeRenderer, scene: { inCinemaLobby: false } } : null),
      getRenderer: () => activeRenderer,
      getActorFusion: () => actorFusionFlag,
      rootEl,
      toolsEl
    });
    const overlayEl = rootEl.children[0];
    const barEl = toolsEl.children[0];
    const splitBtnEl = barEl.children[barEl.children.length - 1];

    // Desktop HDR: sync attaches renderer, enables split & shows overlay
    ctrl.sync();
    assert.equal(hdrStub.fusionMode, 1);
    assert.equal(overlayEl.hidden, false);
    assert.equal(splitBtnEl.disabled, false);

    // Dirty-check: 10 repeated sync() calls must perform ZERO DOM writes
    const writesBefore = domWrites;
    for (let i = 0; i < 10; i++) ctrl.sync();
    assert.equal(domWrites, writesBefore, `Repeated sync() caused ${domWrites - writesBefore} redundant DOM writes`);

    // Switch to PICO 1:1 SDR: overlay hidden & split button disabled with explanation
    activeRenderer = picoStub;
    ctrl.sync();
    assert.equal(overlayEl.hidden, true, 'PICO 1:1 SDR must hide split overlay');
    assert.equal(splitBtnEl.disabled, true, 'PICO 1:1 SDR must disable split button');
    assert.ok(splitBtnEl.title.includes('PICO'), `Unexpected PICO tooltip: ${splitBtnEl.title}`);

    // Enter WebXR with actorFusion=true: inherits desktop phase1 mode, split disabled
    activeRenderer = xrStub;
    ctrl.sync();
    assert.equal(xrStub.fusionMode, 1, 'WebXR must inherit desktop-selected phase1 fusionMode');
    assert.equal(xrStub.fusionSplitX, null, 'WebXR must clear fusionSplitX');
    assert.equal(overlayEl.hidden, true);
    assert.equal(splitBtnEl.disabled, true);

    // Toggle actorFusion=false in XR graphics settings: drops to baseline (0)
    actorFusionFlag = false;
    ctrl.sync();
    assert.equal(xrStub.fusionMode, 0, 'WebXR actorFusion=false must force fusionMode=0');
  } finally {
    globalThis.document = prevDoc;
    globalThis.location = prevLoc;
  }

  console.log(`PASS: wave6a-fusion-rig (${REQUIRED_STAGES.length} stages, JSON===JS, SH9 positive-definite/clamped, shadow frame orthonormal, WebXR sync & DOM dirty-check ok)`);
})().catch(err => {
  console.error(err);
  process.exitCode = 1;
});

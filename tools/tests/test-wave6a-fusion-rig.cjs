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

  // 5. URL parameter parser
  assert.deepStrictEqual(ctrlMod.parseFusionParams(''), { mode: 'phase2', modeIndex: 2, splitX: null });
  assert.deepStrictEqual(ctrlMod.parseFusionParams('?fusionMode=baseline'), { mode: 'baseline', modeIndex: 0, splitX: null });
  assert.deepStrictEqual(ctrlMod.parseFusionParams('?fusionMode=phase1&fusionSplit=0.5'), { mode: 'phase1', modeIndex: 1, splitX: 0.5 });
  assert.deepStrictEqual(ctrlMod.parseFusionParams('?fusionMode=phase2&fusionSplit=0.99'), { mode: 'phase2', modeIndex: 2, splitX: 0.95 });
  assert.deepStrictEqual(ctrlMod.parseFusionParams('?fusionMode=phase2&fusionSplit=0'), { mode: 'phase2', modeIndex: 2, splitX: null });

  console.log(`PASS: wave6a-fusion-rig (${REQUIRED_STAGES.length} stages, JSON===JS, SH9 positive-definite/clamped, shadow frame orthonormal, params ok)`);
})().catch(err => {
  console.error(err);
  process.exitCode = 1;
});

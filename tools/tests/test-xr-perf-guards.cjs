'use strict';
// Static architectural lint guard for recurring PICO XR tearing & calibration regressions:
//   1. Runtime Vulkan/Adreno pipeline-state mutations (.depthWrite=, .depthTest=, .depthFunc=,
//      .blending=, .blendSrc=, .blendDst=, .transparent=, .colorWrite=) inside stage/opening code.
//      Mutating pipeline state mid-show invalidates VkPipeline cache and triggers a synchronous
//      Adreno shader compile stall + VR frame tearing.
//   2. Codec-hardcoded floor fitting in ar/sog-floor.js, ar/xr/premiere/preflight.js, and
//      ar/xr/premiere/runtime.js (must support both sog-quantized v2 and chunk-4dv v4).

const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');

const ROOT = path.resolve(__dirname, '../..');

function walkJs(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walkJs(full, out);
    else if (entry.name.endsWith('.js')) out.push(full);
  }
  return out;
}

const MUTATION_RE = /\.\s*(depthWrite|depthTest|depthFunc|blending|blendSrc|blendDst|blendSrcAlpha|blendDstAlpha|transparent|colorWrite)\s*=/g;

function checkPipelineStateMutations(rootDir = ROOT) {
  const stageDir = path.join(rootDir, 'ar/xr/objects/stage');
  const violations = [];
  for (const file of walkJs(stageDir)) {
    const rel = path.relative(rootDir, file).replace(/\\/g, '/');
    const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (/^\s*\/\//.test(line) || line.includes('@pipeline-static')) continue;
      let match;
      MUTATION_RE.lastIndex = 0;
      while ((match = MUTATION_RE.exec(line)) !== null) {
        violations.push(
          `${rel}:${i + 1} mutates .${match[1]} — mutating Three.js material pipeline state at runtime ` +
          `triggers a cold Adreno Vulkan VkPipeline compile and VR tearing. Keep pipeline state immutable ` +
          `on the Material or pre-create two Materials so ThreeStageHost.primePipelines() primes both during loading.`
        );
      }
    }
  }
  return violations;
}

function checkFloorFittingCodecs(rootDir = ROOT) {
  const files = [
    'ar/sog-floor.js',
    'ar/xr/premiere/preflight.js',
    'ar/xr/premiere/runtime.js',
  ];
  const violations = [];
  for (const rel of files) {
    const src = fs.readFileSync(path.join(rootDir, rel), 'utf8');
    if (src.includes("'sog-quantized'") && !src.includes("'chunk-4dv'")) {
      violations.push(
        `${rel} gates floor grounding on 'sog-quantized' without 'chunk-4dv'. ` +
        `Support both codecs in ar/sog-floor.js, preflight.js, and runtime.js so v4 actors never sink into the floor.`
      );
    }
  }
  return violations;
}

if (require.main === module) {
  const pipelineViolations = checkPipelineStateMutations();
  const codecViolations = checkFloorFittingCodecs();
  const all = [...pipelineViolations, ...codecViolations];
  if (all.length) {
    console.error('XR PERF/GROUNDING GUARD FAILED:\n' + all.map(v => '  - ' + v).join('\n'));
    process.exit(1);
  }
  // Self-test: prove our detector catches the real past mistakes (grotto depthWrite & neon-arena blending).
  const grottoPastMistake = '   rockMat.depthWrite = ga > 0.92;';
  const arenaPastMistake = '  enclosureMat.blending=enclosureAlpha.value<.99?T.CustomBlending:T.NoBlending;';
  assert.ok(MUTATION_RE.test(grottoPastMistake), 'Guard must catch grotto rockMat.depthWrite mutation');
  MUTATION_RE.lastIndex = 0;
  assert.ok(MUTATION_RE.test(arenaPastMistake), 'Guard must catch neon-arena enclosureMat.blending mutation');
  console.log('PASS: xr-perf-guards (0 runtime Vulkan pipeline mutations, v2+v4 floor grounding consistent)');
}

module.exports = { checkPipelineStateMutations, checkFloorFittingCodecs };

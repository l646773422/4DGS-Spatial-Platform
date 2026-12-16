// Deterministic scenario catalog and camera trajectory generators (Mode A & Mode B).

import { lookAt, perspective } from '../gl-renderer.js';

export const STANDARD_MONO = { width: 1080, height: 1920, fov: 48 };
export const STANDARD_STEREO = { width: 2880, height: 1440, eyeWidth: 1440, eyeHeight: 1440, fov: 72, ipd: 0.064 };

export function stereoViews(eyeCenter, target, ipd = 0.064) {
  const dx = eyeCenter[0] - target[0];
  const dy = eyeCenter[1] - target[1];
  const dz = eyeCenter[2] - target[2];
  const len = Math.hypot(dx, dy, dz) || 1;
  const bx = dx / len, by = dy / len, bz = dz / len;
  // right = normalize(cross([0,1,0], back))
  let rx = bz, ry = 0, rz = -bx;
  const rlen = Math.hypot(rx, ry, rz) || 1;
  rx /= rlen; rz /= rlen;
  const half = ipd * 0.5;
  const leftEye = [eyeCenter[0] - rx * half, eyeCenter[1], eyeCenter[2] - rz * half];
  const rightEye = [eyeCenter[0] + rx * half, eyeCenter[1], eyeCenter[2] + rz * half];
  const leftTarget = [target[0] - rx * half, target[1], target[2] - rz * half];
  const rightTarget = [target[0] + rx * half, target[1], target[2] + rz * half];
  return {
    centerView: lookAt(eyeCenter, target),
    leftView: lookAt(leftEye, leftTarget),
    rightView: lookAt(rightEye, rightTarget),
  };
}

export function applyRoll(view, rollRad) {
  if (!rollRad) return view;
  const c = Math.cos(rollRad), s = Math.sin(rollRad);
  const out = new Float32Array(view);
  for (let col = 0; col < 4; col++) {
    const x = view[col * 4];
    const y = view[col * 4 + 1];
    out[col * 4] = c * x - s * y;
    out[col * 4 + 1] = s * x + c * y;
  }
  return out;
}

export function orbitEye(angleRad, radius, height = 1.05, center = [0, 0.88, 0]) {
  return [
    center[0] + Math.sin(angleRad) * radius,
    height,
    center[2] + Math.cos(angleRad) * radius,
  ];
}

// Each scenario defines:
// - id, category, tiers: ['smoke'|'standard'|'full'], pipelines, mode: 'A'|'B'
// - stereo, resolution, durationSec (Mode A) or measureFrames (Mode B), mobileSafe
// - poseAt(elapsedSec, phaseIndex) -> { eye, target, roll, subPhase, eventTag }
// - checkpoints: fixed poses for post-timing golden capture
export const SCENARIOS = [
  {
    id: 'canary-anchor',
    category: 'canary',
    tiers: ['smoke', 'standard', 'full'],
    pipelines: ['ftc', 'gsseq-v2', 'gsseq-v1', 'static'],
    mode: 'B',
    stereo: false,
    resolution: { width: 1080, height: 1920, fov: 48 },
    measureFrames: 45,
    kDraws: 4,
    mobileSafe: true,
    poseAt() {
      return { eye: [0, 1.02, 2.35], target: [0, 0.88, 0], roll: 0, subPhase: 'canary' };
    },
    checkpoints: [],
  },
  {
    id: 'core-static-camera',
    category: 'core',
    tiers: ['smoke', 'standard', 'full'],
    pipelines: ['ftc', 'gsseq-v2', 'gsseq-v1', 'static'],
    mode: 'A',
    stereo: false,
    resolution: STANDARD_MONO,
    durationSec: 5.0,
    mobileSafe: true,
    poseAt(t) {
      // First 70% plays at 1x with fixed camera; last 30% pauses animation to verify idle sort drop.
      const paused = t >= 3.5;
      return {
        eye: [0.15, 1.04, 2.35],
        target: [0, 0.88, 0],
        roll: 0,
        paused,
        subPhase: paused ? 'paused-static' : 'playing-static',
      };
    },
    checkpoints: [
      { id: 'front', time: 0.4, eye: [0.15, 1.04, 2.35], target: [0, 0.88, 0] },
      { id: 'effect-reveal', time: 0.4, eye: [0.15, 1.04, 2.35], target: [0, 0.88, 0], revealProgress: 0.65 },
    ],
  },
  {
    id: 'core-mono-orbit',
    category: 'core',
    tiers: ['smoke', 'standard', 'full'],
    pipelines: ['ftc', 'gsseq-v2', 'gsseq-v1', 'static'],
    mode: 'A',
    stereo: false,
    resolution: STANDARD_MONO,
    durationSec: 6.0,
    mobileSafe: true,
    poseAt(t) {
      // 0..4s: smooth 360 orbit; 4..6s: pure translation + roll (order invariance check per R16).
      if (t < 4.0) {
        const ang = (t / 4.0) * Math.PI * 2;
        return { eye: orbitEye(ang, 2.35, 1.05), target: [0, 0.88, 0], roll: 0, subPhase: 'orbit' };
      }
      const u = (t - 4.0) / 2.0;
      const shiftX = Math.sin(u * Math.PI * 2) * 0.28;
      const shiftZ = 2.35 - Math.sin(u * Math.PI) * 0.35;
      const roll = Math.sin(u * Math.PI * 2) * 0.25;
      return { eye: [shiftX, 1.05, shiftZ], target: [shiftX, 0.88, 0], roll, subPhase: 'translate-roll' };
    },
    checkpoints: [
      { id: 'front', time: 0.6, eye: [0, 1.05, 2.35], target: [0, 0.88, 0] },
      { id: 'side', time: 1.2, eye: [2.35, 1.05, 0], target: [0, 0.88, 0] },
    ],
  },
  {
    id: 'core-closeup-overdraw',
    category: 'core',
    tiers: ['standard', 'full'],
    pipelines: ['ftc', 'gsseq-v2', 'gsseq-v1', 'static'],
    mode: 'A',
    stereo: false,
    resolution: STANDARD_MONO,
    durationSec: 5.0,
    mobileSafe: true,
    poseAt(t) {
      const ang = Math.sin(t * 0.9) * 0.45;
      return { eye: orbitEye(ang, 0.88, 1.02, [0, 0.95, 0]), target: [0, 0.95, 0], roll: 0, subPhase: 'closeup' };
    },
    checkpoints: [
      { id: 'closeup', time: 0.5, eye: [0, 1.02, 0.88], target: [0, 0.95, 0] },
    ],
  },
  {
    id: 'core-fast-turn',
    category: 'core',
    tiers: ['standard', 'full'],
    pipelines: ['ftc', 'gsseq-v2', 'gsseq-v1', 'static'],
    mode: 'A',
    stereo: false,
    resolution: STANDARD_MONO,
    durationSec: 5.5,
    mobileSafe: true,
    poseAt(t) {
      // 0..3.5s rapid 3.5 rad/s rotation; 3.5..5.5s hold to measure post-turn sort recovery.
      if (t < 3.5) {
        return { eye: orbitEye(t * 3.5, 2.25, 1.04), target: [0, 0.88, 0], roll: 0, subPhase: 'fast-turn' };
      }
      const settledAng = 3.5 * 3.5;
      return {
        eye: orbitEye(settledAng, 2.25, 1.04),
        target: [0, 0.88, 0],
        roll: 0,
        subPhase: 'post-turn-recovery',
        eventTag: t < 3.55 ? 'turn-stop' : null,
      };
    },
    checkpoints: [
      { id: 'post-turn', time: 0.8, eye: orbitEye(3.5 * 3.5, 2.25, 1.04), target: [0, 0.88, 0] },
    ],
  },
  {
    id: 'core-stereo',
    category: 'core',
    tiers: ['smoke', 'standard', 'full'],
    pipelines: ['ftc', 'gsseq-v2', 'gsseq-v1', 'static'],
    mode: 'A',
    stereo: true,
    resolution: STANDARD_STEREO,
    durationSec: 5.0,
    mobileSafe: true,
    poseAt(t) {
      const ang = (t / 5.0) * Math.PI * 1.5;
      return { eye: orbitEye(ang, 2.1, 1.06), target: [0, 0.88, 0], roll: 0, subPhase: 'stereo-orbit' };
    },
    checkpoints: [
      { id: 'stereo-front', time: 0.5, eye: [0, 1.06, 2.1], target: [0, 0.88, 0] },
    ],
  },
  {
    id: 'core-mixed-actor-objects',
    category: 'core',
    tiers: ['standard', 'full'],
    pipelines: ['ftc'],
    mode: 'A',
    mixedStaticObjects: true,
    stereo: false,
    resolution: STANDARD_MONO,
    durationSec: 5.0,
    mobileSafe: true,
    poseAt(t) {
      const ang = (t / 5.0) * Math.PI * 1.2 - 0.6;
      return { eye: orbitEye(ang, 2.45, 1.08), target: [0, 0.88, 0], roll: 0, subPhase: 'mixed' };
    },
    checkpoints: [
      { id: 'mixed-front', time: 0.5, eye: [0, 1.08, 2.45], target: [0, 0.88, 0] },
    ],
  },
  {
    id: 'edge-empty-sparse',
    category: 'edge',
    tiers: ['standard', 'full'],
    pipelines: ['ftc', 'gsseq-v2', 'gsseq-v1', 'static'],
    mode: 'A',
    stereo: false,
    resolution: STANDARD_MONO,
    durationSec: 4.5,
    mobileSafe: true,
    poseAt(t) {
      if (t < 1.5) {
        // Facing strictly away from subject (0 visible pixels, full submitted instances).
        return { eye: [0, 1.05, 2.35], target: [0, 1.05, 4.35], roll: 0, subPhase: 'empty-backfacing', expectEmpty: true };
      }
      if (t < 3.0) {
        // Grazing edge of frustum so only a sparse sliver of splats remain visible.
        return { eye: [0, 1.05, 2.35], target: [1.18, 0.88, 0], roll: 0, subPhase: 'sparse-frustum' };
      }
      // True zero-instance input (for static) or opacity=0 / zero-work guard.
      return { eye: [0, 1.05, 2.35], target: [0, 0.88, 0], roll: 0, subPhase: 'zero-input', zeroInstances: true, expectEmpty: true };
    },
    checkpoints: [
      { id: 'empty-back', time: 0.3, eye: [0, 1.05, 2.35], target: [0, 1.05, 4.35], expectEmpty: true },
      { id: 'sparse-edge', time: 0.3, eye: [0, 1.05, 2.35], target: [1.18, 0.88, 0] },
    ],
  },
  {
    id: 'edge-pose-teleport',
    category: 'edge',
    tiers: ['standard', 'full'],
    pipelines: ['ftc', 'gsseq-v2', 'gsseq-v1', 'static'],
    mode: 'A',
    stereo: false,
    resolution: STANDARD_MONO,
    durationSec: 4.5,
    mobileSafe: true,
    poseAt(t) {
      // Every 0.9s teleport 180 degrees with high-frequency micro-jitter in between.
      const step = Math.floor(t / 0.9);
      const local = t - step * 0.9;
      const baseAng = (step % 2 === 0) ? 0 : Math.PI;
      const jitter = local > 0.35 ? Math.sin(t * 55) * 0.04 : 0;
      return {
        eye: orbitEye(baseAng + jitter, 2.25, 1.04),
        target: [0, 0.88, 0],
        roll: 0,
        subPhase: local <= 0.35 ? 'teleport-recover' : 'jitter',
        eventTag: local < 0.03 ? `teleport-${step}` : null,
      };
    },
    checkpoints: [
      { id: 'after-180', time: 0.7, eye: orbitEye(Math.PI, 2.25, 1.04), target: [0, 0.88, 0] },
    ],
  },
  {
    id: 'edge-near-flythrough',
    category: 'edge',
    tiers: ['standard', 'full'],
    pipelines: ['ftc', 'gsseq-v2', 'gsseq-v1', 'static'],
    mode: 'A',
    stereo: false,
    resolution: STANDARD_MONO,
    durationSec: 4.0,
    mobileSafe: true,
    poseAt(t) {
      // Fly straight through subject near plane from z=1.4 -> z=-1.4.
      const u = (t % 4.0) / 4.0;
      const z = 1.4 - u * 2.8;
      return { eye: [0.02, 0.98, z], target: [0, 0.95, z - 1.0], roll: 0, subPhase: 'flythrough' };
    },
    checkpoints: [
      { id: 'near-plane', time: 0.4, eye: [0.02, 0.98, 0.28], target: [0, 0.95, -0.72] },
    ],
  },
  {
    id: 'edge-seek-wrap',
    category: 'edge',
    tiers: ['standard', 'full'],
    pipelines: ['ftc', 'gsseq-v2', 'gsseq-v1'],
    mode: 'A',
    stereo: false,
    resolution: STANDARD_MONO,
    durationSec: 5.0,
    mobileSafe: true,
    seekScript: [
      { atSec: 0.6, frac: 0.85, tag: 'seek-far' },
      { atSec: 1.5, frac: 0.05, tag: 'seek-wrap-start' },
      { atSec: 2.4, frac: 0.50, tag: 'seek-mid' },
      { atSec: 3.3, frac: 0.95, tag: 'seek-tail-wrap' },
    ],
    reverseAtSec: 3.8,
    poseAt(t) {
      const ang = t * 0.4;
      return { eye: orbitEye(ang, 2.3, 1.05), target: [0, 0.88, 0], roll: 0, subPhase: t >= 3.8 ? 'reverse-play' : 'seek-wrap' };
    },
    checkpoints: [
      { id: 'seek-mid', time: 0.5, eye: [0, 1.05, 2.3], target: [0, 0.88, 0] },
    ],
  },
  {
    id: 'micro-render-pass',
    category: 'micro',
    tiers: ['smoke', 'standard', 'full'],
    pipelines: ['ftc', 'gsseq-v2', 'gsseq-v1', 'static'],
    mode: 'B',
    stereo: false,
    resolution: STANDARD_MONO,
    measureFrames: 90,
    kDraws: 4, // Amplify GPU work 4x inside one frame to beat low-load GPU downclocking & VSync.
    mobileSafe: true,
    poseAt() {
      return { eye: [0.2, 1.04, 1.75], target: [0, 0.90, 0], roll: 0, subPhase: 'mode-b-micro' };
    },
    checkpoints: [
      { id: 'micro-fixed', time: 0.4, eye: [0.2, 1.04, 1.75], target: [0, 0.90, 0] },
    ],
  },
  {
    id: 'stress-scale-instances',
    category: 'stress',
    tiers: ['full'],
    pipelines: ['static'],
    mode: 'B',
    stereo: false,
    resolution: STANDARD_MONO,
    measureFrames: 60,
    kDraws: 1,
    instanceMultipliers: [1, 2, 3],
    includeSmallObjects: true,
    mobileSafe: false,
    poseAt(t) {
      const ang = (t % 4) * 0.6;
      return { eye: orbitEye(ang, 2.8, 1.15), target: [0, 0.88, 0], roll: 0, subPhase: 'scale-instances' };
    },
    checkpoints: [],
  },
  {
    id: 'stress-scale-assets',
    category: 'stress',
    tiers: ['full'],
    pipelines: ['static'],
    mode: 'B',
    stereo: false,
    resolution: STANDARD_MONO,
    measureFrames: 45,
    kDraws: 1,
    distinctAssetCopies: 3,
    includeSmallObjects: true,
    mobileSafe: false,
    poseAt() {
      return { eye: [0, 1.15, 2.8], target: [0, 0.88, 0], roll: 0, subPhase: 'scale-assets' };
    },
    checkpoints: [],
  },
  {
    id: 'stress-resolution-sweep',
    category: 'stress',
    tiers: ['full'],
    pipelines: ['ftc', 'gsseq-v2', 'gsseq-v1', 'static'],
    mode: 'B',
    stereo: false,
    sweepResolutions: [
      { label: '540p', width: 960, height: 540, fov: 48 },
      { label: '1080p', width: 1920, height: 1080, fov: 48 },
      { label: '1620p', width: 2880, height: 1620, fov: 48 },
      { label: '2160p', width: 3840, height: 2160, fov: 48 },
    ],
    measureFrames: 45,
    kDraws: 1,
    mobileSafe: false,
    poseAt() {
      return { eye: [0, 1.02, 1.25], target: [0, 0.92, 0], roll: 0, subPhase: 'res-sweep' };
    },
    checkpoints: [],
  },
];

export function selectScenarios({ tier = 'standard', pipelines = ['ftc', 'gsseq-v2', 'gsseq-v1', 'static'], scenarioFilter = null, isMobile = false } = {}) {
  // The range-backed sequence codecs share the same camera scripts.
  const pipeSet = new Set(pipelines);
  if (pipeSet.has('gsseq-v3') || pipeSet.has('gsseq-v4')) pipeSet.add('gsseq-v2');
  const filterSet = scenarioFilter?.length ? new Set(scenarioFilter) : null;
  return SCENARIOS.filter(sc => {
    if (filterSet) return filterSet.has(sc.id) && sc.pipelines.some(p => pipeSet.has(p));
    if (!sc.tiers.includes(tier)) return false;
    return sc.pipelines.some(p => pipeSet.has(p));
  }).map(sc => ({
    ...sc,
    pipelines: sc.pipelines.includes('gsseq-v2') ? [...sc.pipelines, 'gsseq-v3', 'gsseq-v4'] : sc.pipelines,
    skippedMobile: Boolean(isMobile && !sc.mobileSafe),
  }));
}

export function makeProjection(width, height, fov = 48) {
  return perspective(width / Math.max(1, height), fov);
}

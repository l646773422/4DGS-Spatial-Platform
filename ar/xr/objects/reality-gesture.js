import {add,cross,dot,norm,scale,sub,unit} from '../../objects/hand-space.js';
import {graspExtension,measureFingers} from './hand-interaction.js';

export const RIP_PRIME_DIST = 0.18;
export const RIP_PRIME_MS = 130;
export const RIP_TRIGGER_SEP = 0.44;
export const RIP_TRIGGER_DELTA = 0.24;
export const RIP_MIN_SIDE_TRAVEL = 0.075;
export const RIP_PULL_WINDOW_MS = 900;
export const RIP_COOLDOWN_MS = 1400;
export const RIP_POST_LENS_COOLDOWN_MS = 650;
export const RIP_BURST_MS = 420;

const TRACK_GRACE_MS = 120;
const valid = p => p?.length === 3 && p.every(Number.isFinite);
const clamp01 = v => Math.max(0, Math.min(1, v));

function handCenter(joints) {
 const wrist = joints?.[0], index = joints?.[5], little = joints?.[17];
 if (!valid(wrist) || !valid(index) || !valid(little)) return null;
 return add(scale(wrist, 0.38), scale(add(index, little), 0.31));
}

function uprightOpenFacingPalm(joints, side) {
 const wrist = joints?.[0], index = joints?.[5], middle = joints?.[9], little = joints?.[17];
 if (!valid(wrist) || !valid(index) || !valid(middle) || !valid(little)) return null;
 const ext = graspExtension(measureFingers(joints));
 if (ext !== null && ext < 0.62) return null;
 const palmAxis = sub(middle, wrist);
 const across = sub(index, little);
 if (norm(palmAxis) < 1e-4 || norm(across) < 1e-4) return null;
 const palmUp = unit(palmAxis);
 if (palmUp[1] < 0.30) return null;
 const rawNormal = cross(palmAxis, across);
 if (norm(rawNormal) < 1e-5) return null;
 const normal = scale(unit(rawNormal), side === 'left' ? 1 : -1);
 if (Math.abs(normal[1]) > 0.65) return null;
 const center = handCenter(joints);
 return center ? {center, normal} : null;
}

function inFrontFov(center, viewer, forward) {
 const toHand = sub(center, viewer);
 const dist = norm(toHand);
 if (dist < 0.18 || dist > 0.85) return false;
 return dot(scale(toHand, 1 / dist), forward) >= 0.42;
}

function createInitialState() {
 return {
  phase: 'idle',
  primeStartAt: -Infinity,
  primeTime: -Infinity,
  seenAt: -Infinity,
  cooldownUntil: -Infinity,
  burstAt: -Infinity,
  burstLeft: null,
  burstRight: null,
  burstCenter: null,
  primeLeft: null,
  primeRight: null,
  primeSep: 0,
  primeY: 0,
 };
}

function resetPhase(next) {
 next.phase = 'idle';
 next.primeLeft = null;
 next.primeRight = null;
}

// Detect chest-level "Curtain Rip":
// two upright palms meet/hover close facing each other (~<=18cm), then sweep rapidly apart sideways.
export function updateRealityRip(state, {leftJoints, rightJoints, viewerMatrix, time, elapsed = 16, allowed = true}) {
 const next = state ?? createInitialState();
 const dt = Math.max(1, Math.min(100, Number.isFinite(elapsed) && elapsed > 0 ? elapsed : 16));
 void dt;
 const viewer = viewerMatrix ? viewerMatrix.slice(12, 15) : [0, 1.6, 0];
 const forward = viewerMatrix ? unit([-viewerMatrix[8], -viewerMatrix[9], -viewerMatrix[10]]) : [0, 0, -1];
 const rightVec = viewerMatrix ? unit([viewerMatrix[0], viewerMatrix[1], viewerMatrix[2]]) : [1, 0, 0];

 if (!allowed || time < next.cooldownUntil) {
  resetPhase(next);
  const burst = next.burstAt > -Infinity ? clamp01(1 - (time - next.burstAt) / RIP_BURST_MS) : 0;
  return {
   state: next,
   triggered: false,
   origin: null,
   active: burst > 0,
   ui: burst > 0 && next.burstCenter ? {
    phase: 'burst',
    progress: 1,
    burst,
    left: next.burstLeft,
    right: next.burstRight,
    center: next.burstCenter,
   } : null,
  };
 }

 const lCenter = handCenter(leftJoints), rCenter = handCenter(rightJoints);
 const bothVisible = lCenter && rCenter && inFrontFov(lCenter, viewer, forward) && inFrontFov(rCenter, viewer, forward);

 // Handle primed -> pulling / trigger progression first so rapid outward motion stays sticky.
 if (next.phase === 'primed' || next.phase === 'pulling') {
  if (!bothVisible) {
   if (time - next.seenAt > TRACK_GRACE_MS) resetPhase(next);
  } else if (time - next.primeTime > RIP_PULL_WINDOW_MS || Math.abs((lCenter[1] + rCenter[1]) * 0.5 - next.primeY) > 0.28) {
   resetPhase(next);
  } else {
   next.seenAt = time;
   const spanVec = sub(rCenter, lCenter);
   const signedSep = dot(spanVec, rightVec);
   const leftOut = dot(sub(next.primeLeft, lCenter), rightVec);
   const rightOut = dot(sub(rCenter, next.primeRight), rightVec);
   const gain = signedSep - next.primeSep;
   const targetDelta = Math.max(RIP_TRIGGER_DELTA, RIP_TRIGGER_SEP - next.primeSep);
   const progress = clamp01(gain / targetDelta);

   if (signedSep >= RIP_TRIGGER_SEP && gain >= RIP_TRIGGER_DELTA && leftOut >= RIP_MIN_SIDE_TRAVEL && rightOut >= RIP_MIN_SIDE_TRAVEL) {
    const center = scale(add(lCenter, rCenter), 0.5);
    resetPhase(next);
    next.cooldownUntil = time + RIP_COOLDOWN_MS;
    next.burstAt = time;
    next.burstLeft = lCenter;
    next.burstRight = rCenter;
    next.burstCenter = center;
    return {
     state: next,
     triggered: true,
     origin: center,
     active: true,
     ui: {phase: 'burst', progress: 1, burst: 1, left: lCenter, right: rCenter, center},
    };
   }

   if (gain > 0.045) next.phase = 'pulling';
   else if (next.phase === 'primed' && norm(spanVec) <= RIP_PRIME_DIST * 1.15) {
    // Keep anchor tight while idling in primed readiness before pull begins.
    next.primeLeft = lCenter;
    next.primeRight = rCenter;
    next.primeSep = signedSep;
    next.primeY = (lCenter[1] + rCenter[1]) * 0.5;
    next.primeTime = time;
   } else if (signedSep < next.primeSep - 0.06) {
    resetPhase(next);
   }

   if (next.phase === 'primed' || next.phase === 'pulling') {
    const center = scale(add(lCenter, rCenter), 0.5);
    return {
     state: next,
     triggered: false,
     origin: null,
     active: true,
     ui: {phase: next.phase, progress, burst: 0, left: lCenter, right: rCenter, center},
    };
   }
  }
 }

 // Otherwise check idle -> priming -> primed.
 const lPalm = uprightOpenFacingPalm(leftJoints, 'left');
 const rPalm = uprightOpenFacingPalm(rightJoints, 'right');
 let primeReady = false;
 if (lPalm && rPalm && inFrontFov(lPalm.center, viewer, forward) && inFrontFov(rPalm.center, viewer, forward)) {
  const spanVec = sub(rPalm.center, lPalm.center);
  const sep = norm(spanVec);
  const signedSep = dot(spanVec, rightVec);
  const dy = Math.abs(rPalm.center[1] - lPalm.center[1]);
  const dz = Math.abs(dot(spanVec, forward));
  if (sep > 0.03 && sep <= RIP_PRIME_DIST && signedSep >= -0.02 && dy <= 0.14 && dz <= 0.14) {
   const toRight = scale(spanVec, 1 / sep);
   const toLeft = scale(toRight, -1);
   if (dot(lPalm.normal, toRight) >= 0.25 && dot(rPalm.normal, toLeft) >= 0.25) {
    primeReady = true;
    next.seenAt = time;
    if (next.phase !== 'priming') {
     next.phase = 'priming';
     next.primeStartAt = time;
    }
    if (time - next.primeStartAt >= RIP_PRIME_MS) {
     next.phase = 'primed';
     next.primeLeft = lPalm.center;
     next.primeRight = rPalm.center;
     next.primeSep = signedSep;
     next.primeY = (lPalm.center[1] + rPalm.center[1]) * 0.5;
     next.primeTime = time;
    }
    const primeRatio = next.phase === 'primed' ? 1 : clamp01((time - next.primeStartAt) / RIP_PRIME_MS);
    return {
     state: next,
     triggered: false,
     origin: null,
     active: next.phase === 'primed' || primeRatio >= 0.4,
     ui: {
      phase: next.phase,
      progress: 0,
      burst: 0,
      primeRatio,
      left: lPalm.center,
      right: rPalm.center,
      center: scale(add(lPalm.center, rPalm.center), 0.5),
     },
    };
   }
  }
 }

 if (!primeReady && next.phase === 'priming' && time - next.seenAt > TRACK_GRACE_MS) {
  resetPhase(next);
 }

 const burst = next.burstAt > -Infinity ? clamp01(1 - (time - next.burstAt) / RIP_BURST_MS) : 0;
 return {
  state: next,
  triggered: false,
  origin: null,
  active: burst > 0,
  ui: burst > 0 && next.burstCenter ? {
   phase: 'burst',
   progress: 1,
   burst,
   left: next.burstLeft,
   right: next.burstRight,
   center: next.burstCenter,
  } : null,
 };
}

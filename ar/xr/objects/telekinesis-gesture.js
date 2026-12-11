import {add,cross,dot,norm,scale,sub,unit} from '../../objects/hand-space.js';
import {measureFingers} from './hand-interaction.js';

export const TK_LOCK_DWELL_MS = 200;
export const TK_PRIME_GRACE_MS = 100;
export const TK_TRACK_GRACE_MS = 180;
export const TK_EXIT_DEBOUNCE_MS = 50;
export const TK_RELEASE_COOLDOWN_MS = 240;
export const TK_FADE_IN_MS = 170;
export const TK_FADE_OUT_MS = 180;

export const TK_ENTER_EXT_MIN = 0.48;
export const TK_ENTER_EXT_MAX = 0.97;
export const TK_ENTER_BEND_MIN = 0.42; // ~24 deg total PIP+DIP bend (catches soft cupped palm in photo!)
export const TK_ENTER_BEND_MAX = 2.35; // ~135 deg total PIP+DIP bend (rejects tight clenched fist)
export const TK_ENTER_FINGER_BEND_MIN = 0.30; // ~17 deg per finger (rejects flat / pointing)
export const TK_ENTER_SPREAD_MAX = 0.34;
export const TK_ENTER_CUP_MIN = 0.05;
export const TK_ENTER_PALM_UP_MIN = -0.05;
export const TK_PRIME_MAX_SPEED_M_S = 0.45;

export const TK_HOLD_EXT_MIN = 0.46;
export const TK_HOLD_EXT_MAX = 0.965;
export const TK_HOLD_BEND_MIN = 0.34; // ~19.5 deg: naturally relaxing/opening hand exits cleanly
export const TK_HOLD_BEND_MAX = 2.45; // ~140 deg: clenching into a normal fist exits cleanly
export const TK_HOLD_CUP_MIN = 0.02;
export const TK_HOLD_PALM_UP_MIN = -0.15; // flipping palm face-down exits immediately

export const TK_YAW_GAIN = 1.65;
export const TK_YAW_DEADZONE_RAD_S = 0.045; // ~2.6 deg/s, frame-rate independent
export const TK_YAW_SMOOTH_TAU_MS = 28;
export const TK_MAX_RAW_YAW_STEP_RAD = 0.30;
export const TK_MAX_RAW_YAW_RATE_RAD_S = 12.0;
export const TK_MAX_APPLIED_YAW_RATE_RAD_S = 8.0;
export const TK_RELEASE_EXT_RATE_LIMIT = 1.8;

export const TK_MOVE_GAIN_MIN = 1.5;
export const TK_MOVE_GAIN_MAX = 3.2;
export const TK_MOVE_DEADZONE_M_S = 0.015;
export const TK_MAX_RAW_XZ_STEP_M = 0.08;
export const TK_MAX_RAW_WORLD_STEP_M = 0.10;
export const TK_MAX_APPLIED_MOVE_SPEED_M_S = 3.0;
export const TK_MIN_VIEWER_DIST_M = 0.60;
export const TK_MAX_VIEWER_DIST_M = 6.0;
export const TK_TARGET_MIN_FOV_COS = 0.20;

const valid = p => p?.length === 3 && p.every(Number.isFinite);
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const clamp01 = v => clamp(v, 0, 1);

function smoothstep(edge0, edge1, x) {
 const t = clamp01((x - edge0) / (edge1 - edge0));
 return t * t * (3 - 2 * t);
}

export function wrapAngle(rad) {
 if (!Number.isFinite(rad)) return 0;
 const twoPi = Math.PI * 2;
 let a = ((rad + Math.PI) % twoPi + twoPi) % twoPi - Math.PI;
 if (a <= -Math.PI) a += twoPi;
 return a;
}

function median(values) {
 const sorted = values.slice().sort((a, b) => a - b);
 const mid = sorted.length >> 1;
 return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) * 0.5;
}

function expAlpha(dtMs, tauMs) {
 if (!(tauMs > 0)) return 1;
 return 1 - Math.exp(-dtMs / tauMs);
}

// Compute right-hand palm frame: x = pinky->index, y = wrist->middle (forward), z = palm normal (out of palm).
export function rightPalmFrame(joints) {
 const wrist = joints?.[0], index = joints?.[5], middle = joints?.[9], little = joints?.[17];
 if (!valid(wrist) || !valid(index) || !valid(middle) || !valid(little)) return null;
 const palmAxis = sub(middle, wrist);
 const across = sub(index, little);
 const palmLength = norm(palmAxis), palmWidth = norm(across);
 if (palmLength < 0.04 || palmLength > 0.16 || palmWidth < 0.03 || palmWidth > 0.14) return null;
 const x = scale(across, 1 / palmWidth);
 const palmDir = scale(palmAxis, 1 / palmLength);
 const rawNormal = cross(x, palmDir);
 const sinAngle = norm(rawNormal);
 // Reject nearly collinear / degenerate palm triangles using dimensionless sine threshold.
 if (sinAngle < 0.35) return null;
 const z = scale(rawNormal, 1 / sinAngle);
 const y = unit(cross(z, x));
 const center = add(scale(wrist, 0.38), scale(add(index, little), 0.31));
 return {center, axes: [x, y, z], palmLength, palmWidth};
}

function inControlZone(center, viewerMatrix, locked) {
 const viewer = viewerMatrix ? viewerMatrix.slice(12, 15) : [0, 1.6, 0];
 const forward = viewerMatrix ? unit([-viewerMatrix[8], -viewerMatrix[9], -viewerMatrix[10]]) : [0, 0, -1];
 const toHand = sub(center, viewer);
 const dist = norm(toHand);
 const minDist = locked ? 0.14 : 0.18;
 const maxDist = locked ? 0.98 : 0.85;
 const minCos = locked ? 0.25 : 0.42;
 const minDrop = locked ? 0.56 : 0.54;
 if (dist < minDist || dist > maxDist) return false;
 if (dot(scale(toHand, 1 / dist), forward) < minCos) return false;
 if (center[1] < viewer[1] - minDrop) return false;
 return true;
}

// Detect the cupped / claw telekinesis pose on the right hand:
// all fingers softly curled inward toward the palm, thumb abducted away from index/middle tips,
// palm facing up/forward (flipping palm face-down releases immediately).
export function detectClawPose(joints, viewerMatrix, locked = false) {
 const frame = rightPalmFrame(joints);
 if (!frame) return null;
 const {center, axes, palmLength} = frame;
 const palmNormal = axes[2];
 if (!inControlZone(center, viewerMatrix, locked)) return null;
 const minPalmUp = locked ? TK_HOLD_PALM_UP_MIN : TK_ENTER_PALM_UP_MIN;
 if (palmNormal[1] < minPalmUp) return null;

 const thumbTip = joints?.[4], indexTip = joints?.[8], middleTip = joints?.[12];
 if (!valid(thumbTip) || !valid(indexTip) || !valid(middleTip)) return null;
 const thumbIndexGap = norm(sub(thumbTip, indexTip));
 const thumbMiddleGap = norm(sub(thumbTip, middleTip));
 const minThumbGap = locked
  ? Math.max(0.020, palmLength * 0.24)
  : Math.max(0.026, palmLength * 0.30);
 if (thumbIndexGap < minThumbGap || thumbMiddleGap < minThumbGap) return null;
 if (!locked && norm(sub(thumbTip, center)) < palmLength * 0.38) return null;

 const fingers = measureFingers(joints);
 const measured = [];
 for (const finger of fingers) {
  if (!finger) continue;
  const [root, first, second, tip] = finger.points;
  const s0 = sub(first, root), s1 = sub(second, first), s2 = sub(tip, second);
  const l0 = norm(s0), l1 = norm(s1), l2 = norm(s2);
  const length = l0 + l1 + l2;
  if (length < 0.025 || l0 < 1e-4 || l1 < 1e-4 || l2 < 1e-4) continue;
  const v0 = scale(s0, 1 / l0), v1 = scale(s1, 1 / l1), v2 = scale(s2, 1 / l2);
  const pipBend = Math.acos(clamp(dot(v0, v1), -1, 1));
  const dipBend = Math.acos(clamp(dot(v1, v2), -1, 1));
  const bend = pipBend + dipBend;
  const cup = dot(sub(tip, root), palmNormal) / length;
  measured.push({extension: finger.extension, bend, cup});
 }
 // Allow 3 of 4 fingers so partial pinky occlusion on headset cameras does not break lock-in.
 if (measured.length < 3) return null;

 const exts = measured.map(f => f.extension);
 const bends = measured.map(f => f.bend);
 const cups = measured.map(f => f.cup);
 const medExt = median(exts);
 const medBend = median(bends);
 const medCup = median(cups);

 if (!locked) {
  const minExt = Math.min(...exts), maxExt = Math.max(...exts);
  const bentCount = bends.filter(b => b >= TK_ENTER_FINGER_BEND_MIN).length;
  if (medExt < TK_ENTER_EXT_MIN || medExt > TK_ENTER_EXT_MAX) return null;
  if (medBend < TK_ENTER_BEND_MIN || medBend > TK_ENTER_BEND_MAX) return null;
  if (bentCount < 3) return null;
  if (maxExt - minExt > TK_ENTER_SPREAD_MAX) return null;
  if (medCup < TK_ENTER_CUP_MIN) return null;
 } else {
  if (medExt < TK_HOLD_EXT_MIN || medExt > TK_HOLD_EXT_MAX) return null;
  if (medBend < TK_HOLD_BEND_MIN || medBend > TK_HOLD_BEND_MAX) return null;
  if (medCup < TK_HOLD_CUP_MIN) return null;
 }

 return {center, axes, extension: medExt, bend: medBend, cup: medCup};
}

// Extract incremental rotation vector omega = theta * axis from R = axes1 * axes0^T.
// Returns null for untrusted near-pi basis flips (cosT < -0.5).
export function frameDeltaOmega(axes0, axes1) {
 const [x0, y0, z0] = axes0;
 const [x1, y1, z1] = axes1;
 const r00 = x1[0] * x0[0] + y1[0] * y0[0] + z1[0] * z0[0];
 const r01 = x1[0] * x0[1] + y1[0] * y0[1] + z1[0] * z0[1];
 const r02 = x1[0] * x0[2] + y1[0] * y0[2] + z1[0] * z0[2];
 const r10 = x1[1] * x0[0] + y1[1] * y0[0] + z1[1] * z0[0];
 const r11 = x1[1] * x0[1] + y1[1] * y0[1] + z1[1] * z0[1];
 const r12 = x1[1] * x0[2] + y1[1] * y0[2] + z1[1] * z0[2];
 const r20 = x1[2] * x0[0] + y1[2] * y0[0] + z1[2] * z0[0];
 const r21 = x1[2] * x0[1] + y1[2] * y0[1] + z1[2] * z0[1];
 const r22 = x1[2] * x0[2] + y1[2] * y0[2] + z1[2] * z0[2];

 const sx = 0.5 * (r21 - r12);
 const sy = 0.5 * (r02 - r20);
 const sz = 0.5 * (r10 - r01);
 const sinT = Math.hypot(sx, sy, sz);
 const cosT = clamp(0.5 * (r00 + r11 + r22 - 1), -1, 1);
 if (cosT < -0.5) return null;
 if (sinT < 1e-6) return [0, 0, 0];
 const theta = Math.atan2(sinT, cosT);
 const k = theta / sinT;
 return [sx * k, sy * k, sz * k];
}

// Map 3D palm angular step to upright horizontal Yaw:
// Exact 1:1 unity gain for both world-Y turntable spin and forearm twist when pf.y >= 0,
// and C1-continuous fade to pure world-Y when fingers angle downward (pf.y < 0).
export function yawDeltaFromFrames(axes0, axes1) {
 const omega = frameDeltaOmega(axes0, axes1);
 if (!omega) return null;
 const pf = axes1[1];
 const w = smoothstep(-0.55, 0.0, pf[1]);
 const denom = 1 + Math.max(0, pf[1]);
 return omega[1] + w * (dot(omega, pf) - omega[1] * pf[1]) / denom;
}

export function translationGain(viewerPos, anchor) {
 const dist = Math.hypot((anchor?.x ?? 0) - (viewerPos?.[0] ?? 0), (anchor?.z ?? 0) - (viewerPos?.[2] ?? 0));
 return clamp(1.25 + dist * 0.65, TK_MOVE_GAIN_MIN, TK_MOVE_GAIN_MAX);
}

function targetFovCos(motion, viewer, forward) {
 const {anchor} = motion.transform;
 const dx = anchor.x - viewer[0], dz = anchor.z - viewer[2];
 const distXZ = Math.hypot(dx, dz);
 const fLen = Math.hypot(forward[0], forward[2]);
 if (distXZ < 1e-4 || fLen < 1e-4) return 1;
 return (dx * forward[0] + dz * forward[2]) / (distXZ * fLen);
}

export function pickTelekinesisTarget(motions, selected, viewerMatrix, handCenter = null) {
 if (!motions?.length) return null;
 const viewer = viewerMatrix ? viewerMatrix.slice(12, 15) : [0, 1.6, 0];
 const forward = viewerMatrix ? unit([-viewerMatrix[8], -viewerMatrix[9], -viewerMatrix[10]]) : [0, 0, -1];
 const visible = motions.filter(m => targetFovCos(m, viewer, forward) >= TK_TARGET_MIN_FOV_COS);
 if (!visible.length) return null;
 if (selected && visible.includes(selected)) return selected;
 if (visible.length === 1) return visible[0];

 const aimOrigin = handCenter ?? viewer;
 const aimDir = handCenter ? unit(sub(handCenter, viewer)) : forward;
 let best = null, bestScore = -Infinity;
 for (const motion of visible) {
  const {anchor, height} = motion.transform;
  const toTarget = [anchor.x - aimOrigin[0], anchor.y + height * 0.5 - aimOrigin[1], anchor.z - aimOrigin[2]];
  const dist = norm(toTarget);
  if (dist < 1e-4) return motion;
  const dir = scale(toTarget, 1 / dist);
  const align = dot(dir, aimDir) * 0.6 + dot(dir, forward) * 0.4;
  if (align > bestScore) {
   bestScore = align;
   best = motion;
  }
 }
 return best;
}

function clampAnchorXZ(prevAnchor, nextX, nextZ, viewer, stageBounds) {
 let x = nextX, z = nextZ;

 // 1. Keep outside minimum personal-space radius around viewer (allow pushing outward if already inside).
 const vDx = x - viewer[0], vDz = z - viewer[2];
 const vDist = Math.hypot(vDx, vDz);
 const prevVDist = Math.hypot(prevAnchor.x - viewer[0], prevAnchor.z - viewer[2]);
 if (vDist < TK_MIN_VIEWER_DIST_M && vDist < prevVDist) {
  const targetR = Math.min(TK_MIN_VIEWER_DIST_M, prevVDist);
  if (vDist > 1e-5) {
   x = viewer[0] + (vDx / vDist) * targetR;
   z = viewer[2] + (vDz / vDist) * targetR;
  } else {
   x = prevAnchor.x;
   z = prevAnchor.z;
  }
 }

 // 2. Keep within maximum reach radius from viewer.
 const fDx = x - viewer[0], fDz = z - viewer[2];
 const fDist = Math.hypot(fDx, fDz);
 if (fDist > TK_MAX_VIEWER_DIST_M && fDist > prevVDist) {
  const maxR = Math.max(TK_MAX_VIEWER_DIST_M, prevVDist);
  x = viewer[0] + (fDx / fDist) * maxR;
  z = viewer[2] + (fDz / fDist) * maxR;
 }

 // 3. Optional stage-radius bound (e.g., Show mode VR stage).
 if (stageBounds?.center && stageBounds.radius > 0) {
  const [cx, , cz] = stageBounds.center;
  const sDx = x - cx, sDz = z - cz;
  const sDist = Math.hypot(sDx, sDz);
  const prevSDist = Math.hypot(prevAnchor.x - cx, prevAnchor.z - cz);
  if (sDist > stageBounds.radius && sDist > prevSDist) {
   const limit = Math.max(stageBounds.radius, prevSDist);
   x = cx + (sDx / sDist) * limit;
   z = cz + (sDz / sDist) * limit;
  }
 }

 return {x, y: prevAnchor.y, z};
}

function createInitialState() {
 return {
  phase: 'idle',
  primeStartAt: -Infinity,
  primingTargetId: null,
  primeLastPos: null,
  seenAt: -Infinity,
  exitSince: -Infinity,
  cooldownUntil: -Infinity,
  targetId: null,
  lockGain: TK_MOVE_GAIN_MIN,
  rawPrevWorldPos: null,
  rawPrevRelXZ: null,
  smoothRelXZ: null,
  pendingMoveXZ: [0, 0],
  prevAxes: null,
  prevExtension: null,
  yawPending: 0,
  trackingInterrupted: false,
  strength: 0,
  lastPalm: null,
  lastTarget: null,
  activity: 0,
 };
}

function clearLock(next, time, applyCooldown) {
 next.phase = 'idle';
 next.primeStartAt = -Infinity;
 next.primingTargetId = null;
 next.primeLastPos = null;
 next.targetId = null;
 next.rawPrevWorldPos = null;
 next.rawPrevRelXZ = null;
 next.smoothRelXZ = null;
 next.pendingMoveXZ = [0, 0];
 next.prevAxes = null;
 next.prevExtension = null;
 next.yawPending = 0;
 next.exitSince = -Infinity;
 next.trackingInterrupted = false;
 if (applyCooldown) next.cooldownUntil = time + TK_RELEASE_COOLDOWN_MS;
}

function reanchorLocked(next, pose, relXZ) {
 next.rawPrevWorldPos = [...pose.center];
 next.rawPrevRelXZ = [...relXZ];
 next.smoothRelXZ = [...relXZ];
 next.pendingMoveXZ = [0, 0];
 next.prevAxes = pose.axes.map(a => [...a]);
 next.prevExtension = pose.extension;
 next.yawPending = 0;
 next.exitSince = -Infinity;
 next.trackingInterrupted = false;
}

function buildUi(next, target, palmPos, time) {
 const priming = next.phase === 'priming';
 if (!(next.strength > 0.001) && !priming) return null;
 const motion = target ?? next.lastTarget;
 const palm = palmPos ?? next.lastPalm;
 if (!motion && !palm) return null;
 const primeRatio = priming
  ? clamp01((time - next.primeStartAt) / TK_LOCK_DWELL_MS)
  : next.phase === 'locked' ? 1 : 0;
 return {
  phase: next.phase,
  primeProgress: primeRatio,
  strength: next.strength,
  activity: next.activity,
  palm,
  targetId: motion?.id ?? null,
  anchor: motion ? {...motion.transform.anchor} : null,
  yaw: motion?.transform.yaw ?? 0,
  height: motion?.transform.height ?? 1.6,
 };
}

export function updateTelekinesis(state, {joints, viewerMatrix, motions = [], selected = null, stageBounds = null, time, elapsed = 16, allowed = true}) {
 const next = state ?? createInitialState();
 const dt = clamp(Number.isFinite(elapsed) && elapsed > 0 ? elapsed : 16, 1, 100);
 const dtSec = dt / 1000;
 const viewer = viewerMatrix ? viewerMatrix.slice(12, 15) : [0, 1.6, 0];

 let lockedNow = false;
 let releasedNow = false;
 let target = next.targetId !== null ? motions.find(m => m.id === next.targetId) ?? null : null;

 // Clear stale cached target reference if it was deleted from motions.
 if (next.lastTarget && !motions.includes(next.lastTarget)) {
  next.lastTarget = null;
  if (next.phase !== 'locked') next.strength = 0;
 }

 if (!allowed || !motions.length) {
  const wasLocked = next.phase === 'locked';
  if (wasLocked) releasedNow = true;
  clearLock(next, time, wasLocked);
  next.strength = clamp01(next.strength - dt / TK_FADE_OUT_MS);
  next.activity = Math.max(0, next.activity - dt / 240);
  if (next.strength <= 0) {
   next.lastPalm = null;
   next.lastTarget = null;
  }
  return {state: next, locked: false, active: false, justLocked: false, justReleased: releasedNow, target: null, ui: buildUi(next, null, null, time)};
 }

 if (next.phase === 'locked') {
  if (!target) {
   releasedNow = true;
   clearLock(next, time, true);
   next.lastTarget = null;
   next.strength = 0;
  } else {
   const pose = detectClawPose(joints, viewerMatrix, true);
   if (pose) {
    next.seenAt = time;
    next.exitSince = -Infinity;
    next.lastPalm = [...pose.center];
    next.lastTarget = target;
    const relXZ = [pose.center[0] - viewer[0], pose.center[2] - viewer[2]];

    if (next.trackingInterrupted || !next.smoothRelXZ || !next.prevAxes || !next.rawPrevRelXZ) {
     reanchorLocked(next, pose, relXZ);
    } else {
     // 1. Outlier spike rejection on both position and 3D orientation before smoothing.
     const rawWorldJump = norm(sub(pose.center, next.rawPrevWorldPos));
     const rawXZJump = Math.hypot(relXZ[0] - next.rawPrevRelXZ[0], relXZ[1] - next.rawPrevRelXZ[1]);
     const omega = frameDeltaOmega(next.prevAxes, pose.axes);
     const rawAngle = omega ? norm(omega) : Infinity;
     const spike = rawWorldJump > TK_MAX_RAW_WORLD_STEP_M || rawXZJump > TK_MAX_RAW_XZ_STEP_M ||
      !omega || rawAngle > TK_MAX_RAW_YAW_STEP_RAD || rawAngle / dtSec > TK_MAX_RAW_YAW_RATE_RAD_S;

     if (spike) {
      reanchorLocked(next, pose, relXZ);
     } else {
      // 2. Viewer-relative XZ translation with soft velocity deadzone + unity-gain smoothing.
      const dRelX = relXZ[0] - next.rawPrevRelXZ[0];
      const dRelZ = relXZ[1] - next.rawPrevRelXZ[1];
      const rawStepXZ = Math.hypot(dRelX, dRelZ);
      const rawSpeedXZ = rawStepXZ / dtSec;
      if (rawSpeedXZ > TK_MOVE_DEADZONE_M_S && rawStepXZ > 1e-7) {
       const effStep = (rawSpeedXZ - TK_MOVE_DEADZONE_M_S) * dtSec;
       const ratio = effStep / rawStepXZ;
       next.pendingMoveXZ[0] += dRelX * ratio * next.lockGain;
       next.pendingMoveXZ[1] += dRelZ * ratio * next.lockGain;
      }

      const speedT = clamp01((rawSpeedXZ - 0.04) / 0.28);
      const tauPos = 54 - speedT * 36;
      const aPos = expAlpha(dt, tauPos);
      let dx = next.pendingMoveXZ[0] * aPos;
      let dz = next.pendingMoveXZ[1] * aPos;
      const maxMoveStep = TK_MAX_APPLIED_MOVE_SPEED_M_S * dtSec;
      const stepMove = Math.hypot(dx, dz);
      if (stepMove > maxMoveStep && stepMove > 1e-7) {
       const s = maxMoveStep / stepMove;
       dx *= s;
       dz *= s;
      }
      next.pendingMoveXZ[0] -= dx;
      next.pendingMoveXZ[1] -= dz;

      // 3. Angle-domain yaw smoothing (strictly unity gain, zero overshoot, frame-rate independent).
      const extRate = next.prevExtension !== null ? Math.abs(pose.extension - next.prevExtension) / dtSec : 0;
      let rawYaw = extRate > TK_RELEASE_EXT_RATE_LIMIT ? 0 : (yawDeltaFromFrames(next.prevAxes, pose.axes) ?? 0);
      const rawYawRate = rawYaw / dtSec;
      const effYawRate = Math.sign(rawYawRate) * Math.max(0, Math.abs(rawYawRate) - TK_YAW_DEADZONE_RAD_S);
      next.yawPending += effYawRate * dtSec * TK_YAW_GAIN;

      const aYaw = expAlpha(dt, TK_YAW_SMOOTH_TAU_MS);
      const maxYawStep = TK_MAX_APPLIED_YAW_RATE_RAD_S * dtSec;
      let dYaw = clamp(next.yawPending * aYaw, -maxYawStep, maxYawStep);
      next.yawPending -= dYaw;
      if (Math.abs(dYaw) < 1e-6) dYaw = 0;

      if (stepMove > 1e-6 || dYaw !== 0) {
       const nextAnchor = clampAnchorXZ(
        target.transform.anchor,
        target.transform.anchor.x + dx,
        target.transform.anchor.z + dz,
        viewer,
        stageBounds
       );
       target.transform.anchor = nextAnchor;
       if (target.transform.surface?.origin) {
        target.transform.surface.origin = {
         ...target.transform.surface.origin,
         x: nextAnchor.x,
         z: nextAnchor.z,
        };
       }
       target.transform.yaw = wrapAngle(target.transform.yaw + dYaw);
      }

      next.rawPrevWorldPos = [...pose.center];
      next.rawPrevRelXZ = [...relXZ];
      next.smoothRelXZ = [...relXZ];
      next.prevAxes = pose.axes.map(a => [...a]);
      next.prevExtension = pose.extension;
      const motionEnergy = clamp01((stepMove / dtSec) / 0.65 + (Math.abs(dYaw) / dtSec) / 1.8);
      next.activity += (motionEnergy - next.activity) * expAlpha(dt, 90);
     }
    }
   } else if (rightPalmFrame(joints)) {
    // Hand is cleanly tracked but user intentionally broke the hold posture (flipped palm down, opened hand, clenched fist, or lowered hand).
    if (next.exitSince === -Infinity) next.exitSince = time;
    next.trackingInterrupted = true;
    next.activity = Math.max(0, next.activity - dt / 120);
    if (time - next.exitSince >= TK_EXIT_DEBOUNCE_MS) {
     releasedNow = true;
     clearLock(next, time, true);
     target = null;
    }
   } else if (time - next.seenAt > TK_TRACK_GRACE_MS) {
    releasedNow = true;
    clearLock(next, time, true);
    target = null;
   } else {
    next.exitSince = -Infinity;
    next.trackingInterrupted = true;
    next.activity = Math.max(0, next.activity - dt / 200);
   }
  }
 } else if (time >= next.cooldownUntil) {
  const pose = detectClawPose(joints, viewerMatrix, false);
  const candidate = pose ? pickTelekinesisTarget(motions, selected, viewerMatrix, pose.center) : null;
  if (pose && candidate) {
   const prevPos = next.primeLastPos;
   const handSpeed = prevPos ? norm(sub(pose.center, prevPos)) / dtSec : 0;
   next.seenAt = time;
   next.lastPalm = [...pose.center];
   next.lastTarget = candidate;
   next.primeLastPos = [...pose.center];

   if (next.phase !== 'priming' || next.primingTargetId !== candidate.id) {
    next.phase = 'priming';
    next.primingTargetId = candidate.id;
    next.primeStartAt = time;
   } else if (handSpeed > TK_PRIME_MAX_SPEED_M_S) {
    // Require a brief steady hold before locking so sweeping the hand across FOV doesn't false-trigger.
    next.primeStartAt = time;
   }

   if (time - next.primeStartAt >= TK_LOCK_DWELL_MS) {
    const relXZ = [pose.center[0] - viewer[0], pose.center[2] - viewer[2]];
    next.phase = 'locked';
    next.targetId = candidate.id;
    next.primingTargetId = null;
    next.primeLastPos = null;
    next.lockGain = translationGain(viewer, candidate.transform.anchor);
    reanchorLocked(next, pose, relXZ);
    next.activity = 0.6;
    target = candidate;
    lockedNow = true;
   }
  } else if (next.phase === 'priming' && time - next.seenAt <= TK_PRIME_GRACE_MS) {
   // Hold priming progress across a brief 1-3 frame tracking blip.
   next.primeLastPos = null;
  } else {
   next.phase = 'idle';
   next.primeStartAt = -Infinity;
   next.primingTargetId = null;
   next.primeLastPos = null;
  }
 }

 const isLocked = next.phase === 'locked';
 next.strength = isLocked
  ? clamp01(next.strength + dt / TK_FADE_IN_MS)
  : clamp01(next.strength - dt / TK_FADE_OUT_MS);
 if (!isLocked) {
  next.activity = Math.max(0, next.activity - dt / 240);
  if (next.strength <= 0 && next.phase !== 'priming') {
   next.lastPalm = null;
   next.lastTarget = null;
  }
 }

 return {
  state: next,
  locked: isLocked,
  active: isLocked || next.phase === 'priming',
  justLocked: lockedNow,
  justReleased: releasedNow,
  target: isLocked ? target : null,
  ui: buildUi(next, target ?? next.lastTarget, next.lastPalm, time),
 };
}

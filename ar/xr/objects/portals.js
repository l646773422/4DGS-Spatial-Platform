import {add,sub,scale,dot,cross,norm,unit} from '../../objects/hand-space.js';
import {multiply} from '../../spatial/math.js';
import {poseMatrix} from '../../objects/physics.js';

export const PORTAL_RADIUS = 0.24;
export const PORTAL_COOLDOWN_MS = 280;
export const PORTAL_MIN_EXIT_SPEED = 1.65;
export const PORTAL_MAX_EXIT_SPEED = 5.8;
export const PORTAL_SCAN_IN_MS = 640;
export const PORTAL_SCAN_OUT_MS = 520;

const SEAM_COLORS = {
 a: [0.28, 0.94, 1.28],
 b: [1.28, 0.68, 0.22],
};
const SEAM_WIDTH = 0.024;

const xyz = p => [p.x, p.y, p.z];
const vec = ([x, y, z]) => ({x, y, z});
const xyzw = q => [q.x, q.y, q.z, q.w];
const quat = ([x, y, z, w]) => ({x, y, z, w});

function qmul(a, b) {
 const u = a.slice(0, 3), v = b.slice(0, 3);
 return [...add(add(scale(u, b[3]), scale(v, a[3])), cross(u, v)), a[3] * b[3] - dot(u, v)];
}

function qrotate(q, p) {
 const v = q.slice(0, 3), t = scale(cross(v, p), 2);
 return add(p, add(scale(t, q[3]), cross(v, t)));
}

function mat3ToQuat(c0, c1, c2) {
 const trace = c0[0] + c1[1] + c2[2];
 if (trace > 0) return unit([c1[2] - c2[1], c2[0] - c0[2], c0[1] - c1[0], 1 + trace]);
 if (c0[0] > c1[1] && c0[0] > c2[2]) return unit([1 + c0[0] - c1[1] - c2[2], c0[1] + c1[0], c0[2] + c2[0], c1[2] - c2[1]]);
 if (c1[1] > c2[2]) return unit([c0[1] + c1[0], 1 + c1[1] - c0[0] - c2[2], c1[2] + c2[1], c2[0] - c0[2]]);
 return unit([c0[2] + c2[0], c1[2] + c2[1], 1 + c2[2] - c0[0] - c1[1], c0[1] - c1[0]]);
}

function buildBasis(normalInput, hintUp = [0, 1, 0]) {
 const n = unit(normalInput);
 const ref = Math.abs(dot(n, hintUp)) > 0.92 ? [0, 0, -1] : hintUp;
 const right = unit(cross(ref, n));
 const up = unit(cross(n, right));
 return {right, up, normal: n};
}

export function portalFromSurface(id, position, surface, viewer = [0, 1.6, 0], radius = PORTAL_RADIUS) {
 const pos = Array.isArray(position) ? [...position] : xyz(position);
 let normal = surface?.normal ? unit(surface.normal) : [0, 1, 0];
 const toViewer = sub(viewer, pos);
 if (norm(toViewer) > 1e-4 && dot(normal, toViewer) < 0) normal = scale(normal, -1);
 const hint = Math.abs(normal[1]) < 0.75 ? [0, 1, 0] : (surface?.front ?? [0, 0, -1]);
 const {right, up, normal: n} = buildBasis(normal, hint);
 const center = add(pos, scale(n, 0.008));
 return {id, center, normal: n, right, up, radius, lastWarp: -Infinity, reveal: 0};
}

// Place a portal freely in mid-air at any oblique 3D angle (follows hand tilt or faces viewer).
export function portalFloating(id, ray, handAxes = null, viewer = [0, 1.6, 0], distance = 1.05, radius = PORTAL_RADIUS) {
 const center = add(ray.origin, scale(ray.direction, distance));
 const toViewer = sub(viewer, center);
 const fallbackNormal = norm(toViewer) > 1e-4 ? unit(toViewer) : scale(ray.direction, -1);
 let normal = fallbackNormal;
 let hint = [0, 1, 0];
 if (handAxes?.[1] && handAxes?.[2]) {
  // Use palm normal slightly blended so tilting the hand immediately tilts the mid-air portal.
  normal = unit(handAxes[2]);
  if (dot(normal, fallbackNormal) < 0) normal = scale(normal, -1);
  hint = handAxes[1];
 }
 const {right, up, normal: n} = buildBasis(normal, hint);
 return {id, center, normal: n, right, up, radius, lastWarp: -Infinity, reveal: 0};
}

// Advance holographic scan-in for active portals and reverse scan-out for cleared/exiting portals.
export function advancePortalTransitions(portals, exitingPortals, elapsed) {
 const dt = Math.max(0, Math.min(100, elapsed ?? 0));
 for (const id of ['a', 'b']) {
  const p = portals?.[id];
  if (!p) continue;
  const cur = p.reveal ?? 1;
  if (cur < 1) p.reveal = Math.min(1, cur + dt / PORTAL_SCAN_IN_MS);
 }
 if (Array.isArray(exitingPortals) && exitingPortals.length) {
  for (let i = exitingPortals.length - 1; i >= 0; i--) {
   const p = exitingPortals[i];
   p.reveal = Math.max(0, (p.reveal ?? 1) - dt / PORTAL_SCAN_OUT_MS);
   if (p.reveal <= 0) exitingPortals.splice(i, 1);
  }
 }
}

export function nearPortal(point, portals, padding = 0.085) {
 if (!point || !portals) return null;
 let best = null;
 for (const id of ['a', 'b']) {
  const portal = portals[id];
  if (!portal) continue;
  const rel = sub(point, portal.center);
  const d = Math.abs(dot(rel, portal.normal));
  const radial = Math.hypot(dot(rel, portal.right), dot(rel, portal.up));
  if (d <= 0.14 && radial <= portal.radius + padding) {
   const dist = Math.hypot(d, Math.max(0, radial - portal.radius));
   if (!best || dist < best.distance) best = {portal, distance: dist, hit: [...point]};
  }
 }
 return best;
}

export function aimPortal(ray, portals, maxDistance = 5.0) {
 if (!ray || !portals) return null;
 let best = null;
 for (const id of ['a', 'b']) {
  const portal = portals[id];
  if (!portal) continue;
  const denom = dot(ray.direction, portal.normal);
  if (Math.abs(denom) < 1e-4) continue;
  const t = dot(sub(portal.center, ray.origin), portal.normal) / denom;
  if (t <= 0.05 || t > maxDistance) continue;
  const hit = add(ray.origin, scale(ray.direction, t));
  const rel = sub(hit, portal.center);
  const radial = Math.hypot(dot(rel, portal.right), dot(rel, portal.up));
  if (radial <= portal.radius * 1.14 && (!best || t < best.distance)) {
   best = {portal, distance: t, hit};
  }
 }
 return best;
}

function rotateByFrameDelta(v, axes0, axes1) {
 const c0 = dot(axes0[0], v), c1 = dot(axes0[1], v), c2 = dot(axes0[2], v);
 return add(add(scale(axes1[0], c0), scale(axes1[1], c1)), scale(axes1[2], c2));
}

export function startPortalGrab(portal, pose, mode, distance = null) {
 const handPos = pose.motionPoint ?? pose.pinch ?? pose.ray?.origin;
 const axes = pose.palmAxes ?? pose.axes;
 const rayEnd = mode === 'ray' && pose.ray && distance !== null ? add(pose.ray.origin, scale(pose.ray.direction, distance)) : null;
 return {
  portalId: portal.id,
  mode,
  distance: distance ?? 1.0,
  handPos0: [...handPos],
  axes0: axes.map(a => [...a]),
  center0: [...portal.center],
  right0: [...portal.right],
  up0: [...portal.up],
  normal0: [...portal.normal],
  offset0: sub(portal.center, rayEnd ?? handPos),
 };
}

export function followPortalGrab(grab, portal, pose) {
 if (!grab || !portal || !pose) return false;
 const axes = pose.palmAxes ?? pose.axes;
 const handPos = pose.motionPoint ?? pose.pinch ?? pose.ray?.origin;
 if (!handPos || !axes) return false;

 // Exact 6DoF 3D rotation delta R = axes * axes0^T (zero gimbal lock, supports arbitrary oblique tilt).
 const rotRight = rotateByFrameDelta(grab.right0, grab.axes0, axes);
 const rotUp = rotateByFrameDelta(grab.up0, grab.axes0, axes);
 const rotNormal = rotateByFrameDelta(grab.normal0, grab.axes0, axes);
 const n = unit(rotNormal);
 const r = unit(sub(rotRight, scale(n, dot(rotRight, n))));
 const u = unit(cross(n, r));

 const rotOffset = rotateByFrameDelta(grab.offset0, grab.axes0, axes);
 let nextCenter;
 if (grab.mode === 'ray' && pose.ray) {
  const anchor = add(pose.ray.origin, scale(pose.ray.direction, grab.distance));
  nextCenter = add(anchor, rotOffset);
 } else {
  nextCenter = add(handPos, rotOffset);
 }

 portal.center = nextCenter;
 portal.right = r;
 portal.up = dot(u, rotUp) < 0 ? scale(u, -1) : u;
 portal.normal = n;
 return true;
}

export function quickDemoPortals(viewerMatrix, floorY = 0, table = null) {
 const viewer = viewerMatrix ? viewerMatrix.slice(12, 15) : [0, 1.6, 0];
 const forward = viewerMatrix ? unit([-viewerMatrix[8], 0, -viewerMatrix[10]]) : [0, 0, -1];
 const right = unit([-forward[2], 0, forward[0]]);
 const baseCenter = table
  ? [table.fixedPose[12], table.fixedPose[13] + 0.74 * (table.sizeScale ?? 1), table.fixedPose[14]]
  : add([viewer[0], floorY, viewer[2]], scale(forward, 1.15));
 const posA = add(baseCenter, scale(right, -0.42));
 const posB = add(add(baseCenter, scale(right, 0.42)), [0, table ? 0.36 : 0.72, 0]);
 const normalB = unit(add(scale(right, -0.78), [0, 0.62, 0]));
 const a = portalFromSurface('a', posA, {normal: [0, 1, 0], front: forward}, viewer, PORTAL_RADIUS);
 const b = portalFromSurface('b', posB, {normal: normalB}, viewer, PORTAL_RADIUS);
 return {a, b};
}

export function portalMatrix(portal, scaleFactor = 1, spinRadians = 0) {
 const d = portal.radius * 2 * scaleFactor;
 const c = Math.cos(spinRadians), s = Math.sin(spinRadians);
 const rx = add(scale(portal.right, c), scale(portal.up, s));
 const ry = add(scale(portal.right, -s), scale(portal.up, c));
 return new Float32Array([
  rx[0] * d, rx[1] * d, rx[2] * d, 0,
  ry[0] * d, ry[1] * d, ry[2] * d, 0,
  portal.normal[0], portal.normal[1], portal.normal[2], 0,
  portal.center[0], portal.center[1], portal.center[2], 1,
 ]);
}

function relativePortalColumns(src, dst) {
 // Entering frame S = [-src.right, src.up, -src.normal] (det=+1); exit frame D = [dst.right, dst.up, dst.normal] (det=+1).
 // Pure proper rotation R = D * S^T maps +src.right -> -dst.right, +src.up -> +dst.up, +src.normal -> -dst.normal.
 const s0 = scale(src.right, -1), s1 = src.up, s2 = scale(src.normal, -1);
 const d0 = dst.right, d1 = dst.up, d2 = dst.normal;
 const col = k => add(add(scale(d0, s0[k]), scale(d1, s1[k])), scale(d2, s2[k]));
 return [col(0), col(1), col(2)];
}

// Exact 4x4 rigid transform mapping world coordinates from src portal to dst portal.
// portalTransformMatrix(dst, src) is the exact inverse of portalTransformMatrix(src, dst).
export function portalTransformMatrix(src, dst) {
 const [c0, c1, c2] = relativePortalColumns(src, dst);
 const sc = src.center;
 const rsc = [
  c0[0] * sc[0] + c1[0] * sc[1] + c2[0] * sc[2],
  c0[1] * sc[0] + c1[1] * sc[1] + c2[1] * sc[2],
  c0[2] * sc[0] + c1[2] * sc[1] + c2[2] * sc[2],
 ];
 const t = sub(dst.center, rsc);
 return new Float32Array([
  c0[0], c0[1], c0[2], 0,
  c1[0], c1[1], c1[2], 0,
  c2[0], c2[1], c2[2], 0,
  t[0], t[1], t[2], 1,
 ]);
}

function transformPoint(m, [x, y, z]) {
 return [
  m[0] * x + m[4] * y + m[8] * z + m[12],
  m[1] * x + m[5] * y + m[9] * z + m[13],
  m[2] * x + m[6] * y + m[10] * z + m[14],
 ];
}

function relativePortalQuat(src, dst) {
 const [c0, c1, c2] = relativePortalColumns(src, dst);
 return mat3ToQuat(c0, c1, c2);
}

function propRadiusOf(item) {
 return Math.max(0.08, (item.asset?.size ?? 0.14) * (item.sizeScale ?? 1) * 0.85);
}

function setSensorState(item, sensor) {
 if (!!item._portalSensor === sensor) return;
 item._portalSensor = sensor;
 for (const collider of item.colliders ?? []) collider.setSensor?.(sensor);
}

export function clearPortalSensors(physics) {
 if (!physics?.instances) return;
 for (const item of physics.instances) setSensorState(item, false);
}

// Build render instances with dual-portal split-plane clipping & seamless Portal Clones:
// any prop straddling Portal A or Portal B renders clipped on the entry portal AND simultaneously
// emerging through the paired exit portal (half in Portal A, half in Portal B, zero pop!).
export function portalRenderInstances(instances, portals) {
 if (!instances?.length || !portals?.a || !portals?.b) return instances ?? [];
 const pairs = [[portals.a, portals.b], [portals.b, portals.a]];
 const output = [];
 for (const item of instances) {
  if (!item?.body) { output.push(item); continue; }
  const pos = xyz(item.body.translation());
  const radius = propRadiusOf(item);
  let matched = null;
  for (const [src, dst] of pairs) {
   const rel = sub(pos, src.center);
   const d = dot(rel, src.normal);
   if (d < -radius - 0.05 || d > radius + 0.05) continue;
   const radial = Math.hypot(dot(rel, src.right), dot(rel, src.up));
   if (radial > src.radius * 1.18) continue;
   if (!matched || Math.abs(d) < Math.abs(matched.d)) matched = {src, dst, d};
  }
  if (!matched) {
   output.push(item);
   continue;
  }
  const {src, dst} = matched;
  const srcClip = {center: src.center, normal: src.normal, color: SEAM_COLORS[src.id], width: SEAM_WIDTH};
  const dstClip = {center: dst.center, normal: dst.normal, color: SEAM_COLORS[dst.id], width: SEAM_WIDTH};
  // Primary body clipped cleanly at the entry portal plane.
  output.push({...item, portalClip: srcClip});
  // Seamless Portal Clone emerging from the paired exit portal plane.
  const clonePose = multiply(portalTransformMatrix(src, dst), poseMatrix(item.body));
  output.push({...item, fixedPose: clonePose, portalClip: dstClip, isPortalClone: true});
 }
 return output;
}

export function serializePortals(portals, inverseOrigin) {
 const out = {};
 for (const id of ['a', 'b']) {
  const p = portals?.[id];
  if (!p) continue;
  const xformPt = ([x, y, z]) => [
   inverseOrigin[0] * x + inverseOrigin[4] * y + inverseOrigin[8] * z + inverseOrigin[12],
   inverseOrigin[1] * x + inverseOrigin[5] * y + inverseOrigin[9] * z + inverseOrigin[13],
   inverseOrigin[2] * x + inverseOrigin[6] * y + inverseOrigin[10] * z + inverseOrigin[14],
  ];
  const xformDir = ([x, y, z]) => unit([
   inverseOrigin[0] * x + inverseOrigin[4] * y + inverseOrigin[8] * z,
   inverseOrigin[1] * x + inverseOrigin[5] * y + inverseOrigin[9] * z,
   inverseOrigin[2] * x + inverseOrigin[6] * y + inverseOrigin[10] * z,
  ]);
  out[id] = {center: xformPt(p.center), normal: xformDir(p.normal), right: xformDir(p.right), up: xformDir(p.up), radius: p.radius};
 }
 return Object.keys(out).length ? out : undefined;
}

export function restorePortals(saved, origin) {
 const portals = {a: null, b: null};
 if (!saved) return portals;
 const xformPt = ([x, y, z]) => [
  origin[0] * x + origin[4] * y + origin[8] * z + origin[12],
  origin[1] * x + origin[5] * y + origin[9] * z + origin[13],
  origin[2] * x + origin[6] * y + origin[10] * z + origin[14],
 ];
 const xformDir = ([x, y, z]) => unit([
  origin[0] * x + origin[4] * y + origin[8] * z,
  origin[1] * x + origin[5] * y + origin[9] * z,
  origin[2] * x + origin[6] * y + origin[10] * z,
 ]);
 for (const id of ['a', 'b']) {
  const p = saved[id];
  if (!p) continue;
  portals[id] = {id, center: xformPt(p.center), normal: xformDir(p.normal), right: xformDir(p.right), up: xformDir(p.up), radius: p.radius ?? PORTAL_RADIUS, lastWarp: -Infinity, reveal: 1};
 }
 return portals;
}

export function stepPortals(physics, portals, time, previousPositions = new WeakMap()) {
 const warps = [];
 if (!physics?.instances?.length || !portals?.a || !portals?.b) {
  clearPortalSensors(physics);
  if (physics?.instances) {
   for (const item of physics.instances) previousPositions.set(item.body, xyz(item.body.translation()));
  }
  return warps;
 }
 const pairs = [[portals.a, portals.b], [portals.b, portals.a]];
 const heldItem = physics.held?.item;
 let moved = false;

 for (const item of physics.instances) {
  const body = item.body;
  const curr = xyz(body.translation());
  const prev = previousPositions.get(body) ?? curr;
  const propRadius = propRadiusOf(item);
  const vel = xyz(body.linvel());

  // Check whether this prop is inside either portal's aperture funnel so it can pass smoothly
  // through supporting floor/table/wall colliders without bouncing off the surface.
  let inAperture = false;
  for (const [src] of pairs) {
   const rel = sub(curr, src.center);
   const d = dot(rel, src.normal);
   const radial = Math.hypot(dot(rel, src.right), dot(rel, src.up));
   if (radial <= src.radius * 0.92 && d >= -propRadius - 0.06 && d <= propRadius + 0.04) {
    inAperture = true;
    break;
   }
  }
  setSensorState(item, inAperture);

  if (item === heldItem || time - (item._portalCooldown ?? -Infinity) < PORTAL_COOLDOWN_MS) {
   previousPositions.set(body, curr);
   continue;
  }

  let warped = false;
  for (const [src, dst] of pairs) {
   const dPrev = dot(sub(prev, src.center), src.normal);
   const dCurr = dot(sub(curr, src.center), src.normal);
   const vn = dot(vel, src.normal);
   // Handoff right at the portal plane d=0 so the body swaps seamlessly onto its Portal Clone pose!
   const crossed = dPrev >= -0.02 && dCurr <= 0.0 && (dCurr < dPrev - 1e-4 || vn <= 0.12);
   const behindPlane = dCurr <= 0.0 && dCurr >= -propRadius - 0.08 && vn <= 0.12;
   if (!crossed && !behindPlane) continue;

   const sample = crossed && Math.abs(dPrev - dCurr) > 1e-5
    ? add(prev, scale(sub(curr, prev), Math.max(0, Math.min(1, dPrev / (dPrev - dCurr)))))
    : curr;
   const rel = sub(sample, src.center);
   const u = dot(rel, src.right), v = dot(rel, src.up);
   if (Math.hypot(u, v) > src.radius * 0.96) continue;

   // Exact zero-seam pose handoff: exitPos = portalTransformMatrix(src, dst) * curr!
   const mat = portalTransformMatrix(src, dst);
   let exitPos = transformPoint(mat, curr);
   // Ensure the handed-off center is at least slightly on the +normal side of dst (d_dst >= 0.004).
   const dExit = dot(sub(exitPos, dst.center), dst.normal);
   if (dExit < 0.004) exitPos = add(exitPos, scale(dst.normal, 0.004 - dExit));

   const qRel = relativePortalQuat(src, dst);
   let exitVel = qrotate(qRel, vel);
   const outNormal = dot(exitVel, dst.normal);
   const desiredNormal = Math.min(PORTAL_MAX_EXIT_SPEED, Math.max(PORTAL_MIN_EXIT_SPEED, Math.abs(vn) * 1.08));
   if (outNormal < desiredNormal) {
    exitVel = add(exitVel, scale(dst.normal, desiredNormal - outNormal));
   }

   const newRot = unit(qmul(qRel, xyzw(body.rotation())));
   const newAng = qrotate(qRel, xyz(body.angvel()));

   body.setTranslation(vec(exitPos), true);
   body.setRotation(quat(newRot), true);
   body.setLinvel(vec(exitVel), true);
   body.setAngvel(vec(newAng), true);
   body.wakeUp?.();
   setSensorState(item, true);
   item._portalCooldown = time;
   src.lastWarp = time;
   dst.lastWarp = time;
   previousPositions.set(body, exitPos);
   warps.push({item, from: src.id, to: dst.id, exitPos, exitVel, time});
   moved = true;
   warped = true;
   break;
  }
  if (!warped) previousPositions.set(body, curr);
 }
 if (moved) physics.world.propagateModifiedBodyPositionsToColliders();
 return warps;
}

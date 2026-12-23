'use strict';
function rotateAxisAngle(v, axis, angle) {
 const len = Math.hypot(...axis) || 1;
 const [ax, ay, az] = axis.map(c => c / len);
 const c = Math.cos(angle), s = Math.sin(angle), t = 1 - c;
 const dot = ax * v[0] + ay * v[1] + az * v[2];
 const cx = ay * v[2] - az * v[1];
 const cy = az * v[0] - ax * v[2];
 const cz = ax * v[1] - ay * v[0];
 return [
  v[0] * c + cx * s + ax * dot * t,
  v[1] * c + cy * s + ay * dot * t,
  v[2] * c + cz * s + az * dot * t,
 ];
}

// Build a kinematically accurate 21-joint right hand in world coordinates.
// Local hand frame: +X = pinky->index, +Y = wrist->middle (forward), +Z = palm normal (out of palm).
function makeRightHand({
 origin = [0.14, 1.38, -0.42],
 pitch = -Math.PI / 4, // tilted ~45 deg up & palm facing up/toward-viewer (matches photo)
 yaw = 0,
 twist = 0,
 fingerCurls = [0.78, 0.78, 0.78, 0.78],
 thumbTipLocal = [0.072, 0.085, 0.042],
 palmDown = false,
} = {}) {
 const toWorld = p => {
  let v = [...p];
  if (palmDown) v = rotateAxisAngle(v, [0, 1, 0], Math.PI);
  if (twist) v = rotateAxisAngle(v, [0, 1, 0], twist);
  if (pitch) v = rotateAxisAngle(v, [1, 0, 0], pitch);
  if (yaw) v = rotateAxisAngle(v, [0, 1, 0], yaw);
  return [origin[0] + v[0], origin[1] + v[1], origin[2] + v[2]];
 };

 const joints = Array(21).fill(null);
 joints[0] = toWorld([0, 0, 0]);
 joints[1] = toWorld([0.024, 0.022, 0.008]);
 joints[2] = toWorld([0.045, 0.042, 0.018]);
 joints[3] = toWorld([0.060, 0.064, 0.030]);
 joints[4] = toWorld(thumbTipLocal);

 const xs = [0.032, 0.010, -0.012, -0.034];
 const ys = [0.088, 0.092, 0.086, 0.076];
 const segs = [
  [0.038, 0.025, 0.020],
  [0.042, 0.028, 0.021],
  [0.038, 0.026, 0.020],
  [0.031, 0.021, 0.018],
 ];

 for (let f = 0; f < 4; f++) {
  const base = 5 + f * 4;
  const pip = fingerCurls[f];
  const dip = pip * 0.75;
  const [l1, l2, l3] = segs[f];
  const p0 = [xs[f], ys[f], 0];
  const a1 = pip * 0.3;
  const a2 = a1 + pip;
  const a3 = a2 + dip;
  const p1 = [p0[0], p0[1] + l1 * Math.cos(a1), p0[2] + l1 * Math.sin(a1)];
  const p2 = [p1[0], p1[1] + l2 * Math.cos(a2), p1[2] + l2 * Math.sin(a2)];
  const p3 = [p2[0], p2[1] + l3 * Math.cos(a3), p2[2] + l3 * Math.sin(a3)];
  joints[base] = toWorld(p0);
  joints[base + 1] = toWorld(p1);
  joints[base + 2] = toWorld(p2);
  joints[base + 3] = toWorld(p3);
 }

 return joints;
}

module.exports={makeRightHand,rotateAxisAngle};

export function drawCamera(context, video, width, height, rotation) {
  const sourceWidth = video.videoWidth;
  const sourceHeight = video.videoHeight;
  const scale = rotation
    ? Math.max(width / sourceHeight, height / sourceWidth)
    : Math.max(width / sourceWidth, height / sourceHeight);
  context.save();
  context.translate(width / 2, height / 2);
  context.rotate(rotation * Math.PI / 180);
  context.drawImage(video, -sourceWidth * scale / 2, -sourceHeight * scale / 2,
    sourceWidth * scale, sourceHeight * scale);
  context.restore();
}

export function projectPoint(point, pose, camera) {
  const [x, y, z] = point.map((value, i) => value - pose.position[i]);
  const r = pose.rotation;
  const depth = r[2] * x + r[5] * y + r[8] * z;
  if (depth <= .02) return null;
  const u = (r[0] * x + r[3] * y + r[6] * z) / depth;
  const v = (r[1] * x + r[4] * y + r[7] * z) / depth;
  const [k1, k2, p1, p2, k3] = camera.distortion;
  const square = u * u + v * v;
  const radial = 1 + square * (k1 + square * (k2 + square * k3));
  return [camera.fx * (u * radial + 2 * p1 * u * v + p2 * (square + 2 * u * u)) + camera.cx,
    camera.fy * (v * radial + p1 * (square + 2 * v * v) + 2 * p2 * u * v) + camera.cy];
}

// case1 uses the marker plane as z=0, with negative z above the desk.
const cube = [-.08, 0].flatMap(z => [[-.04, -.04], [.04, -.04], [.04, .04], [-.04, .04]].map(([x, y]) => [x, y, z]));
const edges = [[0, 1], [1, 2], [2, 3], [3, 0], [4, 5], [5, 6], [6, 7], [7, 4], [0, 4], [1, 5], [2, 6], [3, 7]];

export function drawDeskCube(context, pose, camera) {
  const corners = cube.map(point => projectPoint(point, pose, camera));
  if (corners.some(point => !point || !point.every(Number.isFinite))) return false;
  if (!corners.some(([x, y]) => x >= 0 && x < camera.width && y >= 0 && y < camera.height)) return false;
  context.beginPath();
  for (const [a, b] of edges) {
    context.moveTo(...corners[a]);
    context.lineTo(...corners[b]);
  }
  context.lineJoin = 'round';
  context.lineWidth = 7;
  context.strokeStyle = '#102315';
  context.stroke();
  context.lineWidth = 3.5;
  context.strokeStyle = '#d6ff9a';
  context.stroke();
  return true;
}

export function imageDifference(a, b) {
  let total = 0;
  for (let i = 0; i < a.length; i += 4) {
    total += Math.abs(.299 * (a[i] - b[i]) + .587 * (a[i + 1] - b[i + 1]) + .114 * (a[i + 2] - b[i + 2]));
  }
  return total * 4 / a.length;
}

/**
 * 2D Screen-Space Selection Tools (Rect / Brush / Lasso / Polygon)
 * and 3D Volume Selection + WebGL2 Wireframe Gizmo (Box / Sphere).
 *
 * Clean-Room standalone ESM implementation tailored to 4D-Editing-Results'
 * column-major WebGL2 projection/view/model matrices.
 */

import { multiply } from '../../gl-renderer.js';
import { inverse4 } from '../../ground.js';
import { SPLAT_DELETED, SPLAT_HIDDEN } from './state-store.js';

// ---------------------------------------------------------------------------
// 2D Screen-Space Selection (Rect, Offscreen Mask Rasterization for Brush/Lasso/Polygon)
// ---------------------------------------------------------------------------

/**
 * Project all N splats via MVP and test against a 2D viewport pixel rectangle [x0,y0]-[x1,y1].
 * Returns a Uint8Array(count) hit mask (1 = inside rect & frustum, 0 = outside).
 */
export function selectByRectMask(pos, count, mvp, viewW, viewH, rect) {
  const mask = new Uint8Array(count);
  if (!(count > 0) || !(viewW > 0) || !(viewH > 0)) return mask;
  const minX = Math.min(rect.x0, rect.x1);
  const maxX = Math.max(rect.x0, rect.x1);
  const minY = Math.min(rect.y0, rect.y1);
  const maxY = Math.max(rect.y0, rect.y1);

  const m0 = mvp[0], m1 = mvp[1], m2 = mvp[2], m3 = mvp[3];
  const m4 = mvp[4], m5 = mvp[5], m6 = mvp[6], m7 = mvp[7];
  const m8 = mvp[8], m9 = mvp[9], m10 = mvp[10], m11 = mvp[11];
  const m12 = mvp[12], m13 = mvp[13], m14 = mvp[14], m15 = mvp[15];
  const halfW = viewW * 0.5;
  const halfH = viewH * 0.5;

  for (let i = 0, p3 = 0; i < count; i++, p3 += 3) {
    const x = pos[p3], y = pos[p3 + 1], z = pos[p3 + 2];
    const cw = m3 * x + m7 * y + m11 * z + m15;
    if (!(cw > 1e-5)) continue;
    const cz = m2 * x + m6 * y + m10 * z + m14;
    if (cz < -cw || cz > cw) continue;
    const invW = 1 / cw;
    const sx = ((m0 * x + m4 * y + m8 * z + m12) * invW + 1) * halfW;
    if (sx < minX || sx > maxX) continue;
    const sy = (1 - (m1 * x + m5 * y + m9 * z + m13) * invW) * halfH;
    if (sy < minY || sy > maxY) continue;
    mask[i] = 1;
  }
  return mask;
}

/**
 * Project all N splats via MVP and perform O(1) lookup against a rasterized
 * 2D mask (RGBA Uint8ClampedArray/Uint8Array where alpha > 0, or 1-channel alpha Uint8Array).
 */
export function selectBy2DMask(pos, count, mvp, viewW, viewH, maskData, maskW, maskH, stride = 4, channelOffset = 3) {
  const hit = new Uint8Array(count);
  if (!(count > 0) || !(viewW > 0) || !(viewH > 0) || !(maskW > 0) || !(maskH > 0)) return hit;

  const m0 = mvp[0], m1 = mvp[1], m2 = mvp[2], m3 = mvp[3];
  const m4 = mvp[4], m5 = mvp[5], m6 = mvp[6], m7 = mvp[7];
  const m8 = mvp[8], m9 = mvp[9], m10 = mvp[10], m11 = mvp[11];
  const m12 = mvp[12], m13 = mvp[13], m14 = mvp[14], m15 = mvp[15];
  const scaleX = maskW * 0.5;
  const scaleY = maskH * 0.5;
  const maxMx = maskW - 1;
  const maxMy = maskH - 1;

  for (let i = 0, p3 = 0; i < count; i++, p3 += 3) {
    const x = pos[p3], y = pos[p3 + 1], z = pos[p3 + 2];
    const cw = m3 * x + m7 * y + m11 * z + m15;
    if (!(cw > 1e-5)) continue;
    const cz = m2 * x + m6 * y + m10 * z + m14;
    if (cz < -cw || cz > cw) continue;
    const invW = 1 / cw;
    const ndcX = (m0 * x + m4 * y + m8 * z + m12) * invW;
    if (ndcX < -1 || ndcX > 1) continue;
    const ndcY = (m1 * x + m5 * y + m9 * z + m13) * invW;
    if (ndcY < -1 || ndcY > 1) continue;
    let mx = ((ndcX + 1) * scaleX) | 0;
    let my = ((1 - ndcY) * scaleY) | 0;
    if (mx < 0) mx = 0; else if (mx > maxMx) mx = maxMx;
    if (my < 0) my = 0; else if (my > maxMy) my = maxMy;
    if (maskData[(my * maskW + mx) * stride + channelOffset] > 0) {
      hit[i] = 1;
    }
  }
  return hit;
}

/**
 * Pure-JS fallback polygon point-in-polygon rasterizer (works without DOM canvas, e.g. Node unit tests)
 * OR fast OffscreenCanvas / HTMLCanvasElement rasterizer in browser.
 */
export function rasterizePolygonToMask(points, viewW, viewH, maxDim = 1024) {
  const scale = Math.min(1, maxDim / Math.max(1, viewW, viewH));
  const maskW = Math.max(1, Math.round(viewW * scale));
  const maskH = Math.max(1, Math.round(viewH * scale));

  if (typeof OffscreenCanvas !== 'undefined' || typeof document !== 'undefined') {
    const canvas = typeof OffscreenCanvas !== 'undefined'
      ? new OffscreenCanvas(maskW, maskH)
      : Object.assign(document.createElement('canvas'), { width: maskW, height: maskH });
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.clearRect(0, 0, maskW, maskH);
    if (points.length >= 3) {
      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      ctx.moveTo(points[0].x * scale, points[0].y * scale);
      for (let i = 1; i < points.length; i++) {
        ctx.lineTo(points[i].x * scale, points[i].y * scale);
      }
      ctx.closePath();
      ctx.fill();
    }
    const img = ctx.getImageData(0, 0, maskW, maskH);
    return { maskData: img.data, maskW, maskH, stride: 4, channelOffset: 3 };
  }

  // Pure CPU scanline fill fallback (for Node.js tests without Canvas)
  const mask = new Uint8Array(maskW * maskH);
  if (points.length < 3) return { maskData: mask, maskW, maskH, stride: 1, channelOffset: 0 };
  const n = points.length;
  const xs = new Float64Array(n);
  const ys = new Float64Array(n);
  let minY = maskH, maxY = -1;
  for (let i = 0; i < n; i++) {
    xs[i] = points[i].x * scale;
    ys[i] = points[i].y * scale;
    if (ys[i] < minY) minY = ys[i];
    if (ys[i] > maxY) maxY = ys[i];
  }
  const yStart = Math.max(0, Math.floor(minY));
  const yEnd = Math.min(maskH - 1, Math.ceil(maxY));
  const nodes = [];
  for (let y = yStart; y <= yEnd; y++) {
    const py = y + 0.5;
    nodes.length = 0;
    for (let i = 0, j = n - 1; i < n; j = i++) {
      const yi = ys[i], yj = ys[j];
      if ((yi < py && yj >= py) || (yj < py && yi >= py)) {
        nodes.push(xs[i] + ((py - yi) / (yj - yi)) * (xs[j] - xs[i]));
      }
    }
    nodes.sort((a, b) => a - b);
    const row = y * maskW;
    for (let k = 0; k + 1 < nodes.length; k += 2) {
      const x0 = Math.max(0, Math.floor(nodes[k]));
      const x1 = Math.min(maskW - 1, Math.ceil(nodes[k + 1]));
      for (let x = x0; x <= x1; x++) mask[row + x] = 255;
    }
  }
  return { maskData: mask, maskW, maskH, stride: 1, channelOffset: 0 };
}

/**
 * Rasterize a brush stroke (array of {x, y} points + radius in viewport CSS px) into a 2D mask.
 */
export function rasterizeBrushToMask(points, radiusPx, viewW, viewH, maxDim = 1024) {
  const scale = Math.min(1, maxDim / Math.max(1, viewW, viewH));
  const maskW = Math.max(1, Math.round(viewW * scale));
  const maskH = Math.max(1, Math.round(viewH * scale));
  const r = Math.max(1, radiusPx * scale);

  if (typeof OffscreenCanvas !== 'undefined' || typeof document !== 'undefined') {
    const canvas = typeof OffscreenCanvas !== 'undefined'
      ? new OffscreenCanvas(maskW, maskH)
      : Object.assign(document.createElement('canvas'), { width: maskW, height: maskH });
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.clearRect(0, 0, maskW, maskH);
    if (points.length === 1) {
      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      ctx.arc(points[0].x * scale, points[0].y * scale, r, 0, Math.PI * 2);
      ctx.fill();
    } else if (points.length > 1) {
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = r * 2;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.beginPath();
      ctx.moveTo(points[0].x * scale, points[0].y * scale);
      for (let i = 1; i < points.length; i++) {
        ctx.lineTo(points[i].x * scale, points[i].y * scale);
      }
      ctx.stroke();
    }
    const img = ctx.getImageData(0, 0, maskW, maskH);
    return { maskData: img.data, maskW, maskH, stride: 4, channelOffset: 3 };
  }

  // Pure CPU capsule distance fallback (for Node.js unit tests)
  const mask = new Uint8Array(maskW * maskH);
  const r2 = r * r;
  for (let s = 0; s < points.length; s++) {
    const ax = points[s].x * scale, ay = points[s].y * scale;
    const bx = s + 1 < points.length ? points[s + 1].x * scale : ax;
    const by = s + 1 < points.length ? points[s + 1].y * scale : ay;
    const dx = bx - ax, dy = by - ay;
    const segLen2 = dx * dx + dy * dy;
    const x0 = Math.max(0, Math.floor(Math.min(ax, bx) - r));
    const x1 = Math.min(maskW - 1, Math.ceil(Math.max(ax, bx) + r));
    const y0 = Math.max(0, Math.floor(Math.min(ay, by) - r));
    const y1 = Math.min(maskH - 1, Math.ceil(Math.max(ay, by) + r));
    for (let y = y0; y <= y1; y++) {
      const row = y * maskW;
      for (let x = x0; x <= x1; x++) {
        let t = segLen2 > 1e-8 ? ((x - ax) * dx + (y - ay) * dy) / segLen2 : 0;
        if (t < 0) t = 0; else if (t > 1) t = 1;
        const px = ax + dx * t - x;
        const py = ay + dy * t - y;
        if (px * px + py * py <= r2) mask[row + x] = 255;
      }
    }
  }
  return { maskData: mask, maskW, maskH, stride: 1, channelOffset: 0 };
}

// ---------------------------------------------------------------------------
// 3D Volume Selection (Oriented Box & Ellipsoid/Sphere)
// ---------------------------------------------------------------------------

export function createDefaultVolume() {
  return {
    type: 'box', // 'box' | 'sphere'
    visible: false,
    center: [0, 0.8, 0],
    size: [1.2, 1.8, 1.2],     // full Box extents [sx, sy, sz]
    radius: 0.9,                // Sphere radius
    rotationDeg: [0, 0, 0],     // Euler XYZ degrees
  };
}

/**
 * Build column-major 4x4 World matrix T * Rz * Ry * Rx * S for the 3D volume.
 * For Box: unit cube [-0.5, 0.5]^3 maps to [center ± size/2].
 * For Sphere: unit sphere r <= 1 maps to sphere of radius `volume.radius`.
 */
export function buildVolumeWorldMatrix(volume) {
  const [cx, cy, cz] = volume.center;
  const [rxDeg, ryDeg, rzDeg] = volume.rotationDeg || [0, 0, 0];
  const d2r = Math.PI / 180;
  const rx = rxDeg * d2r, ry = ryDeg * d2r, rz = rzDeg * d2r;
  const cxR = Math.cos(rx), sxR = Math.sin(rx);
  const cyR = Math.cos(ry), syR = Math.sin(ry);
  const czR = Math.cos(rz), szR = Math.sin(rz);

  // R = Rz * Ry * Rx (column-major)
  const r00 = czR * cyR;
  const r01 = czR * syR * sxR - szR * cxR;
  const r02 = czR * syR * cxR + szR * sxR;

  const r10 = szR * cyR;
  const r11 = szR * syR * sxR + czR * cxR;
  const r12 = szR * syR * cxR - czR * sxR;

  const r20 = -syR;
  const r21 = cyR * sxR;
  const r22 = cyR * cxR;

  const sx = volume.type === 'sphere' ? Math.max(1e-4, volume.radius) : Math.max(1e-4, volume.size[0]);
  const sy = volume.type === 'sphere' ? Math.max(1e-4, volume.radius) : Math.max(1e-4, volume.size[1]);
  const sz = volume.type === 'sphere' ? Math.max(1e-4, volume.radius) : Math.max(1e-4, volume.size[2]);

  return new Float32Array([
    r00 * sx, r10 * sx, r20 * sx, 0,
    r01 * sy, r11 * sy, r21 * sy, 0,
    r02 * sz, r12 * sz, r22 * sz, 0,
    cx,       cy,       cz,       1,
  ]);
}

/**
 * Evaluate inside/outside test for all N splats in local model space against a world-space 3D volume.
 * `modelMatrix` transforms splats from model local space to world space (identity if omitted).
 * Returns Uint8Array(count): 1 if inside (or outside when invert=true), 0 otherwise.
 */
export function selectByVolumeMask(pos, count, volume, modelMatrix = null, invert = false) {
  const mask = new Uint8Array(count);
  if (!(count > 0)) return mask;

  const volWorld = buildVolumeWorldMatrix(volume);
  const invVolWorld = inverse4(volWorld);
  const m = modelMatrix ? multiply(invVolWorld, modelMatrix) : invVolWorld;

  const m0 = m[0], m1 = m[1], m2 = m[2];
  const m4 = m[4], m5 = m[5], m6 = m[6];
  const m8 = m[8], m9 = m[9], m10 = m[10];
  const m12 = m[12], m13 = m[13], m14 = m[14];

  const isSphere = volume.type === 'sphere';
  if (isSphere) {
    for (let i = 0, p3 = 0; i < count; i++, p3 += 3) {
      const x = pos[p3], y = pos[p3 + 1], z = pos[p3 + 2];
      const lx = m0 * x + m4 * y + m8 * z + m12;
      const ly = m1 * x + m5 * y + m9 * z + m13;
      const lz = m2 * x + m6 * y + m10 * z + m14;
      const inside = (lx * lx + ly * ly + lz * lz) <= 1.0;
      if (inside !== invert) mask[i] = 1;
    }
  } else {
    for (let i = 0, p3 = 0; i < count; i++, p3 += 3) {
      const x = pos[p3], y = pos[p3 + 1], z = pos[p3 + 2];
      const lx = m0 * x + m4 * y + m8 * z + m12;
      const ly = m1 * x + m5 * y + m9 * z + m13;
      const lz = m2 * x + m6 * y + m10 * z + m14;
      const inside = (lx >= -0.5 && lx <= 0.5 && ly >= -0.5 && ly <= 0.5 && lz >= -0.5 && lz <= 0.5);
      if (inside !== invert) mask[i] = 1;
    }
  }
  return mask;
}

/**
 * Compute robust [p01, p99] subject bounding box in world space for active splats
 * so one click on "Fit to Subject" snaps the 3D Box / Sphere tightly around the subject
 * without being blown up by distant outlier floaters.
 */
export function fitVolumeToActiveSplats(pos, alpha, stateData, count, modelMatrix = null, padRatio = 0.08) {
  const xs = [], ys = [], zs = [];
  const stride = Math.max(1, Math.ceil(count / 16384));
  const m = modelMatrix;
  for (let i = 0; i < count; i += stride) {
    if (stateData && (stateData[i] & (SPLAT_HIDDEN | SPLAT_DELETED))) continue;
    if (alpha && alpha[i] < 0.12) continue;
    const p3 = i * 3;
    const x = pos[p3], y = pos[p3 + 1], z = pos[p3 + 2];
    if (!Number.isFinite(x + y + z)) continue;
    if (m) {
      xs.push(m[0] * x + m[4] * y + m[8] * z + m[12]);
      ys.push(m[1] * x + m[5] * y + m[9] * z + m[13]);
      zs.push(m[2] * x + m[6] * y + m[10] * z + m[14]);
    } else {
      xs.push(x); ys.push(y); zs.push(z);
    }
  }
  if (xs.length < 8) {
    return { center: [0, 0.8, 0], size: [1.2, 1.6, 1.2], radius: 0.9 };
  }
  xs.sort((a, b) => a - b);
  ys.sort((a, b) => a - b);
  zs.sort((a, b) => a - b);
  const q = (arr, pct) => arr[Math.floor((arr.length - 1) * pct)];
  const minX = q(xs, 0.01), maxX = q(xs, 0.99);
  const minY = q(ys, 0.01), maxY = q(ys, 0.99);
  const minZ = q(zs, 0.01), maxZ = q(zs, 0.99);
  const sx = Math.max(0.05, (maxX - minX) * (1 + padRatio * 2));
  const sy = Math.max(0.05, (maxY - minY) * (1 + padRatio * 2));
  const sz = Math.max(0.05, (maxZ - minZ) * (1 + padRatio * 2));
  const center = [(minX + maxX) * 0.5, (minY + maxY) * 0.5, (minZ + maxZ) * 0.5];
  const radius = Math.max(0.05, Math.hypot(sx, sy, sz) * 0.5);
  return { center, size: [sx, sy, sz], radius };
}

// ---------------------------------------------------------------------------
// WebGL2 3D Volume Wireframe Gizmo Renderer (Box edges + Sphere rings + Local Axes)
// ---------------------------------------------------------------------------

function buildBoxLineVertices() {
  const c = [
    [-0.5, -0.5, -0.5], [0.5, -0.5, -0.5], [0.5, 0.5, -0.5], [-0.5, 0.5, -0.5],
    [-0.5, -0.5,  0.5], [0.5, -0.5,  0.5], [0.5, 0.5,  0.5], [-0.5, 0.5,  0.5],
  ];
  const edges = [
    [0, 1], [1, 2], [2, 3], [3, 0],
    [4, 5], [5, 6], [6, 7], [7, 4],
    [0, 4], [1, 5], [2, 6], [3, 7],
  ];
  const out = [];
  // Box edges (bright gold-cyan wireframe)
  for (const [a, b] of edges) {
    out.push(...c[a], 0.96, 0.85, 0.25, 0.95);
    out.push(...c[b], 0.96, 0.85, 0.25, 0.95);
  }
  // Local center axes (X red, Y green, Z blue)
  const axisLen = 0.65;
  out.push(0, 0, 0, 1.0, 0.35, 0.32, 0.95, axisLen, 0, 0, 1.0, 0.35, 0.32, 0.95);
  out.push(0, 0, 0, 0.45, 0.95, 0.42, 0.95, 0, axisLen, 0, 0.45, 0.95, 0.42, 0.95);
  out.push(0, 0, 0, 0.35, 0.68, 1.0, 0.95, 0, 0, axisLen, 0.35, 0.68, 1.0, 0.95);
  return new Float32Array(out);
}

function buildSphereLineVertices(segments = 64) {
  const out = [];
  const pushRing = (plane, r, g, b, a) => {
    for (let i = 0; i < segments; i++) {
      const t0 = (i / segments) * Math.PI * 2;
      const t1 = ((i + 1) / segments) * Math.PI * 2;
      const c0 = Math.cos(t0), s0 = Math.sin(t0);
      const c1 = Math.cos(t1), s1 = Math.sin(t1);
      if (plane === 'xy') {
        out.push(c0, s0, 0, r, g, b, a, c1, s1, 0, r, g, b, a);
      } else if (plane === 'xz') {
        out.push(c0, 0, s0, r, g, b, a, c1, 0, s1, r, g, b, a);
      } else {
        out.push(0, c0, s0, r, g, b, a, 0, c1, s1, r, g, b, a);
      }
    }
  };
  pushRing('xy', 0.96, 0.85, 0.25, 0.92);
  pushRing('xz', 0.96, 0.85, 0.25, 0.92);
  pushRing('yz', 0.96, 0.85, 0.25, 0.92);
  // Local axes
  out.push(0, 0, 0, 1.0, 0.35, 0.32, 0.95, 1.15, 0, 0, 1.0, 0.35, 0.32, 0.95);
  out.push(0, 0, 0, 0.45, 0.95, 0.42, 0.95, 0, 1.15, 0, 0.45, 0.95, 0.42, 0.95);
  out.push(0, 0, 0, 0.35, 0.68, 1.0, 0.95, 0, 0, 1.15, 0.35, 0.68, 1.0, 0.95);
  return new Float32Array(out);
}

export class VolumeGizmoRenderer {
  constructor(gl) {
    this.gl = gl;
    this.disposed = false;
    const vs = `#version 300 es
    layout(location=0) in vec3 aPos;
    layout(location=1) in vec4 aCol;
    uniform mat4 uMvp;
    out vec4 vCol;
    void main() {
      vCol = aCol;
      gl_Position = uMvp * vec4(aPos, 1.0);
    }`;
    const fs = `#version 300 es
    precision mediump float;
    in vec4 vCol;
    out vec4 outColor;
    void main() {
      outColor = vCol;
    }`;
    const program = gl.createProgram();
    for (const [type, src] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]]) {
      const sh = gl.createShader(type);
      gl.shaderSource(sh, src);
      gl.compileShader(sh);
      if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
        const err = gl.getShaderInfoLog(sh);
        gl.deleteShader(sh);
        gl.deleteProgram(program);
        throw new Error('VolumeGizmo shader error: ' + err);
      }
      gl.attachShader(program, sh);
      gl.deleteShader(sh);
    }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      const err = gl.getProgramInfoLog(program);
      gl.deleteProgram(program);
      throw new Error('VolumeGizmo link error: ' + err);
    }
    this.program = program;
    this.uMvp = gl.getUniformLocation(program, 'uMvp');

    this.boxMesh = this._makeLineMesh(buildBoxLineVertices());
    this.sphereMesh = this._makeLineMesh(buildSphereLineVertices());
  }

  _makeLineMesh(verts) {
    const gl = this.gl;
    const vao = gl.createVertexArray();
    const vbo = gl.createBuffer();
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.bufferData(gl.ARRAY_BUFFER, verts, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 28, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 4, gl.FLOAT, false, 28, 12);
    gl.bindVertexArray(null);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
    return { vao, vbo, vertexCount: verts.length / 7 };
  }

  draw(projection, view, volume) {
    if (this.disposed || !volume?.visible) return;
    const gl = this.gl;
    const world = buildVolumeWorldMatrix(volume);
    const mvp = multiply(projection, multiply(view, world));
    const mesh = volume.type === 'sphere' ? this.sphereMesh : this.boxMesh;

    gl.useProgram(this.program);
    gl.uniformMatrix4fv(this.uMvp, false, mvp);
    gl.bindVertexArray(mesh.vao);
    gl.disable(gl.DEPTH_TEST);
    gl.enable(gl.BLEND);
    gl.blendEquation(gl.FUNC_ADD);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.drawArrays(gl.LINES, 0, mesh.vertexCount);
    gl.bindVertexArray(null);
    gl.disable(gl.BLEND);
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    const gl = this.gl;
    for (const m of [this.boxMesh, this.sphereMesh]) {
      gl.deleteVertexArray(m.vao);
      gl.deleteBuffer(m.vbo);
    }
    gl.deleteProgram(this.program);
  }
}

/**
 * Project a 3D world point to 2D CSS pixel coordinates [x, y] (or null if behind camera).
 */
export function projectWorldPoint(pt, vp, viewW, viewH) {
  const x = pt[0], y = pt[1], z = pt[2];
  const cw = vp[3] * x + vp[7] * y + vp[11] * z + vp[15];
  if (!(cw > 1e-5)) return null;
  const invW = 1 / cw;
  const sx = ((vp[0] * x + vp[4] * y + vp[8] * z + vp[12]) * invW + 1) * viewW * 0.5;
  const sy = (1 - (vp[1] * x + vp[5] * y + vp[9] * z + vp[13]) * invW) * viewH * 0.5;
  return { x: sx, y: sy, w: cw };
}

/**
 * Compute interactive gizmo handle screen positions for dragging center/axes/faces in viewport.
 */
export function computeVolumeHandles(volume, projection, view, viewW, viewH) {
  if (!volume?.visible) return [];
  const vp = multiply(projection, view);
  const world = buildVolumeWorldMatrix(volume);
  const xform = (lx, ly, lz) => [
    world[0] * lx + world[4] * ly + world[8] * lz + world[12],
    world[1] * lx + world[5] * ly + world[9] * lz + world[13],
    world[2] * lx + world[6] * ly + world[10] * lz + world[14],
  ];
  const axisTip = volume.type === 'sphere' ? 1.15 : 0.65;
  const faceTip = volume.type === 'sphere' ? 1.0 : 0.5;
  const defs = [
    { id: 'move-x', kind: 'move', axis: 0, local: [axisTip, 0, 0], color: '#ff5a52', label: 'X' },
    { id: 'move-y', kind: 'move', axis: 1, local: [0, axisTip, 0], color: '#73f26b', label: 'Y' },
    { id: 'move-z', kind: 'move', axis: 2, local: [0, 0, axisTip], color: '#59adff', label: 'Z' },
    { id: 'scale-x', kind: 'scale', axis: 0, local: [-faceTip, 0, 0], color: '#f5d940', label: 'Sx' },
    { id: 'scale-y', kind: 'scale', axis: 1, local: [0, -faceTip, 0], color: '#f5d940', label: 'Sy' },
    { id: 'scale-z', kind: 'scale', axis: 2, local: [0, 0, -faceTip], color: '#f5d940', label: 'Sz' },
  ];
  const centerScreen = projectWorldPoint(volume.center, vp, viewW, viewH);
  const out = [];
  for (const d of defs) {
    const wp = xform(...d.local);
    const sp = projectWorldPoint(wp, vp, viewW, viewH);
    if (!sp) continue;
    // World unit axis direction from world matrix column
    const col = d.axis * 4;
    const axLen = Math.hypot(world[col], world[col + 1], world[col + 2]) || 1;
    const worldDir = [world[col] / axLen, world[col + 1] / axLen, world[col + 2] / axLen];
    const p1 = projectWorldPoint([volume.center[0] + worldDir[0] * 0.5, volume.center[1] + worldDir[1] * 0.5, volume.center[2] + worldDir[2] * 0.5], vp, viewW, viewH);
    let sxDir = 1, syDir = 0, pxPerMeter = 120;
    if (centerScreen && p1) {
      const dx = p1.x - centerScreen.x;
      const dy = p1.y - centerScreen.y;
      const dLen = Math.hypot(dx, dy);
      if (dLen > 2) {
        sxDir = dx / dLen;
        syDir = dy / dLen;
        pxPerMeter = dLen * 2;
      }
    }
    out.push({ ...d, x: sp.x, y: sp.y, worldDir, sxDir, syDir, pxPerMeter });
  }
  return out;
}

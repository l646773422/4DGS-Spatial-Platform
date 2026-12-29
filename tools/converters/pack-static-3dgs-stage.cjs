#!/usr/bin/env node
'use strict';

/**
 * Reusable converter: packs a real static 3DGS scene (.ply or .sog v2/v3) into
 * a single-frame 4DV1 binary payload (.4dv) ready for StaticSplatRenderer.
 *
 * Pipeline:
 *   1. Parse binary little-endian 3DGS .ply (or decode .sog via sog-to-ply.cjs)
 *   2. Level ground plane to right-handed +Y up (explicit --plane / --flip-y / --auto-level RANSAC)
 *   3. Apply metric --scale, --yaw, and --offset so an open floor patch sits at (0, 0, 0) with floor y = 0
 *   4. Clear near-camera & dancer-envelope clutter (r < clearRadius, y in [clearYMin, clearYMax])
 *   5. Angular importance-prune to PICO 72 FPS budget (~180k-240k splats)
 *   6. Morton-sort into 256-point chunks and pack 4DV1 binary payload (SH0..SH3)
 */

const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const CHUNK4DV_MAGIC = 0x31564434; // '4DV1' little-endian
const CHUNK_SIZE = 256;
const CHUNK_FLOATS = 20;
const SH_DC = 0.28209479177387814;
const INV_SQRT2 = Math.SQRT1_2;
const SH_BAND_COEFFS = [0, 3, 8, 15];
const VALID_REST_COUNTS = [0, 9, 24, 45];

const PLY_TYPES = {
  float: [4, 'f32'], float32: [4, 'f32'],
  double: [8, 'f64'], float64: [8, 'f64'],
  uchar: [1, 'u8'], uint8: [1, 'u8'],
  char: [1, 'i8'], int8: [1, 'i8'],
  ushort: [2, 'u16'], uint16: [2, 'u16'],
  short: [2, 'i16'], int16: [2, 'i16'],
  uint: [4, 'u32'], uint32: [4, 'u32'],
  int: [4, 'i32'], int32: [4, 'i32'],
};

function parsePlyHeader(buf) {
  const headLen = Math.min(buf.length, 32768);
  const scan = buf.toString('latin1', 0, headLen);
  const end = /^end_header\r?\n/m.exec(scan);
  if (!end || !/^ply\r?\n/.test(scan) || !/^format binary_little_endian 1\.0\r?$/m.test(scan.slice(0, end.index))) {
    throw new Error('Only binary_little_endian 1.0 3DGS PLY is supported');
  }
  const header = scan.slice(0, end.index);
  const vertex = /^element vertex (\d+)\r?$/m.exec(header);
  if (!vertex) throw new Error('PLY missing element vertex');
  const count = Number(vertex[1]);
  if (!Number.isSafeInteger(count) || count <= 0) throw new Error('Invalid PLY vertex count');

  const vertexSection = header.slice(vertex.index + vertex[0].length).split(/\r?\n(?=element )/)[0];
  const lines = vertexSection.match(/^property [^\r\n]+/gm) || [];
  const props = [];
  let stride = 0;
  let allFloat32 = true;
  for (const line of lines) {
    const m = /^property\s+(\S+)\s+(\S+)\s*$/.exec(line.trim());
    if (!m) throw new Error(`Cannot parse PLY property: ${line}`);
    const t = PLY_TYPES[m[1]];
    if (!t) throw new Error(`Unsupported PLY property type: ${m[1]}`);
    if (t[1] !== 'f32') allFloat32 = false;
    props.push({ name: m[2], size: t[0], kind: t[1], offset: stride, index: props.length });
    stride += t[0];
  }
  const start = end.index + end[0].length;
  if (start + stride * count > buf.length) {
    throw new Error(`Truncated PLY: need ${start + stride * count} bytes, got ${buf.length}`);
  }
  const byName = new Map(props.map(p => [p.name, p]));
  const need = names => names.map(n => {
    const p = byName.get(n);
    if (!p) throw new Error(`PLY missing required property ${n}`);
    return p;
  });
  const restProps = [];
  for (const p of props) {
    const m = /^f_rest_(\d+)$/.exec(p.name);
    if (m) restProps.push({ restIdx: Number(m[1]), prop: p });
  }
  restProps.sort((a, b) => a.restIdx - b.restIdx);
  const restCount = restProps.length;
  if (!VALID_REST_COUNTS.includes(restCount)) {
    throw new Error(`Unsupported f_rest count: ${restCount}`);
  }
  const srcShCoeffs = restCount / 3;
  const srcShBands = SH_BAND_COEFFS.indexOf(srcShCoeffs);

  return {
    count, start, stride, numProps: props.length, allFloat32,
    xyz: need(['x', 'y', 'z']),
    rot: need(['rot_0', 'rot_1', 'rot_2', 'rot_3']),
    scale: need(['scale_0', 'scale_1', 'scale_2']),
    dc: need(['f_dc_0', 'f_dc_1', 'f_dc_2']),
    opacity: need(['opacity'])[0],
    shProps: restProps.map(r => r.prop),
    srcShCoeffs,
    srcShBands,
    antialiased: /^comment\s+antialias(?:ed)?(?:\s+(?:1|true))?\s*$/im.test(header),
  };
}

function readProp(view, row, prop) {
  const off = row + prop.offset;
  switch (prop.kind) {
    case 'f32': return view.getFloat32(off, true);
    case 'f64': return view.getFloat64(off, true);
    case 'u8': return view.getUint8(off);
    case 'i8': return view.getInt8(off);
    case 'u16': return view.getUint16(off, true);
    case 'i16': return view.getInt16(off, true);
    case 'u32': return view.getUint32(off, true);
    case 'i32': return view.getInt32(off, true);
    default: return 0;
  }
}

function loadPly(filePath, targetShBands) {
  const buf = fs.readFileSync(filePath);
  const meta = parsePlyHeader(buf);
  const { count, start, stride, numProps, allFloat32, srcShCoeffs, srcShBands } = meta;
  const shBands = Math.min(targetShBands, srcShBands);
  const shCoeffs = SH_BAND_COEFFS[shBands];
  const shDim = shCoeffs * 3;

  const pos = new Float32Array(count * 3);
  const logScale = new Float32Array(count * 3);
  const quat = new Float32Array(count * 4);
  const rgb = new Float32Array(count * 3);
  const alpha = new Float32Array(count);
  const sh = shDim > 0 ? new Float32Array(count * shDim) : null;

  let validCount = 0;
  if (allFloat32) {
    const ab = (buf.byteOffset + start) % 4 === 0
      ? new Float32Array(buf.buffer, buf.byteOffset + start, count * numProps)
      : new Float32Array(buf.subarray(start, start + count * stride).slice().buffer);
    const [ix, iy, iz] = meta.xyz.map(p => p.index);
    const [ir0, ir1, ir2, ir3] = meta.rot.map(p => p.index);
    const [is0, is1, is2] = meta.scale.map(p => p.index);
    const [ic0, ic1, ic2] = meta.dc.map(p => p.index);
    const iopa = meta.opacity.index;
    const shIdx = meta.shProps.map(p => p.index);

    for (let i = 0; i < count; i++) {
      const row = i * numProps;
      const x = ab[row + ix], y = ab[row + iy], z = ab[row + iz];
      const q0 = ab[row + ir0], q1 = ab[row + ir1], q2 = ab[row + ir2], q3 = ab[row + ir3];
      const sx = ab[row + is0], sy = ab[row + is1], sz = ab[row + is2];
      const r = 0.5 + SH_DC * ab[row + ic0];
      const g = 0.5 + SH_DC * ab[row + ic1];
      const b = 0.5 + SH_DC * ab[row + ic2];
      const a = 1 / (1 + Math.exp(-ab[row + iopa]));
      const qLen = Math.hypot(q0, q1, q2, q3);
      if (!qLen || !Number.isFinite(x + y + z + sx + sy + sz + r + g + b + a)) continue;

      const d3 = validCount * 3;
      const d4 = validCount * 4;
      pos[d3] = x; pos[d3 + 1] = y; pos[d3 + 2] = z;
      logScale[d3] = sx; logScale[d3 + 1] = sy; logScale[d3 + 2] = sz;
      const invQ = 1 / qLen;
      quat[d4] = q0 * invQ; quat[d4 + 1] = q1 * invQ; quat[d4 + 2] = q2 * invQ; quat[d4 + 3] = q3 * invQ;
      rgb[d3] = r; rgb[d3 + 1] = g; rgb[d3 + 2] = b;
      alpha[validCount] = a;

      if (shDim > 0) {
        const sd = validCount * shDim;
        let ok = true;
        for (let k = 0; k < shCoeffs; k++) {
          const v0 = ab[row + shIdx[k]];
          const v1 = ab[row + shIdx[srcShCoeffs + k]];
          const v2 = ab[row + shIdx[srcShCoeffs * 2 + k]];
          if (!Number.isFinite(v0 + v1 + v2)) { ok = false; break; }
          sh[sd + k * 3] = v0;
          sh[sd + k * 3 + 1] = v1;
          sh[sd + k * 3 + 2] = v2;
        }
        if (!ok) continue;
      }
      validCount++;
    }
  } else {
    const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    const [px, py, pz] = meta.xyz;
    const [pr0, pr1, pr2, pr3] = meta.rot;
    const [ps0, ps1, ps2] = meta.scale;
    const [pc0, pc1, pc2] = meta.dc;
    const popa = meta.opacity;
    const shProps = meta.shProps;

    for (let i = 0; i < count; i++) {
      const row = start + i * stride;
      const x = readProp(view, row, px), y = readProp(view, row, py), z = readProp(view, row, pz);
      const q0 = readProp(view, row, pr0), q1 = readProp(view, row, pr1), q2 = readProp(view, row, pr2), q3 = readProp(view, row, pr3);
      const sx = readProp(view, row, ps0), sy = readProp(view, row, ps1), sz = readProp(view, row, ps2);
      const r = 0.5 + SH_DC * readProp(view, row, pc0);
      const g = 0.5 + SH_DC * readProp(view, row, pc1);
      const b = 0.5 + SH_DC * readProp(view, row, pc2);
      const a = 1 / (1 + Math.exp(-readProp(view, row, popa)));
      const qLen = Math.hypot(q0, q1, q2, q3);
      if (!qLen || !Number.isFinite(x + y + z + sx + sy + sz + r + g + b + a)) continue;

      const d3 = validCount * 3;
      const d4 = validCount * 4;
      pos[d3] = x; pos[d3 + 1] = y; pos[d3 + 2] = z;
      logScale[d3] = sx; logScale[d3 + 1] = sy; logScale[d3 + 2] = sz;
      const invQ = 1 / qLen;
      quat[d4] = q0 * invQ; quat[d4 + 1] = q1 * invQ; quat[d4 + 2] = q2 * invQ; quat[d4 + 3] = q3 * invQ;
      rgb[d3] = r; rgb[d3 + 1] = g; rgb[d3 + 2] = b;
      alpha[validCount] = a;

      if (shDim > 0) {
        const sd = validCount * shDim;
        let ok = true;
        for (let k = 0; k < shCoeffs; k++) {
          const v0 = readProp(view, row, shProps[k]);
          const v1 = readProp(view, row, shProps[srcShCoeffs + k]);
          const v2 = readProp(view, row, shProps[srcShCoeffs * 2 + k]);
          if (!Number.isFinite(v0 + v1 + v2)) { ok = false; break; }
          sh[sd + k * 3] = v0;
          sh[sd + k * 3 + 1] = v1;
          sh[sd + k * 3 + 2] = v2;
        }
        if (!ok) continue;
      }
      validCount++;
    }
  }

  return {
    count: validCount,
    srcCount: count,
    shBands,
    shCoeffs,
    shDim,
    antialiased: meta.antialiased,
    pos: validCount === count ? pos : pos.subarray(0, validCount * 3),
    logScale: validCount === count ? logScale : logScale.subarray(0, validCount * 3),
    quat: validCount === count ? quat : quat.subarray(0, validCount * 4),
    rgb: validCount === count ? rgb : rgb.subarray(0, validCount * 3),
    alpha: validCount === count ? alpha : alpha.subarray(0, validCount),
    sh: sh ? (validCount === count ? sh : sh.subarray(0, validCount * shDim)) : null,
  };
}

// 3x3 rotation matrix helpers (row-major: m[r*3+c])
function mat3Identity() { return [1, 0, 0, 0, 1, 0, 0, 0, 1]; }
function mat3Mul(a, b) {
  const out = new Array(9).fill(0);
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 3; c++) {
      out[r * 3 + c] = a[r * 3] * b[c] + a[r * 3 + 1] * b[3 + c] + a[r * 3 + 2] * b[6 + c];
    }
  }
  return out;
}
function mat3RotX(rad) {
  const c = Math.cos(rad), s = Math.sin(rad);
  return [1, 0, 0, 0, c, -s, 0, s, c];
}
function mat3RotY(rad) {
  const c = Math.cos(rad), s = Math.sin(rad);
  return [c, 0, s, 0, 1, 0, -s, 0, c];
}
function mat3FromAxisAngle(ax, ay, az, rad) {
  const len = Math.hypot(ax, ay, az);
  if (len < 1e-12) return mat3Identity();
  const x = ax / len, y = ay / len, z = az / len;
  const c = Math.cos(rad), s = Math.sin(rad), t = 1 - c;
  return [
    t * x * x + c, t * x * y - s * z, t * x * z + s * y,
    t * x * y + s * z, t * y * y + c, t * y * z - s * x,
    t * x * z - s * y, t * y * z + s * x, t * z * z + c,
  ];
}
function mat3AlignVecToPlusY(nx, ny, nz) {
  const len = Math.hypot(nx, ny, nz) || 1;
  const x = nx / len, y = ny / len, z = nz / len;
  const dot = Math.max(-1, Math.min(1, y)); // dot(n, (0,1,0))
  if (dot > 0.9999999) return mat3Identity();
  if (dot < -0.9999999) return mat3RotX(Math.PI);
  // axis = n x (0, 1, 0) = (-z, 0, x)
  return mat3FromAxisAngle(-z, 0, x, Math.acos(dot));
}
function quatFromMat3(m) {
  const trace = m[0] + m[4] + m[8];
  let w, x, y, z;
  if (trace > 0) {
    const s = Math.sqrt(trace + 1.0) * 2;
    w = 0.25 * s;
    x = (m[7] - m[5]) / s;
    y = (m[2] - m[6]) / s;
    z = (m[3] - m[1]) / s;
  } else if (m[0] > m[4] && m[0] > m[8]) {
    const s = Math.sqrt(1.0 + m[0] - m[4] - m[8]) * 2;
    w = (m[7] - m[5]) / s;
    x = 0.25 * s;
    y = (m[1] + m[3]) / s;
    z = (m[2] + m[6]) / s;
  } else if (m[4] > m[8]) {
    const s = Math.sqrt(1.0 + m[4] - m[0] - m[8]) * 2;
    w = (m[2] - m[6]) / s;
    x = (m[1] + m[3]) / s;
    y = 0.25 * s;
    z = (m[5] + m[7]) / s;
  } else {
    const s = Math.sqrt(1.0 + m[8] - m[0] - m[4]) * 2;
    w = (m[3] - m[1]) / s;
    x = (m[2] + m[6]) / s;
    y = (m[5] + m[7]) / s;
    z = 0.25 * s;
  }
  const len = Math.hypot(w, x, y, z) || 1;
  return [w / len, x / len, y / len, z / len];
}

function createRng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6D2B79F5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function estimatePercentileBounds(pos, alpha, count, minAlpha = 0.25) {
  const xs = [], ys = [], zs = [];
  const stride = Math.max(1, Math.ceil(count / 24000));
  for (let i = 0; i < count; i += stride) {
    if (alpha[i] < minAlpha) continue;
    const p3 = i * 3;
    xs.push(pos[p3]); ys.push(pos[p3 + 1]); zs.push(pos[p3 + 2]);
  }
  xs.sort((a, b) => a - b); ys.sort((a, b) => a - b); zs.sort((a, b) => a - b);
  const q = (a, p) => a.length ? a[Math.floor((a.length - 1) * p)] : 0;
  return {
    n: xs.length,
    x: [q(xs, 0.02), q(xs, 0.5), q(xs, 0.98)],
    y: [q(ys, 0.02), q(ys, 0.5), q(ys, 0.98)],
    z: [q(zs, 0.02), q(zs, 0.5), q(zs, 0.98)],
    span: Math.max(q(xs, 0.98) - q(xs, 0.02), q(ys, 0.98) - q(ys, 0.02), q(zs, 0.98) - q(zs, 0.02)),
  };
}

/**
 * Deterministic RANSAC ground-plane fit on opaque points within a core region.
 * Assumes rough up-axis is +Y (after optional --flip-y), finds dominant horizontal plane
 * in the lower portion of the scene, and returns unit normal (ny > 0) and offset d (n.p + d = 0).
 */
function fitGroundPlaneRansac(pos, alpha, count, { maxRadius = Infinity, yLoPct = 0.0, yHiPct = 0.55, threshold = 0.04, iterations = 600 } = {}) {
  const bounds = estimatePercentileBounds(pos, alpha, count, 0.35);
  const ySpan = bounds.y[2] - bounds.y[0];
  const yMin = bounds.y[0] + ySpan * yLoPct;
  const yMax = bounds.y[0] + ySpan * yHiPct;
  const cx = bounds.x[1], cz = bounds.z[1];
  const pts = [];
  const stride = Math.max(1, Math.ceil(count / 40000));
  for (let i = 0; i < count; i += stride) {
    if (alpha[i] < 0.45) continue;
    const p3 = i * 3;
    const x = pos[p3], y = pos[p3 + 1], z = pos[p3 + 2];
    if (y < yMin || y > yMax) continue;
    if (Number.isFinite(maxRadius) && Math.hypot(x - cx, z - cz) > maxRadius) continue;
    pts.push(x, y, z);
  }
  const nPts = pts.length / 3;
  if (nPts < 20) throw new Error(`Not enough floor candidate points for RANSAC (${nPts})`);

  const rng = createRng(0x504C414E);
  let bestCount = -1;
  let bestPlane = [0, 1, 0, -bounds.y[0]];
  for (let it = 0; it < iterations; it++) {
    const i0 = Math.floor(rng() * nPts) * 3;
    const i1 = Math.floor(rng() * nPts) * 3;
    const i2 = Math.floor(rng() * nPts) * 3;
    const ax = pts[i0], ay = pts[i0 + 1], az = pts[i0 + 2];
    const ux = pts[i1] - ax, uy = pts[i1 + 1] - ay, uz = pts[i1 + 2] - az;
    const vx = pts[i2] - ax, vy = pts[i2 + 1] - ay, vz = pts[i2 + 2] - az;
    let nx = uy * vz - uz * vy;
    let ny = uz * vx - ux * vz;
    let nz = ux * vy - uy * vx;
    const len = Math.hypot(nx, ny, nz);
    if (len < 1e-6) continue;
    nx /= len; ny /= len; nz /= len;
    if (ny < 0) { nx = -nx; ny = -ny; nz = -nz; }
    // Floor normal must be within ~35 deg of +Y
    if (ny < 0.80) continue;
    const d = -(nx * ax + ny * ay + nz * az);
    let inliers = 0;
    for (let k = 0; k < pts.length; k += 3) {
      const dist = Math.abs(nx * pts[k] + ny * pts[k + 1] + nz * pts[k + 2] + d);
      if (dist <= threshold) inliers++;
    }
    if (inliers > bestCount) {
      bestCount = inliers;
      bestPlane = [nx, ny, nz, d];
    }
  }

  // Refine plane normal via least-squares (mean + covariance smallest eigenvector via power iteration on inverse or direct normal equations)
  const [bnx, bny, bnz, bd] = bestPlane;
  let mx = 0, my = 0, mz = 0, mCount = 0;
  for (let k = 0; k < pts.length; k += 3) {
    if (Math.abs(bnx * pts[k] + bny * pts[k + 1] + bnz * pts[k + 2] + bd) <= threshold) {
      mx += pts[k]; my += pts[k + 1]; mz += pts[k + 2]; mCount++;
    }
  }
  if (mCount >= 10) {
    mx /= mCount; my /= mCount; mz /= mCount;
    // Fit y = a*x + b*z + c around centroid (stable since ny >= 0.80)
    let sxx = 0, sxz = 0, szz = 0, sxy = 0, szy = 0;
    for (let k = 0; k < pts.length; k += 3) {
      if (Math.abs(bnx * pts[k] + bny * pts[k + 1] + bnz * pts[k + 2] + bd) <= threshold) {
        const dx = pts[k] - mx, dy = pts[k + 1] - my, dz = pts[k + 2] - mz;
        sxx += dx * dx; sxz += dx * dz; szz += dz * dz;
        sxy += dx * dy; szy += dz * dy;
      }
    }
    const det = sxx * szz - sxz * sxz;
    if (Math.abs(det) > 1e-8) {
      const a = (szz * sxy - sxz * szy) / det;
      const b = (sxx * szy - sxz * sxy) / det;
      const len = Math.hypot(-a, 1, -b);
      const rnx = -a / len, rny = 1 / len, rnz = -b / len;
      const rd = -(rnx * mx + rny * my + rnz * mz);
      return { normal: [rnx, rny, rnz], d: rd, inliers: mCount, candidates: nPts };
    }
  }
  return { normal: [bnx, bny, bnz], d: bd, inliers: bestCount, candidates: nPts };
}

function applyRigidTransform(scene, R, scale, offset) {
  const { count, pos, logScale, quat, sh, shBands, shDim } = scene;
  const [r00, r01, r02, r10, r11, r12, r20, r21, r22] = R;
  const [rw, rx, ry, rz] = quatFromMat3(R);
  const [ox, oy, oz] = offset;
  const logS = Math.log(scale);

  for (let i = 0; i < count; i++) {
    const p3 = i * 3;
    const x = pos[p3], y = pos[p3 + 1], z = pos[p3 + 2];
    pos[p3]     = scale * (r00 * x + r01 * y + r02 * z) + ox;
    pos[p3 + 1] = scale * (r10 * x + r11 * y + r12 * z) + oy;
    pos[p3 + 2] = scale * (r20 * x + r21 * y + r22 * z) + oz;

    logScale[p3]     += logS;
    logScale[p3 + 1] += logS;
    logScale[p3 + 2] += logS;

    // Hamilton product q' = qR * q
    const p4 = i * 4;
    const qw = quat[p4], qx = quat[p4 + 1], qy = quat[p4 + 2], qz = quat[p4 + 3];
    const nw = rw * qw - rx * qx - ry * qy - rz * qz;
    const nx = rw * qx + rx * qw + ry * qz - rz * qy;
    const ny = rw * qy - rx * qz + ry * qw + rz * qx;
    const nz = rw * qz + rx * qy - ry * qx + rz * qw;
    const inv = 1 / (Math.hypot(nw, nx, ny, nz) || 1);
    quat[p4] = nw * inv; quat[p4 + 1] = nx * inv; quat[p4 + 2] = ny * inv; quat[p4 + 3] = nz * inv;

    // Rotate SH band 1 (l=1): dot(v, d) = -s2*x - s0*y + s1*z => v = [-s2, -s0, s1], v' = R*v
    if (shBands >= 1 && sh) {
      const sb = i * shDim;
      for (let ch = 0; ch < 3; ch++) {
        const s0 = sh[sb + 0 * 3 + ch];
        const s1 = sh[sb + 1 * 3 + ch];
        const s2 = sh[sb + 2 * 3 + ch];
        const vx = -s2, vy = -s0, vz = s1;
        const nvx = r00 * vx + r01 * vy + r02 * vz;
        const nvy = r10 * vx + r11 * vy + r12 * vz;
        const nvz = r20 * vx + r21 * vy + r22 * vz;
        sh[sb + 0 * 3 + ch] = -nvy;
        sh[sb + 1 * 3 + ch] = nvz;
        sh[sb + 2 * 3 + ch] = -nvx;
      }
    }
  }
}

function selectKthLargest(arr, n, k) {
  let left = 0, right = n - 1;
  while (left < right) {
    const mid = (left + right) >>> 1;
    if (arr[mid] > arr[left]) { const t = arr[left]; arr[left] = arr[mid]; arr[mid] = t; }
    if (arr[right] > arr[left]) { const t = arr[left]; arr[left] = arr[right]; arr[right] = t; }
    if (arr[mid] > arr[right]) { const t = arr[mid]; arr[mid] = arr[right]; arr[right] = t; }
    const pivot = arr[right];
    let i = left, j = right - 1;
    while (true) {
      while (i <= j && arr[i] > pivot) i++;
      while (j >= i && arr[j] < pivot) j--;
      if (i >= j) break;
      const t = arr[i]; arr[i] = arr[j]; arr[j] = t;
      i++; j--;
    }
    arr[right] = arr[i]; arr[i] = pivot;
    if (i === k) return arr[i];
    if (i < k) left = i + 1;
    else right = i - 1;
  }
  return arr[left];
}

function filterAndPrune(scene, opts) {
  const { count, pos, logScale, alpha } = scene;
  const minAlpha = opts.minAlpha ?? 0.02;
  const clearRadius = opts.clearRadius ?? 1.2;
  const clearYMin = opts.clearYMin ?? 0.05;
  const clearYMax = opts.clearYMax ?? 2.25;
  const clearCam = opts.clearCamera || null; // [x, y, z, r]
  const maxRadius = opts.maxRadius ?? Infinity;
  const minY = opts.minY ?? -Infinity;
  const maxY = opts.maxY ?? Infinity;
  const maxPoints = opts.maxPoints ?? 220000;
  const maxSplatScale = opts.maxSplatScale ?? 6.0;
  const maxNearScale = opts.maxNearScale ?? 0.45;
  const skyY = opts.skyY ?? Infinity;
  const maxSkyScale = opts.maxSkyScale ?? 0.28;
  const refEye = opts.refEye ?? [0, 1.45, 2.0];

  const scores = new Float32Array(count);
  let positive = 0;
  let clearedDancer = 0, clearedCamera = 0, clearedBounds = 0, clearedFloater = 0, clearedAlpha = 0;

  for (let i = 0; i < count; i++) {
    const a = alpha[i];
    if (!(a >= minAlpha)) { clearedAlpha++; continue; }
    const p3 = i * 3;
    const x = pos[p3], y = pos[p3 + 1], z = pos[p3 + 2];
    const rHoriz = Math.hypot(x, z);

    // Clear floating clutter inside dancer performance envelope while preserving floor (y <= clearYMin)
    if (clearRadius > 0 && rHoriz < clearRadius && y > clearYMin && y < clearYMax) {
      clearedDancer++;
      continue;
    }
    if (clearCam && Math.hypot(x - clearCam[0], y - clearCam[1], z - clearCam[2]) < clearCam[3]) {
      clearedCamera++;
      continue;
    }
    if (rHoriz > maxRadius || y < minY || y > maxY) {
      clearedBounds++;
      continue;
    }

    const sx = Math.exp(logScale[p3]);
    const sy = Math.exp(logScale[p3 + 1]);
    const sz = Math.exp(logScale[p3 + 2]);
    if (!Number.isFinite(sx + sy + sz)) { clearedFloater++; continue; }
    const sMax = Math.max(sx, sy, sz);
    const dist = Math.max(1.0, Math.hypot(x - refEye[0], y - refEye[1], z - refEye[2]));
    const angMax = sMax / dist;

    // Reject giant camera-blocking floaters and oversized semi-transparent veils
    if (angMax > 0.28 || (angMax > 0.12 && a < 0.45) || sMax > maxSplatScale) {
      clearedFloater++;
      continue;
    }
    // Reject blurry oversized splats near the viewer or floating in upper sky/canopy
    if (dist < 5.0 && sMax > maxNearScale) {
      clearedFloater++;
      continue;
    }
    if (y > skyY && (sMax > maxSkyScale || (sMax > maxSkyScale * 0.65 && a < 0.65))) {
      clearedFloater++;
      continue;
    }

    const area3 = (sx * sy + sy * sz + sz * sx) / 3;
    const rEff = area3 > 0 ? Math.sqrt(area3) : 0;
    const angEff = Math.min(rEff / dist, 0.055);
    // Boost foreground stage & floor detail (within 7m of dancer) so floor & nearby walls stay ultra-crisp
    const nearBoost = dist < 7.0 ? (1.0 + 0.35 * (1.0 - dist / 7.0)) : 1.0;
    const floorBoost = (y >= -0.15 && y <= 0.25 && rHoriz < 6.0) ? 1.25 : 1.0;
    const score = a * Math.sqrt(angEff) * nearBoost * floorBoost;
    if (score > 0 && Number.isFinite(score)) {
      scores[i] = score;
      positive++;
    }
  }

  let threshold = 0;
  let keepCount = positive;
  if (maxPoints > 0 && positive > maxPoints) {
    const posScores = new Float32Array(positive);
    let k = 0;
    for (let i = 0; i < count; i++) if (scores[i] > 0) posScores[k++] = scores[i];
    threshold = selectKthLargest(posScores, positive, maxPoints - 1);
    keepCount = maxPoints;
  }

  const keptIndices = new Uint32Array(keepCount);
  let out = 0;
  if (threshold > 0) {
    for (let i = 0; i < count && out < keepCount; i++) {
      if (scores[i] > threshold) keptIndices[out++] = i;
    }
    for (let i = 0; i < count && out < keepCount; i++) {
      if (scores[i] === threshold) keptIndices[out++] = i;
    }
  } else {
    for (let i = 0; i < count; i++) {
      if (scores[i] > 0) keptIndices[out++] = i;
    }
  }

  const finalCount = out;
  const posOut = new Float32Array(finalCount * 3);
  const logScaleOut = new Float32Array(finalCount * 3);
  const quatOut = new Float32Array(finalCount * 4);
  const rgbOut = new Float32Array(finalCount * 3);
  const alphaOut = new Float32Array(finalCount);
  const shOut = scene.sh ? new Float32Array(finalCount * scene.shDim) : null;

  for (let i = 0; i < finalCount; i++) {
    const src = keptIndices[i];
    const s3 = src * 3, d3 = i * 3;
    const s4 = src * 4, d4 = i * 4;
    posOut[d3] = pos[s3]; posOut[d3 + 1] = pos[s3 + 1]; posOut[d3 + 2] = pos[s3 + 2];
    logScaleOut[d3] = logScale[s3]; logScaleOut[d3 + 1] = logScale[s3 + 1]; logScaleOut[d3 + 2] = logScale[s3 + 2];
    quatOut[d4] = scene.quat[s4]; quatOut[d4 + 1] = scene.quat[s4 + 1]; quatOut[d4 + 2] = scene.quat[s4 + 2]; quatOut[d4 + 3] = scene.quat[s4 + 3];
    rgbOut[d3] = scene.rgb[s3]; rgbOut[d3 + 1] = scene.rgb[s3 + 1]; rgbOut[d3 + 2] = scene.rgb[s3 + 2];
    alphaOut[i] = alpha[src];
    if (shOut) {
      const ss = src * scene.shDim, ds = i * scene.shDim;
      for (let c = 0; c < scene.shDim; c++) shOut[ds + c] = scene.sh[ss + c];
    }
  }

  return {
    scene: {
      ...scene,
      count: finalCount,
      pos: posOut,
      logScale: logScaleOut,
      quat: quatOut,
      rgb: rgbOut,
      alpha: alphaOut,
      sh: shOut,
    },
    stats: {
      input: count,
      clearedAlpha,
      clearedDancer,
      clearedCamera,
      clearedBounds,
      clearedFloater,
      candidates: positive,
      kept: finalCount,
    },
  };
}

function part1By2(n) {
  n &= 0x3FF;
  n = (n | (n << 16)) & 0x030000FF;
  n = (n | (n << 8)) & 0x0300F00F;
  n = (n | (n << 4)) & 0x030C30C3;
  n = (n | (n << 2)) & 0x09249249;
  return n >>> 0;
}

function mortonOrder(pos, count) {
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let i = 0, p3 = 0; i < count; i++, p3 += 3) {
    const x = pos[p3], y = pos[p3 + 1], z = pos[p3 + 2];
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (y < minY) minY = y; if (y > maxY) maxY = y;
    if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
  }
  const invX = 1023 / Math.max(1e-8, maxX - minX);
  const invY = 1023 / Math.max(1e-8, maxY - minY);
  const invZ = 1023 / Math.max(1e-8, maxZ - minZ);

  const keys = new Uint32Array(count);
  const idxA = new Uint32Array(count);
  const idxB = new Uint32Array(count);
  const hist = new Uint32Array(1024);

  for (let i = 0, p3 = 0; i < count; i++, p3 += 3) {
    let gx = ((pos[p3] - minX) * invX) | 0;
    let gy = ((pos[p3 + 1] - minY) * invY) | 0;
    let gz = ((pos[p3 + 2] - minZ) * invZ) | 0;
    if (gx < 0) gx = 0; else if (gx > 1023) gx = 1023;
    if (gy < 0) gy = 0; else if (gy > 1023) gy = 1023;
    if (gz < 0) gz = 0; else if (gz > 1023) gz = 1023;
    keys[i] = (part1By2(gx) | (part1By2(gy) << 1) | (part1By2(gz) << 2)) >>> 0;
    idxA[i] = i;
  }

  let src = idxA, dst = idxB;
  for (let shift = 0; shift < 30; shift += 10) {
    hist.fill(0);
    for (let i = 0; i < count; i++) hist[(keys[src[i]] >>> shift) & 1023]++;
    let sum = 0;
    for (let b = 0; b < 1024; b++) { const c = hist[b]; hist[b] = sum; sum += c; }
    for (let i = 0; i < count; i++) {
      const id = src[i];
      dst[hist[(keys[id] >>> shift) & 1023]++] = id;
    }
    const tmp = src; src = dst; dst = tmp;
  }
  return src;
}

function packTo4dv1(scene, order) {
  const { count, pos, logScale, quat, rgb, alpha, sh, shBands, shDim, antialiased } = scene;
  if (count <= 0) throw new Error('Cannot pack 0 Gaussians');

  const chunkCount = Math.ceil(count / CHUNK_SIZE);
  const chunksBytes = chunkCount * CHUNK_FLOATS * 4;
  const packedBytes = count * 16;
  const shBytes = count * shDim;
  const totalBytes = 32 + chunksBytes + packedBytes + shBytes;

  const buf = Buffer.allocUnsafe(totalBytes);
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);

  view.setUint32(0, CHUNK4DV_MAGIC, true);
  view.setUint32(4, count, true);
  view.setUint32(8, chunkCount, true);
  view.setUint8(12, shBands);
  view.setUint8(13, antialiased ? 2 : 0);
  view.setUint8(14, CHUNK_FLOATS);
  view.setUint8(15, 0);
  view.setUint32(16, 0, true);
  view.setUint32(20, 0, true);
  view.setUint32(24, 0, true);
  view.setUint32(28, 0, true);

  let off = 32;
  const chunks = new Float32Array(buf.buffer, buf.byteOffset + off, chunkCount * CHUNK_FLOATS);
  off += chunksBytes;
  const packed = new Uint32Array(buf.buffer, buf.byteOffset + off, count * 4);
  off += packedBytes;
  const shOut = shDim > 0 ? new Uint8Array(buf.buffer, buf.byteOffset + off, shBytes) : null;

  for (let c = 0; c < chunkCount; c++) {
    const start = c * CHUNK_SIZE;
    const end = Math.min(count, start + CHUNK_SIZE);

    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    let minSx = Infinity, minSy = Infinity, minSz = Infinity;
    let maxSx = -Infinity, maxSy = -Infinity, maxSz = -Infinity;
    let minR = Infinity, minG = Infinity, minB = Infinity;
    let maxR = -Infinity, maxG = -Infinity, maxB = -Infinity;
    let minSh = Infinity, maxSh = -Infinity;

    for (let i = start; i < end; i++) {
      const k = order[i];
      const k3 = k * 3;
      const x = pos[k3], y = pos[k3 + 1], z = pos[k3 + 2];
      if (x < minX) minX = x; if (x > maxX) maxX = x;
      if (y < minY) minY = y; if (y > maxY) maxY = y;
      if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;

      const sx = logScale[k3], sy = logScale[k3 + 1], sz = logScale[k3 + 2];
      if (sx < minSx) minSx = sx; if (sx > maxSx) maxSx = sx;
      if (sy < minSy) minSy = sy; if (sy > maxSy) maxSy = sy;
      if (sz < minSz) minSz = sz; if (sz > maxSz) maxSz = sz;

      let r = rgb[k3], g = rgb[k3 + 1], b = rgb[k3 + 2];
      if (shBands === 0) {
        if (r < 0) r = 0; if (g < 0) g = 0; if (b < 0) b = 0;
      }
      if (r < minR) minR = r; if (r > maxR) maxR = r;
      if (g < minG) minG = g; if (g > maxG) maxG = g;
      if (b < minB) minB = b; if (b > maxB) maxB = b;

      if (shDim > 0) {
        const sb = k * shDim;
        for (let d = 0; d < shDim; d++) {
          const v = sh[sb + d];
          if (v < minSh) minSh = v;
          if (v > maxSh) maxSh = v;
        }
      }
    }

    if (!(maxX > minX)) maxX = minX + 1e-6;
    if (!(maxY > minY)) maxY = minY + 1e-6;
    if (!(maxZ > minZ)) maxZ = minZ + 1e-6;
    const loSx = Math.max(-14.0, minSx);
    const loSy = Math.max(-14.0, minSy);
    const loSz = Math.max(-14.0, minSz);
    const hiSx = Math.max(loSx + 1e-6, maxSx);
    const hiSy = Math.max(loSy + 1e-6, maxSy);
    const hiSz = Math.max(loSz + 1e-6, maxSz);
    if (!(maxR > minR)) maxR = minR + 1e-6;
    if (!(maxG > minG)) maxG = minG + 1e-6;
    if (!(maxB > minB)) maxB = minB + 1e-6;
    if (shDim > 0) {
      if (!(maxSh > minSh)) maxSh = minSh + 1e-6;
    } else {
      minSh = 0; maxSh = 0;
    }

    const cb = c * CHUNK_FLOATS;
    chunks[cb + 0] = minX; chunks[cb + 1] = minY; chunks[cb + 2] = minZ; chunks[cb + 3] = maxX;
    chunks[cb + 4] = maxY; chunks[cb + 5] = maxZ; chunks[cb + 6] = loSx; chunks[cb + 7] = loSy;
    chunks[cb + 8] = loSz; chunks[cb + 9] = hiSx; chunks[cb + 10] = hiSy; chunks[cb + 11] = hiSz;
    chunks[cb + 12] = minR; chunks[cb + 13] = minG; chunks[cb + 14] = minB; chunks[cb + 15] = maxR;
    chunks[cb + 16] = maxG; chunks[cb + 17] = maxB; chunks[cb + 18] = minSh; chunks[cb + 19] = maxSh;

    const invX = 2047 / (maxX - minX);
    const invY = 1023 / (maxY - minY);
    const invZ = 2047 / (maxZ - minZ);
    const invSx = 2047 / (hiSx - loSx);
    const invSy = 1023 / (hiSy - loSy);
    const invSz = 2047 / (hiSz - loSz);
    const invR = 255 / (maxR - minR);
    const invG = 255 / (maxG - minG);
    const invB = 255 / (maxB - minB);
    const invSh = shDim > 0 ? 255 / (maxSh - minSh) : 0;

    for (let i = start; i < end; i++) {
      const k = order[i];
      const k3 = k * 3;
      const k4 = k * 4;
      const p4 = i * 4;

      let px = Math.round((pos[k3] - minX) * invX);
      let py = Math.round((pos[k3 + 1] - minY) * invY);
      let pz = Math.round((pos[k3 + 2] - minZ) * invZ);
      if (px < 0) px = 0; else if (px > 2047) px = 2047;
      if (py < 0) py = 0; else if (py > 1023) py = 1023;
      if (pz < 0) pz = 0; else if (pz > 2047) pz = 2047;
      packed[p4] = ((px << 21) | (py << 11) | pz) >>> 0;

      let q0 = quat[k4], q1 = quat[k4 + 1], q2 = quat[k4 + 2], q3 = quat[k4 + 3];
      const a0 = Math.abs(q0), a1 = Math.abs(q1), a2 = Math.abs(q2), a3 = Math.abs(q3);
      let largest = 0, maxA = a0;
      if (a1 > maxA) { maxA = a1; largest = 1; }
      if (a2 > maxA) { maxA = a2; largest = 2; }
      if (a3 > maxA) { largest = 3; }
      const sign = (largest === 0 ? q0 : largest === 1 ? q1 : largest === 2 ? q2 : q3) < 0 ? -1 : 1;
      q0 *= sign; q1 *= sign; q2 *= sign; q3 *= sign;
      let s0, s1, s2;
      if (largest === 0) { s0 = q1; s1 = q2; s2 = q3; }
      else if (largest === 1) { s0 = q0; s1 = q2; s2 = q3; }
      else if (largest === 2) { s0 = q0; s1 = q1; s2 = q3; }
      else { s0 = q0; s1 = q1; s2 = q2; }
      let r0 = Math.round((s0 * INV_SQRT2 + 0.5) * 1023);
      let r1 = Math.round((s1 * INV_SQRT2 + 0.5) * 1023);
      let r2 = Math.round((s2 * INV_SQRT2 + 0.5) * 1023);
      if (r0 < 0) r0 = 0; else if (r0 > 1023) r0 = 1023;
      if (r1 < 0) r1 = 0; else if (r1 > 1023) r1 = 1023;
      if (r2 < 0) r2 = 0; else if (r2 > 1023) r2 = 1023;
      packed[p4 + 1] = ((largest << 30) | (r0 << 20) | (r1 << 10) | r2) >>> 0;

      let sx = Math.round((logScale[k3] - loSx) * invSx);
      let sy = Math.round((logScale[k3 + 1] - loSy) * invSy);
      let sz = Math.round((logScale[k3 + 2] - loSz) * invSz);
      if (sx < 0) sx = 0; else if (sx > 2047) sx = 2047;
      if (sy < 0) sy = 0; else if (sy > 1023) sy = 1023;
      if (sz < 0) sz = 0; else if (sz > 2047) sz = 2047;
      packed[p4 + 2] = ((sx << 21) | (sy << 11) | sz) >>> 0;

      let cr = rgb[k3], cg = rgb[k3 + 1], cbv = rgb[k3 + 2];
      if (shBands === 0) {
        if (cr < 0) cr = 0; if (cg < 0) cg = 0; if (cbv < 0) cbv = 0;
      }
      let qr = Math.round((cr - minR) * invR);
      let qg = Math.round((cg - minG) * invG);
      let qb = Math.round((cbv - minB) * invB);
      let qa = Math.round(alpha[k] * 255);
      if (qr < 0) qr = 0; else if (qr > 255) qr = 255;
      if (qg < 0) qg = 0; else if (qg > 255) qg = 255;
      if (qb < 0) qb = 0; else if (qb > 255) qb = 255;
      if (qa < 1) qa = 1; else if (qa > 255) qa = 255;
      packed[p4 + 3] = ((qr << 24) | (qg << 16) | (qb << 8) | qa) >>> 0;

      if (shDim > 0) {
        const sb = k * shDim;
        const db = i * shDim;
        for (let d = 0; d < shDim; d++) {
          let q = Math.round((sh[sb + d] - minSh) * invSh);
          if (q < 0) q = 0; else if (q > 255) q = 255;
          shOut[db + d] = q;
        }
      }
    }
  }
  return buf;
}

function parseCsvFloats(str, expectedLen, label) {
  const parts = str.split(',').map(Number);
  if (parts.length !== expectedLen || parts.some(v => !Number.isFinite(v))) {
    throw new Error(`Invalid ${label}: expected ${expectedLen} comma-separated numbers, got "${str}"`);
  }
  return parts;
}

function parseArgs(argv) {
  const opts = {
    input: null,
    output: null,
    inspect: false,
    flipY: false,
    autoLevel: false,
    plane: null,
    planeJson: null,
    scale: 1.0,
    yawDeg: 0,
    offset: [0, 0, 0],
    clearRadius: 1.2,
    clearYMin: 0.05,
    clearYMax: 2.25,
    clearCamera: null,
    maxRadius: Infinity,
    minY: -Infinity,
    maxY: Infinity,
    minAlpha: 0.02,
    maxPoints: 220000,
    maxSplatScale: 6.0,
    maxNearScale: 0.45,
    skyY: Infinity,
    maxSkyScale: 0.28,
    shBands: 1,
    ransacThresh: 0.04,
    ransacMaxRadius: Infinity,
    ransacYHiPct: 0.55,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--inspect') opts.inspect = true;
    else if (a === '--flip-y') opts.flipY = true;
    else if (a === '--auto-level') opts.autoLevel = true;
    else if (a === '--plane') opts.plane = parseCsvFloats(argv[++i], 4, '--plane');
    else if (a === '--plane-json') opts.planeJson = argv[++i];
    else if (a === '--scale') opts.scale = Number(argv[++i]);
    else if (a === '--yaw') opts.yawDeg = Number(argv[++i]);
    else if (a === '--offset') opts.offset = parseCsvFloats(argv[++i], 3, '--offset');
    else if (a === '--clear-radius') opts.clearRadius = Number(argv[++i]);
    else if (a === '--clear-y-min') opts.clearYMin = Number(argv[++i]);
    else if (a === '--clear-y-max') opts.clearYMax = Number(argv[++i]);
    else if (a === '--clear-camera') opts.clearCamera = parseCsvFloats(argv[++i], 4, '--clear-camera');
    else if (a === '--max-radius') opts.maxRadius = Number(argv[++i]);
    else if (a === '--min-y') opts.minY = Number(argv[++i]);
    else if (a === '--max-y') opts.maxY = Number(argv[++i]);
    else if (a === '--min-alpha') opts.minAlpha = Number(argv[++i]);
    else if (a === '--max-points') opts.maxPoints = Number(argv[++i]);
    else if (a === '--max-splat-scale') opts.maxSplatScale = Number(argv[++i]);
    else if (a === '--max-near-scale') opts.maxNearScale = Number(argv[++i]);
    else if (a === '--sky-y') opts.skyY = Number(argv[++i]);
    else if (a === '--max-sky-scale') opts.maxSkyScale = Number(argv[++i]);
    else if (a === '--sh-bands') opts.shBands = Number(argv[++i]);
    else if (a === '--ransac-thresh') opts.ransacThresh = Number(argv[++i]);
    else if (a === '--ransac-max-radius') opts.ransacMaxRadius = Number(argv[++i]);
    else if (a === '--ransac-y-hi') opts.ransacYHiPct = Number(argv[++i]);
    else if (a === '--out' || a === '-o') opts.output = argv[++i];
    else if (!a.startsWith('-') && !opts.input) opts.input = a;
    else if (!a.startsWith('-') && !opts.output) opts.output = a;
    else throw new Error(`Unknown option: ${a}`);
  }
  if (!opts.input) {
    throw new Error('Usage: node tools/converters/pack-static-3dgs-stage.cjs <input.ply|input.sog> [output.4dv] [options]');
  }
  if (!opts.inspect && !opts.output) {
    throw new Error('Output .4dv path required unless --inspect is set');
  }
  if (opts.output && opts.output.toLowerCase().endsWith('.gsseq')) {
    throw new Error('Use .4dv extension for static stages (package-ar.py forbids .gsseq inside ar/)');
  }
  return opts;
}

function resolveInputPly(inputPath) {
  const abs = path.resolve(inputPath);
  if (!abs.toLowerCase().endsWith('.sog')) return { plyPath: abs, cleanup: null };
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sog-stage-'));
  const outPly = path.join(tmpDir, 'decoded.ply');
  const sogToPly = path.join(__dirname, 'sog-to-ply.cjs');
  console.log(`[sog] Decoding ${abs} -> ${outPly}`);
  execFileSync(process.execPath, [sogToPly, abs, outPly], { stdio: 'inherit' });
  return {
    plyPath: outPly,
    cleanup: () => fs.rmSync(tmpDir, { recursive: true, force: true }),
  };
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const { plyPath, cleanup } = resolveInputPly(opts.input);
  try {
    const t0 = Date.now();
    const scene = loadPly(plyPath, opts.shBands);
    console.log(`[load] ${path.basename(opts.input)}: ${scene.count.toLocaleString()} valid / ${scene.srcCount.toLocaleString()} total, SH bands=${scene.shBands}, antialiased=${scene.antialiased} (${Date.now() - t0}ms)`);

    // 1. Base orientation (COLMAP flip-y if requested)
    let R = opts.flipY ? mat3RotX(Math.PI) : mat3Identity();
    let planeOffsetY = 0;

    if (opts.planeJson) {
      const pj = JSON.parse(fs.readFileSync(opts.planeJson, 'utf8'));
      opts.plane = [...pj.normal, pj.d];
    }

    if (opts.plane) {
      let [nx, ny, nz, d] = opts.plane;
      const len = Math.hypot(nx, ny, nz) || 1;
      nx /= len; ny /= len; nz /= len; d /= len;
      // Rotate plane normal into current frame (after optional flipY)
      const rnx = R[0] * nx + R[1] * ny + R[2] * nz;
      const rny = R[3] * nx + R[4] * ny + R[5] * nz;
      const rnz = R[6] * nx + R[7] * ny + R[8] * nz;
      R = mat3Mul(mat3AlignVecToPlusY(rnx, rny, rnz), R);
      // Plane n.p + d = 0 => y_after_R = n.p = -d => shift by +d to put floor at y=0
      planeOffsetY = d;
      console.log(`[plane] explicit normal=(${nx.toFixed(4)},${ny.toFixed(4)},${nz.toFixed(4)}) d=${d.toFixed(4)}`);
    } else if (opts.autoLevel || opts.inspect) {
      if (opts.flipY) {
        // Apply flipY first so RANSAC runs in rough +Y up space
        applyRigidTransform(scene, R, 1.0, [0, 0, 0]);
        R = mat3Identity();
      }
      const rawBounds = estimatePercentileBounds(scene.pos, scene.alpha, scene.count, 0.25);
      console.log(`[bounds:pre] x=[${rawBounds.x.map(v => v.toFixed(2))}] y=[${rawBounds.y.map(v => v.toFixed(2))}] z=[${rawBounds.z.map(v => v.toFixed(2))}] span=${rawBounds.span.toFixed(2)}`);
      const fit = fitGroundPlaneRansac(scene.pos, scene.alpha, scene.count, {
        threshold: opts.ransacThresh,
        maxRadius: opts.ransacMaxRadius,
        yHiPct: opts.ransacYHiPct,
      });
      console.log(`[ransac] normal=(${fit.normal.map(v => v.toFixed(5))}) d=${fit.d.toFixed(4)} inliers=${fit.inliers}/${fit.candidates}`);
      if (opts.autoLevel) {
        R = mat3Mul(mat3AlignVecToPlusY(fit.normal[0], fit.normal[1], fit.normal[2]), R);
        planeOffsetY = fit.d;
      }
    }

    if (opts.yawDeg) {
      R = mat3Mul(mat3RotY(opts.yawDeg * Math.PI / 180), R);
    }

    const finalOffset = [
      opts.offset[0],
      opts.scale * planeOffsetY + opts.offset[1],
      opts.offset[2],
    ];
    applyRigidTransform(scene, R, opts.scale, finalOffset);

    const postBounds = estimatePercentileBounds(scene.pos, scene.alpha, scene.count, 0.25);
    console.log(`[bounds:aligned] x=[${postBounds.x.map(v => v.toFixed(2))}] y=[${postBounds.y.map(v => v.toFixed(2))}] z=[${postBounds.z.map(v => v.toFixed(2))}] span=${postBounds.span.toFixed(2)}`);

    // Print height & center-clearing histogram in inspect mode
    if (opts.inspect) {
      const bins = new Int32Array(20);
      let nearFloorY = [];
      for (let i = 0; i < scene.count; i++) {
        if (scene.alpha[i] < 0.35) continue;
        const p3 = i * 3;
        const x = scene.pos[p3], y = scene.pos[p3 + 1], z = scene.pos[p3 + 2];
        const r = Math.hypot(x, z);
        if (r < 2.5 && y > -0.5 && y < 3.5) {
          const b = Math.max(0, Math.min(19, Math.floor((y + 0.5) / 0.2)));
          bins[b]++;
          if (y > -0.25 && y < 0.25) nearFloorY.push(y);
        }
      }
      nearFloorY.sort((a, b) => a - b);
      const floorMed = nearFloorY.length ? nearFloorY[nearFloorY.length >> 1] : NaN;
      console.log(`[inspect] r<2.5m median floor y=${floorMed.toFixed(4)} (n=${nearFloorY.length})`);
      console.log(`[inspect] height histogram [-0.5..3.5m step 0.2m]: ${Array.from(bins).join(',')}`);
      return;
    }

    const { scene: pruned, stats } = filterAndPrune(scene, opts);
    console.log(`[prune] ${stats.input.toLocaleString()} -> ${stats.kept.toLocaleString()} (alpha=${stats.clearedAlpha}, dancer=${stats.clearedDancer}, cam=${stats.clearedCamera}, bounds=${stats.clearedBounds}, floater=${stats.clearedFloater})`);

    const order = mortonOrder(pruned.pos, pruned.count);
    const buf = packTo4dv1(pruned, order);
    const outPath = path.resolve(opts.output);
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, buf);
    const sha256 = crypto.createHash('sha256').update(buf).digest('hex');
    console.log(`[packed] ${outPath}`);
    console.log(`[packed] splats=${pruned.count.toLocaleString()} chunks=${Math.ceil(pruned.count / CHUNK_SIZE)} shBands=${pruned.shBands} bytes=${buf.length.toLocaleString()} (${(buf.length / 1048576).toFixed(2)} MiB) sha256=${sha256}`);
  } finally {
    cleanup?.();
  }
}

if (require.main === module) {
  main();
}

module.exports = { loadPly, fitGroundPlaneRansac, applyRigidTransform, filterAndPrune, mortonOrder, packTo4dv1 };

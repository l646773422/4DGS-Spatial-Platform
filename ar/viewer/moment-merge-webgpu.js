/**
 * Pure-Browser WebGPU Compute 3DGS Mass-Preserved Moment-Matching Gaussian Merging Engine.
 *
 * Clean-Room WGSL implementation matching `ar/viewer/moment-merge-core.js`:
 *   - Stage 1: Conservative low-opacity, floater, and outlier pruning (15% cap preserving shadows).
 *   - Stage 2: Deterministic 30-bit Morton-sorted 3D spatial grid via GPU 4-bit radix sort
 *              (16-bin packed SIMD workgroup scan) + O(1) open-addressed cell table + full 3x3x3
 *              neighbor evaluation using diagonal-preconditioned log-det(Sigma/eps + I) in FP32
 *              (overflow/underflow-proof Runnalls KL upper bound) + colorWeight RGB/SH1 error.
 *   - Stage 3: Race-free deterministic 32-bit atomic local-minimum matching + normalized FP32
 *              symmetric 3x3 Jacobi eigendecomposition -> right-handed unit quaternion (det(R)=+1)
 *              + Beer-Lambert optical-area mass conservation + exact budget convergence.
 *   - v4 4DV1 Fast Path: GPU 4DV1 decode -> GPU merge -> GPU 30-bit Morton sort ->
 *              256-thread-per-chunk GPU 4DV1 pack (zero JS repack overhead).
 */

const MIN_VISIBLE_ALPHA = 1 / 255;
const MAX_ALPHA = 0.996;
const MIN_SCALE = 1e-6;
const INV_SQRT2 = Math.SQRT1_2;
const SQRT2 = Math.SQRT2;
const HALF_PI = Math.PI * 0.5;
const SH_DC = 0.28209479177387814;
const SH_BAND_COEFFS = [0, 3, 8, 15];
const SOG2_MAGIC = 0x32474F53;
const CHUNK4DV_MAGIC = 0x31564434;
const TEX_WIDTH = 1024;
const CELL_ROW = 18;
const CELL_LAYER = CELL_ROW * CELL_ROW;
const SPLAT_DELETED = 8;

function countDeletedFlags(deletedState, count) {
  if (!deletedState) return 0;
  const len = Math.min(count, deletedState.length);
  let del = 0;
  for (let i = 0; i < len; i++) {
    if (deletedState[i] & SPLAT_DELETED) del++;
  }
  return del;
}

const OPACITY_MODES = {
  'optical-area': 0,
  'linear-area': 1,
  'transmittance': 2,
  'damped-trans': 3,
  'weighted-avg': 4,
};

export const WEBGPU_MERGE_DEFAULTS = Object.freeze({
  stage1MinAlpha: 0.01,
  stage1MaxPruneFrac: 0.15,
  floaterScaleRatio: 0.14,
  floaterMaxAlpha: 0.35,
  hardScaleRatio: 0.30,
  outlierBoxMargin: 1.0,
  outlierMaxAlpha: 0.15,
  cellScaleFactor: 2.0,
  cellGrowthFactor: 1.5,
  maxCellChecks: 12,
  maxRoundMergeFrac: 0.40,
  maxRounds: 14,
  opacityMode: 'optical-area',
  opacityBoost: 0.20,
  geomWeight: 1.0,
  colorWeight: 12.0,
  shWeight: 2.0,
  massPower: 1.0,
  maxMergedScaleRatio: 0.06,
  klRegScaleRatio: 0.05,
});

const UNIFORM_STRIDE = 256;
const MAX_UNIFORM_SLOTS = 512;

// ---------------------------------------------------------------------------
// Shared WGSL Math Helpers & Compute Shaders
// ---------------------------------------------------------------------------

const WGSL_COMMON = /* wgsl */ `
const MIN_VISIBLE_ALPHA: f32 = 0.00392156862745098;
const MAX_ALPHA: f32 = 0.996;
const MIN_SCALE: f32 = 1e-6;
const MIN_VAR: f32 = 1e-12;
const INV_SQRT3: f32 = 0.5773502691896258;
const INV_SQRT2: f32 = 0.7071067811865476;
const EMPTY_U32: u32 = 0xFFFFFFFFu;

struct SortedSplat {
  posMass: vec4<f32>,
  rgbLogDet: vec4<f32>,
  covA: vec4<f32>,
  covBId: vec4<f32>,
};

fn floatToSortableU32(f: f32) -> u32 {
  let u = bitcast<u32>(f);
  let mask = select(0x80000000u, 0xFFFFFFFFu, (u & 0x80000000u) != 0u);
  return u ^ mask;
}

fn floatToSortableI32(f: f32) -> i32 {
  return bitcast<i32>(floatToSortableU32(f) ^ 0x80000000u);
}

fn sortableI32ToFloat(v: i32) -> f32 {
  let s = bitcast<u32>(v) ^ 0x80000000u;
  let mask = select(0xFFFFFFFFu, 0x80000000u, (s & 0x80000000u) != 0u);
  return bitcast<f32>(s ^ mask);
}

fn part1By2(n_in: u32) -> u32 {
  var n = n_in & 0x3FFu;
  n = (n | (n << 16u)) & 0x030000FFu;
  n = (n | (n << 8u))  & 0x0300F00Fu;
  n = (n | (n << 4u))  & 0x030C30C3u;
  n = (n | (n << 2u))  & 0x09249249u;
  return n;
}

fn morton30(ix: i32, iy: i32, iz: i32) -> u32 {
  let ux = u32(clamp(ix, 0, 1023));
  let uy = u32(clamp(iy, 0, 1023));
  let uz = u32(clamp(iz, 0, 1023));
  return part1By2(ux) | (part1By2(uy) << 1u) | (part1By2(uz) << 2u);
}

fn hashKey32(k_in: u32, mask: u32) -> u32 {
  var x = k_in;
  x = (x ^ (x >> 16u)) * 0x45d9f3bu;
  x = (x ^ (x >> 16u)) * 0x45d9f3bu;
  x = x ^ (x >> 16u);
  return x & mask;
}

fn projectedArea(sx: f32, sy: f32, sz: f32) -> f32 {
  let m = max(MIN_SCALE, max(sx, max(sy, sz)));
  let inv = 1.0 / m;
  let ux = sx * inv;
  let uy = sy * inv;
  let uz = sz * inv;
  let ux2 = ux * ux;
  let uy2 = uy * uy;
  let uz2 = uz * uz;
  return m * m * sqrt(max(0.0, ux2 * uy2 + uy2 * uz2 + uz2 * ux2)) * INV_SQRT3 + 1e-12;
}

fn opticalDepth(a: f32) -> f32 {
  let c = clamp(a, MIN_VISIBLE_ALPHA, MAX_ALPHA);
  return -log(1.0 - c);
}

fn computeMassWeight(alpha: f32, area: f32, opacityMode: u32) -> f32 {
  if (opacityMode == 0u) {
    return opticalDepth(alpha) * area;
  }
  return max(MIN_VISIBLE_ALPHA, alpha) * area;
}

fn computeMergedAlpha(
  a1: f32, area1: f32, a2: f32, area2: f32, areaNew: f32,
  w1: f32, w2: f32, opacityMode: u32, opacityBoost: f32
) -> f32 {
  var out: f32 = MIN_VISIBLE_ALPHA;
  if (opacityMode == 0u) {
    let tau1 = opticalDepth(a1);
    let tau2 = opticalDepth(a2);
    let tauNew = (tau1 * area1 + tau2 * area2) / max(1e-12, areaNew);
    out = 1.0 - exp(-clamp(tauNew, 0.0, 12.0));
  } else if (opacityMode == 1u) {
    out = (a1 * area1 + a2 * area2) / max(1e-12, areaNew);
  } else if (opacityMode == 2u) {
    out = 1.0 - (1.0 - min(MAX_ALPHA, a1)) * (1.0 - min(MAX_ALPHA, a2));
  } else if (opacityMode == 3u) {
    let avg = (w1 * a1 + w2 * a2) / max(1e-18, w1 + w2);
    let trans = 1.0 - (1.0 - min(MAX_ALPHA, a1)) * (1.0 - min(MAX_ALPHA, a2));
    let expand = areaNew / max(1e-12, area1 + area2);
    let overlapFactor = clamp(1.0 - expand, 0.0, 1.0);
    let b = clamp(opacityBoost, 0.0, 1.0) * (0.5 + 0.5 * overlapFactor);
    out = avg + b * (trans - avg);
  } else {
    out = (w1 * a1 + w2 * a2) / max(1e-18, w1 + w2);
  }
  return clamp(out, MIN_VISIBLE_ALPHA, MAX_ALPHA);
}

// Diagonal-preconditioned log-det(C_norm + I): exact in FP32 with zero overflow/underflow.
fn sym3x3LogDetUnit(c00: f32, c01: f32, c02: f32, c11: f32, c12: f32, c22: f32) -> f32 {
  let d00 = max(1.0, c00 + 1.0);
  let d11 = max(1.0, c11 + 1.0);
  let d22 = max(1.0, c22 + 1.0);
  let is0 = inverseSqrt(d00);
  let is1 = inverseSqrt(d11);
  let is2 = inverseSqrt(d22);
  let r01 = c01 * is0 * is1;
  let r02 = c02 * is0 * is2;
  let r12 = c12 * is1 * is2;
  let corrDet = 1.0 + 2.0 * r01 * r02 * r12 - r01 * r01 - r02 * r02 - r12 * r12;
  return log(d00) + log(d11) + log(d22) + log(max(1e-12, corrDet));
}

struct Cov6 {
  c00: f32, c01: f32, c02: f32,
  c11: f32, c12: f32, c22: f32,
};

fn quatScaleToCovNorm(q: vec4<f32>, s: vec3<f32>, invKlReg: f32) -> Cov6 {
  let qLen = length(q);
  let invLen = select(1.0, 1.0 / qLen, qLen > 0.0);
  let w = q.x * invLen; let x = q.y * invLen; let y = q.z * invLen; let z = q.w * invLen;
  let xx = x * x; let yy = y * y; let zz = z * z;
  let xy = x * y; let xz = x * z; let yz = y * z;
  let wx = w * x; let wy = w * y; let wz = w * z;

  let r00 = 1.0 - 2.0 * (yy + zz); let r10 = 2.0 * (xy + wz);       let r20 = 2.0 * (xz - wy);
  let r01 = 2.0 * (xy - wz);       let r11 = 1.0 - 2.0 * (xx + zz); let r21 = 2.0 * (yz + wx);
  let r02 = 2.0 * (xz + wy);       let r12 = 2.0 * (yz - wx);       let r22 = 1.0 - 2.0 * (xx + yy);

  let v0 = (s.x * s.x) * invKlReg;
  let v1 = (s.y * s.y) * invKlReg;
  let v2 = (s.z * s.z) * invKlReg;

  var out: Cov6;
  out.c00 = v0 * r00 * r00 + v1 * r01 * r01 + v2 * r02 * r02;
  out.c01 = v0 * r00 * r10 + v1 * r01 * r11 + v2 * r02 * r12;
  out.c02 = v0 * r00 * r20 + v1 * r01 * r21 + v2 * r02 * r22;
  out.c11 = v0 * r10 * r10 + v1 * r11 * r11 + v2 * r12 * r12;
  out.c12 = v0 * r10 * r20 + v1 * r11 * r21 + v2 * r12 * r22;
  out.c22 = v0 * r20 * r20 + v1 * r21 * r21 + v2 * r22 * r22;
  return out;
}

fn rotMatrixToQuat(
  r00: f32, r01: f32, r02: f32,
  r10: f32, r11: f32, r12: f32,
  r20: f32, r21: f32, r22: f32
) -> vec4<f32> {
  let tr = r00 + r11 + r22;
  var w: f32; var x: f32; var y: f32; var z: f32;
  if (tr > 0.0) {
    let s = 2.0 * sqrt(max(1e-12, tr + 1.0));
    w = 0.25 * s;
    x = (r21 - r12) / s;
    y = (r02 - r20) / s;
    z = (r10 - r01) / s;
  } else if (r00 > r11 && r00 > r22) {
    let s = 2.0 * sqrt(max(1e-12, 1.0 + r00 - r11 - r22));
    w = (r21 - r12) / s;
    x = 0.25 * s;
    y = (r01 + r10) / s;
    z = (r02 + r20) / s;
  } else if (r11 > r22) {
    let s = 2.0 * sqrt(max(1e-12, 1.0 + r11 - r00 - r22));
    w = (r02 - r20) / s;
    x = (r01 + r10) / s;
    y = 0.25 * s;
    z = (r12 + r21) / s;
  } else {
    let s = 2.0 * sqrt(max(1e-12, 1.0 + r22 - r00 - r11));
    w = (r10 - r01) / s;
    x = (r02 + r20) / s;
    y = (r12 + r21) / s;
    z = 0.25 * s;
  }
  let q = vec4<f32>(w, x, y, z);
  let len = length(q);
  if (!(len > 0.0)) {
    return vec4<f32>(1.0, 0.0, 0.0, 0.0);
  }
  let signW = select(1.0, -1.0, w < 0.0);
  return q * (signW / len);
}

struct EigenRes {
  scale: vec3<f32>,
  quat: vec4<f32>,
};

fn decomposeSym3x3Norm(
  m00: f32, m01: f32, m02: f32, m11: f32, m12: f32, m22: f32,
  klReg: f32, maxScale: f32
) -> EigenRes {
  let maxD = max(1e-20, max(abs(m00), max(abs(m11), abs(m22))));
  let invD = 1.0 / maxD;
  var a00 = m00 * invD; var a01 = m01 * invD; var a02 = m02 * invD;
  var a11 = m11 * invD; var a12 = m12 * invD; var a22 = m22 * invD;

  var v00 = 1.0; var v01 = 0.0; var v02 = 0.0;
  var v10 = 0.0; var v11 = 1.0; var v12 = 0.0;
  var v20 = 0.0; var v21 = 0.0; var v22 = 1.0;

  for (var iter = 0; iter < 15; iter++) {
    let f01 = abs(a01); let f02 = abs(a02); let f12 = abs(a12);
    let maxOff = max(f01, max(f02, f12));
    if (maxOff <= 1e-7) { break; }

    if (f01 >= f02 && f01 >= f12) {
      let theta = (a11 - a00) / (2.0 * a01);
      let t = select(-1.0, 1.0, theta >= 0.0) / (abs(theta) + sqrt(1.0 + theta * theta));
      let c = inverseSqrt(1.0 + t * t);
      let s = t * c;
      let tau = s / (1.0 + c);
      let h = t * a01;
      a00 -= h; a11 += h; a01 = 0.0;
      let n02 = a02 - s * (a12 + tau * a02);
      let n12 = a12 + s * (a02 - tau * a12);
      a02 = n02; a12 = n12;
      let nv00 = v00 - s * (v01 + tau * v00); let nv01 = v01 + s * (v00 - tau * v01);
      let nv10 = v10 - s * (v11 + tau * v10); let nv11 = v11 + s * (v10 - tau * v11);
      let nv20 = v20 - s * (v21 + tau * v20); let nv21 = v21 + s * (v20 - tau * v21);
      v00 = nv00; v01 = nv01; v10 = nv10; v11 = nv11; v20 = nv20; v21 = nv21;
    } else if (f02 >= f12) {
      let theta = (a22 - a00) / (2.0 * a02);
      let t = select(-1.0, 1.0, theta >= 0.0) / (abs(theta) + sqrt(1.0 + theta * theta));
      let c = inverseSqrt(1.0 + t * t);
      let s = t * c;
      let tau = s / (1.0 + c);
      let h = t * a02;
      a00 -= h; a22 += h; a02 = 0.0;
      let n01 = a01 - s * (a12 + tau * a01);
      let n12 = a12 + s * (a01 - tau * a12);
      a01 = n01; a12 = n12;
      let nv00 = v00 - s * (v02 + tau * v00); let nv02 = v02 + s * (v00 - tau * v02);
      let nv10 = v10 - s * (v12 + tau * v10); let nv12 = v12 + s * (v10 - tau * v12);
      let nv20 = v20 - s * (v22 + tau * v20); let nv22 = v22 + s * (v20 - tau * v22);
      v00 = nv00; v02 = nv02; v10 = nv10; v12 = nv12; v20 = nv20; v22 = nv22;
    } else {
      let theta = (a22 - a11) / (2.0 * a12);
      let t = select(-1.0, 1.0, theta >= 0.0) / (abs(theta) + sqrt(1.0 + theta * theta));
      let c = inverseSqrt(1.0 + t * t);
      let s = t * c;
      let tau = s / (1.0 + c);
      let h = t * a12;
      a11 -= h; a22 += h; a12 = 0.0;
      let n01 = a01 - s * (a02 + tau * a01);
      let n02 = a02 + s * (a01 - tau * a02);
      a01 = n01; a02 = n02;
      let nv01 = v01 - s * (v02 + tau * v01); let nv02 = v02 + s * (v01 - tau * v02);
      let nv11 = v11 - s * (v12 + tau * v11); let nv12 = v12 + s * (v11 - tau * v12);
      let nv21 = v21 - s * (v22 + tau * v21); let nv22 = v22 + s * (v21 - tau * v22);
      v01 = nv01; v02 = nv02; v11 = nv11; v12 = nv12; v21 = nv21; v22 = nv22;
    }
  }

  var l0 = a00; var l1 = a11; var l2 = a22;
  var c0 = vec3<f32>(v00, v10, v20);
  var c1 = vec3<f32>(v01, v11, v21);
  var c2 = vec3<f32>(v02, v12, v22);
  if (l0 < l1) { let tl = l0; l0 = l1; l1 = tl; let tc = c0; c0 = c1; c1 = tc; }
  if (l1 < l2) { let tl = l1; l1 = l2; l2 = tl; let tc = c1; c1 = c2; c2 = tc; }
  if (l0 < l1) { let tl = l0; l0 = l1; l1 = tl; let tc = c0; c0 = c1; c1 = tc; }

  let len0 = length(c0);
  c0 = select(vec3<f32>(1.0, 0.0, 0.0), c0 / len0, len0 > 1e-12);
  c1 = c1 - dot(c0, c1) * c0;
  let len1 = length(c1);
  if (len1 > 1e-6) {
    c1 = c1 / len1;
  } else {
    c1 = select(vec3<f32>(-c0.z, 0.0, c0.x), vec3<f32>(0.0, -c0.z, c0.y), abs(c0.x) < 0.9);
    let fl = length(c1);
    c1 = select(vec3<f32>(0.0, 1.0, 0.0), c1 / fl, fl > 1e-12);
  }
  c2 = cross(c0, c1);
  let len2 = length(c2);
  c2 = select(vec3<f32>(0.0, 0.0, 1.0), c2 / len2, len2 > 1e-12);

  let scaleMul = maxD * klReg;
  var sx = sqrt(max(MIN_VAR, max(0.0, l0) * scaleMul));
  var sy = sqrt(max(MIN_VAR, max(0.0, l1) * scaleMul));
  var sz = sqrt(max(MIN_VAR, max(0.0, l2) * scaleMul));
  if (maxScale > MIN_SCALE) {
    sx = min(sx, maxScale);
    sy = min(sy, maxScale);
    sz = min(sz, maxScale);
  }

  var res: EigenRes;
  res.scale = vec3<f32>(sx, sy, sz);
  res.quat = rotMatrixToQuat(c0.x, c1.x, c2.x, c0.y, c1.y, c2.y, c0.z, c1.z, c2.z);
  return res;
}

fn isFiniteF32(v: f32) -> bool {
  return (bitcast<u32>(v) & 0x7F800000u) != 0x7F800000u;
}

fn getLane4(v: vec4<u32>, idx: u32) -> u32 {
  if (idx == 0u) { return v.x; }
  if (idx == 1u) { return v.y; }
  if (idx == 2u) { return v.z; }
  return v.w;
}

fn setLane4(idx: u32, val: u32) -> vec4<u32> {
  if (idx == 0u) { return vec4<u32>(val, 0u, 0u, 0u); }
  if (idx == 1u) { return vec4<u32>(0u, val, 0u, 0u); }
  if (idx == 2u) { return vec4<u32>(0u, 0u, val, 0u); }
  return vec4<u32>(0u, 0u, 0u, val);
}
`;

// --- Shader Modules ---

const WGSL_DECODE_4DV1 = WGSL_COMMON + /* wgsl */ `
struct UDecode4dv1 {
  count: u32,
  shDim: u32,
  _p0: u32,
  _p1: u32,
};
@group(0) @binding(0) var<uniform> u: UDecode4dv1;
@group(0) @binding(1) var<storage, read> chunks: array<f32>;
@group(0) @binding(2) var<storage, read> packed: array<vec4<u32>>;
@group(0) @binding(3) var<storage, read> rawShU32: array<u32>;
@group(0) @binding(4) var<storage, read_write> inGeom: array<vec4<f32>>;
@group(0) @binding(5) var<storage, read_write> inColorQuat: array<vec4<f32>>;
@group(0) @binding(6) var<storage, read_write> inShN: array<f32>;
@group(0) @binding(7) var<storage, read_write> counters: array<atomic<u32>>;

@compute @workgroup_size(256)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let i = gid.x;
  if (i >= u.count) { return; }
  let c = (i >> 8u) * 20u;
  let p = packed[i];

  let pw = p.x;
  let px = chunks[c + 0u] + (chunks[c + 3u] - chunks[c + 0u]) * (f32(pw >> 21u) * (1.0 / 2047.0));
  let py = chunks[c + 1u] + (chunks[c + 4u] - chunks[c + 1u]) * (f32((pw >> 11u) & 1023u) * (1.0 / 1023.0));
  let pz = chunks[c + 2u] + (chunks[c + 5u] - chunks[c + 2u]) * (f32(pw & 2047u) * (1.0 / 2047.0));

  let sw = p.z;
  let ls0 = chunks[c + 6u] + (chunks[c + 9u]  - chunks[c + 6u]) * (f32(sw >> 21u) * (1.0 / 2047.0));
  let ls1 = chunks[c + 7u] + (chunks[c + 10u] - chunks[c + 7u]) * (f32((sw >> 11u) & 1023u) * (1.0 / 1023.0));
  let ls2 = chunks[c + 8u] + (chunks[c + 11u] - chunks[c + 8u]) * (f32(sw & 2047u) * (1.0 / 2047.0));
  let sx = exp(ls0); let sy = exp(ls1); let sz = exp(ls2);

  let rw = p.y;
  let kMax = rw >> 30u;
  let q0 = (f32((rw >> 20u) & 1023u) * (1.0 / 1023.0) - 0.5) * (2.0 * INV_SQRT2);
  let q1 = (f32((rw >> 10u) & 1023u) * (1.0 / 1023.0) - 0.5) * (2.0 * INV_SQRT2);
  let q2 = (f32(rw & 1023u) * (1.0 / 1023.0) - 0.5) * (2.0 * INV_SQRT2);
  let m = sqrt(max(0.0, 1.0 - (q0 * q0 + q1 * q1 + q2 * q2)));
  var quat: vec4<f32>;
  if (kMax == 0u)      { quat = vec4<f32>(m, q0, q1, q2); }
  else if (kMax == 1u) { quat = vec4<f32>(q0, m, q1, q2); }
  else if (kMax == 2u) { quat = vec4<f32>(q0, q1, m, q2); }
  else                 { quat = vec4<f32>(q0, q1, q2, m); }

  let cw = p.w;
  let cr = chunks[c + 12u] + (chunks[c + 15u] - chunks[c + 12u]) * (f32(cw >> 24u) * (1.0 / 255.0));
  let cg = chunks[c + 13u] + (chunks[c + 16u] - chunks[c + 13u]) * (f32((cw >> 16u) & 255u) * (1.0 / 255.0));
  let cb = chunks[c + 14u] + (chunks[c + 17u] - chunks[c + 14u]) * (f32((cw >> 8u) & 255u) * (1.0 / 255.0));
  let a = f32(cw & 255u) * (1.0 / 255.0);

  inGeom[i * 2u + 0u] = vec4<f32>(px, py, pz, a);
  inGeom[i * 2u + 1u] = vec4<f32>(sx, sy, sz, 0.0);
  inColorQuat[i * 2u + 0u] = quat;
  inColorQuat[i * 2u + 1u] = vec4<f32>(cr, cg, cb, 0.0);

  if (a >= MIN_VISIBLE_ALPHA) {
    atomicAdd(&counters[0], 1u);
  }

  if (u.shDim > 0u) {
    let shLo = chunks[c + 18u];
    let shSc = (chunks[c + 19u] - shLo) * (1.0 / 255.0);
    let base = i * u.shDim;
    for (var d = 0u; d < u.shDim; d++) {
      let byteIdx = base + d;
      let word = rawShU32[byteIdx >> 2u];
      let b = (word >> ((byteIdx & 3u) * 8u)) & 255u;
      inShN[byteIdx] = shLo + f32(b) * shSc;
    }
  }
}
`;

const WGSL_STAGE1 = WGSL_COMMON + /* wgsl */ `
struct UStage1 {
  count: u32,
  _p0: u32,
  _p1: u32,
  _p2: u32,
  floaterMaxScale: f32,
  hardMaxScale: f32,
  floaterMaxAlpha: f32,
  outlierMaxAlpha: f32,
  stage1MinAlpha: f32,
  outLoX: f32,
  outHiX: f32,
  outLoY: f32,
  outHiY: f32,
  outLoZ: f32,
  outHiZ: f32,
  _p3: f32,
};
@group(0) @binding(0) var<uniform> u: UStage1;
@group(0) @binding(1) var<storage, read> inGeom: array<vec4<f32>>;
@group(0) @binding(2) var<storage, read> inColorQuat: array<vec4<f32>>;
@group(0) @binding(3) var<storage, read_write> keepMask: array<u32>;
@group(0) @binding(4) var<storage, read_write> lowAlphaKeys: array<u32>;
@group(0) @binding(5) var<storage, read_write> lowAlphaIdx: array<u32>;
@group(0) @binding(6) var<storage, read_write> counters: array<atomic<u32>>;

@compute @workgroup_size(256)
fn stage1Classify(@builtin(global_invocation_id) gid: vec3<u32>) {
  let i = gid.x;
  if (i >= u.count) { return; }
  let pa = inGeom[i * 2u + 0u];
  let sc = inGeom[i * 2u + 1u];
  let q  = inColorQuat[i * 2u + 0u];
  let rgb = inColorQuat[i * 2u + 1u];
  let x = pa.x; let y = pa.y; let z = pa.z; let a = pa.w;
  let sx = sc.x; let sy = sc.y; let sz = sc.z;
  let qLen = length(q);
  let sumCheck = x + y + z + sx + sy + sz + rgb.x + rgb.y + rgb.z + a;
  if (!(a >= MIN_VISIBLE_ALPHA) || !(qLen > 0.0) || !isFiniteF32(sumCheck)) {
    keepMask[i] = 0u;
    atomicAdd(&counters[0], 1u);
    return;
  }
  let sMax = max(sx, max(sy, sz));
  if (sMax > u.hardMaxScale || (sMax > u.floaterMaxScale && a < u.floaterMaxAlpha)) {
    keepMask[i] = 0u;
    atomicAdd(&counters[1], 1u);
    return;
  }
  if (a < u.outlierMaxAlpha && (x < u.outLoX || x > u.outHiX || y < u.outLoY || y > u.outHiY || z < u.outLoZ || z > u.outHiZ)) {
    keepMask[i] = 0u;
    atomicAdd(&counters[2], 1u);
    return;
  }
  keepMask[i] = 1u;
  atomicAdd(&counters[3], 1u);
  if (a < u.stage1MinAlpha) {
    let slot = atomicAdd(&counters[4], 1u);
    lowAlphaKeys[slot] = floatToSortableU32(a);
    lowAlphaIdx[slot] = i;
  }
}

struct UCut {
  n: u32,
  mode: u32,
  _p0: u32,
  _p1: u32,
};
@group(0) @binding(0) var<uniform> uc: UCut;
@group(0) @binding(1) var<storage, read> cutIdx: array<u32>;
@group(0) @binding(2) var<storage, read_write> maskBuf: array<u32>;

@compute @workgroup_size(256)
fn clearOrSetMask(@builtin(global_invocation_id) gid: vec3<u32>) {
  let k = gid.x;
  if (k >= uc.n) { return; }
  if (uc.mode == 0u) {
    maskBuf[cutIdx[k]] = 0u;
  } else {
    maskBuf[k] = 1u;
  }
}
`;

const WGSL_SCAN_AND_RADIX = WGSL_COMMON + /* wgsl */ `
struct UScan {
  n: u32,
  _p0: u32,
  _p1: u32,
  _p2: u32,
};
@group(0) @binding(0) var<uniform> us: UScan;
@group(0) @binding(1) var<storage, read_write> scanData: array<u32>;
@group(0) @binding(2) var<storage, read_write> blockSums: array<u32>;

var<workgroup> scanBufA: array<u32, 256>;
var<workgroup> scanBufB: array<u32, 256>;

@compute @workgroup_size(256)
fn scanBlocks(@builtin(local_invocation_id) lid: vec3<u32>, @builtin(workgroup_id) wid: vec3<u32>) {
  let tid = lid.x;
  let wgId = wid.x;
  let gid = wgId * 256u + tid;
  let x = select(0u, scanData[gid], gid < us.n);
  scanBufA[tid] = x;
  workgroupBarrier();

  var v = scanBufA[tid]; if (tid >= 1u)   { v += scanBufA[tid - 1u]; }   scanBufB[tid] = v; workgroupBarrier();
  v = scanBufB[tid];     if (tid >= 2u)   { v += scanBufB[tid - 2u]; }   scanBufA[tid] = v; workgroupBarrier();
  v = scanBufA[tid];     if (tid >= 4u)   { v += scanBufA[tid - 4u]; }   scanBufB[tid] = v; workgroupBarrier();
  v = scanBufB[tid];     if (tid >= 8u)   { v += scanBufB[tid - 8u]; }   scanBufA[tid] = v; workgroupBarrier();
  v = scanBufA[tid];     if (tid >= 16u)  { v += scanBufA[tid - 16u]; }  scanBufB[tid] = v; workgroupBarrier();
  v = scanBufB[tid];     if (tid >= 32u)  { v += scanBufB[tid - 32u]; }  scanBufA[tid] = v; workgroupBarrier();
  v = scanBufA[tid];     if (tid >= 64u)  { v += scanBufA[tid - 64u]; }  scanBufB[tid] = v; workgroupBarrier();
  v = scanBufB[tid];     if (tid >= 128u) { v += scanBufB[tid - 128u]; } scanBufA[tid] = v; workgroupBarrier();

  if (gid < us.n) {
    scanData[gid] = scanBufA[tid] - x;
  }
  if (tid == 255u) {
    blockSums[wgId] = scanBufA[255u];
  }
}

@compute @workgroup_size(256)
fn addBlockOffsets(@builtin(local_invocation_id) lid: vec3<u32>, @builtin(workgroup_id) wid: vec3<u32>) {
  let gid = wid.x * 256u + lid.x;
  if (gid >= us.n) { return; }
  scanData[gid] += blockSums[wid.x];
}

struct URadix {
  n: u32,
  shift: u32,
  numBlocks: u32,
  _p0: u32,
};
@group(0) @binding(0) var<uniform> ur: URadix;
@group(0) @binding(1) var<storage, read> keysIn: array<u32>;
@group(0) @binding(2) var<storage, read> valsIn: array<u32>;
@group(0) @binding(3) var<storage, read_write> globalHist: array<u32>;
@group(0) @binding(4) var<storage, read_write> keysOut: array<u32>;
@group(0) @binding(5) var<storage, read_write> valsOut: array<u32>;

var<workgroup> localHist: array<atomic<u32>, 16>;

@compute @workgroup_size(128)
fn radixHist(@builtin(local_invocation_id) lid: vec3<u32>, @builtin(workgroup_id) wid: vec3<u32>) {
  let tid = lid.x;
  let wgId = wid.x;
  if (tid < 16u) {
    atomicStore(&localHist[tid], 0u);
  }
  workgroupBarrier();
  let gid = wgId * 128u + tid;
  if (gid < ur.n) {
    let digit = (keysIn[gid] >> ur.shift) & 15u;
    atomicAdd(&localHist[digit], 1u);
  }
  workgroupBarrier();
  if (tid < 16u) {
    globalHist[tid * ur.numBlocks + wgId] = atomicLoad(&localHist[tid]);
  }
}

var<workgroup> rScanA: array<vec4<u32>, 128>;
var<workgroup> rScanB: array<vec4<u32>, 128>;

@compute @workgroup_size(128)
fn radixScatter(@builtin(local_invocation_id) lid: vec3<u32>, @builtin(workgroup_id) wid: vec3<u32>) {
  let tid = lid.x;
  let wgId = wid.x;
  let gid = wgId * 128u + tid;
  let valid = gid < ur.n;
  var key: u32 = 0u;
  var val: u32 = 0u;
  var digit: u32 = 0u;
  var init = vec4<u32>(0u);
  if (valid) {
    key = keysIn[gid];
    val = valsIn[gid];
    digit = (key >> ur.shift) & 15u;
    let w = digit >> 2u;
    let sh = (digit & 3u) * 8u;
    init = setLane4(w, 1u << sh);
  }
  rScanA[tid] = init;
  workgroupBarrier();

  var v = rScanA[tid]; if (tid >= 1u)  { v += rScanA[tid - 1u]; }  rScanB[tid] = v; workgroupBarrier();
  v = rScanB[tid];     if (tid >= 2u)  { v += rScanB[tid - 2u]; }  rScanA[tid] = v; workgroupBarrier();
  v = rScanA[tid];     if (tid >= 4u)  { v += rScanA[tid - 4u]; }  rScanB[tid] = v; workgroupBarrier();
  v = rScanB[tid];     if (tid >= 8u)  { v += rScanB[tid - 8u]; }  rScanA[tid] = v; workgroupBarrier();
  v = rScanA[tid];     if (tid >= 16u) { v += rScanA[tid - 16u]; } rScanB[tid] = v; workgroupBarrier();
  v = rScanB[tid];     if (tid >= 32u) { v += rScanB[tid - 32u]; } rScanA[tid] = v; workgroupBarrier();
  v = rScanA[tid];     if (tid >= 64u) { v += rScanA[tid - 64u]; } rScanB[tid] = v; workgroupBarrier();

  if (valid) {
    let w = digit >> 2u;
    let sh = (digit & 3u) * 8u;
    let incl = (getLane4(rScanB[tid], w) >> sh) & 0xFFu;
    let localRank = incl - 1u;
    let dst = globalHist[digit * ur.numBlocks + wgId] + localRank;
    keysOut[dst] = key;
    valsOut[dst] = val;
  }
}
`;

const WGSL_COMPACT_AND_INIT = WGSL_COMMON + /* wgsl */ `
struct UCompact {
  n: u32,
  mode: u32,
  _p0: u32,
  _p1: u32,
};
@group(0) @binding(0) var<uniform> uc: UCompact;
@group(0) @binding(1) var<storage, read> inIds: array<u32>;
@group(0) @binding(2) var<storage, read> flagSrc: array<u32>;
@group(0) @binding(3) var<storage, read_write> prefixBuf: array<u32>;
@group(0) @binding(4) var<storage, read_write> outIds: array<u32>;

@compute @workgroup_size(256)
fn gatherFlags(@builtin(global_invocation_id) gid: vec3<u32>) {
  let k = gid.x;
  if (k >= uc.n) { return; }
  if (uc.mode == 0u) {
    prefixBuf[k] = flagSrc[k];
  } else {
    prefixBuf[k] = flagSrc[inIds[k]];
  }
}

@compute @workgroup_size(256)
fn scatterFlagged(@builtin(global_invocation_id) gid: vec3<u32>) {
  let k = gid.x;
  if (k >= uc.n) { return; }
  let flag = select(flagSrc[inIds[k]], flagSrc[k], uc.mode == 0u);
  if (flag != 0u) {
    let dst = prefixBuf[k];
    outIds[dst] = select(inIds[k], k, uc.mode == 0u);
  }
}

struct UInit {
  n: u32,
  opacityMode: u32,
  invKlReg: f32,
  _p0: u32,
};
@group(0) @binding(0) var<uniform> ui: UInit;
@group(0) @binding(1) var<storage, read> survivorSrcIdx: array<u32>;
@group(0) @binding(2) var<storage, read> inGeom: array<vec4<f32>>;
@group(0) @binding(3) var<storage, read> inColorQuat: array<vec4<f32>>;
@group(0) @binding(4) var<storage, read_write> gGeom: array<vec4<f32>>;
@group(0) @binding(5) var<storage, read_write> gColorQuat: array<vec4<f32>>;
@group(0) @binding(6) var<storage, read_write> gCovNorm: array<vec4<f32>>;
@group(0) @binding(7) var<storage, read_write> gAlive: array<u32>;

@compute @workgroup_size(256)
fn initWorking(@builtin(global_invocation_id) gid: vec3<u32>) {
  let dst = gid.x;
  if (dst >= ui.n) { return; }
  let src = survivorSrcIdx[dst];
  let pa = inGeom[src * 2u + 0u];
  let sc = inGeom[src * 2u + 1u];
  let qIn = inColorQuat[src * 2u + 0u];
  let rgb = inColorQuat[src * 2u + 1u];

  let sx = max(MIN_SCALE, sc.x);
  let sy = max(MIN_SCALE, sc.y);
  let sz = max(MIN_SCALE, sc.z);
  let a = clamp(pa.w, MIN_VISIBLE_ALPHA, MAX_ALPHA);
  let qLen = length(qIn);
  let q = select(vec4<f32>(1.0, 0.0, 0.0, 0.0), qIn / qLen, qLen > 0.0);

  let area = projectedArea(sx, sy, sz);
  let mass = computeMassWeight(a, area, ui.opacityMode);
  let cov = quatScaleToCovNorm(q, vec3<f32>(sx, sy, sz), ui.invKlReg);
  let ld = sym3x3LogDetUnit(cov.c00, cov.c01, cov.c02, cov.c11, cov.c12, cov.c22);

  gGeom[dst * 2u + 0u] = vec4<f32>(pa.x, pa.y, pa.z, a);
  gGeom[dst * 2u + 1u] = vec4<f32>(sx, sy, sz, mass);
  gColorQuat[dst * 2u + 0u] = q;
  gColorQuat[dst * 2u + 1u] = vec4<f32>(rgb.x, rgb.y, rgb.z, area);
  gCovNorm[dst * 2u + 0u] = vec4<f32>(cov.c00, cov.c01, cov.c02, cov.c11);
  gCovNorm[dst * 2u + 1u] = vec4<f32>(cov.c12, cov.c22, ld, 0.0);
  gAlive[dst] = 1u;
}

struct UInitIds {
  n: u32,
  shDim: u32,
  hasLabels: u32,
  _p0: u32,
};
@group(0) @binding(0) var<uniform> uid: UInitIds;
@group(0) @binding(1) var<storage, read> srcIdx: array<u32>;
@group(0) @binding(2) var<storage, read> inShN: array<f32>;
@group(0) @binding(3) var<storage, read> inShLabels: array<u32>;
@group(0) @binding(4) var<storage, read_write> activeIds: array<u32>;
@group(0) @binding(5) var<storage, read_write> wShN: array<f32>;
@group(0) @binding(6) var<storage, read_write> wShLabels: array<u32>;

@compute @workgroup_size(256)
fn initIdsAndSh(@builtin(global_invocation_id) gid: vec3<u32>) {
  let dst = gid.x;
  if (dst >= uid.n) { return; }
  activeIds[dst] = dst;
  let src = srcIdx[dst];
  if (uid.shDim > 0u) {
    let sb = src * uid.shDim;
    let db = dst * uid.shDim;
    for (var d = 0u; d < uid.shDim; d++) {
      wShN[db + d] = inShN[sb + d];
    }
  }
  if (uid.hasLabels != 0u) {
    wShLabels[dst] = inShLabels[src];
  }
}
`;

const WGSL_SPATIAL_AND_KNN = WGSL_COMMON + /* wgsl */ `
struct UAabb {
  activeCount: u32,
  invH: f32,
  tableMask: u32,
  _p0: u32,
};
@group(0) @binding(0) var<uniform> ua: UAabb;
@group(0) @binding(1) var<storage, read> activeIds: array<u32>;
@group(0) @binding(2) var<storage, read> gGeom: array<vec4<f32>>;
@group(0) @binding(3) var<storage, read_write> aabbInt: array<atomic<i32>>;
@group(0) @binding(4) var<storage, read_write> cellKeys: array<u32>;
@group(0) @binding(5) var<storage, read_write> cellVals: array<u32>;

var<workgroup> wgMinX: array<f32, 256>;
var<workgroup> wgMinY: array<f32, 256>;
var<workgroup> wgMinZ: array<f32, 256>;
var<workgroup> wgMaxX: array<f32, 256>;
var<workgroup> wgMaxY: array<f32, 256>;
var<workgroup> wgMaxZ: array<f32, 256>;

@compute @workgroup_size(256)
fn computeAabb(@builtin(local_invocation_id) lid: vec3<u32>, @builtin(workgroup_id) wid: vec3<u32>) {
  let tid = lid.x;
  let k = wid.x * 256u + tid;
  var lx = 1e30; var ly = 1e30; var lz = 1e30;
  var hx = -1e30; var hy = -1e30; var hz = -1e30;
  if (k < ua.activeCount) {
    let id = activeIds[k];
    let p = gGeom[id * 2u + 0u];
    lx = p.x; hx = p.x;
    ly = p.y; hy = p.y;
    lz = p.z; hz = p.z;
  }
  wgMinX[tid] = lx; wgMinY[tid] = ly; wgMinZ[tid] = lz;
  wgMaxX[tid] = hx; wgMaxY[tid] = hy; wgMaxZ[tid] = hz;
  workgroupBarrier();
  for (var s = 128u; s > 0u; s >>= 1u) {
    if (tid < s) {
      wgMinX[tid] = min(wgMinX[tid], wgMinX[tid + s]);
      wgMinY[tid] = min(wgMinY[tid], wgMinY[tid + s]);
      wgMinZ[tid] = min(wgMinZ[tid], wgMinZ[tid + s]);
      wgMaxX[tid] = max(wgMaxX[tid], wgMaxX[tid + s]);
      wgMaxY[tid] = max(wgMaxY[tid], wgMaxY[tid + s]);
      wgMaxZ[tid] = max(wgMaxZ[tid], wgMaxZ[tid + s]);
    }
    workgroupBarrier();
  }
  if (tid == 0u) {
    atomicMin(&aabbInt[0], floatToSortableI32(wgMinX[0]));
    atomicMin(&aabbInt[1], floatToSortableI32(wgMinY[0]));
    atomicMin(&aabbInt[2], floatToSortableI32(wgMinZ[0]));
    atomicMax(&aabbInt[3], floatToSortableI32(wgMaxX[0]));
    atomicMax(&aabbInt[4], floatToSortableI32(wgMaxY[0]));
    atomicMax(&aabbInt[5], floatToSortableI32(wgMaxZ[0]));
  }
}

@compute @workgroup_size(256)
fn computeCellKeys(@builtin(global_invocation_id) gid: vec3<u32>) {
  let k = gid.x;
  if (k >= ua.activeCount) { return; }
  let id = activeIds[k];
  let p = gGeom[id * 2u + 0u];
  let minX = sortableI32ToFloat(atomicLoad(&aabbInt[0]));
  let minY = sortableI32ToFloat(atomicLoad(&aabbInt[1]));
  let minZ = sortableI32ToFloat(atomicLoad(&aabbInt[2]));
  let ix = i32(floor((p.x - minX) * ua.invH));
  let iy = i32(floor((p.y - minY) * ua.invH));
  let iz = i32(floor((p.z - minZ) * ua.invH));
  cellKeys[k] = morton30(ix, iy, iz);
  cellVals[k] = id;
}

@compute @workgroup_size(256)
fn computeMorton30Aabb(@builtin(global_invocation_id) gid: vec3<u32>) {
  let k = gid.x;
  if (k >= ua.activeCount) { return; }
  let id = activeIds[k];
  let p = gGeom[id * 2u + 0u];
  let minX = sortableI32ToFloat(atomicLoad(&aabbInt[0]));
  let minY = sortableI32ToFloat(atomicLoad(&aabbInt[1]));
  let minZ = sortableI32ToFloat(atomicLoad(&aabbInt[2]));
  let maxX = sortableI32ToFloat(atomicLoad(&aabbInt[3]));
  let maxY = sortableI32ToFloat(atomicLoad(&aabbInt[4]));
  let maxZ = sortableI32ToFloat(atomicLoad(&aabbInt[5]));
  let invX = 1023.0 / max(1e-8, maxX - minX);
  let invY = 1023.0 / max(1e-8, maxY - minY);
  let invZ = 1023.0 / max(1e-8, maxZ - minZ);
  let gx = clamp(i32((p.x - minX) * invX), 0, 1023);
  let gy = clamp(i32((p.y - minY) * invY), 0, 1023);
  let gz = clamp(i32((p.z - minZ) * invZ), 0, 1023);
  cellKeys[k] = morton30(gx, gy, gz);
  cellVals[k] = id;
}

struct UTable {
  activeCount: u32,
  tableSize: u32,
  tableMask: u32,
  _p0: u32,
};
@group(0) @binding(0) var<uniform> ut: UTable;
@group(0) @binding(1) var<storage, read> sortedKeys: array<u32>;
@group(0) @binding(2) var<storage, read_write> tableKeys: array<atomic<u32>>;
@group(0) @binding(3) var<storage, read_write> tableRange: array<vec2<u32>>;

@compute @workgroup_size(256)
fn clearTable(@builtin(global_invocation_id) gid: vec3<u32>) {
  let slot = gid.x;
  if (slot >= ut.tableSize) { return; }
  atomicStore(&tableKeys[slot], EMPTY_U32);
}

@compute @workgroup_size(256)
fn buildTableA(@builtin(global_invocation_id) gid: vec3<u32>) {
  let k = gid.x;
  if (k >= ut.activeCount) { return; }
  let key = sortedKeys[k];
  if (k == 0u || sortedKeys[k - 1u] != key) {
    var slot = hashKey32(key, ut.tableMask);
    for (var probe = 0u; probe < 1024u; probe++) {
      let res = atomicCompareExchangeWeak(&tableKeys[slot], EMPTY_U32, key);
      if (res.exchanged || res.old_value == key) {
        tableRange[slot].x = k;
        break;
      }
      slot = (slot + 1u) & ut.tableMask;
    }
  }
}

@compute @workgroup_size(256)
fn buildTableB(@builtin(global_invocation_id) gid: vec3<u32>) {
  let k = gid.x;
  if (k >= ut.activeCount) { return; }
  let key = sortedKeys[k];
  if (k + 1u == ut.activeCount || sortedKeys[k + 1u] != key) {
    var slot = hashKey32(key, ut.tableMask);
    for (var probe = 0u; probe < 1024u; probe++) {
      let tk = atomicLoad(&tableKeys[slot]);
      if (tk == key) {
        tableRange[slot].y = k + 1u;
        break;
      }
      if (tk == EMPTY_U32) { break; }
      slot = (slot + 1u) & ut.tableMask;
    }
  }
}

struct UGather {
  activeCount: u32,
  _p0: u32,
  _p1: u32,
  _p2: u32,
};
@group(0) @binding(0) var<uniform> ug: UGather;
@group(0) @binding(1) var<storage, read> sortedIds: array<u32>;
@group(0) @binding(2) var<storage, read> gGeomG: array<vec4<f32>>;
@group(0) @binding(3) var<storage, read> gColorQuatG: array<vec4<f32>>;
@group(0) @binding(4) var<storage, read> gCovNormG: array<vec4<f32>>;
@group(0) @binding(5) var<storage, read_write> sortedSplats: array<SortedSplat>;

@compute @workgroup_size(256)
fn gatherSorted(@builtin(global_invocation_id) gid: vec3<u32>) {
  let k = gid.x;
  if (k >= ug.activeCount) { return; }
  let id = sortedIds[k];
  let pa = gGeomG[id * 2u + 0u];
  let sm = gGeomG[id * 2u + 1u];
  let ra = gColorQuatG[id * 2u + 1u];
  let ca = gCovNormG[id * 2u + 0u];
  let cb = gCovNormG[id * 2u + 1u];
  var s: SortedSplat;
  s.posMass = vec4<f32>(pa.x, pa.y, pa.z, sm.w);
  s.rgbLogDet = vec4<f32>(ra.x, ra.y, ra.z, cb.z);
  s.covA = ca;
  s.covBId = vec4<f32>(cb.x, cb.y, bitcast<f32>(id), 0.0);
  sortedSplats[k] = s;
}

struct UKnn {
  activeCount: u32,
  tableMask: u32,
  shDim: u32,
  maxChecks: u32,
  invH: f32,
  maxDistSq: f32,
  invKlReg: f32,
  traceLimitNorm: f32,
  gWeight: f32,
  cWeight: f32,
  sWeight: f32,
  massPower: f32,
  relaxScaleGuard: u32,
  _p0: u32,
  _p1: u32,
  _p2: u32,
};
@group(0) @binding(0) var<uniform> uk: UKnn;
@group(0) @binding(1) var<storage, read> aabbR: array<i32>;
@group(0) @binding(2) var<storage, read> tKeysR: array<u32>;
@group(0) @binding(3) var<storage, read> tRangeR: array<vec2<u32>>;
@group(0) @binding(4) var<storage, read> splats: array<SortedSplat>;
@group(0) @binding(5) var<storage, read> wShN: array<f32>;
@group(0) @binding(6) var<storage, read_write> candEdges: array<vec4<u32>>;

fn lookupRange(key: u32, mask: u32) -> vec2<u32> {
  var slot = hashKey32(key, mask);
  for (var probe = 0u; probe < 1024u; probe++) {
    let tk = tKeysR[slot];
    if (tk == key) { return tRangeR[slot]; }
    if (tk == EMPTY_U32) { return vec2<u32>(0u, 0u); }
    slot = (slot + 1u) & mask;
  }
  return vec2<u32>(0u, 0u);
}

@compute @workgroup_size(128)
fn findBestNeighbor(@builtin(global_invocation_id) gid: vec3<u32>) {
  let k = gid.x;
  if (k >= uk.activeCount) { return; }

  let sI = splats[k];
  let i = bitcast<u32>(sI.covBId.z);
  let xi = sI.posMass.x; let yi = sI.posMass.y; let zi = sI.posMass.z; let wi = sI.posMass.w;
  let ri = sI.rgbLogDet.x; let gi = sI.rgbLogDet.y; let bi = sI.rgbLogDet.z; let ldI = sI.rgbLogDet.w;
  let c00i = sI.covA.x; let c01i = sI.covA.y; let c02i = sI.covA.z; let c11i = sI.covA.w;
  let c12i = sI.covBId.x; let c22i = sI.covBId.y;

  let minX = sortableI32ToFloat(aabbR[0]);
  let minY = sortableI32ToFloat(aabbR[1]);
  let minZ = sortableI32ToFloat(aabbR[2]);
  let ix = clamp(i32(floor((xi - minX) * uk.invH)), 0, 1023);
  let iy = clamp(i32(floor((yi - minY) * uk.invH)), 0, 1023);
  let iz = clamp(i32(floor((zi - minZ) * uk.invH)), 0, 1023);

  var bestJ: u32 = EMPTY_U32;
  var bestCost: f32 = 1e38;
  let shCheck = min(uk.shDim, 9u);
  let shScale = select(0.0, (uk.sWeight / max(1e-6, uk.cWeight)) / f32(max(1u, shCheck)), uk.sWeight > 0.0 && uk.shDim > 0u);
  let relax = uk.relaxScaleGuard != 0u;
  let maxChecks = uk.maxChecks;

  for (var dz = -1; dz <= 1; dz++) {
    let nz = iz + dz;
    if (nz < 0 || nz > 1023) { continue; }
    for (var dy = -1; dy <= 1; dy++) {
      let ny = iy + dy;
      if (ny < 0 || ny > 1023) { continue; }
      for (var dx = -1; dx <= 1; dx++) {
        let nx = ix + dx;
        if (nx < 0 || nx > 1023) { continue; }
        let nKey = morton30(nx, ny, nz);
        let rng = lookupRange(nKey, uk.tableMask);
        var start = rng.x;
        let end = rng.y;
        if (end <= start) { continue; }
        let len = end - start;

        var stride = 1u;
        var offset = 0u;
        if (dx == 0 && dy == 0 && dz == 0) {
          let half = maxChecks >> 1u;
          var winStart = select(start, k - half, k > start + half);
          if (winStart + maxChecks + 1u > end) {
            winStart = select(start, end - maxChecks - 1u, end > start + maxChecks + 1u);
          }
          start = winStart;
        } else if (len > maxChecks) {
          stride = max(1u, len / maxChecks);
          offset = k % stride;
        }

        var checks = 0u;
        for (var m = start + offset; m < end && checks < maxChecks; m += stride) {
          if (m == k) { continue; }
          checks++;
          let sJ = splats[m];
          let ddx = xi - sJ.posMass.x;
          let ddy = yi - sJ.posMass.y;
          let ddz = zi - sJ.posMass.z;
          let distSq = ddx * ddx + ddy * ddy + ddz * ddz;
          if (distSq > uk.maxDistSq) { continue; }

          let wj = sJ.posMass.w;
          let wSum = wi + wj;
          let invW = 1.0 / max(1e-30, wSum);
          let fi = wi * invW;
          let fj = wj * invW;
          let fifj = fi * fj;
          let fifjNorm = fifj * uk.invKlReg;

          let m00 = fi * c00i + fj * sJ.covA.x   + fifjNorm * ddx * ddx;
          let m01 = fi * c01i + fj * sJ.covA.y   + fifjNorm * ddx * ddy;
          let m02 = fi * c02i + fj * sJ.covA.z   + fifjNorm * ddx * ddz;
          let m11 = fi * c11i + fj * sJ.covA.w   + fifjNorm * ddy * ddy;
          let m12 = fi * c12i + fj * sJ.covBId.x + fifjNorm * ddy * ddz;
          let m22 = fi * c22i + fj * sJ.covBId.y + fifjNorm * ddz * ddz;

          if (!relax && (m00 + m11 + m22) > uk.traceLimitNorm) { continue; }

          let ldM = sym3x3LogDetUnit(m00, m01, m02, m11, m12, m22);
          let dGeom = max(0.0, 0.5 * (ldM - (fi * ldI + fj * sJ.rgbLogDet.w)));

          let dr = ri - sJ.rgbLogDet.x;
          let dg = gi - sJ.rgbLogDet.y;
          let db = bi - sJ.rgbLogDet.z;
          var dColor = fifj * (dr * dr + dg * dg + db * db);

          let j = bitcast<u32>(sJ.covBId.z);
          if (shScale > 0.0) {
            let siBase = i * uk.shDim;
            let sjBase = j * uk.shDim;
            var shSq = 0.0;
            for (var d = 0u; d < shCheck; d++) {
              let ds = wShN[siBase + d] - wShN[sjBase + d];
              shSq += ds * ds;
            }
            dColor += shScale * fifj * shSq;
          }

          let massFactor = select(pow(max(1e-30, wSum), uk.massPower), wSum, uk.massPower == 1.0);
          let cost = max(0.0, massFactor * (uk.gWeight * dGeom + uk.cWeight * dColor));
          if (cost < bestCost || (cost == bestCost && j < bestJ)) {
            bestCost = cost;
            bestJ = j;
          }
        }
      }
    }
  }

  if (bestJ != EMPTY_U32) {
    let a = min(i, bestJ);
    let b = max(i, bestJ);
    candEdges[k] = vec4<u32>(a, b, bitcast<u32>(bestCost), 1u);
  } else {
    candEdges[k] = vec4<u32>(i, EMPTY_U32, 0x7F7FFFFFu, 0u);
  }
}
`;

const WGSL_MATCH_AND_MERGE = WGSL_COMMON + /* wgsl */ `
struct UMatch {
  activeCount: u32,
  _p0: u32,
  _p1: u32,
  _p2: u32,
};
@group(0) @binding(0) var<uniform> um: UMatch;
@group(0) @binding(1) var<storage, read> activeIds: array<u32>;
@group(0) @binding(2) var<storage, read> candEdges: array<vec4<u32>>;
@group(0) @binding(3) var<storage, read_write> matched: array<u32>;
@group(0) @binding(4) var<storage, read_write> nodeMinCost: array<atomic<u32>>;
@group(0) @binding(5) var<storage, read_write> nodeMinEdge: array<atomic<u32>>;

@compute @workgroup_size(256)
fn resetMatched(@builtin(global_invocation_id) gid: vec3<u32>) {
  let k = gid.x;
  if (k >= um.activeCount) { return; }
  matched[activeIds[k]] = 0u;
}

@compute @workgroup_size(256)
fn resetNodeBest(@builtin(global_invocation_id) gid: vec3<u32>) {
  let k = gid.x;
  if (k >= um.activeCount) { return; }
  let id = activeIds[k];
  atomicStore(&nodeMinCost[id], EMPTY_U32);
  atomicStore(&nodeMinEdge[id], EMPTY_U32);
}

@compute @workgroup_size(256)
fn proposeMinCost(@builtin(global_invocation_id) gid: vec3<u32>) {
  let k = gid.x;
  if (k >= um.activeCount) { return; }
  let e = candEdges[k];
  if (e.w == 0u) { return; }
  let a = e.x; let b = e.y;
  if (matched[a] != 0u || matched[b] != 0u) { return; }
  atomicMin(&nodeMinCost[a], e.z);
  atomicMin(&nodeMinCost[b], e.z);
}

@compute @workgroup_size(256)
fn proposeMinEdge(@builtin(global_invocation_id) gid: vec3<u32>) {
  let k = gid.x;
  if (k >= um.activeCount) { return; }
  let e = candEdges[k];
  if (e.w == 0u) { return; }
  let a = e.x; let b = e.y;
  if (matched[a] != 0u || matched[b] != 0u) { return; }
  if (atomicLoad(&nodeMinCost[a]) == e.z) { atomicMin(&nodeMinEdge[a], k); }
  if (atomicLoad(&nodeMinCost[b]) == e.z) { atomicMin(&nodeMinEdge[b], k); }
}

@group(0) @binding(0) var<uniform> ua2: UMatch;
@group(0) @binding(1) var<storage, read> candEdgesA: array<vec4<u32>>;
@group(0) @binding(2) var<storage, read> nodeMinEdgeA: array<u32>;
@group(0) @binding(3) var<storage, read_write> matchedA: array<u32>;
@group(0) @binding(4) var<storage, read_write> accPairs: array<vec2<u32>>;
@group(0) @binding(5) var<storage, read_write> accCostBits: array<u32>;
@group(0) @binding(6) var<storage, read_write> accIdx: array<u32>;
@group(0) @binding(7) var<storage, read_write> numAccepted: array<atomic<u32>>;

@compute @workgroup_size(256)
fn acceptMinEdge(@builtin(global_invocation_id) gid: vec3<u32>) {
  let k = gid.x;
  if (k >= ua2.activeCount) { return; }
  let e = candEdgesA[k];
  if (e.w == 0u) { return; }
  let a = e.x; let b = e.y;
  if (matchedA[a] != 0u || matchedA[b] != 0u) { return; }
  if (nodeMinEdgeA[a] == k && nodeMinEdgeA[b] == k) {
    matchedA[a] = 1u;
    matchedA[b] = 1u;
    let pos = atomicAdd(&numAccepted[0], 1u);
    accPairs[pos] = vec2<u32>(a, b);
    accCostBits[pos] = e.z;
    accIdx[pos] = pos;
  }
}

struct UMerge {
  mergeCount: u32,
  useOrder: u32,
  opacityMode: u32,
  saveWeights: u32,
  opacityBoost: f32,
  maxScale: f32,
  klReg: f32,
  invKlReg: f32,
};
@group(0) @binding(0) var<uniform> ug: UMerge;
@group(0) @binding(1) var<storage, read> orderBuf: array<u32>;
@group(0) @binding(2) var<storage, read> accPairsM: array<vec2<u32>>;
@group(0) @binding(3) var<storage, read_write> gGeom: array<vec4<f32>>;
@group(0) @binding(4) var<storage, read_write> gColorQuat: array<vec4<f32>>;
@group(0) @binding(5) var<storage, read_write> gCovNorm: array<vec4<f32>>;
@group(0) @binding(6) var<storage, read_write> gAlive: array<u32>;
@group(0) @binding(7) var<storage, read_write> pairWeights: array<vec2<f32>>;

@compute @workgroup_size(128)
fn mergePairs(@builtin(global_invocation_id) gid: vec3<u32>) {
  let p = gid.x;
  if (p >= ug.mergeCount) { return; }
  let idx = select(p, orderBuf[p], ug.useOrder != 0u);
  let pair = accPairsM[idx];
  let a = pair.x;
  let b = pair.y;

  let paA = gGeom[a * 2u + 0u]; let smA = gGeom[a * 2u + 1u];
  let paB = gGeom[b * 2u + 0u]; let smB = gGeom[b * 2u + 1u];
  let wa = smA.w; let wb = smB.w;
  let wSum = wa + wb;
  let invW = 1.0 / max(1e-30, wSum);
  let fa = wa * invW;
  let fb = wb * invW;
  let fafb = fa * fb;
  let fafbNorm = fafb * ug.invKlReg;

  if (ug.saveWeights != 0u) {
    pairWeights[p] = vec2<f32>(fa, fb);
  }

  let posNew = fa * paA.xyz + fb * paB.xyz;
  let d = paA.xyz - paB.xyz;

  let covA0 = gCovNorm[a * 2u + 0u]; let covA1 = gCovNorm[a * 2u + 1u];
  let covB0 = gCovNorm[b * 2u + 0u]; let covB1 = gCovNorm[b * 2u + 1u];

  let m00 = fa * covA0.x + fb * covB0.x + fafbNorm * d.x * d.x;
  let m01 = fa * covA0.y + fb * covB0.y + fafbNorm * d.x * d.y;
  let m02 = fa * covA0.z + fb * covB0.z + fafbNorm * d.x * d.z;
  let m11 = fa * covA0.w + fb * covB0.w + fafbNorm * d.y * d.y;
  let m12 = fa * covA1.x + fb * covB1.x + fafbNorm * d.y * d.z;
  let m22 = fa * covA1.y + fb * covB1.y + fafbNorm * d.z * d.z;

  let eig = decomposeSym3x3Norm(m00, m01, m02, m11, m12, m22, ug.klReg, ug.maxScale);
  let rc = quatScaleToCovNorm(eig.quat, eig.scale, ug.invKlReg);
  let ld = sym3x3LogDetUnit(rc.c00, rc.c01, rc.c02, rc.c11, rc.c12, rc.c22);

  let raA = gColorQuat[a * 2u + 1u];
  let raB = gColorQuat[b * 2u + 1u];
  let rgbNew = fa * raA.xyz + fb * raB.xyz;

  let areaNew = projectedArea(eig.scale.x, eig.scale.y, eig.scale.z);
  let alphaNew = computeMergedAlpha(paA.w, raA.w, paB.w, raB.w, areaNew, wa, wb, ug.opacityMode, ug.opacityBoost);
  let massNew = computeMassWeight(alphaNew, areaNew, ug.opacityMode);

  gGeom[a * 2u + 0u] = vec4<f32>(posNew, alphaNew);
  gGeom[a * 2u + 1u] = vec4<f32>(eig.scale, massNew);
  gColorQuat[a * 2u + 0u] = eig.quat;
  gColorQuat[a * 2u + 1u] = vec4<f32>(rgbNew, areaNew);
  gCovNorm[a * 2u + 0u] = vec4<f32>(rc.c00, rc.c01, rc.c02, rc.c11);
  gCovNorm[a * 2u + 1u] = vec4<f32>(rc.c12, rc.c22, ld, 0.0);
  gAlive[b] = 0u;
}

struct UMergeSh {
  mergeCount: u32,
  useOrder: u32,
  shDim: u32,
  hasLabels: u32,
};
@group(0) @binding(0) var<uniform> ush: UMergeSh;
@group(0) @binding(1) var<storage, read> orderSh: array<u32>;
@group(0) @binding(2) var<storage, read> accPairsSh: array<vec2<u32>>;
@group(0) @binding(3) var<storage, read> pairWeightsSh: array<vec2<f32>>;
@group(0) @binding(4) var<storage, read_write> wShN: array<f32>;
@group(0) @binding(5) var<storage, read_write> wShLabels: array<u32>;

@compute @workgroup_size(128)
fn mergePairsSh(@builtin(global_invocation_id) gid: vec3<u32>) {
  let p = gid.x;
  if (p >= ush.mergeCount) { return; }
  let idx = select(p, orderSh[p], ush.useOrder != 0u);
  let pair = accPairsSh[idx];
  let a = pair.x; let b = pair.y;
  let w = pairWeightsSh[p];
  let fa = w.x; let fb = w.y;
  if (ush.shDim > 0u) {
    let sa = a * ush.shDim;
    let sb = b * ush.shDim;
    for (var d = 0u; d < ush.shDim; d++) {
      wShN[sa + d] = fa * wShN[sa + d] + fb * wShN[sb + d];
    }
  }
  if (ush.hasLabels != 0u && fb > fa) {
    wShLabels[a] = wShLabels[b];
  }
}

struct UMassKey {
  activeCount: u32,
  _p0: u32,
  _p1: u32,
  _p2: u32,
};
@group(0) @binding(0) var<uniform> umk: UMassKey;
@group(0) @binding(1) var<storage, read> actIdsM: array<u32>;
@group(0) @binding(2) var<storage, read> gGeomM: array<vec4<f32>>;
@group(0) @binding(3) var<storage, read_write> massKeys: array<u32>;
@group(0) @binding(4) var<storage, read_write> massVals: array<u32>;

@compute @workgroup_size(256)
fn gatherMassKeys(@builtin(global_invocation_id) gid: vec3<u32>) {
  let k = gid.x;
  if (k >= umk.activeCount) { return; }
  let id = actIdsM[k];
  massKeys[k] = floatToSortableU32(gGeomM[id * 2u + 1u].w);
  massVals[k] = id;
}
`;

const WGSL_PACK_OUTPUT = WGSL_COMMON + /* wgsl */ `
struct UPack4dv1 {
  count: u32,
  shBands: u32,
  shDim: u32,
  _p0: u32,
};
@group(0) @binding(0) var<uniform> up4: UPack4dv1;
@group(0) @binding(1) var<storage, read> orderedIds: array<u32>;
@group(0) @binding(2) var<storage, read> gGeom: array<vec4<f32>>;
@group(0) @binding(3) var<storage, read> gColorQuat: array<vec4<f32>>;
@group(0) @binding(4) var<storage, read> wShN: array<f32>;
@group(0) @binding(5) var<storage, read_write> chunksOut: array<f32>;
@group(0) @binding(6) var<storage, read_write> packedOut: array<vec4<u32>>;
@group(0) @binding(7) var<storage, read_write> shOutU32: array<u32>;

var<workgroup> rMin: array<f32, 256>;
var<workgroup> rMax: array<f32, 256>;
var<workgroup> sChunk: array<f32, 20>;

fn reduceMinMax(tid: u32, valid: bool, v: f32, loSlot: u32, hiSlot: u32) {
  rMin[tid] = select(1e30, v, valid);
  rMax[tid] = select(-1e30, v, valid);
  workgroupBarrier();
  for (var s = 128u; s > 0u; s >>= 1u) {
    if (tid < s) {
      rMin[tid] = min(rMin[tid], rMin[tid + s]);
      rMax[tid] = max(rMax[tid], rMax[tid + s]);
    }
    workgroupBarrier();
  }
  if (tid == 0u) {
    sChunk[loSlot] = rMin[0];
    sChunk[hiSlot] = rMax[0];
  }
  workgroupBarrier();
}

@compute @workgroup_size(256)
fn pack4dv1Chunks(@builtin(local_invocation_id) lid: vec3<u32>, @builtin(workgroup_id) wid: vec3<u32>) {
  let c = wid.x;
  let tid = lid.x;
  let i = c * 256u + tid;
  let valid = i < up4.count;

  var px = 0.0; var py = 0.0; var pz = 0.0;
  var lsx = -14.0; var lsy = -14.0; var lsz = -14.0;
  var cr = 0.0; var cg = 0.0; var cb = 0.0;
  var a = MIN_VISIBLE_ALPHA;
  var q = vec4<f32>(1.0, 0.0, 0.0, 0.0);
  var shMinT = 1e30; var shMaxT = -1e30;
  var id = 0u;

  if (valid) {
    id = orderedIds[i];
    let pa = gGeom[id * 2u + 0u];
    let sm = gGeom[id * 2u + 1u];
    q = gColorQuat[id * 2u + 0u];
    let ra = gColorQuat[id * 2u + 1u];
    px = pa.x; py = pa.y; pz = pa.z; a = pa.w;
    lsx = log(max(MIN_SCALE, sm.x));
    lsy = log(max(MIN_SCALE, sm.y));
    lsz = log(max(MIN_SCALE, sm.z));
    cr = ra.x; cg = ra.y; cb = ra.z;
    if (up4.shBands == 0u) {
      cr = max(0.0, cr); cg = max(0.0, cg); cb = max(0.0, cb);
    }
    if (up4.shDim > 0u) {
      let sb = id * up4.shDim;
      for (var d = 0u; d < up4.shDim; d++) {
        let sv = wShN[sb + d];
        shMinT = min(shMinT, sv);
        shMaxT = max(shMaxT, sv);
      }
    }
  }

  reduceMinMax(tid, valid, px, 0u, 3u);
  reduceMinMax(tid, valid, py, 1u, 4u);
  reduceMinMax(tid, valid, pz, 2u, 5u);
  reduceMinMax(tid, valid, lsx, 6u, 9u);
  reduceMinMax(tid, valid, lsy, 7u, 10u);
  reduceMinMax(tid, valid, lsz, 8u, 11u);
  reduceMinMax(tid, valid, cr, 12u, 15u);
  reduceMinMax(tid, valid, cg, 13u, 16u);
  reduceMinMax(tid, valid, cb, 14u, 17u);

  if (up4.shDim > 0u) {
    rMin[tid] = shMinT;
    rMax[tid] = shMaxT;
    workgroupBarrier();
    for (var s = 128u; s > 0u; s >>= 1u) {
      if (tid < s) {
        rMin[tid] = min(rMin[tid], rMin[tid + s]);
        rMax[tid] = max(rMax[tid], rMax[tid + s]);
      }
      workgroupBarrier();
    }
    if (tid == 0u) { sChunk[18] = rMin[0]; sChunk[19] = rMax[0]; }
  } else if (tid == 0u) {
    sChunk[18] = 0.0; sChunk[19] = 0.0;
  }
  workgroupBarrier();

  if (tid == 0u) {
    if (!(sChunk[3] > sChunk[0])) { sChunk[3] = sChunk[0] + 1e-6; }
    if (!(sChunk[4] > sChunk[1])) { sChunk[4] = sChunk[1] + 1e-6; }
    if (!(sChunk[5] > sChunk[2])) { sChunk[5] = sChunk[2] + 1e-6; }
    sChunk[6] = max(-14.0, sChunk[6]);
    sChunk[7] = max(-14.0, sChunk[7]);
    sChunk[8] = max(-14.0, sChunk[8]);
    sChunk[9]  = max(sChunk[6] + 1e-6, sChunk[9]);
    sChunk[10] = max(sChunk[7] + 1e-6, sChunk[10]);
    sChunk[11] = max(sChunk[8] + 1e-6, sChunk[11]);
    if (!(sChunk[15] > sChunk[12])) { sChunk[15] = sChunk[12] + 1e-6; }
    if (!(sChunk[16] > sChunk[13])) { sChunk[16] = sChunk[13] + 1e-6; }
    if (!(sChunk[17] > sChunk[14])) { sChunk[17] = sChunk[14] + 1e-6; }
    if (up4.shDim > 0u && !(sChunk[19] > sChunk[18])) { sChunk[19] = sChunk[18] + 1e-6; }
    let cbBase = c * 20u;
    for (var k = 0u; k < 20u; k++) {
      chunksOut[cbBase + k] = sChunk[k];
    }
  }
  workgroupBarrier();

  if (!valid) { return; }

  let qx = u32(clamp(i32(round((px - sChunk[0]) * (2047.0 / (sChunk[3] - sChunk[0])))), 0, 2047));
  let qy = u32(clamp(i32(round((py - sChunk[1]) * (1023.0 / (sChunk[4] - sChunk[1])))), 0, 1023));
  let qz = u32(clamp(i32(round((pz - sChunk[2]) * (2047.0 / (sChunk[5] - sChunk[2])))), 0, 2047));
  let wPos = (qx << 21u) | (qy << 11u) | qz;

  let a0 = abs(q.x); let a1 = abs(q.y); let a2 = abs(q.z); let a3 = abs(q.w);
  var largest = 0u; var maxA = a0;
  if (a1 > maxA) { maxA = a1; largest = 1u; }
  if (a2 > maxA) { maxA = a2; largest = 2u; }
  if (a3 > maxA) { largest = 3u; }
  var lead = q.x;
  if (largest == 1u) { lead = q.y; }
  else if (largest == 2u) { lead = q.z; }
  else if (largest == 3u) { lead = q.w; }
  let qn = q * select(1.0, -1.0, lead < 0.0);
  var s0: f32; var s1: f32; var s2: f32;
  if (largest == 0u)      { s0 = qn.y; s1 = qn.z; s2 = qn.w; }
  else if (largest == 1u) { s0 = qn.x; s1 = qn.z; s2 = qn.w; }
  else if (largest == 2u) { s0 = qn.x; s1 = qn.y; s2 = qn.w; }
  else                    { s0 = qn.x; s1 = qn.y; s2 = qn.z; }
  let r0 = u32(clamp(i32(round((s0 * INV_SQRT2 + 0.5) * 1023.0)), 0, 1023));
  let r1 = u32(clamp(i32(round((s1 * INV_SQRT2 + 0.5) * 1023.0)), 0, 1023));
  let r2 = u32(clamp(i32(round((s2 * INV_SQRT2 + 0.5) * 1023.0)), 0, 1023));
  let wRot = (largest << 30u) | (r0 << 20u) | (r1 << 10u) | r2;

  let sqx = u32(clamp(i32(round((lsx - sChunk[6]) * (2047.0 / (sChunk[9]  - sChunk[6])))), 0, 2047));
  let sqy = u32(clamp(i32(round((lsy - sChunk[7]) * (1023.0 / (sChunk[10] - sChunk[7])))), 0, 1023));
  let sqz = u32(clamp(i32(round((lsz - sChunk[8]) * (2047.0 / (sChunk[11] - sChunk[8])))), 0, 2047));
  let wScale = (sqx << 21u) | (sqy << 11u) | sqz;

  let cqr = u32(clamp(i32(round((cr - sChunk[12]) * (255.0 / (sChunk[15] - sChunk[12])))), 0, 255));
  let cqg = u32(clamp(i32(round((cg - sChunk[13]) * (255.0 / (sChunk[16] - sChunk[13])))), 0, 255));
  let cqb = u32(clamp(i32(round((cb - sChunk[14]) * (255.0 / (sChunk[17] - sChunk[14])))), 0, 255));
  let cqa = u32(clamp(i32(round(a * 255.0)), 1, 255));
  let wCol = (cqr << 24u) | (cqg << 16u) | (cqb << 8u) | cqa;

  packedOut[i] = vec4<u32>(wPos, wRot, wScale, wCol);
}

// Pack per-point SH bytes cleanly without byte-level races (1 thread per u32 word = 4 bytes)
struct UPackSh {
  count: u32,
  shDim: u32,
  totalWords: u32,
  _p0: u32,
};
@group(0) @binding(0) var<uniform> ups: UPackSh;
@group(0) @binding(1) var<storage, read> ordIdsS: array<u32>;
@group(0) @binding(2) var<storage, read> chunksR: array<f32>;
@group(0) @binding(3) var<storage, read> wShNR: array<f32>;
@group(0) @binding(4) var<storage, read_write> shWordsOut: array<u32>;

@compute @workgroup_size(256)
fn pack4dv1ShWords(@builtin(global_invocation_id) gid: vec3<u32>) {
  let wIdx = gid.x;
  if (wIdx >= ups.totalWords) { return; }
  let totalBytes = ups.count * ups.shDim;
  var packedWord = 0u;
  for (var lane = 0u; lane < 4u; lane++) {
    let byteIdx = wIdx * 4u + lane;
    if (byteIdx >= totalBytes) { break; }
    let i = byteIdx / ups.shDim;
    let d = byteIdx - i * ups.shDim;
    let c = (i >> 8u) * 20u;
    let lo = chunksR[c + 18u];
    let hi = chunksR[c + 19u];
    let inv = 255.0 / max(1e-6, hi - lo);
    let id = ordIdsS[i];
    let q = u32(clamp(i32(round((wShNR[id * ups.shDim + d] - lo) * inv)), 0, 255));
    packedWord |= (q << (lane * 8u));
  }
  shWordsOut[wIdx] = packedWord;
}

struct UPackOut {
  count: u32,
  shDim: u32,
  hasLabels: u32,
  _p0: u32,
};
@group(0) @binding(0) var<uniform> upo: UPackOut;
@group(0) @binding(1) var<storage, read> outActiveIds: array<u32>;
@group(0) @binding(2) var<storage, read> gGeomO: array<vec4<f32>>;
@group(0) @binding(3) var<storage, read> gColorQuatO: array<vec4<f32>>;
@group(0) @binding(4) var<storage, read_write> outPosAlpha: array<vec4<f32>>;
@group(0) @binding(5) var<storage, read_write> outScalePad: array<vec4<f32>>;
@group(0) @binding(6) var<storage, read_write> outQuat: array<vec4<f32>>;
@group(0) @binding(7) var<storage, read_write> outRgbPad: array<vec4<f32>>;

@compute @workgroup_size(256)
fn packDenseVec4(@builtin(global_invocation_id) gid: vec3<u32>) {
  let k = gid.x;
  if (k >= upo.count) { return; }
  let id = outActiveIds[k];
  let pa = gGeomO[id * 2u + 0u];
  let sm = gGeomO[id * 2u + 1u];
  let q  = gColorQuatO[id * 2u + 0u];
  let ra = gColorQuatO[id * 2u + 1u];
  outPosAlpha[k] = pa;
  outScalePad[k] = vec4<f32>(max(MIN_SCALE, sm.x), max(MIN_SCALE, sm.y), max(MIN_SCALE, sm.z), 0.0);
  outQuat[k] = q;
  outRgbPad[k] = vec4<f32>(ra.x, ra.y, ra.z, 0.0);
}

@group(0) @binding(0) var<uniform> upos: UPackOut;
@group(0) @binding(1) var<storage, read> outActS: array<u32>;
@group(0) @binding(2) var<storage, read> wShNO: array<f32>;
@group(0) @binding(3) var<storage, read> wShLabelsO: array<u32>;
@group(0) @binding(4) var<storage, read_write> outShN: array<f32>;
@group(0) @binding(5) var<storage, read_write> outShLabels: array<u32>;

@compute @workgroup_size(256)
fn packDenseSh(@builtin(global_invocation_id) gid: vec3<u32>) {
  let k = gid.x;
  if (k >= upos.count) { return; }
  let id = outActS[k];
  if (upos.shDim > 0u) {
    let sb = id * upos.shDim;
    let db = k * upos.shDim;
    for (var d = 0u; d < upos.shDim; d++) {
      outShN[db + d] = wShNO[sb + d];
    }
  }
  if (upos.hasLabels != 0u) {
    outShLabels[k] = wShLabelsO[id];
  }
}
`;

// ---------------------------------------------------------------------------
// CPU Helpers (Bounds sampling, 4DV1/PLY/SOG2 decoding, Radix Depth Sort)
// ---------------------------------------------------------------------------

function nextPow2(n) {
  let p = 1024;
  while (p < n) p <<= 1;
  return p;
}

function align4(n) {
  return (n + 3) & ~3;
}

function align16(n) {
  return (n + 15) & ~15;
}

function estimateCoreBoundsFromSoa(count, pos, alpha) {
  const xs = [];
  const ys = [];
  const zs = [];
  const stride = Math.max(1, Math.ceil(count / 8192));
  for (let i = 0; i < count; i += stride) {
    if (alpha[i] < 0.15) continue;
    const p3 = i * 3;
    const x = pos[p3], y = pos[p3 + 1], z = pos[p3 + 2];
    if (!Number.isFinite(x + y + z)) continue;
    xs.push(x); ys.push(y); zs.push(z);
  }
  if (xs.length < 16) {
    xs.length = ys.length = zs.length = 0;
    for (let i = 0; i < count; i += stride) {
      if (alpha[i] < MIN_VISIBLE_ALPHA) continue;
      const p3 = i * 3;
      const x = pos[p3], y = pos[p3 + 1], z = pos[p3 + 2];
      if (!Number.isFinite(x + y + z)) continue;
      xs.push(x); ys.push(y); zs.push(z);
    }
  }
  if (xs.length < 8) {
    return { span: 0, loX: -1e30, hiX: 1e30, loY: -1e30, hiY: 1e30, loZ: -1e30, hiZ: 1e30 };
  }
  xs.sort((a, b) => a - b);
  ys.sort((a, b) => a - b);
  zs.sort((a, b) => a - b);
  const q = (arr, pct) => arr[Math.floor((arr.length - 1) * pct)];
  const loX = q(xs, 0.005), hiX = q(xs, 0.995);
  const loY = q(ys, 0.005), hiY = q(ys, 0.995);
  const loZ = q(zs, 0.005), hiZ = q(zs, 0.995);
  return { span: Math.max(hiX - loX, hiY - loY, hiZ - loZ), loX, hiX, loY, hiY, loZ, hiZ };
}

function estimateMedianRadiusFromSoa(count, scale, logScale, alpha, coreSpan) {
  const radii = [];
  const stride = Math.max(1, Math.ceil(count / 8192));
  for (let i = 0; i < count; i += stride) {
    if (!(alpha[i] >= MIN_VISIBLE_ALPHA)) continue;
    const p3 = i * 3;
    const sx = scale ? Math.max(MIN_SCALE, scale[p3]) : Math.max(MIN_SCALE, Math.exp(logScale[p3]));
    const sy = scale ? Math.max(MIN_SCALE, scale[p3 + 1]) : Math.max(MIN_SCALE, Math.exp(logScale[p3 + 1]));
    const sz = scale ? Math.max(MIN_SCALE, scale[p3 + 2]) : Math.max(MIN_SCALE, Math.exp(logScale[p3 + 2]));
    const r = Math.sqrt((sx * sy + sy * sz + sz * sx) / 3);
    if (Number.isFinite(r) && r > 0) radii.push(r);
  }
  if (!radii.length) return coreSpan > 0 ? coreSpan * 0.002 : 0.01;
  radii.sort((a, b) => a - b);
  return radii[radii.length >>> 1];
}

function sample4dv1BoundsAndRadius(rawBytes, count, chunkCount) {
  const chunks = new Float32Array(rawBytes.buffer, rawBytes.byteOffset + 32, chunkCount * 20);
  const packed = new Uint32Array(rawBytes.buffer, rawBytes.byteOffset + 32 + chunkCount * 80, count * 4);
  const stride = Math.max(1, Math.ceil(count / 8192));
  const xs = [], ys = [], zs = [], radii = [];
  const xsAll = [], ysAll = [], zsAll = [];

  for (let i = 0; i < count; i += stride) {
    const c = (i >>> 8) * 20;
    const p4 = i * 4;
    const cw = packed[p4 + 3];
    const a = (cw & 255) / 255;
    if (!(a >= MIN_VISIBLE_ALPHA)) continue;
    const pw = packed[p4];
    const x = chunks[c] + (chunks[c + 3] - chunks[c]) * ((pw >>> 21) / 2047);
    const y = chunks[c + 1] + (chunks[c + 4] - chunks[c + 1]) * (((pw >>> 11) & 1023) / 1023);
    const z = chunks[c + 2] + (chunks[c + 5] - chunks[c + 2]) * ((pw & 2047) / 2047);
    if (Number.isFinite(x + y + z)) {
      xsAll.push(x); ysAll.push(y); zsAll.push(z);
      if (a >= 0.15) { xs.push(x); ys.push(y); zs.push(z); }
    }
    const sw = packed[p4 + 2];
    const sx = Math.max(MIN_SCALE, Math.exp(chunks[c + 6] + (chunks[c + 9] - chunks[c + 6]) * ((sw >>> 21) / 2047)));
    const sy = Math.max(MIN_SCALE, Math.exp(chunks[c + 7] + (chunks[c + 10] - chunks[c + 7]) * (((sw >>> 11) & 1023) / 1023)));
    const sz = Math.max(MIN_SCALE, Math.exp(chunks[c + 8] + (chunks[c + 11] - chunks[c + 8]) * ((sw & 2047) / 2047)));
    const r = Math.sqrt((sx * sy + sy * sz + sz * sx) / 3);
    if (Number.isFinite(r) && r > 0) radii.push(r);
  }

  const useX = xs.length >= 16 ? xs : xsAll;
  const useY = xs.length >= 16 ? ys : ysAll;
  const useZ = xs.length >= 16 ? zs : zsAll;
  let bounds = { span: 0, loX: -1e30, hiX: 1e30, loY: -1e30, hiY: 1e30, loZ: -1e30, hiZ: 1e30 };
  if (useX.length >= 8) {
    useX.sort((a, b) => a - b);
    useY.sort((a, b) => a - b);
    useZ.sort((a, b) => a - b);
    const q = (arr, pct) => arr[Math.floor((arr.length - 1) * pct)];
    const loX = q(useX, 0.005), hiX = q(useX, 0.995);
    const loY = q(useY, 0.005), hiY = q(useY, 0.995);
    const loZ = q(useZ, 0.005), hiZ = q(useZ, 0.995);
    bounds = { span: Math.max(hiX - loX, hiY - loY, hiZ - loZ), loX, hiX, loY, hiY, loZ, hiZ };
  }
  radii.sort((a, b) => a - b);
  const medianR = radii.length > 0 ? radii[radii.length >>> 1] : (bounds.span > 0 ? bounds.span * 0.002 : 0.01);
  return { bounds, medianR };
}

export function sortDepthsFast(ids, positions, count, cameraBack, scratch = {}) {
  if (count <= 0) return new Uint32Array(0);
  const nbx = -(cameraBack?.[0] ?? 0);
  const nby = -(cameraBack?.[1] ?? 0);
  const nbz = -(cameraBack?.[2] ?? 1);
  if (!scratch.depths || scratch.depths.length < count) {
    scratch.depths = new Float32Array(count);
    scratch.buckets = new Uint16Array(count);
  }
  const hist = scratch.hist || (scratch.hist = new Uint32Array(4096));
  const depths = scratch.depths;
  const buckets = scratch.buckets;
  let minD = Infinity, maxD = -Infinity;
  for (let j = 0, p3 = 0; j < count; j++, p3 += 3) {
    const d = nbx * positions[p3] + nby * positions[p3 + 1] + nbz * positions[p3 + 2];
    depths[j] = d;
    if (d < minD) minD = d;
    if (d > maxD) maxD = d;
  }
  const range = maxD - minD;
  if (!(range > 1e-6)) return ids.slice(0, count);
  const scale = 4095 / range;
  hist.fill(0);
  for (let j = 0; j < count; j++) {
    let b = ((depths[j] - minD) * scale) | 0;
    if (b < 0) b = 0; else if (b > 4095) b = 4095;
    buckets[j] = b;
    hist[b]++;
  }
  let sum = 0;
  for (let b = 4095; b >= 0; b--) {
    const n = hist[b];
    hist[b] = sum;
    sum += n;
  }
  const order = new Uint32Array(count);
  for (let j = 0; j < count; j++) {
    order[hist[buckets[j]]++] = ids[j];
  }
  return order;
}

const PLY_TYPES = {
  char: [1, 'getInt8'], int8: [1, 'getInt8'],
  uchar: [1, 'getUint8'], uint8: [1, 'getUint8'],
  short: [2, 'getInt16'], int16: [2, 'getInt16'],
  ushort: [2, 'getUint16'], uint16: [2, 'getUint16'],
  int: [4, 'getInt32'], int32: [4, 'getInt32'],
  uint: [4, 'getUint32'], uint32: [4, 'getUint32'],
  float: [4, 'getFloat32'], float32: [4, 'getFloat32'],
  double: [8, 'getFloat64'], float64: [8, 'getFloat64'],
};

function sigmoid(x) {
  if (x >= 0) return 1 / (1 + Math.exp(-x));
  const e = Math.exp(x);
  return e / (1 + e);
}

function decodeSogQuat(qm0, qm1, qm2, qm3, quatEncoding, out, off) {
  if (quatEncoding === 0) {
    const ax0 = (qm0 - 128) / 127;
    const ax1 = (qm1 - 128) / 127;
    const ax2 = (qm2 - 128) / 127;
    const d = Math.hypot(ax0, ax1, ax2);
    const n = d * HALF_PI;
    const k = d > 1e-6 ? Math.sin(n) / d : HALF_PI;
    const w = Math.cos(n), x = ax0 * k, y = ax1 * k, z = ax2 * k;
    const inv = 1 / (Math.hypot(w, x, y, z) || 1);
    out[off] = w * inv; out[off + 1] = x * inv; out[off + 2] = y * inv; out[off + 3] = z * inv;
    return;
  }
  const t0 = (qm0 / 255 - 0.5) * SQRT2;
  const t1 = (qm1 / 255 - 0.5) * SQRT2;
  const t2 = (qm2 / 255 - 0.5) * SQRT2;
  const d = Math.sqrt(Math.max(0, 1 - (t0 * t0 + t1 * t1 + t2 * t2)));
  const m = qm3 - 252;
  let w, x, y, z;
  if (m === 0) { w = d; x = t0; y = t1; z = t2; }
  else if (m === 1) { w = t0; x = d; y = t1; z = t2; }
  else if (m === 2) { w = t0; x = t1; y = d; z = t2; }
  else { w = t0; x = t1; y = t2; z = d; }
  const inv = 1 / (Math.hypot(w, x, y, z) || 1);
  out[off] = w * inv; out[off + 1] = x * inv; out[off + 2] = y * inv; out[off + 3] = z * inv;
}

function sogCell(labels, p4) {
  return 1 + (labels[p4] >>> 12) + CELL_ROW * (1 + (labels[p4 + 1] >>> 12)) +
    CELL_LAYER * (1 + (labels[p4 + 2] >>> 12));
}

function occupiedSogCells(count, meansLabel, sh0, lut, deletedState = null) {
  const totalCells = CELL_LAYER * CELL_ROW;
  const sizes = new Uint32Array(totalCells);
  const solid = new Uint8Array(totalCells);
  const keep = new Uint8Array(totalCells);
  let visible = 0;
  for (let idx = 0, i = 0; idx < count; idx++, i += 4) {
    if (deletedState && (deletedState[idx] & SPLAT_DELETED)) continue;
    const alpha = lut[sh0[i + 3] * 4 + 3];
    if (!(alpha >= MIN_VISIBLE_ALPHA)) continue;
    const cell = sogCell(meansLabel, i);
    sizes[cell]++;
    visible++;
    if (alpha < 0.15 || solid[cell] >= 12 || ++solid[cell] < 12) continue;
    for (let z = -CELL_LAYER; z <= CELL_LAYER; z += CELL_LAYER) {
      for (let y = -CELL_ROW; y <= CELL_ROW; y += CELL_ROW) {
        const k = cell + z + y;
        keep[k - 1] = keep[k] = keep[k + 1] = 1;
      }
    }
  }
  let rejected = 0;
  for (let i = 0; i < sizes.length; i++) if (!keep[i]) rejected += sizes[i];
  return rejected > 0 && rejected <= visible * 0.005 ? keep : null;
}

function decodePlyFrame(buffer, deletedState = null) {
  const bytes = new Uint8Array(buffer, 0, Math.min(buffer.byteLength, 16384));
  let scan = '';
  for (let i = 0; i < bytes.length; i++) scan += String.fromCharCode(bytes[i]);
  const endMatch = /^end_header\r?\n/m.exec(scan);
  if (!endMatch) throw new Error('PLY 帧头无效');
  const dataStart = endMatch.index + endMatch[0].length;
  const headerText = scan.slice(0, endMatch.index);
  const antialiased = /^comment\s+antialiased\s+1\b/mi.test(headerText);
  const lines = headerText.split(/\r?\n/);
  let count = 0, inVertex = false, offset = 0;
  const props = new Map();
  for (const line of lines) {
    const t = line.trim();
    if (t.startsWith('element ')) {
      const parts = t.split(/\s+/);
      inVertex = parts[1] === 'vertex';
      if (inVertex) count = Number(parts[2]);
    } else if (inVertex && t.startsWith('property ')) {
      const parts = t.split(/\s+/);
      const spec = PLY_TYPES[parts[1]];
      if (!spec) throw new Error('不支持的 PLY 属性类型: ' + parts[1]);
      props.set(parts[2], { offset, fn: spec[1] });
      offset += spec[0];
    }
  }
  const stride = offset;
  const view = new DataView(buffer);
  const read = (row, p) => p.fn.includes('8') ? view[p.fn](row + p.offset) : view[p.fn](row + p.offset, true);
  const px = props.get('x'), py = props.get('y'), pz = props.get('z');
  const ps0 = props.get('scale_0'), ps1 = props.get('scale_1'), ps2 = props.get('scale_2');
  const pop = props.get('opacity');
  const pdc0 = props.get('f_dc_0'), pdc1 = props.get('f_dc_1'), pdc2 = props.get('f_dc_2');
  const pr0 = props.get('rot_0'), pr1 = props.get('rot_1'), pr2 = props.get('rot_2'), pr3 = props.get('rot_3');
  const shRest = [];
  for (let k = 0; k < 45; k++) {
    const p = props.get('f_rest_' + k);
    if (!p) break;
    shRest.push(p);
  }
  const shDim = [0, 9, 24, 45].includes(shRest.length) ? shRest.length : 0;
  const shCoeffs = shDim / 3;

  const deletedCount = countDeletedFlags(deletedState, count);
  const outCount = count - deletedCount;
  const pos = new Float32Array(outCount * 3);
  const logScale = new Float32Array(outCount * 3);
  const quat = new Float32Array(outCount * 4);
  const rgb = new Float32Array(outCount * 3);
  const alpha = new Float32Array(outCount);
  const shN = shDim > 0 ? new Float32Array(outCount * shDim) : null;

  let dst = 0;
  for (let i = 0; i < count; i++) {
    if (deletedCount > 0 && (deletedState[i] & SPLAT_DELETED)) continue;
    const row = dataStart + i * stride;
    const p3 = dst * 3, p4 = dst * 4;
    pos[p3] = read(row, px); pos[p3 + 1] = read(row, py); pos[p3 + 2] = read(row, pz);
    logScale[p3] = read(row, ps0); logScale[p3 + 1] = read(row, ps1); logScale[p3 + 2] = read(row, ps2);
    alpha[dst] = sigmoid(read(row, pop));
    rgb[p3] = pdc0 ? 0.5 + SH_DC * read(row, pdc0) : 0.5;
    rgb[p3 + 1] = pdc1 ? 0.5 + SH_DC * read(row, pdc1) : 0.5;
    rgb[p3 + 2] = pdc2 ? 0.5 + SH_DC * read(row, pdc2) : 0.5;
    if (pr0 && pr1 && pr2 && pr3) {
      quat[p4] = read(row, pr0); quat[p4 + 1] = read(row, pr1);
      quat[p4 + 2] = read(row, pr2); quat[p4 + 3] = read(row, pr3);
    } else {
      quat[p4] = 1;
    }
    if (shN) {
      const base = dst * shDim;
      for (let k = 0; k < shCoeffs; k++) {
        shN[base + k * 3] = read(row, shRest[k]);
        shN[base + k * 3 + 1] = read(row, shRest[shCoeffs + k]);
        shN[base + k * 3 + 2] = read(row, shRest[shCoeffs * 2 + k]);
      }
    }
    dst++;
  }
  return { count: outCount, origCount: count, deletedCount, pos, logScale, quat, rgb, alpha, shN, shDim, shCoeffs, antialiased };
}

function decodeSog2Frame(buffer, filterIsolated, deletedState = null) {
  const view = new DataView(buffer);
  if (view.getUint32(0, true) !== SOG2_MAGIC) throw new Error('无效的 SOG2 帧');
  const count = view.getUint32(4, true);
  const shNCount = view.getUint32(8, true);
  const shBands = view.getUint8(12);
  const quatEncoding = view.getUint8(13);
  const flags = view.getUint8(14);
  const shCoeffs = SH_BAND_COEFFS[shBands] ?? 0;
  const hasShN = shCoeffs > 0 && shNCount > 0;
  const shDim = hasShN ? shCoeffs * 3 : 0;
  const rawShStride = hasShN ? Math.ceil(shDim / 4) : 0;
  const shRowBytes = rawShStride * 4;
  const min0 = view.getFloat32(16, true), min1 = view.getFloat32(20, true), min2 = view.getFloat32(24, true);
  const sp0 = view.getFloat32(28, true) - min0;
  const sp1 = view.getFloat32(32, true) - min1;
  const sp2 = view.getFloat32(36, true) - min2;
  const lut = new Float32Array(buffer, 48, 1024);

  let off = 48 + 4096;
  const meansLabel = new Uint16Array(buffer, off, count * 4); off += count * 8;
  const quatMeta = new Uint8Array(buffer, off, count * 4); off += count * 4;
  const scaleIdx = new Uint8Array(buffer, off, count * 4); off += count * 4;
  const sh0Idx = new Uint8Array(buffer, off, count * 4); off += count * 4;
  const shNCentroids = hasShN ? new Uint8Array(buffer, off, shNCount * shRowBytes) : null;

  const deletedCount = countDeletedFlags(deletedState, count);
  const outCount = count - deletedCount;
  const occupied = filterIsolated ? occupiedSogCells(count, meansLabel, sh0Idx, lut, deletedCount > 0 ? deletedState : null) : null;
  const pos = new Float32Array(outCount * 3);
  const scale = new Float32Array(outCount * 3);
  const quat = new Float32Array(outCount * 4);
  const rgb = new Float32Array(outCount * 3);
  const alpha = new Float32Array(outCount);
  const shN = hasShN ? new Float32Array(outCount * shDim) : null;
  const decAxis = (q, lo, sp) => {
    const v = lo + (q / 65535) * sp;
    return v >= 0 ? Math.expm1(v) : -Math.expm1(-v);
  };

  let dst = 0;
  for (let i = 0; i < count; i++) {
    if (deletedCount > 0 && (deletedState[i] & SPLAT_DELETED)) continue;
    const s4 = i * 4, p3 = dst * 3, p4 = dst * 4;
    pos[p3] = decAxis(meansLabel[s4], min0, sp0);
    pos[p3 + 1] = decAxis(meansLabel[s4 + 1], min1, sp1);
    pos[p3 + 2] = decAxis(meansLabel[s4 + 2], min2, sp2);
    scale[p3] = lut[scaleIdx[s4] * 4];
    scale[p3 + 1] = lut[scaleIdx[s4 + 1] * 4];
    scale[p3 + 2] = lut[scaleIdx[s4 + 2] * 4];
    rgb[p3] = lut[sh0Idx[s4] * 4 + 1];
    rgb[p3 + 1] = lut[sh0Idx[s4 + 1] * 4 + 1];
    rgb[p3 + 2] = lut[sh0Idx[s4 + 2] * 4 + 1];
    alpha[dst] = (!occupied || occupied[sogCell(meansLabel, s4)]) ? lut[sh0Idx[s4 + 3] * 4 + 3] : 0;
    decodeSogQuat(quatMeta[s4], quatMeta[s4 + 1], quatMeta[s4 + 2], quatMeta[s4 + 3], quatEncoding, quat, p4);
    if (shN) {
      const label = meansLabel[s4 + 3] + ((flags & 1) ? (quatMeta[s4 + 3] << 16) : 0);
      const srcBase = label * shRowBytes;
      const dstBase = dst * shDim;
      for (let d = 0; d < shDim; d++) {
        shN[dstBase + d] = lut[shNCentroids[srcBase + d] * 4 + 2];
      }
    }
    dst++;
  }
  return { count: outCount, origCount: count, deletedCount, pos, scale, quat, rgb, alpha, shN, shDim, shCoeffs, antialiased: (flags & 2) !== 0 };
}

/**
 * Unified 3D Bounded-Voxel 26-Connected-Component Outlier Filter (v1 PLY / v2 SOG2 / v4 4DV1).
 * Matches `moment-merge-core.js` and `moment_merge_gpu.cu`.
 */
export function buildIsolatedOutlierMask({ count, pos, alpha, validMask = null }) {
  let visible = 0;
  for (let i = 0; i < count; i++) {
    if (validMask && !validMask[i]) continue;
    if (alpha[i] >= MIN_VISIBLE_ALPHA) visible++;
  }
  if (visible < 64) return null;

  const bounds = estimateCoreBoundsFromSoa(count, pos, alpha);
  const coreSpan = bounds.span;
  if (!(coreSpan > 1e-4)) return null;

  const voxelRatio = visible < 4096 ? 0.06 : 0.038;
  const voxel = coreSpan * voxelRatio;
  const invV = 1 / voxel;
  const pad = coreSpan * 0.75;
  const gMinX = bounds.loX - pad;
  const gMinY = bounds.loY - pad;
  const gMinZ = bounds.loZ - pad;
  const nx = Math.min(96, Math.max(1, Math.ceil((bounds.hiX - bounds.loX + 2 * pad) * invV) + 1));
  const ny = Math.min(96, Math.max(1, Math.ceil((bounds.hiY - bounds.loY + 2 * pad) * invV) + 1));
  const nz = Math.min(96, Math.max(1, Math.ceil((bounds.hiZ - bounds.loZ + 2 * pad) * invV) + 1));
  const nxy = nx * ny;
  const totalCells = nxy * nz;
  const counts = new Uint32Array(totalCells);
  const occupied = [];

  for (let i = 0; i < count; i++) {
    if (validMask && !validMask[i]) continue;
    if (!(alpha[i] >= MIN_VISIBLE_ALPHA)) continue;
    const p3 = i * 3;
    const x = pos[p3], y = pos[p3 + 1], z = pos[p3 + 2];
    if (!Number.isFinite(x + y + z)) continue;
    const gx = Math.floor((x - gMinX) * invV);
    const gy = Math.floor((y - gMinY) * invV);
    const gz = Math.floor((z - gMinZ) * invV);
    if (gx < 0 || gx >= nx || gy < 0 || gy >= ny || gz < 0 || gz >= nz) continue;
    const cell = gx + gy * nx + gz * nxy;
    if (counts[cell] === 0) occupied.push(cell);
    counts[cell]++;
  }
  if (occupied.length === 0) return null;

  const compId = new Int32Array(totalCells);
  const compSizes = [0];
  const queue = new Int32Array(occupied.length);
  let curComp = 0;
  let maxCompPts = 0;

  for (let idx = 0; idx < occupied.length; idx++) {
    const startCell = occupied[idx];
    if (compId[startCell] !== 0) continue;
    curComp++;
    let head = 0, tail = 0;
    queue[tail++] = startCell;
    compId[startCell] = curComp;
    let pts = 0;
    while (head < tail) {
      const c = queue[head++];
      pts += counts[c];
      const gz = (c / nxy) | 0;
      const rem = c - gz * nxy;
      const gy = (rem / nx) | 0;
      const gx = rem - gy * nx;
      const x0 = gx > 0 ? gx - 1 : 0, x1 = gx + 1 < nx ? gx + 1 : nx - 1;
      const y0 = gy > 0 ? gy - 1 : 0, y1 = gy + 1 < ny ? gy + 1 : ny - 1;
      const z0 = gz > 0 ? gz - 1 : 0, z1 = gz + 1 < nz ? gz + 1 : nz - 1;
      for (let z = z0; z <= z1; z++) {
        const zOff = z * nxy;
        for (let y = y0; y <= y1; y++) {
          const yzOff = zOff + y * nx;
          for (let x = x0; x <= x1; x++) {
            const nb = yzOff + x;
            if (counts[nb] > 0 && compId[nb] === 0) {
              compId[nb] = curComp;
              queue[tail++] = nb;
            }
          }
        }
      }
    }
    compSizes.push(pts);
    if (pts > maxCompPts) maxCompPts = pts;
  }

  if (maxCompPts < visible * 0.35) return null;
  const keepThresh = Math.max(64, Math.floor(maxCompPts * 0.02));
  const keepCell = new Uint8Array(totalCells);
  for (let idx = 0; idx < occupied.length; idx++) {
    const c = occupied[idx];
    if (compSizes[compId[c]] >= keepThresh) keepCell[c] = 1;
  }

  const keepMask = new Uint8Array(count);
  let kept = 0;
  let removed = 0;
  for (let i = 0; i < count; i++) {
    if (validMask && !validMask[i]) continue;
    if (!(alpha[i] >= MIN_VISIBLE_ALPHA)) continue;
    const p3 = i * 3;
    const gx = Math.floor((pos[p3] - gMinX) * invV);
    const gy = Math.floor((pos[p3 + 1] - gMinY) * invV);
    const gz = Math.floor((pos[p3 + 2] - gMinZ) * invV);
    if (gx >= 0 && gx < nx && gy >= 0 && gy < ny && gz >= 0 && gz < nz && keepCell[gx + gy * nx + gz * nxy]) {
      keepMask[i] = 1;
      kept++;
    } else {
      removed++;
    }
  }
  if (removed <= 0 || kept <= 0) return null;
  return { keepMask, kept, removed, visible, comps: curComp, maxCompPts };
}

function decode4dv1CpuForWebgpu(rawBytes, deletedState = null) {
  const view = new DataView(rawBytes.buffer, rawBytes.byteOffset, rawBytes.byteLength);
  if (rawBytes.byteLength < 32 || view.getUint32(0, true) !== CHUNK4DV_MAGIC) {
    throw new Error('无效的 4DV1 帧头');
  }
  const count = view.getUint32(4, true);
  const chunkCount = view.getUint32(8, true);
  const shBands = view.getUint8(12);
  const flags = view.getUint8(13);
  const chunkFloats = view.getUint8(14);
  const shCoeffs = SH_BAND_COEFFS[shBands];
  if (!(count > 0) || chunkCount !== Math.ceil(count / 256) || chunkFloats !== 20 || shCoeffs === undefined) {
    throw new Error('4DV1 帧头字段无效');
  }
  const shDim = shCoeffs * 3;
  const expected = 32 + chunkCount * 80 + count * 16 + count * shDim;
  if (rawBytes.byteLength < expected) throw new Error('4DV1 帧数据被截断');

  let off = 32;
  const chunks = new Float32Array(rawBytes.buffer, rawBytes.byteOffset + off, chunkCount * 20); off += chunkCount * 80;
  const packed = new Uint32Array(rawBytes.buffer, rawBytes.byteOffset + off, count * 4); off += count * 16;
  const rawSh = shDim > 0 ? new Uint8Array(rawBytes.buffer, rawBytes.byteOffset + off, count * shDim) : null;

  const deletedCount = countDeletedFlags(deletedState, count);
  const outCount = count - deletedCount;
  const pos = new Float32Array(outCount * 3);
  const logScale = new Float32Array(outCount * 3);
  const quat = new Float32Array(outCount * 4);
  const rgb = new Float32Array(outCount * 3);
  const alpha = new Float32Array(outCount);
  const shN = shDim > 0 ? new Float32Array(outCount * shDim) : null;

  let dst = 0;
  for (let i = 0; i < count; i++) {
    if (deletedCount > 0 && (deletedState[i] & SPLAT_DELETED)) continue;
    const c = (i >>> 8) * 20;
    const s4 = i * 4, p3 = dst * 3, p4 = dst * 4;
    const pw = packed[s4];
    pos[p3] = chunks[c] + (chunks[c + 3] - chunks[c]) * ((pw >>> 21) / 2047);
    pos[p3 + 1] = chunks[c + 1] + (chunks[c + 4] - chunks[c + 1]) * (((pw >>> 11) & 1023) / 1023);
    pos[p3 + 2] = chunks[c + 2] + (chunks[c + 5] - chunks[c + 2]) * ((pw & 2047) / 2047);

    const sw = packed[s4 + 2];
    logScale[p3] = chunks[c + 6] + (chunks[c + 9] - chunks[c + 6]) * ((sw >>> 21) / 2047);
    logScale[p3 + 1] = chunks[c + 7] + (chunks[c + 10] - chunks[c + 7]) * (((sw >>> 11) & 1023) / 1023);
    logScale[p3 + 2] = chunks[c + 8] + (chunks[c + 11] - chunks[c + 8]) * ((sw & 2047) / 2047);

    const rw = packed[s4 + 1];
    const kMax = rw >>> 30;
    const q0 = (((rw >>> 20) & 1023) / 1023 - 0.5) * 2 * INV_SQRT2;
    const q1 = (((rw >>> 10) & 1023) / 1023 - 0.5) * 2 * INV_SQRT2;
    const q2 = ((rw & 1023) / 1023 - 0.5) * 2 * INV_SQRT2;
    const m = Math.sqrt(Math.max(0, 1 - (q0 * q0 + q1 * q1 + q2 * q2)));
    if (kMax === 0) { quat[p4] = m; quat[p4 + 1] = q0; quat[p4 + 2] = q1; quat[p4 + 3] = q2; }
    else if (kMax === 1) { quat[p4] = q0; quat[p4 + 1] = m; quat[p4 + 2] = q1; quat[p4 + 3] = q2; }
    else if (kMax === 2) { quat[p4] = q0; quat[p4 + 1] = q1; quat[p4 + 2] = m; quat[p4 + 3] = q2; }
    else { quat[p4] = q0; quat[p4 + 1] = q1; quat[p4 + 2] = q2; quat[p4 + 3] = m; }

    const cw = packed[s4 + 3];
    rgb[p3] = chunks[c + 12] + (chunks[c + 15] - chunks[c + 12]) * ((cw >>> 24) / 255);
    rgb[p3 + 1] = chunks[c + 13] + (chunks[c + 16] - chunks[c + 13]) * (((cw >>> 16) & 255) / 255);
    rgb[p3 + 2] = chunks[c + 14] + (chunks[c + 17] - chunks[c + 14]) * (((cw >>> 8) & 255) / 255);
    alpha[dst] = (cw & 255) / 255;

    if (shN) {
      const shLo = chunks[c + 18];
      const shSc = (chunks[c + 19] - shLo) / 255;
      const srcBase = i * shDim, dstBase = dst * shDim;
      for (let k = 0; k < shDim; k++) shN[dstBase + k] = shLo + rawSh[srcBase + k] * shSc;
    }
    dst++;
  }
  return { count: outCount, origCount: count, deletedCount, pos, logScale, quat, rgb, alpha, shN, shBands, shDim, shCoeffs, flags, antialiased: (flags & 2) !== 0 };
}

function formatAdapterLabel(info) {
  if (!info) return 'WebGPU';
  const desc = (info.description || '').trim();
  if (desc) return 'WebGPU (' + desc + ')';
  const parts = [info.vendor, info.architecture, info.device]
    .map(s => String(s || '').trim())
    .filter(Boolean);
  if (!parts.length) return 'WebGPU';
  return 'WebGPU (' + parts.join(' · ') + ')';
}

// ---------------------------------------------------------------------------
// Persistent WebGPU Moment-Merge Engine
// ---------------------------------------------------------------------------

export class WebGpuMomentMergeEngine {
  constructor(device, adapterInfo) {
    this.device = device;
    this.adapterInfo = adapterInfo || null;
    this.adapterLabel = formatAdapterLabel(adapterInfo);
    this.lost = false;
    this.buffers = new Map();
    this.readbacks = new Map();
    this.sortScratch = {};
    this._chain = Promise.resolve();

    // Uniform ring buffer (512 x 256B = 128 KB)
    this.uniformShadow = new ArrayBuffer(MAX_UNIFORM_SLOTS * UNIFORM_STRIDE);
    this.uniformU32 = new Uint32Array(this.uniformShadow);
    this.uniformF32 = new Float32Array(this.uniformShadow);
    this.uniformBuf = device.createBuffer({
      size: MAX_UNIFORM_SLOTS * UNIFORM_STRIDE,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    this.uSlot = 0;

    // Separate tiny dummy buffers so a single buffer is never bound as both RO and RW in one pass
    const dummyUsage = GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC;
    this.dummyRoBuf = device.createBuffer({ size: 64, usage: dummyUsage });
    this.dummyRwBufA = device.createBuffer({ size: 64, usage: dummyUsage });
    this.dummyRwBufB = device.createBuffer({ size: 64, usage: dummyUsage });

    this.pipelines = {};
    this.bgls = {};
    this._compilePipelines();

    device.lost.then(info => {
      this.lost = true;
      webgpuStatus.ready = false;
      webgpuStatus.reason = info?.message || 'WebGPU 设备已断开';
    });
  }

  _makeBgl(storageTypes) {
    const entries = [
      { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform', hasDynamicOffset: true } },
    ];
    for (let i = 0; i < storageTypes.length; i++) {
      entries.push({ binding: i + 1, visibility: GPUShaderStage.COMPUTE, buffer: { type: storageTypes[i] } });
    }
    return this.device.createBindGroupLayout({ entries });
  }

  _makePipeline(module, entryPoint, bgl) {
    const layout = this.device.createPipelineLayout({ bindGroupLayouts: [bgl] });
    return this.device.createComputePipeline({
      layout,
      compute: { module, entryPoint },
    });
  }

  _compilePipelines() {
    const d = this.device;
    const modDecode = d.createShaderModule({ code: WGSL_DECODE_4DV1 });
    const modStage1 = d.createShaderModule({ code: WGSL_STAGE1 });
    const modScan = d.createShaderModule({ code: WGSL_SCAN_AND_RADIX });
    const modInit = d.createShaderModule({ code: WGSL_COMPACT_AND_INIT });
    const modSpatial = d.createShaderModule({ code: WGSL_SPATIAL_AND_KNN });
    const modMatch = d.createShaderModule({ code: WGSL_MATCH_AND_MERGE });
    const modPack = d.createShaderModule({ code: WGSL_PACK_OUTPUT });

    const ro = 'read-only-storage';
    const rw = 'storage';

    this.bgls.decode4dv1 = this._makeBgl([ro, ro, ro, rw, rw, rw, rw]);
    this.pipelines.decode4dv1 = this._makePipeline(modDecode, 'main', this.bgls.decode4dv1);

    this.bgls.stage1Classify = this._makeBgl([ro, ro, rw, rw, rw, rw]);
    this.pipelines.stage1Classify = this._makePipeline(modStage1, 'stage1Classify', this.bgls.stage1Classify);

    this.bgls.clearOrSetMask = this._makeBgl([ro, rw]);
    this.pipelines.clearOrSetMask = this._makePipeline(modStage1, 'clearOrSetMask', this.bgls.clearOrSetMask);

    this.bgls.scan = this._makeBgl([rw, rw]);
    this.pipelines.scanBlocks = this._makePipeline(modScan, 'scanBlocks', this.bgls.scan);
    this.pipelines.addBlockOffsets = this._makePipeline(modScan, 'addBlockOffsets', this.bgls.scan);

    this.bgls.radix = this._makeBgl([ro, ro, rw, rw, rw]);
    this.pipelines.radixHist = this._makePipeline(modScan, 'radixHist', this.bgls.radix);
    this.pipelines.radixScatter = this._makePipeline(modScan, 'radixScatter', this.bgls.radix);

    this.bgls.compact = this._makeBgl([ro, ro, rw, rw]);
    this.pipelines.gatherFlags = this._makePipeline(modInit, 'gatherFlags', this.bgls.compact);
    this.pipelines.scatterFlagged = this._makePipeline(modInit, 'scatterFlagged', this.bgls.compact);

    this.bgls.initWorking = this._makeBgl([ro, ro, ro, rw, rw, rw, rw]);
    this.pipelines.initWorking = this._makePipeline(modInit, 'initWorking', this.bgls.initWorking);

    this.bgls.initIdsAndSh = this._makeBgl([ro, ro, ro, rw, rw, rw]);
    this.pipelines.initIdsAndSh = this._makePipeline(modInit, 'initIdsAndSh', this.bgls.initIdsAndSh);

    this.bgls.aabb = this._makeBgl([ro, ro, rw, rw, rw]);
    this.pipelines.computeAabb = this._makePipeline(modSpatial, 'computeAabb', this.bgls.aabb);
    this.pipelines.computeCellKeys = this._makePipeline(modSpatial, 'computeCellKeys', this.bgls.aabb);
    this.pipelines.computeMorton30Aabb = this._makePipeline(modSpatial, 'computeMorton30Aabb', this.bgls.aabb);

    this.bgls.table = this._makeBgl([ro, rw, rw]);
    this.pipelines.clearTable = this._makePipeline(modSpatial, 'clearTable', this.bgls.table);
    this.pipelines.buildTableA = this._makePipeline(modSpatial, 'buildTableA', this.bgls.table);
    this.pipelines.buildTableB = this._makePipeline(modSpatial, 'buildTableB', this.bgls.table);

    this.bgls.gatherSorted = this._makeBgl([ro, ro, ro, ro, rw]);
    this.pipelines.gatherSorted = this._makePipeline(modSpatial, 'gatherSorted', this.bgls.gatherSorted);

    this.bgls.knn = this._makeBgl([ro, ro, ro, ro, ro, rw]);
    this.pipelines.findBestNeighbor = this._makePipeline(modSpatial, 'findBestNeighbor', this.bgls.knn);

    this.bgls.match = this._makeBgl([ro, ro, rw, rw, rw]);
    this.pipelines.resetMatched = this._makePipeline(modMatch, 'resetMatched', this.bgls.match);
    this.pipelines.resetNodeBest = this._makePipeline(modMatch, 'resetNodeBest', this.bgls.match);
    this.pipelines.proposeMinCost = this._makePipeline(modMatch, 'proposeMinCost', this.bgls.match);
    this.pipelines.proposeMinEdge = this._makePipeline(modMatch, 'proposeMinEdge', this.bgls.match);

    this.bgls.accept = this._makeBgl([ro, ro, rw, rw, rw, rw, rw]);
    this.pipelines.acceptMinEdge = this._makePipeline(modMatch, 'acceptMinEdge', this.bgls.accept);

    this.bgls.merge = this._makeBgl([ro, ro, rw, rw, rw, rw, rw]);
    this.pipelines.mergePairs = this._makePipeline(modMatch, 'mergePairs', this.bgls.merge);

    this.bgls.mergeSh = this._makeBgl([ro, ro, ro, rw, rw]);
    this.pipelines.mergePairsSh = this._makePipeline(modMatch, 'mergePairsSh', this.bgls.mergeSh);

    this.bgls.massKey = this._makeBgl([ro, ro, rw, rw]);
    this.pipelines.gatherMassKeys = this._makePipeline(modMatch, 'gatherMassKeys', this.bgls.massKey);

    this.bgls.pack4dv1 = this._makeBgl([ro, ro, ro, ro, rw, rw, rw]);
    this.pipelines.pack4dv1Chunks = this._makePipeline(modPack, 'pack4dv1Chunks', this.bgls.pack4dv1);

    this.bgls.packSh = this._makeBgl([ro, ro, ro, rw]);
    this.pipelines.pack4dv1ShWords = this._makePipeline(modPack, 'pack4dv1ShWords', this.bgls.packSh);

    this.bgls.packDense = this._makeBgl([ro, ro, ro, rw, rw, rw, rw]);
    this.pipelines.packDenseVec4 = this._makePipeline(modPack, 'packDenseVec4', this.bgls.packDense);

    this.bgls.packDenseSh = this._makeBgl([ro, ro, ro, rw, rw]);
    this.pipelines.packDenseSh = this._makePipeline(modPack, 'packDenseSh', this.bgls.packDenseSh);
  }

  _ensureBuf(name, minBytes, extraUsage = 0) {
    const need = Math.max(256, align16(minBytes));
    let entry = this.buffers.get(name);
    if (entry && entry.size >= need && (entry.usage & extraUsage) === extraUsage) {
      return entry.buf;
    }
    const usage = GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST | extraUsage;
    const allocSize = entry ? Math.max(need, align16(Math.floor(entry.size * 1.5))) : need;
    if (entry) {
      const oldBuf = entry.buf;
      this.device.queue.onSubmittedWorkDone().then(() => oldBuf.destroy()).catch(() => {});
    }
    const buf = this.device.createBuffer({ size: allocSize, usage });
    entry = { buf, size: allocSize, usage };
    this.buffers.set(name, entry);
    return buf;
  }

  _ensureReadback(name, minBytes) {
    const need = Math.max(256, align16(minBytes));
    let entry = this.readbacks.get(name);
    if (entry && entry.size >= need) return entry.buf;
    const allocSize = entry ? Math.max(need, align16(Math.floor(entry.size * 1.5))) : need;
    if (entry) {
      const oldBuf = entry.buf;
      this.device.queue.onSubmittedWorkDone().then(() => oldBuf.destroy()).catch(() => {});
    }
    const buf = this.device.createBuffer({
      size: allocSize,
      usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
    });
    this.readbacks.set(name, { buf, size: allocSize });
    return buf;
  }

  _allocUniform(fillFn) {
    if (this.uSlot >= MAX_UNIFORM_SLOTS) {
      throw new Error('WebGPU uniform ring overflow');
    }
    const slot = this.uSlot++;
    const baseU32 = (slot * UNIFORM_STRIDE) >>> 2;
    this.uniformU32.fill(0, baseU32, baseU32 + 16);
    fillFn(this.uniformU32, this.uniformF32, baseU32);
    return slot * UNIFORM_STRIDE;
  }

  _flushUniforms() {
    if (this.uSlot > 0) {
      this.device.queue.writeBuffer(this.uniformBuf, 0, this.uniformShadow, 0, this.uSlot * UNIFORM_STRIDE);
      this.uSlot = 0;
    }
  }

  _bind(bgl, buffers) {
    const entries = [{ binding: 0, resource: { buffer: this.uniformBuf, size: UNIFORM_STRIDE } }];
    for (let i = 0; i < buffers.length; i++) {
      entries.push({ binding: i + 1, resource: { buffer: buffers[i] || this.dummyRoBuf } });
    }
    return this.device.createBindGroup({ layout: bgl, entries });
  }

  _dispatch(enc, pipeline, bg, uOff, wgCount) {
    if (wgCount <= 0) return;
    const pass = enc.beginComputePass();
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, bg, [uOff]);
    pass.dispatchWorkgroups(wgCount);
    pass.end();
  }

  async _readbackU32(srcBuf, count, name = 'smallU32') {
    const byteLen = align4(count * 4);
    const rb = this._ensureReadback(name, byteLen);
    const enc = this.device.createCommandEncoder();
    enc.copyBufferToBuffer(srcBuf, 0, rb, 0, byteLen);
    this._flushUniforms();
    this.device.queue.submit([enc.finish()]);
    await rb.mapAsync(GPUMapMode.READ, 0, byteLen);
    const out = new Uint32Array(rb.getMappedRange(0, byteLen).slice(0));
    rb.unmap();
    return out;
  }

  // Hierarchical exclusive prefix sum on `dataBuf[0..n-1]` (in-place u32)
  _encodePrefixSum(enc, dataBuf, n, level = 0) {
    if (n <= 0) return;
    const numBlocks = Math.ceil(n / 256);
    const sumsBuf = this._ensureBuf('scanSums_' + level, Math.max(4, numBlocks) * 4);
    const bg = this._bind(this.bgls.scan, [dataBuf, sumsBuf]);
    const uOff = this._allocUniform((u32, _f, b) => { u32[b + 0] = n; });
    this._dispatch(enc, this.pipelines.scanBlocks, bg, uOff, numBlocks);
    if (numBlocks > 1) {
      this._encodePrefixSum(enc, sumsBuf, numBlocks, level + 1);
      const uOff2 = this._allocUniform((u32, _f, b) => { u32[b + 0] = n; });
      this._dispatch(enc, this.pipelines.addBlockOffsets, bg, uOff2, numBlocks);
    }
  }

  // GPU 4-bit LSD Radix Sort on (keysA, valsA) for `bits` bits (multiple of 4, even number of passes -> result in keysA, valsA)
  _encodeRadixSort(enc, keysA, valsA, keysB, valsB, n, bits = 32) {
    if (n <= 1) return;
    const numBlocks = Math.ceil(n / 128);
    const histSize = 16 * numBlocks;
    const histBuf = this._ensureBuf('radixHist', histSize * 4);
    const passes = Math.ceil(bits / 4);
    const totalPasses = (passes & 1) ? passes + 1 : passes;

    const bgAB = this._bind(this.bgls.radix, [keysA, valsA, histBuf, keysB, valsB]);
    const bgBA = this._bind(this.bgls.radix, [keysB, valsB, histBuf, keysA, valsA]);

    for (let p = 0; p < totalPasses; p++) {
      const shift = Math.min(28, p * 4);
      const bg = (p & 1) === 0 ? bgAB : bgBA;
      const uOff1 = this._allocUniform((u32, _f, b) => {
        u32[b + 0] = n; u32[b + 1] = shift; u32[b + 2] = numBlocks;
      });
      this._dispatch(enc, this.pipelines.radixHist, bg, uOff1, numBlocks);
      this._encodePrefixSum(enc, histBuf, histSize, 0);
      const uOff2 = this._allocUniform((u32, _f, b) => {
        u32[b + 0] = n; u32[b + 1] = shift; u32[b + 2] = numBlocks;
      });
      this._dispatch(enc, this.pipelines.radixScatter, bg, uOff2, numBlocks);
    }
  }

  // GPU stream compaction: selects elements where flagSrc[...] != 0
  // mode=0: inIds ignored, outputs indices k where flagSrc[k] != 0
  // mode=1: outputs inIds[k] where flagSrc[inIds[k]] != 0
  _encodeCompactFlagged(enc, inIds, flagSrc, outIds, n, mode) {
    const prefixBuf = this._ensureBuf('compactPrefix', n * 4);
    const bg = this._bind(this.bgls.compact, [inIds || this.dummyRoBuf, flagSrc, prefixBuf, outIds]);
    const uOff1 = this._allocUniform((u32, _f, b) => { u32[b + 0] = n; u32[b + 1] = mode; });
    this._dispatch(enc, this.pipelines.gatherFlags, bg, uOff1, Math.ceil(n / 256));
    this._encodePrefixSum(enc, prefixBuf, n, 0);
    const uOff2 = this._allocUniform((u32, _f, b) => { u32[b + 0] = n; u32[b + 1] = mode; });
    this._dispatch(enc, this.pipelines.scatterFlagged, bg, uOff2, Math.ceil(n / 256));
  }

  // Core Stage 1 + 2 + 3 running on `inGeom`, `inColorQuat`, optional `inShN`, `inShLabels`.
  // Leaves M surviving points in `gGeom`, `gColorQuat`, `wShN`, `wShLabels` indexed by `activeIdsBuf[0..M-1]`.
  async _runMergeCoreOnDevice({ count, shDim, hasShLabels, bounds, medianR, cfg }) {
    const budget = Math.floor(Number(cfg.maxPoints) || 0);
    const opacityModeId = OPACITY_MODES[cfg.opacityMode] ?? 0;
    const coreSpan = bounds.span;
    const floaterMaxScale = coreSpan > 1e-4 ? coreSpan * cfg.floaterScaleRatio : 1e30;
    const hardMaxScale = coreSpan > 1e-4 ? coreSpan * cfg.hardScaleRatio : 1e30;
    const maxMergedScale = coreSpan > 1e-4 ? coreSpan * cfg.maxMergedScaleRatio : 1e30;
    const boxPad = coreSpan > 1e-4 ? coreSpan * cfg.outlierBoxMargin : 1e30;
    const outLoX = coreSpan > 1e-4 ? bounds.loX - boxPad : -1e30;
    const outHiX = coreSpan > 1e-4 ? bounds.hiX + boxPad : 1e30;
    const outLoY = coreSpan > 1e-4 ? bounds.loY - boxPad : -1e30;
    const outHiY = coreSpan > 1e-4 ? bounds.hiY + boxPad : 1e30;
    const outLoZ = coreSpan > 1e-4 ? bounds.loZ - boxPad : -1e30;
    const outHiZ = coreSpan > 1e-4 ? bounds.hiZ + boxPad : 1e30;

    const inGeom = this.buffers.get('inGeom').buf;
    const inColorQuat = this.buffers.get('inColorQuat').buf;
    const inShN = shDim > 0 ? this.buffers.get('inShN').buf : this.dummyRoBuf;
    const inShLabels = hasShLabels ? this.buffers.get('inShLabels').buf : this.dummyRoBuf;

    // Pre-size shared scan/radix scratch buffers before encoding any passes
    const maxHistN = Math.max(count, 16 * Math.ceil(count / 128));
    this._ensureBuf('radixHist', maxHistN * 4);
    this._ensureBuf('compactPrefix', count * 4);
    this._ensureBuf('scanSums_0', Math.max(4, Math.ceil(maxHistN / 256)) * 4);
    this._ensureBuf('scanSums_1', Math.max(4, Math.ceil(Math.ceil(maxHistN / 256) / 256)) * 4);
    this._ensureBuf('scanSums_2', 64);

    // 1. Stage 1 classify
    const keepMask = this._ensureBuf('keepMask', count * 4);
    const lowAlphaKeys = this._ensureBuf('lowAlphaKeys', count * 4);
    const lowAlphaIdx = this._ensureBuf('lowAlphaIdx', count * 4);
    const counters = this._ensureBuf('counters', 32);
    this.device.queue.writeBuffer(counters, 0, new Uint32Array(8));

    let enc = this.device.createCommandEncoder();
    const bgS1 = this._bind(this.bgls.stage1Classify, [inGeom, inColorQuat, keepMask, lowAlphaKeys, lowAlphaIdx, counters]);
    const uS1 = this._allocUniform((u32, f32, b) => {
      u32[b + 0] = count;
      f32[b + 4] = floaterMaxScale;
      f32[b + 5] = hardMaxScale;
      f32[b + 6] = cfg.floaterMaxAlpha;
      f32[b + 7] = cfg.outlierMaxAlpha;
      f32[b + 8] = cfg.stage1MinAlpha;
      f32[b + 9] = outLoX; f32[b + 10] = outHiX;
      f32[b + 11] = outLoY; f32[b + 12] = outHiY;
      f32[b + 13] = outLoZ; f32[b + 14] = outHiZ;
    });
    this._dispatch(enc, this.pipelines.stage1Classify, bgS1, uS1, Math.ceil(count / 256));
    this._flushUniforms();
    this.device.queue.submit([enc.finish()]);

    const cnt = await this._readbackU32(counters, 5, 's1Counters');
    const hardRemoved = cnt[0];
    const stage1Floater = cnt[1];
    const stage1Outlier = cnt[2];
    let validCount = cnt[3];
    const lowAlphaCount = cnt[4];

    const fracCap = Math.floor(count * cfg.stage1MaxPruneFrac) - (hardRemoved + stage1Floater + stage1Outlier);
    const budgetCap = validCount - budget;
    const maxStage1LowAlpha = Math.max(0, Math.min(fracCap, budgetCap));

    enc = this.device.createCommandEncoder();
    let stage1LowAlpha = 0;
    if (lowAlphaCount > 0 && maxStage1LowAlpha > 0) {
      const toCut = Math.min(lowAlphaCount, maxStage1LowAlpha);
      if (lowAlphaCount > maxStage1LowAlpha) {
        const tmpK = this._ensureBuf('sortKeysB', lowAlphaCount * 4);
        const tmpV = this._ensureBuf('sortValsB', lowAlphaCount * 4);
        this._encodeRadixSort(enc, lowAlphaKeys, lowAlphaIdx, tmpK, tmpV, lowAlphaCount, 32);
      }
      const bgCut = this._bind(this.bgls.clearOrSetMask, [lowAlphaIdx, keepMask]);
      const uCut = this._allocUniform((u32, _f, b) => { u32[b + 0] = toCut; u32[b + 1] = 0; });
      this._dispatch(enc, this.pipelines.clearOrSetMask, bgCut, uCut, Math.ceil(toCut / 256));
      validCount -= toCut;
      stage1LowAlpha = toCut;
    }

    if (validCount <= 0) {
      const fb = Math.min(count, budget);
      if (fb > 0) {
        const bgFb = this._bind(this.bgls.clearOrSetMask, [lowAlphaIdx, keepMask]);
        const uFb = this._allocUniform((u32, _f, b) => { u32[b + 0] = fb; u32[b + 1] = 1; });
        this._dispatch(enc, this.pipelines.clearOrSetMask, bgFb, uFb, Math.ceil(fb / 256));
      }
      validCount = fb;
    }
    const stage1Pruned = count - validCount;
    const N = validCount;
    if (N <= 0) {
      this._flushUniforms();
      this.device.queue.submit([enc.finish()]);
      return { M: 0, activeIdsBuf: null, stage1Pruned, stage1LowAlpha, stage1Floater, stage1Outlier, stage3Merges: 0, rounds: 0 };
    }

    // 2. Compact Stage 1 survivors & initialize working SoA buffers
    const survivorSrcIdx = this._ensureBuf('survivorSrcIdx', N * 4);
    this._encodeCompactFlagged(enc, null, keepMask, survivorSrcIdx, count, 0);

    const klReg = Math.max(1e-10, Math.pow(Math.max(MIN_SCALE, medianR * cfg.klRegScaleRatio), 2));
    const invKlReg = 1.0 / klReg;

    const gGeom = this._ensureBuf('gGeom', N * 32);
    const gColorQuat = this._ensureBuf('gColorQuat', N * 32);
    const gCovNorm = this._ensureBuf('gCovNorm', N * 32);
    const gAlive = this._ensureBuf('gAlive', N * 4);
    const activeIdsA = this._ensureBuf('activeIdsA', N * 4);
    const activeIdsB = this._ensureBuf('activeIdsB', N * 4);
    const wShN = shDim > 0 ? this._ensureBuf('wShN', N * shDim * 4) : this.dummyRwBufA;
    const wShLabels = hasShLabels ? this._ensureBuf('wShLabels', N * 4) : this.dummyRwBufB;

    const bgInit = this._bind(this.bgls.initWorking, [survivorSrcIdx, inGeom, inColorQuat, gGeom, gColorQuat, gCovNorm, gAlive]);
    const uInit = this._allocUniform((u32, f32, b) => {
      u32[b + 0] = N; u32[b + 1] = opacityModeId; f32[b + 2] = invKlReg;
    });
    this._dispatch(enc, this.pipelines.initWorking, bgInit, uInit, Math.ceil(N / 256));

    const bgIds = this._bind(this.bgls.initIdsAndSh, [survivorSrcIdx, inShN, inShLabels, activeIdsA, wShN, wShLabels]);
    const uIds = this._allocUniform((u32, _f, b) => {
      u32[b + 0] = N; u32[b + 1] = shDim; u32[b + 2] = hasShLabels ? 1 : 0;
    });
    this._dispatch(enc, this.pipelines.initIdsAndSh, bgIds, uIds, Math.ceil(N / 256));
    this._flushUniforms();
    this.device.queue.submit([enc.finish()]);

    // 3. Stage 2 & 3 Iterative Rounds
    let activeCount = N;
    let curActive = activeIdsA;
    let nextActive = activeIdsB;

    const tableSize = nextPow2(Math.min(1 << 20, Math.max(1024, N * 2)));
    const tableMask = tableSize - 1;
    const aabbInt = this._ensureBuf('aabbInt', 32);
    const cellKeysA = this._ensureBuf('cellKeysA', N * 4);
    const cellValsA = this._ensureBuf('cellValsA', N * 4);
    const sortKeysB = this._ensureBuf('sortKeysB', N * 4);
    const sortValsB = this._ensureBuf('sortValsB', N * 4);
    const tableKeys = this._ensureBuf('tableKeys', tableSize * 4);
    const tableRange = this._ensureBuf('tableRange', tableSize * 8);
    const sortedSplats = this._ensureBuf('sortedSplats', N * 64);
    const candEdges = this._ensureBuf('candEdges', N * 16);
    const matched = this._ensureBuf('matched', N * 4);
    const nodeMinCost = this._ensureBuf('nodeMinCost', N * 4);
    const nodeMinEdge = this._ensureBuf('nodeMinEdge', N * 4);
    const accPairs = this._ensureBuf('accPairs', N * 8);
    const accCostBits = this._ensureBuf('accCostBits', N * 4);
    const accIdx = this._ensureBuf('accIdx', N * 4);
    const pairWeights = (shDim > 0 || hasShLabels) ? this._ensureBuf('pairWeights', N * 8) : this.dummyRwBufB;
    const numAccBuf = this._ensureBuf('numAccBuf', 16);

    const aabbInitData = new Int32Array([
      0x7FFFFFFF, 0x7FFFFFFF, 0x7FFFFFFF,
      -0x7FFFFFFF, -0x7FFFFFFF, -0x7FFFFFFF,
    ]);
    const zeroU32 = new Uint32Array(4);

    let cellSize = Math.max(medianR * cfg.cellScaleFactor, coreSpan > 1e-4 ? coreSpan / 512 : 1e-4);
    if (!(cellSize > 0) || !Number.isFinite(cellSize)) cellSize = 0.01;
    const maxScaleSq = maxMergedScale < 1e14 ? maxMergedScale * maxMergedScale : 1e28;
    const maxCell = coreSpan > 1e-4 ? coreSpan * 0.12 : 1e30;

    let totalMerges = 0;
    let rounds = 0;

    const bgTable = this._bind(this.bgls.table, [cellKeysA, tableKeys, tableRange]);
    const bgGather = this._bind(this.bgls.gatherSorted, [cellValsA, gGeom, gColorQuat, gCovNorm, sortedSplats]);
    const bgKnn = this._bind(this.bgls.knn, [aabbInt, tableKeys, tableRange, sortedSplats, shDim > 0 ? wShN : this.dummyRoBuf, candEdges]);
    const bgAccept = this._bind(this.bgls.accept, [candEdges, nodeMinEdge, matched, accPairs, accCostBits, accIdx, numAccBuf]);
    const bgMerge = this._bind(this.bgls.merge, [accIdx, accPairs, gGeom, gColorQuat, gCovNorm, gAlive, pairWeights]);
    const bgMergeSh = (shDim > 0 || hasShLabels)
      ? this._bind(this.bgls.mergeSh, [accIdx, accPairs, pairWeights, wShN, wShLabels])
      : null;

    while (activeCount > budget && rounds < cfg.maxRounds) {
      rounds++;
      const needCut = activeCount - budget;
      const roundTarget = rounds >= cfg.maxRounds - 1
        ? needCut
        : Math.min(needCut, Math.max(1, Math.floor(activeCount * cfg.maxRoundMergeFrac)));
      const wgA256 = Math.ceil(activeCount / 256);
      const wgA128 = Math.ceil(activeCount / 128);
      const invH = 1.0 / cellSize;

      this.device.queue.writeBuffer(aabbInt, 0, aabbInitData);
      this.device.queue.writeBuffer(numAccBuf, 0, zeroU32);

      enc = this.device.createCommandEncoder();

      // Active AABB + 30-bit Morton cell keys
      const bgAabb = this._bind(this.bgls.aabb, [curActive, gGeom, aabbInt, cellKeysA, cellValsA]);
      const uAabb = this._allocUniform((u32, f32, b) => {
        u32[b + 0] = activeCount; f32[b + 1] = invH; u32[b + 2] = tableMask;
      });
      this._dispatch(enc, this.pipelines.computeAabb, bgAabb, uAabb, wgA256);
      this._dispatch(enc, this.pipelines.computeCellKeys, bgAabb, uAabb, wgA256);

      // Deterministic 30-bit GPU radix sort
      this._encodeRadixSort(enc, cellKeysA, cellValsA, sortKeysB, sortValsB, activeCount, 30);

      // Open-addressed hash table
      const uTab = this._allocUniform((u32, _f, b) => {
        u32[b + 0] = activeCount; u32[b + 1] = tableSize; u32[b + 2] = tableMask;
      });
      this._dispatch(enc, this.pipelines.clearTable, bgTable, uTab, Math.ceil(tableSize / 256));
      this._dispatch(enc, this.pipelines.buildTableA, bgTable, uTab, wgA256);
      this._dispatch(enc, this.pipelines.buildTableB, bgTable, uTab, wgA256);

      // Gather coalesced AoS sorted splats
      const uGath = this._allocUniform((u32, _f, b) => { u32[b + 0] = activeCount; });
      this._dispatch(enc, this.pipelines.gatherSorted, bgGather, uGath, wgA256);

      // Full 3x3x3 neighborhood Runnalls KL + color cost evaluation
      const relaxScaleGuard = rounds >= cfg.maxRounds - 2;
      const maxDistSq = (cellSize * 2.0) * (cellSize * 2.0);
      const traceLimitNorm = maxScaleSq < 1e20 ? (2.2 * maxScaleSq * invKlReg) : 1e35;
      const uKnn = this._allocUniform((u32, f32, b) => {
        u32[b + 0] = activeCount;
        u32[b + 1] = tableMask;
        u32[b + 2] = shDim;
        u32[b + 3] = cfg.maxCellChecks;
        f32[b + 4] = invH;
        f32[b + 5] = maxDistSq;
        f32[b + 6] = invKlReg;
        f32[b + 7] = traceLimitNorm;
        f32[b + 8] = cfg.geomWeight;
        f32[b + 9] = cfg.colorWeight;
        f32[b + 10] = cfg.shWeight;
        f32[b + 11] = cfg.massPower;
        u32[b + 12] = relaxScaleGuard ? 1 : 0;
      });
      this._dispatch(enc, this.pipelines.findBestNeighbor, bgKnn, uKnn, wgA128);

      // 6 waves of race-free 32-bit atomic local-minimum matching
      const bgMatch = this._bind(this.bgls.match, [curActive, candEdges, matched, nodeMinCost, nodeMinEdge]);
      const uMatch = this._allocUniform((u32, _f, b) => { u32[b + 0] = activeCount; });
      this._dispatch(enc, this.pipelines.resetMatched, bgMatch, uMatch, wgA256);
      for (let wave = 0; wave < 6; wave++) {
        this._dispatch(enc, this.pipelines.resetNodeBest, bgMatch, uMatch, wgA256);
        this._dispatch(enc, this.pipelines.proposeMinCost, bgMatch, uMatch, wgA256);
        this._dispatch(enc, this.pipelines.proposeMinEdge, bgMatch, uMatch, wgA256);
        this._dispatch(enc, this.pipelines.acceptMinEdge, bgAccept, uMatch, wgA256);
      }

      this._flushUniforms();
      this.device.queue.submit([enc.finish()]);

      const numAccepted = (await this._readbackU32(numAccBuf, 1, 'numAcc'))[0];
      if (numAccepted === 0) {
        cellSize = Math.min(maxCell, cellSize * cfg.cellGrowthFactor * 1.4);
        continue;
      }

      const mergedThisRound = Math.min(numAccepted, roundTarget);
      const useOrder = numAccepted > roundTarget;

      enc = this.device.createCommandEncoder();
      if (useOrder) {
        this._encodeRadixSort(enc, accCostBits, accIdx, sortKeysB, sortValsB, numAccepted, 32);
      }

      const uMerge = this._allocUniform((u32, f32, b) => {
        u32[b + 0] = mergedThisRound;
        u32[b + 1] = useOrder ? 1 : 0;
        u32[b + 2] = opacityModeId;
        u32[b + 3] = (shDim > 0 || hasShLabels) ? 1 : 0;
        f32[b + 4] = cfg.opacityBoost;
        f32[b + 5] = relaxScaleGuard ? hardMaxScale : maxMergedScale;
        f32[b + 6] = klReg;
        f32[b + 7] = invKlReg;
      });
      this._dispatch(enc, this.pipelines.mergePairs, bgMerge, uMerge, Math.ceil(mergedThisRound / 128));

      if (bgMergeSh) {
        const uSh = this._allocUniform((u32, _f, b) => {
          u32[b + 0] = mergedThisRound;
          u32[b + 1] = useOrder ? 1 : 0;
          u32[b + 2] = shDim;
          u32[b + 3] = hasShLabels ? 1 : 0;
        });
        this._dispatch(enc, this.pipelines.mergePairsSh, bgMergeSh, uSh, Math.ceil(mergedThisRound / 128));
      }

      // Compact surviving activeIds
      this._encodeCompactFlagged(enc, curActive, gAlive, nextActive, activeCount, 1);
      this._flushUniforms();
      this.device.queue.submit([enc.finish()]);

      const tmp = curActive; curActive = nextActive; nextActive = tmp;
      activeCount -= mergedThisRound;
      totalMerges += mergedThisRound;

      if (mergedThisRound < Math.floor(roundTarget * 0.4)) {
        cellSize = Math.min(maxCell, cellSize * cfg.cellGrowthFactor * 1.35);
      } else if (mergedThisRound < Math.floor(roundTarget * 0.85)) {
        cellSize = Math.min(maxCell, cellSize * cfg.cellGrowthFactor);
      } else {
        cellSize = Math.min(maxCell, cellSize * 1.25);
      }
    }

    // 4. Exact budget convergence fallback: keep highest-mass `budget` Gaussians
    if (activeCount > budget) {
      enc = this.device.createCommandEncoder();
      const bgMk = this._bind(this.bgls.massKey, [curActive, gGeom, cellKeysA, cellValsA]);
      const uMk = this._allocUniform((u32, _f, b) => { u32[b + 0] = activeCount; });
      this._dispatch(enc, this.pipelines.gatherMassKeys, bgMk, uMk, Math.ceil(activeCount / 256));
      this._encodeRadixSort(enc, cellKeysA, cellValsA, sortKeysB, sortValsB, activeCount, 32);
      const toDrop = activeCount - budget;
      enc.copyBufferToBuffer(cellValsA, toDrop * 4, curActive, 0, budget * 4);
      this._flushUniforms();
      this.device.queue.submit([enc.finish()]);
      activeCount = budget;
    }

    return {
      M: activeCount,
      activeIdsBuf: curActive,
      stage1Pruned,
      stage1LowAlpha,
      stage1Floater,
      stage1Outlier,
      stage3Merges: totalMerges,
      rounds,
      coreSpan,
    };
  }

  _enqueue(fn) {
    const run = this._chain.then(fn, fn);
    this._chain = run.catch(() => {});
    return run;
  }

  // Pack SoA host arrays into interleaved inGeom / inColorQuat GPU buffers
  _uploadSoaInput({ count, pos, scale, logScale, quat, rgb, alpha, shN, shDim, shStride, shLabels }) {
    const geomHost = new Float32Array(count * 8);
    const cqHost = new Float32Array(count * 8);
    for (let i = 0; i < count; i++) {
      const p3 = i * 3, p4 = i * 4, d8 = i * 8;
      geomHost[d8 + 0] = pos[p3];
      geomHost[d8 + 1] = pos[p3 + 1];
      geomHost[d8 + 2] = pos[p3 + 2];
      geomHost[d8 + 3] = alpha[i];
      if (scale) {
        geomHost[d8 + 4] = scale[p3];
        geomHost[d8 + 5] = scale[p3 + 1];
        geomHost[d8 + 6] = scale[p3 + 2];
      } else {
        geomHost[d8 + 4] = Math.exp(logScale[p3]);
        geomHost[d8 + 5] = Math.exp(logScale[p3 + 1]);
        geomHost[d8 + 6] = Math.exp(logScale[p3 + 2]);
      }
      cqHost[d8 + 0] = quat[p4];
      cqHost[d8 + 1] = quat[p4 + 1];
      cqHost[d8 + 2] = quat[p4 + 2];
      cqHost[d8 + 3] = quat[p4 + 3];
      cqHost[d8 + 4] = rgb[p3];
      cqHost[d8 + 5] = rgb[p3 + 1];
      cqHost[d8 + 6] = rgb[p3 + 2];
    }
    const inGeom = this._ensureBuf('inGeom', geomHost.byteLength);
    const inColorQuat = this._ensureBuf('inColorQuat', cqHost.byteLength);
    this.device.queue.writeBuffer(inGeom, 0, geomHost);
    this.device.queue.writeBuffer(inColorQuat, 0, cqHost);

    if (shDim > 0 && shN) {
      let denseSh = shN;
      if (shStride > 0 && shStride !== shDim) {
        denseSh = new Float32Array(count * shDim);
        for (let i = 0; i < count; i++) {
          const sb = i * shStride, db = i * shDim;
          for (let d = 0; d < shDim; d++) denseSh[db + d] = shN[sb + d];
        }
      }
      const inShN = this._ensureBuf('inShN', count * shDim * 4);
      this.device.queue.writeBuffer(inShN, 0, denseSh.subarray(0, count * shDim));
    }
    if (shLabels) {
      const inShLabels = this._ensureBuf('inShLabels', count * 4);
      this.device.queue.writeBuffer(inShLabels, 0, shLabels.subarray(0, count));
    }
  }

  // Read back dense vec4 arrays from GPU (shared by mergeSoaFrame & viewer preview)
  async _packAndReadDenseVec4(M, activeIdsBuf, shDim, hasShLabels) {
    const gGeom = this.buffers.get('gGeom').buf;
    const gColorQuat = this.buffers.get('gColorQuat').buf;
    const outPosAlpha = this._ensureBuf('outPosAlpha', M * 16);
    const outScalePad = this._ensureBuf('outScalePad', M * 16);
    const outQuat = this._ensureBuf('outQuat', M * 16);
    const outRgbPad = this._ensureBuf('outRgbPad', M * 16);

    const enc = this.device.createCommandEncoder();
    const bgPack = this._bind(this.bgls.packDense, [activeIdsBuf, gGeom, gColorQuat, outPosAlpha, outScalePad, outQuat, outRgbPad]);
    const uPack = this._allocUniform((u32, _f, b) => {
      u32[b + 0] = M; u32[b + 1] = shDim; u32[b + 2] = hasShLabels ? 1 : 0;
    });
    this._dispatch(enc, this.pipelines.packDenseVec4, bgPack, uPack, Math.ceil(M / 256));

    const bytesVec4 = M * 16;
    const shBytes = shDim > 0 ? M * shDim * 4 : 0;
    const lblBytes = hasShLabels ? M * 4 : 0;
    if (shDim > 0 || hasShLabels) {
      const wShN = shDim > 0 ? this.buffers.get('wShN').buf : this.dummyRoBuf;
      const wShLabels = hasShLabels ? this.buffers.get('wShLabels').buf : this.dummyRoBuf;
      const outShN = shDim > 0 ? this._ensureBuf('outShN', shBytes) : this.dummyRwBufA;
      const outShLabels = hasShLabels ? this._ensureBuf('outShLabels', lblBytes) : this.dummyRwBufB;
      const bgPackSh = this._bind(this.bgls.packDenseSh, [activeIdsBuf, wShN, wShLabels, outShN, outShLabels]);
      this._dispatch(enc, this.pipelines.packDenseSh, bgPackSh, uPack, Math.ceil(M / 256));
    }

    const totalRead = bytesVec4 * 4 + shBytes + lblBytes;
    const rb = this._ensureReadback('denseOut', totalRead);
    let off = 0;
    enc.copyBufferToBuffer(outPosAlpha, 0, rb, off, bytesVec4); off += bytesVec4;
    enc.copyBufferToBuffer(outScalePad, 0, rb, off, bytesVec4); off += bytesVec4;
    enc.copyBufferToBuffer(outQuat, 0, rb, off, bytesVec4); off += bytesVec4;
    enc.copyBufferToBuffer(outRgbPad, 0, rb, off, bytesVec4); off += bytesVec4;
    if (shBytes > 0) {
      enc.copyBufferToBuffer(this.buffers.get('outShN').buf, 0, rb, off, shBytes);
      off += shBytes;
    }
    if (lblBytes > 0) {
      enc.copyBufferToBuffer(this.buffers.get('outShLabels').buf, 0, rb, off, lblBytes);
    }

    this._flushUniforms();
    this.device.queue.submit([enc.finish()]);
    await rb.mapAsync(GPUMapMode.READ, 0, totalRead);
    const mapped = rb.getMappedRange(0, totalRead);
    const posAlpha = new Float32Array(mapped.slice(0, bytesVec4));
    const scalePad = new Float32Array(mapped.slice(bytesVec4, bytesVec4 * 2));
    const quat = new Float32Array(mapped.slice(bytesVec4 * 2, bytesVec4 * 3));
    const rgbPad = new Float32Array(mapped.slice(bytesVec4 * 3, bytesVec4 * 4));
    let shN = null;
    let shLabels = null;
    let cur = bytesVec4 * 4;
    if (shBytes > 0) {
      shN = new Float32Array(mapped.slice(cur, cur + shBytes));
      cur += shBytes;
    }
    if (lblBytes > 0) {
      shLabels = new Uint32Array(mapped.slice(cur, cur + lblBytes));
    }
    rb.unmap();
    return { posAlpha, scalePad, quat, rgbPad, shN, shLabels };
  }

  /**
   * General SoA moment-matching merge on WebGPU (compatible with `MomentMergeCore.mergeGaussiansToBudget`).
   */
  mergeSoaFrame({
    count,
    pos,
    scale = null,
    logScale = null,
    quat,
    rgb,
    alpha,
    shN = null,
    shDim = 0,
    shStride = 0,
    shLabels = null,
    maxPoints = 0,
    ...opts
  }) {
    return this._enqueue(async () => {
      if (this.lost) throw new Error('WebGPU device lost');
      const t0 = performance.now();
      const cfg = { ...WEBGPU_MERGE_DEFAULTS, ...opts, maxPoints };
      const budget = Math.floor(Number(maxPoints) || 0);
      const activeShDim = shN && shDim > 0 ? shDim : 0;
      const inShStride = activeShDim > 0 ? (shStride > 0 ? shStride : activeShDim) : 0;

      if (!(budget > 0) || count <= budget) {
        const outPos = new Float32Array(count * 3);
        const outScale = new Float32Array(count * 3);
        const outLogScale = new Float32Array(count * 3);
        const outQuat = new Float32Array(count * 4);
        const outRgb = new Float32Array(count * 3);
        const outAlpha = new Float32Array(count);
        const outShN = activeShDim > 0 ? new Float32Array(count * activeShDim) : null;
        const outShLabels = shLabels ? new Uint32Array(count) : null;
        outPos.set(pos.subarray(0, count * 3));
        outRgb.set(rgb.subarray(0, count * 3));
        outAlpha.set(alpha.subarray(0, count));
        if (outShLabels) outShLabels.set(shLabels.subarray(0, count));
        for (let i = 0; i < count; i++) {
          const p3 = i * 3, p4 = i * 4;
          const sx = scale ? Math.max(MIN_SCALE, scale[p3]) : Math.max(MIN_SCALE, Math.exp(logScale[p3]));
          const sy = scale ? Math.max(MIN_SCALE, scale[p3 + 1]) : Math.max(MIN_SCALE, Math.exp(logScale[p3 + 1]));
          const sz = scale ? Math.max(MIN_SCALE, scale[p3 + 2]) : Math.max(MIN_SCALE, Math.exp(logScale[p3 + 2]));
          outScale[p3] = sx; outScale[p3 + 1] = sy; outScale[p3 + 2] = sz;
          outLogScale[p3] = Math.log(sx); outLogScale[p3 + 1] = Math.log(sy); outLogScale[p3 + 2] = Math.log(sz);
          const qw = quat[p4], qx = quat[p4 + 1], qy = quat[p4 + 2], qz = quat[p4 + 3];
          const ql = Math.hypot(qw, qx, qy, qz) || 1;
          outQuat[p4] = qw / ql; outQuat[p4 + 1] = qx / ql; outQuat[p4 + 2] = qy / ql; outQuat[p4 + 3] = qz / ql;
          if (outShN) {
            const sBase = i * inShStride, dBase = i * activeShDim;
            for (let d = 0; d < activeShDim; d++) outShN[dBase + d] = shN[sBase + d];
          }
        }
        return {
          count,
          pos: outPos,
          scale: outScale,
          logScale: outLogScale,
          quat: outQuat,
          rgb: outRgb,
          alpha: outAlpha,
          shN: outShN,
          shLabels: outShLabels,
          stats: {
            backend: 'webgpu',
            adapterLabel: this.adapterLabel,
            inputCount: count,
            outputCount: count,
            targetBudget: budget,
            stage1Pruned: 0,
            stage3Merges: 0,
            rounds: 0,
            elapsedMs: +(performance.now() - t0).toFixed(2),
          },
        };
      }

      const bounds = estimateCoreBoundsFromSoa(count, pos, alpha);
      const medianR = estimateMedianRadiusFromSoa(count, scale, logScale, alpha, bounds.span);
      this._uploadSoaInput({ count, pos, scale, logScale, quat, rgb, alpha, shN, shDim: activeShDim, shStride: inShStride, shLabels });

      const core = await this._runMergeCoreOnDevice({
        count,
        shDim: activeShDim,
        hasShLabels: Boolean(shLabels),
        bounds,
        medianR,
        cfg,
      });

      const M = core.M;
      const outPos = new Float32Array(M * 3);
      const outScale = new Float32Array(M * 3);
      const outLogScale = new Float32Array(M * 3);
      const outQuat = new Float32Array(M * 4);
      const outRgb = new Float32Array(M * 3);
      const outAlpha = new Float32Array(M);
      let outShN = null;
      let outShLabels = null;

      if (M > 0) {
        const dense = await this._packAndReadDenseVec4(M, core.activeIdsBuf, activeShDim, Boolean(shLabels));
        outQuat.set(dense.quat);
        outShN = dense.shN;
        outShLabels = dense.shLabels;
        for (let i = 0; i < M; i++) {
          const p3 = i * 3, p4 = i * 4;
          outPos[p3] = dense.posAlpha[p4];
          outPos[p3 + 1] = dense.posAlpha[p4 + 1];
          outPos[p3 + 2] = dense.posAlpha[p4 + 2];
          outAlpha[i] = dense.posAlpha[p4 + 3];
          const sx = dense.scalePad[p4], sy = dense.scalePad[p4 + 1], sz = dense.scalePad[p4 + 2];
          outScale[p3] = sx; outScale[p3 + 1] = sy; outScale[p3 + 2] = sz;
          outLogScale[p3] = Math.log(sx); outLogScale[p3 + 1] = Math.log(sy); outLogScale[p3 + 2] = Math.log(sz);
          outRgb[p3] = dense.rgbPad[p4]; outRgb[p3 + 1] = dense.rgbPad[p4 + 1]; outRgb[p3 + 2] = dense.rgbPad[p4 + 2];
        }
      }

      return {
        count: M,
        pos: outPos,
        scale: outScale,
        logScale: outLogScale,
        quat: outQuat,
        rgb: outRgb,
        alpha: outAlpha,
        shN: outShN,
        shLabels: outShLabels,
        stats: {
          backend: 'webgpu',
          adapterLabel: this.adapterLabel,
          inputCount: count,
          outputCount: M,
          targetBudget: budget,
          stage1Pruned: core.stage1Pruned,
          stage1LowAlpha: core.stage1LowAlpha,
          stage1Floater: core.stage1Floater,
          stage1Outlier: core.stage1Outlier,
          stage3Merges: core.stage3Merges,
          rounds: core.rounds,
          coreSpan: core.coreSpan,
          elapsedMs: +(performance.now() - t0).toFixed(2),
          opacityMode: cfg.opacityMode,
          geomWeight: cfg.geomWeight,
          colorWeight: cfg.colorWeight,
        },
      };
    });
  }

  // Upload raw 4DV1 frame and decode directly on WebGPU
  async _decode4dv1OnGpu(rawBytes) {
    const view = new DataView(rawBytes.buffer, rawBytes.byteOffset, rawBytes.byteLength);
    if (rawBytes.byteLength < 32 || view.getUint32(0, true) !== CHUNK4DV_MAGIC) {
      throw new Error('无效的 4DV1 帧头');
    }
    const count = view.getUint32(4, true);
    const chunkCount = view.getUint32(8, true);
    const shBands = view.getUint8(12);
    const flags = view.getUint8(13);
    const chunkFloats = view.getUint8(14);
    const shCoeffs = SH_BAND_COEFFS[shBands];
    if (!(count > 0) || chunkCount !== Math.ceil(count / 256) || chunkFloats !== 20 || shCoeffs === undefined) {
      throw new Error('4DV1 帧头字段无效');
    }
    const shDim = shCoeffs * 3;
    const chunksBytes = chunkCount * 80;
    const packedBytes = count * 16;
    const rawShBytes = count * shDim;
    const expected = 32 + chunksBytes + packedBytes + rawShBytes;
    if (rawBytes.byteLength < expected) throw new Error('4DV1 帧数据被截断');

    const chunksBuf = this._ensureBuf('raw4dvChunks', chunksBytes);
    const packedBuf = this._ensureBuf('raw4dvPacked', packedBytes);
    const rawShBuf = shDim > 0 ? this._ensureBuf('raw4dvSh', align4(rawShBytes)) : this.dummyRoBuf;
    const inGeom = this._ensureBuf('inGeom', count * 32);
    const inColorQuat = this._ensureBuf('inColorQuat', count * 32);
    const inShN = shDim > 0 ? this._ensureBuf('inShN', count * shDim * 4) : this.dummyRwBufA;
    const counters = this._ensureBuf('counters', 32);

    this.device.queue.writeBuffer(chunksBuf, 0, rawBytes, 32, chunksBytes);
    this.device.queue.writeBuffer(packedBuf, 0, rawBytes, 32 + chunksBytes, packedBytes);
    if (shDim > 0) {
      const shSlice = rawBytes.subarray(32 + chunksBytes + packedBytes, 32 + chunksBytes + packedBytes + rawShBytes);
      const padLen = align4(rawShBytes);
      if (padLen === rawShBytes) {
        this.device.queue.writeBuffer(rawShBuf, 0, shSlice);
      } else {
        const padded = new Uint8Array(padLen);
        padded.set(shSlice);
        this.device.queue.writeBuffer(rawShBuf, 0, padded);
      }
    }
    this.device.queue.writeBuffer(counters, 0, new Uint32Array(8));

    const enc = this.device.createCommandEncoder();
    const bg = this._bind(this.bgls.decode4dv1, [chunksBuf, packedBuf, rawShBuf, inGeom, inColorQuat, inShN, counters]);
    const uDec = this._allocUniform((u32, _f, b) => { u32[b + 0] = count; u32[b + 1] = shDim; });
    this._dispatch(enc, this.pipelines.decode4dv1, bg, uDec, Math.ceil(count / 256));
    this._flushUniforms();
    this.device.queue.submit([enc.finish()]);

    const visibleCount = (await this._readbackU32(counters, 1, 'visCnt'))[0];
    return { count, chunkCount, shBands, shCoeffs, shDim, flags, antialiased: (flags & 2) !== 0, visibleCount };
  }

  /**
   * Full GPU v4 4DV1 pipeline: raw 4DV1 -> GPU decode -> GPU merge -> GPU 30-bit Morton -> GPU 4DV1 pack.
   * When `deletedState` marks SPLAT_DELETED points, they are stripped before isolated-outlier filtering and merge.
   */
  merge4dv1Frame(rawInput, { maxPoints = 0, deletedState = null, ...opts } = {}) {
    return this._enqueue(async () => {
      if (this.lost) throw new Error('WebGPU device lost');
      const t0 = performance.now();
      const rawBytes = rawInput instanceof Uint8Array ? rawInput : new Uint8Array(rawInput);
      const cfg = { ...WEBGPU_MERGE_DEFAULTS, ...opts, maxPoints };
      const budget = Math.floor(Number(maxPoints) || 0);

      const view = new DataView(rawBytes.buffer, rawBytes.byteOffset, rawBytes.byteLength);
      if (rawBytes.byteLength < 32 || view.getUint32(0, true) !== CHUNK4DV_MAGIC) {
        throw new Error('无效的 4DV1 帧头');
      }
      const inCount = view.getUint32(4, true);
      const filterIso = Boolean(opts.filterIsolated);
      const deletedCount = countDeletedFlags(deletedState, inCount);
      if (deletedCount >= inCount) {
        throw new Error('清理后剩余 0 个点');
      }
      if (deletedCount === 0 && !filterIso && (!(budget > 0) || inCount <= budget)) {
        return {
          frameBuf: rawBytes,
          inPoints: inCount,
          cleanedPoints: inCount,
          deletedPoints: 0,
          outPoints: inCount,
          pruned: false,
          stats: { backend: 'webgpu', adapterLabel: this.adapterLabel, elapsedMs: +(performance.now() - t0).toFixed(2) },
        };
      }

      let dec;
      let bounds;
      let medianR;
      let effBudget = budget;
      let cleanedCount = inCount;
      let runMergeCore = true;
      let directSoa = null;
      if (filterIso || deletedCount > 0) {
        const cpuDec = decode4dv1CpuForWebgpu(rawBytes, deletedCount > 0 ? deletedState : null);
        cleanedCount = cpuDec.count;
        let isoRemoved = 0;
        if (filterIso) {
          const iso = buildIsolatedOutlierMask({ count: cpuDec.count, pos: cpuDec.pos, alpha: cpuDec.alpha });
          if (iso) {
            isoRemoved = iso.removed;
            for (let i = 0; i < cpuDec.count; i++) if (!iso.keepMask[i]) cpuDec.alpha[i] = 0;
          }
        }
        let vis = 0;
        for (let i = 0; i < cpuDec.count; i++) if (cpuDec.alpha[i] >= MIN_VISIBLE_ALPHA) vis++;
        if (deletedCount === 0 && budget > 0 && vis <= budget && isoRemoved === 0) {
          return {
            frameBuf: rawBytes,
            inPoints: inCount,
            cleanedPoints: inCount,
            deletedPoints: 0,
            outPoints: inCount,
            pruned: false,
            stats: { backend: 'webgpu', adapterLabel: this.adapterLabel, elapsedMs: +(performance.now() - t0).toFixed(2) },
          };
        }
        if (vis <= 0) throw new Error('清理后剩余 0 个点');
        effBudget = budget > 0 ? Math.min(budget, vis) : vis;
        cfg.maxPoints = effBudget;
        if (!(budget > 0) || (vis <= budget && isoRemoved === 0)) {
          // Clean-only (no budget merge needed): upload directly to gGeom/gColorQuat/wShN and pack on GPU without Stage 1 prune
          runMergeCore = false;
          directSoa = cpuDec;
        }
        bounds = estimateCoreBoundsFromSoa(cpuDec.count, cpuDec.pos, cpuDec.alpha);
        medianR = estimateMedianRadiusFromSoa(cpuDec.count, null, cpuDec.logScale, cpuDec.alpha, bounds.span);
        this._uploadSoaInput({ ...cpuDec, shStride: cpuDec.shDim });
        dec = { count: cpuDec.count, origCount: inCount, shBands: cpuDec.shBands, shDim: cpuDec.shDim, flags: cpuDec.flags };
      } else {
        dec = await this._decode4dv1OnGpu(rawBytes);
        dec.origCount = dec.count;
        if (dec.visibleCount <= budget) {
          return {
            frameBuf: rawBytes,
            inPoints: dec.count,
            cleanedPoints: dec.count,
            deletedPoints: 0,
            outPoints: dec.count,
            pruned: false,
            stats: { backend: 'webgpu', adapterLabel: this.adapterLabel, elapsedMs: +(performance.now() - t0).toFixed(2) },
          };
        }
        const sampled = sample4dv1BoundsAndRadius(rawBytes, dec.count, dec.chunkCount);
        bounds = sampled.bounds;
        medianR = sampled.medianR;
      }

      let core;
      if (runMergeCore) {
        core = await this._runMergeCoreOnDevice({
          count: dec.count,
          shDim: dec.shDim,
          hasShLabels: false,
          bounds,
          medianR,
          cfg,
        });
      } else {
        const N = directSoa.count;
        const gGeom = this._ensureBuf('gGeom', N * 32);
        const gColorQuat = this._ensureBuf('gColorQuat', N * 32);
        const gCovNorm = this._ensureBuf('gCovNorm', N * 32);
        const gAlive = this._ensureBuf('gAlive', N * 4);
        const activeIdsA = this._ensureBuf('activeIdsA', N * 4);
        const survivorSrcIdx = this._ensureBuf('survivorSrcIdx', N * 4);
        const wShN = dec.shDim > 0 ? this._ensureBuf('wShN', N * dec.shDim * 4) : this.dummyRwBufA;
        const wShLabels = this.dummyRwBufB;
        const seqIds = new Uint32Array(N);
        for (let i = 0; i < N; i++) seqIds[i] = i;
        this.device.queue.writeBuffer(survivorSrcIdx, 0, seqIds);
        const inGeom = this.buffers.get('inGeom').buf;
        const inColorQuat = this.buffers.get('inColorQuat').buf;
        const inShN = dec.shDim > 0 ? this.buffers.get('inShN').buf : this.dummyRoBuf;
        const encInit = this.device.createCommandEncoder();
        const bgInit = this._bind(this.bgls.initWorking, [survivorSrcIdx, inGeom, inColorQuat, gGeom, gColorQuat, gCovNorm, gAlive]);
        const uInit = this._allocUniform((u32, f32, b) => { u32[b + 0] = N; u32[b + 1] = 0; f32[b + 2] = 1.0; });
        this._dispatch(encInit, this.pipelines.initWorking, bgInit, uInit, Math.ceil(N / 256));
        const bgIds = this._bind(this.bgls.initIdsAndSh, [survivorSrcIdx, inShN, this.dummyRoBuf, activeIdsA, wShN, wShLabels]);
        const uIds = this._allocUniform((u32, _f, b) => { u32[b + 0] = N; u32[b + 1] = dec.shDim; u32[b + 2] = 0; });
        this._dispatch(encInit, this.pipelines.initIdsAndSh, bgIds, uIds, Math.ceil(N / 256));
        this._flushUniforms();
        this.device.queue.submit([encInit.finish()]);
        core = { M: N, activeIdsBuf: activeIdsA, stage1Pruned: 0, stage3Merges: 0, rounds: 0 };
      }

      const M = core.M;
      if (M <= 0) {
        throw new Error('合并后剩余 0 个点');
      }

      // GPU 30-bit Morton order + 256-thread/chunk 4DV1 pack
      const outChunkCount = Math.ceil(M / 256);
      const outChunksBytes = outChunkCount * 80;
      const outPackedBytes = M * 16;
      const outShBytes = M * dec.shDim;
      const outShWords = dec.shDim > 0 ? Math.ceil(outShBytes / 4) : 0;
      const outShPaddedBytes = outShWords * 4;
      const outTotalBytes = 32 + outChunksBytes + outPackedBytes + outShBytes;

      const gGeom = this.buffers.get('gGeom').buf;
      const gColorQuat = this.buffers.get('gColorQuat').buf;
      const wShN = dec.shDim > 0 ? this.buffers.get('wShN').buf : this.dummyRoBuf;
      const aabbInt = this._ensureBuf('aabbInt', 32);
      const mKeysA = this._ensureBuf('cellKeysA', M * 4);
      const mValsA = this._ensureBuf('cellValsA', M * 4);
      const mKeysB = this._ensureBuf('sortKeysB', M * 4);
      const mValsB = this._ensureBuf('sortValsB', M * 4);
      const chunksOut = this._ensureBuf('out4dvChunks', outChunksBytes);
      const packedOut = this._ensureBuf('out4dvPacked', outPackedBytes);
      const shOutBuf = dec.shDim > 0 ? this._ensureBuf('out4dvSh', outShPaddedBytes) : this.dummyRwBufA;

      this.device.queue.writeBuffer(aabbInt, 0, new Int32Array([
        0x7FFFFFFF, 0x7FFFFFFF, 0x7FFFFFFF,
        -0x7FFFFFFF, -0x7FFFFFFF, -0x7FFFFFFF,
      ]));

      const enc = this.device.createCommandEncoder();
      const wgM = Math.ceil(M / 256);
      const bgAabb = this._bind(this.bgls.aabb, [core.activeIdsBuf, gGeom, aabbInt, mKeysA, mValsA]);
      const uAabb = this._allocUniform((u32, _f, b) => { u32[b + 0] = M; });
      this._dispatch(enc, this.pipelines.computeAabb, bgAabb, uAabb, wgM);
      this._dispatch(enc, this.pipelines.computeMorton30Aabb, bgAabb, uAabb, wgM);
      this._encodeRadixSort(enc, mKeysA, mValsA, mKeysB, mValsB, M, 30);

      const bgPack = this._bind(this.bgls.pack4dv1, [mValsA, gGeom, gColorQuat, wShN, chunksOut, packedOut, shOutBuf]);
      const uPack = this._allocUniform((u32, _f, b) => {
        u32[b + 0] = M; u32[b + 1] = dec.shBands; u32[b + 2] = dec.shDim;
      });
      this._dispatch(enc, this.pipelines.pack4dv1Chunks, bgPack, uPack, outChunkCount);

      if (dec.shDim > 0 && outShWords > 0) {
        const bgSh = this._bind(this.bgls.packSh, [mValsA, chunksOut, wShN, shOutBuf]);
        const uSh = this._allocUniform((u32, _f, b) => {
          u32[b + 0] = M; u32[b + 1] = dec.shDim; u32[b + 2] = outShWords;
        });
        this._dispatch(enc, this.pipelines.pack4dv1ShWords, bgSh, uSh, Math.ceil(outShWords / 256));
      }

      const payloadCopyBytes = outChunksBytes + outPackedBytes + outShPaddedBytes;
      const rb = this._ensureReadback('out4dvRb', payloadCopyBytes);
      let off = 0;
      enc.copyBufferToBuffer(chunksOut, 0, rb, off, outChunksBytes); off += outChunksBytes;
      enc.copyBufferToBuffer(packedOut, 0, rb, off, outPackedBytes); off += outPackedBytes;
      if (outShPaddedBytes > 0) {
        enc.copyBufferToBuffer(shOutBuf, 0, rb, off, outShPaddedBytes);
      }

      this._flushUniforms();
      this.device.queue.submit([enc.finish()]);
      await rb.mapAsync(GPUMapMode.READ, 0, payloadCopyBytes);
      const mapped = new Uint8Array(rb.getMappedRange(0, payloadCopyBytes));

      const frameBuf = new Uint8Array(outTotalBytes);
      const outView = new DataView(frameBuf.buffer);
      outView.setUint32(0, CHUNK4DV_MAGIC, true);
      outView.setUint32(4, M, true);
      outView.setUint32(8, outChunkCount, true);
      outView.setUint8(12, dec.shBands);
      outView.setUint8(13, dec.flags & 2);
      outView.setUint8(14, 20);
      outView.setUint8(15, 0);
      frameBuf.set(mapped.subarray(0, outChunksBytes + outPackedBytes + outShBytes), 32);
      rb.unmap();

      return {
        frameBuf,
        inPoints: inCount,
        cleanedPoints: cleanedCount,
        deletedPoints: deletedCount,
        outPoints: M,
        pruned: M < inCount,
        stats: {
          backend: 'webgpu',
          adapterLabel: this.adapterLabel,
          inputCount: inCount,
          cleanedCount,
          deletedCount,
          outputCount: M,
          targetBudget: budget,
          stage1Pruned: core.stage1Pruned,
          stage3Merges: core.stage3Merges,
          rounds: core.rounds,
          elapsedMs: +(performance.now() - t0).toFixed(2),
        },
      };
    });
  }

  /**
   * Real-time Viewer Preview fast path: outputs Float textures ready for `ARGaussianRenderer.uploadStaticSlot`.
   * Respects `deletedState` (SPLAT_DELETED bit 8) across 4DV1, SOG2, and PLY before isolated filtering and merge.
   */
  mergeFrameForViewer({ codec, buffer, maxPoints, filterIsolated = false, deletedState = null, cameraBack = [0, 0, 1], mergeOpts = {} }) {
    return this._enqueue(async () => {
      if (this.lost) throw new Error('WebGPU device lost');
      const t0 = performance.now();
      const cfg = { ...WEBGPU_MERGE_DEFAULTS, ...mergeOpts, maxPoints };
      const budget = Math.floor(Number(maxPoints) || 0);
      const hasDeletedInput = Boolean(deletedState && countDeletedFlags(deletedState, deletedState.length) > 0);
      let M = 0;
      let dense = null;
      let directDecoded = null;
      let shCoeffs = 0;
      let shDim = 0;
      let antialiased = false;
      let coreStats = null;

      if (codec === 'chunk-4dv' && !filterIsolated && !hasDeletedInput) {
        const rawBytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
        const dec = await this._decode4dv1OnGpu(rawBytes);
        shCoeffs = dec.shCoeffs;
        shDim = dec.shDim;
        antialiased = dec.antialiased;
        const { bounds, medianR } = sample4dv1BoundsAndRadius(rawBytes, dec.count, dec.chunkCount);
        const core = await this._runMergeCoreOnDevice({
          count: dec.count,
          shDim,
          hasShLabels: false,
          bounds,
          medianR,
          cfg,
        });
        M = core.M;
        coreStats = {
          inputCount: dec.count,
          cleanedCount: dec.count,
          deletedCount: 0,
          outputCount: M,
          stage1Pruned: core.stage1Pruned,
          stage3Merges: core.stage3Merges,
          rounds: core.rounds,
        };
        if (M > 0) dense = await this._packAndReadDenseVec4(M, core.activeIdsBuf, shDim, false);
      } else {
        const stateArg = hasDeletedInput ? deletedState : null;
        let decoded;
        if (codec === 'chunk-4dv') {
          const rawBytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
          decoded = decode4dv1CpuForWebgpu(rawBytes, stateArg);
        } else if (codec === 'sog-quantized') {
          decoded = decodeSog2Frame(buffer, Boolean(filterIsolated), stateArg);
        } else {
          decoded = decodePlyFrame(buffer, stateArg);
        }
        if (decoded.count <= 0) {
          throw new Error('清理后剩余 0 个点，无法合并预览');
        }
        let isoRemoved = 0;
        if (filterIsolated) {
          const iso = buildIsolatedOutlierMask({ count: decoded.count, pos: decoded.pos, alpha: decoded.alpha });
          if (iso) {
            isoRemoved = iso.removed;
            for (let i = 0; i < decoded.count; i++) if (!iso.keepMask[i]) decoded.alpha[i] = 0;
          }
        }
        shCoeffs = decoded.shCoeffs || 0;
        shDim = decoded.shDim || 0;
        antialiased = decoded.antialiased;

        let visibleCount = 0;
        for (let i = 0; i < decoded.count; i++) {
          if (decoded.alpha[i] >= MIN_VISIBLE_ALPHA) visibleCount++;
        }

        if (!(budget > 0) || (visibleCount <= budget && isoRemoved === 0)) {
          // Already within budget after stripping SPLAT_DELETED: pack surviving points directly (0 deleted leak, no unnecessary merge)
          M = decoded.count;
          directDecoded = decoded;
          coreStats = {
            inputCount: decoded.origCount ?? decoded.count,
            cleanedCount: decoded.count,
            deletedCount: decoded.deletedCount ?? 0,
            outputCount: M,
            stage1Pruned: 0,
            stage3Merges: 0,
            rounds: 0,
          };
        } else {
          const effCfg = { ...cfg, maxPoints: budget > 0 ? budget : visibleCount };
          const bounds = estimateCoreBoundsFromSoa(decoded.count, decoded.pos, decoded.alpha);
          const medianR = estimateMedianRadiusFromSoa(decoded.count, decoded.scale, decoded.logScale, decoded.alpha, bounds.span);
          this._uploadSoaInput({ ...decoded, shStride: shDim });
          const core = await this._runMergeCoreOnDevice({
            count: decoded.count,
            shDim,
            hasShLabels: false,
            bounds,
            medianR,
            cfg: effCfg,
          });
          M = core.M;
          coreStats = {
            inputCount: decoded.origCount ?? decoded.count,
            cleanedCount: decoded.count,
            deletedCount: decoded.deletedCount ?? 0,
            outputCount: M,
            stage1Pruned: core.stage1Pruned,
            stage3Merges: core.stage3Merges,
            rounds: core.rounds,
          };
          if (M > 0) dense = await this._packAndReadDenseVec4(M, core.activeIdsBuf, shDim, false);
        }
      }

      const rows = Math.max(1, Math.ceil(M / TEX_WIDTH));
      const texels = rows * TEX_WIDTH;
      const posOpa = new Float32Array(texels * 4);
      const quat = new Float32Array(texels * 4);
      const scaleSigma = new Float32Array(texels * 4);
      const colorCenter = new Float32Array(texels * 4);
      const shStride = shCoeffs > 0 ? Math.ceil(shDim / 4) : 1;
      const shRows = shCoeffs > 0 ? Math.max(1, Math.ceil((M * shStride) / TEX_WIDTH)) : 1;
      const shData = shCoeffs > 0 ? new Float32Array(shRows * TEX_WIDTH * 4) : new Float32Array(4);
      const visibleIds = new Uint32Array(M);
      const sortPositions = new Float32Array(M * 3);

      if (M > 0 && dense) {
        posOpa.set(dense.posAlpha);
        quat.set(dense.quat);
        scaleSigma.set(dense.scalePad);
        colorCenter.set(dense.rgbPad);
        for (let i = 0; i < M; i++) {
          visibleIds[i] = i;
          const p3 = i * 3, p4 = i * 4;
          sortPositions[p3] = dense.posAlpha[p4];
          sortPositions[p3 + 1] = dense.posAlpha[p4 + 1];
          sortPositions[p3 + 2] = dense.posAlpha[p4 + 2];
        }
        if (shCoeffs > 0 && dense.shN) {
          for (let i = 0; i < M; i++) {
            const sBase = i * shDim;
            const dBase = i * shStride * 4;
            for (let d = 0; d < shDim; d++) shData[dBase + d] = dense.shN[sBase + d];
          }
        }
      } else if (M > 0 && directDecoded) {
        for (let i = 0; i < M; i++) {
          const p3 = i * 3, p4 = i * 4;
          posOpa[p4] = directDecoded.pos[p3];
          posOpa[p4 + 1] = directDecoded.pos[p3 + 1];
          posOpa[p4 + 2] = directDecoded.pos[p3 + 2];
          posOpa[p4 + 3] = directDecoded.alpha[i];
          const qw = directDecoded.quat[p4], qx = directDecoded.quat[p4 + 1], qy = directDecoded.quat[p4 + 2], qz = directDecoded.quat[p4 + 3];
          const ql = Math.hypot(qw, qx, qy, qz) || 1;
          quat[p4] = qw / ql; quat[p4 + 1] = qx / ql; quat[p4 + 2] = qy / ql; quat[p4 + 3] = qz / ql;
          if (directDecoded.scale) {
            scaleSigma[p4] = Math.max(MIN_SCALE, directDecoded.scale[p3]);
            scaleSigma[p4 + 1] = Math.max(MIN_SCALE, directDecoded.scale[p3 + 1]);
            scaleSigma[p4 + 2] = Math.max(MIN_SCALE, directDecoded.scale[p3 + 2]);
          } else {
            scaleSigma[p4] = Math.max(MIN_SCALE, Math.exp(directDecoded.logScale[p3]));
            scaleSigma[p4 + 1] = Math.max(MIN_SCALE, Math.exp(directDecoded.logScale[p3 + 1]));
            scaleSigma[p4 + 2] = Math.max(MIN_SCALE, Math.exp(directDecoded.logScale[p3 + 2]));
          }
          colorCenter[p4] = directDecoded.rgb[p3];
          colorCenter[p4 + 1] = directDecoded.rgb[p3 + 1];
          colorCenter[p4 + 2] = directDecoded.rgb[p3 + 2];
          visibleIds[i] = i;
          sortPositions[p3] = directDecoded.pos[p3];
          sortPositions[p3 + 1] = directDecoded.pos[p3 + 1];
          sortPositions[p3 + 2] = directDecoded.pos[p3 + 2];
          if (shCoeffs > 0 && directDecoded.shN) {
            const sBase = i * shDim;
            const dBase = i * shStride * 4;
            for (let d = 0; d < shDim; d++) shData[dBase + d] = directDecoded.shN[sBase + d];
          }
        }
      }

      const order = sortDepthsFast(visibleIds, sortPositions, M, cameraBack, this.sortScratch);
      const elapsedMs = +(performance.now() - t0).toFixed(2);

      return {
        frame: {
          quantized: false,
          chunk4dv: false,
          halfFloat: false,
          count: M,
          visibleCount: M,
          rows,
          shCoeffs,
          shStride,
          shRows,
          antialiased,
          posOpa,
          quat,
          scaleSigma,
          colorCenter,
          shData,
          order,
        },
        visibleIds,
        sortPositions,
        stats: {
          ...coreStats,
          backend: 'webgpu',
          adapterLabel: this.adapterLabel,
          elapsedMs,
        },
      };
    });
  }

  dispose() {
    for (const { buf } of this.buffers.values()) buf.destroy();
    for (const { buf } of this.readbacks.values()) buf.destroy();
    this.buffers.clear();
    this.readbacks.clear();
    this.uniformBuf.destroy();
    this.dummyRoBuf.destroy();
    this.dummyRwBufA.destroy();
    this.dummyRwBufB.destroy();
    this.lost = true;
  }
}

// ---------------------------------------------------------------------------
// Lazy Persistent Singleton & Capability Status
// ---------------------------------------------------------------------------

const webgpuStatus = {
  available: typeof navigator !== 'undefined' && Boolean(navigator.gpu),
  ready: false,
  adapterLabel: '',
  reason: '',
};

let enginePromise = null;
let engineInstance = null;

export function isWebGpuSupported() {
  return typeof navigator !== 'undefined' && Boolean(navigator.gpu);
}

export function getWebGpuStatus() {
  return { ...webgpuStatus };
}

export function getWebGpuMergeEngine() {
  if (engineInstance && !engineInstance.lost) return Promise.resolve(engineInstance);
  if (enginePromise) return enginePromise;

  enginePromise = (async () => {
    if (!isWebGpuSupported()) {
      webgpuStatus.available = false;
      webgpuStatus.ready = false;
      webgpuStatus.reason = '当前浏览器或上下文不支持 WebGPU';
      return null;
    }
    webgpuStatus.available = true;
    try {
      const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' })
        || await navigator.gpu.requestAdapter();
      if (!adapter) {
        webgpuStatus.ready = false;
        webgpuStatus.reason = '未找到可用的 WebGPU 适配器';
        return null;
      }
      const reqLimits = {};
      if (adapter.limits) {
        const wantBuf = Math.min(adapter.limits.maxBufferSize || 268435456, 512 * 1024 * 1024);
        const wantBind = Math.min(adapter.limits.maxStorageBufferBindingSize || 134217728, 256 * 1024 * 1024);
        if (wantBuf > 268435456) reqLimits.maxBufferSize = wantBuf;
        if (wantBind > 134217728) reqLimits.maxStorageBufferBindingSize = wantBind;
      }
      const device = await adapter.requestDevice(Object.keys(reqLimits).length ? { requiredLimits: reqLimits } : undefined);
      device.pushErrorScope('validation');
      const engine = new WebGpuMomentMergeEngine(device, adapter.info);
      const valErr = await device.popErrorScope();
      if (valErr) {
        engine.dispose();
        webgpuStatus.ready = false;
        webgpuStatus.reason = 'WebGPU 着色器校验失败: ' + valErr.message;
        return null;
      }
      engineInstance = engine;
      webgpuStatus.ready = true;
      webgpuStatus.adapterLabel = engine.adapterLabel;
      webgpuStatus.reason = '';
      return engine;
    } catch (err) {
      webgpuStatus.ready = false;
      webgpuStatus.reason = err?.message || String(err);
      return null;
    } finally {
      if (!engineInstance || engineInstance.lost) enginePromise = null;
    }
  })();

  return enginePromise;
}

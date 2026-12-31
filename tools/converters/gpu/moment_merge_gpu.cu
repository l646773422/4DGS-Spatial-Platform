/**
 * Clean-Room 3DGS Mass-Preserved Moment-Matching Gaussian Merging CUDA Engine.
 *
 * Independently implemented from standard mathematical foundations and the
 * repository's `ar/viewer/moment-merge-core.js` specification:
 *   - Stage 1: Conservative low-opacity, floater, and outlier pruning (capped at 15%
 *              by default so ground shadows and optical mass stay intact).
 *   - Stage 2: Deterministic 64-bit Morton-sorted 3D spatial cell grid (via CUB radix
 *              sort + O(1) 2-pass open-addressed cell lookup) for L1/L2-coalesced
 *              full 3x3x3 local neighborhood cost evaluation (Runnalls KL upper bound
 *              + colorWeight RGB/SH1 error).
 *   - Stage 3: Race-free, deterministic cost-priority parallel local-minimum matching
 *              + Float64 symmetric 3x3 Jacobi eigendecomposition -> right-handed unit
 *              quaternion (det(R) = +1) + Beer-Lambert optical-area mass conservation
 *              + exact target budget convergence (0 NaN / 0 Inf).
 *   - v4 4DV1 Fast Path: GPU 4DV1 decode -> GPU merge -> GPU 30-bit Morton sort ->
 *              256-thread-per-chunk GPU 4DV1 quantize & pack, plus zero-IPC-copy
 *              pipelined slice processor overlapping Disk I/O, pinned DMA, and GPU.
 *
 * Clean-Room License Notice: Zero code copied from Inria 3DGS or non-commercial repos.
 */

#ifdef _WIN32
#ifndef NOMINMAX
#define NOMINMAX
#endif
#include <windows.h>
#include <fcntl.h>
#include <io.h>
#endif

#include <cuda_runtime.h>
#include <cub/cub.cuh>

#include <algorithm>
#include <atomic>
#include <chrono>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <mutex>
#include <condition_variable>
#include <string>
#include <thread>
#include <vector>

namespace {

constexpr uint32_t PROTO_MAGIC = 0x47504D4Du; // 'MMPG'
constexpr uint32_t CHUNK4DV_MAGIC = 0x31564434u; // '4DV1'
constexpr uint32_t CMD_INFO = 0u;
constexpr uint32_t CMD_MERGE_4DV1 = 1u;
constexpr uint32_t CMD_MERGE_SOA = 2u;
constexpr uint32_t CMD_PROCESS_V4_SLICE = 3u;
constexpr uint32_t CMD_SHUTDOWN = 255u;

constexpr float MIN_VISIBLE_ALPHA = 1.0f / 255.0f;
constexpr float MAX_ALPHA = 0.996f;
constexpr float MIN_SCALE = 1e-6f;
constexpr double MIN_SCALE_D = 1e-6;
constexpr double MIN_VAR_D = MIN_SCALE_D * MIN_SCALE_D;
constexpr double INV_SQRT3_D = 0.57735026918962576451;
constexpr float INV_SQRT2_F = 0.70710678118654752440f;

constexpr uint32_t OPACITY_OPTICAL_AREA = 0u;
constexpr uint32_t OPACITY_LINEAR_AREA = 1u;
constexpr uint32_t OPACITY_TRANSMITTANCE = 2u;
constexpr uint32_t OPACITY_DAMPED_TRANS = 3u;
// OPACITY_WEIGHTED_AVG (4u) is handled by the else branch in computeMergedAlphaD.

constexpr uint64_t EMPTY_KEY = 0xFFFFFFFFFFFFFFFFull;
constexpr int BLOCK_SIZE = 256;

#pragma pack(push, 1)
struct MergeParamsBin {
  uint32_t maxPoints;
  uint32_t opacityMode;
  uint32_t maxCellChecks;
  uint32_t maxRounds;
  float stage1MinAlpha;
  float stage1MaxPruneFrac;
  float floaterScaleRatio;
  float floaterMaxAlpha;
  float hardScaleRatio;
  float outlierBoxMargin;
  float outlierMaxAlpha;
  float cellScaleFactor;
  float cellGrowthFactor;
  float maxRoundMergeFrac;
  float opacityBoost;
  float geomWeight;
  float colorWeight;
  float shWeight;
  float massPower;
  float maxMergedScaleRatio;
  float klRegScaleRatio;
  uint32_t filterIsolated;
  uint32_t reserved[2];
};
static_assert(sizeof(MergeParamsBin) == 96, "MergeParamsBin must be 96 bytes");

struct FrameResultHeader {
  uint32_t inPoints;
  uint32_t outPoints;
  uint32_t pruned;
  uint32_t stage1Pruned;
  uint32_t stage3Merges;
  uint32_t rounds;
  uint32_t outBytes;
  uint32_t reserved0;
  double h2dMs;
  double decodeMs;
  double mergeMs;
  double repackMs;
  double d2hMs;
  uint64_t peakVramBytes;
};
static_assert(sizeof(FrameResultHeader) == 80, "FrameResultHeader must be 80 bytes");

struct SliceFrameInput {
  uint64_t offset;
  uint32_t byteLength;
  uint32_t pad;
};
static_assert(sizeof(SliceFrameInput) == 16, "SliceFrameInput must be 16 bytes");

struct SliceFrameResult {
  uint64_t outOffset;
  uint32_t outByteLength;
  uint32_t inPoints;
  uint32_t outPoints;
  uint32_t pruned;
};
static_assert(sizeof(SliceFrameResult) == 24, "SliceFrameResult must be 24 bytes");

struct BatchTimingSummary {
  double diskReadMs;
  double h2dMs;
  double decodeMs;
  double mergeMs;
  double repackMs;
  double d2hMs;
  double diskWriteMs;
  uint64_t peakVramBytes;
};
static_assert(sizeof(BatchTimingSummary) == 64, "BatchTimingSummary must be 64 bytes");
#pragma pack(pop)

// -----------------------------------------------------------------------------
// Portable UTF-8 64-bit File I/O & Binary Pipe Helpers
// -----------------------------------------------------------------------------

FILE* openFileUtf8(const std::string& path, const char* mode) {
#ifdef _WIN32
  auto toWide = [](const std::string& s) -> std::wstring {
    if (s.empty()) return {};
    int len = MultiByteToWideChar(CP_UTF8, 0, s.c_str(), (int)s.size(), nullptr, 0);
    std::wstring w(len, L'\0');
    MultiByteToWideChar(CP_UTF8, 0, s.c_str(), (int)s.size(), &w[0], len);
    return w;
  };
  return _wfopen(toWide(path).c_str(), toWide(mode).c_str());
#else
  return std::fopen(path.c_str(), mode);
#endif
}

bool seekFile64(FILE* fp, uint64_t offset) {
#ifdef _WIN32
  return _fseeki64(fp, static_cast<int64_t>(offset), SEEK_SET) == 0;
#else
  return fseeko(fp, static_cast<off_t>(offset), SEEK_SET) == 0;
#endif
}

bool readExactPipe(void* dst, size_t n) {
  uint8_t* p = static_cast<uint8_t*>(dst);
  size_t got = 0;
  while (got < n) {
    size_t r = std::fread(p + got, 1, n - got, stdin);
    if (r == 0) return false;
    got += r;
  }
  return true;
}

bool writeExactPipe(const void* src, size_t n) {
  const uint8_t* p = static_cast<const uint8_t*>(src);
  size_t sent = 0;
  while (sent < n) {
    size_t w = std::fwrite(p + sent, 1, n - sent, stdout);
    if (w == 0) return false;
    sent += w;
  }
  return true;
}

void sendErrorResponse(uint32_t code, const std::string& msg) {
  uint32_t hdr[3] = {PROTO_MAGIC, code, static_cast<uint32_t>(msg.size())};
  writeExactPipe(hdr, sizeof(hdr));
  if (!msg.empty()) writeExactPipe(msg.data(), msg.size());
  std::fflush(stdout);
}

inline uint64_t align8(uint64_t v) {
  return (v + 7ull) & ~7ull;
}

inline uint32_t nextPow2(uint32_t n) {
  uint32_t p = 1024u;
  while (p < n) p <<= 1u;
  return p;
}

inline double nowMs() {
  using Clock = std::chrono::steady_clock;
  return std::chrono::duration<double, std::milli>(Clock::now().time_since_epoch()).count();
}

// -----------------------------------------------------------------------------
// Device Math Primitives (exact mirror of ar/viewer/moment-merge-core.js)
// -----------------------------------------------------------------------------

__device__ __forceinline__ uint32_t floatToSortableUint(float f) {
  uint32_t u = __float_as_uint(f);
  uint32_t mask = (u & 0x80000000u) ? 0xFFFFFFFFu : 0x80000000u;
  return u ^ mask;
}

__device__ __forceinline__ uint64_t splitBy3_21(uint32_t a) {
  uint64_t x = a & 0x1FFFFFu;
  x = (x | (x << 32)) & 0x001F00000000FFFFull;
  x = (x | (x << 16)) & 0x001F0000FF0000FFull;
  x = (x | (x << 8))  & 0x100F00F00F00F00Full;
  x = (x | (x << 4))  & 0x10C30C30C30C30C3ull;
  x = (x | (x << 2))  & 0x1249249249249249ull;
  return x;
}

__device__ __forceinline__ uint64_t morton3D64(int ix, int iy, int iz) {
  uint32_t ux = static_cast<uint32_t>(ix < 0 ? 0 : (ix > 0x1FFFFF ? 0x1FFFFF : ix));
  uint32_t uy = static_cast<uint32_t>(iy < 0 ? 0 : (iy > 0x1FFFFF ? 0x1FFFFF : iy));
  uint32_t uz = static_cast<uint32_t>(iz < 0 ? 0 : (iz > 0x1FFFFF ? 0x1FFFFF : iz));
  return splitBy3_21(ux) | (splitBy3_21(uy) << 1) | (splitBy3_21(uz) << 2);
}

__device__ __forceinline__ uint32_t part1By2_10(uint32_t n) {
  n &= 0x3FFu;
  n = (n | (n << 16)) & 0x030000FFu;
  n = (n | (n << 8))  & 0x0300F00Fu;
  n = (n | (n << 4))  & 0x030C30C3u;
  n = (n | (n << 2))  & 0x09249249u;
  return n;
}

__device__ __forceinline__ uint32_t hashKey64(uint64_t key, uint32_t mask) {
  // SplitMix64 finalizer for low collision linear probing
  key ^= key >> 30;
  key *= 0xbf58476d1ce4e5b9ull;
  key ^= key >> 27;
  key *= 0x94d049bb133111ebull;
  key ^= key >> 31;
  return static_cast<uint32_t>(key) & mask;
}

__device__ __forceinline__ void quatScaleToCovD(
    double qw, double qx, double qy, double qz,
    double sx, double sy, double sz,
    double& c00, double& c01, double& c02, double& c11, double& c12, double& c22) {
  double len = sqrt(qw * qw + qx * qx + qy * qy + qz * qz);
  double invLen = len > 0.0 ? (1.0 / len) : 1.0;
  double w = qw * invLen, x = qx * invLen, y = qy * invLen, z = qz * invLen;
  double xx = x * x, yy = y * y, zz = z * z;
  double xy = x * y, xz = x * z, yz = y * z;
  double wx = w * x, wy = w * y, wz = w * z;

  double r00 = 1.0 - 2.0 * (yy + zz), r10 = 2.0 * (xy + wz),       r20 = 2.0 * (xz - wy);
  double r01 = 2.0 * (xy - wz),       r11 = 1.0 - 2.0 * (xx + zz), r21 = 2.0 * (yz + wx);
  double r02 = 2.0 * (xz + wy),       r12 = 2.0 * (yz - wx),       r22 = 1.0 - 2.0 * (xx + yy);

  double v0 = sx * sx, v1 = sy * sy, v2 = sz * sz;
  c00 = v0 * r00 * r00 + v1 * r01 * r01 + v2 * r02 * r02;
  c01 = v0 * r00 * r10 + v1 * r01 * r11 + v2 * r02 * r12;
  c02 = v0 * r00 * r20 + v1 * r01 * r21 + v2 * r02 * r22;
  c11 = v0 * r10 * r10 + v1 * r11 * r11 + v2 * r12 * r12;
  c12 = v0 * r10 * r20 + v1 * r11 * r21 + v2 * r12 * r22;
  c22 = v0 * r20 * r20 + v1 * r21 * r21 + v2 * r22 * r22;
}

__device__ __forceinline__ void rotMatrixToQuatD(
    double r00, double r01, double r02,
    double r10, double r11, double r12,
    double r20, double r21, double r22,
    double& ow, double& ox, double& oy, double& oz) {
  double tr = r00 + r11 + r22;
  double w, x, y, z;
  if (tr > 0.0) {
    double s = 2.0 * sqrt(fmax(1e-30, tr + 1.0));
    w = 0.25 * s;
    x = (r21 - r12) / s;
    y = (r02 - r20) / s;
    z = (r10 - r01) / s;
  } else if (r00 > r11 && r00 > r22) {
    double s = 2.0 * sqrt(fmax(1e-30, 1.0 + r00 - r11 - r22));
    w = (r21 - r12) / s;
    x = 0.25 * s;
    y = (r01 + r10) / s;
    z = (r02 + r20) / s;
  } else if (r11 > r22) {
    double s = 2.0 * sqrt(fmax(1e-30, 1.0 + r11 - r00 - r22));
    w = (r02 - r20) / s;
    x = (r01 + r10) / s;
    y = 0.25 * s;
    z = (r12 + r21) / s;
  } else {
    double s = 2.0 * sqrt(fmax(1e-30, 1.0 + r22 - r00 - r11));
    w = (r10 - r01) / s;
    x = (r02 + r20) / s;
    y = (r12 + r21) / s;
    z = 0.25 * s;
  }
  double len = sqrt(w * w + x * x + y * y + z * z);
  if (!(len > 0.0) || !isfinite(len)) {
    ow = 1.0; ox = 0.0; oy = 0.0; oz = 0.0;
    return;
  }
  double sign = (w < 0.0) ? -1.0 : 1.0;
  double inv = sign / len;
  ow = w * inv; ox = x * inv; oy = y * inv; oz = z * inv;
}

__device__ __forceinline__ void decomposeSym3x3ToQuatScaleD(
    double c00, double c01, double c02, double c11, double c12, double c22,
    double maxScale,
    double& osx, double& osy, double& osz,
    double& oqw, double& oqx, double& oqy, double& oqz) {
  double a00 = isfinite(c00) ? c00 : MIN_VAR_D;
  double a01 = isfinite(c01) ? c01 : 0.0;
  double a02 = isfinite(c02) ? c02 : 0.0;
  double a11 = isfinite(c11) ? c11 : MIN_VAR_D;
  double a12 = isfinite(c12) ? c12 : 0.0;
  double a22 = isfinite(c22) ? c22 : MIN_VAR_D;

  double v00 = 1.0, v01 = 0.0, v02 = 0.0;
  double v10 = 0.0, v11 = 1.0, v12 = 0.0;
  double v20 = 0.0, v21 = 0.0, v22 = 1.0;

  double scaleTol = fmax(1e-30, (fabs(a00) + fabs(a11) + fabs(a22)) * 1e-14);

  for (int iter = 0; iter < 18; ++iter) {
    double m01 = fabs(a01), m02 = fabs(a02), m12 = fabs(a12);
    double maxOff = m01 >= m02 ? (m01 >= m12 ? m01 : m12) : (m02 >= m12 ? m02 : m12);
    if (maxOff <= scaleTol) break;

    if (m01 >= m02 && m01 >= m12) {
      double theta = (a11 - a00) / (2.0 * a01);
      double t = (theta >= 0.0 ? 1.0 : -1.0) / (fabs(theta) + sqrt(1.0 + theta * theta));
      double c = 1.0 / sqrt(1.0 + t * t);
      double s = t * c;
      double tau = s / (1.0 + c);
      double h = t * a01;
      a00 -= h; a11 += h; a01 = 0.0;
      double n02 = a02 - s * (a12 + tau * a02);
      double n12 = a12 + s * (a02 - tau * a12);
      a02 = n02; a12 = n12;
      double nv00 = v00 - s * (v01 + tau * v00), nv01 = v01 + s * (v00 - tau * v01);
      double nv10 = v10 - s * (v11 + tau * v10), nv11 = v11 + s * (v10 - tau * v11);
      double nv20 = v20 - s * (v21 + tau * v20), nv21 = v21 + s * (v20 - tau * v21);
      v00 = nv00; v01 = nv01; v10 = nv10; v11 = nv11; v20 = nv20; v21 = nv21;
    } else if (m02 >= m12) {
      double theta = (a22 - a00) / (2.0 * a02);
      double t = (theta >= 0.0 ? 1.0 : -1.0) / (fabs(theta) + sqrt(1.0 + theta * theta));
      double c = 1.0 / sqrt(1.0 + t * t);
      double s = t * c;
      double tau = s / (1.0 + c);
      double h = t * a02;
      a00 -= h; a22 += h; a02 = 0.0;
      double n01 = a01 - s * (a12 + tau * a01);
      double n12 = a12 + s * (a01 - tau * a12);
      a01 = n01; a12 = n12;
      double nv00 = v00 - s * (v02 + tau * v00), nv02 = v02 + s * (v00 - tau * v02);
      double nv10 = v10 - s * (v12 + tau * v10), nv12 = v12 + s * (v10 - tau * v12);
      double nv20 = v20 - s * (v22 + tau * v20), nv22 = v22 + s * (v20 - tau * v22);
      v00 = nv00; v02 = nv02; v10 = nv10; v12 = nv12; v20 = nv20; v22 = nv22;
    } else {
      double theta = (a22 - a11) / (2.0 * a12);
      double t = (theta >= 0.0 ? 1.0 : -1.0) / (fabs(theta) + sqrt(1.0 + theta * theta));
      double c = 1.0 / sqrt(1.0 + t * t);
      double s = t * c;
      double tau = s / (1.0 + c);
      double h = t * a12;
      a11 -= h; a22 += h; a12 = 0.0;
      double n01 = a01 - s * (a02 + tau * a01);
      double n02 = a02 + s * (a01 - tau * a02);
      a01 = n01; a02 = n02;
      double nv01 = v01 - s * (v02 + tau * v01), nv02 = v02 + s * (v01 - tau * v02);
      double nv11 = v11 - s * (v12 + tau * v11), nv12 = v12 + s * (v11 - tau * v12);
      double nv21 = v21 - s * (v22 + tau * v21), nv22 = v22 + s * (v21 - tau * v22);
      v01 = nv01; v02 = nv02; v11 = nv11; v12 = nv12; v21 = nv21; v22 = nv22;
    }
  }

  double l0 = a00, l1 = a11, l2 = a22;
  if (l0 < l1) {
    double tmp = l0; l0 = l1; l1 = tmp;
    tmp = v00; v00 = v01; v01 = tmp;
    tmp = v10; v10 = v11; v11 = tmp;
    tmp = v20; v20 = v21; v21 = tmp;
  }
  if (l1 < l2) {
    double tmp = l1; l1 = l2; l2 = tmp;
    tmp = v01; v01 = v02; v02 = tmp;
    tmp = v11; v11 = v12; v12 = tmp;
    tmp = v21; v21 = v22; v22 = tmp;
  }
  if (l0 < l1) {
    double tmp = l0; l0 = l1; l1 = tmp;
    tmp = v00; v00 = v01; v01 = tmp;
    tmp = v10; v10 = v11; v11 = tmp;
    tmp = v20; v20 = v21; v21 = tmp;
  }

  double len0 = sqrt(v00 * v00 + v10 * v10 + v20 * v20);
  if (!(len0 > 0.0)) len0 = 1.0;
  v00 /= len0; v10 /= len0; v20 /= len0;
  double dot01 = v00 * v01 + v10 * v11 + v20 * v21;
  v01 -= dot01 * v00; v11 -= dot01 * v10; v21 -= dot01 * v20;
  double len1 = sqrt(v01 * v01 + v11 * v11 + v21 * v21);
  if (len1 > 1e-12) {
    v01 /= len1; v11 /= len1; v21 /= len1;
  } else {
    if (fabs(v00) < 0.9) { v01 = 0.0; v11 = -v20; v21 = v10; }
    else { v01 = -v20; v11 = 0.0; v21 = v00; }
    double fl = sqrt(v01 * v01 + v11 * v11 + v21 * v21);
    if (!(fl > 0.0)) fl = 1.0;
    v01 /= fl; v11 /= fl; v21 /= fl;
  }
  v02 = v10 * v21 - v20 * v11;
  v12 = v20 * v01 - v00 * v21;
  v22 = v00 * v11 - v10 * v01;
  double len2 = sqrt(v02 * v02 + v12 * v12 + v22 * v22);
  if (!(len2 > 0.0)) len2 = 1.0;
  v02 /= len2; v12 /= len2; v22 /= len2;

  double sx = sqrt(fmax(MIN_VAR_D, l0));
  double sy = sqrt(fmax(MIN_VAR_D, l1));
  double sz = sqrt(fmax(MIN_VAR_D, l2));
  if (isfinite(maxScale) && maxScale > MIN_SCALE_D) {
    if (sx > maxScale) sx = maxScale;
    if (sy > maxScale) sy = maxScale;
    if (sz > maxScale) sz = maxScale;
  }
  osx = sx; osy = sy; osz = sz;
  rotMatrixToQuatD(v00, v01, v02, v10, v11, v12, v20, v21, v22, oqw, oqx, oqy, oqz);
}

__device__ __forceinline__ double projectedAreaD(double sx, double sy, double sz) {
  double x2 = sx * sx, y2 = sy * sy, z2 = sz * sz;
  return sqrt(fmax(0.0, x2 * y2 + y2 * z2 + z2 * x2)) * INV_SQRT3_D + 1e-12;
}

__device__ __forceinline__ double opticalDepthD(double a) {
  double c = a < (double)MIN_VISIBLE_ALPHA ? (double)MIN_VISIBLE_ALPHA : (a > (double)MAX_ALPHA ? (double)MAX_ALPHA : a);
  return -log(1.0 - c);
}

__device__ __forceinline__ double computeMassWeightD(double alpha, double sx, double sy, double sz, uint32_t opacityMode) {
  double area = projectedAreaD(sx, sy, sz);
  if (opacityMode == OPACITY_OPTICAL_AREA) return opticalDepthD(alpha) * area;
  return fmax((double)MIN_VISIBLE_ALPHA, alpha) * area;
}

__device__ __forceinline__ double computeMergedAlphaD(
    double a1, double area1, double a2, double area2, double areaNew,
    double w1, double w2, uint32_t opacityMode, double opacityBoost) {
  double out;
  if (opacityMode == OPACITY_OPTICAL_AREA) {
    double tau1 = opticalDepthD(a1);
    double tau2 = opticalDepthD(a2);
    double tauNew = (tau1 * area1 + tau2 * area2) / fmax(1e-12, areaNew);
    out = 1.0 - exp(-fmin(12.0, fmax(0.0, tauNew)));
  } else if (opacityMode == OPACITY_LINEAR_AREA) {
    out = (a1 * area1 + a2 * area2) / fmax(1e-12, areaNew);
  } else if (opacityMode == OPACITY_TRANSMITTANCE) {
    out = 1.0 - (1.0 - fmin((double)MAX_ALPHA, a1)) * (1.0 - fmin((double)MAX_ALPHA, a2));
  } else if (opacityMode == OPACITY_DAMPED_TRANS) {
    double avg = (w1 * a1 + w2 * a2) / fmax(1e-18, w1 + w2);
    double trans = 1.0 - (1.0 - fmin((double)MAX_ALPHA, a1)) * (1.0 - fmin((double)MAX_ALPHA, a2));
    double expand = areaNew / fmax(1e-12, area1 + area2);
    double overlapFactor = fmax(0.0, fmin(1.0, 1.0 - expand));
    double b = fmax(0.0, fmin(1.0, opacityBoost)) * (0.5 + 0.5 * overlapFactor);
    out = avg + b * (trans - avg);
  } else {
    out = (w1 * a1 + w2 * a2) / fmax(1e-18, w1 + w2);
  }
  if (!isfinite(out) || out < (double)MIN_VISIBLE_ALPHA) return (double)MIN_VISIBLE_ALPHA;
  return out > (double)MAX_ALPHA ? (double)MAX_ALPHA : out;
}

__device__ __forceinline__ double sym3x3LogDetRegD(
    double c00, double c01, double c02, double c11, double c12, double c22, double reg) {
  double d00 = c00 + reg, d11 = c11 + reg, d22 = c22 + reg;
  double det = d00 * (d11 * d22 - c12 * c12)
             - c01 * (c01 * d22 - c12 * c02)
             + c02 * (c01 * c12 - d11 * c02);
  return log(fmax(1e-36, det));
}

// -----------------------------------------------------------------------------
// CUDA Kernels
// -----------------------------------------------------------------------------

__global__ void decode4dv1Kernel(
    uint32_t count,
    uint32_t shDim,
    const float* __restrict__ chunks,
    const uint32_t* __restrict__ packed,
    const uint8_t* __restrict__ rawSh,
    float* __restrict__ pos,
    float* __restrict__ scale,
    float* __restrict__ quat,
    float* __restrict__ rgb,
    float* __restrict__ alpha,
    float* __restrict__ shN,
    uint32_t* __restrict__ dVisibleCount) {
  uint32_t i = blockIdx.x * blockDim.x + threadIdx.x;
  uint32_t vis = 0;
  if (i < count) {
    uint32_t c = (i >> 8) * 20u;
    uint32_t p3 = i * 3u;
    uint32_t p4 = i * 4u;

    uint32_t pw = packed[p4];
    pos[p3 + 0] = chunks[c + 0] + (chunks[c + 3] - chunks[c + 0]) * (static_cast<float>(pw >> 21) * (1.0f / 2047.0f));
    pos[p3 + 1] = chunks[c + 1] + (chunks[c + 4] - chunks[c + 1]) * (static_cast<float>((pw >> 11) & 1023u) * (1.0f / 1023.0f));
    pos[p3 + 2] = chunks[c + 2] + (chunks[c + 5] - chunks[c + 2]) * (static_cast<float>(pw & 2047u) * (1.0f / 2047.0f));

    uint32_t sw = packed[p4 + 2];
    float ls0 = chunks[c + 6] + (chunks[c + 9]  - chunks[c + 6]) * (static_cast<float>(sw >> 21) * (1.0f / 2047.0f));
    float ls1 = chunks[c + 7] + (chunks[c + 10] - chunks[c + 7]) * (static_cast<float>((sw >> 11) & 1023u) * (1.0f / 1023.0f));
    float ls2 = chunks[c + 8] + (chunks[c + 11] - chunks[c + 8]) * (static_cast<float>(sw & 2047u) * (1.0f / 2047.0f));
    scale[p3 + 0] = expf(ls0);
    scale[p3 + 1] = expf(ls1);
    scale[p3 + 2] = expf(ls2);

    uint32_t rw = packed[p4 + 1];
    uint32_t kMax = rw >> 30;
    float q0 = (static_cast<float>((rw >> 20) & 1023u) * (1.0f / 1023.0f) - 0.5f) * (2.0f * INV_SQRT2_F);
    float q1 = (static_cast<float>((rw >> 10) & 1023u) * (1.0f / 1023.0f) - 0.5f) * (2.0f * INV_SQRT2_F);
    float q2 = (static_cast<float>(rw & 1023u) * (1.0f / 1023.0f) - 0.5f) * (2.0f * INV_SQRT2_F);
    float m = sqrtf(fmaxf(0.0f, 1.0f - (q0 * q0 + q1 * q1 + q2 * q2)));
    if (kMax == 0u)      { quat[p4] = m;  quat[p4 + 1] = q0; quat[p4 + 2] = q1; quat[p4 + 3] = q2; }
    else if (kMax == 1u) { quat[p4] = q0; quat[p4 + 1] = m;  quat[p4 + 2] = q1; quat[p4 + 3] = q2; }
    else if (kMax == 2u) { quat[p4] = q0; quat[p4 + 1] = q1; quat[p4 + 2] = m;  quat[p4 + 3] = q2; }
    else                 { quat[p4] = q0; quat[p4 + 1] = q1; quat[p4 + 2] = q2; quat[p4 + 3] = m;  }

    uint32_t cw = packed[p4 + 3];
    rgb[p3 + 0] = chunks[c + 12] + (chunks[c + 15] - chunks[c + 12]) * (static_cast<float>(cw >> 24) * (1.0f / 255.0f));
    rgb[p3 + 1] = chunks[c + 13] + (chunks[c + 16] - chunks[c + 13]) * (static_cast<float>((cw >> 16) & 255u) * (1.0f / 255.0f));
    rgb[p3 + 2] = chunks[c + 14] + (chunks[c + 17] - chunks[c + 14]) * (static_cast<float>((cw >> 8) & 255u) * (1.0f / 255.0f));
    float a = static_cast<float>(cw & 255u) * (1.0f / 255.0f);
    alpha[i] = a;
    if (a >= MIN_VISIBLE_ALPHA) vis = 1u;

    if (shDim > 0u) {
      float shLo = chunks[c + 18];
      float shSc = (chunks[c + 19] - shLo) * (1.0f / 255.0f);
      uint32_t base = i * shDim;
      for (uint32_t d = 0; d < shDim; ++d) {
        shN[base + d] = shLo + static_cast<float>(rawSh[base + d]) * shSc;
      }
    }
  }
  using BlockReduce = cub::BlockReduce<uint32_t, BLOCK_SIZE>;
  __shared__ typename BlockReduce::TempStorage temp;
  uint32_t blockSum = BlockReduce(temp).Sum(vis);
  if (threadIdx.x == 0 && blockSum > 0) atomicAdd(dVisibleCount, blockSum);
}

__global__ void expLogScaleAndCountVisKernel(
    uint32_t count,
    bool isLogScale,
    const float* __restrict__ inScale,
    const float* __restrict__ alpha,
    float* __restrict__ outScale,
    uint32_t* __restrict__ dVisibleCount) {
  uint32_t i = blockIdx.x * blockDim.x + threadIdx.x;
  uint32_t vis = 0;
  if (i < count) {
    uint32_t p3 = i * 3u;
    if (isLogScale) {
      outScale[p3 + 0] = expf(inScale[p3 + 0]);
      outScale[p3 + 1] = expf(inScale[p3 + 1]);
      outScale[p3 + 2] = expf(inScale[p3 + 2]);
    } else {
      outScale[p3 + 0] = inScale[p3 + 0];
      outScale[p3 + 1] = inScale[p3 + 1];
      outScale[p3 + 2] = inScale[p3 + 2];
    }
    if (alpha[i] >= MIN_VISIBLE_ALPHA) vis = 1u;
  }
  using BlockReduce = cub::BlockReduce<uint32_t, BLOCK_SIZE>;
  __shared__ typename BlockReduce::TempStorage temp;
  uint32_t blockSum = BlockReduce(temp).Sum(vis);
  if (threadIdx.x == 0 && blockSum > 0) atomicAdd(dVisibleCount, blockSum);
}

__global__ void sampleBoundsKernel(
    uint32_t count,
    uint32_t stride,
    uint32_t maxSamples,
    const float* __restrict__ pos,
    const float* __restrict__ alpha,
    float* __restrict__ samplePos,
    float* __restrict__ sampleAlpha) {
  uint32_t s = blockIdx.x * blockDim.x + threadIdx.x;
  if (s >= maxSamples) return;
  uint32_t i = s * stride;
  if (i >= count) {
    sampleAlpha[s] = -1.0f;
    return;
  }
  samplePos[s * 3 + 0] = pos[i * 3 + 0];
  samplePos[s * 3 + 1] = pos[i * 3 + 1];
  samplePos[s * 3 + 2] = pos[i * 3 + 2];
  sampleAlpha[s] = alpha[i];
}

__global__ void countIsolatedVoxelsKernel(
    uint32_t count,
    float gMinX, float gMinY, float gMinZ,
    float invV,
    int nx, int ny, int nz,
    const float* __restrict__ pos,
    const float* __restrict__ alpha,
    uint32_t* __restrict__ voxelCounts,
    uint32_t* __restrict__ visCounter) {
  uint32_t i = blockIdx.x * blockDim.x + threadIdx.x;
  if (i >= count) return;
  float a = alpha[i];
  if (!(a >= MIN_VISIBLE_ALPHA)) return;
  float x = pos[i * 3 + 0], y = pos[i * 3 + 1], z = pos[i * 3 + 2];
  if (!isfinite(x + y + z)) return;
  atomicAdd(visCounter, 1u);
  int gx = static_cast<int>(floorf((x - gMinX) * invV));
  int gy = static_cast<int>(floorf((y - gMinY) * invV));
  int gz = static_cast<int>(floorf((z - gMinZ) * invV));
  if (gx >= 0 && gx < nx && gy >= 0 && gy < ny && gz >= 0 && gz < nz) {
    atomicAdd(&voxelCounts[gx + gy * nx + gz * nx * ny], 1u);
  }
}

__global__ void applyIsolatedVoxelMaskKernel(
    uint32_t count,
    float gMinX, float gMinY, float gMinZ,
    float invV,
    int nx, int ny, int nz,
    const float* __restrict__ pos,
    const uint8_t* __restrict__ voxelKeep,
    float* __restrict__ alpha) {
  uint32_t i = blockIdx.x * blockDim.x + threadIdx.x;
  if (i >= count) return;
  float a = alpha[i];
  if (!(a >= MIN_VISIBLE_ALPHA)) return;
  float x = pos[i * 3 + 0], y = pos[i * 3 + 1], z = pos[i * 3 + 2];
  if (!isfinite(x + y + z)) { alpha[i] = 0.0f; return; }
  int gx = static_cast<int>(floorf((x - gMinX) * invV));
  int gy = static_cast<int>(floorf((y - gMinY) * invV));
  int gz = static_cast<int>(floorf((z - gMinZ) * invV));
  if (gx < 0 || gx >= nx || gy < 0 || gy >= ny || gz < 0 || gz >= nz ||
      voxelKeep[gx + gy * nx + gz * nx * ny] == 0u) {
    alpha[i] = 0.0f;
  }
}

// counters[0]=hardRemoved, [1]=stage1Floater, [2]=stage1Outlier, [3]=validCount, [4]=lowAlphaCount
__global__ void stage1ClassifyKernel(
    uint32_t count,
    float floaterMaxScale,
    float hardMaxScale,
    float floaterMaxAlpha,
    float outlierMaxAlpha,
    float stage1MinAlpha,
    float outLoX, float outHiX,
    float outLoY, float outHiY,
    float outLoZ, float outHiZ,
    const float* __restrict__ pos,
    const float* __restrict__ scale,
    const float* __restrict__ quat,
    const float* __restrict__ rgb,
    const float* __restrict__ alpha,
    uint8_t* __restrict__ keepMask,
    uint32_t* __restrict__ lowAlphaIndices,
    uint64_t* __restrict__ lowAlphaKeys,
    uint32_t* __restrict__ counters) {
  uint32_t i = blockIdx.x * blockDim.x + threadIdx.x;
  if (i >= count) return;
  uint32_t p3 = i * 3u, p4 = i * 4u;
  float x = pos[p3], y = pos[p3 + 1], z = pos[p3 + 2];
  float sx = scale[p3], sy = scale[p3 + 1], sz = scale[p3 + 2];
  float qw = quat[p4], qx = quat[p4 + 1], qy = quat[p4 + 2], qz = quat[p4 + 3];
  float r = rgb[p3], g = rgb[p3 + 1], b = rgb[p3 + 2];
  float a = alpha[i];
  float qLen = sqrtf(qw * qw + qx * qx + qy * qy + qz * qz);
  float sumCheck = x + y + z + sx + sy + sz + r + g + b + a;
  if (!(a >= MIN_VISIBLE_ALPHA) || !(qLen > 0.0f) || !isfinite(sumCheck)) {
    keepMask[i] = 0;
    atomicAdd(&counters[0], 1u);
    return;
  }
  float sMax = fmaxf(sx, fmaxf(sy, sz));
  if (sMax > hardMaxScale || (sMax > floaterMaxScale && a < floaterMaxAlpha)) {
    keepMask[i] = 0;
    atomicAdd(&counters[1], 1u);
    return;
  }
  if (a < outlierMaxAlpha && (x < outLoX || x > outHiX || y < outLoY || y > outHiY || z < outLoZ || z > outHiZ)) {
    keepMask[i] = 0;
    atomicAdd(&counters[2], 1u);
    return;
  }
  keepMask[i] = 1;
  atomicAdd(&counters[3], 1u);
  if (a < stage1MinAlpha) {
    uint32_t slot = atomicAdd(&counters[4], 1u);
    lowAlphaIndices[slot] = i;
    lowAlphaKeys[slot] = (static_cast<uint64_t>(floatToSortableUint(a)) << 32) | static_cast<uint64_t>(i);
  }
}

__global__ void clearLowAlphaMaskKernel(
    uint32_t toCut,
    const uint32_t* __restrict__ sortedLowIdx,
    uint8_t* __restrict__ keepMask) {
  uint32_t k = blockIdx.x * blockDim.x + threadIdx.x;
  if (k < toCut) {
    keepMask[sortedLowIdx[k]] = 0;
  }
}

__global__ void setFallbackMaskKernel(uint32_t n, uint8_t* __restrict__ keepMask) {
  uint32_t i = blockIdx.x * blockDim.x + threadIdx.x;
  if (i < n) keepMask[i] = 1;
}

__global__ void iotaKernel(uint32_t n, uint32_t* __restrict__ out) {
  uint32_t i = blockIdx.x * blockDim.x + threadIdx.x;
  if (i < n) out[i] = i;
}

__global__ void compactStage1AndInitKernel(
    uint32_t N,
    uint32_t shDim,
    bool hasShLabels,
    uint32_t opacityMode,
    const uint32_t* __restrict__ survivorSrcIdx,
    const float* __restrict__ inPos,
    const float* __restrict__ inScale,
    const float* __restrict__ inQuat,
    const float* __restrict__ inRgb,
    const float* __restrict__ inAlpha,
    const float* __restrict__ inShN,
    const uint32_t* __restrict__ inShLabels,
    float* __restrict__ wPos,
    float* __restrict__ wScale,
    float* __restrict__ wQuat,
    float* __restrict__ wRgb,
    float* __restrict__ wAlpha,
    double* __restrict__ wCov,
    double* __restrict__ wArea,
    double* __restrict__ wMass,
    float* __restrict__ wShN,
    uint32_t* __restrict__ wShLabels,
    uint8_t* __restrict__ alive,
    uint32_t* __restrict__ activeIds,
    uint32_t sampleStride,
    uint32_t maxRadiiSamples,
    float* __restrict__ sampleRadii) {
  uint32_t dst = blockIdx.x * blockDim.x + threadIdx.x;
  if (dst >= N) return;
  uint32_t src = survivorSrcIdx[dst];
  uint32_t s3 = src * 3u, s4 = src * 4u;
  uint32_t d3 = dst * 3u, d4 = dst * 4u, d6 = dst * 6u;

  wPos[d3 + 0] = inPos[s3 + 0];
  wPos[d3 + 1] = inPos[s3 + 1];
  wPos[d3 + 2] = inPos[s3 + 2];

  float sx = fmaxf(MIN_SCALE, inScale[s3 + 0]);
  float sy = fmaxf(MIN_SCALE, inScale[s3 + 1]);
  float sz = fmaxf(MIN_SCALE, inScale[s3 + 2]);
  wScale[d3 + 0] = sx;
  wScale[d3 + 1] = sy;
  wScale[d3 + 2] = sz;

  double qw = inQuat[s4 + 0], qx = inQuat[s4 + 1], qy = inQuat[s4 + 2], qz = inQuat[s4 + 3];
  double qLen = sqrt(qw * qw + qx * qx + qy * qy + qz * qz);
  double invQ = qLen > 0.0 ? (1.0 / qLen) : 1.0;
  qw *= invQ; qx *= invQ; qy *= invQ; qz *= invQ;
  wQuat[d4 + 0] = static_cast<float>(qw);
  wQuat[d4 + 1] = static_cast<float>(qx);
  wQuat[d4 + 2] = static_cast<float>(qy);
  wQuat[d4 + 3] = static_cast<float>(qz);

  wRgb[d3 + 0] = inRgb[s3 + 0];
  wRgb[d3 + 1] = inRgb[s3 + 1];
  wRgb[d3 + 2] = inRgb[s3 + 2];

  float a = fminf(MAX_ALPHA, fmaxf(MIN_VISIBLE_ALPHA, inAlpha[src]));
  wAlpha[dst] = a;

  double c00, c01, c02, c11, c12, c22;
  quatScaleToCovD(qw, qx, qy, qz, sx, sy, sz, c00, c01, c02, c11, c12, c22);
  wCov[d6 + 0] = c00; wCov[d6 + 1] = c01; wCov[d6 + 2] = c02;
  wCov[d6 + 3] = c11; wCov[d6 + 4] = c12; wCov[d6 + 5] = c22;

  wArea[dst] = projectedAreaD(sx, sy, sz);
  wMass[dst] = computeMassWeightD(a, sx, sy, sz, opacityMode);
  alive[dst] = 1;
  activeIds[dst] = dst;

  if (shDim > 0u) {
    uint32_t shSrc = src * shDim, shDst = dst * shDim;
    for (uint32_t d = 0; d < shDim; ++d) wShN[shDst + d] = inShN[shSrc + d];
  }
  if (hasShLabels) {
    wShLabels[dst] = inShLabels[src];
  }
  if ((dst % sampleStride) == 0u) {
    uint32_t sIdx = dst / sampleStride;
    if (sIdx < maxRadiiSamples) {
      sampleRadii[sIdx] = sqrtf((sx * sy + sy * sz + sz * sx) * (1.0f / 3.0f));
    }
  }
}

__global__ void initLogDetKernel(
    uint32_t N,
    double klReg,
    const double* __restrict__ wCov,
    double* __restrict__ wLogDet) {
  uint32_t i = blockIdx.x * blockDim.x + threadIdx.x;
  if (i >= N) return;
  uint32_t c6 = i * 6u;
  wLogDet[i] = sym3x3LogDetRegD(
      wCov[c6 + 0], wCov[c6 + 1], wCov[c6 + 2],
      wCov[c6 + 3], wCov[c6 + 4], wCov[c6 + 5], klReg);
}

__device__ __forceinline__ void atomicMinFloat(float* addr, float val) {
  int* addr_i = reinterpret_cast<int*>(addr);
  int old = *addr_i, assumed;
  do {
    assumed = old;
    if (__int_as_float(assumed) <= val) break;
    old = atomicCAS(addr_i, assumed, __float_as_int(val));
  } while (assumed != old);
}

__device__ __forceinline__ void atomicMaxFloat(float* addr, float val) {
  int* addr_i = reinterpret_cast<int*>(addr);
  int old = *addr_i, assumed;
  do {
    assumed = old;
    if (__int_as_float(assumed) >= val) break;
    old = atomicCAS(addr_i, assumed, __float_as_int(val));
  } while (assumed != old);
}

__global__ void computeActiveAabbKernel(
    uint32_t activeCount,
    const uint32_t* __restrict__ activeIds,
    const float* __restrict__ wPos,
    float* __restrict__ aabbOut) {
  uint32_t k = blockIdx.x * blockDim.x + threadIdx.x;
  float lx = 1e30f, ly = 1e30f, lz = 1e30f;
  float hx = -1e30f, hy = -1e30f, hz = -1e30f;
  if (k < activeCount) {
    uint32_t id = activeIds[k];
    uint32_t p3 = id * 3u;
    lx = hx = wPos[p3 + 0];
    ly = hy = wPos[p3 + 1];
    lz = hz = wPos[p3 + 2];
  }
  using BlockReduce = cub::BlockReduce<float, BLOCK_SIZE>;
  __shared__ typename BlockReduce::TempStorage temp;
  float bMinX = BlockReduce(temp).Reduce(lx, cub::Min()); __syncthreads();
  float bMinY = BlockReduce(temp).Reduce(ly, cub::Min()); __syncthreads();
  float bMinZ = BlockReduce(temp).Reduce(lz, cub::Min()); __syncthreads();
  float bMaxX = BlockReduce(temp).Reduce(hx, cub::Max()); __syncthreads();
  float bMaxY = BlockReduce(temp).Reduce(hy, cub::Max()); __syncthreads();
  float bMaxZ = BlockReduce(temp).Reduce(hz, cub::Max());
  if (threadIdx.x == 0) {
    atomicMinFloat(&aabbOut[0], bMinX);
    atomicMinFloat(&aabbOut[1], bMinY);
    atomicMinFloat(&aabbOut[2], bMinZ);
    atomicMaxFloat(&aabbOut[3], bMaxX);
    atomicMaxFloat(&aabbOut[4], bMaxY);
    atomicMaxFloat(&aabbOut[5], bMaxZ);
  }
}

__global__ void computeCellKeysKernel(
    uint32_t activeCount,
    const uint32_t* __restrict__ activeIds,
    const float* __restrict__ wPos,
    const float* __restrict__ aabb,
    float invH,
    uint64_t* __restrict__ cellKeys,
    uint32_t* __restrict__ valsOut) {
  uint32_t k = blockIdx.x * blockDim.x + threadIdx.x;
  if (k >= activeCount) return;
  uint32_t id = activeIds[k];
  uint32_t p3 = id * 3u;
  int ix = static_cast<int>(floorf((wPos[p3 + 0] - aabb[0]) * invH));
  int iy = static_cast<int>(floorf((wPos[p3 + 1] - aabb[1]) * invH));
  int iz = static_cast<int>(floorf((wPos[p3 + 2] - aabb[2]) * invH));
  cellKeys[k] = morton3D64(ix, iy, iz);
  valsOut[k] = id;
}

__global__ void buildCellTablePassAKernel(
    uint32_t activeCount,
    uint32_t tableMask,
    const uint64_t* __restrict__ sortedKeys,
    uint64_t* __restrict__ tableKeys,
    uint32_t* __restrict__ tableStart) {
  uint32_t k = blockIdx.x * blockDim.x + threadIdx.x;
  if (k >= activeCount) return;
  uint64_t key = sortedKeys[k];
  if (k == 0u || sortedKeys[k - 1u] != key) {
    uint32_t slot = hashKey64(key, tableMask);
    while (true) {
      unsigned long long prev = atomicCAS(
          reinterpret_cast<unsigned long long*>(&tableKeys[slot]),
          static_cast<unsigned long long>(EMPTY_KEY),
          static_cast<unsigned long long>(key));
      if (prev == EMPTY_KEY || prev == key) {
        tableStart[slot] = k;
        break;
      }
      slot = (slot + 1u) & tableMask;
    }
  }
}

__global__ void buildCellTablePassBKernel(
    uint32_t activeCount,
    uint32_t tableMask,
    const uint64_t* __restrict__ sortedKeys,
    const uint64_t* __restrict__ tableKeys,
    uint32_t* __restrict__ tableEnd) {
  uint32_t k = blockIdx.x * blockDim.x + threadIdx.x;
  if (k >= activeCount) return;
  uint64_t key = sortedKeys[k];
  if (k + 1u == activeCount || sortedKeys[k + 1u] != key) {
    uint32_t slot = hashKey64(key, tableMask);
    while (true) {
      uint64_t tk = tableKeys[slot];
      if (tk == key) {
        tableEnd[slot] = k + 1u;
        break;
      }
      if (tk == EMPTY_KEY) break;
      slot = (slot + 1u) & tableMask;
    }
  }
}

__device__ __forceinline__ bool lookupCellRange(
    uint64_t key, uint32_t tableMask,
    const uint64_t* __restrict__ tableKeys,
    const uint32_t* __restrict__ tableStart,
    const uint32_t* __restrict__ tableEnd,
    uint32_t& outStart, uint32_t& outEnd) {
  uint32_t slot = hashKey64(key, tableMask);
  for (uint32_t probe = 0; probe < 1024u; ++probe) {
    uint64_t tk = tableKeys[slot];
    if (tk == key) {
      outStart = tableStart[slot];
      outEnd = tableEnd[slot];
      return true;
    }
    if (tk == EMPTY_KEY) return false;
    slot = (slot + 1u) & tableMask;
  }
  return false;
}

__device__ __forceinline__ float sym3x3LogDetUnitF(
    float c00, float c01, float c02, float c11, float c12, float c22) {
  float d00 = c00 + 1.0f, d11 = c11 + 1.0f, d22 = c22 + 1.0f;
  float det = d00 * (d11 * d22 - c12 * c12)
            - c01 * (c01 * d22 - c12 * c02)
            + c02 * (c01 * c12 - d11 * c02);
  return __logf(fmaxf(1e-20f, det));
}

__global__ void gatherSortedNeighborDataKernel(
    uint32_t activeCount,
    double invKlReg,
    const uint32_t* __restrict__ sortedIds,
    const float* __restrict__ wPos,
    const float* __restrict__ wRgb,
    const double* __restrict__ wCov,
    const double* __restrict__ wMass,
    float4* __restrict__ sPosMass,
    float4* __restrict__ sRgbLogDet,
    float4* __restrict__ sCovA,
    float2* __restrict__ sCovB) {
  uint32_t k = blockIdx.x * blockDim.x + threadIdx.x;
  if (k >= activeCount) return;
  uint32_t id = sortedIds[k];
  uint32_t i3 = id * 3u, i6 = id * 6u;
  sPosMass[k] = make_float4(wPos[i3 + 0], wPos[i3 + 1], wPos[i3 + 2], static_cast<float>(wMass[id]));
  float c00 = static_cast<float>(wCov[i6 + 0] * invKlReg);
  float c01 = static_cast<float>(wCov[i6 + 1] * invKlReg);
  float c02 = static_cast<float>(wCov[i6 + 2] * invKlReg);
  float c11 = static_cast<float>(wCov[i6 + 3] * invKlReg);
  float c12 = static_cast<float>(wCov[i6 + 4] * invKlReg);
  float c22 = static_cast<float>(wCov[i6 + 5] * invKlReg);
  float ld = sym3x3LogDetUnitF(c00, c01, c02, c11, c12, c22);
  sRgbLogDet[k] = make_float4(wRgb[i3 + 0], wRgb[i3 + 1], wRgb[i3 + 2], ld);
  sCovA[k] = make_float4(c00, c01, c02, c11);
  sCovB[k] = make_float2(c12, c22);
}

__global__ void findBestNeighborKernel(
    uint32_t activeCount,
    uint32_t tableMask,
    uint32_t shDim,
    const float* __restrict__ aabb,
    float invH,
    float maxDistSq,
    float invKlRegF,
    float traceLimitNorm,
    bool relaxScaleGuard,
    uint32_t maxChecks,
    float gWeight,
    float cWeight,
    float sWeight,
    float massPower,
    const uint32_t* __restrict__ sortedIds,
    const uint64_t* __restrict__ tableKeys,
    const uint32_t* __restrict__ tableStart,
    const uint32_t* __restrict__ tableEnd,
    const float4* __restrict__ sPosMass,
    const float4* __restrict__ sRgbLogDet,
    const float4* __restrict__ sCovA,
    const float2* __restrict__ sCovB,
    const float* __restrict__ wShN,
    uint32_t* __restrict__ candA,
    int32_t* __restrict__ candB,
    float* __restrict__ candCost) {
  uint32_t k = blockIdx.x * blockDim.x + threadIdx.x;
  if (k >= activeCount) return;

  uint32_t i = sortedIds[k];
  float4 pmI = sPosMass[k];
  float4 rlI = sRgbLogDet[k];
  float4 caI = sCovA[k];
  float2 cbI = sCovB[k];
  float xi = pmI.x, yi = pmI.y, zi = pmI.z, wi = pmI.w;
  float ri = rlI.x, gi = rlI.y, bi = rlI.z, ldI = rlI.w;
  float c00i = caI.x, c01i = caI.y, c02i = caI.z, c11i = caI.w;
  float c12i = cbI.x, c22i = cbI.y;

  int ix = static_cast<int>(floorf((xi - aabb[0]) * invH));
  int iy = static_cast<int>(floorf((yi - aabb[1]) * invH));
  int iz = static_cast<int>(floorf((zi - aabb[2]) * invH));

  int32_t bestJ = -1;
  float bestCost = 1e38f;
  uint32_t shCheck = shDim < 9u ? shDim : 9u;
  float shScale = (sWeight > 0.0f && shDim > 0u) ? (sWeight / fmaxf(1e-6f, cWeight)) / static_cast<float>(shCheck) : 0.0f;

  for (int dz = -1; dz <= 1; ++dz) {
    int nz = iz + dz;
    if (nz < 0 || nz > 0x1FFFFF) continue;
    for (int dy = -1; dy <= 1; ++dy) {
      int ny = iy + dy;
      if (ny < 0 || ny > 0x1FFFFF) continue;
      for (int dx = -1; dx <= 1; ++dx) {
        int nx = ix + dx;
        if (nx < 0 || nx > 0x1FFFFF) continue;
        uint64_t nKey = morton3D64(nx, ny, nz);
        uint32_t start = 0, end = 0;
        if (!lookupCellRange(nKey, tableMask, tableKeys, tableStart, tableEnd, start, end)) continue;
        uint32_t len = end - start;
        if (len == 0u) continue;

        uint32_t stride = 1u;
        uint32_t offset = 0u;
        if (dx == 0 && dy == 0 && dz == 0) {
          uint32_t half = maxChecks >> 1;
          uint32_t winStart = (k > start + half) ? (k - half) : start;
          if (winStart + maxChecks + 1u > end) {
            winStart = (end > start + maxChecks + 1u) ? (end - maxChecks - 1u) : start;
          }
          start = winStart;
        } else if (len > maxChecks) {
          stride = len / maxChecks;
          if (stride < 1u) stride = 1u;
          offset = k % stride;
        }

        uint32_t checks = 0u;
        for (uint32_t m = start + offset; m < end && checks < maxChecks; m += stride) {
          if (m == k) continue;
          checks++;
          float4 pmJ = sPosMass[m];
          float ddx = xi - pmJ.x;
          float ddy = yi - pmJ.y;
          float ddz = zi - pmJ.z;
          float distSq = ddx * ddx + ddy * ddy + ddz * ddz;
          if (distSq > maxDistSq) continue;

          float wj = pmJ.w;
          float wSum = wi + wj;
          float invW = __fdividef(1.0f, fmaxf(1e-30f, wSum));
          float fi = wi * invW;
          float fj = wj * invW;
          float fifj = fi * fj;
          float fifjNorm = fifj * invKlRegF;

          float4 caJ = sCovA[m];
          float2 cbJ = sCovB[m];
          float m00 = fi * c00i + fj * caJ.x + fifjNorm * ddx * ddx;
          float m01 = fi * c01i + fj * caJ.y + fifjNorm * ddx * ddy;
          float m02 = fi * c02i + fj * caJ.z + fifjNorm * ddx * ddz;
          float m11 = fi * c11i + fj * caJ.w + fifjNorm * ddy * ddy;
          float m12 = fi * c12i + fj * cbJ.x + fifjNorm * ddy * ddz;
          float m22 = fi * c22i + fj * cbJ.y + fifjNorm * ddz * ddz;

          if (!relaxScaleGuard && (m00 + m11 + m22) > traceLimitNorm) continue;

          float4 rlJ = sRgbLogDet[m];
          float ldM = sym3x3LogDetUnitF(m00, m01, m02, m11, m12, m22);
          float dGeom = 0.5f * (ldM - (fi * ldI + fj * rlJ.w));
          if (dGeom < 0.0f) dGeom = 0.0f;

          float dr = ri - rlJ.x;
          float dg = gi - rlJ.y;
          float db = bi - rlJ.z;
          float dColor = fifj * (dr * dr + dg * dg + db * db);

          uint32_t j = sortedIds[m];
          if (shScale > 0.0f) {
            uint32_t siBase = i * shDim, sjBase = j * shDim;
            float shSq = 0.0f;
            for (uint32_t d = 0; d < shCheck; ++d) {
              float ds = wShN[siBase + d] - wShN[sjBase + d];
              shSq += ds * ds;
            }
            dColor += shScale * fifj * shSq;
          }

          float massFactor = (massPower == 1.0f) ? wSum : __powf(wSum, massPower);
          float cost = massFactor * (gWeight * dGeom + cWeight * dColor);
          if (cost < bestCost || (cost == bestCost && static_cast<int32_t>(j) < bestJ)) {
            bestCost = cost;
            bestJ = static_cast<int32_t>(j);
          }
        }
      }
    }
  }

  // Canonicalize edge (min, max) so reciprocal pairs collapse cleanly during matching
  if (bestJ != -1) {
    uint32_t uj = static_cast<uint32_t>(bestJ);
    candA[k] = i < uj ? i : uj;
    candB[k] = static_cast<int32_t>(i < uj ? uj : i);
    candCost[k] = bestCost;
  } else {
    candA[k] = i;
    candB[k] = -1;
    candCost[k] = 1e38f;
  }
}

__global__ void resetNodeBestKeyKernel(
    uint32_t activeCount,
    const uint32_t* __restrict__ activeIds,
    uint64_t* __restrict__ nodeBestKey) {
  uint32_t k = blockIdx.x * blockDim.x + threadIdx.x;
  if (k < activeCount) {
    nodeBestKey[activeIds[k]] = EMPTY_KEY;
  }
}

__global__ void resetMatchedKernel(
    uint32_t activeCount,
    const uint32_t* __restrict__ activeIds,
    uint8_t* __restrict__ matched) {
  uint32_t k = blockIdx.x * blockDim.x + threadIdx.x;
  if (k < activeCount) {
    matched[activeIds[k]] = 0;
  }
}

__global__ void proposeMinEdgeKernel(
    uint32_t activeCount,
    const uint32_t* __restrict__ candA,
    const int32_t* __restrict__ candB,
    const float* __restrict__ candCost,
    const uint8_t* __restrict__ matched,
    uint64_t* __restrict__ nodeBestKey) {
  uint32_t k = blockIdx.x * blockDim.x + threadIdx.x;
  if (k >= activeCount) return;
  int32_t bSigned = candB[k];
  if (bSigned < 0) return;
  uint32_t a = candA[k];
  uint32_t b = static_cast<uint32_t>(bSigned);
  if (matched[a] || matched[b]) return;
  uint64_t key = (static_cast<uint64_t>(floatToSortableUint(candCost[k])) << 32) | static_cast<uint64_t>(k);
  atomicMin(reinterpret_cast<unsigned long long*>(&nodeBestKey[a]), static_cast<unsigned long long>(key));
  atomicMin(reinterpret_cast<unsigned long long*>(&nodeBestKey[b]), static_cast<unsigned long long>(key));
}

__global__ void acceptMinEdgeKernel(
    uint32_t activeCount,
    const uint32_t* __restrict__ candA,
    const int32_t* __restrict__ candB,
    const float* __restrict__ candCost,
    const uint64_t* __restrict__ nodeBestKey,
    uint8_t* __restrict__ matched,
    uint32_t* __restrict__ accA,
    uint32_t* __restrict__ accB,
    uint64_t* __restrict__ accCostKey,
    uint32_t* __restrict__ accIdx,
    uint32_t* __restrict__ dNumAccepted) {
  uint32_t k = blockIdx.x * blockDim.x + threadIdx.x;
  if (k >= activeCount) return;
  int32_t bSigned = candB[k];
  if (bSigned < 0) return;
  uint32_t a = candA[k];
  uint32_t b = static_cast<uint32_t>(bSigned);
  if (matched[a] || matched[b]) return;
  uint32_t costKey = floatToSortableUint(candCost[k]);
  uint64_t key = (static_cast<uint64_t>(costKey) << 32) | static_cast<uint64_t>(k);
  if (nodeBestKey[a] == key && nodeBestKey[b] == key) {
    matched[a] = 1;
    matched[b] = 1;
    uint32_t pos = atomicAdd(dNumAccepted, 1u);
    accA[pos] = a;
    accB[pos] = b;
    accCostKey[pos] = (static_cast<uint64_t>(costKey) << 32) | static_cast<uint64_t>(a);
    accIdx[pos] = pos;
  }
}

__global__ void mergePairsKernel(
    uint32_t mergeCount,
    bool useOrder,
    const uint32_t* __restrict__ order,
    const uint32_t* __restrict__ accA,
    const uint32_t* __restrict__ accB,
    uint32_t shDim,
    bool hasShLabels,
    uint32_t opacityMode,
    double opacityBoost,
    double maxScale,
    double klReg,
    float* __restrict__ wPos,
    float* __restrict__ wScale,
    float* __restrict__ wQuat,
    float* __restrict__ wRgb,
    float* __restrict__ wAlpha,
    double* __restrict__ wCov,
    double* __restrict__ wArea,
    double* __restrict__ wMass,
    double* __restrict__ wLogDet,
    float* __restrict__ wShN,
    uint32_t* __restrict__ wShLabels,
    uint8_t* __restrict__ alive) {
  uint32_t p = blockIdx.x * blockDim.x + threadIdx.x;
  if (p >= mergeCount) return;
  uint32_t idx = useOrder ? order[p] : p;
  uint32_t a = accA[idx];
  uint32_t b = accB[idx];

  double wa = wMass[a], wb = wMass[b];
  double wSum = wa + wb;
  double invW = 1.0 / fmax(1e-30, wSum);
  double fa = wa * invW;
  double fb = wb * invW;
  double fafb = fa * fb;

  uint32_t a3 = a * 3u, b3 = b * 3u;
  uint32_t a4 = a * 4u;
  uint32_t a6 = a * 6u, b6 = b * 6u;

  double ax = wPos[a3 + 0], ay = wPos[a3 + 1], az = wPos[a3 + 2];
  double bx = wPos[b3 + 0], by = wPos[b3 + 1], bz = wPos[b3 + 2];
  double dx = ax - bx, dy = ay - by, dz = az - bz;

  wPos[a3 + 0] = static_cast<float>(fa * ax + fb * bx);
  wPos[a3 + 1] = static_cast<float>(fa * ay + fb * by);
  wPos[a3 + 2] = static_cast<float>(fa * az + fb * bz);

  double m00 = fa * wCov[a6 + 0] + fb * wCov[b6 + 0] + fafb * dx * dx;
  double m01 = fa * wCov[a6 + 1] + fb * wCov[b6 + 1] + fafb * dx * dy;
  double m02 = fa * wCov[a6 + 2] + fb * wCov[b6 + 2] + fafb * dx * dz;
  double m11 = fa * wCov[a6 + 3] + fb * wCov[b6 + 3] + fafb * dy * dy;
  double m12 = fa * wCov[a6 + 4] + fb * wCov[b6 + 4] + fafb * dy * dz;
  double m22 = fa * wCov[a6 + 5] + fb * wCov[b6 + 5] + fafb * dz * dz;

  double sx, sy, sz, qw, qx, qy, qz;
  decomposeSym3x3ToQuatScaleD(m00, m01, m02, m11, m12, m22, maxScale, sx, sy, sz, qw, qx, qy, qz);
  wScale[a3 + 0] = static_cast<float>(sx);
  wScale[a3 + 1] = static_cast<float>(sy);
  wScale[a3 + 2] = static_cast<float>(sz);
  wQuat[a4 + 0] = static_cast<float>(qw);
  wQuat[a4 + 1] = static_cast<float>(qx);
  wQuat[a4 + 2] = static_cast<float>(qy);
  wQuat[a4 + 3] = static_cast<float>(qz);

  double rc00, rc01, rc02, rc11, rc12, rc22;
  quatScaleToCovD(qw, qx, qy, qz, sx, sy, sz, rc00, rc01, rc02, rc11, rc12, rc22);
  wCov[a6 + 0] = rc00; wCov[a6 + 1] = rc01; wCov[a6 + 2] = rc02;
  wCov[a6 + 3] = rc11; wCov[a6 + 4] = rc12; wCov[a6 + 5] = rc22;
  wLogDet[a] = sym3x3LogDetRegD(rc00, rc01, rc02, rc11, rc12, rc22, klReg);

  wRgb[a3 + 0] = static_cast<float>(fa * wRgb[a3 + 0] + fb * wRgb[b3 + 0]);
  wRgb[a3 + 1] = static_cast<float>(fa * wRgb[a3 + 1] + fb * wRgb[b3 + 1]);
  wRgb[a3 + 2] = static_cast<float>(fa * wRgb[a3 + 2] + fb * wRgb[b3 + 2]);
  if (shDim > 0u) {
    uint32_t sa = a * shDim, sb = b * shDim;
    for (uint32_t d = 0; d < shDim; ++d) {
      wShN[sa + d] = static_cast<float>(fa * wShN[sa + d] + fb * wShN[sb + d]);
    }
  }
  if (hasShLabels && wb > wa) {
    wShLabels[a] = wShLabels[b];
  }

  double areaNew = projectedAreaD(sx, sy, sz);
  double alphaNew = computeMergedAlphaD(wAlpha[a], wArea[a], wAlpha[b], wArea[b], areaNew, wa, wb, opacityMode, opacityBoost);
  wAlpha[a] = static_cast<float>(alphaNew);
  wArea[a] = areaNew;
  wMass[a] = computeMassWeightD(alphaNew, sx, sy, sz, opacityMode);
  alive[b] = 0;
}

__global__ void gatherAliveFlagsKernel(
    uint32_t activeCount,
    const uint32_t* __restrict__ activeIds,
    const uint8_t* __restrict__ alive,
    uint8_t* __restrict__ flagsOut) {
  uint32_t k = blockIdx.x * blockDim.x + threadIdx.x;
  if (k < activeCount) {
    flagsOut[k] = alive[activeIds[k]];
  }
}

__global__ void gatherMassKeysKernel(
    uint32_t activeCount,
    const uint32_t* __restrict__ activeIds,
    const double* __restrict__ wMass,
    uint64_t* __restrict__ massKeysOut) {
  uint32_t k = blockIdx.x * blockDim.x + threadIdx.x;
  if (k < activeCount) {
    uint32_t id = activeIds[k];
    massKeysOut[k] = (static_cast<uint64_t>(floatToSortableUint(static_cast<float>(wMass[id]))) << 32) | static_cast<uint64_t>(id);
  }
}

__global__ void computeMorton30Kernel(
    uint32_t M,
    const uint32_t* __restrict__ activeIds,
    const float* __restrict__ wPos,
    const float* __restrict__ aabb,
    uint32_t* __restrict__ keysOut,
    uint32_t* __restrict__ idsOut) {
  uint32_t k = blockIdx.x * blockDim.x + threadIdx.x;
  if (k >= M) return;
  uint32_t id = activeIds[k];
  uint32_t p3 = id * 3u;
  float invX = 1023.0f / fmaxf(1e-8f, aabb[3] - aabb[0]);
  float invY = 1023.0f / fmaxf(1e-8f, aabb[4] - aabb[1]);
  float invZ = 1023.0f / fmaxf(1e-8f, aabb[5] - aabb[2]);
  int gx = static_cast<int>((wPos[p3 + 0] - aabb[0]) * invX);
  int gy = static_cast<int>((wPos[p3 + 1] - aabb[1]) * invY);
  int gz = static_cast<int>((wPos[p3 + 2] - aabb[2]) * invZ);
  gx = gx < 0 ? 0 : (gx > 1023 ? 1023 : gx);
  gy = gy < 0 ? 0 : (gy > 1023 ? 1023 : gy);
  gz = gz < 0 ? 0 : (gz > 1023 ? 1023 : gz);
  keysOut[k] = part1By2_10(gx) | (part1By2_10(gy) << 1) | (part1By2_10(gz) << 2);
  idsOut[k] = id;
}

__global__ void pack4dv1ChunkKernel(
    uint32_t M,
    uint32_t shBands,
    uint32_t shDim,
    const uint32_t* __restrict__ orderedIds,
    const float* __restrict__ wPos,
    const float* __restrict__ wScale,
    const float* __restrict__ wQuat,
    const float* __restrict__ wRgb,
    const float* __restrict__ wAlpha,
    const float* __restrict__ wShN,
    float* __restrict__ chunksOut,
    uint32_t* __restrict__ packedOut,
    uint8_t* __restrict__ shOut) {
  uint32_t c = blockIdx.x;
  uint32_t tid = threadIdx.x;
  uint32_t i = c * 256u + tid;
  bool valid = i < M;

  float px = 0.0f, py = 0.0f, pz = 0.0f;
  float lsx = -14.0f, lsy = -14.0f, lsz = -14.0f;
  float cr = 0.0f, cg = 0.0f, cb = 0.0f;
  float a = MIN_VISIBLE_ALPHA;
  float q0 = 1.0f, q1 = 0.0f, q2 = 0.0f, q3 = 0.0f;
  float shMinT = 1e30f, shMaxT = -1e30f;
  uint32_t id = 0u;

  if (valid) {
    id = orderedIds[i];
    uint32_t id3 = id * 3u, id4 = id * 4u;
    px = wPos[id3 + 0]; py = wPos[id3 + 1]; pz = wPos[id3 + 2];
    lsx = logf(fmaxf(MIN_SCALE, wScale[id3 + 0]));
    lsy = logf(fmaxf(MIN_SCALE, wScale[id3 + 1]));
    lsz = logf(fmaxf(MIN_SCALE, wScale[id3 + 2]));
    q0 = wQuat[id4 + 0]; q1 = wQuat[id4 + 1]; q2 = wQuat[id4 + 2]; q3 = wQuat[id4 + 3];
    cr = wRgb[id3 + 0]; cg = wRgb[id3 + 1]; cb = wRgb[id3 + 2];
    if (shBands == 0u) {
      if (cr < 0.0f) cr = 0.0f;
      if (cg < 0.0f) cg = 0.0f;
      if (cb < 0.0f) cb = 0.0f;
    }
    a = wAlpha[id];
    if (shDim > 0u) {
      uint32_t sb = id * shDim;
      for (uint32_t d = 0; d < shDim; ++d) {
        float v = wShN[sb + d];
        if (v < shMinT) shMinT = v;
        if (v > shMaxT) shMaxT = v;
      }
    }
  }

  using BlockReduce = cub::BlockReduce<float, 256>;
  __shared__ typename BlockReduce::TempStorage temp;
  __shared__ float sChunk[20];

  auto reduceMinMax = [&](float v, int loSlot, int hiSlot) {
    float lo = BlockReduce(temp).Reduce(valid ? v : 1e30f, cub::Min()); __syncthreads();
    float hi = BlockReduce(temp).Reduce(valid ? v : -1e30f, cub::Max()); __syncthreads();
    if (tid == 0) { sChunk[loSlot] = lo; sChunk[hiSlot] = hi; }
  };

  reduceMinMax(px,  0, 3);
  reduceMinMax(py,  1, 4);
  reduceMinMax(pz,  2, 5);
  reduceMinMax(lsx, 6, 9);
  reduceMinMax(lsy, 7, 10);
  reduceMinMax(lsz, 8, 11);
  reduceMinMax(cr, 12, 15);
  reduceMinMax(cg, 13, 16);
  reduceMinMax(cb, 14, 17);
  if (shDim > 0u) {
    float sLo = BlockReduce(temp).Reduce(shMinT, cub::Min()); __syncthreads();
    float sHi = BlockReduce(temp).Reduce(shMaxT, cub::Max()); __syncthreads();
    if (tid == 0) { sChunk[18] = sLo; sChunk[19] = sHi; }
  } else if (tid == 0) {
    sChunk[18] = 0.0f; sChunk[19] = 0.0f;
  }
  __syncthreads();

  if (tid == 0) {
    if (!(sChunk[3] > sChunk[0])) sChunk[3] = sChunk[0] + 1e-6f;
    if (!(sChunk[4] > sChunk[1])) sChunk[4] = sChunk[1] + 1e-6f;
    if (!(sChunk[5] > sChunk[2])) sChunk[5] = sChunk[2] + 1e-6f;
    sChunk[6] = fmaxf(-14.0f, sChunk[6]);
    sChunk[7] = fmaxf(-14.0f, sChunk[7]);
    sChunk[8] = fmaxf(-14.0f, sChunk[8]);
    sChunk[9]  = fmaxf(sChunk[6] + 1e-6f, sChunk[9]);
    sChunk[10] = fmaxf(sChunk[7] + 1e-6f, sChunk[10]);
    sChunk[11] = fmaxf(sChunk[8] + 1e-6f, sChunk[11]);
    if (!(sChunk[15] > sChunk[12])) sChunk[15] = sChunk[12] + 1e-6f;
    if (!(sChunk[16] > sChunk[13])) sChunk[16] = sChunk[13] + 1e-6f;
    if (!(sChunk[17] > sChunk[14])) sChunk[17] = sChunk[14] + 1e-6f;
    if (shDim > 0u) {
      if (!(sChunk[19] > sChunk[18])) sChunk[19] = sChunk[18] + 1e-6f;
    }
    uint32_t cbBase = c * 20u;
    for (int k = 0; k < 20; ++k) chunksOut[cbBase + k] = sChunk[k];
  }
  __syncthreads();

  if (!valid) return;

  auto clampInt = [](int v, int lo, int hi) -> uint32_t {
    return static_cast<uint32_t>(v < lo ? lo : (v > hi ? hi : v));
  };

  uint32_t qx = clampInt(static_cast<int>(llroundf((px - sChunk[0]) * (2047.0f / (sChunk[3] - sChunk[0])))), 0, 2047);
  uint32_t qy = clampInt(static_cast<int>(llroundf((py - sChunk[1]) * (1023.0f / (sChunk[4] - sChunk[1])))), 0, 1023);
  uint32_t qz = clampInt(static_cast<int>(llroundf((pz - sChunk[2]) * (2047.0f / (sChunk[5] - sChunk[2])))), 0, 2047);
  uint32_t p4 = i * 4u;
  packedOut[p4 + 0] = (qx << 21) | (qy << 11) | qz;

  float a0 = fabsf(q0), a1 = fabsf(q1), a2 = fabsf(q2), a3 = fabsf(q3);
  uint32_t largest = 0u; float maxA = a0;
  if (a1 > maxA) { maxA = a1; largest = 1u; }
  if (a2 > maxA) { maxA = a2; largest = 2u; }
  if (a3 > maxA) { largest = 3u; }
  float sign = ((largest == 0u ? q0 : (largest == 1u ? q1 : (largest == 2u ? q2 : q3))) < 0.0f) ? -1.0f : 1.0f;
  q0 *= sign; q1 *= sign; q2 *= sign; q3 *= sign;
  float s0, s1, s2;
  if (largest == 0u)      { s0 = q1; s1 = q2; s2 = q3; }
  else if (largest == 1u) { s0 = q0; s1 = q2; s2 = q3; }
  else if (largest == 2u) { s0 = q0; s1 = q1; s2 = q3; }
  else                    { s0 = q0; s1 = q1; s2 = q2; }
  uint32_t r0 = clampInt(static_cast<int>(llroundf((s0 * INV_SQRT2_F + 0.5f) * 1023.0f)), 0, 1023);
  uint32_t r1 = clampInt(static_cast<int>(llroundf((s1 * INV_SQRT2_F + 0.5f) * 1023.0f)), 0, 1023);
  uint32_t r2 = clampInt(static_cast<int>(llroundf((s2 * INV_SQRT2_F + 0.5f) * 1023.0f)), 0, 1023);
  packedOut[p4 + 1] = (largest << 30) | (r0 << 20) | (r1 << 10) | r2;

  uint32_t sqx = clampInt(static_cast<int>(llroundf((lsx - sChunk[6]) * (2047.0f / (sChunk[9]  - sChunk[6])))), 0, 2047);
  uint32_t sqy = clampInt(static_cast<int>(llroundf((lsy - sChunk[7]) * (1023.0f / (sChunk[10] - sChunk[7])))), 0, 1023);
  uint32_t sqz = clampInt(static_cast<int>(llroundf((lsz - sChunk[8]) * (2047.0f / (sChunk[11] - sChunk[8])))), 0, 2047);
  packedOut[p4 + 2] = (sqx << 21) | (sqy << 11) | sqz;

  uint32_t cqr = clampInt(static_cast<int>(llroundf((cr - sChunk[12]) * (255.0f / (sChunk[15] - sChunk[12])))), 0, 255);
  uint32_t cqg = clampInt(static_cast<int>(llroundf((cg - sChunk[13]) * (255.0f / (sChunk[16] - sChunk[13])))), 0, 255);
  uint32_t cqb = clampInt(static_cast<int>(llroundf((cb - sChunk[14]) * (255.0f / (sChunk[17] - sChunk[14])))), 0, 255);
  uint32_t cqa = clampInt(static_cast<int>(llroundf(a * 255.0f)), 1, 255);
  packedOut[p4 + 3] = (cqr << 24) | (cqg << 16) | (cqb << 8) | cqa;

  if (shDim > 0u) {
    float invSh = 255.0f / (sChunk[19] - sChunk[18]);
    uint32_t sb = id * shDim;
    uint32_t db = i * shDim;
    for (uint32_t d = 0; d < shDim; ++d) {
      shOut[db + d] = static_cast<uint8_t>(clampInt(static_cast<int>(llroundf((wShN[sb + d] - sChunk[18]) * invSh)), 0, 255));
    }
  }
}

__global__ void packSoaOutputKernel(
    uint32_t M,
    uint32_t shDim,
    bool hasShLabels,
    const uint32_t* __restrict__ activeIds,
    const float* __restrict__ wPos,
    const float* __restrict__ wScale,
    const float* __restrict__ wQuat,
    const float* __restrict__ wRgb,
    const float* __restrict__ wAlpha,
    const float* __restrict__ wShN,
    const uint32_t* __restrict__ wShLabels,
    float* __restrict__ outPos,
    float* __restrict__ outScale,
    float* __restrict__ outLogScale,
    float* __restrict__ outQuat,
    float* __restrict__ outRgb,
    float* __restrict__ outAlpha,
    float* __restrict__ outShN,
    uint32_t* __restrict__ outShLabels) {
  uint32_t k = blockIdx.x * blockDim.x + threadIdx.x;
  if (k >= M) return;
  uint32_t id = activeIds[k];
  uint32_t s3 = id * 3u, d3 = k * 3u;
  uint32_t s4 = id * 4u, d4 = k * 4u;
  outPos[d3 + 0] = wPos[s3 + 0]; outPos[d3 + 1] = wPos[s3 + 1]; outPos[d3 + 2] = wPos[s3 + 2];
  float sx = fmaxf(MIN_SCALE, wScale[s3 + 0]);
  float sy = fmaxf(MIN_SCALE, wScale[s3 + 1]);
  float sz = fmaxf(MIN_SCALE, wScale[s3 + 2]);
  outScale[d3 + 0] = sx; outScale[d3 + 1] = sy; outScale[d3 + 2] = sz;
  outLogScale[d3 + 0] = logf(sx); outLogScale[d3 + 1] = logf(sy); outLogScale[d3 + 2] = logf(sz);
  outQuat[d4 + 0] = wQuat[s4 + 0]; outQuat[d4 + 1] = wQuat[s4 + 1];
  outQuat[d4 + 2] = wQuat[s4 + 2]; outQuat[d4 + 3] = wQuat[s4 + 3];
  outRgb[d3 + 0] = wRgb[s3 + 0]; outRgb[d3 + 1] = wRgb[s3 + 1]; outRgb[d3 + 2] = wRgb[s3 + 2];
  outAlpha[k] = wAlpha[id];
  if (shDim > 0u) {
    uint32_t sb = id * shDim, db = k * shDim;
    for (uint32_t d = 0; d < shDim; ++d) outShN[db + d] = wShN[sb + d];
  }
  if (hasShLabels) outShLabels[k] = wShLabels[id];
}

// -----------------------------------------------------------------------------
// Persistent Reusable GPU Memory Pool & Engine
// -----------------------------------------------------------------------------

#define CUDA_CHECK(expr) do { \
  cudaError_t _e = (expr); \
  if (_e != cudaSuccess) { \
    errOut = std::string("CUDA error at ") + #expr + ": " + cudaGetErrorString(_e); \
    return false; \
  } \
} while (0)

template <typename T>
struct DevBuf {
  T* ptr = nullptr;
  size_t cap = 0;

  bool ensure(size_t n, uint64_t& curBytes, uint64_t& peakBytes, std::string& errOut) {
    if (n <= cap) return true;
    size_t newCap = std::max(n, cap + cap / 2 + 1024);
    if (ptr) {
      cudaFree(ptr);
      curBytes -= cap * sizeof(T);
      ptr = nullptr;
      cap = 0;
    }
    cudaError_t e = cudaMalloc(&ptr, newCap * sizeof(T));
    if (e != cudaSuccess) {
      errOut = std::string("cudaMalloc failed: ") + cudaGetErrorString(e);
      return false;
    }
    cap = newCap;
    curBytes += cap * sizeof(T);
    if (curBytes > peakBytes) peakBytes = curBytes;
    return true;
  }

  void release(uint64_t& curBytes) {
    if (ptr) {
      cudaFree(ptr);
      curBytes -= cap * sizeof(T);
      ptr = nullptr;
      cap = 0;
    }
  }
};

struct GpuMomentMergeEngine {
  cudaStream_t stream = nullptr;
  cudaEvent_t ev0 = nullptr, ev1 = nullptr, ev2 = nullptr, ev3 = nullptr, ev4 = nullptr, ev5 = nullptr;
  uint64_t curVram = 0;
  uint64_t peakVram = 0;

  // Raw 4DV1 staging on GPU
  DevBuf<uint8_t> dRawIn;
  DevBuf<uint8_t> dRawOut;

  // Input SoA
  DevBuf<float> dInPos, dInScale, dInQuat, dInRgb, dInAlpha, dInShN;
  DevBuf<uint32_t> dInShLabels;

  // Stage 1 buffers
  DevBuf<uint8_t> dKeepMask;
  DevBuf<uint32_t> dVoxelCounts;
  DevBuf<uint8_t> dVoxelKeep;
  DevBuf<uint32_t> dIota, dSurvivorSrcIdx, dLowAlphaIdx, dLowAlphaIdxSorted, dCounters;
  DevBuf<uint64_t> dLowAlphaKey, dLowAlphaKeySorted;
  DevBuf<float> dSamplePos, dSampleAlpha, dSampleRadii;

  // Working SoA
  DevBuf<float> dWPos, dWScale, dWQuat, dWRgb, dWAlpha, dWShN;
  DevBuf<double> dWCov, dWArea, dWMass, dWLogDet;
  DevBuf<uint32_t> dWShLabels;
  DevBuf<uint8_t> dAlive, dAliveFlags, dMatched;
  DevBuf<uint32_t> dActiveIdsA, dActiveIdsB;
  DevBuf<float> dAabb;

  // Spatial grid + matching
  DevBuf<uint64_t> dCellKeysIn, dCellKeysSorted, dTableKeys, dNodeBestKey;
  DevBuf<uint32_t> dSortedIds, dTableStart, dTableEnd;
  DevBuf<float4> dSPosMass, dSRgbLogDet, dSCovA;
  DevBuf<float2> dSCovB;
  DevBuf<uint32_t> dCandA, dAccA, dAccB, dAccIdx, dAccIdxSorted;
  DevBuf<uint64_t> dAccCostKey, dAccCostKeySorted;
  DevBuf<int32_t> dCandB;
  DevBuf<float> dCandCost;
  DevBuf<uint32_t> dMortonKeysIn, dMortonKeysOut, dMortonIdsIn, dMortonIdsOut;
  DevBuf<uint32_t> dSelectNumOut;

  // SoA output staging
  DevBuf<float> dOutPos, dOutScale, dOutLogScale, dOutQuat, dOutRgb, dOutAlpha, dOutShN;
  DevBuf<uint32_t> dOutShLabels;

  // CUB temp storage
  DevBuf<uint8_t> dCubTemp;

  // Pinned host scratch for small readbacks (<= 100KB)
  float* hSamplePos = nullptr;
  float* hSampleAlpha = nullptr;
  float* hSampleRadii = nullptr;
  uint32_t* hSmallU32 = nullptr;

  bool init(std::string& errOut) {
    CUDA_CHECK(cudaStreamCreate(&stream));
    CUDA_CHECK(cudaEventCreate(&ev0));
    CUDA_CHECK(cudaEventCreate(&ev1));
    CUDA_CHECK(cudaEventCreate(&ev2));
    CUDA_CHECK(cudaEventCreate(&ev3));
    CUDA_CHECK(cudaEventCreate(&ev4));
    CUDA_CHECK(cudaEventCreate(&ev5));
    CUDA_CHECK(cudaHostAlloc(&hSamplePos, 8192 * 3 * sizeof(float), cudaHostAllocDefault));
    CUDA_CHECK(cudaHostAlloc(&hSampleAlpha, 8192 * sizeof(float), cudaHostAllocDefault));
    CUDA_CHECK(cudaHostAlloc(&hSampleRadii, 8192 * sizeof(float), cudaHostAllocDefault));
    CUDA_CHECK(cudaHostAlloc(&hSmallU32, 16 * sizeof(uint32_t), cudaHostAllocDefault));
    return true;
  }

  void destroy() {
    dRawIn.release(curVram); dRawOut.release(curVram);
    dInPos.release(curVram); dInScale.release(curVram); dInQuat.release(curVram);
    dInRgb.release(curVram); dInAlpha.release(curVram); dInShN.release(curVram); dInShLabels.release(curVram);
    dKeepMask.release(curVram); dVoxelCounts.release(curVram); dVoxelKeep.release(curVram);
    dIota.release(curVram); dSurvivorSrcIdx.release(curVram);
    dLowAlphaIdx.release(curVram); dLowAlphaIdxSorted.release(curVram); dCounters.release(curVram);
    dLowAlphaKey.release(curVram); dLowAlphaKeySorted.release(curVram);
    dSamplePos.release(curVram); dSampleAlpha.release(curVram); dSampleRadii.release(curVram);
    dWPos.release(curVram); dWScale.release(curVram); dWQuat.release(curVram);
    dWRgb.release(curVram); dWAlpha.release(curVram); dWShN.release(curVram);
    dWCov.release(curVram); dWArea.release(curVram); dWMass.release(curVram); dWLogDet.release(curVram);
    dWShLabels.release(curVram); dAlive.release(curVram); dAliveFlags.release(curVram); dMatched.release(curVram);
    dActiveIdsA.release(curVram); dActiveIdsB.release(curVram); dAabb.release(curVram);
    dCellKeysIn.release(curVram); dCellKeysSorted.release(curVram); dTableKeys.release(curVram); dNodeBestKey.release(curVram);
    dSortedIds.release(curVram); dTableStart.release(curVram); dTableEnd.release(curVram);
    dSPosMass.release(curVram); dSRgbLogDet.release(curVram); dSCovA.release(curVram); dSCovB.release(curVram);
    dCandA.release(curVram); dAccA.release(curVram); dAccB.release(curVram);
    dAccCostKey.release(curVram); dAccCostKeySorted.release(curVram); dAccIdx.release(curVram); dAccIdxSorted.release(curVram);
    dCandB.release(curVram); dCandCost.release(curVram);
    dMortonKeysIn.release(curVram); dMortonKeysOut.release(curVram);
    dMortonIdsIn.release(curVram); dMortonIdsOut.release(curVram);
    dSelectNumOut.release(curVram);
    dOutPos.release(curVram); dOutScale.release(curVram); dOutLogScale.release(curVram);
    dOutQuat.release(curVram); dOutRgb.release(curVram); dOutAlpha.release(curVram);
    dOutShN.release(curVram); dOutShLabels.release(curVram);
    dCubTemp.release(curVram);

    if (hSamplePos) { cudaFreeHost(hSamplePos); hSamplePos = nullptr; }
    if (hSampleAlpha) { cudaFreeHost(hSampleAlpha); hSampleAlpha = nullptr; }
    if (hSampleRadii) { cudaFreeHost(hSampleRadii); hSampleRadii = nullptr; }
    if (hSmallU32) { cudaFreeHost(hSmallU32); hSmallU32 = nullptr; }
    if (ev0) { cudaEventDestroy(ev0); ev0 = nullptr; }
    if (ev1) { cudaEventDestroy(ev1); ev1 = nullptr; }
    if (ev2) { cudaEventDestroy(ev2); ev2 = nullptr; }
    if (ev3) { cudaEventDestroy(ev3); ev3 = nullptr; }
    if (ev4) { cudaEventDestroy(ev4); ev4 = nullptr; }
    if (ev5) { cudaEventDestroy(ev5); ev5 = nullptr; }
    if (stream) { cudaStreamDestroy(stream); stream = nullptr; }
  }

  // Runs Stage 1, 2, 3 on dIn* buffers, leaving M active points in dW* indexed by finalActiveIds.
  bool runMergeCoreOnDevice(
      uint32_t count,
      uint32_t shDim,
      bool hasShLabels,
      const MergeParamsBin& cfg,
      uint32_t& outM,
      uint32_t*& outActiveIdsPtr,
      uint32_t& outStage1Pruned,
      uint32_t& outStage3Merges,
      uint32_t& outRounds,
      std::string& errOut) {
    uint32_t budget = cfg.maxPoints > 0u ? cfg.maxPoints : count;
    uint32_t gridCount = (count + BLOCK_SIZE - 1u) / BLOCK_SIZE;

    // 1. Sample core bounds (<= 8192 points)
    uint32_t stride = std::max(1u, (count + 8191u) / 8192u);
    uint32_t numSamples = (count + stride - 1u) / stride;
    if (!dSamplePos.ensure(numSamples * 3u, curVram, peakVram, errOut)) return false;
    if (!dSampleAlpha.ensure(numSamples, curVram, peakVram, errOut)) return false;
    sampleBoundsKernel<<<(numSamples + 255u) / 256u, 256, 0, stream>>>(
        count, stride, numSamples, dInPos.ptr, dInAlpha.ptr, dSamplePos.ptr, dSampleAlpha.ptr);
    CUDA_CHECK(cudaMemcpyAsync(hSamplePos, dSamplePos.ptr, numSamples * 3u * sizeof(float), cudaMemcpyDeviceToHost, stream));
    CUDA_CHECK(cudaMemcpyAsync(hSampleAlpha, dSampleAlpha.ptr, numSamples * sizeof(float), cudaMemcpyDeviceToHost, stream));
    CUDA_CHECK(cudaStreamSynchronize(stream));

    std::vector<float> xs, ys, zs;
    xs.reserve(numSamples); ys.reserve(numSamples); zs.reserve(numSamples);
    auto collectBounds = [&](float minA) {
      xs.clear(); ys.clear(); zs.clear();
      for (uint32_t s = 0; s < numSamples; ++s) {
        if (hSampleAlpha[s] < minA) continue;
        float x = hSamplePos[s * 3 + 0], y = hSamplePos[s * 3 + 1], z = hSamplePos[s * 3 + 2];
        if (!std::isfinite(x + y + z)) continue;
        xs.push_back(x); ys.push_back(y); zs.push_back(z);
      }
    };
    collectBounds(0.15f);
    if (xs.size() < 16) collectBounds(MIN_VISIBLE_ALPHA);

    float coreSpan = 0.0f;
    float loX = -1e30f, hiX = 1e30f, loY = -1e30f, hiY = 1e30f, loZ = -1e30f, hiZ = 1e30f;
    if (xs.size() >= 8) {
      std::sort(xs.begin(), xs.end());
      std::sort(ys.begin(), ys.end());
      std::sort(zs.begin(), zs.end());
      size_t qLo = static_cast<size_t>(std::floor((xs.size() - 1) * 0.005));
      size_t qHi = static_cast<size_t>(std::floor((xs.size() - 1) * 0.995));
      loX = xs[qLo]; hiX = xs[qHi];
      loY = ys[qLo]; hiY = ys[qHi];
      loZ = zs[qLo]; hiZ = zs[qHi];
      coreSpan = std::max({hiX - loX, hiY - loY, hiZ - loZ});
    }

    float floaterMaxScale = coreSpan > 1e-4f ? coreSpan * cfg.floaterScaleRatio : 1e30f;
    float hardMaxScale = coreSpan > 1e-4f ? coreSpan * cfg.hardScaleRatio : 1e30f;
    double maxMergedScale = coreSpan > 1e-4f ? (double)coreSpan * cfg.maxMergedScaleRatio : 1e30;
    float boxPad = coreSpan > 1e-4f ? coreSpan * cfg.outlierBoxMargin : 1e30f;
    float outLoX = coreSpan > 1e-4f ? loX - boxPad : -1e30f;
    float outHiX = coreSpan > 1e-4f ? hiX + boxPad : 1e30f;
    float outLoY = coreSpan > 1e-4f ? loY - boxPad : -1e30f;
    float outHiY = coreSpan > 1e-4f ? hiY + boxPad : 1e30f;
    float outLoZ = coreSpan > 1e-4f ? loZ - boxPad : -1e30f;
    float outHiZ = coreSpan > 1e-4f ? hiZ + boxPad : 1e30f;

    // 1b. Optional 3D Bounded-Voxel 26-Connected-Component Outlier Filter
    if (cfg.filterIsolated != 0u && coreSpan > 1e-4f && count >= 64u) {
      float voxelRatio = count < 4096u ? 0.06f : 0.038f;
      float voxel = coreSpan * voxelRatio;
      float invV = 1.0f / voxel;
      float pad = coreSpan * 0.75f;
      float gMinX = loX - pad, gMinY = loY - pad, gMinZ = loZ - pad;
      int nx = std::min(96, std::max(1, static_cast<int>(std::ceil((hiX - loX + 2.0f * pad) * invV)) + 1));
      int ny = std::min(96, std::max(1, static_cast<int>(std::ceil((hiY - loY + 2.0f * pad) * invV)) + 1));
      int nz = std::min(96, std::max(1, static_cast<int>(std::ceil((hiZ - loZ + 2.0f * pad) * invV)) + 1));
      int nxy = nx * ny;
      int totalCells = nxy * nz;
      if (!dVoxelCounts.ensure(static_cast<size_t>(totalCells), curVram, peakVram, errOut)) return false;
      if (!dVoxelKeep.ensure(static_cast<size_t>(totalCells), curVram, peakVram, errOut)) return false;
      if (!dCounters.ensure(8, curVram, peakVram, errOut)) return false;
      CUDA_CHECK(cudaMemsetAsync(dVoxelCounts.ptr, 0, static_cast<size_t>(totalCells) * sizeof(uint32_t), stream));
      CUDA_CHECK(cudaMemsetAsync(dCounters.ptr, 0, sizeof(uint32_t), stream));

      countIsolatedVoxelsKernel<<<gridCount, BLOCK_SIZE, 0, stream>>>(
          count, gMinX, gMinY, gMinZ, invV, nx, ny, nz,
          dInPos.ptr, dInAlpha.ptr, dVoxelCounts.ptr, dCounters.ptr);

      std::vector<uint32_t> hCounts(static_cast<size_t>(totalCells));
      CUDA_CHECK(cudaMemcpyAsync(hCounts.data(), dVoxelCounts.ptr, static_cast<size_t>(totalCells) * sizeof(uint32_t), cudaMemcpyDeviceToHost, stream));
      CUDA_CHECK(cudaMemcpyAsync(hSmallU32, dCounters.ptr, sizeof(uint32_t), cudaMemcpyDeviceToHost, stream));
      CUDA_CHECK(cudaStreamSynchronize(stream));

      uint32_t visPts = hSmallU32[0];
      if (visPts >= 64u) {
        std::vector<int> occupied;
        occupied.reserve(4096);
        for (int c = 0; c < totalCells; ++c) {
          if (hCounts[c] > 0u) occupied.push_back(c);
        }
        if (!occupied.empty()) {
          std::vector<int> compId(static_cast<size_t>(totalCells), 0);
          std::vector<uint32_t> compSizes;
          compSizes.push_back(0u);
          std::vector<int> q(occupied.size());
          int curComp = 0;
          uint32_t maxCompPts = 0u;
          for (int startCell : occupied) {
            if (compId[startCell] != 0) continue;
            ++curComp;
            size_t head = 0, tail = 0;
            q[tail++] = startCell;
            compId[startCell] = curComp;
            uint32_t pts = 0u;
            while (head < tail) {
              int c = q[head++];
              pts += hCounts[c];
              int gz = c / nxy;
              int rem = c - gz * nxy;
              int gy = rem / nx;
              int gx = rem - gy * nx;
              int x0 = gx > 0 ? gx - 1 : 0, x1 = gx + 1 < nx ? gx + 1 : nx - 1;
              int y0 = gy > 0 ? gy - 1 : 0, y1 = gy + 1 < ny ? gy + 1 : ny - 1;
              int z0 = gz > 0 ? gz - 1 : 0, z1 = gz + 1 < nz ? gz + 1 : nz - 1;
              for (int z = z0; z <= z1; ++z) {
                int zOff = z * nxy;
                for (int y = y0; y <= y1; ++y) {
                  int yzOff = zOff + y * nx;
                  for (int x = x0; x <= x1; ++x) {
                    int nb = yzOff + x;
                    if (hCounts[nb] > 0u && compId[nb] == 0) {
                      compId[nb] = curComp;
                      q[tail++] = nb;
                    }
                  }
                }
              }
            }
            compSizes.push_back(pts);
            if (pts > maxCompPts) maxCompPts = pts;
          }
          if (maxCompPts >= static_cast<uint32_t>(std::floor((double)visPts * 0.35))) {
            uint32_t keepThresh = std::max<uint32_t>(64u, static_cast<uint32_t>(std::floor((double)maxCompPts * 0.02)));
            std::vector<uint8_t> hKeep(static_cast<size_t>(totalCells), 0u);
            uint32_t keptInGrid = 0u;
            for (int c : occupied) {
              if (compSizes[compId[c]] >= keepThresh) {
                hKeep[c] = 1u;
                keptInGrid += hCounts[c];
              }
            }
            if (keptInGrid > 0u && keptInGrid < visPts) {
              CUDA_CHECK(cudaMemcpyAsync(dVoxelKeep.ptr, hKeep.data(), static_cast<size_t>(totalCells), cudaMemcpyHostToDevice, stream));
              applyIsolatedVoxelMaskKernel<<<gridCount, BLOCK_SIZE, 0, stream>>>(
                  count, gMinX, gMinY, gMinZ, invV, nx, ny, nz,
                  dInPos.ptr, dVoxelKeep.ptr, dInAlpha.ptr);
            }
          }
        }
      }
    }

    // 2. Stage 1 classification
    if (!dKeepMask.ensure(count, curVram, peakVram, errOut)) return false;
    if (!dLowAlphaIdx.ensure(count, curVram, peakVram, errOut)) return false;
    if (!dLowAlphaKey.ensure(count, curVram, peakVram, errOut)) return false;
    if (!dCounters.ensure(8, curVram, peakVram, errOut)) return false;
    CUDA_CHECK(cudaMemsetAsync(dCounters.ptr, 0, 8 * sizeof(uint32_t), stream));

    stage1ClassifyKernel<<<gridCount, BLOCK_SIZE, 0, stream>>>(
        count, floaterMaxScale, hardMaxScale, cfg.floaterMaxAlpha, cfg.outlierMaxAlpha, cfg.stage1MinAlpha,
        outLoX, outHiX, outLoY, outHiY, outLoZ, outHiZ,
        dInPos.ptr, dInScale.ptr, dInQuat.ptr, dInRgb.ptr, dInAlpha.ptr,
        dKeepMask.ptr, dLowAlphaIdx.ptr, dLowAlphaKey.ptr, dCounters.ptr);
    CUDA_CHECK(cudaMemcpyAsync(hSmallU32, dCounters.ptr, 5 * sizeof(uint32_t), cudaMemcpyDeviceToHost, stream));
    CUDA_CHECK(cudaStreamSynchronize(stream));

    uint32_t hardRemoved = hSmallU32[0];
    uint32_t stage1Floater = hSmallU32[1];
    uint32_t stage1Outlier = hSmallU32[2];
    uint32_t validCount = hSmallU32[3];
    uint32_t lowAlphaCount = hSmallU32[4];

    int64_t fracCap = static_cast<int64_t>(std::floor((double)count * cfg.stage1MaxPruneFrac))
                    - static_cast<int64_t>(hardRemoved + stage1Floater + stage1Outlier);
    int64_t budgetCap = static_cast<int64_t>(validCount) - static_cast<int64_t>(budget);
    uint32_t maxStage1LowAlpha = static_cast<uint32_t>(std::max<int64_t>(0, std::min(fracCap, budgetCap)));

    if (lowAlphaCount > 0u && maxStage1LowAlpha > 0u) {
      uint32_t toCut = std::min(lowAlphaCount, maxStage1LowAlpha);
      uint32_t* cutSrc = dLowAlphaIdx.ptr;
      if (lowAlphaCount > maxStage1LowAlpha) {
        if (!dLowAlphaKeySorted.ensure(lowAlphaCount, curVram, peakVram, errOut)) return false;
        if (!dLowAlphaIdxSorted.ensure(lowAlphaCount, curVram, peakVram, errOut)) return false;
        size_t tempBytes = 0;
        cub::DeviceRadixSort::SortPairs(nullptr, tempBytes, dLowAlphaKey.ptr, dLowAlphaKeySorted.ptr,
                                        dLowAlphaIdx.ptr, dLowAlphaIdxSorted.ptr, lowAlphaCount, 0, 64, stream);
        if (!dCubTemp.ensure(tempBytes, curVram, peakVram, errOut)) return false;
        cub::DeviceRadixSort::SortPairs(dCubTemp.ptr, tempBytes, dLowAlphaKey.ptr, dLowAlphaKeySorted.ptr,
                                        dLowAlphaIdx.ptr, dLowAlphaIdxSorted.ptr, lowAlphaCount, 0, 64, stream);
        cutSrc = dLowAlphaIdxSorted.ptr;
      }
      clearLowAlphaMaskKernel<<<(toCut + 255u) / 256u, 256, 0, stream>>>(toCut, cutSrc, dKeepMask.ptr);
      validCount -= toCut;
    }

    if (validCount == 0u) {
      uint32_t fb = std::min(count, budget);
      if (fb > 0u) setFallbackMaskKernel<<<(fb + 255u) / 256u, 256, 0, stream>>>(fb, dKeepMask.ptr);
      validCount = fb;
    }
    outStage1Pruned = count - validCount;
    if (validCount == 0u) {
      outM = 0u;
      outActiveIdsPtr = dActiveIdsA.ptr;
      outStage3Merges = 0u;
      outRounds = 0u;
      return true;
    }

    // 3. Compact Stage 1 survivors
    if (!dIota.ensure(count, curVram, peakVram, errOut)) return false;
    if (!dSurvivorSrcIdx.ensure(validCount, curVram, peakVram, errOut)) return false;
    if (!dSelectNumOut.ensure(1, curVram, peakVram, errOut)) return false;
    iotaKernel<<<gridCount, BLOCK_SIZE, 0, stream>>>(count, dIota.ptr);
    {
      size_t tempBytes = 0;
      cub::DeviceSelect::Flagged(nullptr, tempBytes, dIota.ptr, dKeepMask.ptr, dSurvivorSrcIdx.ptr, dSelectNumOut.ptr, count, stream);
      if (!dCubTemp.ensure(tempBytes, curVram, peakVram, errOut)) return false;
      cub::DeviceSelect::Flagged(dCubTemp.ptr, tempBytes, dIota.ptr, dKeepMask.ptr, dSurvivorSrcIdx.ptr, dSelectNumOut.ptr, count, stream);
    }

    uint32_t N = validCount;
    if (!dWPos.ensure(N * 3u, curVram, peakVram, errOut)) return false;
    if (!dWScale.ensure(N * 3u, curVram, peakVram, errOut)) return false;
    if (!dWQuat.ensure(N * 4u, curVram, peakVram, errOut)) return false;
    if (!dWRgb.ensure(N * 3u, curVram, peakVram, errOut)) return false;
    if (!dWAlpha.ensure(N, curVram, peakVram, errOut)) return false;
    if (!dWCov.ensure(N * 6u, curVram, peakVram, errOut)) return false;
    if (!dWArea.ensure(N, curVram, peakVram, errOut)) return false;
    if (!dWMass.ensure(N, curVram, peakVram, errOut)) return false;
    if (!dWLogDet.ensure(N, curVram, peakVram, errOut)) return false;
    if (!dAlive.ensure(N, curVram, peakVram, errOut)) return false;
    if (!dAliveFlags.ensure(N, curVram, peakVram, errOut)) return false;
    if (!dMatched.ensure(N, curVram, peakVram, errOut)) return false;
    if (!dActiveIdsA.ensure(N, curVram, peakVram, errOut)) return false;
    if (!dActiveIdsB.ensure(N, curVram, peakVram, errOut)) return false;
    if (shDim > 0u && !dWShN.ensure(static_cast<size_t>(N) * shDim, curVram, peakVram, errOut)) return false;
    if (hasShLabels && !dWShLabels.ensure(N, curVram, peakVram, errOut)) return false;

    uint32_t radStride = std::max(1u, (N + 8191u) / 8192u);
    uint32_t numRadSamples = (N + radStride - 1u) / radStride;
    if (!dSampleRadii.ensure(numRadSamples, curVram, peakVram, errOut)) return false;

    uint32_t gridN = (N + BLOCK_SIZE - 1u) / BLOCK_SIZE;
    compactStage1AndInitKernel<<<gridN, BLOCK_SIZE, 0, stream>>>(
        N, shDim, hasShLabels, cfg.opacityMode,
        dSurvivorSrcIdx.ptr, dInPos.ptr, dInScale.ptr, dInQuat.ptr, dInRgb.ptr, dInAlpha.ptr,
        shDim > 0u ? dInShN.ptr : nullptr, hasShLabels ? dInShLabels.ptr : nullptr,
        dWPos.ptr, dWScale.ptr, dWQuat.ptr, dWRgb.ptr, dWAlpha.ptr,
        dWCov.ptr, dWArea.ptr, dWMass.ptr,
        shDim > 0u ? dWShN.ptr : nullptr, hasShLabels ? dWShLabels.ptr : nullptr,
        dAlive.ptr, dActiveIdsA.ptr, radStride, numRadSamples, dSampleRadii.ptr);

    CUDA_CHECK(cudaMemcpyAsync(hSampleRadii, dSampleRadii.ptr, numRadSamples * sizeof(float), cudaMemcpyDeviceToHost, stream));
    CUDA_CHECK(cudaStreamSynchronize(stream));
    std::sort(hSampleRadii, hSampleRadii + numRadSamples);
    double medianR = numRadSamples > 0u ? (double)hSampleRadii[numRadSamples >> 1] : (coreSpan > 0.0f ? coreSpan * 0.002 : 0.01);
    double klReg = std::max(1e-10, std::pow(std::max(MIN_SCALE_D, medianR * cfg.klRegScaleRatio), 2.0));

    initLogDetKernel<<<gridN, BLOCK_SIZE, 0, stream>>>(N, klReg, dWCov.ptr, dWLogDet.ptr);

    // 4. Stage 2 & 3 Iterative Rounds
    uint32_t activeCount = N;
    uint32_t* curActive = dActiveIdsA.ptr;
    uint32_t* nextActive = dActiveIdsB.ptr;

    uint32_t tableSize = nextPow2(std::max<uint32_t>(1024u, N * 2u));
    uint32_t tableMask = tableSize - 1u;
    if (!dAabb.ensure(6, curVram, peakVram, errOut)) return false;
    if (!dCellKeysIn.ensure(N, curVram, peakVram, errOut)) return false;
    if (!dCellKeysSorted.ensure(N, curVram, peakVram, errOut)) return false;
    if (!dSortedIds.ensure(N, curVram, peakVram, errOut)) return false;
    if (!dTableKeys.ensure(tableSize, curVram, peakVram, errOut)) return false;
    if (!dTableStart.ensure(tableSize, curVram, peakVram, errOut)) return false;
    if (!dTableEnd.ensure(tableSize, curVram, peakVram, errOut)) return false;
    if (!dSPosMass.ensure(N, curVram, peakVram, errOut)) return false;
    if (!dSRgbLogDet.ensure(N, curVram, peakVram, errOut)) return false;
    if (!dSCovA.ensure(N, curVram, peakVram, errOut)) return false;
    if (!dSCovB.ensure(N, curVram, peakVram, errOut)) return false;
    if (!dCandA.ensure(N, curVram, peakVram, errOut)) return false;
    if (!dCandB.ensure(N, curVram, peakVram, errOut)) return false;
    if (!dCandCost.ensure(N, curVram, peakVram, errOut)) return false;
    if (!dNodeBestKey.ensure(N, curVram, peakVram, errOut)) return false;
    if (!dAccA.ensure(N, curVram, peakVram, errOut)) return false;
    if (!dAccB.ensure(N, curVram, peakVram, errOut)) return false;
    if (!dAccCostKey.ensure(N, curVram, peakVram, errOut)) return false;
    if (!dAccCostKeySorted.ensure(N, curVram, peakVram, errOut)) return false;
    if (!dAccIdx.ensure(N, curVram, peakVram, errOut)) return false;
    if (!dAccIdxSorted.ensure(N, curVram, peakVram, errOut)) return false;

    double cellSize = std::max(medianR * cfg.cellScaleFactor, coreSpan > 1e-4f ? (double)coreSpan / 512.0 : 1e-4);
    if (!(cellSize > 0.0) || !std::isfinite(cellSize)) cellSize = 0.01;
    double maxScaleSq = maxMergedScale < 1e14 ? maxMergedScale * maxMergedScale : 1e28;
    double maxCell = coreSpan > 1e-4f ? (double)coreSpan * 0.12 : 1e30;

    uint32_t totalMerges = 0u;
    uint32_t rounds = 0u;
    float initAabb[6] = {1e30f, 1e30f, 1e30f, -1e30f, -1e30f, -1e30f};

    while (activeCount > budget && rounds < cfg.maxRounds) {
      rounds++;
      uint32_t needCut = activeCount - budget;
      uint32_t roundTarget = (rounds >= cfg.maxRounds - 1u)
          ? needCut
          : std::min(needCut, std::max(1u, static_cast<uint32_t>(std::floor((double)activeCount * cfg.maxRoundMergeFrac))));
      uint32_t gridA = (activeCount + BLOCK_SIZE - 1u) / BLOCK_SIZE;

      // Active AABB
      CUDA_CHECK(cudaMemcpyAsync(dAabb.ptr, initAabb, 6 * sizeof(float), cudaMemcpyHostToDevice, stream));
      computeActiveAabbKernel<<<gridA, BLOCK_SIZE, 0, stream>>>(activeCount, curActive, dWPos.ptr, dAabb.ptr);

      // Build deterministic 64-bit Morton-sorted spatial cell grid
      float invH = static_cast<float>(1.0 / cellSize);
      computeCellKeysKernel<<<gridA, BLOCK_SIZE, 0, stream>>>(
          activeCount, curActive, dWPos.ptr, dAabb.ptr, invH, dCellKeysIn.ptr, dSortedIds.ptr);
      {
        size_t tempBytes = 0;
        cub::DeviceRadixSort::SortPairs(nullptr, tempBytes,
            dCellKeysIn.ptr, dCellKeysSorted.ptr, dSortedIds.ptr, dAccIdx.ptr, activeCount, 0, 63, stream);
        if (!dCubTemp.ensure(tempBytes, curVram, peakVram, errOut)) return false;
        cub::DeviceRadixSort::SortPairs(dCubTemp.ptr, tempBytes,
            dCellKeysIn.ptr, dCellKeysSorted.ptr, dSortedIds.ptr, dAccIdx.ptr, activeCount, 0, 63, stream);
      }
      uint32_t* sortedActiveIds = dAccIdx.ptr;

      // Open-addressed cell lookup table (O(1) 2-pass start/end)
      CUDA_CHECK(cudaMemsetAsync(dTableKeys.ptr, 0xFF, tableSize * sizeof(uint64_t), stream));
      buildCellTablePassAKernel<<<gridA, BLOCK_SIZE, 0, stream>>>(
          activeCount, tableMask, dCellKeysSorted.ptr, dTableKeys.ptr, dTableStart.ptr);
      buildCellTablePassBKernel<<<gridA, BLOCK_SIZE, 0, stream>>>(
          activeCount, tableMask, dCellKeysSorted.ptr, dTableKeys.ptr, dTableEnd.ptr);

      // Gather coalesced sorted-order FP32 normalized-cov data + full 27-cell best-neighbor search
      double invKlReg = 1.0 / klReg;
      gatherSortedNeighborDataKernel<<<gridA, BLOCK_SIZE, 0, stream>>>(
          activeCount, invKlReg, sortedActiveIds,
          dWPos.ptr, dWRgb.ptr, dWCov.ptr, dWMass.ptr,
          dSPosMass.ptr, dSRgbLogDet.ptr, dSCovA.ptr, dSCovB.ptr);

      bool relaxScaleGuard = (rounds >= cfg.maxRounds - 2u);
      float maxDistSq = static_cast<float>((cellSize * 2.0) * (cellSize * 2.0));
      float traceLimitNorm = (maxScaleSq < 1e20) ? static_cast<float>(2.2 * maxScaleSq * invKlReg) : 1e35f;
      findBestNeighborKernel<<<gridA, BLOCK_SIZE, 0, stream>>>(
          activeCount, tableMask, shDim, dAabb.ptr, invH, maxDistSq,
          static_cast<float>(invKlReg), traceLimitNorm, relaxScaleGuard,
          cfg.maxCellChecks, cfg.geomWeight, cfg.colorWeight, cfg.shWeight, cfg.massPower,
          sortedActiveIds, dTableKeys.ptr, dTableStart.ptr, dTableEnd.ptr,
          dSPosMass.ptr, dSRgbLogDet.ptr, dSCovA.ptr, dSCovB.ptr,
          shDim > 0u ? dWShN.ptr : nullptr,
          dCandA.ptr, dCandB.ptr, dCandCost.ptr);

      // Deterministic Cost-Priority Parallel Local-Minimum Matching (6 waves)
      resetMatchedKernel<<<gridA, BLOCK_SIZE, 0, stream>>>(activeCount, curActive, dMatched.ptr);
      CUDA_CHECK(cudaMemsetAsync(dCounters.ptr, 0, sizeof(uint32_t), stream));
      for (int wave = 0; wave < 6; ++wave) {
        resetNodeBestKeyKernel<<<gridA, BLOCK_SIZE, 0, stream>>>(activeCount, curActive, dNodeBestKey.ptr);
        proposeMinEdgeKernel<<<gridA, BLOCK_SIZE, 0, stream>>>(
            activeCount, dCandA.ptr, dCandB.ptr, dCandCost.ptr, dMatched.ptr, dNodeBestKey.ptr);
        acceptMinEdgeKernel<<<gridA, BLOCK_SIZE, 0, stream>>>(
            activeCount, dCandA.ptr, dCandB.ptr, dCandCost.ptr, dNodeBestKey.ptr, dMatched.ptr,
            dAccA.ptr, dAccB.ptr, dAccCostKey.ptr, dAccIdxSorted.ptr, dCounters.ptr);
      }

      CUDA_CHECK(cudaMemcpyAsync(hSmallU32, dCounters.ptr, sizeof(uint32_t), cudaMemcpyDeviceToHost, stream));
      CUDA_CHECK(cudaStreamSynchronize(stream));
      uint32_t numAccepted = hSmallU32[0];

      if (numAccepted == 0u) {
        cellSize = std::min(maxCell, cellSize * cfg.cellGrowthFactor * 1.4);
        continue;
      }

      uint32_t mergedThisRound = std::min(numAccepted, roundTarget);
      bool useOrder = false;
      if (numAccepted > roundTarget) {
        useOrder = true;
        size_t tempBytes = 0;
        cub::DeviceRadixSort::SortPairs(nullptr, tempBytes,
            dAccCostKey.ptr, dAccCostKeySorted.ptr, dAccIdxSorted.ptr, dAccIdx.ptr, numAccepted, 0, 64, stream);
        if (!dCubTemp.ensure(tempBytes, curVram, peakVram, errOut)) return false;
        cub::DeviceRadixSort::SortPairs(dCubTemp.ptr, tempBytes,
            dAccCostKey.ptr, dAccCostKeySorted.ptr, dAccIdxSorted.ptr, dAccIdx.ptr, numAccepted, 0, 64, stream);
      }

      // Stage 3 parallel moment-matching + Float64 3x3 Jacobi eigendecomposition
      uint32_t gridM = (mergedThisRound + BLOCK_SIZE - 1u) / BLOCK_SIZE;
      mergePairsKernel<<<gridM, BLOCK_SIZE, 0, stream>>>(
          mergedThisRound, useOrder, dAccIdx.ptr, dAccA.ptr, dAccB.ptr,
          shDim, hasShLabels, cfg.opacityMode, (double)cfg.opacityBoost,
          relaxScaleGuard ? (double)hardMaxScale : maxMergedScale, klReg,
          dWPos.ptr, dWScale.ptr, dWQuat.ptr, dWRgb.ptr, dWAlpha.ptr,
          dWCov.ptr, dWArea.ptr, dWMass.ptr, dWLogDet.ptr,
          shDim > 0u ? dWShN.ptr : nullptr, hasShLabels ? dWShLabels.ptr : nullptr,
          dAlive.ptr);

      // Compact activeIds
      gatherAliveFlagsKernel<<<gridA, BLOCK_SIZE, 0, stream>>>(activeCount, curActive, dAlive.ptr, dAliveFlags.ptr);
      {
        size_t tempBytes = 0;
        cub::DeviceSelect::Flagged(nullptr, tempBytes, curActive, dAliveFlags.ptr, nextActive, dSelectNumOut.ptr, activeCount, stream);
        if (!dCubTemp.ensure(tempBytes, curVram, peakVram, errOut)) return false;
        cub::DeviceSelect::Flagged(dCubTemp.ptr, tempBytes, curActive, dAliveFlags.ptr, nextActive, dSelectNumOut.ptr, activeCount, stream);
      }
      std::swap(curActive, nextActive);
      activeCount -= mergedThisRound;
      totalMerges += mergedThisRound;

      if (mergedThisRound < static_cast<uint32_t>(roundTarget * 0.4)) {
        cellSize = std::min(maxCell, cellSize * cfg.cellGrowthFactor * 1.35);
      } else if (mergedThisRound < static_cast<uint32_t>(roundTarget * 0.85)) {
        cellSize = std::min(maxCell, cellSize * cfg.cellGrowthFactor);
      } else {
        cellSize = std::min(maxCell, cellSize * 1.25);
      }
    }

    // 5. Exact budget guarantee fallback: keep highest-mass `budget` Gaussians
    if (activeCount > budget) {
      uint32_t gridA = (activeCount + BLOCK_SIZE - 1u) / BLOCK_SIZE;
      gatherMassKeysKernel<<<gridA, BLOCK_SIZE, 0, stream>>>(activeCount, curActive, dWMass.ptr, dAccCostKey.ptr);
      size_t tempBytes = 0;
      cub::DeviceRadixSort::SortPairs(nullptr, tempBytes,
          dAccCostKey.ptr, dAccCostKeySorted.ptr, curActive, nextActive, activeCount, 0, 64, stream);
      if (!dCubTemp.ensure(tempBytes, curVram, peakVram, errOut)) return false;
      cub::DeviceRadixSort::SortPairs(dCubTemp.ptr, tempBytes,
          dAccCostKey.ptr, dAccCostKeySorted.ptr, curActive, nextActive, activeCount, 0, 64, stream);
      uint32_t toDrop = activeCount - budget;
      // Highest-mass `budget` elements sit at [toDrop .. activeCount-1]
      CUDA_CHECK(cudaMemcpyAsync(curActive, nextActive + toDrop, budget * sizeof(uint32_t), cudaMemcpyDeviceToDevice, stream));
      activeCount = budget;
    }

    outM = activeCount;
    outActiveIdsPtr = curActive;
    outStage3Merges = totalMerges;
    outRounds = rounds;
    return true;
  }

  // Full GPU v4 4DV1 frame processor: raw 4DV1 bytes -> merged & Morton-repacked 4DV1 bytes
  bool process4dv1Frame(
      const uint8_t* rawIn,
      uint32_t rawInBytes,
      const MergeParamsBin& cfg,
      uint8_t* outBuf, // caller ensures >= rawInBytes (or we return size first via vector)
      std::vector<uint8_t>* outVec,
      FrameResultHeader& resHdr,
      std::string& errOut) {
    resHdr = {};
    if (rawInBytes < 32u) { errOut = "4DV1 frame too small"; return false; }
    uint32_t magic = 0, count = 0, chunkCount = 0;
    std::memcpy(&magic, rawIn + 0, 4);
    std::memcpy(&count, rawIn + 4, 4);
    std::memcpy(&chunkCount, rawIn + 8, 4);
    uint8_t shBands = rawIn[12];
    uint8_t flags = rawIn[13];
    uint8_t chunkFloats = rawIn[14];
    static constexpr uint32_t SH_COEFFS[4] = {0u, 3u, 8u, 15u};
    if (magic != CHUNK4DV_MAGIC || count == 0u || chunkCount != (count + 255u) / 256u || chunkFloats != 20u || shBands > 3u) {
      errOut = "Invalid 4DV1 header";
      return false;
    }
    uint32_t shDim = SH_COEFFS[shBands] * 3u;
    size_t expected = 32ull + (size_t)chunkCount * 80ull + (size_t)count * 16ull + (size_t)count * shDim;
    if (rawInBytes < expected) { errOut = "4DV1 frame truncated"; return false; }

    resHdr.inPoints = count;
    if (cfg.maxPoints == 0u && cfg.filterIsolated == 0u) {
      // Untouched pass-through
      resHdr.outPoints = count;
      resHdr.pruned = 0u;
      resHdr.outBytes = rawInBytes;
      if (outVec) { outVec->assign(rawIn, rawIn + rawInBytes); }
      else if (outBuf) { std::memcpy(outBuf, rawIn, rawInBytes); }
      resHdr.peakVramBytes = peakVram;
      return true;
    }

    // H2D raw 4DV1
    if (!dRawIn.ensure(rawInBytes, curVram, peakVram, errOut)) return false;
    if (!dInPos.ensure(count * 3u, curVram, peakVram, errOut)) return false;
    if (!dInScale.ensure(count * 3u, curVram, peakVram, errOut)) return false;
    if (!dInQuat.ensure(count * 4u, curVram, peakVram, errOut)) return false;
    if (!dInRgb.ensure(count * 3u, curVram, peakVram, errOut)) return false;
    if (!dInAlpha.ensure(count, curVram, peakVram, errOut)) return false;
    if (shDim > 0u && !dInShN.ensure((size_t)count * shDim, curVram, peakVram, errOut)) return false;
    if (!dCounters.ensure(8, curVram, peakVram, errOut)) return false;

    CUDA_CHECK(cudaEventRecord(ev0, stream));
    CUDA_CHECK(cudaMemcpyAsync(dRawIn.ptr, rawIn, rawInBytes, cudaMemcpyHostToDevice, stream));
    CUDA_CHECK(cudaEventRecord(ev1, stream));

    // GPU Decode 4DV1 + count visible
    CUDA_CHECK(cudaMemsetAsync(dCounters.ptr, 0, sizeof(uint32_t), stream));
    const float* dChunks = reinterpret_cast<const float*>(dRawIn.ptr + 32);
    const uint32_t* dPacked = reinterpret_cast<const uint32_t*>(dRawIn.ptr + 32 + (size_t)chunkCount * 80);
    const uint8_t* dRawSh = shDim > 0u ? (dRawIn.ptr + 32 + (size_t)chunkCount * 80 + (size_t)count * 16) : nullptr;
    decode4dv1Kernel<<<(count + BLOCK_SIZE - 1u) / BLOCK_SIZE, BLOCK_SIZE, 0, stream>>>(
        count, shDim, dChunks, dPacked, dRawSh,
        dInPos.ptr, dInScale.ptr, dInQuat.ptr, dInRgb.ptr, dInAlpha.ptr,
        shDim > 0u ? dInShN.ptr : nullptr, dCounters.ptr);
    CUDA_CHECK(cudaEventRecord(ev2, stream));
    CUDA_CHECK(cudaMemcpyAsync(hSmallU32, dCounters.ptr, sizeof(uint32_t), cudaMemcpyDeviceToHost, stream));
    CUDA_CHECK(cudaStreamSynchronize(stream));

    float msH2d = 0, msDec = 0;
    cudaEventElapsedTime(&msH2d, ev0, ev1);
    cudaEventElapsedTime(&msDec, ev1, ev2);
    resHdr.h2dMs = msH2d;
    resHdr.decodeMs = msDec;

    uint32_t visibleCount = hSmallU32[0];
    if (cfg.filterIsolated == 0u && visibleCount <= cfg.maxPoints) {
      resHdr.outPoints = count;
      resHdr.pruned = 0u;
      resHdr.outBytes = rawInBytes;
      if (outVec) { outVec->assign(rawIn, rawIn + rawInBytes); }
      else if (outBuf) { std::memcpy(outBuf, rawIn, rawInBytes); }
      resHdr.peakVramBytes = peakVram;
      return true;
    }

    // GPU Merge Core
    double tMerge0 = nowMs();
    uint32_t M = 0u;
    uint32_t* activeIdsPtr = nullptr;
    uint32_t s1Pruned = 0u, s3Merges = 0u, rounds = 0u;
    if (!runMergeCoreOnDevice(count, shDim, false, cfg, M, activeIdsPtr, s1Pruned, s3Merges, rounds, errOut)) {
      return false;
    }
    CUDA_CHECK(cudaEventRecord(ev3, stream));
    if (M == 0u) {
      errOut = "EMPTY_CROP";
      return false;
    }

    // GPU 30-bit Morton Order + 256-thread-per-chunk 4DV1 Pack
    uint32_t outChunkCount = (M + 255u) / 256u;
    size_t outChunksBytes = (size_t)outChunkCount * 80ull;
    size_t outPackedBytes = (size_t)M * 16ull;
    size_t outShBytes = (size_t)M * shDim;
    size_t outTotalBytes = 32ull + outChunksBytes + outPackedBytes + outShBytes;

    if (!dMortonKeysIn.ensure(M, curVram, peakVram, errOut)) return false;
    if (!dMortonKeysOut.ensure(M, curVram, peakVram, errOut)) return false;
    if (!dMortonIdsIn.ensure(M, curVram, peakVram, errOut)) return false;
    if (!dMortonIdsOut.ensure(M, curVram, peakVram, errOut)) return false;
    if (!dRawOut.ensure(outTotalBytes, curVram, peakVram, errOut)) return false;

    float initAabb[6] = {1e30f, 1e30f, 1e30f, -1e30f, -1e30f, -1e30f};
    CUDA_CHECK(cudaMemcpyAsync(dAabb.ptr, initAabb, 6 * sizeof(float), cudaMemcpyHostToDevice, stream));
    uint32_t gridM = (M + BLOCK_SIZE - 1u) / BLOCK_SIZE;
    computeActiveAabbKernel<<<gridM, BLOCK_SIZE, 0, stream>>>(M, activeIdsPtr, dWPos.ptr, dAabb.ptr);
    computeMorton30Kernel<<<gridM, BLOCK_SIZE, 0, stream>>>(M, activeIdsPtr, dWPos.ptr, dAabb.ptr, dMortonKeysIn.ptr, dMortonIdsIn.ptr);
    {
      size_t tempBytes = 0;
      cub::DeviceRadixSort::SortPairs(nullptr, tempBytes,
          dMortonKeysIn.ptr, dMortonKeysOut.ptr, dMortonIdsIn.ptr, dMortonIdsOut.ptr, M, 0, 30, stream);
      if (!dCubTemp.ensure(tempBytes, curVram, peakVram, errOut)) return false;
      cub::DeviceRadixSort::SortPairs(dCubTemp.ptr, tempBytes,
          dMortonKeysIn.ptr, dMortonKeysOut.ptr, dMortonIdsIn.ptr, dMortonIdsOut.ptr, M, 0, 30, stream);
    }

    float* dOutChunks = reinterpret_cast<float*>(dRawOut.ptr + 32);
    uint32_t* dOutPacked = reinterpret_cast<uint32_t*>(dRawOut.ptr + 32 + outChunksBytes);
    uint8_t* dOutSh = shDim > 0u ? (dRawOut.ptr + 32 + outChunksBytes + outPackedBytes) : nullptr;
    pack4dv1ChunkKernel<<<outChunkCount, 256, 0, stream>>>(
        M, shBands, shDim, dMortonIdsOut.ptr,
        dWPos.ptr, dWScale.ptr, dWQuat.ptr, dWRgb.ptr, dWAlpha.ptr,
        shDim > 0u ? dWShN.ptr : nullptr,
        dOutChunks, dOutPacked, dOutSh);
    CUDA_CHECK(cudaEventRecord(ev4, stream));

    uint8_t* dstPtr = outBuf;
    if (outVec) {
      outVec->resize(outTotalBytes);
      dstPtr = outVec->data();
    }
    // Write 32-byte 4DV1 header on host, D2H payload directly after header
    std::memset(dstPtr, 0, 32);
    std::memcpy(dstPtr + 0, &CHUNK4DV_MAGIC, 4);
    std::memcpy(dstPtr + 4, &M, 4);
    std::memcpy(dstPtr + 8, &outChunkCount, 4);
    dstPtr[12] = shBands;
    dstPtr[13] = static_cast<uint8_t>(flags & 2u); // preserve antialiased flag
    dstPtr[14] = 20u;
    dstPtr[15] = 0u;

    CUDA_CHECK(cudaMemcpyAsync(dstPtr + 32, dRawOut.ptr + 32, outTotalBytes - 32, cudaMemcpyDeviceToHost, stream));
    CUDA_CHECK(cudaEventRecord(ev5, stream));
    CUDA_CHECK(cudaStreamSynchronize(stream));

    float msRepack = 0, msD2h = 0;
    cudaEventElapsedTime(&msRepack, ev3, ev4);
    cudaEventElapsedTime(&msD2h, ev4, ev5);

    resHdr.outPoints = M;
    resHdr.pruned = M < count ? 1u : 0u;
    resHdr.stage1Pruned = s1Pruned;
    resHdr.stage3Merges = s3Merges;
    resHdr.rounds = rounds;
    resHdr.outBytes = static_cast<uint32_t>(outTotalBytes);
    resHdr.mergeMs = std::max(0.0, (nowMs() - tMerge0) - msRepack - msD2h);
    resHdr.repackMs = msRepack;
    resHdr.d2hMs = msD2h;
    resHdr.peakVramBytes = peakVram;
    return true;
  }

  // Raw float32 SoA GPU merge processor (for v1 PLY, v2 SOG2, and direct unit tests)
  bool processSoaFrame(
      uint32_t count,
      uint32_t shDim,
      uint32_t flags,
      const MergeParamsBin& cfg,
      const float* hPos,
      const float* hScaleOrLog,
      const float* hQuat,
      const float* hRgb,
      const float* hAlpha,
      const float* hShN,
      const uint32_t* hShLabels,
      std::vector<uint8_t>& outPayload,
      FrameResultHeader& resHdr,
      std::string& errOut) {
    resHdr = {};
    resHdr.inPoints = count;
    bool isLogScale = (flags & 1u) != 0u;
    bool hasShLabels = (flags & 2u) != 0u;

    if (count == 0u) {
      outPayload.clear();
      resHdr.peakVramBytes = peakVram;
      return true;
    }

    if (!dInPos.ensure(count * 3u, curVram, peakVram, errOut)) return false;
    if (!dInScale.ensure(count * 3u, curVram, peakVram, errOut)) return false;
    if (!dWScale.ensure(count * 3u, curVram, peakVram, errOut)) return false;
    if (!dInQuat.ensure(count * 4u, curVram, peakVram, errOut)) return false;
    if (!dInRgb.ensure(count * 3u, curVram, peakVram, errOut)) return false;
    if (!dInAlpha.ensure(count, curVram, peakVram, errOut)) return false;
    if (shDim > 0u && !dInShN.ensure((size_t)count * shDim, curVram, peakVram, errOut)) return false;
    if (hasShLabels && !dInShLabels.ensure(count, curVram, peakVram, errOut)) return false;
    if (!dCounters.ensure(8, curVram, peakVram, errOut)) return false;

    CUDA_CHECK(cudaEventRecord(ev0, stream));
    CUDA_CHECK(cudaMemcpyAsync(dInPos.ptr, hPos, count * 3u * sizeof(float), cudaMemcpyHostToDevice, stream));
    CUDA_CHECK(cudaMemcpyAsync(dWScale.ptr, hScaleOrLog, count * 3u * sizeof(float), cudaMemcpyHostToDevice, stream));
    CUDA_CHECK(cudaMemcpyAsync(dInQuat.ptr, hQuat, count * 4u * sizeof(float), cudaMemcpyHostToDevice, stream));
    CUDA_CHECK(cudaMemcpyAsync(dInRgb.ptr, hRgb, count * 3u * sizeof(float), cudaMemcpyHostToDevice, stream));
    CUDA_CHECK(cudaMemcpyAsync(dInAlpha.ptr, hAlpha, count * sizeof(float), cudaMemcpyHostToDevice, stream));
    if (shDim > 0u) CUDA_CHECK(cudaMemcpyAsync(dInShN.ptr, hShN, (size_t)count * shDim * sizeof(float), cudaMemcpyHostToDevice, stream));
    if (hasShLabels) CUDA_CHECK(cudaMemcpyAsync(dInShLabels.ptr, hShLabels, count * sizeof(uint32_t), cudaMemcpyHostToDevice, stream));
    CUDA_CHECK(cudaEventRecord(ev1, stream));

    CUDA_CHECK(cudaMemsetAsync(dCounters.ptr, 0, sizeof(uint32_t), stream));
    expLogScaleAndCountVisKernel<<<(count + BLOCK_SIZE - 1u) / BLOCK_SIZE, BLOCK_SIZE, 0, stream>>>(
        count, isLogScale, dWScale.ptr, dInAlpha.ptr, dInScale.ptr, dCounters.ptr);
    CUDA_CHECK(cudaEventRecord(ev2, stream));
    CUDA_CHECK(cudaMemcpyAsync(hSmallU32, dCounters.ptr, sizeof(uint32_t), cudaMemcpyDeviceToHost, stream));
    CUDA_CHECK(cudaStreamSynchronize(stream));

    float msH2d = 0, msDec = 0;
    cudaEventElapsedTime(&msH2d, ev0, ev1);
    cudaEventElapsedTime(&msDec, ev1, ev2);
    resHdr.h2dMs = msH2d;
    resHdr.decodeMs = msDec;

    // Fast pass-through if budget disabled or count <= budget
    if (cfg.maxPoints == 0u || count <= cfg.maxPoints) {
      size_t M = count;
      size_t totalBytes = M * (3 + 3 + 3 + 4 + 3 + 1 + shDim) * sizeof(float) + (hasShLabels ? M * sizeof(uint32_t) : 0);
      outPayload.resize(totalBytes);
      uint8_t* p = outPayload.data();
      auto emit = [&](const void* src, size_t bytes) { std::memcpy(p, src, bytes); p += bytes; };
      emit(hPos, M * 3 * sizeof(float));
      std::vector<float> sLin(M * 3), sLog(M * 3), qNorm(M * 4);
      for (size_t i = 0; i < M; ++i) {
        for (int k = 0; k < 3; ++k) {
          float s = isLogScale ? std::exp(hScaleOrLog[i * 3 + k]) : hScaleOrLog[i * 3 + k];
          s = std::max(MIN_SCALE, s);
          sLin[i * 3 + k] = s;
          sLog[i * 3 + k] = std::log(s);
        }
        float qw = hQuat[i * 4], qx = hQuat[i * 4 + 1], qy = hQuat[i * 4 + 2], qz = hQuat[i * 4 + 3];
        float ql = std::sqrt(qw * qw + qx * qx + qy * qy + qz * qz);
        if (!(ql > 0.0f)) ql = 1.0f;
        qNorm[i * 4] = qw / ql; qNorm[i * 4 + 1] = qx / ql; qNorm[i * 4 + 2] = qy / ql; qNorm[i * 4 + 3] = qz / ql;
      }
      emit(sLin.data(), M * 3 * sizeof(float));
      emit(sLog.data(), M * 3 * sizeof(float));
      emit(qNorm.data(), M * 4 * sizeof(float));
      emit(hRgb, M * 3 * sizeof(float));
      emit(hAlpha, M * sizeof(float));
      if (shDim > 0u) emit(hShN, M * shDim * sizeof(float));
      if (hasShLabels) emit(hShLabels, M * sizeof(uint32_t));
      resHdr.outPoints = count;
      resHdr.outBytes = static_cast<uint32_t>(totalBytes);
      resHdr.peakVramBytes = peakVram;
      return true;
    }

    double tMerge0 = nowMs();
    uint32_t M = 0u;
    uint32_t* activeIdsPtr = nullptr;
    uint32_t s1Pruned = 0u, s3Merges = 0u, rounds = 0u;
    if (!runMergeCoreOnDevice(count, shDim, hasShLabels, cfg, M, activeIdsPtr, s1Pruned, s3Merges, rounds, errOut)) {
      return false;
    }
    CUDA_CHECK(cudaEventRecord(ev3, stream));

    if (!dOutPos.ensure(M * 3u, curVram, peakVram, errOut)) return false;
    if (!dOutScale.ensure(M * 3u, curVram, peakVram, errOut)) return false;
    if (!dOutLogScale.ensure(M * 3u, curVram, peakVram, errOut)) return false;
    if (!dOutQuat.ensure(M * 4u, curVram, peakVram, errOut)) return false;
    if (!dOutRgb.ensure(M * 3u, curVram, peakVram, errOut)) return false;
    if (!dOutAlpha.ensure(M, curVram, peakVram, errOut)) return false;
    if (shDim > 0u && !dOutShN.ensure((size_t)M * shDim, curVram, peakVram, errOut)) return false;
    if (hasShLabels && !dOutShLabels.ensure(M, curVram, peakVram, errOut)) return false;

    if (M > 0u) {
      packSoaOutputKernel<<<(M + BLOCK_SIZE - 1u) / BLOCK_SIZE, BLOCK_SIZE, 0, stream>>>(
          M, shDim, hasShLabels, activeIdsPtr,
          dWPos.ptr, dWScale.ptr, dWQuat.ptr, dWRgb.ptr, dWAlpha.ptr,
          shDim > 0u ? dWShN.ptr : nullptr, hasShLabels ? dWShLabels.ptr : nullptr,
          dOutPos.ptr, dOutScale.ptr, dOutLogScale.ptr, dOutQuat.ptr, dOutRgb.ptr, dOutAlpha.ptr,
          shDim > 0u ? dOutShN.ptr : nullptr, hasShLabels ? dOutShLabels.ptr : nullptr);
    }
    CUDA_CHECK(cudaEventRecord(ev4, stream));

    size_t totalBytes = (size_t)M * (3 + 3 + 3 + 4 + 3 + 1 + shDim) * sizeof(float)
                      + (hasShLabels ? (size_t)M * sizeof(uint32_t) : 0);
    outPayload.resize(totalBytes);
    uint8_t* p = outPayload.data();
    auto copyOut = [&](const void* dPtr, size_t bytes) -> cudaError_t {
      if (bytes == 0) return cudaSuccess;
      cudaError_t e = cudaMemcpyAsync(p, dPtr, bytes, cudaMemcpyDeviceToHost, stream);
      p += bytes;
      return e;
    };
    CUDA_CHECK(copyOut(dOutPos.ptr, (size_t)M * 3 * sizeof(float)));
    CUDA_CHECK(copyOut(dOutScale.ptr, (size_t)M * 3 * sizeof(float)));
    CUDA_CHECK(copyOut(dOutLogScale.ptr, (size_t)M * 3 * sizeof(float)));
    CUDA_CHECK(copyOut(dOutQuat.ptr, (size_t)M * 4 * sizeof(float)));
    CUDA_CHECK(copyOut(dOutRgb.ptr, (size_t)M * 3 * sizeof(float)));
    CUDA_CHECK(copyOut(dOutAlpha.ptr, (size_t)M * sizeof(float)));
    if (shDim > 0u) CUDA_CHECK(copyOut(dOutShN.ptr, (size_t)M * shDim * sizeof(float)));
    if (hasShLabels) CUDA_CHECK(copyOut(dOutShLabels.ptr, (size_t)M * sizeof(uint32_t)));
    CUDA_CHECK(cudaEventRecord(ev5, stream));
    CUDA_CHECK(cudaStreamSynchronize(stream));

    float msRepack = 0, msD2h = 0;
    cudaEventElapsedTime(&msRepack, ev3, ev4);
    cudaEventElapsedTime(&msD2h, ev4, ev5);

    resHdr.outPoints = M;
    resHdr.pruned = M < count ? 1u : 0u;
    resHdr.stage1Pruned = s1Pruned;
    resHdr.stage3Merges = s3Merges;
    resHdr.rounds = rounds;
    resHdr.outBytes = static_cast<uint32_t>(totalBytes);
    resHdr.mergeMs = std::max(0.0, (nowMs() - tMerge0) - msRepack - msD2h);
    resHdr.repackMs = msRepack;
    resHdr.d2hMs = msD2h;
    resHdr.peakVramBytes = peakVram;
    return true;
  }

  // Pipelined zero-IPC-copy v4 .gsseq slice processor (overlaps Disk Read / GPU / Disk Write)
  bool processV4Slice(
      const MergeParamsBin& cfg,
      uint64_t reservedDataStart,
      const std::string& inPath,
      const std::string& outPath,
      const std::vector<SliceFrameInput>& frames,
      std::vector<SliceFrameResult>& results,
      BatchTimingSummary& summary,
      std::string& errOut) {
    summary = {};
    uint32_t F = static_cast<uint32_t>(frames.size());
    results.resize(F);
    if (F == 0u) return true;

    FILE* inFp = openFileUtf8(inPath, "rb");
    if (!inFp) { errOut = "Failed to open input .gsseq for GPU slice read"; return false; }
    FILE* outFp = openFileUtf8(outPath, "r+b");
    if (!outFp) {
      std::fclose(inFp);
      errOut = "Failed to open temp output .gsseq for GPU slice write";
      return false;
    }

    uint32_t maxInBytes = 0u;
    for (const auto& f : frames) maxInBytes = std::max(maxInBytes, f.byteLength);
    size_t bufBytes = std::max<size_t>(maxInBytes, 65536u);

    // Double-buffered pinned host buffers for overlapped I/O & PCIe DMA
    uint8_t* hIn[2] = {nullptr, nullptr};
    uint8_t* hOut[2] = {nullptr, nullptr};
    auto cleanup = [&]() {
      for (int i = 0; i < 2; ++i) {
        if (hIn[i]) { cudaFreeHost(hIn[i]); hIn[i] = nullptr; }
        if (hOut[i]) { cudaFreeHost(hOut[i]); hOut[i] = nullptr; }
      }
      if (inFp) std::fclose(inFp);
      if (outFp) std::fclose(outFp);
    };
    for (int i = 0; i < 2; ++i) {
      if (cudaHostAlloc(&hIn[i], bufBytes, cudaHostAllocDefault) != cudaSuccess ||
          cudaHostAlloc(&hOut[i], bufBytes, cudaHostAllocDefault) != cudaSuccess) {
        cleanup();
        errOut = "cudaHostAlloc failed for pinned pipeline buffers";
        return false;
      }
    }

    // Synchronization for reader -> GPU -> writer 3-stage double-buffered pipeline
    std::mutex mtx;
    std::condition_variable cv;
    bool inReady[2] = {false, false};
    uint32_t inLen[2] = {0, 0};
    bool outReady[2] = {false, false};
    uint32_t outLen[2] = {0, 0};
    std::atomic<bool> failed{false};
    std::string ioErr;
    double diskReadMs = 0.0;
    double diskWriteMs = 0.0;

    auto setFailed = [&](const std::string& msg) {
      std::lock_guard<std::mutex> lk(mtx);
      if (!failed.exchange(true)) ioErr = msg;
      cv.notify_all();
    };

    std::thread readerThread([&]() {
      for (uint32_t i = 0; i < F; ++i) {
        int slot = i & 1;
        {
          std::unique_lock<std::mutex> lk(mtx);
          cv.wait(lk, [&]() { return !inReady[slot] || failed.load(); });
          if (failed.load()) return;
        }
        double t0 = nowMs();
        if (!seekFile64(inFp, frames[i].offset) ||
            std::fread(hIn[slot], 1, frames[i].byteLength, inFp) != frames[i].byteLength) {
          setFailed("Failed reading input frame " + std::to_string(i + 1));
          return;
        }
        diskReadMs += (nowMs() - t0);
        {
          std::lock_guard<std::mutex> lk(mtx);
          inLen[slot] = frames[i].byteLength;
          inReady[slot] = true;
        }
        cv.notify_all();
      }
    });

    std::thread writerThread([&]() {
      uint64_t cursor = reservedDataStart;
      static const uint8_t padZero[8] = {0, 0, 0, 0, 0, 0, 0, 0};
      if (!seekFile64(outFp, cursor)) {
        setFailed("Failed seeking output temp file");
        return;
      }
      for (uint32_t i = 0; i < F; ++i) {
        int slot = i & 1;
        uint32_t len = 0;
        {
          std::unique_lock<std::mutex> lk(mtx);
          cv.wait(lk, [&]() { return outReady[slot] || failed.load(); });
          if (failed.load()) return;
          len = outLen[slot];
        }
        double t0 = nowMs();
        if (std::fwrite(hOut[slot], 1, len, outFp) != len) {
          setFailed("Failed writing output frame " + std::to_string(i + 1));
          return;
        }
        uint64_t nextCursor = align8(cursor + len);
        uint64_t padLen = nextCursor - (cursor + len);
        if (padLen > 0 && std::fwrite(padZero, 1, static_cast<size_t>(padLen), outFp) != padLen) {
          setFailed("Failed writing output padding");
          return;
        }
        results[i].outOffset = cursor;
        results[i].outByteLength = len;
        cursor = nextCursor;
        diskWriteMs += (nowMs() - t0);
        {
          std::lock_guard<std::mutex> lk(mtx);
          outReady[slot] = false;
        }
        cv.notify_all();
      }
      double t0 = nowMs();
      std::fflush(outFp);
      diskWriteMs += (nowMs() - t0);
    });

    // Main thread drives GPU
    for (uint32_t i = 0; i < F; ++i) {
      int inSlot = i & 1;
      int outSlot = i & 1;
      uint32_t rawLen = 0;
      {
        std::unique_lock<std::mutex> lk(mtx);
        cv.wait(lk, [&]() { return (inReady[inSlot] && !outReady[outSlot]) || failed.load(); });
        if (failed.load()) break;
        rawLen = inLen[inSlot];
      }
      FrameResultHeader fr{};
      std::string frameErr;
      if (!process4dv1Frame(hIn[inSlot], rawLen, cfg, hOut[outSlot], nullptr, fr, frameErr)) {
        setFailed(frameErr);
        break;
      }
      results[i].inPoints = fr.inPoints;
      results[i].outPoints = fr.outPoints;
      results[i].pruned = fr.pruned;
      summary.h2dMs += fr.h2dMs;
      summary.decodeMs += fr.decodeMs;
      summary.mergeMs += fr.mergeMs;
      summary.repackMs += fr.repackMs;
      summary.d2hMs += fr.d2hMs;
      summary.peakVramBytes = std::max(summary.peakVramBytes, fr.peakVramBytes);

      {
        std::lock_guard<std::mutex> lk(mtx);
        inReady[inSlot] = false;
        outLen[outSlot] = fr.outBytes;
        outReady[outSlot] = true;
      }
      cv.notify_all();
    }

    readerThread.join();
    writerThread.join();
    summary.diskReadMs = diskReadMs;
    summary.diskWriteMs = diskWriteMs;
    cleanup();

    if (failed.load()) {
      errOut = ioErr;
      return false;
    }
    return true;
  }
};

} // namespace

int main() {
#ifdef _WIN32
  _setmode(_fileno(stdin), _O_BINARY);
  _setmode(_fileno(stdout), _O_BINARY);
#endif

  int devCount = 0;
  cudaError_t devErr = cudaGetDeviceCount(&devCount);
  if (devErr != cudaSuccess || devCount <= 0) {
    std::fprintf(stderr, "No CUDA GPU available: %s\n", cudaGetErrorString(devErr));
    return 2;
  }
  cudaDeviceProp prop{};
  cudaGetDeviceProperties(&prop, 0);

  GpuMomentMergeEngine engine;
  std::string initErr;
  if (!engine.init(initErr)) {
    std::fprintf(stderr, "GPU engine init failed: %s\n", initErr.c_str());
    return 3;
  }

  std::vector<uint8_t> rawInBuf;
  std::vector<uint8_t> outPayload;
  std::vector<float> fPos, fScale, fQuat, fRgb, fAlpha, fShN;
  std::vector<uint32_t> uShLabels;

  uint32_t reqHdr[2];
  while (readExactPipe(reqHdr, sizeof(reqHdr))) {
    if (reqHdr[0] != PROTO_MAGIC) {
      sendErrorResponse(1u, "Invalid protocol magic");
      break;
    }
    uint32_t opcode = reqHdr[1];

    if (opcode == CMD_SHUTDOWN) {
      engine.destroy();
      cudaDeviceReset();
      uint32_t okHdr[2] = {PROTO_MAGIC, 0u};
      writeExactPipe(okHdr, sizeof(okHdr));
      std::fflush(stdout);
      return 0;
    }

    if (opcode == CMD_INFO) {
      size_t freeMem = 0, totalMem = 0;
      cudaMemGetInfo(&freeMem, &totalMem);
      char jsonBuf[512];
      int n = std::snprintf(
          jsonBuf, sizeof(jsonBuf),
          "{\"ok\":true,\"protocolVersion\":1,\"device\":\"%s\",\"sm\":%d,\"multiprocessors\":%d,"
          "\"totalVramBytes\":%llu,\"freeVramBytes\":%llu}",
          prop.name, prop.major * 10 + prop.minor, prop.multiProcessorCount,
          static_cast<unsigned long long>(totalMem), static_cast<unsigned long long>(freeMem));
      uint32_t respHdr[3] = {PROTO_MAGIC, 0u, static_cast<uint32_t>(n)};
      writeExactPipe(respHdr, sizeof(respHdr));
      writeExactPipe(jsonBuf, static_cast<size_t>(n));
      std::fflush(stdout);
      continue;
    }

    if (opcode == CMD_MERGE_4DV1) {
      MergeParamsBin cfg{};
      uint32_t rawBytes = 0u;
      if (!readExactPipe(&cfg, sizeof(cfg)) || !readExactPipe(&rawBytes, sizeof(rawBytes))) break;
      rawInBuf.resize(rawBytes);
      if (rawBytes > 0u && !readExactPipe(rawInBuf.data(), rawBytes)) break;

      FrameResultHeader fr{};
      std::string err;
      if (!engine.process4dv1Frame(rawInBuf.data(), rawBytes, cfg, nullptr, &outPayload, fr, err)) {
        sendErrorResponse(err == "EMPTY_CROP" ? 4u : 2u, err);
        continue;
      }
      uint32_t respHdr[2] = {PROTO_MAGIC, 0u};
      writeExactPipe(respHdr, sizeof(respHdr));
      writeExactPipe(&fr, sizeof(fr));
      if (!outPayload.empty()) writeExactPipe(outPayload.data(), outPayload.size());
      std::fflush(stdout);
      continue;
    }

    if (opcode == CMD_MERGE_SOA) {
      MergeParamsBin cfg{};
      uint32_t meta[3]; // count, shDim, flags
      if (!readExactPipe(&cfg, sizeof(cfg)) || !readExactPipe(meta, sizeof(meta))) break;
      uint32_t count = meta[0], shDim = meta[1], flags = meta[2];
      bool hasShLabels = (flags & 2u) != 0u;
      fPos.resize((size_t)count * 3);
      fScale.resize((size_t)count * 3);
      fQuat.resize((size_t)count * 4);
      fRgb.resize((size_t)count * 3);
      fAlpha.resize(count);
      fShN.resize((size_t)count * shDim);
      uShLabels.resize(hasShLabels ? count : 0);

      if (count > 0u) {
        if (!readExactPipe(fPos.data(), fPos.size() * sizeof(float)) ||
            !readExactPipe(fScale.data(), fScale.size() * sizeof(float)) ||
            !readExactPipe(fQuat.data(), fQuat.size() * sizeof(float)) ||
            !readExactPipe(fRgb.data(), fRgb.size() * sizeof(float)) ||
            !readExactPipe(fAlpha.data(), fAlpha.size() * sizeof(float))) break;
        if (shDim > 0u && !readExactPipe(fShN.data(), fShN.size() * sizeof(float))) break;
        if (hasShLabels && !readExactPipe(uShLabels.data(), uShLabels.size() * sizeof(uint32_t))) break;
      }

      FrameResultHeader fr{};
      std::string err;
      if (!engine.processSoaFrame(
              count, shDim, flags, cfg,
              fPos.data(), fScale.data(), fQuat.data(), fRgb.data(), fAlpha.data(),
              shDim > 0u ? fShN.data() : nullptr,
              hasShLabels ? uShLabels.data() : nullptr,
              outPayload, fr, err)) {
        sendErrorResponse(err == "EMPTY_CROP" ? 4u : 2u, err);
        continue;
      }
      uint32_t respHdr[2] = {PROTO_MAGIC, 0u};
      writeExactPipe(respHdr, sizeof(respHdr));
      writeExactPipe(&fr, sizeof(fr));
      if (!outPayload.empty()) writeExactPipe(outPayload.data(), outPayload.size());
      std::fflush(stdout);
      continue;
    }

    if (opcode == CMD_PROCESS_V4_SLICE) {
      MergeParamsBin cfg{};
      uint64_t reservedDataStart = 0;
      uint32_t counts[3]; // frameCount, inPathLen, outPathLen
      if (!readExactPipe(&cfg, sizeof(cfg)) ||
          !readExactPipe(&reservedDataStart, sizeof(reservedDataStart)) ||
          !readExactPipe(counts, sizeof(counts))) break;
      uint32_t frameCount = counts[0], inPathLen = counts[1], outPathLen = counts[2];
      std::string inPath(inPathLen, '\0'), outPath(outPathLen, '\0');
      if (inPathLen > 0 && !readExactPipe(&inPath[0], inPathLen)) break;
      if (outPathLen > 0 && !readExactPipe(&outPath[0], outPathLen)) break;
      std::vector<SliceFrameInput> frames(frameCount);
      if (frameCount > 0 && !readExactPipe(frames.data(), frameCount * sizeof(SliceFrameInput))) break;

      std::vector<SliceFrameResult> results;
      BatchTimingSummary summary{};
      std::string err;
      if (!engine.processV4Slice(cfg, reservedDataStart, inPath, outPath, frames, results, summary, err)) {
        sendErrorResponse(err == "EMPTY_CROP" ? 4u : 2u, err);
        continue;
      }
      uint32_t respHdr[2] = {PROTO_MAGIC, 0u};
      writeExactPipe(respHdr, sizeof(respHdr));
      writeExactPipe(&summary, sizeof(summary));
      if (!results.empty()) writeExactPipe(results.data(), results.size() * sizeof(SliceFrameResult));
      std::fflush(stdout);
      continue;
    }

    sendErrorResponse(1u, "Unknown opcode");
  }

  engine.destroy();
  cudaDeviceReset();
  return 0;
}

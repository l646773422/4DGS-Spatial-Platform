using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;

namespace Lumina.Core
{
    /// <summary>
    /// Unified 64-byte GPU splat record uploaded to StructuredBuffer&lt;GaussianSplatGpu&gt;.
    /// Layout matches GaussianSplatCommon.hlsl byte-for-byte.
    /// </summary>
    [StructLayout(LayoutKind.Sequential)]
    public struct GaussianSplatGpu
    {
        public Float4 PosOpacity;   // xyz = source-space mean, w = sigmoid opacity [0, 1]
        public Float4 Rotation;     // (w, x, y, z) normalized unit quaternion in source space
        public Float4 ScalePad;     // xyz = linear scale (exp(logScale)), w = reserved / shIndex
        public Float4 ColorFlags;   // rgb = unclamped SH DC (0.5 + C0 * f_dc), w = reserved
    }

    /// <summary>
    /// Optional 32-byte per-splat temporal dynamics record for FTC1 continuous-time 4DGS.
    /// Evaluated directly in GaussianPreprocess.compute without CPU per-frame rescanning.
    /// </summary>
    [StructLayout(LayoutKind.Sequential)]
    public struct FtcTemporalGpu
    {
        public Float4 VelocityGate; // xyz = velocity_model, w = sigmoid(20 * marginal_gate)
        public Float4 TimeSigmaPad; // x = timeCenter, y = sigma, z = 0, w = 0
    }

    public sealed class ActorCalibration
    {
        public Float3 SourceRight = new Float3(1f, 0f, 0f);
        public Float3 SourceUp = new Float3(0f, 1f, 0f);
        public Float3 SourceFront = new Float3(0f, 0f, 1f);
        public Float3 Pivot = new Float3(0f, 0f, 0f);
        public float ReferenceHeight = 1.6f;

        /// <summary>
        /// Builds the 4x4 matrix converting source-space points into Unity left-handed
        /// Y-up actor-local meters, with feet grounded at Y=0 and targetHeight applied.
        /// </summary>
        public Mat4 BuildSourceToUnityActorMatrix(float targetHeightMeters)
        {
            float scale = ReferenceHeight > 1e-4f ? targetHeightMeters / ReferenceHeight : 1f;
            Float3 r = SourceRight.Normalized();
            Float3 u = SourceUp.Normalized();
            Float3 f = SourceFront.Normalized();

            // Right-handed actor space:
            //   x_rh = scale * dot(p - pivot, r)
            //   y_rh = scale * dot(p - pivot, u)
            //   z_rh = scale * dot(p - pivot, f)
            // Unity left-handed space negates Z:
            //   z_lh = -z_rh
            Mat4 m = Mat4.Identity;
            m.M00 = r.X * scale;  m.M01 = r.Y * scale;  m.M02 = r.Z * scale;  m.M03 = -Float3.Dot(Pivot, r) * scale;
            m.M10 = u.X * scale;  m.M11 = u.Y * scale;  m.M12 = u.Z * scale;  m.M13 = -Float3.Dot(Pivot, u) * scale;
            m.M20 = -f.X * scale; m.M21 = -f.Y * scale; m.M22 = -f.Z * scale; m.M23 = Float3.Dot(Pivot, f) * scale;
            m.M30 = 0f;           m.M31 = 0f;           m.M32 = 0f;           m.M33 = 1f;
            return m;
        }

        /// <summary>
        /// Auto-calibration matching ar/ply-sequence-worker.js collectCalibration().
        /// Detects Y-down COLMAP/OpenCV assets and anchors feet at 0.5% quantile.
        /// </summary>
        public static ActorCalibration EstimateFromSplats(ReadOnlySpan<GaussianSplatGpu> splats)
        {
            int count = splats.Length;
            if (count == 0) return new ActorCalibration();

            int stride = Math.Max(1, (count + 8191) / 8192);
            var xs = new List<float>(Math.Min(count, 8192));
            var ys = new List<float>(Math.Min(count, 8192));
            var zs = new List<float>(Math.Min(count, 8192));

            for (int i = 0; i < count; i += stride)
            {
                var p = splats[i].PosOpacity;
                if (p.W < 0.15f) continue;
                xs.Add(p.X); ys.Add(p.Y); zs.Add(p.Z);
            }
            if (xs.Count == 0)
            {
                for (int i = 0; i < count; i += stride)
                {
                    var p = splats[i].PosOpacity;
                    if (p.W < MathUtil.MinVisibleAlpha) continue;
                    xs.Add(p.X); ys.Add(p.Y); zs.Add(p.Z);
                }
            }
            if (xs.Count == 0) return new ActorCalibration();

            xs.Sort(); ys.Sort(); zs.Sort();
            static float Q(List<float> a, float pct) => a[(int)((a.Count - 1) * pct)];

            float p50x = Q(xs, 0.5f);
            float p005y = Q(ys, 0.005f);
            float p50y = Q(ys, 0.5f);
            float p995y = Q(ys, 0.995f);
            float p50z = Q(zs, 0.5f);
            float span = MathF.Max(Q(xs, 0.995f) - Q(xs, 0.005f),
                MathF.Max(p995y - p005y, Q(zs, 0.995f) - Q(zs, 0.005f)));
            float refHeight = MathF.Max(0.05f, MathF.Max(p995y - p005y, span * 0.25f));
            bool yDown = p50y < 0f && MathF.Abs(p005y) > MathF.Abs(p995y) * 1.5f;

            if (yDown)
            {
                return new ActorCalibration
                {
                    SourceRight = new Float3(1f, 0f, 0f),
                    SourceUp = new Float3(0f, -1f, 0f),
                    SourceFront = new Float3(0f, 0f, -1f),
                    Pivot = new Float3(p50x, p995y, p50z),
                    ReferenceHeight = refHeight
                };
            }

            return new ActorCalibration
            {
                SourceRight = new Float3(1f, 0f, 0f),
                SourceUp = new Float3(0f, 1f, 0f),
                SourceFront = new Float3(0f, 0f, 1f),
                Pivot = new Float3(p50x, p005y, p50z),
                ReferenceHeight = refHeight
            };
        }
    }

    public sealed class DecodedGaussianFrame : IDisposable
    {
        public int Count;
        public int ShCoeffs;        // 0, 3, 8, or 15
        public bool Antialiased;
        public bool IsDynamicFtc;
        public GaussianSplatGpu[] Splats = Array.Empty<GaussianSplatGpu>();
        public FtcTemporalGpu[] Temporal = Array.Empty<FtcTemporalGpu>();
        /// <summary>
        /// Interleaved coefficient-major RGB floats: splat i, coeff k -> [i * ShCoeffs * 3 + k * 3 + {0,1,2}].
        /// Length is at least Count * ShCoeffs * 3 (or empty when ShCoeffs == 0).
        /// </summary>
        public float[] ShData = Array.Empty<float>();
        public ActorCalibration Calibration;

        internal bool PooledSplats;
        internal bool PooledShData;
        private bool _disposed;

        public void Dispose()
        {
            if (_disposed) return;
            _disposed = true;
            if (PooledSplats && Splats != null && Splats.Length > 0)
            {
                System.Buffers.ArrayPool<GaussianSplatGpu>.Shared.Return(Splats, clearArray: false);
                Splats = Array.Empty<GaussianSplatGpu>();
            }
            if (PooledShData && ShData != null && ShData.Length > 0)
            {
                System.Buffers.ArrayPool<float>.Shared.Return(ShData, clearArray: false);
                ShData = Array.Empty<float>();
            }
        }
    }
}

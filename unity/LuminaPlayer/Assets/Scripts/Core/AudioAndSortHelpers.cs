using System;
using System.Buffers.Binary;

namespace Lumina.Core
{
    /// <summary>
    /// Decodes Lumina local-media PCM tracks (48 kHz stereo signed 16-bit little-endian)
    /// into normalized interleaved float samples for Unity AudioClip.SetData().
    /// </summary>
    public static class AudioPcmDecoder
    {
        public const int SampleRate = 48000;
        public const int Channels = 2;

        public static float[] DecodeInt16LeToFloat(ReadOnlySpan<byte> pcmBytes)
        {
            if ((pcmBytes.Length & 1) != 0)
                throw new ArgumentException("PCM int16 byte length must be even.", nameof(pcmBytes));

            int sampleCount = pcmBytes.Length / 2;
            var samples = new float[sampleCount];
            const float invScale = 1f / 32768f;
            for (int i = 0; i < sampleCount; i++)
            {
                short s = BinaryPrimitives.ReadInt16LittleEndian(pcmBytes.Slice(i * 2, 2));
                samples[i] = s * invScale;
            }
            return samples;
        }
    }

    /// <summary>
    /// Configurable GPU Radix Sort precision & pass count mode.
    /// Radix16Bit2Pass is the Wave 7 default (-50% sort passes & VRAM bandwidth on mobile Vulkan);
    /// Radix32Bit4Pass is retained for A/B regression comparison and exact IEEE-754 float fallback.
    /// </summary>
    public enum GaussianSortBitMode
    {
        Radix16Bit2Pass = 0,
        Radix32Bit4Pass = 1
    }

    /// <summary>
    /// Exact CPU reference mirror of GaussianPreprocess.compute depth-key encoding
    /// and GaussianRadixSort.compute 2-pass (16-bit) / 4-pass (32-bit) 8-bit GPU radix sort.
    /// </summary>
    public static class RadixSortReference
    {
        // Piecewise nonlinear 16-bit depth quantization constants (bit-identical to GaussianPreprocess.compute):
        //   [0.02m,  0.10m] -> 512   linear bins (0.156 mm/bin, palm-dancer close-up headroom)
        //   [0.10m, 12.00m] -> 56000 linear bins (0.2125 mm/bin < 0.5 mm everywhere in actor activity zone)
        //   [12.00m, 256.0m] -> 9023 log2 bins   (monotonic far-stage coverage to farClipPlane=220m)
        public const float Depth16NearMinMeters = 0.02f;
        public const float Depth16ActorMinMeters = 0.10f;
        public const float Depth16ActorMaxMeters = 12.0f;
        public const float Depth16FarMaxMeters = 256.0f;
        public const float Depth16NearBins = 512f;
        public const float Depth16ActorBins = 56000f;
        public const float Depth16FarBins = 9023f;
        public const float Depth16FarLogSpan = 4.4150375f; // log2(256.0 / 12.0)

        public static int GetPassCount(GaussianSortBitMode mode) =>
            mode == GaussianSortBitMode.Radix32Bit4Pass ? 4 : 2;

        public static string GetModeKey(GaussianSortBitMode mode) =>
            mode == GaussianSortBitMode.Radix32Bit4Pass ? "32bit" : "16bit";

        public static bool TryParseSortBitMode(string raw, out GaussianSortBitMode mode)
        {
            mode = GaussianSortBitMode.Radix16Bit2Pass;
            if (string.IsNullOrWhiteSpace(raw)) return false;
            switch (raw.Trim().ToLowerInvariant())
            {
                case "16":
                case "16bit":
                case "2pass":
                case "radix16":
                case "radix16bit2pass":
                    mode = GaussianSortBitMode.Radix16Bit2Pass;
                    return true;
                case "32":
                case "32bit":
                case "4pass":
                case "radix32":
                case "radix32bit4pass":
                    mode = GaussianSortBitMode.Radix32Bit4Pass;
                    return true;
                default:
                    return false;
            }
        }

        public static uint EncodeBackToFrontDepthKey(float positiveViewDepth)
        {
            float clamped = MathF.Max(positiveViewDepth, 0.0001f);
            return ~(uint)BitConverter.SingleToInt32Bits(clamped);
        }

        public static uint EncodeBackToFrontDepthKey16Bit(float positiveViewDepth)
        {
            float z = Math.Clamp(positiveViewDepth, Depth16NearMinMeters, Depth16FarMaxMeters);
            float u;
            if (z <= Depth16ActorMinMeters)
            {
                u = (z - Depth16NearMinMeters) * (Depth16NearBins / (Depth16ActorMinMeters - Depth16NearMinMeters));
            }
            else if (z <= Depth16ActorMaxMeters)
            {
                u = Depth16NearBins + (z - Depth16ActorMinMeters) * (Depth16ActorBins / (Depth16ActorMaxMeters - Depth16ActorMinMeters));
            }
            else
            {
                const float invLn2 = 1.44269504f; // 1 / ln(2) for .NET Standard 2.1 (Unity 6) compatibility
                float farNorm = Math.Clamp(MathF.Log(z * (1f / Depth16ActorMaxMeters)) * (invLn2 / Depth16FarLogSpan), 0f, 1f);
                u = (Depth16NearBins + Depth16ActorBins) + farNorm * Depth16FarBins;
            }
            uint q = Math.Min(65535u, (uint)(u + 0.5f));
            return 65535u - q;
        }

        public static uint EncodeBackToFrontDepthKey(float positiveViewDepth, GaussianSortBitMode mode) =>
            mode == GaussianSortBitMode.Radix32Bit4Pass
                ? EncodeBackToFrontDepthKey(positiveViewDepth)
                : EncodeBackToFrontDepthKey16Bit(positiveViewDepth);

        public static void Sort2Pass8Bit(uint[] keys, uint[] values, int activeCount)
        {
            SortPasses8Bit(keys, values, activeCount, 2);
        }

        public static void Sort4Pass8Bit(uint[] keys, uint[] values, int activeCount)
        {
            SortPasses8Bit(keys, values, activeCount, 4);
        }

        private static void SortPasses8Bit(uint[] keys, uint[] values, int activeCount, int passCount)
        {
            if (activeCount <= 1) return;
            const int blockSize = 256;
            const int radix = 256;
            int numBlocks = (activeCount + blockSize - 1) / blockSize;

            var keysAlt = new uint[activeCount];
            var valuesAlt = new uint[activeCount];
            var blockHist = new uint[radix * numBlocks];
            var digitTotals = new uint[radix];
            var digitOffsets = new uint[radix];

            for (int pass = 0; pass < passCount; pass++)
            {
                bool even = (pass & 1) == 0;
                uint[] kIn = even ? keys : keysAlt;
                uint[] vIn = even ? values : valuesAlt;
                uint[] kOut = even ? keysAlt : keys;
                uint[] vOut = even ? valuesAlt : values;
                int shift = pass * 8;

                // 1. Per-block histograms
                Array.Clear(blockHist, 0, blockHist.Length);
                for (int b = 0; b < numBlocks; b++)
                {
                    int start = b * blockSize;
                    int end = Math.Min(activeCount, start + blockSize);
                    for (int i = start; i < end; i++)
                    {
                        uint digit = (kIn[i] >> shift) & 255u;
                        blockHist[digit * numBlocks + b]++;
                    }
                }

                // 2. Exclusive prefix sum across blocks per digit
                for (int d = 0; d < radix; d++)
                {
                    uint running = 0;
                    int baseOff = d * numBlocks;
                    for (int b = 0; b < numBlocks; b++)
                    {
                        uint c = blockHist[baseOff + b];
                        blockHist[baseOff + b] = running;
                        running += c;
                    }
                    digitTotals[d] = running;
                }

                // 3. Exclusive prefix sum across digits
                uint globalSum = 0;
                for (int d = 0; d < radix; d++)
                {
                    digitOffsets[d] = globalSum;
                    globalSum += digitTotals[d];
                }

                // 4. Stable scatter
                for (int b = 0; b < numBlocks; b++)
                {
                    int start = b * blockSize;
                    int end = Math.Min(activeCount, start + blockSize);
                    int len = end - start;
                    var blockDigits = new uint[len];
                    for (int t = 0; t < len; t++)
                        blockDigits[t] = (kIn[start + t] >> shift) & 255u;

                    for (int t = 0; t < len; t++)
                    {
                        uint d = blockDigits[t];
                        uint localRank = 0;
                        for (int j = 0; j < t; j++)
                            if (blockDigits[j] == d) localRank++;
                        uint dst = digitOffsets[d] + blockHist[d * numBlocks + b] + localRank;
                        kOut[dst] = kIn[start + t];
                        vOut[dst] = vIn[start + t];
                    }
                }
            }
        }
    }

    /// <summary>
    /// Wave 7 (Clean-Room): Exact opacity-dependent Gaussian truncation radius (cutoffSigma)
    /// and tight Oriented Bounding Quad area math, matching GaussianSplatCommon.hlsl and GaussianSplatRender.shader.
    /// </summary>
    public static class GaussianOpacityCutoffMath
    {
        public const float MinVisibleAlpha = 1f / 255f;
        public const float MaxCutoffSigma = 3.0f;
        public const float MinSubpixelHalfExtentPx = 0.05f;

        /// <summary>
        /// Computes exact sigma-space cutoff radius where alpha * exp(-0.5 * r^2) = 1/255, clamped at 3.0 sigma.
        /// Returns 0 when alpha &lt;= 1/255 (culled in vertex shader with zero fragment rasterization).
        /// </summary>
        public static float ComputeCutoffSigma(float alpha)
        {
            if (!float.IsFinite(alpha) || alpha <= MinVisibleAlpha) return 0f;
            float raw = MathF.Sqrt(2f * MathF.Log(MathF.Max(alpha * 255f, 1.0001f)));
            return MathF.Min(MaxCutoffSigma, raw);
        }

        public static bool ShouldCullInVertexShader(float alpha, float majorSigmaPx)
        {
            float cutoff = ComputeCutoffSigma(alpha);
            return cutoff <= 1e-4f || !float.IsFinite(majorSigmaPx) || (cutoff * majorSigmaPx) < MinSubpixelHalfExtentPx;
        }

        public static float EvaluateGaussianContributionAtSigma(float alpha, float sigmaRadius)
        {
            if (alpha <= 0f || !float.IsFinite(sigmaRadius)) return 0f;
            return alpha * MathF.Exp(-0.5f * sigmaRadius * sigmaRadius);
        }

        /// <summary>
        /// Screen pixel area of the tight Oriented Bounding Quad covering +/-cutoffSigma * sqrt(lambda1, lambda2).
        /// </summary>
        public static float ComputeTightOrientedQuadAreaPx(float alpha, float lambda1, float lambda2)
        {
            float cutoff = ComputeCutoffSigma(alpha);
            if (cutoff <= 0f || lambda1 <= 0f || lambda2 <= 0f) return 0f;
            return 4f * cutoff * cutoff * MathF.Sqrt(lambda1 * lambda2);
        }

        /// <summary>
        /// Screen pixel area of the legacy fixed 3.0-sigma axis-aligned square AABB covering +/-3 * sqrt(lambda1).
        /// </summary>
        public static float ComputeLegacyFixed3SigmaSquareAreaPx(float lambda1)
        {
            if (lambda1 <= 0f) return 0f;
            return 4f * MaxCutoffSigma * MaxCutoffSigma * lambda1;
        }
    }
}

using System;
using System.Buffers.Binary;
using System.IO;

namespace Lumina.Core
{
    /// <summary>
    /// Decodes GSSEQ v4 ("chunk-4dv", payload magic "4DV1") frames matching
    /// ar/ply-sequence-worker.js parseChunk4dvFrame() and ar/gaussian-renderer.js bit layout.
    /// </summary>
    public static class Chunk4dvDecoder
    {
        public const uint Magic = 0x31564434u; // "4DV1"
        public const int ChunkFloats = 20;
        private static readonly int[] ShBandCoeffs = { 0, 3, 8, 15 };

        public static DecodedGaussianFrame Decode(ReadOnlySpan<byte> payload, bool computeCalibration = true, bool usePool = false)
        {
            if (payload.Length < 32)
                throw new InvalidDataException("4DV1 payload too short.");

            uint magic = BinaryPrimitives.ReadUInt32LittleEndian(payload.Slice(0, 4));
            if (magic != Magic)
                throw new InvalidDataException($"Invalid 4DV1 magic: 0x{magic:X8}");

            int count = (int)BinaryPrimitives.ReadUInt32LittleEndian(payload.Slice(4, 4));
            int chunkCount = (int)BinaryPrimitives.ReadUInt32LittleEndian(payload.Slice(8, 4));
            byte shBands = payload[12];
            byte flags = payload[13];
            byte chunkFloats = payload[14];

            int expectedChunks = (count + 255) / 256;
            if (count <= 0 || chunkCount != expectedChunks || chunkFloats != ChunkFloats || shBands > 3)
                throw new InvalidDataException("Invalid 4DV1 header fields.");

            int shCoeffs = ShBandCoeffs[shBands];
            int shDim = shCoeffs * 3;
            long chunksBytes = (long)chunkCount * ChunkFloats * 4L;
            long packedBytes = (long)count * 16L;
            long shBytes = (long)count * shDim;
            long expectedBytes = 32L + chunksBytes + packedBytes + shBytes;
            if (payload.Length < expectedBytes)
                throw new InvalidDataException($"4DV1 payload truncated ({payload.Length} < {expectedBytes}).");

            var chunks = new float[chunkCount * ChunkFloats];
            for (int i = 0; i < chunks.Length; i++)
                chunks[i] = BinaryPrimitives.ReadSingleLittleEndian(payload.Slice(32 + i * 4, 4));

            int packedOff = 32 + (int)chunksBytes;
            int shOff = packedOff + (int)packedBytes;

            int shLen = shDim > 0 ? count * shDim : 0;
            var splats = usePool ? System.Buffers.ArrayPool<GaussianSplatGpu>.Shared.Rent(count) : new GaussianSplatGpu[count];
            float[] shData = shDim > 0
                ? (usePool ? System.Buffers.ArrayPool<float>.Shared.Rent(shLen) : new float[shLen])
                : Array.Empty<float>();

            const float inv2047 = 1f / 2047f;
            const float inv1023 = 1f / 1023f;
            const float inv255 = 1f / 255f;

            for (int i = 0; i < count; i++)
            {
                int c = (i >> 8) * ChunkFloats;
                int pBase = packedOff + i * 16;
                uint pkPos = BinaryPrimitives.ReadUInt32LittleEndian(payload.Slice(pBase, 4));
                uint pkRot = BinaryPrimitives.ReadUInt32LittleEndian(payload.Slice(pBase + 4, 4));
                uint pkScale = BinaryPrimitives.ReadUInt32LittleEndian(payload.Slice(pBase + 8, 4));
                uint pkCol = BinaryPrimitives.ReadUInt32LittleEndian(payload.Slice(pBase + 12, 4));

                float x = chunks[c] + (chunks[c + 3] - chunks[c]) * ((pkPos >> 21) * inv2047);
                float y = chunks[c + 1] + (chunks[c + 4] - chunks[c + 1]) * (((pkPos >> 11) & 1023u) * inv1023);
                float z = chunks[c + 2] + (chunks[c + 5] - chunks[c + 2]) * ((pkPos & 2047u) * inv2047);

                Float4 rot = DecodeQuat(pkRot);

                float lx = chunks[c + 6] + (chunks[c + 9] - chunks[c + 6]) * ((pkScale >> 21) * inv2047);
                float ly = chunks[c + 7] + (chunks[c + 10] - chunks[c + 7]) * (((pkScale >> 11) & 1023u) * inv1023);
                float lz = chunks[c + 8] + (chunks[c + 11] - chunks[c + 8]) * ((pkScale & 2047u) * inv2047);

                // Matches gaussian-renderer.js: R = bits 31..24, G = bits 23..16, B = bits 15..8, A = bits 7..0
                float r = chunks[c + 12] + (chunks[c + 15] - chunks[c + 12]) * ((pkCol >> 24) * inv255);
                float g = chunks[c + 13] + (chunks[c + 16] - chunks[c + 13]) * (((pkCol >> 16) & 255u) * inv255);
                float b = chunks[c + 14] + (chunks[c + 17] - chunks[c + 14]) * (((pkCol >> 8) & 255u) * inv255);
                float alpha = (pkCol & 255u) * inv255;

                splats[i] = new GaussianSplatGpu
                {
                    PosOpacity = new Float4(x, y, z, alpha),
                    Rotation = rot,
                    ScalePad = new Float4(MathF.Exp(lx), MathF.Exp(ly), MathF.Exp(lz), i),
                    ColorFlags = new Float4(r, g, b, 0f)
                };

                if (shDim > 0)
                {
                    float shLo = chunks[c + 18];
                    float shScale = (chunks[c + 19] - shLo) * inv255;
                    int src = shOff + i * shDim;
                    int dst = i * shDim;
                    for (int k = 0; k < shDim; k++)
                        shData[dst + k] = shLo + payload[src + k] * shScale;
                }
            }

            return new DecodedGaussianFrame
            {
                Count = count,
                ShCoeffs = shCoeffs,
                Antialiased = (flags & 2) != 0,
                IsDynamicFtc = false,
                Splats = splats,
                ShData = shData,
                PooledSplats = usePool,
                PooledShData = usePool && shDim > 0,
                Calibration = computeCalibration ? ActorCalibration.EstimateFromSplats(splats.AsSpan(0, count)) : null
            };
        }

        private static Float4 DecodeQuat(uint b)
        {
            const float inv1023 = 1f / 1023f;
            float sx = (((b >> 20) & 1023u) * inv1023 - 0.5f) * MathUtil.Sqrt2;
            float sy = (((b >> 10) & 1023u) * inv1023 - 0.5f) * MathUtil.Sqrt2;
            float sz = ((b & 1023u) * inv1023 - 0.5f) * MathUtil.Sqrt2;
            float m = MathF.Sqrt(MathF.Max(0f, 1f - (sx * sx + sy * sy + sz * sz)));
            uint k = b >> 30;
            return k switch
            {
                0u => new Float4(m, sx, sy, sz),
                1u => new Float4(sx, m, sy, sz),
                2u => new Float4(sx, sy, m, sz),
                _ => new Float4(sx, sy, sz, m)
            };
        }
    }
}

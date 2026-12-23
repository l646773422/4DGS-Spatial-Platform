using System;
using System.Buffers.Binary;
using System.IO;

namespace Lumina.Core
{
    /// <summary>
    /// Decodes GSSEQ v2 ("sog-quantized", payload magic "SOG2") frames matching
    /// ar/ply-sequence-worker.js parseSogQuantizedFrame() and ar/gaussian-renderer.js.
    /// </summary>
    public static class Sog2Decoder
    {
        public const uint Magic = 0x32474F53u; // "SOG2"
        private static readonly int[] ShBandCoeffs = { 0, 3, 8, 15 };

        public static DecodedGaussianFrame Decode(ReadOnlySpan<byte> payload, bool computeCalibration = true, bool filterIsolated = false, bool usePool = false)
        {
            if (payload.Length < 48 + 4096)
                throw new InvalidDataException("SOG2 payload too short.");

            uint magic = BinaryPrimitives.ReadUInt32LittleEndian(payload.Slice(0, 4));
            if (magic != Magic)
                throw new InvalidDataException($"Invalid SOG2 magic: 0x{magic:X8}");

            int count = (int)BinaryPrimitives.ReadUInt32LittleEndian(payload.Slice(4, 4));
            int shNCount = (int)BinaryPrimitives.ReadUInt32LittleEndian(payload.Slice(8, 4));
            byte shBands = payload[12];
            byte quatEncoding = payload[13];
            byte flags = payload[14];

            if (count <= 0 || shBands > 3 || (quatEncoding != 0 && quatEncoding != 1))
                throw new InvalidDataException("Invalid SOG2 header fields.");

            int shCoeffs = ShBandCoeffs[shBands];
            bool hasShN = shCoeffs > 0 && shNCount > 0;
            if (shCoeffs > 0 && shNCount <= 0)
                throw new InvalidDataException("SOG2 declares SH bands without codebook entries.");

            int rawShStride = shCoeffs > 0 ? (shCoeffs * 3 + 3) / 4 : 0;
            long expectedBytes = 48L + 4096L + (long)count * 20L + (hasShN ? (long)shNCount * rawShStride * 4L : 0L);
            if (payload.Length < expectedBytes)
                throw new InvalidDataException($"SOG2 frame truncated ({payload.Length} < {expectedBytes}).");

            float minX = BinaryPrimitives.ReadSingleLittleEndian(payload.Slice(16, 4));
            float minY = BinaryPrimitives.ReadSingleLittleEndian(payload.Slice(20, 4));
            float minZ = BinaryPrimitives.ReadSingleLittleEndian(payload.Slice(24, 4));
            float maxX = BinaryPrimitives.ReadSingleLittleEndian(payload.Slice(28, 4));
            float maxY = BinaryPrimitives.ReadSingleLittleEndian(payload.Slice(32, 4));
            float maxZ = BinaryPrimitives.ReadSingleLittleEndian(payload.Slice(36, 4));

            float spanX = maxX - minX;
            float spanY = maxY - minY;
            float spanZ = maxZ - minZ;

            var lut = new float[1024];
            for (int i = 0; i < 1024; i++)
                lut[i] = BinaryPrimitives.ReadSingleLittleEndian(payload.Slice(48 + i * 4, 4));

            int meansOff = 48 + 4096;
            int quatOff = meansOff + count * 8;
            int scaleOff = quatOff + count * 4;
            int sh0Off = scaleOff + count * 4;
            int shNOff = sh0Off + count * 4;

            byte[] keepCells = filterIsolated ? ComputeOccupiedCells(payload, count, meansOff, sh0Off, lut) : null;

            int shLen = hasShN ? count * shCoeffs * 3 : 0;
            var splats = usePool ? System.Buffers.ArrayPool<GaussianSplatGpu>.Shared.Rent(count) : new GaussianSplatGpu[count];
            float[] shData = hasShN
                ? (usePool ? System.Buffers.ArrayPool<float>.Shared.Rent(shLen) : new float[shLen])
                : Array.Empty<float>();
            bool highLabelBit = (flags & 1) != 0;
            const float inv65535 = 1f / 65535f;

            for (int i = 0; i < count; i++)
            {
                int mBase = meansOff + i * 8;
                ushort qx = BinaryPrimitives.ReadUInt16LittleEndian(payload.Slice(mBase, 2));
                ushort qy = BinaryPrimitives.ReadUInt16LittleEndian(payload.Slice(mBase + 2, 2));
                ushort qz = BinaryPrimitives.ReadUInt16LittleEndian(payload.Slice(mBase + 4, 2));
                ushort labelLo = BinaryPrimitives.ReadUInt16LittleEndian(payload.Slice(mBase + 6, 2));

                float vx = minX + qx * inv65535 * spanX;
                float vy = minY + qy * inv65535 * spanY;
                float vz = minZ + qz * inv65535 * spanZ;
                float x = vx >= 0f ? MathF.Exp(vx) - 1f : 1f - MathF.Exp(-vx);
                float y = vy >= 0f ? MathF.Exp(vy) - 1f : 1f - MathF.Exp(-vy);
                float z = vz >= 0f ? MathF.Exp(vz) - 1f : 1f - MathF.Exp(-vz);

                int qBase = quatOff + i * 4;
                byte qr = payload[qBase];
                byte qg = payload[qBase + 1];
                byte qb = payload[qBase + 2];
                byte qa = payload[qBase + 3];
                Float4 rot = DecodeQuat(qr, qg, qb, qa, quatEncoding);

                int sBase = scaleOff + i * 4;
                float sx = lut[payload[sBase] * 4];
                float sy = lut[payload[sBase + 1] * 4];
                float sz = lut[payload[sBase + 2] * 4];

                int cBase = sh0Off + i * 4;
                float r = lut[payload[cBase] * 4 + 1];
                float g = lut[payload[cBase + 1] * 4 + 1];
                float b = lut[payload[cBase + 2] * 4 + 1];
                float alpha = lut[payload[cBase + 3] * 4 + 3];
                if (keepCells != null && keepCells[SogCell(qx, qy, qz)] == 0)
                    alpha = 0f;

                splats[i] = new GaussianSplatGpu
                {
                    PosOpacity = new Float4(x, y, z, alpha),
                    Rotation = rot,
                    ScalePad = new Float4(sx, sy, sz, i),
                    ColorFlags = new Float4(r, g, b, 0f)
                };

                if (hasShN)
                {
                    int label = labelLo + (highLabelBit ? (qa << 16) : 0);
                    if ((uint)label < (uint)shNCount)
                    {
                        int srcBase = shNOff + label * rawShStride * 4;
                        int dstBase = i * shCoeffs * 3;
                        int comps = shCoeffs * 3;
                        for (int k = 0; k < comps; k++)
                        {
                            shData[dstBase + k] = lut[payload[srcBase + k] * 4 + 2];
                        }
                    }
                }
            }

            return new DecodedGaussianFrame
            {
                Count = count,
                ShCoeffs = hasShN ? shCoeffs : 0,
                Antialiased = (flags & 2) != 0,
                IsDynamicFtc = false,
                Splats = splats,
                ShData = shData,
                PooledSplats = usePool,
                PooledShData = usePool && hasShN,
                Calibration = computeCalibration ? ActorCalibration.EstimateFromSplats(splats.AsSpan(0, count)) : null
            };
        }

        private const int CellRow = 18;
        private const int CellLayer = CellRow * CellRow;

        private static int SogCell(ushort qx, ushort qy, ushort qz) =>
            1 + (qx >> 12) + CellRow * (1 + (qy >> 12)) + CellLayer * (1 + (qz >> 12));

        private static byte[] ComputeOccupiedCells(ReadOnlySpan<byte> payload, int count, int meansOff, int sh0Off, float[] lut)
        {
            const int totalCells = CellLayer * CellRow;
            var sizes = new int[totalCells];
            var solid = new byte[totalCells];
            var keep = new byte[totalCells];
            int visible = 0;
            for (int i = 0; i < count; i++)
            {
                float alpha = lut[payload[sh0Off + i * 4 + 3] * 4 + 3];
                if (alpha < MathUtil.MinVisibleAlpha) continue;
                int mBase = meansOff + i * 8;
                ushort qx = BinaryPrimitives.ReadUInt16LittleEndian(payload.Slice(mBase, 2));
                ushort qy = BinaryPrimitives.ReadUInt16LittleEndian(payload.Slice(mBase + 2, 2));
                ushort qz = BinaryPrimitives.ReadUInt16LittleEndian(payload.Slice(mBase + 4, 2));
                int cell = SogCell(qx, qy, qz);
                sizes[cell]++;
                visible++;
                if (alpha < 0.15f || solid[cell] >= 12 || ++solid[cell] < 12) continue;
                for (int dz = -CellLayer; dz <= CellLayer; dz += CellLayer)
                    for (int dy = -CellRow; dy <= CellRow; dy += CellRow)
                    {
                        int k = cell + dz + dy;
                        keep[k - 1] = keep[k] = keep[k + 1] = 1;
                    }
            }
            int rejected = 0;
            for (int i = 0; i < totalCells; i++)
                if (keep[i] == 0) rejected += sizes[i];
            return rejected > 0 && rejected <= visible * 0.005f ? keep : null;
        }

        private static Float4 DecodeQuat(byte x, byte y, byte z, byte w, byte encoding)
        {
            if (encoding == 0)
            {
                float ax = (x - 128f) / 127f;
                float ay = (y - 128f) / 127f;
                float az = (z - 128f) / 127f;
                float d = MathF.Sqrt(ax * ax + ay * ay + az * az);
                float n = d * (MathF.PI * 0.5f);
                float k = d > 1e-6f ? MathF.Sin(n) / d : (MathF.PI * 0.5f);
                float qw = MathF.Cos(n);
                float qx = ax * k, qy = ay * k, qz = az * k;
                float len = MathF.Sqrt(qw * qw + qx * qx + qy * qy + qz * qz);
                float inv = len > 1e-8f ? 1f / len : 1f;
                return new Float4(qw * inv, qx * inv, qy * inv, qz * inv);
            }

            float tx = (x / 255f - 0.5f) * MathUtil.Sqrt2;
            float ty = (y / 255f - 0.5f) * MathUtil.Sqrt2;
            float tz = (z / 255f - 0.5f) * MathUtil.Sqrt2;
            float d2 = MathF.Sqrt(MathF.Max(0f, 1f - (tx * tx + ty * ty + tz * tz)));
            int m = w - 252;
            Float4 q = m switch
            {
                0 => new Float4(d2, tx, ty, tz),
                1 => new Float4(tx, d2, ty, tz),
                2 => new Float4(tx, ty, d2, tz),
                _ => new Float4(tx, ty, tz, d2)
            };
            float qlen = MathF.Sqrt(q.X * q.X + q.Y * q.Y + q.Z * q.Z + q.W * q.W);
            float qinv = qlen > 1e-8f ? 1f / qlen : 1f;
            return new Float4(q.X * qinv, q.Y * qinv, q.Z * qinv, q.W * qinv);
        }
    }
}

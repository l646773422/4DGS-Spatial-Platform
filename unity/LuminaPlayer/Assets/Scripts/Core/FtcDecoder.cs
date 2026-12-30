using System;
using System.Buffers.Binary;
using System.Collections.Generic;
using System.IO;
using System.IO.Compression;
using System.Text;
using System.Threading;
using Newtonsoft.Json.Linq;

namespace Lumina.Core
{
    public readonly struct FtcSegmentInfo
    {
        public readonly int Index;
        public readonly float StartSec;
        public readonly float DurationSec;
        public readonly int ByteStart;
        public readonly int ByteEnd;

        public FtcSegmentInfo(int index, float startSec, float durationSec, int byteStart, int byteEnd)
        {
            Index = index;
            StartSec = startSec;
            DurationSec = durationSec;
            ByteStart = byteStart;
            ByteEnd = byteEnd;
        }
    }

    public sealed class FtcSequenceInfo
    {
        public float TotalDurationSec;
        public FtcSegmentInfo[] Segments = Array.Empty<FtcSegmentInfo>();
    }

    /// <summary>
    /// Decodes FTC1 (ftc1-chunk-gzip) single clips and multi-segment sequences matching
    /// src/worker.js decompressFTC() and packFTFields().
    /// </summary>
    public static class FtcDecoder
    {
        public const uint Magic = 0x31435446u; // "FTC1"
        private const int ChunkSize = 256;

        public static FtcSequenceInfo InspectSequence(ReadOnlySpan<byte> buffer)
        {
            if (buffer.Length < 8) return null;
            if (BinaryPrimitives.ReadUInt32LittleEndian(buffer.Slice(0, 4)) != Magic) return null;

            int hlen = (int)BinaryPrimitives.ReadUInt32LittleEndian(buffer.Slice(4, 4));
            if (hlen <= 0 || (hlen & 3) != 0 || hlen > 1048576 || 8 + hlen > buffer.Length)
                throw new InvalidDataException("Invalid FTC1 header size.");

            var root = JObject.Parse(Encoding.UTF8.GetString(buffer.Slice(8, hlen)));
            if (!(root["sequence"] is JObject seq))
            {
                float tMin = root.Value<float?>("timeMin") ?? 0f;
                float tMax = root.Value<float?>("timeMax") ?? 10f;
                float dur = MathF.Max(0.1f, tMax - tMin);
                return new FtcSequenceInfo
                {
                    TotalDurationSec = dur,
                    Segments = new[] { new FtcSegmentInfo(0, 0f, dur, 0, buffer.Length) }
                };
            }

            if ((seq.Value<int?>("version") ?? 0) != 1 || !(seq["segments"] is JArray segs) || segs.Count < 1)
                throw new InvalidDataException("Invalid FTC1 sequence metadata.");

            int baseOff = 8 + hlen;
            var list = new FtcSegmentInfo[segs.Count];
            for (int i = 0; i < segs.Count; i++)
            {
                var s = (JObject)segs[i];
                int offset = s.Value<int>("offset");
                int length = s.Value<int>("length");
                float start = s.Value<float>("start");
                float dur = s.Value<float>("duration");
                int byteStart = i == 0 ? 0 : baseOff + offset;
                int byteEnd = baseOff + offset + length;
                if (byteStart < 0 || byteEnd > buffer.Length || byteEnd <= byteStart)
                    throw new InvalidDataException($"FTC1 segment {i} out of bounds.");
                list[i] = new FtcSegmentInfo(i, start, dur, byteStart, byteEnd);
            }

            return new FtcSequenceInfo
            {
                TotalDurationSec = seq.Value<float>("duration"),
                Segments = list
            };
        }

        public static DecodedGaussianFrame DecodeSegment(byte[] fileBytes, int byteStart, int byteEnd, ActorCalibration calibration = null, CancellationToken ct = default)
        {
            ct.ThrowIfCancellationRequested();
            var span = fileBytes.AsSpan(byteStart, byteEnd - byteStart);
            if (span.Length < 8 || BinaryPrimitives.ReadUInt32LittleEndian(span.Slice(0, 4)) != Magic)
                throw new InvalidDataException("Invalid FTC1 segment magic.");

            int hlen = (int)BinaryPrimitives.ReadUInt32LittleEndian(span.Slice(4, 4));
            if (hlen <= 0 || (hlen & 3) != 0 || hlen > 1048576 || 8 + hlen > span.Length)
                throw new InvalidDataException("Invalid FTC1 header size.");

            var header = JObject.Parse(Encoding.UTF8.GetString(span.Slice(8, hlen)));
            if ((header.Value<int?>("version") ?? 0) != 1 || header.Value<string>("codec") != "ftc1-chunk-gzip")
                throw new InvalidDataException("Unsupported FTC1 version or codec.");

            int count = header.Value<int>("count");
            int shDegree = header.Value<int>("shDegree");
            bool maxDurInf = header.Value<bool?>("maxDurationInf") ?? false;
            float? maxDuration = maxDurInf ? null : header.Value<float?>("maxDuration");
            var blocks = header["blocks"] as JArray ?? throw new InvalidDataException("FTC1 missing blocks.");

            var fields = new Dictionary<string, float[]>(StringComparer.Ordinal);
            int offset = byteStart + 8 + hlen;

            foreach (JObject b in blocks)
            {
                ct.ThrowIfCancellationRequested();
                string name = b.Value<string>("name");
                string kind = b.Value<string>("kind");
                int channels = b.Value<int>("channels");
                int rawBytes = b.Value<int>("rawBytes");
                int compBytes = b.Value<int>("compressedBytes");

                if (offset + compBytes > byteEnd)
                    throw new InvalidDataException($"FTC1 block '{name}' truncated.");

                byte[] raw = GunzipExact(fileBytes, offset, compBytes, rawBytes);
                offset += compBytes;

                if (kind == "chunk")
                {
                    var bitsArr = (JArray)b["bits"];
                    var bits = new int[bitsArr.Count];
                    for (int k = 0; k < bits.Length; k++) bits[k] = bitsArr[k].Value<int>();
                    float[] vals = ChunkDequant(raw, bits, count, channels);
                    string space = b.Value<string>("space");
                    if (space == "sigmoid")
                    {
                        for (int i = 0; i < count; i++)
                            vals[i] = MathUtil.Clamp(vals[i], 1e-6f, 1f - 1e-6f);
                        fields["opacities_prob"] = vals;
                    }
                    else if (space == "rgb")
                    {
                        fields["sh_0_rgb"] = vals;
                    }
                    else if (space == "gate")
                    {
                        for (int i = 0; i < count; i++)
                            vals[i] = MathUtil.Clamp(vals[i], 1e-7f, 1f - 1e-7f);
                        fields["marginal_gates_prob"] = vals;
                    }
                    else
                    {
                        fields[name] = vals;
                    }
                }
                else if (kind == "quat")
                {
                    int codeBits = b.Value<int?>("codeBits") ?? 10;
                    fields["quats"] = UnpackQuats(raw, count, codeBits);
                }
                else if (kind == "f16")
                {
                    int halfCount = raw.Length / 2;
                    var outSh = new float[halfCount];
                    for (int i = 0; i < halfCount; i++)
                        outSh[i] = MathUtil.HalfToFloat((ushort)(raw[i] | (raw[i + halfCount] << 8)));
                    fields["sh_n"] = outSh;
                }
                else
                {
                    throw new InvalidDataException($"Unsupported FTC1 block kind '{kind}'.");
                }
            }

            float[] means = fields["means"];
            float[] scales = fields["scales"];
            float[] quats = fields["quats"];
            float[] velocity = fields["velocity_model"];
            float[] times = fields["times"];
            float[] durations = fields["durations"];

            bool hasAlphaProb = fields.TryGetValue("opacities_prob", out float[] alphaProb);
            float[] rawOpacities = hasAlphaProb ? null : fields["opacities"];

            bool hasGateProb = fields.TryGetValue("marginal_gates_prob", out float[] gateProb);
            float[] rawGates = hasGateProb ? null : fields["marginal_gates"];

            bool hasRgb = fields.TryGetValue("sh_0_rgb", out float[] sh0Rgb);
            float[] rawSh0 = hasRgb ? null : fields["sh_0"];

            int shCoeffs = (shDegree + 1) * (shDegree + 1) - 1;
            float[] shData = shCoeffs > 0 && fields.TryGetValue("sh_n", out float[] shn) ? shn : Array.Empty<float>();

            var splats = new GaussianSplatGpu[count];
            var temporal = new FtcTemporalGpu[count];

            for (int i = 0; i < count; i++)
            {
                if ((i & 8191) == 0) ct.ThrowIfCancellationRequested();
                int p3 = i * 3;
                int q4 = i * 4;

                float alpha = hasAlphaProb ? alphaProb[i] : MathUtil.Sigmoid(rawOpacities[i]);
                float gate = hasGateProb ? gateProb[i] : MathUtil.Sigmoid(20f * rawGates[i]);
                float sigma = maxDuration.HasValue
                    ? (maxDuration.Value / 6f) * MathUtil.Sigmoid(durations[i])
                    : MathF.Exp(durations[i]);

                float r = hasRgb ? sh0Rgb[p3] : 0.5f + MathUtil.ShC0 * rawSh0[p3];
                float g = hasRgb ? sh0Rgb[p3 + 1] : 0.5f + MathUtil.ShC0 * rawSh0[p3 + 1];
                float bCol = hasRgb ? sh0Rgb[p3 + 2] : 0.5f + MathUtil.ShC0 * rawSh0[p3 + 2];

                float qw = quats[q4], qx = quats[q4 + 1], qy = quats[q4 + 2], qz = quats[q4 + 3];
                float qLen = MathF.Max(1e-6f, MathF.Sqrt(qw * qw + qx * qx + qy * qy + qz * qz));
                float invQ = 1f / qLen;

                splats[i] = new GaussianSplatGpu
                {
                    PosOpacity = new Float4(means[p3], means[p3 + 1], means[p3 + 2], alpha),
                    Rotation = new Float4(qw * invQ, qx * invQ, qy * invQ, qz * invQ),
                    ScalePad = new Float4(MathF.Exp(scales[p3]), MathF.Exp(scales[p3 + 1]), MathF.Exp(scales[p3 + 2]), i),
                    ColorFlags = new Float4(r, g, bCol, 0f)
                };

                temporal[i] = new FtcTemporalGpu
                {
                    VelocityGate = new Float4(velocity[p3], velocity[p3 + 1], velocity[p3 + 2], gate),
                    TimeSigmaPad = new Float4(times[i], sigma, 0f, 0f)
                };
            }

            return new DecodedGaussianFrame
            {
                Count = count,
                ShCoeffs = shData.Length > 0 ? shCoeffs : 0,
                Antialiased = false,
                IsDynamicFtc = true,
                Splats = splats,
                Temporal = temporal,
                ShData = shData,
                Calibration = calibration ?? ActorCalibration.EstimateFromSplats(splats)
            };
        }

        private static byte[] GunzipExact(byte[] data, int offset, int compLength, int expectedRawLength)
        {
            using var ms = new MemoryStream(data, offset, compLength, writable: false);
            using var gz = new GZipStream(ms, CompressionMode.Decompress);
            var raw = new byte[expectedRawLength];
            int total = 0;
            while (total < expectedRawLength)
            {
                int r = gz.Read(raw, total, expectedRawLength - total);
                if (r <= 0) throw new InvalidDataException($"FTC1 gzip underflow ({total} < {expectedRawLength}).");
                total += r;
            }
            return raw;
        }

        private static float[] ChunkDequant(byte[] payload, int[] bits, int n, int channels)
        {
            int nChunks = (n + ChunkSize - 1) / ChunkSize;
            int metaBytes = nChunks * channels * 4;
            uint[] codes = UnpackCodes(payload.AsSpan(metaBytes), bits, n);
            var output = new float[n * channels];

            for (int chunk = 0; chunk < nChunks; chunk++)
            {
                int start = chunk * ChunkSize;
                int end = Math.Min(n, start + ChunkSize);
                for (int ch = 0; ch < channels; ch++)
                {
                    int metaOff = (chunk * channels + ch) * 4;
                    ushort loH = BinaryPrimitives.ReadUInt16LittleEndian(payload.AsSpan(metaOff, 2));
                    ushort hiH = BinaryPrimitives.ReadUInt16LittleEndian(payload.AsSpan(metaOff + 2, 2));
                    float lo = MathUtil.HalfToFloat(loH);
                    float hi = MathUtil.HalfToFloat(hiH);
                    float invLevels = 1f / ((1 << bits[ch]) - 1);
                    float span = hi - lo;
                    for (int i = start; i < end; i++)
                    {
                        int idx = i * channels + ch;
                        output[idx] = lo + span * (codes[idx] * invLevels);
                    }
                }
            }
            return output;
        }

        private static uint[] UnpackCodes(ReadOnlySpan<byte> data, int[] bits, int n)
        {
            int c = bits.Length;
            int total = n * c;
            var codes = new uint[total];

            bool all16 = true, all8 = true;
            for (int ch = 0; ch < c; ch++)
            {
                if (bits[ch] != 16) all16 = false;
                if (bits[ch] != 8) all8 = false;
            }
            if (all16)
            {
                for (int i = 0; i < total; i++)
                    codes[i] = BinaryPrimitives.ReadUInt16LittleEndian(data.Slice(i * 2, 2));
                return codes;
            }
            if (all8)
            {
                for (int i = 0; i < total; i++)
                    codes[i] = data[i];
                return codes;
            }

            int offset = 0;
            uint pending = 0;
            int available = 0;
            for (int i = 0; i < n; i++)
            {
                for (int ch = 0; ch < c; ch++)
                {
                    int width = bits[ch];
                    while (available < width)
                    {
                        pending |= (uint)data[offset++] << available;
                        available += 8;
                    }
                    codes[i * c + ch] = pending & ((1u << width) - 1u);
                    pending >>= width;
                    available -= width;
                }
            }
            return codes;
        }

        private static float[] UnpackQuats(byte[] payload, int n, int codeBits)
        {
            int[,] others = { { 1, 2, 3 }, { 0, 2, 3 }, { 0, 1, 3 }, { 0, 1, 2 } };
            uint mask = (1u << codeBits) - 1u;
            float invLevels = 1f / mask;
            var output = new float[n * 4];

            for (int i = 0; i < n; i++)
            {
                uint v = BinaryPrimitives.ReadUInt32LittleEndian(payload.AsSpan(i * 4, 4));
                int largest = (int)(v & 3u);
                uint c0 = (v >> 2) & mask;
                uint c1 = (v >> (2 + codeBits)) & mask;
                uint c2 = (v >> (2 + 2 * codeBits)) & mask;

                float s0 = (c0 * invLevels - 0.5f) * MathUtil.Sqrt2;
                float s1 = (c1 * invLevels - 0.5f) * MathUtil.Sqrt2;
                float s2 = (c2 * invLevels - 0.5f) * MathUtil.Sqrt2;

                int b = i * 4;
                output[b + others[largest, 0]] = s0;
                output[b + others[largest, 1]] = s1;
                output[b + others[largest, 2]] = s2;
                output[b + largest] = MathF.Sqrt(MathF.Max(0f, 1f - (s0 * s0 + s1 * s1 + s2 * s2)));
            }
            return output;
        }
    }
}

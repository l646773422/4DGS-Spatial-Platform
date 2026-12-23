using System;
using System.Buffers.Binary;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Text;

namespace Lumina.Core
{
    public enum PlyPropKind { F32, F64, U8, I8, U16, I16, U32, I32 }

    public readonly struct PlyProp
    {
        public readonly string Name;
        public readonly PlyPropKind Kind;
        public readonly int Offset;
        public readonly int Size;

        public PlyProp(string name, PlyPropKind kind, int offset, int size)
        {
            Name = name;
            Kind = kind;
            Offset = offset;
            Size = size;
        }
    }

    public sealed class PlyHeader
    {
        public int Count;
        public int DataStart;
        public int Stride;
        public bool AllFloat32;
        public bool Antialiased;
        public int ShCoeffs;
        public PlyProp[] Xyz;
        public PlyProp[] Rot;
        public PlyProp[] Scale;
        public PlyProp[] Dc;
        public PlyProp Opacity;
        public PlyProp[] ShProps;
    }

    public static class PlyDecoder
    {
        public static PlyHeader ParseHeader(ReadOnlySpan<byte> buffer)
        {
            int scanLen = Math.Min(buffer.Length, 16384);
            string scan = Encoding.ASCII.GetString(buffer.Slice(0, scanLen));
            int endIdx = scan.IndexOf("end_header\n", StringComparison.Ordinal);
            int markerLen = 11;
            int crlfIdx = scan.IndexOf("end_header\r\n", StringComparison.Ordinal);
            if (crlfIdx >= 0 && (endIdx < 0 || crlfIdx < endIdx))
            {
                endIdx = crlfIdx;
                markerLen = 12;
            }
            if (endIdx < 0 || !scan.StartsWith("ply", StringComparison.Ordinal))
                throw new InvalidDataException("Invalid PLY header.");

            string headerText = scan.Substring(0, endIdx);
            string[] lines = headerText.Split(new[] { "\r\n", "\n" }, StringSplitOptions.None);
            bool isLittleEndian = false;
            bool antialiased = false;
            bool inVertex = false;
            int count = 0;
            int stride = 0;
            bool allFloat32 = true;
            var props = new List<PlyProp>(64);

            foreach (string rawLine in lines)
            {
                string line = rawLine.Trim();
                if (line.Length == 0) continue;
                if (line == "format binary_little_endian 1.0")
                {
                    isLittleEndian = true;
                    continue;
                }
                if (line.StartsWith("comment ", StringComparison.OrdinalIgnoreCase))
                {
                    string c = line.Substring(8).Trim().ToLowerInvariant();
                    if (c == "antialiased" || c == "antialiased 1" || c == "antialiased true" ||
                        c == "antialias" || c == "antialias 1" || c == "antialias true")
                    {
                        antialiased = true;
                    }
                    continue;
                }
                if (line.StartsWith("element ", StringComparison.Ordinal))
                {
                    string[] parts = line.Split((char[])null, StringSplitOptions.RemoveEmptyEntries);
                    if (parts.Length >= 3 && parts[1] == "vertex")
                    {
                        inVertex = true;
                        count = int.Parse(parts[2], CultureInfo.InvariantCulture);
                    }
                    else
                    {
                        inVertex = false;
                    }
                    continue;
                }
                if (inVertex && line.StartsWith("property ", StringComparison.Ordinal))
                {
                    string[] parts = line.Split((char[])null, StringSplitOptions.RemoveEmptyEntries);
                    if (parts.Length != 3)
                        throw new InvalidDataException($"Unsupported PLY property line: {line}");
                    (int size, PlyPropKind kind) = MapType(parts[1]);
                    if (kind != PlyPropKind.F32) allFloat32 = false;
                    props.Add(new PlyProp(parts[2], kind, stride, size));
                    stride += size;
                }
            }

            if (!isLittleEndian) throw new InvalidDataException("Only binary_little_endian 1.0 PLY is supported.");
            if (count <= 0 || stride <= 0) throw new InvalidDataException("PLY vertex count or stride is invalid.");

            int dataStart = endIdx + markerLen;
            if ((long)dataStart + (long)stride * count > buffer.Length)
                throw new InvalidDataException("PLY vertex payload is truncated.");

            var byName = new Dictionary<string, PlyProp>(props.Count, StringComparer.Ordinal);
            var rest = new List<(int idx, PlyProp prop)>();
            foreach (var p in props)
            {
                byName[p.Name] = p;
                if (p.Name.StartsWith("f_rest_", StringComparison.Ordinal) &&
                    int.TryParse(p.Name.Substring(7), NumberStyles.None, CultureInfo.InvariantCulture, out int rIdx))
                {
                    rest.Add((rIdx, p));
                }
            }
            rest.Sort((a, b) => a.idx.CompareTo(b.idx));
            if (rest.Count != 0 && rest.Count != 9 && rest.Count != 24 && rest.Count != 45)
                throw new InvalidDataException($"Unsupported PLY f_rest count: {rest.Count}");
            for (int i = 0; i < rest.Count; i++)
            {
                if (rest[i].idx != i)
                    throw new InvalidDataException($"Missing PLY property f_rest_{i}");
            }

            PlyProp Need(string name)
            {
                if (!byName.TryGetValue(name, out var prop))
                    throw new InvalidDataException($"PLY missing required property '{name}'.");
                return prop;
            }

            var shProps = new PlyProp[rest.Count];
            for (int i = 0; i < rest.Count; i++) shProps[i] = rest[i].prop;

            return new PlyHeader
            {
                Count = count,
                DataStart = dataStart,
                Stride = stride,
                AllFloat32 = allFloat32,
                Antialiased = antialiased,
                ShCoeffs = rest.Count / 3,
                Xyz = new[] { Need("x"), Need("y"), Need("z") },
                Rot = new[] { Need("rot_0"), Need("rot_1"), Need("rot_2"), Need("rot_3") },
                Scale = new[] { Need("scale_0"), Need("scale_1"), Need("scale_2") },
                Dc = new[] { Need("f_dc_0"), Need("f_dc_1"), Need("f_dc_2") },
                Opacity = Need("opacity"),
                ShProps = shProps
            };
        }

        public static DecodedGaussianFrame Decode(ReadOnlySpan<byte> buffer, bool computeCalibration = true)
        {
            PlyHeader h = ParseHeader(buffer);
            int n = h.Count;
            int shCoeffs = h.ShCoeffs;
            var splats = new GaussianSplatGpu[n];
            float[] shData = shCoeffs > 0 ? new float[n * shCoeffs * 3] : Array.Empty<float>();

            PlyProp px = h.Xyz[0], py = h.Xyz[1], pz = h.Xyz[2];
            PlyProp pr0 = h.Rot[0], pr1 = h.Rot[1], pr2 = h.Rot[2], pr3 = h.Rot[3];
            PlyProp ps0 = h.Scale[0], ps1 = h.Scale[1], ps2 = h.Scale[2];
            PlyProp pc0 = h.Dc[0], pc1 = h.Dc[1], pc2 = h.Dc[2];
            PlyProp popa = h.Opacity;
            PlyProp[] shProps = h.ShProps;

            for (int i = 0; i < n; i++)
            {
                int row = h.DataStart + i * h.Stride;
                float x = ReadProp(buffer, row, px);
                float y = ReadProp(buffer, row, py);
                float z = ReadProp(buffer, row, pz);
                float q0 = ReadProp(buffer, row, pr0);
                float q1 = ReadProp(buffer, row, pr1);
                float q2 = ReadProp(buffer, row, pr2);
                float q3 = ReadProp(buffer, row, pr3);
                float sx = MathF.Exp(ReadProp(buffer, row, ps0));
                float sy = MathF.Exp(ReadProp(buffer, row, ps1));
                float sz = MathF.Exp(ReadProp(buffer, row, ps2));
                float r = 0.5f + MathUtil.ShC0 * ReadProp(buffer, row, pc0);
                float g = 0.5f + MathUtil.ShC0 * ReadProp(buffer, row, pc1);
                float b = 0.5f + MathUtil.ShC0 * ReadProp(buffer, row, pc2);
                float alpha = MathUtil.Sigmoid(ReadProp(buffer, row, popa));
                float qLen = MathF.Sqrt(q0 * q0 + q1 * q1 + q2 * q2 + q3 * q3);

                if (qLen <= 0f || !float.IsFinite(x + y + z + sx + sy + sz + r + g + b + alpha))
                {
                    splats[i] = new GaussianSplatGpu
                    {
                        PosOpacity = new Float4(0f, 0f, 0f, 0f),
                        Rotation = new Float4(1f, 0f, 0f, 0f)
                    };
                    continue;
                }

                float invQ = 1f / qLen;
                bool shOk = true;
                if (shCoeffs > 0)
                {
                    int shBase = i * shCoeffs * 3;
                    for (int k = 0; k < shCoeffs; k++)
                    {
                        float vr = ReadProp(buffer, row, shProps[k]);
                        float vg = ReadProp(buffer, row, shProps[shCoeffs + k]);
                        float vb = ReadProp(buffer, row, shProps[shCoeffs * 2 + k]);
                        if (!float.IsFinite(vr) || !float.IsFinite(vg) || !float.IsFinite(vb))
                        {
                            shOk = false;
                            break;
                        }
                        shData[shBase + k * 3] = vr;
                        shData[shBase + k * 3 + 1] = vg;
                        shData[shBase + k * 3 + 2] = vb;
                    }
                }

                splats[i] = new GaussianSplatGpu
                {
                    PosOpacity = new Float4(x, y, z, shOk ? alpha : 0f),
                    Rotation = new Float4(q0 * invQ, q1 * invQ, q2 * invQ, q3 * invQ),
                    ScalePad = new Float4(sx, sy, sz, i),
                    ColorFlags = new Float4(r, g, b, 0f)
                };
            }

            return new DecodedGaussianFrame
            {
                Count = n,
                ShCoeffs = shCoeffs,
                Antialiased = h.Antialiased,
                IsDynamicFtc = false,
                Splats = splats,
                ShData = shData,
                Calibration = computeCalibration ? ActorCalibration.EstimateFromSplats(splats) : null
            };
        }

        private static (int size, PlyPropKind kind) MapType(string t) => t switch
        {
            "float" or "float32" => (4, PlyPropKind.F32),
            "double" or "float64" => (8, PlyPropKind.F64),
            "uchar" or "uint8" => (1, PlyPropKind.U8),
            "char" or "int8" => (1, PlyPropKind.I8),
            "ushort" or "uint16" => (2, PlyPropKind.U16),
            "short" or "int16" => (2, PlyPropKind.I16),
            "uint" or "uint32" => (4, PlyPropKind.U32),
            "int" or "int32" => (4, PlyPropKind.I32),
            _ => throw new InvalidDataException($"Unsupported PLY property type: {t}")
        };

        private static float ReadProp(ReadOnlySpan<byte> buf, int row, PlyProp p)
        {
            int off = row + p.Offset;
            return p.Kind switch
            {
                PlyPropKind.F32 => BinaryPrimitives.ReadSingleLittleEndian(buf.Slice(off, 4)),
                PlyPropKind.F64 => (float)BinaryPrimitives.ReadDoubleLittleEndian(buf.Slice(off, 8)),
                PlyPropKind.U8 => buf[off],
                PlyPropKind.I8 => unchecked((sbyte)buf[off]),
                PlyPropKind.U16 => BinaryPrimitives.ReadUInt16LittleEndian(buf.Slice(off, 2)),
                PlyPropKind.I16 => BinaryPrimitives.ReadInt16LittleEndian(buf.Slice(off, 2)),
                PlyPropKind.U32 => BinaryPrimitives.ReadUInt32LittleEndian(buf.Slice(off, 4)),
                PlyPropKind.I32 => BinaryPrimitives.ReadInt32LittleEndian(buf.Slice(off, 4)),
                _ => 0f
            };
        }
    }
}

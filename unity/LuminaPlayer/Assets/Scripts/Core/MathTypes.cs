using System;
using System.Runtime.CompilerServices;
using System.Runtime.InteropServices;

namespace Lumina.Core
{
    [StructLayout(LayoutKind.Sequential)]
    public struct Float2
    {
        public float X;
        public float Y;

        public Float2(float x, float y) { X = x; Y = y; }
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct Float3
    {
        public float X;
        public float Y;
        public float Z;

        public Float3(float x, float y, float z) { X = x; Y = y; Z = z; }

        public float LengthSquared => X * X + Y * Y + Z * Z;
        public float Length => MathF.Sqrt(LengthSquared);

        public static Float3 operator +(Float3 a, Float3 b) => new Float3(a.X + b.X, a.Y + b.Y, a.Z + b.Z);
        public static Float3 operator -(Float3 a, Float3 b) => new Float3(a.X - b.X, a.Y - b.Y, a.Z - b.Z);
        public static Float3 operator *(Float3 a, float s) => new Float3(a.X * s, a.Y * s, a.Z * s);

        public static float Dot(Float3 a, Float3 b) => a.X * b.X + a.Y * b.Y + a.Z * b.Z;

        public static Float3 Cross(Float3 a, Float3 b) => new Float3(
            a.Y * b.Z - a.Z * b.Y,
            a.Z * b.X - a.X * b.Z,
            a.X * b.Y - a.Y * b.X);

        public Float3 Normalized()
        {
            float len = Length;
            return len > 1e-8f ? this * (1f / len) : new Float3(0f, 0f, 0f);
        }

        public bool IsFinite => float.IsFinite(X) && float.IsFinite(Y) && float.IsFinite(Z);
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct Float4
    {
        public float X;
        public float Y;
        public float Z;
        public float W;

        public Float4(float x, float y, float z, float w) { X = x; Y = y; Z = z; W = w; }
    }

    /// <summary>
    /// Column-major 4x4 matrix matching GLSL / Unity Matrix4x4 memory layout.
    /// m[col * 4 + row].
    /// </summary>
    public struct Mat4
    {
        public float M00, M10, M20, M30;
        public float M01, M11, M21, M31;
        public float M02, M12, M22, M32;
        public float M03, M13, M23, M33;

        public static Mat4 Identity => new Mat4
        {
            M00 = 1f, M11 = 1f, M22 = 1f, M33 = 1f
        };

        public Float3 MultiplyPoint(Float3 p)
        {
            return new Float3(
                M00 * p.X + M01 * p.Y + M02 * p.Z + M03,
                M10 * p.X + M11 * p.Y + M12 * p.Z + M13,
                M20 * p.X + M21 * p.Y + M22 * p.Z + M23);
        }

        public static Mat4 Multiply(Mat4 a, Mat4 b)
        {
            Mat4 r = default;
            r.M00 = a.M00 * b.M00 + a.M01 * b.M10 + a.M02 * b.M20 + a.M03 * b.M30;
            r.M10 = a.M10 * b.M00 + a.M11 * b.M10 + a.M12 * b.M20 + a.M13 * b.M30;
            r.M20 = a.M20 * b.M00 + a.M21 * b.M10 + a.M22 * b.M20 + a.M23 * b.M30;
            r.M30 = a.M30 * b.M00 + a.M31 * b.M10 + a.M32 * b.M20 + a.M33 * b.M30;

            r.M01 = a.M00 * b.M01 + a.M01 * b.M11 + a.M02 * b.M21 + a.M03 * b.M31;
            r.M11 = a.M10 * b.M01 + a.M11 * b.M11 + a.M12 * b.M21 + a.M13 * b.M31;
            r.M21 = a.M20 * b.M01 + a.M21 * b.M11 + a.M22 * b.M21 + a.M23 * b.M31;
            r.M31 = a.M30 * b.M01 + a.M31 * b.M11 + a.M32 * b.M21 + a.M33 * b.M31;

            r.M02 = a.M00 * b.M02 + a.M01 * b.M12 + a.M02 * b.M22 + a.M03 * b.M32;
            r.M12 = a.M10 * b.M02 + a.M11 * b.M12 + a.M12 * b.M22 + a.M13 * b.M32;
            r.M22 = a.M20 * b.M02 + a.M21 * b.M12 + a.M22 * b.M22 + a.M23 * b.M32;
            r.M32 = a.M30 * b.M02 + a.M31 * b.M12 + a.M32 * b.M22 + a.M33 * b.M32;

            r.M03 = a.M00 * b.M03 + a.M01 * b.M13 + a.M02 * b.M23 + a.M03 * b.M33;
            r.M13 = a.M10 * b.M03 + a.M11 * b.M13 + a.M12 * b.M23 + a.M13 * b.M33;
            r.M23 = a.M20 * b.M03 + a.M21 * b.M13 + a.M22 * b.M23 + a.M23 * b.M33;
            r.M33 = a.M30 * b.M03 + a.M31 * b.M13 + a.M32 * b.M23 + a.M33 * b.M33;
            return r;
        }
    }

    public static class MathUtil
    {
        public const float ShC0 = 0.28209479177387814f;
        public const float Sqrt2 = 1.4142135623730951f;
        public const float MinVisibleAlpha = 1f / 255f;

        private static readonly float[] HalfTable = BuildHalfTable();

        private static float[] BuildHalfTable()
        {
            var table = new float[65536];
            for (int i = 0; i < 65536; i++)
                table[i] = HalfToFloatSlow((ushort)i);
            return table;
        }

        [MethodImpl(MethodImplOptions.AggressiveInlining)]
        public static float ReadFloat32Le(ReadOnlySpan<byte> s)
            => BitConverter.Int32BitsToSingle(System.Buffers.Binary.BinaryPrimitives.ReadInt32LittleEndian(s));

        [MethodImpl(MethodImplOptions.AggressiveInlining)]
        public static double ReadFloat64Le(ReadOnlySpan<byte> s)
            => BitConverter.Int64BitsToDouble(System.Buffers.Binary.BinaryPrimitives.ReadInt64LittleEndian(s));

        [MethodImpl(MethodImplOptions.AggressiveInlining)]
        public static float HalfToFloat(ushort h) => HalfTable[h];

        private static float HalfToFloatSlow(ushort h)
        {
            int s = (h >> 15) & 1;
            int e = (h >> 10) & 31;
            int m = h & 1023;
            if (e == 0)
            {
                if (m == 0) return s == 1 ? -0f : 0f;
                float val = m * 5.960464477539063e-8f; // 2^-24
                return s == 1 ? -val : val;
            }
            if (e == 31)
                return m == 0 ? (s == 1 ? float.NegativeInfinity : float.PositiveInfinity) : float.NaN;
            int bits = (s << 31) | ((e + 112) << 23) | (m << 13);
            return BitConverter.Int32BitsToSingle(bits);
        }

        [MethodImpl(MethodImplOptions.AggressiveInlining)]
        public static float Sigmoid(float x)
        {
            if (x >= 0f) return 1f / (1f + MathF.Exp(-x));
            float ex = MathF.Exp(x);
            return ex / (1f + ex);
        }

        [MethodImpl(MethodImplOptions.AggressiveInlining)]
        public static float Clamp(float v, float lo, float hi)
            => v < lo ? lo : (v > hi ? hi : v);

        [MethodImpl(MethodImplOptions.AggressiveInlining)]
        public static double Clamp(double v, double lo, double hi)
            => v < lo ? lo : (v > hi ? hi : v);

        [MethodImpl(MethodImplOptions.AggressiveInlining)]
        public static float SmoothStep(float x)
        {
            float k = Clamp(x, 0f, 1f);
            return k * k * (3f - 2f * k);
        }

        /// <summary>
        /// Maps a right-handed StageRoot point (Y-up, +Z toward viewer) to Unity left-handed space (+Z away from viewer).
        /// </summary>
        [MethodImpl(MethodImplOptions.AggressiveInlining)]
        public static Float3 StageRhToUnityLh(Float3 rh) => new Float3(rh.X, rh.Y, -rh.Z);

        /// <summary>
        /// Maps right-handed Y-up yaw (radians) to Unity left-handed Euler Y (degrees).
        /// </summary>
        [MethodImpl(MethodImplOptions.AggressiveInlining)]
        public static float StageYawRhToUnityDegrees(float yawRad) => -yawRad * (180f / MathF.PI);
    }
}

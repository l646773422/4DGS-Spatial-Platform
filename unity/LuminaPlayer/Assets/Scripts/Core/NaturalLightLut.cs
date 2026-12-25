using System;

namespace Lumina.Core
{
    /// <summary>
    /// 1:1 pure C# port of ar/xr/objects/stage/natural-light.js atmospheric Rayleigh+Mie+Ozone
    /// scattering LUT (skyViewLUT) and snow-bake.js fillCrest() skyline helper.
    /// Zero UnityEngine dependency so it runs identically in tests and at runtime.
    /// </summary>
    public static class NaturalLightLut
    {
        public static readonly float[] SnowAltitudes = { -6f, -3f, -1f, 0.5f, 2f, 4.5f };
        public static readonly float[] SteppeAltitudes = { 28f };

        private const double R = 6371.0;
        private const double Top = R + 86.0;
        private static readonly double[] RayBeta = { 0.005802, 0.013558, 0.0331 };
        private static readonly double[] OzoneBeta = { 0.00065, 0.001881, 0.000085 };
        private const double MieG = 0.76;

        private static float[] _cachedSteppeLut;
        private static float[] _cachedSnowLut;

        public static float[] GetSteppeSkyLut()
        {
            return _cachedSteppeLut ?? (_cachedSteppeLut = ComputeSkyViewLut(SteppeAltitudes));
        }

        public static float[] GetSnowSkyLut()
        {
            return _cachedSnowLut ?? (_cachedSnowLut = ComputeSkyViewLut(SnowAltitudes));
        }

        public static float[] ComputeSkyViewLut(float[] altitudes)
        {
            int rows = 64 * altitudes.Length;
            var data = new float[128 * rows * 4];
            for (int y = 0; y < rows; y++)
            {
                ComputeSkyRow(data, y, altitudes[y >> 6]);
            }
            return data;
        }

        private static double Chord(double r, double b)
        {
            return Math.Sqrt(Math.Max(0.0, b * b + Top * Top - r * r)) - b;
        }

        private static double OzoneLayer(double h)
        {
            return Math.Max(0.0, 1.0 - Math.Abs(h - 25.0) / 15.0);
        }

        private static void ComputeSkyRow(float[] data, int row, float altitudeDeg)
        {
            double deg = Math.PI / 180.0;
            double sy = Math.Sin(altitudeDeg * deg);
            double sx = Math.Cos(altitudeDeg * deg);
            double tRow = (row % 64) / 63.0;
            double y = Math.Sin(tRow * tRow * Math.PI * 0.5);
            double horizontal = Math.Sqrt(Math.Max(0.0, 1.0 - y * y));
            double end = Chord(R, R * y);

            var sArr = new double[16];
            var rArr = new double[16];
            var drArr = new double[16];
            var dmArr = new double[16];
            var rrArr = new double[16];
            var mmArr = new double[16];
            var ooArr = new double[16];

            double vr = 0, vm = 0, vo = 0;
            for (int i = 0; i < 16; i++)
            {
                double f = (i + 0.5) / 16.0;
                double s = end * f * f;
                double ds = end * (2 * i + 1) / 256.0;
                double r = Math.Sqrt(R * R + s * (s + 2.0 * R * y));
                double h = r - R;
                double dr = Math.Exp(-h / 8.0) * ds;
                double dm = Math.Exp(-h / 1.2) * ds;
                double do3 = OzoneLayer(h) * ds;
                sArr[i] = s;
                rArr[i] = r;
                drArr[i] = dr;
                dmArr[i] = dm;
                rrArr[i] = vr + 0.5 * dr;
                mmArr[i] = vm + 0.5 * dm;
                ooArr[i] = vo + 0.5 * do3;
                vr += dr;
                vm += dm;
                vo += do3;
            }

            for (int x = 0; x < 128; x++)
            {
                double mu = horizontal * sx * Math.Cos(x * Math.PI / 127.0) + y * sy;
                double pr = 3.0 / (16.0 * Math.PI) * (1.0 + mu * mu);
                double pm = (1.0 - MieG * MieG) / (4.0 * Math.PI * Math.Pow(1.0 + MieG * MieG - 2.0 * MieG * mu, 1.5));
                int k = (row * 128 + x) * 4;
                double c0 = 0, c1 = 0, c2 = 0;

                for (int i = 0; i < 16; i++)
                {
                    double r = rArr[i], s = sArr[i], dr = drArr[i], dm = dmArr[i];
                    double b = R * sy + s * mu;
                    if (b < 0.0 && r * r - b * b < R * R) continue;
                    double distance = Chord(r, b);
                    double rr = rrArr[i], mm = mmArr[i], oo = ooArr[i];
                    for (int j = 0; j < 8; j++)
                    {
                        double fj = (j + 0.5) / 8.0;
                        double t = distance * fj * fj;
                        double dt = distance * (2 * j + 1) / 64.0;
                        double h = Math.Sqrt(r * r + t * (t + 2.0 * b)) - R;
                        rr += Math.Exp(-h / 8.0) * dt;
                        mm += Math.Exp(-h / 1.2) * dt;
                        oo += OzoneLayer(h) * dt;
                    }
                    double t0 = Math.Exp(-RayBeta[0] * rr - 0.00444 * mm - OzoneBeta[0] * oo);
                    double t1 = Math.Exp(-RayBeta[1] * rr - 0.00444 * mm - OzoneBeta[1] * oo);
                    double t2 = Math.Exp(-RayBeta[2] * rr - 0.00444 * mm - OzoneBeta[2] * oo);
                    c0 += t0 * (dr * RayBeta[0] * pr + dm * 0.003996 * pm) * 14.0;
                    c1 += t1 * (dr * RayBeta[1] * pr + dm * 0.003996 * pm) * 14.0;
                    c2 += t2 * (dr * RayBeta[2] * pr + dm * 0.003996 * pm) * 14.0;
                }

                data[k + 0] = (float)c0;
                data[k + 1] = (float)c1;
                data[k + 2] = (float)c2;
                data[k + 3] = 1f;
            }
        }

        /// <summary>1:1 port of snow-bake.js fillCrest() populating row 3 of the 2048x4 half-float skyline.</summary>
        public static void FillSnowfieldCrest(ushort[] ringsHalf)
        {
            if (ringsHalf == null || ringsHalf.Length < 8192) return;
            for (int i = 0; i < 2048; i++)
            {
                double a = ((i + 0.5) / 2048.0 - 0.5) * Math.PI * 2.0;
                double x = 2.49 * Math.Sin(a);
                double z = -2.49 * Math.Cos(a);
                double groove = Math.Abs(x - 0.1736 * z + 0.23 * Math.Sin(z * 2.0));
                double wedge = Smoothstep(2.25, 3.05, -z) * (1.0 - Smoothstep(1.78 - 0.11 * z, 2.75 - 0.21 * z, groove));
                double h = (0.048 + 0.019 * Math.Sin(a * 17.0) + 0.013 * Math.Cos(a * 11.0))
                         * (0.76 + 0.33 * Math.Sin(8.0 * a)) * (1.0 - wedge);
                ringsHalf[6144 + i] = FloatToHalf((float)h);
            }
        }

        public static ushort FloatToHalf(float val)
        {
            uint f = BitConverter.ToUInt32(BitConverter.GetBytes(val), 0);
            uint sign = (f >> 16) & 0x8000u;
            int exp = (int)((f >> 23) & 0xFFu) - 127 + 15;
            uint mant = f & 0x7FFFFFu;
            if (exp <= 0)
            {
                if (exp < -10) return (ushort)sign;
                mant = (mant | 0x800000u) >> (1 - exp);
                return (ushort)(sign | ((mant + 0x1000u) >> 13));
            }
            if (exp >= 31) return (ushort)(sign | 0x7C00u);
            return (ushort)(sign | ((uint)exp << 10) | ((mant + 0x1000u) >> 13));
        }

        private static double Smoothstep(double lo, double hi, double x)
        {
            double t = Math.Max(0.0, Math.Min(1.0, (x - lo) / (hi - lo)));
            return t * t * (3.0 - 2.0 * t);
        }
    }
}

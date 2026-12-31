using System;

namespace Lumina.Core
{
    /// <summary>
    /// Clean-Room MIT analytical 2nd-order (9-band) Spherical Harmonics irradiance builder
    /// for BRDF-Free TranSplat-style 4DGS actor relighting.
    /// Produces bit-consistent pre-convolved irradiance SH coefficients aligned 1:1 with the
    /// WebGL2 contract (Ramamoorthi A0=1, A1=2/3, A2=1/4 normalized to unit diffuse gain).
    /// Supports Web RH -> Unity LH Z-axis flip so relighting direction matches stage lighting 1:1.
    /// </summary>
    public static class SphericalHarmonicsBuilder
    {
        public const int BandCount = 9;
        public const float MinIrradianceFloor = 0.02f;
        public const float MinStudioIrradianceEps = 0.08f;

        /// <summary>
        /// Calibrated green-screen / white-box studio capture irradiance baseline (Linear, pre-convolved).
        /// In Web RH, front-facing normal is +Z (c[2] = +0.08); in Unity LH, front-facing normal is -Z (c[2] = -0.08).
        /// </summary>
        public static Float4[] CreateStudioBaseSH9(bool unityLeftHanded = true)
        {
            float zSign = unityLeftHanded ? -1f : 1f;
            var sh = new Float4[BandCount];
            sh[0] = new Float4(0.88f, 0.87f, 0.86f, 0f);
            sh[1] = new Float4(0.14f, 0.14f, 0.13f, 0f);
            sh[2] = new Float4(0.08f * zSign, 0.08f * zSign, 0.08f * zSign, 0f);
            sh[3] = new Float4(0.00f, 0.00f, 0.00f, 0f);
            sh[4] = new Float4(0.00f, 0.00f, 0.00f, 0f);
            sh[5] = new Float4(0.00f, 0.00f, 0.00f, 0f);
            sh[6] = new Float4(0.04f, 0.04f, 0.04f, 0f);
            sh[7] = new Float4(0.00f, 0.00f, 0.00f, 0f);
            sh[8] = new Float4(0.00f, 0.00f, 0.00f, 0f);
            return sh;
        }

        public static Float3 ConvertDirectionRhToUnityLh(Float3 dirRh)
        {
            var lh = new Float3(dirRh.X, dirRh.Y, -dirRh.Z);
            return lh.LengthSquared > 1e-8f ? lh.Normalized() : new Float3(0f, 1f, 0f);
        }

        /// <summary>
        /// Projects a directional sun/key light into 9-band pre-convolved diffuse irradiance SH.
        /// Exact analytical formula from blueprint section 3.1.
        /// </summary>
        public static void ProjectDirectionalSun(Float4[] sh, Float3 dir, Float3 sunColor)
        {
            if (sh == null || sh.Length < BandCount) return;
            Float3 d = dir.LengthSquared > 1e-8f ? dir.Normalized() : new Float3(0f, 1f, 0f);
            float dx = d.X;
            float dy = d.Y;
            float dz = d.Z;

            AddScaled(ref sh[0], sunColor, 0.25f);
            AddScaled(ref sh[1], sunColor, 0.50f * dy);
            AddScaled(ref sh[2], sunColor, 0.50f * dz);
            AddScaled(ref sh[3], sunColor, 0.50f * dx);
            AddScaled(ref sh[4], sunColor, 0.375f * dx * dy);
            AddScaled(ref sh[5], sunColor, 0.375f * dy * dz);
            AddScaled(ref sh[6], sunColor, 0.125f * (3.0f * dz * dz - 1.0f));
            AddScaled(ref sh[7], sunColor, 0.375f * dx * dz);
            AddScaled(ref sh[8], sunColor, 0.1875f * (dx * dx - dy * dy));
        }

        /// <summary>
        /// Projects sky-over-ground hemisphere fill into 9-band pre-convolved diffuse irradiance SH.
        /// Exact analytical formula from blueprint section 3.1.
        /// </summary>
        public static void ProjectHemisphere(Float4[] sh, Float3 skyColor, Float3 groundColor)
        {
            if (sh == null || sh.Length < BandCount) return;
            var sum = new Float3(skyColor.X + groundColor.X, skyColor.Y + groundColor.Y, skyColor.Z + groundColor.Z);
            var diff = new Float3(skyColor.X - groundColor.X, skyColor.Y - groundColor.Y, skyColor.Z - groundColor.Z);

            AddScaled(ref sh[0], sum, 0.50f);
            AddScaled(ref sh[1], diff, 0.3333f);
            AddScaled(ref sh[6], sum, 0.0625f);
        }

        /// <summary>
        /// Projects directional sun + sky/ground hemisphere + optional isotropic ambient fill.
        /// </summary>
        public static Float4[] BuildStageSH9(
            Float3 sunDirRh,
            Float3 sunColor,
            Float3 skyColor,
            Float3 groundColor,
            Float3 ambientFill,
            bool convertRhToUnityLh = true)
        {
            var sh = new Float4[BandCount];
            Float3 dir = convertRhToUnityLh ? ConvertDirectionRhToUnityLh(sunDirRh) : sunDirRh.Normalized();
            ProjectDirectionalSun(sh, dir, sunColor);
            ProjectHemisphere(sh, skyColor, groundColor);
            AddScaled(ref sh[0], ambientFill, 1.0f);
            return sh;
        }

        /// <summary>
        /// Builds stage 9-SH coefficients calibrated to a target L0 DC irradiance from the dual-end
        /// optical contract table (adds non-negative isotropic ambient fill to reach targetL0 cleanly).
        /// </summary>
        public static Float4[] BuildStageSH9Calibrated(
            Float3 sunDirRh,
            Float3 sunColor,
            Float3 skyColor,
            Float3 groundColor,
            Float3 targetL0,
            bool convertRhToUnityLh = true)
        {
            float baseR = 0.25f * sunColor.X + 0.50f * (skyColor.X + groundColor.X);
            float baseG = 0.25f * sunColor.Y + 0.50f * (skyColor.Y + groundColor.Y);
            float baseB = 0.25f * sunColor.Z + 0.50f * (skyColor.Z + groundColor.Z);
            var ambientFill = new Float3(
                Math.Max(0f, targetL0.X - baseR),
                Math.Max(0f, targetL0.Y - baseG),
                Math.Max(0f, targetL0.Z - baseB));
            return BuildStageSH9(sunDirRh, sunColor, skyColor, groundColor, ambientFill, convertRhToUnityLh);
        }

        /// <summary>
        /// Pure C# mirror of HLSL EvalSH9Irradiance(sh, n) for deterministic unit testing.
        /// </summary>
        public static Float3 EvalIrradiance(Float4[] sh, Float3 normal)
        {
            if (sh == null || sh.Length < BandCount) return new Float3(1f, 1f, 1f);
            Float3 n = normal.LengthSquared > 1e-8f ? normal.Normalized() : new Float3(0f, 1f, 0f);
            float nx = n.X;
            float ny = n.Y;
            float nz = n.Z;
            float b4 = nx * ny;
            float b5 = ny * nz;
            float b6 = 3.0f * nz * nz - 1.0f;
            float b7 = nx * nz;
            float b8 = nx * nx - ny * ny;

            float r = sh[0].X
                + sh[1].X * ny + sh[2].X * nz + sh[3].X * nx
                + sh[4].X * b4 + sh[5].X * b5 + sh[6].X * b6 + sh[7].X * b7 + sh[8].X * b8;
            float g = sh[0].Y
                + sh[1].Y * ny + sh[2].Y * nz + sh[3].Y * nx
                + sh[4].Y * b4 + sh[5].Y * b5 + sh[6].Y * b6 + sh[7].Y * b7 + sh[8].Y * b8;
            float b = sh[0].Z
                + sh[1].Z * ny + sh[2].Z * nz + sh[3].Z * nx
                + sh[4].Z * b4 + sh[5].Z * b5 + sh[6].Z * b6 + sh[7].Z * b7 + sh[8].Z * b8;

            return new Float3(
                Math.Max(MinIrradianceFloor, r),
                Math.Max(MinIrradianceFloor, g),
                Math.Max(MinIrradianceFloor, b));
        }

        /// <summary>
        /// Pure C# mirror of HLSL ApplyLuminaTranSplatSH9 soft-clamped irradiance transfer ratio.
        /// </summary>
        public static Float3 EvaluateRelightRatio(
            Float4[] targetSh,
            Float4[] studioSh,
            Float3 normal,
            float strength,
            float clampMin,
            float clampMax)
        {
            if (strength <= 1e-4f) return new Float3(1f, 1f, 1f);
            Float3 eTarget = EvalIrradiance(targetSh, normal);
            Float3 eStudio = EvalIrradiance(studioSh, normal);

            float sr = Math.Max(eStudio.X, MinStudioIrradianceEps);
            float sg = Math.Max(eStudio.Y, MinStudioIrradianceEps);
            float sb = Math.Max(eStudio.Z, MinStudioIrradianceEps);

            float rr = MathUtil.Clamp(eTarget.X / sr, clampMin, clampMax);
            float rg = MathUtil.Clamp(eTarget.Y / sg, clampMin, clampMax);
            float rb = MathUtil.Clamp(eTarget.Z / sb, clampMin, clampMax);

            float s = MathUtil.Clamp(strength, 0f, 1f);
            return new Float3(
                1f + (rr - 1f) * s,
                1f + (rg - 1f) * s,
                1f + (rb - 1f) * s);
        }

        private static void AddScaled(ref Float4 acc, Float3 c, float w)
        {
            acc = new Float4(acc.X + c.X * w, acc.Y + c.Y * w, acc.Z + c.Z * w, acc.W);
        }
    }
}

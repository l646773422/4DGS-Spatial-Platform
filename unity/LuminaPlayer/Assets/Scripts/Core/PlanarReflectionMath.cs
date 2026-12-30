using System;

namespace Lumina.Core
{
    /// <summary>
    /// Pure-C# geometric helpers for horizontal planar water reflection cameras
    /// and asymmetric VR stereo frustum coverage.
    /// </summary>
    public static class PlanarReflectionMath
    {
        /// <summary>
        /// Computes a proper right-handed (non-mirrored) camera pose reflected across horizontal plane y = waterPlaneY.
        /// For any point P on y = waterPlaneY, projecting P with this camera's standard projectionMatrix * worldToCameraMatrix
        /// lands on the exact same pixel as the reflected target above the water plane.
        /// Returns false when the viewer is at or below the water plane or vectors are degenerate.
        /// </summary>
        public static bool ComputeHorizontalPlaneMirrorPose(
            Float3 camPos,
            Float3 camFwd,
            Float3 camUp,
            float waterPlaneY,
            out Float3 reflPos,
            out Float3 reflFwd,
            out Float3 reflUp)
        {
            reflPos = default;
            reflFwd = default;
            reflUp = default;

            if (camPos.Y <= waterPlaneY + 0.02f)
                return false;

            Float3 rawFwd = new Float3(camFwd.X, -camFwd.Y, camFwd.Z);
            Float3 rawUp = new Float3(-camUp.X, camUp.Y, -camUp.Z);
            float fwdLen = rawFwd.Length;
            float upLen = rawUp.Length;
            if (fwdLen < 1e-4f || upLen < 1e-4f)
                return false;

            reflPos = new Float3(camPos.X, 2f * waterPlaneY - camPos.Y, camPos.Z);
            reflFwd = rawFwd * (1f / fwdLen);
            reflUp = rawUp * (1f / upLen);
            return true;
        }

        /// <summary>
        /// Computes a symmetric vertical FOV (degrees) and aspect ratio that encloses both left and right
        /// asymmetric OpenXR stereo projection matrices (m00, m02, m11, m12 in standard Unity projection layout).
        /// </summary>
        public static bool ComputeStereoCoveringFovAspect(
            float leftM00, float leftM02, float leftM11, float leftM12,
            float rightM00, float rightM02, float rightM11, float rightM12,
            out float fovDeg,
            out float aspect)
        {
            fovDeg = 90f;
            aspect = 1.2f;

            float absL00 = MathF.Abs(leftM00);
            float absL11 = MathF.Abs(leftM11);
            float absR00 = MathF.Abs(rightM00);
            float absR11 = MathF.Abs(rightM11);
            if (absL00 < 1e-4f || absL11 < 1e-4f || absR00 < 1e-4f || absR11 < 1e-4f)
                return false;

            float maxTanX = MathF.Max((1f + MathF.Abs(leftM02)) / absL00, (1f + MathF.Abs(rightM02)) / absR00);
            float maxTanY = MathF.Max((1f + MathF.Abs(leftM12)) / absL11, (1f + MathF.Abs(rightM12)) / absR11);

            // Add 6% safety margin for inter-ocular baseline and wave-normal UV perturbation
            maxTanX *= 1.06f;
            maxTanY *= 1.06f;

            float rawFov = 2f * MathF.Atan(maxTanY) * (180f / MathF.PI);
            fovDeg = MathUtil.Clamp(rawFov, 55f, 120f);
            float clampedTanY = MathF.Tan(fovDeg * 0.5f * (MathF.PI / 180f));
            aspect = MathUtil.Clamp(maxTanX / MathF.Max(clampedTanY, 1e-4f), 0.75f, 2.2f);
            return true;
        }
    }
}

using System;

namespace Lumina.Core
{
    public readonly struct SpatialCloudMotionParams
    {
        public readonly bool IsAnimatedCloud;
        public readonly float DriftSpeedU;
        public readonly float DriftSpeedV;
        public readonly float FlowStrength;
        public readonly float TimeScale;
        public readonly float FlowOffset;
        public readonly float FlowDirX;
        public readonly float FlowDirY;
        public readonly bool HasFlowMap;

        public SpatialCloudMotionParams(
            bool isAnimatedCloud,
            float driftSpeedU,
            float driftSpeedV,
            float flowStrength,
            float timeScale,
            float flowOffset,
            float flowDirX,
            float flowDirY,
            bool hasFlowMap)
        {
            IsAnimatedCloud = isAnimatedCloud;
            DriftSpeedU = driftSpeedU;
            DriftSpeedV = driftSpeedV;
            FlowStrength = flowStrength;
            TimeScale = timeScale;
            FlowOffset = flowOffset;
            FlowDirX = flowDirX;
            FlowDirY = flowDirY;
            HasFlowMap = hasFlowMap;
        }
    }

    /// <summary>
    /// Pure C# cloud motion parameter resolver & phase integrator aligned with SpatialSystemEnv.apk
    /// (YangShuo 48.shader_origin_mtlx.data, Xiata m_Flowmapyun_*, Seychelles SG_Flowmap_cloud).
    /// Produces calm, seamless multi-layer cloud drift & dual-phase flow distortion, softly slowed
    /// to 0.25x in ReducedMotion comfort mode.
    /// </summary>
    public static class SpatialCloudMotion
    {
        public const float DefaultDriftSpeedU = 0.018f;
        public const float DefaultDriftSpeedV = 0.002f;
        public const float DefaultFlowStrength = 0.05f;
        public const float DefaultTimeScale = 0.05f;
        public const float DefaultFlowOffset = 0.5f;
        public const float ReducedMotionSpeedScale = 0.25f;

        public static bool IsCloudMaterialName(string name)
        {
            if (string.IsNullOrWhiteSpace(name)) return false;
            string nl = name.ToLowerInvariant();
            return nl.Contains("yun") || nl.Contains("cloud");
        }

        public static SpatialCloudMotionParams Resolve(SpatialEnvMaterialMeta meta, string fallbackMatName, string nodeName)
        {
            bool explicitCloud = meta?.Cloud != null;
            bool nameCloud = IsCloudMaterialName(meta?.Name) || IsCloudMaterialName(fallbackMatName) || IsCloudMaterialName(nodeName);
            if (!explicitCloud && !nameCloud)
                return default;

            if (explicitCloud)
            {
                var c = meta.Cloud;
                float du = c.DriftSpeed != null && c.DriftSpeed.Length >= 1 ? c.DriftSpeed[0] : DefaultDriftSpeedU;
                float dv = c.DriftSpeed != null && c.DriftSpeed.Length >= 2 ? c.DriftSpeed[1] : DefaultDriftSpeedV;
                float fx = c.Flow != null && c.Flow.Length >= 1 ? c.Flow[0] : 2.0f;
                float fy = c.Flow != null && c.Flow.Length >= 2 ? c.Flow[1] : 1.0f;
                return new SpatialCloudMotionParams(
                    isAnimatedCloud: true,
                    driftSpeedU: du,
                    driftSpeedV: dv,
                    flowStrength: c.FlowStrength > 0f ? c.FlowStrength : DefaultFlowStrength,
                    timeScale: c.TimeScale > 0f ? c.TimeScale : DefaultTimeScale,
                    flowOffset: c.FlowOffset,
                    flowDirX: fx,
                    flowDirY: fy,
                    hasFlowMap: c.HasFlowMap);
            }

            return new SpatialCloudMotionParams(
                isAnimatedCloud: true,
                driftSpeedU: DefaultDriftSpeedU,
                driftSpeedV: DefaultDriftSpeedV,
                flowStrength: DefaultFlowStrength,
                timeScale: DefaultTimeScale,
                flowOffset: DefaultFlowOffset,
                flowDirX: 2.0f,
                flowDirY: 1.0f,
                hasFlowMap: false);
        }

        public static float ComputeEffectiveSpeedScale(bool reducedMotion) =>
            reducedMotion ? ReducedMotionSpeedScale : 1.0f;

        /// <summary>
        /// Computes normalized cloud drift phase in [0, +inf) at given clock time for shader uniforms and E2E telemetry.
        /// </summary>
        public static float ComputeCloudClock(double clockSec, bool reducedMotion)
        {
            if (double.IsNaN(clockSec) || double.IsInfinity(clockSec) || clockSec < 0.0) return 0f;
            return (float)(clockSec * ComputeEffectiveSpeedScale(reducedMotion));
        }

        public static (float uOffset, float vOffset) ComputeUvDrift(double clockSec, SpatialCloudMotionParams p, bool reducedMotion)
        {
            if (!p.IsAnimatedCloud) return (0f, 0f);
            float t = ComputeCloudClock(clockSec, reducedMotion);
            return (t * p.DriftSpeedU, t * p.DriftSpeedV);
        }

        /// <summary>
        /// Resolves natural per-stage / per-layer cloud opacity so alpine and karst clouds read as soft,
        /// translucent atmospheric mist rather than opaque white cutouts.
        /// In xiata-ancient-path, the central mountain ridge layer (m_Flowmapyun_2 / cloud_02) is softened
        /// heavily to eliminate the harsh white creased strip across the valley peaks.
        /// </summary>
        public static float ResolveCloudOpacity(string stageId, string matName, string nodeName)
        {
            string stg = (stageId ?? "").Trim().ToLowerInvariant();
            string mn = (matName ?? "").Trim().ToLowerInvariant();
            string nn = (nodeName ?? "").Trim().ToLowerInvariant();

            if (stg == "xiata-ancient-path")
            {
                if (mn.Contains("flowmapyun_2") || nn.Contains("cloud_02"))
                    return 0.16f;
                return 0.26f;
            }
            if (stg == "yangshuo-karst")
            {
                return 0.48f;
            }
            if (stg == "seychelles-beach")
            {
                return 0.52f;
            }
            return 0.50f;
        }

        /// <summary>
        /// Suppresses overlapping duplicate cloud cards that intersect at oblique angles and create
        /// diagonal white crease lines (specifically the second cloud_02 card on xiata-ancient-path's
        /// central mountain ridge).
        /// </summary>
        public static bool ShouldHideOverlappingCloudNode(string stageId, string nodeName, int sameNameIndex)
        {
            if (sameNameIndex < 1) return false;
            string stg = (stageId ?? "").Trim().ToLowerInvariant();
            string nn = (nodeName ?? "").Trim().ToLowerInvariant();
            if (stg == "xiata-ancient-path" && nn.Contains("cloud_02"))
                return true;
            return false;
        }
    }
}

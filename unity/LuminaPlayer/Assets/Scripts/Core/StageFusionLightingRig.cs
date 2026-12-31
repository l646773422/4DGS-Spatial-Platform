using System;
using System.Collections.Generic;

namespace Lumina.Core
{
    public enum ActorShadowTier
    {
        Off = 0,
        Eco = 1,
        Balanced = 2,
        High = 3
    }

    public enum ShadowVolumeEvolutionMode
    {
        Phase1DualChannelRg16F = 0,
        Phase2EsmVsmRgba16F = 1
    }

    public enum ShadowCasterRole
    {
        None = 0,
        PrimaryActor = 1,
        TransitionActor = 2,
        Prop = 3
    }

    /// <summary>
    /// Reserved Phase 2 relighting and volumetric shadow slots inside StageFusionLightingRig.
    /// Zero runtime cost in Phase 1; enables zero-refactor upgrade to MIT TranSplat 9-SH
    /// irradiance transfer, Fresnel rim lighting, bidirectional Mesh->3DGS shadow, and ESM/VSM.
    /// </summary>
    public sealed class Phase2RelightingReserve
    {
        public const int ShBandCount = 9;

        public Float4[] IrradianceSH9;
        public Float3 FresnelRimColor = new Float3(1f, 1f, 1f);
        public float FresnelRimPower = 3.0f;
        public float FresnelRimStrength;
        public bool BidirectionalMeshShadowEnabled;
        public float EsmExponent = 40.0f;

        public Phase2RelightingReserve()
        {
            IrradianceSH9 = CreateNeutralSH9();
        }

        public static Float4[] CreateNeutralSH9()
        {
            var sh = new Float4[ShBandCount];
            // L0 neutral DC irradiance = (1, 1, 1); L1/L2 = 0 (identity in Phase 1)
            sh[0] = new Float4(1f, 1f, 1f, 0f);
            return sh;
        }
    }

    /// <summary>
    /// Resolved runtime quality configuration for the 4DGS dynamic shadow engine.
    /// </summary>
    public readonly struct ActorShadowQualityProfile : IEquatable<ActorShadowQualityProfile>
    {
        public readonly ActorShadowTier Tier;
        public readonly int SunMapSize;
        public readonly int SunStride;
        public readonly int BlurLevels;
        public readonly bool UseRotatedVogel;
        public readonly bool EnableContactAo;
        public readonly int ContactAoSize;
        public readonly int ContactAoStride;
        public readonly bool CastProps;
        public readonly int PropStride;
        public readonly float MaxPropDistanceMeters;
        public readonly ShadowVolumeEvolutionMode VolumeMode;

        public bool IsEnabled => Tier != ActorShadowTier.Off && SunMapSize > 0 && SunStride > 0;

        public ActorShadowQualityProfile(
            ActorShadowTier tier,
            int sunMapSize,
            int sunStride,
            int blurLevels,
            bool useRotatedVogel,
            bool enableContactAo,
            int contactAoSize,
            int contactAoStride,
            bool castProps,
            int propStride,
            float maxPropDistanceMeters,
            ShadowVolumeEvolutionMode volumeMode = ShadowVolumeEvolutionMode.Phase1DualChannelRg16F)
        {
            Tier = tier;
            SunMapSize = sunMapSize;
            SunStride = sunStride;
            BlurLevels = blurLevels;
            UseRotatedVogel = useRotatedVogel;
            EnableContactAo = enableContactAo;
            ContactAoSize = contactAoSize;
            ContactAoStride = contactAoStride;
            CastProps = castProps;
            PropStride = propStride;
            MaxPropDistanceMeters = maxPropDistanceMeters;
            VolumeMode = volumeMode;
        }

        public static ActorShadowQualityProfile Off => new ActorShadowQualityProfile(
            ActorShadowTier.Off, 0, 0, 0, false, false, 0, 0, false, 0, 0f);

        /// <summary>
        /// Exact GPU RenderTexture footprint in bytes (0 B when disabled).
        /// Phase 1 Sun pyramid uses RG16F (4 B/px); Phase 2 ESM/VSM upgrades to RGBA16F (8 B/px).
        /// Layer B Contact AO uses R8_UNorm (1 B/px) + 1 half-res blur target.
        /// </summary>
        public long EstimateVramBytes()
        {
            if (!IsEnabled) return 0L;
            long bytesPerSunPx = VolumeMode == ShadowVolumeEvolutionMode.Phase2EsmVsmRgba16F ? 8L : 4L;
            long total = 0L;
            int s = SunMapSize;
            total += (long)s * s * bytesPerSunPx;
            for (int lvl = 1; lvl <= BlurLevels; lvl++)
            {
                s = Math.Max(16, s >> 1);
                total += (long)s * s * bytesPerSunPx;
            }
            if (EnableContactAo && ContactAoSize > 0)
            {
                long aoRaw = (long)ContactAoSize * ContactAoSize;
                int halfAo = Math.Max(16, ContactAoSize >> 1);
                long aoBlur = (long)halfAo * halfAo;
                total += aoRaw + aoBlur;
            }
            return total;
        }

        public bool Equals(ActorShadowQualityProfile other) =>
            Tier == other.Tier &&
            SunMapSize == other.SunMapSize &&
            SunStride == other.SunStride &&
            BlurLevels == other.BlurLevels &&
            UseRotatedVogel == other.UseRotatedVogel &&
            EnableContactAo == other.EnableContactAo &&
            ContactAoSize == other.ContactAoSize &&
            ContactAoStride == other.ContactAoStride &&
            CastProps == other.CastProps &&
            PropStride == other.PropStride &&
            VolumeMode == other.VolumeMode;

        public override bool Equals(object obj) => obj is ActorShadowQualityProfile o && Equals(o);
        public override int GetHashCode() => HashCode.Combine(Tier, SunMapSize, SunStride, BlurLevels, ContactAoSize, CastProps, VolumeMode);
    }

    /// <summary>
    /// Orthographic light-space projection basis and UV affine rows for Layer A (Sun) and Layer B (Nadir AO).
    /// Produces exact 1:1 UV alignment across D3D11, Vulkan, and OpenGL without matrix-convention ambiguity.
    /// </summary>
    public readonly struct ShadowProjectionFrame
    {
        public readonly Float3 SunDirUnity;
        public readonly Float3 BasisX;
        public readonly Float3 BasisY;
        public readonly Float3 Origin;
        public readonly float SpanX;
        public readonly float SpanY;
        public readonly Float4 SunProjU; // u = dot(worldPos, SunProjU.xyz) + SunProjU.w
        public readonly Float4 SunProjV; // v = dot(worldPos, SunProjV.xyz) + SunProjV.w
        public readonly Float4 NadirBounds; // (centerX, centerZ, invDiameter, hasContactAo)
        public readonly Float4 SunFadeParams; // (anchorX, anchorZ, invMaxFadeDist, actorHeight)
        public readonly float GroundY;

        public ShadowProjectionFrame(
            Float3 sunDirUnity,
            Float3 basisX,
            Float3 basisY,
            Float3 origin,
            float spanX,
            float spanY,
            Float4 sunProjU,
            Float4 sunProjV,
            Float4 nadirBounds,
            Float4 sunFadeParams,
            float groundY)
        {
            SunDirUnity = sunDirUnity;
            BasisX = basisX;
            BasisY = basisY;
            Origin = origin;
            SpanX = spanX;
            SpanY = spanY;
            SunProjU = sunProjU;
            SunProjV = sunProjV;
            NadirBounds = nadirBounds;
            SunFadeParams = sunFadeParams;
            GroundY = groundY;
        }

        public Float2 ProjectWorldToSunUv(Float3 worldPos)
        {
            float u = worldPos.X * SunProjU.X + worldPos.Y * SunProjU.Y + worldPos.Z * SunProjU.Z + SunProjU.W;
            float v = worldPos.X * SunProjV.X + worldPos.Y * SunProjV.Y + worldPos.Z * SunProjV.Z + SunProjV.W;
            return new Float2(u, v);
        }

        public Float2 ProjectWorldToNadirUv(Float3 worldPos)
        {
            float u = (worldPos.X - NadirBounds.X) * NadirBounds.Z + 0.5f;
            float v = (worldPos.Z - NadirBounds.Y) * NadirBounds.Z + 0.5f;
            return new Float2(u, v);
        }
    }

    /// <summary>
    /// Unified single-source-of-truth lighting, shadow, ground bounce, and Phase 2 relighting rig
    /// for every LUMINA flagship stage and MR passthrough mode.
    /// </summary>
    public sealed class StageFusionLightingRig
    {
        public string StageId = "";
        public Float3 SunDirRh = new Float3(0.35f, 0.85f, 0.38f);
        public float MinProjectionElevationDeg;
        public Float3 ShadowAmbientTint = new Float3(0.38f, 0.44f, 0.50f);
        public float MaxCastOpacity = 0.62f;
        public float ContactAoOpacity = 0.55f;
        public float PenumbraScale = 1.15f;
        public float WaterCutoffY = -100.0f;
        public float BlackLevelLift = 0.002f;
        public Float3 GroundBounceColor = new Float3(0.36f, 0.34f, 0.30f);
        public float GroundBounceStrength = 0.12f;
        public float SunBoxHalfWidth = 2.25f;
        public float SunBoxBackExtent = 2.15f;
        public float SunBoxForwardExtent = 2.65f;
        public float SunBoxMaxFadeDist = 3.2f;
        public float NadirHalfExtent = 1.65f;
        public bool UseTransparentCatcher;
        public float CatcherMaxAlpha = 0.48f;
        public Phase2RelightingReserve Phase2 = new Phase2RelightingReserve();

        public Float3 ResolveSunDirUnity() =>
            StageFusionLightingRigRegistry.ConvertSunDirRhToUnityLh(SunDirRh, MinProjectionElevationDeg);
    }

    /// <summary>
    /// Pure C# registry and math library for Wave 4.5 4DGS dynamic soft shadow + Ground Bounce fusion.
    /// Authoritative across all 8 flagship stages + MR passthrough + extra stages.
    /// </summary>
    public static class StageFusionLightingRigRegistry
    {
        public const string MrPassthroughRigId = "mr-passthrough";
        public const float DefaultShadowTransitionSec = 0.25f;
        public const float ShadowSkipWeightThreshold = 0.001f;

        private static readonly Dictionary<string, StageFusionLightingRig> Rigs = BuildRegistry();

        private static Dictionary<string, StageFusionLightingRig> BuildRegistry()
        {
            return new Dictionary<string, StageFusionLightingRig>(StringComparer.OrdinalIgnoreCase)
            {
                // 1. Yangshuo Karst (53 deg, ~1.22m cast, cool cyan-grey karst sky, warm red-earth bounce, river cutoff)
                ["yangshuo-karst"] = new StageFusionLightingRig
                {
                    StageId = "yangshuo-karst",
                    SunDirRh = new Float3(0.42f, 0.80f, 0.42f),
                    ShadowAmbientTint = new Float3(0.26f, 0.34f, 0.40f),
                    MaxCastOpacity = 0.74f,
                    ContactAoOpacity = 0.65f,
                    PenumbraScale = 1.15f,
                    WaterCutoffY = -0.35f,
                    BlackLevelLift = 0.0015f,
                    GroundBounceColor = new Float3(0.42f, 0.31f, 0.22f),
                    GroundBounceStrength = 0.14f,
                    SunBoxHalfWidth = 2.35f,
                    SunBoxBackExtent = 2.0f,
                    SunBoxForwardExtent = 2.8f,
                    SunBoxMaxFadeDist = 3.2f
                },
                // 2. Xiata Ancient Path (57 deg, high-altitude crisp sunlight, cool alpine azure shadow, meadow green bounce)
                ["xiata-ancient-path"] = new StageFusionLightingRig
                {
                    StageId = "xiata-ancient-path",
                    SunDirRh = new Float3(0.42f, 0.84f, 0.34f),
                    ShadowAmbientTint = new Float3(0.28f, 0.38f, 0.50f),
                    MaxCastOpacity = 0.72f,
                    ContactAoOpacity = 0.60f,
                    PenumbraScale = 0.95f,
                    WaterCutoffY = -100f,
                    BlackLevelLift = 0.0015f,
                    GroundBounceColor = new Float3(0.34f, 0.42f, 0.24f),
                    GroundBounceStrength = 0.15f,
                    SunBoxHalfWidth = 2.25f,
                    SunBoxBackExtent = 1.9f,
                    SunBoxForwardExtent = 2.6f,
                    SunBoxMaxFadeDist = 3.0f
                },
                // 3. Heidu Mountain (46 deg, dark volcanic basalt gravel -> strong litGuard + subtle black-level lift)
                ["heidu-mountain"] = new StageFusionLightingRig
                {
                    StageId = "heidu-mountain",
                    SunDirRh = new Float3(0.46f, 0.72f, 0.52f),
                    ShadowAmbientTint = new Float3(0.26f, 0.29f, 0.38f),
                    MaxCastOpacity = 0.70f,
                    ContactAoOpacity = 0.58f,
                    PenumbraScale = 1.00f,
                    WaterCutoffY = -100f,
                    BlackLevelLift = 0.003f,
                    GroundBounceColor = new Float3(0.22f, 0.21f, 0.23f),
                    GroundBounceStrength = 0.08f,
                    SunBoxHalfWidth = 2.35f,
                    SunBoxBackExtent = 2.0f,
                    SunBoxForwardExtent = 3.0f,
                    SunBoxMaxFadeDist = 3.4f
                },
                // 4. Coastal Retreat (60 deg, panoramic glass interior soft penumbra, carpet + round coffee table, ocean cutoff)
                ["coastal-retreat"] = new StageFusionLightingRig
                {
                    StageId = "coastal-retreat",
                    SunDirRh = new Float3(0.30f, 0.86f, 0.40f),
                    ShadowAmbientTint = new Float3(0.28f, 0.30f, 0.34f),
                    MaxCastOpacity = 0.58f,
                    ContactAoOpacity = 0.72f,
                    PenumbraScale = 1.50f,
                    WaterCutoffY = -0.35f,
                    BlackLevelLift = 0.0015f,
                    GroundBounceColor = new Float3(0.52f, 0.48f, 0.42f),
                    GroundBounceStrength = 0.18f,
                    SunBoxHalfWidth = 2.25f,
                    SunBoxBackExtent = 2.0f,
                    SunBoxForwardExtent = 2.5f,
                    SunBoxMaxFadeDist = 2.9f
                },
                // 5. Madagascar Island (38 deg sunset, long indigo-violet shadow, warm sunset red-sand bounce, lagoon cutoff)
                ["madagascar-island"] = new StageFusionLightingRig
                {
                    StageId = "madagascar-island",
                    SunDirRh = new Float3(0.52f, 0.58f, 0.54f),
                    ShadowAmbientTint = new Float3(0.36f, 0.34f, 0.46f),
                    MaxCastOpacity = 0.70f,
                    ContactAoOpacity = 0.52f,
                    PenumbraScale = 1.10f,
                    WaterCutoffY = -0.30f,
                    BlackLevelLift = 0.002f,
                    GroundBounceColor = new Float3(0.62f, 0.38f, 0.20f),
                    GroundBounceStrength = 0.20f,
                    SunBoxHalfWidth = 2.45f,
                    SunBoxBackExtent = 1.8f,
                    SunBoxForwardExtent = 3.5f,
                    SunBoxMaxFadeDist = 3.8f
                },
                // 6. Seychelles Beach (62 deg, bright coral sand, tropical cyan shadow aligned with palm flipbook, litGuard avoids double black)
                ["seychelles-beach"] = new StageFusionLightingRig
                {
                    StageId = "seychelles-beach",
                    SunDirRh = new Float3(0.36f, 0.88f, 0.30f),
                    ShadowAmbientTint = new Float3(0.30f, 0.42f, 0.54f),
                    MaxCastOpacity = 0.72f,
                    ContactAoOpacity = 0.58f,
                    PenumbraScale = 0.90f,
                    WaterCutoffY = -100f,
                    BlackLevelLift = 0.002f,
                    GroundBounceColor = new Float3(0.68f, 0.64f, 0.52f),
                    GroundBounceStrength = 0.24f,
                    SunBoxHalfWidth = 2.25f,
                    SunBoxBackExtent = 1.9f,
                    SunBoxForwardExtent = 2.5f,
                    SunBoxMaxFadeDist = 2.9f
                },
                // 7. Snowfield Sunrise (4.1 deg real sunrise -> clamped to 13 deg projection, elongated [-1.2, +6.0] box, cuts sunGold in SnowSurface)
                ["snowfield-sunrise"] = new StageFusionLightingRig
                {
                    StageId = "snowfield-sunrise",
                    SunDirRh = new Float3(-0.173f, 0.071f, -0.982f),
                    MinProjectionElevationDeg = 13.0f,
                    ShadowAmbientTint = new Float3(0.34f, 0.48f, 0.68f),
                    MaxCastOpacity = 0.85f,
                    ContactAoOpacity = 0.50f,
                    PenumbraScale = 1.05f,
                    WaterCutoffY = -100f,
                    BlackLevelLift = 0.001f,
                    GroundBounceColor = new Float3(0.42f, 0.56f, 0.78f),
                    GroundBounceStrength = 0.22f,
                    SunBoxHalfWidth = 2.35f,
                    SunBoxBackExtent = 1.2f,
                    SunBoxForwardExtent = 6.0f,
                    SunBoxMaxFadeDist = 5.6f
                },
                // 8. Basketball Arena (74 deg overhead multi-LED arena rig, ultra-soft penumbra, warm maple bounce)
                ["basketball-arena"] = new StageFusionLightingRig
                {
                    StageId = "basketball-arena",
                    SunDirRh = new Float3(0.16f, 0.96f, 0.22f),
                    ShadowAmbientTint = new Float3(0.28f, 0.27f, 0.26f),
                    MaxCastOpacity = 0.56f,
                    ContactAoOpacity = 0.72f,
                    PenumbraScale = 1.85f,
                    WaterCutoffY = -100f,
                    BlackLevelLift = 0.002f,
                    GroundBounceColor = new Float3(0.58f, 0.44f, 0.26f),
                    GroundBounceStrength = 0.18f,
                    SunBoxHalfWidth = 2.15f,
                    SunBoxBackExtent = 2.0f,
                    SunBoxForwardExtent = 2.2f,
                    SunBoxMaxFadeDist = 2.6f
                },
                // 9. MR Passthrough (67 deg neutral indoor ceiling, transparent shadow catcher with soft radial edge fade)
                [MrPassthroughRigId] = new StageFusionLightingRig
                {
                    StageId = MrPassthroughRigId,
                    SunDirRh = new Float3(0.22f, 0.92f, 0.32f),
                    ShadowAmbientTint = new Float3(0.02f, 0.025f, 0.035f),
                    MaxCastOpacity = 0.48f,
                    ContactAoOpacity = 0.55f,
                    PenumbraScale = 1.70f,
                    WaterCutoffY = -100f,
                    BlackLevelLift = 0.0f,
                    GroundBounceColor = new Float3(0.30f, 0.30f, 0.30f),
                    GroundBounceStrength = 0.06f,
                    SunBoxHalfWidth = 2.20f,
                    SunBoxBackExtent = 2.0f,
                    SunBoxForwardExtent = 2.4f,
                    SunBoxMaxFadeDist = 2.2f,
                    UseTransparentCatcher = true,
                    CatcherMaxAlpha = 0.48f
                },
                // Extra SpatialEnv & Stage 4A stages
                ["art-gallery"] = new StageFusionLightingRig
                {
                    StageId = "art-gallery",
                    SunDirRh = new Float3(0.22f, 0.90f, 0.36f),
                    ShadowAmbientTint = new Float3(0.45f, 0.46f, 0.50f),
                    MaxCastOpacity = 0.40f,
                    ContactAoOpacity = 0.55f,
                    PenumbraScale = 1.80f,
                    GroundBounceColor = new Float3(0.44f, 0.45f, 0.48f),
                    GroundBounceStrength = 0.12f
                },
                ["beachfront-cinema"] = new StageFusionLightingRig
                {
                    StageId = "beachfront-cinema",
                    SunDirRh = new Float3(0.44f, 0.72f, 0.52f),
                    ShadowAmbientTint = new Float3(0.36f, 0.38f, 0.48f),
                    MaxCastOpacity = 0.56f,
                    ContactAoOpacity = 0.52f,
                    PenumbraScale = 1.25f,
                    GroundBounceColor = new Float3(0.46f, 0.42f, 0.38f),
                    GroundBounceStrength = 0.14f
                },
                ["minimalist-black"] = new StageFusionLightingRig
                {
                    StageId = "minimalist-black",
                    SunDirRh = new Float3(0.18f, 0.94f, 0.28f),
                    ShadowAmbientTint = new Float3(0.38f, 0.40f, 0.44f),
                    MaxCastOpacity = 0.38f,
                    ContactAoOpacity = 0.50f,
                    PenumbraScale = 1.80f,
                    BlackLevelLift = 0.004f,
                    GroundBounceColor = new Float3(0.20f, 0.20f, 0.22f),
                    GroundBounceStrength = 0.06f
                },
                ["steppe-horizon"] = new StageFusionLightingRig
                {
                    StageId = "steppe-horizon",
                    SunDirRh = new Float3(-0.506f, 0.470f, -0.724f),
                    ShadowAmbientTint = new Float3(0.32f, 0.42f, 0.54f),
                    MaxCastOpacity = 0.68f,
                    ContactAoOpacity = 0.52f,
                    PenumbraScale = 1.05f,
                    GroundBounceColor = new Float3(0.32f, 0.44f, 0.20f),
                    GroundBounceStrength = 0.16f,
                    SunBoxHalfWidth = 2.40f,
                    SunBoxBackExtent = 1.8f,
                    SunBoxForwardExtent = 3.8f,
                    SunBoxMaxFadeDist = 4.0f
                },
                ["dunhuang-grotto"] = new StageFusionLightingRig
                {
                    StageId = "dunhuang-grotto",
                    SunDirRh = new Float3(0.130f, 0.530f, 0.838f),
                    ShadowAmbientTint = new Float3(0.42f, 0.34f, 0.28f),
                    MaxCastOpacity = 0.52f,
                    ContactAoOpacity = 0.58f,
                    PenumbraScale = 1.55f,
                    GroundBounceColor = new Float3(0.48f, 0.34f, 0.20f),
                    GroundBounceStrength = 0.16f
                },
                ["panorama-meadow"] = new StageFusionLightingRig
                {
                    StageId = "panorama-meadow",
                    SunDirRh = new Float3(0.28f, 0.16f, -0.95f),
                    MinProjectionElevationDeg = 16.0f,
                    ShadowAmbientTint = new Float3(0.38f, 0.36f, 0.46f),
                    MaxCastOpacity = 0.62f,
                    ContactAoOpacity = 0.50f,
                    PenumbraScale = 1.25f,
                    GroundBounceColor = new Float3(0.48f, 0.40f, 0.22f),
                    GroundBounceStrength = 0.16f,
                    SunBoxHalfWidth = 2.35f,
                    SunBoxBackExtent = 1.5f,
                    SunBoxForwardExtent = 4.5f,
                    SunBoxMaxFadeDist = 4.6f
                },
                ["sponza-courtyard"] = new StageFusionLightingRig
                {
                    StageId = "sponza-courtyard",
                    SunDirRh = new Float3(0.135f, 0.951f, 0.278f),
                    ShadowAmbientTint = new Float3(0.40f, 0.42f, 0.48f),
                    MaxCastOpacity = 0.56f,
                    ContactAoOpacity = 0.56f,
                    PenumbraScale = 1.25f,
                    GroundBounceColor = new Float3(0.48f, 0.44f, 0.38f),
                    GroundBounceStrength = 0.14f,
                    UseTransparentCatcher = true,
                    CatcherMaxAlpha = 0.46f
                },
                ["xiata-valley"] = new StageFusionLightingRig
                {
                    StageId = "xiata-valley",
                    SunDirRh = new Float3(-0.605f, 0.690f, -0.399f),
                    ShadowAmbientTint = new Float3(0.34f, 0.44f, 0.56f),
                    MaxCastOpacity = 0.65f,
                    ContactAoOpacity = 0.52f,
                    PenumbraScale = 1.00f,
                    GroundBounceColor = new Float3(0.36f, 0.44f, 0.26f),
                    GroundBounceStrength = 0.15f,
                    UseTransparentCatcher = true,
                    CatcherMaxAlpha = 0.48f
                },
                ["bistro-plaza"] = new StageFusionLightingRig
                {
                    StageId = "bistro-plaza",
                    SunDirRh = new Float3(0.36f, 0.80f, 0.46f),
                    ShadowAmbientTint = new Float3(0.38f, 0.42f, 0.50f),
                    MaxCastOpacity = 0.58f,
                    ContactAoOpacity = 0.54f,
                    PenumbraScale = 1.20f,
                    GroundBounceColor = new Float3(0.42f, 0.40f, 0.38f),
                    GroundBounceStrength = 0.12f
                }
            };
        }

        public static StageFusionLightingRig GetRig(string stageId, bool mrPassthroughMode = false)
        {
            if (mrPassthroughMode)
                return Rigs[MrPassthroughRigId];

            if (!string.IsNullOrWhiteSpace(stageId) && Rigs.TryGetValue(stageId.Trim(), out var rig))
                return rig;

            // Default theatrical fallback (uses transparent catcher on non-SpatialEnv legacy decks)
            return new StageFusionLightingRig
            {
                StageId = string.IsNullOrWhiteSpace(stageId) ? "default" : stageId,
                SunDirRh = new Float3(0.24f, 0.90f, 0.36f),
                ShadowAmbientTint = new Float3(0.34f, 0.38f, 0.46f),
                MaxCastOpacity = 0.50f,
                ContactAoOpacity = 0.55f,
                PenumbraScale = 1.55f,
                GroundBounceColor = new Float3(0.32f, 0.34f, 0.40f),
                GroundBounceStrength = 0.10f,
                UseTransparentCatcher = true,
                CatcherMaxAlpha = 0.44f
            };
        }

        public static bool HasDedicatedRig(string stageId) =>
            !string.IsNullOrWhiteSpace(stageId) && Rigs.ContainsKey(stageId.Trim());

        /// <summary>
        /// Converts Web RH sun direction (pointing from ground toward sun) into Unity LH space (z flipped),
        /// applying an optional minimum elevation clamp (e.g. Snowfield 4.1 deg -> 13 deg) while preserving azimuth.
        /// </summary>
        public static Float3 ConvertSunDirRhToUnityLh(Float3 sunDirRh, float minElevationDeg = 0f)
        {
            Float3 lh = new Float3(sunDirRh.X, sunDirRh.Y, -sunDirRh.Z).Normalized();
            if (lh.LengthSquared < 1e-6f)
                lh = new Float3(0.35f, 0.85f, -0.38f).Normalized();

            if (lh.Y < 0.05f)
                lh = new Float3(lh.X, 0.05f, lh.Z).Normalized();

            if (minElevationDeg > 0f)
            {
                float minRad = MathUtil.Clamp(minElevationDeg, 1f, 85f) * (MathF.PI / 180f);
                float minSin = MathF.Sin(minRad);
                if (lh.Y < minSin)
                {
                    float horizLen = MathF.Sqrt(lh.X * lh.X + lh.Z * lh.Z);
                    float targetCos = MathF.Cos(minRad);
                    if (horizLen > 1e-5f)
                    {
                        float scale = targetCos / horizLen;
                        lh = new Float3(lh.X * scale, minSin, lh.Z * scale).Normalized();
                    }
                    else
                    {
                        lh = new Float3(0f, minSin, -targetCos).Normalized();
                    }
                }
            }
            return lh;
        }

        /// <summary>
        /// Resolves the active shadow quality profile from the dual-layer switches:
        /// Layer 1: ActorFusion master toggle (Dock "融合·开/关") — when false, forces Off (0ms / 0B).
        /// Layer 2: DynamicShadowMode (QualitySettingsPanel "真实动态影 / 轻量 Eco / 关闭") — allows explicit Off/Eco override.
        /// </summary>
        public static ActorShadowQualityProfile ResolveQualityProfile(
            GraphicsQualitySettings settings,
            bool isMobileOrXr,
            ShadowVolumeEvolutionMode volumeMode = ShadowVolumeEvolutionMode.Phase1DualChannelRg16F)
        {
            settings = GraphicsQualityConfig.Normalize(settings);
            if (!settings.ActorFusion || settings.DynamicShadow == DynamicShadowMode.Off)
                return ActorShadowQualityProfile.Off;

            ActorShadowTier tier;
            if (settings.DynamicShadow == DynamicShadowMode.Eco)
            {
                tier = ActorShadowTier.Eco;
            }
            else
            {
                QualityPresetId matched = GraphicsQualityConfig.MatchPreset(settings);
                if (matched == QualityPresetId.Low)
                    tier = ActorShadowTier.Eco;
                else if (matched == QualityPresetId.High)
                    tier = ActorShadowTier.High;
                else if (matched == QualityPresetId.Balanced)
                    tier = ActorShadowTier.Balanced;
                else
                {
                    // Custom settings: infer tier from RenderScale / MSAA
                    if (settings.RenderScale <= 0.85f && settings.MsaaSamples <= 2)
                        tier = ActorShadowTier.Eco;
                    else if (settings.RenderScale >= 1.05f)
                        tier = ActorShadowTier.High;
                    else
                        tier = ActorShadowTier.Balanced;
                }
            }

            switch (tier)
            {
                case ActorShadowTier.Eco:
                    return new ActorShadowQualityProfile(
                        tier: ActorShadowTier.Eco,
                        sunMapSize: 192,
                        sunStride: 6,
                        blurLevels: 1,
                        useRotatedVogel: false,
                        enableContactAo: false,
                        contactAoSize: 0,
                        contactAoStride: 0,
                        castProps: false,
                        propStride: 0,
                        maxPropDistanceMeters: 0f,
                        volumeMode: volumeMode);

                case ActorShadowTier.High:
                    return new ActorShadowQualityProfile(
                        tier: ActorShadowTier.High,
                        sunMapSize: isMobileOrXr ? 384 : 512,
                        sunStride: 2,
                        blurLevels: 3,
                        useRotatedVogel: true,
                        enableContactAo: true,
                        contactAoSize: 192,
                        contactAoStride: 3,
                        castProps: true,
                        propStride: 5,
                        maxPropDistanceMeters: 2.5f,
                        volumeMode: volumeMode);

                default: // Balanced (PICO default)
                    return new ActorShadowQualityProfile(
                        tier: ActorShadowTier.Balanced,
                        sunMapSize: 256,
                        sunStride: 3,
                        blurLevels: 2,
                        useRotatedVogel: false,
                        enableContactAo: true,
                        contactAoSize: 128,
                        contactAoStride: 4,
                        castProps: false,
                        propStride: 0,
                        maxPropDistanceMeters: 0f,
                        volumeMode: volumeMode);
            }
        }

        /// <summary>
        /// Computes tight actor-following orthographic projection rows for Layer A (Sun) and Layer B (Nadir AO).
        /// Any point P_head = anchor + (0, H, 0) and its ground shadow P_hit = anchor + (H * cot(E)) * castFwd
        /// map to the exact same Sun UV (u, v).
        /// </summary>
        public static ShadowProjectionFrame ComputeProjectionFrame(
            Float3 actorAnchorUnity,
            float groundY,
            float actorHeightMeters,
            StageFusionLightingRig rig,
            bool contactAoEnabled)
        {
            rig ??= GetRig("default");
            float h = MathUtil.Clamp(actorHeightMeters, 0.25f, 3.0f);
            Float3 sunDir = rig.ResolveSunDirUnity(); // points toward sun, y > 0

            // Orthonormal basis: BasisZ = sunDir, BasisX = horizontal right, BasisY = tilted up along shadow travel axis
            Float3 worldUp = new Float3(0f, 1f, 0f);
            Float3 basisX = Float3.Cross(worldUp, sunDir);
            if (basisX.LengthSquared < 1e-6f)
                basisX = new Float3(1f, 0f, 0f);
            else
                basisX = basisX.Normalized();
            Float3 basisY = Float3.Cross(sunDir, basisX).Normalized();

            float sinE = MathUtil.Clamp(sunDir.Y, 0.10f, 1.0f);
            float cosE = MathF.Sqrt(Math.Max(0f, 1f - sinE * sinE));

            float halfW = Math.Max(1.5f, rig.SunBoxHalfWidth);
            float minX = -halfW;
            float maxX = halfW;

            float minY = -rig.SunBoxBackExtent * sinE - 0.30f;
            float maxY = Math.Max(rig.SunBoxForwardExtent * sinE, h * cosE * 1.20f) + 0.35f;

            // Ensure generous coverage even when sun is nearly overhead (basketball arena)
            if (maxY - minY < 3.2f)
            {
                float pad = (3.2f - (maxY - minY)) * 0.5f;
                minY -= pad;
                maxY += pad;
            }

            float spanX = Math.Max(0.5f, maxX - minX);
            float spanY = Math.Max(0.5f, maxY - minY);
            Float3 origin = new Float3(actorAnchorUnity.X, groundY, actorAnchorUnity.Z);

            float dotOriginX = Float3.Dot(origin, basisX);
            float dotOriginY = Float3.Dot(origin, basisY);

            var projU = new Float4(
                basisX.X / spanX,
                basisX.Y / spanX,
                basisX.Z / spanX,
                (-dotOriginX - minX) / spanX);

            var projV = new Float4(
                basisY.X / spanY,
                basisY.Y / spanY,
                basisY.Z / spanY,
                (-dotOriginY - minY) / spanY);

            float nadirHalf = Math.Max(1.0f, rig.NadirHalfExtent);
            var nadirBounds = new Float4(
                origin.X,
                origin.Z,
                1.0f / (2.0f * nadirHalf),
                contactAoEnabled ? 1.0f : 0.0f);

            float maxFade = Math.Max(1.2f, rig.SunBoxMaxFadeDist);
            var fadeParams = new Float4(origin.X, origin.Z, 1.0f / maxFade, h);

            return new ShadowProjectionFrame(
                sunDir, basisX, basisY, origin, spanX, spanY,
                projU, projV, nadirBounds, fadeParams, groundY);
        }

        /// <summary>
        /// Computes target stage shadow weight [0..1] for Palm Mode & airborne/miniature boundaries.
        /// Shrinks smoothly to 0 when actor scales to palm miniature (0.28m) or lifts to hand height (~1.1m),
        /// allowing the shadow RenderGraph pass to be skipped completely (0.00 ms) when weight <= 0.001.
        /// </summary>
        public static float ComputeTargetStageShadowWeight(
            float currentHeightMeters,
            float stageReferenceHeightMeters,
            float actorRootY,
            float groundY,
            bool palmModeActive,
            float actorOpacity = 1.0f)
        {
            if (palmModeActive || actorOpacity <= 0.005f) return 0f;

            float refH = Math.Max(0.25f, stageReferenceHeightMeters);
            float heightRatio = currentHeightMeters / refH;
            float hWeight = MathUtil.SmoothStep((heightRatio - 0.45f) / (0.95f - 0.45f));

            float yAboveGround = actorRootY - groundY;
            float yWeight = 1.0f - MathUtil.SmoothStep((yAboveGround - 0.40f) / (1.05f - 0.40f));

            float w = hWeight * yWeight * MathUtil.Clamp(actorOpacity, 0f, 1f);
            return w <= ShadowSkipWeightThreshold ? 0f : w;
        }

        /// <summary>
        /// Frame-rate independent smooth transition step (default 0.25s) for stageShadowWeight.
        /// Snaps cleanly to 0 when <= 0.001 so the offscreen shadow pass is completely skipped.
        /// </summary>
        public static float StepStageShadowWeight(
            float currentWeight,
            float targetWeight,
            float deltaTimeSec,
            float transitionSec = DefaultShadowTransitionSec)
        {
            targetWeight = MathUtil.Clamp(targetWeight, 0f, 1f);
            currentWeight = MathUtil.Clamp(currentWeight, 0f, 1f);
            if (deltaTimeSec <= 0f) return currentWeight;
            if (transitionSec <= 1e-4f) return targetWeight <= ShadowSkipWeightThreshold ? 0f : targetWeight;

            float maxDelta = deltaTimeSec / transitionSec;
            float diff = targetWeight - currentWeight;
            float next = MathF.Abs(diff) <= maxDelta ? targetWeight : currentWeight + MathF.Sign(diff) * maxDelta;
            if (next <= ShadowSkipWeightThreshold && targetWeight <= ShadowSkipWeightThreshold)
                return 0f;
            return MathUtil.Clamp(next, 0f, 1f);
        }

        /// <summary>
        /// Unified Palm Dancer <-> Wave 4.5 Dynamic Shadow weight solver.
        /// - StageIdle / ExitingAppear: smooth transition toward targetStageWeight.
        /// - EnteringVanish: smooth fade out synchronized with stardust vanish progress.
        /// - EnteringGap / EnteringAppear / PalmActive / ExitingVanish / ExitingGap:
        ///   immediate 0.0f so the offscreen shadow pass is skipped (0.00 ms / 0 B) with zero floor shadow.
        /// </summary>
        public static float StepPalmLinkedStageShadowWeight(
            float currentWeight,
            float targetStageWeight,
            PalmDancerPhase palmPhase,
            float palmPhaseProgress,
            float deltaTimeSec,
            float transitionSec = DefaultShadowTransitionSec)
        {
            switch (palmPhase)
            {
                case PalmDancerPhase.EnteringGap:
                case PalmDancerPhase.EnteringAppear:
                case PalmDancerPhase.PalmActive:
                case PalmDancerPhase.ExitingVanish:
                case PalmDancerPhase.ExitingGap:
                    return 0f;

                case PalmDancerPhase.EnteringVanish:
                {
                    float stepped = StepStageShadowWeight(currentWeight, 0f, deltaTimeSec, transitionSec);
                    float vanishCap = MathUtil.Clamp(1f - palmPhaseProgress, 0f, 1f);
                    float w = MathF.Min(stepped, vanishCap);
                    return w <= ShadowSkipWeightThreshold ? 0f : w;
                }

                default:
                    return StepStageShadowWeight(currentWeight, targetStageWeight, deltaTimeSec, transitionSec);
            }
        }

        /// <summary>
        /// Classifies whether a baked unlit stage material should enable the local _LUMINA_ACTOR_SHADOW
        /// shader keyword. Sky domes, distant mountains, clouds, water, and distant foliage return false
        /// so they incur literally ZERO extra shader cost.
        /// </summary>
        public static bool ShouldMaterialReceiveActorShadow(
            string stageId,
            string materialName,
            string nodeName,
            bool isSky,
            bool isWater,
            bool isFlipbook,
            bool isAnimatedCloud,
            bool isAdditive)
        {
            if (isSky || isWater || isFlipbook || isAnimatedCloud || isAdditive)
                return false;

            string mn = (materialName ?? "").ToLowerInvariant();
            string nn = (nodeName ?? "").ToLowerInvariant();
            string combined = mn + " " + nn;

            // Explicit exclusions: distant peaks, sky, clouds, water, glass, birds, bamboo rafts, arena ceiling/rig
            if (ContainsAny(combined,
                "sky", "yun", "cloud", "water", "shuimian", "fanshe",
                "yuanshan", "yuanjing", "shan_", "zuoshan", "youshan", "zhushan",
                "bird", "zhufa", "zhuyuwang", "fire", "glass", "boli",
                "truss", "roof", "led", "rig", "camera", "gallery", "basket", "net", "braid",
                "hores", "mianbaoshu", "yezishu", "zhibei", "zhuzi", "lvzhii", "fengshuye", "guibei",
                "bilu", "chaihuo", "guahua", "jiugui", "xishoutai", "huwaisan", "diaosu", "zhuangshi",
                "shuicao"))
            {
                return false;
            }

            string sid = (stageId ?? "").Trim().ToLowerInvariant();
            if (sid == "basketball-arena")
            {
                return ContainsAny(combined, "maple", "surround", "jade", "rims", "floor", "court");
            }

            // Ground, terrain, carpets, foreground rocks, and coastal terrace furniture (coffee table, sofas)
            return ContainsAny(combined,
                "ground", "groung", "dibiao", "dimian", "shitou", "rock",
                "ditan", "chaji", "shafa", "yuanhafa", "shadi", "canzuo", "baozhen", "louti", "kuangjia",
                "zacao", "beach", "taijie", "zuoyi", "tangyi", "rukou", "floor", "deck", "terrace",
                "picogallery", "jijian_wall", "cobble", "plaza", "pavement", "road");
        }

        /// <summary>
        /// Evaluates complementary dual-scan shadow clip weight for Wave 2 actor swap (fxMode 14 outgoing / 15 incoming).
        /// Matches GaussianSplatCommon.hlsl smoothstep(-0.028, 0.022, dist) without glow inflation so optical depth
        /// stays conserved across the scan line (vis_out + vis_in == 1.0).
        /// </summary>
        public static float EvaluateDualScanShadowVisibility(int fxMode, float normY, float fxProgress)
        {
            if (fxMode != 14 && fxMode != 15) return 1.0f;
            float t = MathUtil.Clamp(fxProgress, 0f, 1f);
            float scanY = -0.08f + (1.08f - (-0.08f)) * t;
            float dist = fxMode == 14 ? (normY - scanY) : (scanY - normY);
            // Symmetric smoothstep around 0 keeps vis(14) + vis(15) == 1.0 identically!
            return MathUtil.SmoothStep((dist - (-0.025f)) / 0.050f);
        }

        private static bool ContainsAny(string haystack, params string[] needles)
        {
            for (int i = 0; i < needles.Length; i++)
            {
                if (haystack.IndexOf(needles[i], StringComparison.Ordinal) >= 0)
                    return true;
            }
            return false;
        }
    }
}

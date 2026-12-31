using System;
using System.Collections.Generic;

namespace Lumina.Core
{
    public readonly struct StageAudienceSeatSpec
    {
        public readonly string StageId;
        public readonly Float3 DesktopEyePosUnity;
        public readonly Float3 DesktopFocusPosUnity;
        public readonly Float3 XrSeatFloorPosUnity;
        public readonly float XrDeviceFallbackEyeHeight;
        public readonly Float3 ViewingZoneCenterUnity;
        public readonly float ViewingZoneRadius;
        public readonly float ViewingZoneMaxZUnity;
        public readonly Float3 RealityConsoleDesktopPosUnity;
        public readonly Float3 RealityConsoleXrPosUnity;
        public readonly float GroundY;

        public StageAudienceSeatSpec(
            string stageId,
            Float3 desktopEyePosUnity,
            Float3 desktopFocusPosUnity,
            Float3 xrSeatFloorPosUnity,
            float xrDeviceFallbackEyeHeight,
            Float3 viewingZoneCenterUnity,
            float viewingZoneRadius,
            float viewingZoneMaxZUnity,
            Float3 realityConsoleDesktopPosUnity,
            Float3 realityConsoleXrPosUnity,
            float groundY)
        {
            StageId = stageId;
            DesktopEyePosUnity = desktopEyePosUnity;
            DesktopFocusPosUnity = desktopFocusPosUnity;
            XrSeatFloorPosUnity = xrSeatFloorPosUnity;
            XrDeviceFallbackEyeHeight = xrDeviceFallbackEyeHeight;
            ViewingZoneCenterUnity = viewingZoneCenterUnity;
            ViewingZoneRadius = viewingZoneRadius;
            ViewingZoneMaxZUnity = viewingZoneMaxZUnity;
            RealityConsoleDesktopPosUnity = realityConsoleDesktopPosUnity;
            RealityConsoleXrPosUnity = realityConsoleXrPosUnity;
            GroundY = groundY;
        }
    }

    public sealed class StageActorCastingPlan
    {
        public string StageId = "";
        public bool IsLatinSoloStage;
        public bool AllowActorSwap;
        public ShowActorSource PrimarySource;
        public List<ShowActorSource> SwapRoster = new List<ShowActorSource>();
        public float DefaultHeightMeters = 1.6f;
        public Float3 DefaultAnchorRh = new Float3(0f, 0f, 0f);
        public float ExtraYawDeg;
        public bool FilterIsolatedSplats;
    }

    /// <summary>
    /// Single authoritative Wave 3 casting registry mapping all LUMINA stages to the 3 official .gsseq actors:
    ///   - Tropical/Coastal stages (coastal-retreat, madagascar-island, seychelles-beach):
    ///       LatinSolo_550f_SH0_PCG_merge120k_clean_v4.gsseq (120k clean single-actor solo; actor swap disabled)
    ///   - All other stages (yangshuo-karst, xiata-ancient-path, heidu-mountain, snowfield-sunrise,
    ///     basketball-arena, and every Stage 4A / online stage):
    ///       DH_Solo_PCG_gold_SH0_v4.gsseq <-> DH_Solo_PCG_blue_SH0_v4.gsseq (bidirectional frame-synced swap)
    /// </summary>
    public static class StageActorCasting
    {
        public const string SourceKindBundleGsseq = "bundle-gsseq";

        public const string LatinSoloActorId = "latin-solo-merge120k-clean";
        public const string LatinSoloFileName = "LatinSolo_550f_SH0_PCG_merge120k_clean_v4.gsseq";
        public const string LatinSoloBundleRelPath = "ar/content/actors/LatinSolo_550f_SH0_PCG_merge120k_clean_v4.gsseq";

        public const string DunhuangGoldActorId = "dh-solo-gold";
        public const string DunhuangGoldFileName = "DH_Solo_PCG_gold_SH0_v4.gsseq";
        public const string DunhuangGoldBundleRelPath = "ar/content/actors/DH_Solo_PCG_gold_SH0_v4.gsseq";

        public const string DunhuangBlueActorId = "dh-solo-blue";
        public const string DunhuangBlueFileName = "DH_Solo_PCG_blue_SH0_v4.gsseq";
        public const string DunhuangBlueBundleRelPath = "ar/content/actors/DH_Solo_PCG_blue_SH0_v4.gsseq";

        public static readonly string[] AuthoritativeGsseqFileNames =
        {
            LatinSoloFileName,
            DunhuangGoldFileName,
            DunhuangBlueFileName
        };

        public static readonly string[] AuthoritativeGsseqBundleRelPaths =
        {
            LatinSoloBundleRelPath,
            DunhuangGoldBundleRelPath,
            DunhuangBlueBundleRelPath
        };

        private static readonly HashSet<string> LatinSoloStages = new HashSet<string>(StringComparer.OrdinalIgnoreCase)
        {
            "madagascar-island",
            "seychelles-beach",
            "coastal-retreat"
        };

        public static bool IsLatinSoloStage(string stageId)
        {
            if (string.IsNullOrWhiteSpace(stageId)) return false;
            return LatinSoloStages.Contains(stageId.Trim());
        }

        public static ShowActorSource CreateLatinSoloSource() => new ShowActorSource
        {
            Kind = SourceKindBundleGsseq,
            AssetId = LatinSoloActorId,
            MediaId = LatinSoloFileName
        };

        public static ShowActorSource CreateDunhuangGoldSource() => new ShowActorSource
        {
            Kind = SourceKindBundleGsseq,
            AssetId = DunhuangGoldActorId,
            MediaId = DunhuangGoldFileName
        };

        public static ShowActorSource CreateDunhuangBlueSource() => new ShowActorSource
        {
            Kind = SourceKindBundleGsseq,
            AssetId = DunhuangBlueActorId,
            MediaId = DunhuangBlueFileName
        };

        /// <summary>
        /// Stage-specific default actor anchor in Web RH coordinates (Unity LH negates Z).
        /// For coastal-retreat (measured directly from ar/content/stages/coastal-retreat/premiere/stage.glb):
        ///   - Main back sofa (m_hbbs_shafa_2): Unity X in [-2.653, +1.911], seat Y=+0.372, Z in [-3.372, -2.310]
        ///   - Round coffee table (m_hbbs_chaji_1): Unity X in [-0.767, +0.405] (ctr -0.181),
        ///     Y in [+0.008, +0.483] (tabletop 0.341, bowl rim 0.483), Z in [-0.931, +0.257] (ctr -0.337, r=0.596m)
        ///   - Carpet (m_hbbs_ditan_1): Unity Y=+0.008, Z in [-3.593, +1.430]
        ///   - Upper terrace deck (m_hbbs_kuangjia_1): Unity Y=-0.008, Z in [+1.430, +2.618] (drops to -0.277 at Z>2.618)
        /// Placing the dancer at Web RH (-0.18, -0.008, -1.50) -> Unity LH (-0.18, -0.008, +1.50) centers her on
        /// the coffee-table / ocean axis on the outer side of the coffee table:
        ///   - >= 0.57m worst-case clearance from coffee table outer edge (+0.257) across all 550 LatinSolo frames
        ///   - >= 0.57m safety margin inside upper terrace drop-off (+2.618) across all 550 frames
        ///   - Exact 4.20m Premiere viewing distance from the seated sofa audience at Unity (-0.18, 1.24, -2.70).
        /// </summary>
        public static Float3 ResolveDefaultAnchorRh(string stageId)
        {
            if (string.Equals(stageId?.Trim(), "coastal-retreat", StringComparison.OrdinalIgnoreCase))
            {
                return new Float3(-0.18f, -0.008f, -1.50f);
            }
            return new Float3(0f, 0f, 0f);
        }

        /// <summary>
        /// Stage-specific audience seating, XR floor origin, viewing zone, reality console layout, and nominal ground Y.
        /// Default stages use standard Premiere seat (0, 1.55, -4.2) looking at (0, 1.25, 0).
        /// coastal-retreat seats the audience centrally on the main back sofa (m_hbbs_shafa_2, seat Z in [-3.00, -2.31],
        /// backrest Z <= -3.00, cushion Y=+0.372) looking across the round coffee table toward the dancer on the outer terrace.
        /// </summary>
        public static StageAudienceSeatSpec ResolveAudienceSeat(string stageId)
        {
            string norm = stageId?.Trim() ?? "";
            if (string.Equals(norm, "coastal-retreat", StringComparison.OrdinalIgnoreCase))
            {
                return new StageAudienceSeatSpec(
                    stageId: "coastal-retreat",
                    desktopEyePosUnity: new Float3(-0.18f, 1.24f, -2.70f),
                    desktopFocusPosUnity: new Float3(-0.18f, 0.84f, 1.50f),
                    xrSeatFloorPosUnity: new Float3(-0.18f, 0.008f, -2.70f),
                    xrDeviceFallbackEyeHeight: 1.24f,
                    viewingZoneCenterUnity: new Float3(-0.18f, 0.008f, -2.70f),
                    viewingZoneRadius: 1.45f,
                    viewingZoneMaxZUnity: -1.10f,
                    realityConsoleDesktopPosUnity: new Float3(1.58f, 0.008f, 0.35f),
                    realityConsoleXrPosUnity: new Float3(0.36f, 0.008f, -2.18f),
                    groundY: -0.008f);
            }

            return new StageAudienceSeatSpec(
                stageId: string.IsNullOrEmpty(norm) ? "default" : norm,
                desktopEyePosUnity: new Float3(0f, 1.55f, -4.2f),
                desktopFocusPosUnity: new Float3(0f, 1.25f, 0f),
                xrSeatFloorPosUnity: new Float3(0f, 0f, -4.2f),
                xrDeviceFallbackEyeHeight: 1.55f,
                viewingZoneCenterUnity: new Float3(0f, 0f, -4.2f),
                viewingZoneRadius: 1.35f,
                viewingZoneMaxZUnity: -2.25f,
                realityConsoleDesktopPosUnity: new Float3(2.05f, 0f, -1.25f),
                realityConsoleXrPosUnity: new Float3(0.53f, 0f, -3.75f),
                groundY: 0f);
        }

        public static StageActorCastingPlan ResolveForStage(string stageId)
        {
            string normStage = string.IsNullOrWhiteSpace(stageId) ? LuminaBundleManifest.DefaultShowIdFallback : stageId.Trim();
            Float3 defaultAnchorRh = ResolveDefaultAnchorRh(normStage);
            if (IsLatinSoloStage(normStage))
            {
                var latin = CreateLatinSoloSource();
                return new StageActorCastingPlan
                {
                    StageId = normStage,
                    IsLatinSoloStage = true,
                    AllowActorSwap = false,
                    PrimarySource = latin,
                    SwapRoster = new List<ShowActorSource> { CreateLatinSoloSource() },
                    DefaultHeightMeters = 1.66f,
                    DefaultAnchorRh = defaultAnchorRh,
                    ExtraYawDeg = 0f,
                    FilterIsolatedSplats = false
                };
            }

            var gold = CreateDunhuangGoldSource();
            var blue = CreateDunhuangBlueSource();
            return new StageActorCastingPlan
            {
                StageId = normStage,
                IsLatinSoloStage = false,
                AllowActorSwap = true,
                PrimarySource = gold,
                SwapRoster = new List<ShowActorSource> { CreateDunhuangGoldSource(), blue },
                DefaultHeightMeters = 1.62f,
                DefaultAnchorRh = defaultAnchorRh,
                ExtraYawDeg = 0f,
                FilterIsolatedSplats = false
            };
        }

        public static string ResolveFileName(ShowActorSource src)
        {
            if (src == null) return DunhuangGoldFileName;
            string key = !string.IsNullOrWhiteSpace(src.MediaId) ? src.MediaId.Trim() : (src.AssetId ?? "").Trim();
            if (string.Equals(key, LatinSoloActorId, StringComparison.OrdinalIgnoreCase) ||
                string.Equals(key, LatinSoloFileName, StringComparison.OrdinalIgnoreCase) ||
                key.IndexOf("latin", StringComparison.OrdinalIgnoreCase) >= 0)
                return LatinSoloFileName;

            if (string.Equals(key, DunhuangBlueActorId, StringComparison.OrdinalIgnoreCase) ||
                string.Equals(key, DunhuangBlueFileName, StringComparison.OrdinalIgnoreCase) ||
                key.IndexOf("blue", StringComparison.OrdinalIgnoreCase) >= 0)
                return DunhuangBlueFileName;

            if (string.Equals(key, DunhuangGoldActorId, StringComparison.OrdinalIgnoreCase) ||
                string.Equals(key, DunhuangGoldFileName, StringComparison.OrdinalIgnoreCase) ||
                key.IndexOf("gold", StringComparison.OrdinalIgnoreCase) >= 0)
                return DunhuangGoldFileName;

            return key.EndsWith(".gsseq", StringComparison.OrdinalIgnoreCase) ? key : DunhuangGoldFileName;
        }

        public static string ResolveBundleRelPath(ShowActorSource src)
        {
            return "ar/content/actors/" + ResolveFileName(src);
        }

        public static string ResolveCanonicalActorId(ShowActorSource src)
        {
            if (src == null) return DunhuangGoldActorId;
            string file = ResolveFileName(src);
            if (string.Equals(file, LatinSoloFileName, StringComparison.OrdinalIgnoreCase)) return LatinSoloActorId;
            if (string.Equals(file, DunhuangBlueFileName, StringComparison.OrdinalIgnoreCase)) return DunhuangBlueActorId;
            if (string.Equals(file, DunhuangGoldFileName, StringComparison.OrdinalIgnoreCase)) return DunhuangGoldActorId;
            return !string.IsNullOrWhiteSpace(src.AssetId) ? src.AssetId : (src.MediaId ?? DunhuangGoldActorId);
        }

        public static float ResolveExtraYawDeg(ShowActorSource src)
        {
            return 0f;
        }

        public static string FormatDisplayName(ShowActorSource src)
        {
            if (src == null) return "";
            string id = !string.IsNullOrWhiteSpace(src.AssetId) ? src.AssetId : (src.MediaId ?? "");
            if (id.IndexOf("latin", StringComparison.OrdinalIgnoreCase) >= 0) return "拉丁舞 · Latin";
            if (id.IndexOf("blue", StringComparison.OrdinalIgnoreCase) >= 0) return "敦煌 · 蓝衣";
            if (id.IndexOf("gold", StringComparison.OrdinalIgnoreCase) >= 0) return "敦煌 · 金衣";
            if (string.Equals(id, "id01", StringComparison.OrdinalIgnoreCase)) return "主舞 · ID01";
            if (string.Equals(id, "menggu-dance", StringComparison.OrdinalIgnoreCase)) return "蒙古舞 · Menggu";
            return id;
        }

        /// <summary>
        /// Computes XZ horizontal centroid alignment offset (in Unity actor-local meters)
        /// so the incoming dancer stands directly aligned under the outgoing dancer at swap frame N,
        /// preventing horizontal discontinuity at the 50% dual-scan waist split.
        /// Feet Y stays untouched (grounded at Y=0 by each actor's frame-0 calibration).
        /// </summary>
        public static Float3 ComputeSwapHorizontalAlignmentOffset(
            DecodedGaussianFrame outgoingFrame,
            ActorCalibration outgoingCal,
            DecodedGaussianFrame incomingFrame,
            ActorCalibration incomingCal,
            float targetHeightMeters,
            float maxHorizontalShiftMeters = 1.25f)
        {
            if (outgoingFrame == null || incomingFrame == null ||
                outgoingFrame.Count <= 0 || incomingFrame.Count <= 0 ||
                outgoingCal == null || incomingCal == null)
            {
                return new Float3(0f, 0f, 0f);
            }

            Float3 outCenter = EstimateActorLocalMedianXZ(outgoingFrame, outgoingCal, targetHeightMeters);
            Float3 inCenter = EstimateActorLocalMedianXZ(incomingFrame, incomingCal, targetHeightMeters);
            float dx = outCenter.X - inCenter.X;
            float dz = outCenter.Z - inCenter.Z;
            float mag = MathF.Sqrt(dx * dx + dz * dz);
            if (!float.IsFinite(mag) || mag < 1e-4f) return new Float3(0f, 0f, 0f);
            if (mag > maxHorizontalShiftMeters)
            {
                float s = maxHorizontalShiftMeters / mag;
                dx *= s;
                dz *= s;
            }
            return new Float3(dx, 0f, dz);
        }

        private static Float3 EstimateActorLocalMedianXZ(DecodedGaussianFrame frame, ActorCalibration cal, float targetHeight)
        {
            Mat4 m = cal.BuildSourceToUnityActorMatrix(targetHeight);
            int count = frame.Count;
            int stride = Math.Max(1, (count + 2047) / 2048);
            var xs = new List<float>(Math.Min(count, 2048));
            var zs = new List<float>(Math.Min(count, 2048));
            var splats = frame.Splats;

            for (int i = 0; i < count; i += stride)
            {
                var p = splats[i].PosOpacity;
                if (p.W < 0.15f) continue;
                float lx = m.M00 * p.X + m.M01 * p.Y + m.M02 * p.Z + m.M03;
                float lz = m.M20 * p.X + m.M21 * p.Y + m.M22 * p.Z + m.M23;
                if (float.IsFinite(lx) && float.IsFinite(lz))
                {
                    xs.Add(lx);
                    zs.Add(lz);
                }
            }
            if (xs.Count == 0) return new Float3(0f, 0f, 0f);
            xs.Sort();
            zs.Sort();
            return new Float3(xs[xs.Count / 2], 0f, zs[zs.Count / 2]);
        }
    }
}

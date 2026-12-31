using System;
using System.Collections.Generic;

namespace Lumina.Core
{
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
        /// For coastal-retreat, the round coffee table (m_hbbs_chaji_1) spans Unity LH Z in [-0.931, +0.257]
        /// while the back sofa (m_hbbs_shafa_2) begins at Z = -2.310. Placing the dancer at RH (0, 0, +1.38)
        /// -> Unity LH (0, 0, -1.38) places her 45cm clear in front of the coffee table and 93cm clear of the sofa,
        /// eliminating lower-leg table clipping across all 550 dance frames.
        /// </summary>
        public static Float3 ResolveDefaultAnchorRh(string stageId)
        {
            if (string.Equals(stageId?.Trim(), "coastal-retreat", StringComparison.OrdinalIgnoreCase))
            {
                return new Float3(0f, 0f, 1.38f);
            }
            return new Float3(0f, 0f, 0f);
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

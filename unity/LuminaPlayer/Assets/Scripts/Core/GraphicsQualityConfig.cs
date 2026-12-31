using System;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;

namespace Lumina.Core
{
    public enum QualityPresetId
    {
        Low = 0,
        Balanced = 1,
        High = 2,
        Custom = 3
    }

    public enum FoveationTier
    {
        Low = 0,    // Gentle foveation (0.25), sharpest periphery (Balanced & High presets)
        Medium = 1, // Moderate foveation (0.40)
        High = 2    // Stronger foveation (0.65), extra PICO FPS headroom (Low preset)
    }

    public enum DynamicShadowMode
    {
        Off = 0,       // 关闭（0.00ms GPU / 0 B VRAM）
        Eco = 1,       // 轻量剪影（192^2 RG16F, stride=6, 1级模糊, 关独立AO）
        Realistic = 2  // 真实动态影（默认：随画质档位自动匹配 Eco/Balanced/High）
    }

    public enum ActorFusionMode
    {
        Off = 0,        // 关闭（0.00ms GPU / 0 B VRAM，原版基线）
        Phase1 = 1,     // 基础光影（Phase 1：动态软影 + Contact AO + 地面回弹）
        Phase1And2 = 2  // 全景融合（Phase 1+2：+ TranSplat 9-SH 重打光 + Fresnel 轮廓光 + 飘带软透射）
    }

    public struct GraphicsQualitySettings : IEquatable<GraphicsQualitySettings>
    {
        public float RenderScale;
        public int MsaaSamples; // 1 (Off), 2 (2x), 4 (4x)
        public FoveationTier Foveation;
        public bool WaterReflection;
        public ActorFusionMode FusionMode;
        public DynamicShadowMode DynamicShadow;
        public bool StageAtmosphere;
        public bool ReducedMotion;

        /// <summary>
        /// Legacy boolean projection backed directly by FusionMode (eliminates out-of-sync states).
        /// Setting false forces FusionMode=Off; setting true when Off promotes to Phase1And2.
        /// </summary>
        public bool ActorFusion
        {
            get => FusionMode != ActorFusionMode.Off;
            set
            {
                if (!value) FusionMode = ActorFusionMode.Off;
                else if (FusionMode == ActorFusionMode.Off) FusionMode = ActorFusionMode.Phase1And2;
            }
        }

        public bool Equals(GraphicsQualitySettings other)
        {
            return MathF.Abs(RenderScale - other.RenderScale) < 1e-4f &&
                   MsaaSamples == other.MsaaSamples &&
                   Foveation == other.Foveation &&
                   WaterReflection == other.WaterReflection &&
                   FusionMode == other.FusionMode &&
                   DynamicShadow == other.DynamicShadow &&
                   StageAtmosphere == other.StageAtmosphere &&
                   ReducedMotion == other.ReducedMotion;
        }

        public override bool Equals(object obj) => obj is GraphicsQualitySettings other && Equals(other);

        public override int GetHashCode()
        {
            unchecked
            {
                int hash = MathF.Round(RenderScale * 100f).GetHashCode();
                hash = (hash * 397) ^ MsaaSamples;
                hash = (hash * 397) ^ (int)Foveation;
                hash = (hash * 397) ^ (WaterReflection ? 1 : 0);
                hash = (hash * 397) ^ (int)FusionMode;
                hash = (hash * 397) ^ (int)DynamicShadow;
                hash = (hash * 397) ^ (StageAtmosphere ? 1 : 0);
                hash = (hash * 397) ^ (ReducedMotion ? 1 : 0);
                return hash;
            }
        }
    }

    /// <summary>
    /// Pure C# real-time graphics & comfort configuration aligned with Web Premiere xr-graphics.js.
    /// Supports 3 one-click presets (Low/Fluid, Balanced, High), per-option fine tuning,
    /// safe clamping/snapping, and JSON serialization for PlayerPrefs persistence.
    /// </summary>
    public static class GraphicsQualityConfig
    {
        public const string PlayerPrefsKey = "Lumina.GraphicsQuality.v2";

        public static readonly float[] RenderScaleSteps = { 0.75f, 0.85f, 1.00f, 1.10f };
        public static readonly int[] MsaaSteps = { 1, 2, 4 };

        public static GraphicsQualitySettings Default => GetPreset(QualityPresetId.Balanced);

        public static GraphicsQualitySettings GetPreset(QualityPresetId preset)
        {
            switch (preset)
            {
                case QualityPresetId.Low:
                    return new GraphicsQualitySettings
                    {
                        RenderScale = 0.85f,
                        MsaaSamples = 2,
                        Foveation = FoveationTier.High,
                        WaterReflection = false,
                        FusionMode = ActorFusionMode.Phase1And2, // Eco shadow + lightweight 9-SH relight, Rim OFF
                        DynamicShadow = DynamicShadowMode.Realistic, // Auto-resolves to Eco (192^2, stride=6) on Low
                        StageAtmosphere = false,
                        ReducedMotion = false
                    };

                case QualityPresetId.High:
                    return new GraphicsQualitySettings
                    {
                        RenderScale = 1.10f,
                        MsaaSamples = 4,
                        Foveation = FoveationTier.Low,
                        WaterReflection = true,
                        FusionMode = ActorFusionMode.Phase1And2,
                        DynamicShadow = DynamicShadowMode.Realistic,
                        StageAtmosphere = true,
                        ReducedMotion = false
                    };

                default: // Balanced
                    return new GraphicsQualitySettings
                    {
                        RenderScale = 1.00f,
                        MsaaSamples = 4,
                        Foveation = FoveationTier.Low,
                        WaterReflection = false,
                        FusionMode = ActorFusionMode.Phase1And2,
                        DynamicShadow = DynamicShadowMode.Realistic,
                        StageAtmosphere = true,
                        ReducedMotion = false
                    };
            }
        }

        public static GraphicsQualitySettings Normalize(GraphicsQualitySettings raw)
        {
            raw.RenderScale = SnapRenderScale(raw.RenderScale);
            raw.MsaaSamples = SnapMsaa(raw.MsaaSamples);
            if (!Enum.IsDefined(typeof(FoveationTier), raw.Foveation))
                raw.Foveation = FoveationTier.Low;
            if (!Enum.IsDefined(typeof(ActorFusionMode), raw.FusionMode))
                raw.FusionMode = ActorFusionMode.Phase1And2;
            if (!Enum.IsDefined(typeof(DynamicShadowMode), raw.DynamicShadow))
                raw.DynamicShadow = DynamicShadowMode.Realistic;
            return raw;
        }

        public static float SnapRenderScale(float value)
        {
            if (float.IsNaN(value) || float.IsInfinity(value)) return 1.00f;
            float best = RenderScaleSteps[0];
            float bestDiff = float.MaxValue;
            for (int i = 0; i < RenderScaleSteps.Length; i++)
            {
                float d = MathF.Abs(RenderScaleSteps[i] - value);
                if (d < bestDiff)
                {
                    bestDiff = d;
                    best = RenderScaleSteps[i];
                }
            }
            return best;
        }

        public static int SnapMsaa(int samples)
        {
            if (samples <= 1) return 1;
            if (samples <= 2) return 2;
            return 4;
        }

        public static float FoveationTierToLevel(FoveationTier tier)
        {
            return tier switch
            {
                FoveationTier.Low => 0.25f,
                FoveationTier.High => 0.65f,
                _ => 0.40f
            };
        }

        public static FoveationTier LevelToFoveationTier(float level)
        {
            if (level < 0.325f) return FoveationTier.Low;
            if (level > 0.525f) return FoveationTier.High;
            return FoveationTier.Medium;
        }

        public static string GetPresetDisplayName(QualityPresetId preset)
        {
            return preset switch
            {
                QualityPresetId.Low => "流畅",
                QualityPresetId.Balanced => "均衡",
                QualityPresetId.High => "高清",
                _ => "自定义"
            };
        }

        public static string GetPresetKey(QualityPresetId preset)
        {
            return preset switch
            {
                QualityPresetId.Low => "low",
                QualityPresetId.Balanced => "balanced",
                QualityPresetId.High => "high",
                _ => "custom"
            };
        }

        public static string GetFoveationDisplayName(FoveationTier tier)
        {
            return tier switch
            {
                FoveationTier.Low => "低",
                FoveationTier.High => "高",
                _ => "中"
            };
        }

        public static string GetFoveationKey(FoveationTier tier)
        {
            return tier switch
            {
                FoveationTier.Low => "low",
                FoveationTier.High => "high",
                _ => "medium"
            };
        }

        public static string GetDynamicShadowDisplayName(DynamicShadowMode mode)
        {
            return mode switch
            {
                DynamicShadowMode.Off => "关闭 (0ms)",
                DynamicShadowMode.Eco => "轻量剪影",
                _ => "真实动态影"
            };
        }

        public static string GetDynamicShadowKey(DynamicShadowMode mode)
        {
            return mode switch
            {
                DynamicShadowMode.Off => "off",
                DynamicShadowMode.Eco => "eco",
                _ => "realistic"
            };
        }

        public static string GetFusionModeDisplayName(ActorFusionMode mode)
        {
            return mode switch
            {
                ActorFusionMode.Off => "关闭 (0ms)",
                ActorFusionMode.Phase1 => "基础光影 (P1)",
                _ => "全景融合 (P1+2)"
            };
        }

        public static string GetFusionModeDockLabel(ActorFusionMode mode)
        {
            return mode switch
            {
                ActorFusionMode.Off => "融合·关",
                ActorFusionMode.Phase1 => "融合·影",
                _ => "融合·全"
            };
        }

        public static string GetFusionModeKey(ActorFusionMode mode)
        {
            return mode switch
            {
                ActorFusionMode.Off => "off",
                ActorFusionMode.Phase1 => "phase1",
                _ => "phase2"
            };
        }

        public static ActorFusionMode CycleFusionMode(ActorFusionMode current)
        {
            return current switch
            {
                ActorFusionMode.Phase1And2 => ActorFusionMode.Off,
                ActorFusionMode.Off => ActorFusionMode.Phase1,
                _ => ActorFusionMode.Phase1And2
            };
        }

        public static bool TryParseFusionMode(string raw, out ActorFusionMode mode)
        {
            mode = ActorFusionMode.Phase1And2;
            if (string.IsNullOrWhiteSpace(raw)) return false;
            switch (raw.Trim().ToLowerInvariant())
            {
                case "off":
                case "none":
                case "baseline":
                case "disabled":
                case "false":
                case "0":
                case "关闭":
                case "融合·关":
                    mode = ActorFusionMode.Off;
                    return true;
                case "phase1":
                case "p1":
                case "1":
                case "basic":
                case "shadow":
                case "基础光影":
                case "融合·影":
                    mode = ActorFusionMode.Phase1;
                    return true;
                case "phase2":
                case "phase1and2":
                case "phase1+2":
                case "p1+2":
                case "p1+p2":
                case "p2":
                case "2":
                case "full":
                case "all":
                case "on":
                case "true":
                case "全景融合":
                case "融合·全":
                    mode = ActorFusionMode.Phase1And2;
                    return true;
                default:
                    return false;
            }
        }

        public static bool TryParseDynamicShadow(string raw, out DynamicShadowMode mode)
        {
            mode = DynamicShadowMode.Realistic;
            if (string.IsNullOrWhiteSpace(raw)) return false;
            switch (raw.Trim().ToLowerInvariant())
            {
                case "off":
                case "none":
                case "disabled":
                case "false":
                case "0":
                case "关闭":
                    mode = DynamicShadowMode.Off;
                    return true;
                case "eco":
                case "light":
                case "low":
                case "轻量":
                case "轻量剪影":
                    mode = DynamicShadowMode.Eco;
                    return true;
                case "realistic":
                case "on":
                case "default":
                case "true":
                case "real":
                case "high":
                case "真实动态影":
                case "开启":
                    mode = DynamicShadowMode.Realistic;
                    return true;
                default:
                    return false;
            }
        }

        public static bool TryParsePreset(string raw, out QualityPresetId preset)
        {
            preset = QualityPresetId.Balanced;
            if (string.IsNullOrWhiteSpace(raw)) return false;
            switch (raw.Trim().ToLowerInvariant())
            {
                case "low":
                case "perf":
                case "fluid":
                case "流畅":
                    preset = QualityPresetId.Low;
                    return true;
                case "balanced":
                case "medium":
                case "default":
                case "均衡":
                    preset = QualityPresetId.Balanced;
                    return true;
                case "high":
                case "quality":
                case "ultra":
                case "高清":
                    preset = QualityPresetId.High;
                    return true;
                default:
                    return false;
            }
        }

        public static bool TryParseFoveation(string raw, out FoveationTier tier)
        {
            tier = FoveationTier.Medium;
            if (string.IsNullOrWhiteSpace(raw)) return false;
            switch (raw.Trim().ToLowerInvariant())
            {
                case "low":
                case "低":
                    tier = FoveationTier.Low;
                    return true;
                case "medium":
                case "med":
                case "mid":
                case "中":
                    tier = FoveationTier.Medium;
                    return true;
                case "high":
                case "高":
                    tier = FoveationTier.High;
                    return true;
                default:
                    return false;
            }
        }

        /// <summary>
        /// Matches settings against the 3 named presets (ignoring ReducedMotion comfort preference
        /// so turning on low-motion comfort doesn't unexpectedly clear the active graphics tier label).
        /// </summary>
        public static QualityPresetId MatchPreset(GraphicsQualitySettings settings)
        {
            settings = Normalize(settings);
            QualityPresetId[] presets = { QualityPresetId.Low, QualityPresetId.Balanced, QualityPresetId.High };
            for (int i = 0; i < presets.Length; i++)
            {
                var p = GetPreset(presets[i]);
                if (MathF.Abs(settings.RenderScale - p.RenderScale) < 1e-4f &&
                    settings.MsaaSamples == p.MsaaSamples &&
                    settings.Foveation == p.Foveation &&
                    settings.WaterReflection == p.WaterReflection &&
                    settings.FusionMode == p.FusionMode &&
                    settings.DynamicShadow == p.DynamicShadow &&
                    settings.StageAtmosphere == p.StageAtmosphere)
                {
                    return presets[i];
                }
            }
            return QualityPresetId.Custom;
        }

        public static string SerializeToJson(GraphicsQualitySettings settings)
        {
            settings = Normalize(settings);
            var obj = new JObject
            {
                ["renderScale"] = Math.Round(settings.RenderScale, 2),
                ["msaa"] = settings.MsaaSamples,
                ["foveation"] = GetFoveationKey(settings.Foveation),
                ["waterReflection"] = settings.WaterReflection,
                ["actorFusion"] = settings.ActorFusion,
                ["fusionMode"] = GetFusionModeKey(settings.FusionMode),
                ["dynamicShadow"] = GetDynamicShadowKey(settings.DynamicShadow),
                ["stageAtmosphere"] = settings.StageAtmosphere,
                ["reducedMotion"] = settings.ReducedMotion
            };
            return obj.ToString(Formatting.None);
        }

        public static GraphicsQualitySettings DeserializeFromJson(string json)
        {
            var cfg = Default;
            if (string.IsNullOrWhiteSpace(json)) return cfg;
            try
            {
                var obj = JObject.Parse(json);
                if (obj["renderScale"] != null) cfg.RenderScale = obj.Value<float>("renderScale");
                if (obj["msaa"] != null) cfg.MsaaSamples = obj.Value<int>("msaa");
                string fov = obj.Value<string>("foveation");
                if (TryParseFoveation(fov, out FoveationTier tier)) cfg.Foveation = tier;
                if (obj["waterReflection"] != null) cfg.WaterReflection = obj.Value<bool>("waterReflection");
                string fModeStr = obj.Value<string>("fusionMode");
                if (TryParseFusionMode(fModeStr, out ActorFusionMode parsedFusion))
                {
                    cfg.FusionMode = parsedFusion;
                }
                else if (obj["actorFusion"] != null)
                {
                    cfg.FusionMode = obj.Value<bool>("actorFusion")
                        ? ActorFusionMode.Phase1And2
                        : ActorFusionMode.Off;
                }
                string dynShadow = obj.Value<string>("dynamicShadow");
                if (TryParseDynamicShadow(dynShadow, out DynamicShadowMode dsMode)) cfg.DynamicShadow = dsMode;
                if (obj["stageAtmosphere"] != null) cfg.StageAtmosphere = obj.Value<bool>("stageAtmosphere");
                if (obj["reducedMotion"] != null) cfg.ReducedMotion = obj.Value<bool>("reducedMotion");
                return Normalize(cfg);
            }
            catch
            {
                return Default;
            }
        }
    }

    /// <summary>
    /// Pure C# OpenXR compositor & display policy shared by LuminaOpenXrHardwareFeature,
    /// PicoOpenXrBootstrap, and unit tests. Enforces NORMAL_SUPER_SAMPLING without sharpening,
    /// 72Hz stable refresh rate preference on PICO, and 0.10m camera near clip plane.
    /// </summary>
    public static class OpenXrCompositionPolicy
    {
        public const string ExtCompositionLayerSettings = "XR_FB_composition_layer_settings";
        public const uint XrTypeCompositionLayerSettingsFb = 1000204000u;

        // XrCompositionLayerSettingsFlagsFB bit definitions from Khronos openxr.h
        public const ulong NormalSuperSamplingBit = 1UL << 0;
        public const ulong QualitySuperSamplingBit = 1UL << 1;
        public const ulong NormalSharpeningBit = 1UL << 2;
        public const ulong QualitySharpeningBit = 1UL << 3;
        public const ulong ForbiddenSharpeningMask = NormalSharpeningBit | QualitySharpeningBit;

        public const float PreferredMobileRefreshRateHz = 72f;
        public const float MainCameraNearClipPlaneMeters = 0.10f;

        /// <summary>
        /// Returns XR_FB_composition_layer_settings flags for stereo projection layers.
        /// Sharpening bits are unconditionally masked out to prevent subpixel rock shimmering.
        /// </summary>
        public static ulong ResolveProjectionLayerSettingsFlags(bool extensionEnabled, bool enableSuperSampling = true)
        {
            if (!extensionEnabled || !enableSuperSampling) return 0UL;
            return NormalSuperSamplingBit & ~ForbiddenSharpeningMask;
        }

        public static float SelectPreferredRefreshRate(float[] supportedRates, float preferredHz = PreferredMobileRefreshRateHz)
        {
            if (supportedRates == null || supportedRates.Length == 0) return preferredHz;
            float chosen = supportedRates[0];
            float bestDiff = MathF.Abs(chosen - preferredHz);
            for (int i = 1; i < supportedRates.Length; i++)
            {
                float diff = MathF.Abs(supportedRates[i] - preferredHz);
                if (diff < bestDiff)
                {
                    bestDiff = diff;
                    chosen = supportedRates[i];
                }
            }
            return chosen;
        }
    }
}

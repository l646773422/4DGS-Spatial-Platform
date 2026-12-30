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
        Low = 0,    // Gentler foveation (0.35), sharpest periphery (High preset)
        Medium = 1, // Balanced foveation (0.65) (Balanced preset)
        High = 2    // Strong foveation (0.90), max PICO FPS headroom (Low preset)
    }

    public struct GraphicsQualitySettings : IEquatable<GraphicsQualitySettings>
    {
        public float RenderScale;
        public int MsaaSamples; // 1 (Off), 2 (2x), 4 (4x)
        public FoveationTier Foveation;
        public bool WaterReflection;
        public bool ActorFusion;
        public bool StageAtmosphere;
        public bool ReducedMotion;

        public bool Equals(GraphicsQualitySettings other)
        {
            return MathF.Abs(RenderScale - other.RenderScale) < 1e-4f &&
                   MsaaSamples == other.MsaaSamples &&
                   Foveation == other.Foveation &&
                   WaterReflection == other.WaterReflection &&
                   ActorFusion == other.ActorFusion &&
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
                hash = (hash * 397) ^ (ActorFusion ? 1 : 0);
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
        public const string PlayerPrefsKey = "Lumina.GraphicsQuality.v1";

        public static readonly float[] RenderScaleSteps = { 0.65f, 0.75f, 0.85f, 1.00f };
        public static readonly int[] MsaaSteps = { 1, 2, 4 };

        public static GraphicsQualitySettings Default => GetPreset(QualityPresetId.Balanced);

        public static GraphicsQualitySettings GetPreset(QualityPresetId preset)
        {
            switch (preset)
            {
                case QualityPresetId.Low:
                    return new GraphicsQualitySettings
                    {
                        RenderScale = 0.75f,
                        MsaaSamples = 1,
                        Foveation = FoveationTier.High,
                        WaterReflection = false,
                        ActorFusion = false,
                        StageAtmosphere = false,
                        ReducedMotion = false
                    };

                case QualityPresetId.High:
                    return new GraphicsQualitySettings
                    {
                        RenderScale = 1.00f,
                        MsaaSamples = 4,
                        Foveation = FoveationTier.Low,
                        WaterReflection = true,
                        ActorFusion = true,
                        StageAtmosphere = true,
                        ReducedMotion = false
                    };

                default: // Balanced
                    return new GraphicsQualitySettings
                    {
                        RenderScale = 0.85f,
                        MsaaSamples = 4,
                        Foveation = FoveationTier.Medium,
                        WaterReflection = false,
                        ActorFusion = true,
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
                raw.Foveation = FoveationTier.Medium;
            return raw;
        }

        public static float SnapRenderScale(float value)
        {
            if (float.IsNaN(value) || float.IsInfinity(value)) return 0.85f;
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
                FoveationTier.Low => 0.35f,
                FoveationTier.High => 0.90f,
                _ => 0.65f
            };
        }

        public static FoveationTier LevelToFoveationTier(float level)
        {
            if (level < 0.50f) return FoveationTier.Low;
            if (level > 0.78f) return FoveationTier.High;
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
                    settings.ActorFusion == p.ActorFusion &&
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
                if (obj["actorFusion"] != null) cfg.ActorFusion = obj.Value<bool>("actorFusion");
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
}

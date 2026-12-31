using System;
using System.Collections.Generic;
using System.Text;
using Newtonsoft.Json.Linq;

namespace Lumina.Core
{
    public readonly struct GrassBladeInstance
    {
        public readonly float RootX;   // Web RH X (same as Unity LH X)
        public readonly float RootY;   // Elevation Y
        public readonly float RootZ;   // Web RH Z (Unity LH = -RootZ)
        public readonly float Height;
        public readonly float Width;
        public readonly float YawRad;
        public readonly float Lean;
        public readonly float Hue;
        public readonly float Warm;
        public readonly float Phase;

        public GrassBladeInstance(float rootX, float rootY, float rootZ, float height, float width,
            float yawRad, float lean, float hue, float warm, float phase)
        {
            RootX = rootX;
            RootY = rootY;
            RootZ = rootZ;
            Height = height;
            Width = width;
            YawRad = yawRad;
            Lean = lean;
            Hue = hue;
            Warm = warm;
            Phase = phase;
        }
    }

    public readonly struct StageTransformLh
    {
        public readonly Float3 PositionUnity;
        public readonly Float4 RotationUnity; // (x, y, z, w)

        public StageTransformLh(Float3 pos, Float4 rot)
        {
            PositionUnity = pos;
            RotationUnity = rot;
        }
    }

    /// <summary>
    /// Pure C# stage registry, coordinate transforms, GLB material extras reader, and deterministic
    /// hybrid grass placement/wind/budget math for Stage 4A Web-to-Unity stage migrations:
    /// - basketball-arena (Z-up->Y-up leveling + court-yaw + Z framing offset)
    /// - sponza-courtyard (Dual-UV Cycles lightmap + albedoGain extras)
    /// - xiata-valley (4-layer PBR terrain + Dual-UV hero rocks + spruce foliage + alpine cubemap)
    /// - bistro-plaza (Unlit baked Parisian street plaza + sky dome)
    /// - panorama-meadow (grasslands-sunset cubemap bowl + 12k hybrid grass)
    /// - steppe-horizon (steppe-hybrid-grass 15.5k blade backport + relief height parity)
    /// </summary>
    public static class Stage4StageRegistry
    {
        public const int SteppeBaseBladeCount = 15500;
        public const int MeadowBaseBladeCount = 12000;
        public const float SteppeReliefScale = 0.12f;

        public static readonly string[] Stage4ANewStageIds =
        {
            "basketball-arena",
            "sponza-courtyard",
            "xiata-valley",
            "bistro-plaza",
            "panorama-meadow"
        };

        public static readonly string[] SteppeClutterNodeNames =
        {
            "Ovoo", "Larch", "Wind prayers", "Wind_prayers", "PrayerWheel",
            "WindHorse", "Bearing", "ShowSpindle", "Feather grass", "Feather_grass"
        };

        public static bool IsStage4ANewStage(string stageId)
        {
            if (string.IsNullOrWhiteSpace(stageId)) return false;
            for (int i = 0; i < Stage4ANewStageIds.Length; i++)
            {
                if (string.Equals(Stage4ANewStageIds[i], stageId, StringComparison.OrdinalIgnoreCase))
                    return true;
            }
            return false;
        }

        public static bool IsNaturalVenueStage(string stageId)
        {
            if (string.IsNullOrWhiteSpace(stageId)) return false;
            if (SpatialEnvStageRegistry.IsSpatialEnvStage(stageId)) return true;
            if (IsStage4ANewStage(stageId)) return true;
            return string.Equals(stageId, "snowfield-sunrise", StringComparison.OrdinalIgnoreCase)
                || string.Equals(stageId, "steppe-horizon", StringComparison.OrdinalIgnoreCase)
                || string.Equals(stageId, "dunhuang-grotto", StringComparison.OrdinalIgnoreCase)
                || string.Equals(stageId, "snow-sunrise-16k", StringComparison.OrdinalIgnoreCase);
        }

        public static bool UsesHybridGrass(string stageId) =>
            string.Equals(stageId, "panorama-meadow", StringComparison.OrdinalIgnoreCase) ||
            string.Equals(stageId, "steppe-horizon", StringComparison.OrdinalIgnoreCase);

        public static bool IsSteppeClutterMesh(string nodeName, string materialName)
        {
            string norm = (nodeName ?? "").Replace('_', ' ').Trim();
            for (int i = 0; i < SteppeClutterNodeNames.Length; i++)
            {
                if (string.Equals(nodeName, SteppeClutterNodeNames[i], StringComparison.OrdinalIgnoreCase) ||
                    string.Equals(norm, SteppeClutterNodeNames[i], StringComparison.OrdinalIgnoreCase))
                    return true;
            }
            if (!string.IsNullOrEmpty(materialName))
            {
                if (materialName.StartsWith("Grass", StringComparison.OrdinalIgnoreCase) ||
                    materialName.StartsWith("Stone", StringComparison.OrdinalIgnoreCase) ||
                    materialName.StartsWith("Timber", StringComparison.OrdinalIgnoreCase) ||
                    materialName.StartsWith("Cotton", StringComparison.OrdinalIgnoreCase) ||
                    materialName.StartsWith("BellMetal", StringComparison.OrdinalIgnoreCase) ||
                    materialName.StartsWith("Horse", StringComparison.OrdinalIgnoreCase))
                    return true;
            }
            return false;
        }

        /// <summary>
        /// Resolves known shared audio.sourceStageId values for Web stages that do not carry their own
        /// audio/ directory (matching each stage's show.json audio.sourceStageId so LAN show blueprints
        /// derived by show_blueprint.py never trigger 404 audio fetches).
        /// </summary>
        public static string ResolveDefaultAudioSourceStageId(string stageId)
        {
            if (string.IsNullOrWhiteSpace(stageId)) return "";
            switch (stageId.Trim().ToLowerInvariant())
            {
                case "sponza-courtyard":
                case "xiata-valley":
                case "bistro-plaza":
                case "panorama-meadow":
                case "yangshuo-karst":
                case "xiata-ancient-path":
                case "coastal-retreat":
                case "madagascar-island":
                case "seychelles-beach":
                case "beachfront-cinema":
                case "cinema-dome":
                case "cycles-alpine":
                case "splat-stage":
                case "royal-palace-3d":
                case "mirrored-hall-3d":
                    return "steppe-horizon";
                case "heidu-mountain":
                case "snow-sunrise-16k":
                    return "snowfield-sunrise";
                case "art-gallery":
                case "neon-arena":
                    return "prism-nova";
                case "basketball-arena":
                    return "dunhuang-grotto";
                case "minimalist-black":
                    return "celestial-pavilion";
                default:
                    return stageId.Trim();
            }
        }

        /// <summary>
        /// Resolves shared premiere/house.hdr source stage IDs for stages whose HDR was deduplicated
        /// in COS Step 2 (matching ar/content/stages/catalog.json).
        /// </summary>
        public static string ResolveDefaultHdrSourceStageId(string stageId)
        {
            if (string.IsNullOrWhiteSpace(stageId)) return "";
            switch (stageId.Trim().ToLowerInvariant())
            {
                case "basketball-arena":
                    return "dunhuang-grotto";
                case "sponza-courtyard":
                case "xiata-valley":
                    return "cycles-alpine";
                default:
                    return stageId.Trim();
            }
        }

        /// <summary>
        /// Exact Unity LH equivalent of ar/xr/objects/stage/basketball-arena.js:
        ///   LEVEL_POS = (0, 1.716786, 0)
        ///   LEVEL_QUAT = (0.747457, 0.000512, -0.000512, -0.664309).normalize()
        ///   FLOOR_ZERO = (0.064115, 0.037, -0.347778)
        ///   COURT_YAW = atan2(0.462495, 0.886622)
        ///   STAGE_Z_OFFSET = 2.2
        /// Converted from Web RH -> Unity LH via S = diag(1, 1, -1):
        ///   q_lh = (-qx, -qy, +qz, qw), pos_lh = (px, py, -pz)
        /// Applied on a parent pivot above glTFast's 180-deg Y-rotated stageInstance so every vertex lands at S * p'_rh.
        /// </summary>
        public static StageTransformLh ComputeBasketballArenaUnityTransform()
        {
            Float4 levelQ = NormalizeQuat(new Float4(0.747457f, 0.000512f, -0.000512f, -0.664309f));
            float courtYaw = MathF.Atan2(0.462495f, 0.886622f);
            Float4 yawQ = new Float4(0f, MathF.Sin(courtYaw * 0.5f), 0f, MathF.Cos(courtYaw * 0.5f));
            Float4 rhQ = MulQuat(yawQ, levelQ);

            Float3 sumPos = new Float3(0f + 0.064115f, 1.716786f + 0.037f, 0f - 0.347778f);
            Float3 rhPos = RotateVec(yawQ, sumPos);
            rhPos = new Float3(rhPos.X, rhPos.Y, rhPos.Z + 2.2f);

            // Convert Web RH -> Unity LH (S = diag(1, 1, -1))
            Float4 lhQ = NormalizeQuat(new Float4(-rhQ.X, -rhQ.Y, rhQ.Z, rhQ.W));
            Float3 lhPos = new Float3(rhPos.X, rhPos.Y, -rhPos.Z);
            return new StageTransformLh(lhPos, lhQ);
        }

        public static Float3 ApplyBasketballArenaRh(Float3 pRh)
        {
            Float4 levelQ = NormalizeQuat(new Float4(0.747457f, 0.000512f, -0.000512f, -0.664309f));
            float courtYaw = MathF.Atan2(0.462495f, 0.886622f);
            Float4 yawQ = new Float4(0f, MathF.Sin(courtYaw * 0.5f), 0f, MathF.Cos(courtYaw * 0.5f));
            Float4 rhQ = MulQuat(yawQ, levelQ);
            Float3 sumPos = new Float3(0.064115f, 1.716786f + 0.037f, -0.347778f);
            Float3 rhPos = RotateVec(yawQ, sumPos);
            rhPos = new Float3(rhPos.X, rhPos.Y, rhPos.Z + 2.2f);
            Float3 rot = RotateVec(rhQ, pRh);
            return new Float3(rot.X + rhPos.X, rot.Y + rhPos.Y, rot.Z + rhPos.Z);
        }

        public static Float3 RotateVec(Float4 q, Float3 v)
        {
            float tx = 2f * (q.Y * v.Z - q.Z * v.Y);
            float ty = 2f * (q.Z * v.X - q.X * v.Z);
            float tz = 2f * (q.X * v.Y - q.Y * v.X);
            return new Float3(
                v.X + q.W * tx + (q.Y * tz - q.Z * ty),
                v.Y + q.W * ty + (q.Z * tx - q.X * tz),
                v.Z + q.W * tz + (q.X * ty - q.Y * tx));
        }

        public static Float4 MulQuat(Float4 a, Float4 b) => new Float4(
            a.W * b.X + a.X * b.W + a.Y * b.Z - a.Z * b.Y,
            a.W * b.Y - a.X * b.Z + a.Y * b.W + a.Z * b.X,
            a.W * b.Z + a.X * b.Y - a.Y * b.X + a.Z * b.W,
            a.W * b.W - a.X * b.X - a.Y * b.Y - a.Z * b.Z);

        public static Float4 NormalizeQuat(Float4 q)
        {
            float len = MathF.Sqrt(q.X * q.X + q.Y * q.Y + q.Z * q.Z + q.W * q.W);
            if (len < 1e-8f) return new Float4(0f, 0f, 0f, 1f);
            float inv = 1f / len;
            return new Float4(q.X * inv, q.Y * inv, q.Z * inv, q.W * inv);
        }

        /// <summary>
        /// Extracts per-material extras.albedoGain from a GLB JSON chunk (used by sponza-courtyard).
        /// </summary>
        public static Dictionary<string, float> ReadMaterialAlbedoGains(byte[] glbBytes)
        {
            var map = new Dictionary<string, float>(StringComparer.OrdinalIgnoreCase);
            if (glbBytes == null || glbBytes.Length < 20) return map;
            uint magic = BitConverter.ToUInt32(glbBytes, 0);
            if (magic != 0x46546C67u) return map; // "glTF"
            int jsonLen = BitConverter.ToInt32(glbBytes, 12);
            uint chunkType = BitConverter.ToUInt32(glbBytes, 16);
            if (chunkType != 0x4E4F534Au || jsonLen <= 2 || 20 + jsonLen > glbBytes.Length) return map;

            try
            {
                string json = Encoding.UTF8.GetString(glbBytes, 20, jsonLen);
                var root = JObject.Parse(json);
                if (root["materials"] is JArray mats)
                {
                    foreach (JObject m in mats)
                    {
                        string name = m.Value<string>("name");
                        float? gain = m["extras"]?.Value<float?>("albedoGain");
                        if (!string.IsNullOrEmpty(name) && gain.HasValue && float.IsFinite(gain.Value) && gain.Value > 0f)
                        {
                            map[name] = gain.Value;
                        }
                    }
                }
            }
            catch { }
            return map;
        }

        // ==================== HYBRID GRASS SYSTEM (steppe-hybrid-grass.js + panorama-meadow.js) ====================

        public static float ComputeGrassDensityFactor(QualityPresetId preset, bool isMobilePlatform)
        {
            return preset switch
            {
                QualityPresetId.Low => isMobilePlatform ? 0.30f : 0.45f,
                QualityPresetId.High => isMobilePlatform ? 0.80f : 1.00f,
                _ => isMobilePlatform ? 0.55f : 0.85f
            };
        }

        public static int ComputeActiveBladeCount(int maxBlades, QualityPresetId preset, bool isMobilePlatform)
        {
            if (maxBlades <= 0) return 0;
            float factor = ComputeGrassDensityFactor(preset, isMobilePlatform);
            int count = (int)MathF.Round(maxBlades * factor);
            return Math.Max(1, Math.Min(maxBlades, count));
        }

        /// <summary>
        /// Exact port of ar/xr/objects/stage/steppe-grass.js fieldHeight(x, z) (Web RH XZ).
        /// Keeps all 3D hybrid grass roots flush with the softened Steppe terrain mesh.
        /// </summary>
        public static float SteppeFieldHeight(float x, float z)
        {
            float r = MathF.Sqrt(x * x + z * z);
            float close = MathF.Sin(2.7f * z + 0.6f * x) + MathF.Sin(2.12f * x + z) + 0.75f * MathF.Cos(6.54f * z + 2.91f * x);
            float hills = 0.46f + 0.26f * MathF.Sin(0.45f * x + 0.16f * z) + 0.18f * MathF.Sin(0.4f * z - 0.3f * x) + 0.09f * MathF.Cos(1.15f * x + 0.76f * z);
            return (SmoothRamp(2.4f, 3.6f, r) * (0.036f + 0.018f * close)
                  + SmoothRamp(3.22f, 9.1f, r) * hills
                  + SmoothRamp(8.5f, 19.0f, r) * (0.26f + 0.31f * MathF.Sin(0.43f * x + 0.26f * z))) * SteppeReliefScale;
        }

        /// <summary>
        /// Exact port of wind-field.js wave(xz, clock) used by both steppe-hybrid-grass and panorama-meadow.
        /// </summary>
        public static float EvaluateWindWave(float x, float z, float clock)
        {
            float a = MathF.Sin(x * 0.52f + z * 0.31f - clock * 2.15f);
            float b = MathF.Sin(x * 0.27f - z * 0.64f - clock * 1.48f);
            return 0.55f * a + 0.45f * b;
        }

        /// <summary>
        /// Exact port of steppe-hybrid-grass.js partAround(xz, center, radius, strength).
        /// Ensures grass blades gently bow away from the dancer's boots without clipping.
        /// </summary>
        public static (float dx, float dz) EvaluateBootParting(float bx, float bz, float cx, float cz, float radius, float strength)
        {
            float dx = bx - cx;
            float dz = bz - cz;
            float dist = MathF.Sqrt(dx * dx + dz * dz);
            if (dist >= radius || dist < 1e-4f) return (0f, 0f);
            float push = 1f - dist / radius;
            float mag = push * push * strength;
            return ((dx / dist) * mag, (dz / dist) * mag);
        }

        /// <summary>
        /// Deterministic 3-band alpine meadow grass generator matching steppe-hybrid-grass.js.
        /// Shuffled across radial bands so slicing [0..activeCount] for Low/Balanced/High quality presets
        /// preserves uniform visual coverage across the entire meadow!
        /// </summary>
        public static GrassBladeInstance[] GenerateSteppeGrassInstances(int maxCount = SteppeBaseBladeCount)
        {
            var list = new List<GrassBladeInstance>(maxCount);
            uint state = 20260719u;
            float Rand()
            {
                state = unchecked(state + 0x6D2B79F5u);
                uint t = unchecked((state ^ (state >> 15)) * (1u | state));
                t = unchecked((t + ((t ^ (t >> 7)) * (61u | t))) ^ t);
                return (t ^ (t >> 14)) / 4294967296f;
            }

            (int count, float rMin, float rMax, float power, float hMin, float hMax, float wMin, float wMax, float spread)[] bands =
            {
                (3000, 0.20f, 1.40f, 1.05f, 0.11f, 0.20f, 0.009f, 0.015f, 0.08f),
                (8000, 1.30f, 5.60f, 1.12f, 0.14f, 0.25f, 0.010f, 0.018f, 0.13f),
                (4500, 5.40f, 10.80f, 1.05f, 0.12f, 0.21f, 0.016f, 0.028f, 0.22f)
            };

            for (int b = 0; b < bands.Length; b++)
            {
                var band = bands[b];
                int targetForBand = (int)MathF.Round(band.count * (maxCount / (float)SteppeBaseBladeCount));
                int placed = 0;
                int guard = 0;
                while (placed < targetForBand && list.Count < maxCount && guard < targetForBand * 4)
                {
                    guard++;
                    bool isTuft = Rand() < 0.76f;
                    int clusterSize = isTuft ? Math.Min(targetForBand - placed, 3 + (int)(Rand() * 4f)) : 1;
                    float centerAngle = Rand() * MathF.PI * 2f;
                    float centerR = band.rMin + (band.rMax - band.rMin) * MathF.Pow(Rand(), band.power);
                    float cx = MathF.Sin(centerAngle) * centerR;
                    float cz = -MathF.Cos(centerAngle) * centerR;
                    float tuftHue = Rand();
                    float tuftWarm = Rand() < 0.26f ? (0.55f + 0.45f * Rand()) : (Rand() * 0.38f);

                    for (int j = 0; j < clusterSize && list.Count < maxCount; j++)
                    {
                        float jitterA = Rand() * MathF.PI * 2f;
                        float jitterR = isTuft ? Rand() * band.spread : 0f;
                        float x = cx + MathF.Cos(jitterA) * jitterR;
                        float z = cz + MathF.Sin(jitterA) * jitterR;
                        float r = MathF.Sqrt(x * x + z * z);
                        if (r < 0.18f || r > 11.0f) continue;

                        bool frontLane = z > 0.30f && z < 2.35f && MathF.Abs(x) < 0.52f;
                        float h = band.hMin + (band.hMax - band.hMin) * Rand();
                        if (band.rMin > 1.0f && Rand() < 0.07f) h *= 1.32f;
                        if (frontLane) h *= 0.80f;
                        float innerSoft = r < 0.60f ? (0.74f + 0.26f * (r - 0.18f) / 0.42f) : 1f;
                        float outerSoft = r > 7.8f ? MathF.Max(0.42f, 1f - (r - 7.8f) / 5.2f) : 1f;
                        h *= innerSoft * outerSoft;

                        float w = band.wMin + (band.wMax - band.wMin) * Rand();
                        float y = SteppeFieldHeight(x, z) - 0.015f;
                        float yaw = Rand() * MathF.PI * 2f;
                        float lean = 0.38f + 0.88f * Rand();
                        float hue = MathUtil.Clamp(tuftHue + (Rand() - 0.5f) * 0.22f, 0f, 1f);
                        float warm = MathUtil.Clamp(tuftWarm + (Rand() - 0.5f) * 0.18f, 0f, 1f);
                        float phase = Rand();

                        list.Add(new GrassBladeInstance(x, y, z, h, w, yaw, lean, hue, warm, phase));
                        placed++;
                    }
                }
            }

            // Deterministic Fisher-Yates shuffle so dynamic quality-tier prefix slicing stays spatially uniform
            ShuffleDeterministic(list, 0x57EBB1Eu);
            return list.ToArray();
        }

        /// <summary>
        /// Deterministic tuft-clustered meadow generator matching ar/xr/objects/stage/panorama-meadow.js
        /// (R = 0.25m..9.5m, flat y = 0 floor, inner clearing around dancer boots).
        /// </summary>
        public static GrassBladeInstance[] GenerateMeadowGrassInstances(int maxCount = MeadowBaseBladeCount, float heightScale = 1.0f)
        {
            const float innerR = 0.25f;
            const float outerR = 9.5f;
            const int bladesPerTuft = 6;
            int tufts = Math.Max(1, maxCount / bladesPerTuft);
            var list = new List<GrassBladeInstance>(tufts * bladesPerTuft);

            uint state = 0x4D454144u;
            float Rand()
            {
                state = unchecked(state + 0x6D2B79F5u);
                uint t = unchecked((state ^ (state >> 15)) * (1u | state));
                t = unchecked((t + ((t ^ (t >> 7)) * (61u | t))) ^ t);
                return (t ^ (t >> 14)) / 4294967296f;
            }

            float golden = MathF.PI * (3f - MathF.Sqrt(5f));
            for (int t = 0; t < tufts; t++)
            {
                float u = (t + 0.5f) / tufts;
                float r;
                if (u < 0.09f) r = innerR + (1.0f - innerR) * MathF.Sqrt(u / 0.09f);
                else if (u < 0.74f) r = 1.0f + (5.4f - 1.0f) * MathF.Pow((u - 0.09f) / 0.65f, 0.76f);
                else r = 5.4f + (outerR - 5.4f) * MathF.Pow((u - 0.74f) / 0.26f, 0.90f);

                float theta = t * golden + (Rand() - 0.5f) * 0.26f;
                float cx = MathF.Cos(theta) * r;
                float cz = MathF.Sin(theta) * r;

                float innerEnv = SmoothRamp(innerR, 1.25f, r);
                float outerEnv = 1f - SmoothRamp(6.2f, outerR, r);
                float clumpHeight = (0.065f + 0.165f * innerEnv) * (0.72f + 0.56f * Rand()) * outerEnv * heightScale;
                float clumpDry = MathF.Pow(Rand(), 1.5f);

                for (int b = 0; b < bladesPerTuft; b++)
                {
                    float spread = (0.012f + 0.055f * Rand()) * (0.60f + 0.50f * innerEnv);
                    float ba = (b / (float)bladesPerTuft) * MathF.PI * 2f + (Rand() - 0.5f) * 0.65f;
                    float bx = cx + MathF.Cos(ba) * spread;
                    float bz = cz + MathF.Sin(ba) * spread;
                    float stalk = Rand() > 0.88f ? 1.32f : 1.0f;
                    float h = MathF.Max(0.025f, clumpHeight * (0.72f + 0.48f * Rand()) * stalk);
                    float distWidth = 1f + 0.75f * SmoothRamp(3.2f, 8.8f, r);
                    float w = (0.0068f + 0.0062f * Rand()) * distWidth;
                    float yaw = ba + (Rand() - 0.5f) * 0.7f;
                    float lean = 0.45f + 0.65f * Rand();
                    float phase = Rand();
                    float dry = MathUtil.Clamp(clumpDry + (Rand() - 0.5f) * 0.30f, 0f, 1f);

                    list.Add(new GrassBladeInstance(bx, -0.005f, bz, h, w, yaw, lean, 0.5f, dry, phase));
                }
            }

            ShuffleDeterministic(list, 0x9EADF00Du);
            return list.ToArray();
        }

        private static void ShuffleDeterministic<T>(List<T> items, uint seed)
        {
            uint s = seed;
            for (int i = items.Count - 1; i > 0; i--)
            {
                s = unchecked(s * 1664525u + 1013904223u);
                int j = (int)(s % (uint)(i + 1));
                T tmp = items[i];
                items[i] = items[j];
                items[j] = tmp;
            }
        }

        private static float SmoothRamp(float lo, float hi, float x)
        {
            float t = MathUtil.Clamp((x - lo) / (hi - lo), 0f, 1f);
            return t * t * (3f - 2f * t);
        }
    }
}

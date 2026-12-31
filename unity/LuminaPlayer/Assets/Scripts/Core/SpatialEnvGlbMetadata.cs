using System;
using System.Collections.Generic;
using System.Text;
using Newtonsoft.Json.Linq;

namespace Lumina.Core
{
    public sealed class SpatialEnvWaterSpec
    {
        public string Mode = "yangshuo"; // "yangshuo" | "box-pano" | "twilight-sea"
        public float[] MainTile = { 400f, 200f, -1f, 2f };
        public float[] DetailTile = { 120f, 120f, -1f, 1.5f };
        public float MainScale = 0.7f;
        public float DetailScale = 0.4f;
        public float BaseNoise = 0.02f;
        public float Atten = 500f;

        public float[] Tiling1 = { 0.06f, 0.1f };
        public float[] Speed1 = { 0.01f, 0.1f };
        public float Dist1 = 0.2f;
        public float[] Tiling2 = { 0.08f, 0.08f };
        public float[] Speed2 = { 0.0f, -0.02f };
        public float Dist2 = 0.03f;
        public float Falloff = 35f;
        public float EnvIntensity = 0.8f;
        public float ProxyDist = 0.4f;
        public float[] ProbePos = { 0f, 1.85f, 0f };
        public float[] BoxMin = { -100f, -98.15f, -208f };
        public float[] BoxMax = { 100f, 101.85f, 118f };
        public float[] Shift = { 0f, 0f, 0f };
        public bool PanoForwardNegZ;
        public bool HasEnv;
        public bool HasProxy;
    }

    public sealed class SpatialEnvFlipbookSpec
    {
        public int Cols = 4;
        public int Rows = 4;
        public float Rate = 0.1f;
        public float[] Color = { 0.0904f, 0.123f, 0.1708f, 0.87f };
    }

    public sealed class SpatialEnvCloudSpec
    {
        public float[] Flow = { 2.0f, 1.0f };
        public float TimeScale = 0.05f;
        public float FlowOffset = 0.5f;
        public float FlowStrength = 0.05f;
        public float[] DriftSpeed = { 0.018f, 0.002f };
        public bool HasFlowMap;
    }

    public sealed class SpatialEnvMaterialMeta
    {
        public string Name = "";
        public string AlphaMode = "OPAQUE"; // "OPAQUE" | "MASK" | "BLEND"
        public float AlphaCutoff = 0.5f;
        public bool DoubleSided;
        public bool SpatialSky;
        public int SpatialSkyLayer;
        public bool IsAdditive;
        public bool SpatialSoftOverlay;
        public float? ExplicitMipBias;
        public float PassThreshold = 0.9f;
        public int TwoPassRole; // 0=none, 1=pass1(core masked), 2=pass2(feathered blend)
        public SpatialEnvWaterSpec Water;
        public SpatialEnvFlipbookSpec Flipbook;
        public SpatialEnvCloudSpec Cloud;
    }

    public sealed class SpatialEnvNodeMeta
    {
        public string Name = "";
        public bool SpatialSky;
        public float SpatialDist;
        public int? SpatialDrawOrder;
    }

    public sealed class SpatialEnvGlbMetadata
    {
        public readonly Dictionary<string, SpatialEnvMaterialMeta> MaterialsByName =
            new Dictionary<string, SpatialEnvMaterialMeta>(StringComparer.OrdinalIgnoreCase);
        public readonly Dictionary<string, SpatialEnvNodeMeta> NodesByName =
            new Dictionary<string, SpatialEnvNodeMeta>(StringComparer.OrdinalIgnoreCase);

        public static SpatialEnvGlbMetadata Parse(byte[] glbBytes)
        {
            var meta = new SpatialEnvGlbMetadata();
            if (glbBytes == null || glbBytes.Length < 28) return meta;
            // Magic "glTF" = 0x46546C67
            if (BitConverter.ToUInt32(glbBytes, 0) != 0x46546C67u) return meta;
            int jsonLen = (int)BitConverter.ToUInt32(glbBytes, 12);
            if (jsonLen <= 0 || 20 + jsonLen > glbBytes.Length) return meta;

            string json = Encoding.UTF8.GetString(glbBytes, 20, jsonLen);
            var root = JObject.Parse(json);

            if (root["materials"] is JArray mats)
            {
                foreach (JObject m in mats)
                {
                    string name = m.Value<string>("name") ?? "";
                    if (string.IsNullOrEmpty(name)) continue;

                    var entry = new SpatialEnvMaterialMeta
                    {
                        Name = name,
                        AlphaMode = m.Value<string>("alphaMode") ?? "OPAQUE",
                        AlphaCutoff = m.Value<float?>("alphaCutoff") ?? 0.5f,
                        DoubleSided = m.Value<bool?>("doubleSided") ?? false
                    };

                    string nl = name.ToLowerInvariant();
                    if (nl.EndsWith("_pass1", StringComparison.Ordinal) || nl.Contains("twopass_foliage_opaque"))
                        entry.TwoPassRole = 1;
                    else if (nl.EndsWith("_pass2", StringComparison.Ordinal) || nl.Contains("twopass_foliage_transparent"))
                        entry.TwoPassRole = 2;

                    if (m["extras"] is JObject ex)
                    {
                        entry.SpatialSky = ex.Value<bool?>("spatialSky") ?? false;
                        entry.SpatialSkyLayer = ex.Value<int?>("spatialSkyLayer") ?? 0;
                        entry.IsAdditive = string.Equals(ex.Value<string>("spatialBlend"), "add", StringComparison.OrdinalIgnoreCase);
                        entry.SpatialSoftOverlay = ex.Value<bool?>("spatialSoftOverlay") ?? false;
                        if (ex["spatialMipBias"] != null)
                            entry.ExplicitMipBias = ex.Value<float?>("spatialMipBias");
                        if (ex["spatialPassThreshold"] != null)
                            entry.PassThreshold = ex.Value<float?>("spatialPassThreshold") ?? 0.9f;

                        if (ex["spatialWater"] is JObject w)
                        {
                            entry.Water = new SpatialEnvWaterSpec
                            {
                                Mode = w.Value<string>("mode") ?? "yangshuo",
                                MainTile = ReadFloatArray(w["mainTile"], 4, new[] { 400f, 200f, -1f, 2f }),
                                DetailTile = ReadFloatArray(w["detailTile"], 4, new[] { 120f, 120f, -1f, 1.5f }),
                                MainScale = w.Value<float?>("mainScale") ?? 0.7f,
                                DetailScale = w.Value<float?>("detailScale") ?? 0.4f,
                                BaseNoise = w.Value<float?>("baseNoise") ?? 0.02f,
                                Atten = w.Value<float?>("atten") ?? 500f,
                                Tiling1 = ReadFloatArray(w["tiling1"], 2, new[] { 0.06f, 0.1f }),
                                Speed1 = ReadFloatArray(w["speed1"], 2, new[] { 0.01f, 0.1f }),
                                Dist1 = w.Value<float?>("dist1") ?? 0.2f,
                                Tiling2 = ReadFloatArray(w["tiling2"], 2, new[] { 0.08f, 0.08f }),
                                Speed2 = ReadFloatArray(w["speed2"], 2, new[] { 0.0f, -0.02f }),
                                Dist2 = w.Value<float?>("dist2") ?? 0.03f,
                                Falloff = w.Value<float?>("falloff") ?? 35f,
                                EnvIntensity = w.Value<float?>("envIntensity") ?? 0.8f,
                                ProxyDist = w.Value<float?>("proxyDist") ?? 0.4f,
                                ProbePos = ReadFloatArray(w["probePos"], 3, new[] { 0f, 1.85f, 0f }),
                                BoxMin = ReadFloatArray(w["boxMin"], 3, new[] { -100f, -98.15f, -208f }),
                                BoxMax = ReadFloatArray(w["boxMax"], 3, new[] { 100f, 101.85f, 118f }),
                                Shift = ReadFloatArray(w["shift"], 3, new[] { 0f, 0f, 0f }),
                                PanoForwardNegZ = w.Value<bool?>("panoForwardNegZ") ?? false,
                                HasEnv = w.Value<bool?>("hasEnv") ?? false,
                                HasProxy = w.Value<bool?>("hasProxy") ?? false
                            };
                        }

                        if (ex["spatialFlipbook"] is JObject fb)
                        {
                            entry.Flipbook = new SpatialEnvFlipbookSpec
                            {
                                Cols = Math.Max(1, fb.Value<int?>("cols") ?? 4),
                                Rows = Math.Max(1, fb.Value<int?>("rows") ?? 4),
                                Rate = fb.Value<float?>("rate") ?? 0.1f,
                                Color = ReadFloatArray(fb["color"], 4, new[] { 0.0904f, 0.123f, 0.1708f, 0.87f })
                            };
                        }

                        if (ex["spatialCloud"] is JObject cl)
                        {
                            entry.Cloud = new SpatialEnvCloudSpec
                            {
                                Flow = ReadFloatArray(cl["flow"], 2, new[] { 2.0f, 1.0f }),
                                TimeScale = cl.Value<float?>("timeScale") ?? 0.05f,
                                FlowOffset = cl.Value<float?>("flowOffset") ?? 0.5f,
                                FlowStrength = cl.Value<float?>("flowStrength") ?? 0.05f,
                                DriftSpeed = ReadFloatArray(cl["driftSpeed"], 2, new[] { 0.018f, 0.002f }),
                                HasFlowMap = cl.Value<bool?>("hasFlowMap") ?? false
                            };
                        }
                    }

                    if (!meta.MaterialsByName.ContainsKey(name))
                        meta.MaterialsByName[name] = entry;
                }
            }

            if (root["nodes"] is JArray nodes)
            {
                foreach (JObject n in nodes)
                {
                    string name = n.Value<string>("name") ?? "";
                    if (string.IsNullOrEmpty(name)) continue;
                    var ex = n["extras"] as JObject;
                    if (ex == null) continue;
                    meta.NodesByName[name] = new SpatialEnvNodeMeta
                    {
                        Name = name,
                        SpatialSky = ex.Value<bool?>("spatialSky") ?? false,
                        SpatialDist = ex.Value<float?>("spatialDist") ?? 0f,
                        SpatialDrawOrder = ex["spatialDrawOrder"] != null ? ex.Value<int?>("spatialDrawOrder") : null
                    };
                }
            }

            return meta;
        }

        /// <summary>
        /// glTFast rejects tangent generation on KHR_mesh_quantization INT16 POSITION buffers whenever a
        /// material declares normalTexture (BufferMainInvalidType;Position, Tangent). SpatialSystemEnv
        /// water shaders sample wave normal maps directly in UV1 / world XZ space without mesh tangents,
        /// so relocating spatialWater normalTexture -> pbrMetallicRoughness.metallicRoughnessTexture lets
        /// glTFast decode the linear KTX2 normal map cleanly without altering any binary buffer offsets.
        /// </summary>
        public static byte[] PatchGlbForUnityGltfast(byte[] glbBytes)
        {
            if (glbBytes == null || glbBytes.Length < 28) return glbBytes;
            if (BitConverter.ToUInt32(glbBytes, 0) != 0x46546C67u) return glbBytes;
            int jsonLen = (int)BitConverter.ToUInt32(glbBytes, 12);
            if (jsonLen <= 0 || 20 + jsonLen > glbBytes.Length) return glbBytes;

            string json = Encoding.UTF8.GetString(glbBytes, 20, jsonLen);
            var root = JObject.Parse(json);
            bool modified = false;

            if (root["materials"] is JArray mats)
            {
                foreach (JObject m in mats)
                {
                    if (m["normalTexture"] == null) continue;
                    var ex = m["extras"] as JObject;
                    if (ex == null || ex["spatialWater"] == null) continue;

                    var pbr = m["pbrMetallicRoughness"] as JObject;
                    if (pbr == null)
                    {
                        pbr = new JObject();
                        m["pbrMetallicRoughness"] = pbr;
                    }
                    if (pbr["metallicRoughnessTexture"] == null)
                    {
                        pbr["metallicRoughnessTexture"] = m["normalTexture"].DeepClone();
                    }
                    m.Remove("normalTexture");
                    modified = true;
                }
            }

            if (!modified) return glbBytes;

            byte[] newJsonRaw = Encoding.UTF8.GetBytes(root.ToString(Newtonsoft.Json.Formatting.None));
            int pad = (4 - (newJsonRaw.Length % 4)) % 4;
            int newJsonLen = newJsonRaw.Length + pad;
            int tailOffset = 20 + jsonLen;
            int tailLen = glbBytes.Length - tailOffset;
            int totalLen = 20 + newJsonLen + tailLen;

            var output = new byte[totalLen];
            Buffer.BlockCopy(glbBytes, 0, output, 0, 12);
            Buffer.BlockCopy(BitConverter.GetBytes((uint)totalLen), 0, output, 8, 4);
            Buffer.BlockCopy(BitConverter.GetBytes((uint)newJsonLen), 0, output, 12, 4);
            Buffer.BlockCopy(glbBytes, 16, output, 16, 4); // "JSON" chunk type
            Buffer.BlockCopy(newJsonRaw, 0, output, 20, newJsonRaw.Length);
            for (int i = 0; i < pad; i++) output[20 + newJsonRaw.Length + i] = 0x20; // glTF JSON chunk space pad
            if (tailLen > 0) Buffer.BlockCopy(glbBytes, tailOffset, output, 20 + newJsonLen, tailLen);
            return output;
        }

        private static float[] ReadFloatArray(JToken token, int len, float[] fallback)
        {
            if (token is JArray arr && arr.Count >= len)
            {
                var res = new float[len];
                for (int i = 0; i < len; i++) res[i] = arr[i].Value<float>();
                return res;
            }
            return fallback;
        }
    }

    public sealed class SpatialEnvStageRig
    {
        public string Id;
        public Float3 KeyDirRh;
        public Float3 ShadowTint;
        public float CastStrength;
        public Float3 WaterTint;
        public float? WaterPlaneY;
        public bool IsHero;
    }

    /// <summary>
    /// Single source of truth for all 9 SpatialSystemEnv reused stages (6 hero flagship venues + 3 extra).
    /// Matches ar/xr/objects/stage/spatial-env-stage.js SPATIAL_ENV_RIGS and optics-v2.js mirrorHeights.
    /// </summary>
    public static class SpatialEnvStageRegistry
    {
        public static readonly string[] HeroStageIds =
        {
            "yangshuo-karst",
            "xiata-ancient-path",
            "heidu-mountain",
            "coastal-retreat",
            "madagascar-island",
            "seychelles-beach"
        };

        private static readonly Dictionary<string, SpatialEnvStageRig> Rigs =
            new Dictionary<string, SpatialEnvStageRig>(StringComparer.OrdinalIgnoreCase)
            {
                ["yangshuo-karst"] = new SpatialEnvStageRig
                {
                    Id = "yangshuo-karst",
                    KeyDirRh = new Float3(0.42f, 0.80f, 0.42f),
                    ShadowTint = new Float3(0.018f, 0.026f, 0.022f),
                    CastStrength = 0.34f,
                    WaterTint = new Float3(0.76f, 0.86f, 0.84f),
                    WaterPlaneY = -1.338f,
                    IsHero = true
                },
                ["xiata-ancient-path"] = new SpatialEnvStageRig
                {
                    Id = "xiata-ancient-path",
                    KeyDirRh = new Float3(0.42f, 0.84f, 0.34f),
                    ShadowTint = new Float3(0.020f, 0.028f, 0.018f),
                    CastStrength = 0.42f,
                    WaterTint = new Float3(0.82f, 0.88f, 0.90f),
                    WaterPlaneY = null,
                    IsHero = true
                },
                ["heidu-mountain"] = new SpatialEnvStageRig
                {
                    Id = "heidu-mountain",
                    KeyDirRh = new Float3(0.46f, 0.72f, 0.52f),
                    ShadowTint = new Float3(0.016f, 0.016f, 0.022f),
                    CastStrength = 0.46f,
                    WaterTint = new Float3(0.80f, 0.78f, 0.82f),
                    WaterPlaneY = null,
                    IsHero = true
                },
                ["coastal-retreat"] = new SpatialEnvStageRig
                {
                    Id = "coastal-retreat",
                    KeyDirRh = new Float3(0.30f, 0.86f, 0.40f),
                    ShadowTint = new Float3(0.022f, 0.022f, 0.024f),
                    CastStrength = 0.28f,
                    WaterTint = new Float3(0.84f, 0.88f, 0.90f),
                    WaterPlaneY = -0.663f,
                    IsHero = true
                },
                ["madagascar-island"] = new SpatialEnvStageRig
                {
                    Id = "madagascar-island",
                    KeyDirRh = new Float3(0.52f, 0.66f, 0.54f),
                    ShadowTint = new Float3(0.026f, 0.018f, 0.013f),
                    CastStrength = 0.48f,
                    WaterTint = new Float3(0.92f, 0.78f, 0.64f),
                    WaterPlaneY = -0.87f,
                    IsHero = true
                },
                ["seychelles-beach"] = new SpatialEnvStageRig
                {
                    Id = "seychelles-beach",
                    KeyDirRh = new Float3(0.36f, 0.88f, 0.30f),
                    ShadowTint = new Float3(0.022f, 0.028f, 0.034f),
                    CastStrength = 0.44f,
                    WaterTint = new Float3(0.78f, 0.92f, 0.96f),
                    WaterPlaneY = null,
                    IsHero = true
                },
                ["art-gallery"] = new SpatialEnvStageRig
                {
                    Id = "art-gallery",
                    KeyDirRh = new Float3(0.22f, 0.90f, 0.36f),
                    ShadowTint = new Float3(0.010f, 0.012f, 0.016f),
                    CastStrength = 0.24f,
                    WaterTint = new Float3(0.78f, 0.82f, 0.90f),
                    WaterPlaneY = null,
                    IsHero = false
                },
                ["beachfront-cinema"] = new SpatialEnvStageRig
                {
                    Id = "beachfront-cinema",
                    KeyDirRh = new Float3(0.44f, 0.72f, 0.52f),
                    ShadowTint = new Float3(0.016f, 0.014f, 0.018f),
                    CastStrength = 0.38f,
                    WaterTint = new Float3(0.82f, 0.76f, 0.74f),
                    WaterPlaneY = null,
                    IsHero = false
                },
                ["minimalist-black"] = new SpatialEnvStageRig
                {
                    Id = "minimalist-black",
                    KeyDirRh = new Float3(0.18f, 0.94f, 0.28f),
                    ShadowTint = new Float3(0.008f, 0.009f, 0.012f),
                    CastStrength = 0.20f,
                    WaterTint = new Float3(0.84f, 0.86f, 0.90f),
                    WaterPlaneY = null,
                    IsHero = false
                }
            };

        public static bool IsSpatialEnvStage(string stageId) =>
            !string.IsNullOrEmpty(stageId) && Rigs.ContainsKey(stageId);

        public static bool TryGetRig(string stageId, out SpatialEnvStageRig rig)
        {
            if (string.IsNullOrEmpty(stageId))
            {
                rig = null;
                return false;
            }
            return Rigs.TryGetValue(stageId, out rig);
        }

        /// <summary>
        /// Resolves per-material MipmapBias calibrated against Nyquist limits per platform:
        /// - Sky domes, water, and drifting clouds stay at 0.0.
        /// - On PICO / Mobile / XR, negative MipBias is strictly prohibited because undersampled
        ///   VR lenses + oblique rock surfaces amplify high-frequency temporal shimmering; mountains
        ///   and foliage use +0.15 and foreground floors use 0.0.
        /// - On Desktop PC, mountains/rocks stay at 0.0 (sharp without subpixel crawl) and foreground
        ///   floors allow a mild -0.10 bias when renderScale >= 0.95.
        /// </summary>
        public static float ResolveMaterialMipBias(
            SpatialEnvMaterialMeta meta,
            bool isSky,
            bool isMobileOrXr = false,
            float renderScale = 1.0f)
        {
            if (isSky) return 0.0f;

            string nl = (meta?.Name ?? "").ToLowerInvariant();
            if (nl.Contains("sky") || nl.Contains("water") || nl.Contains("yun") || nl.Contains("cloud"))
                return 0.0f;

            bool isGroundOrInterior =
                nl.Contains("ground") || nl.Contains("groung") || nl.Contains("dibiao") ||
                nl.Contains("ditan") || nl.Contains("shafa") || nl.Contains("dimian");

            if (isMobileOrXr)
            {
                if (meta != null && meta.ExplicitMipBias.HasValue)
                    return MathUtil.Clamp(meta.ExplicitMipBias.Value, 0.0f, 0.35f);
                return isGroundOrInterior ? 0.0f : 0.15f;
            }

            if (meta != null && meta.ExplicitMipBias.HasValue)
                return MathUtil.Clamp(meta.ExplicitMipBias.Value, -0.10f, 0.25f);
            if (isGroundOrInterior && renderScale >= 0.95f)
                return -0.10f;
            return 0.0f;
        }

        /// <summary>
        /// Dynamic global shader MipBias cushion when mobile/VR renderScale is lowered below 0.95x
        /// (e.g. Low 0.85x preset adds +0.10 so rock surfaces safely reach +0.25 total bias).
        /// </summary>
        public static float ResolveDynamicMipBiasOffset(bool isMobileOrXr, float renderScale)
        {
            if (!isMobileOrXr) return 0.0f;
            if (renderScale < 0.80f) return 0.15f;
            if (renderScale < 0.95f) return 0.10f;
            return 0.0f;
        }
    }
}

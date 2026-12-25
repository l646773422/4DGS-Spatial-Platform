using System;
using System.Collections.Generic;
using Newtonsoft.Json.Linq;

namespace Lumina.Core
{
    public sealed class ActorCatalogEntry
    {
        public string Id = "id01";
        public string Type = "4dgs";
        public string Name = "";
        public float DefaultHeight = 1.6f;
        public Float3 PerformanceCenter = new Float3(0f, 0f, 0f);
        public float TravelWidth = 1.56f;
    }

    /// <summary>
    /// Pure C# parser for ar/content/catalog.json and Web Premiere actorWorldTransform() math.
    /// </summary>
    public static class ActorCatalog
    {
        public static Dictionary<string, ActorCatalogEntry> ParseJson(string json)
        {
            var map = new Dictionary<string, ActorCatalogEntry>(StringComparer.OrdinalIgnoreCase);
            if (string.IsNullOrWhiteSpace(json)) return map;

            var root = JObject.Parse(json);
            if (root["items"] is JArray arr)
            {
                foreach (var tok in arr)
                {
                    if (tok is not JObject obj) continue;
                    string id = (string)obj["id"];
                    if (string.IsNullOrWhiteSpace(id)) continue;

                    var entry = new ActorCatalogEntry
                    {
                        Id = id,
                        Type = (string)obj["type"] ?? "4dgs",
                        Name = (string)obj["name"] ?? id,
                        DefaultHeight = (float?)obj["defaultHeight"] ?? 1.6f,
                        TravelWidth = (float?)obj["travelWidth"] ?? 1.56f
                    };
                    if (obj["performanceCenter"] is JArray pc && pc.Count >= 3)
                    {
                        entry.PerformanceCenter = new Float3(
                            (float?)pc[0] ?? 0f,
                            (float?)pc[1] ?? 0f,
                            (float?)pc[2] ?? 0f);
                    }
                    map[id] = entry;
                }
            }
            return map;
        }

        /// <summary>
        /// Exact port of ar/xr/objects/stage/stage-root.js actorWorldTransform():
        /// applies asset performanceCenter inside cast.yaw before mapping RH -> Unity LH.
        /// </summary>
        public static (Float3 UnityPosition, float UnityYawDeg, float HeightMeters) ResolveActorUnityTransform(
            ShowCastEntry cast,
            ActorCatalogEntry assetMeta)
        {
            Float3 basePosRh = cast != null ? cast.Position : new Float3(0f, 0f, 0f);
            float yawRh = cast != null ? cast.Yaw : 0f;
            float height = cast != null && cast.Height > 0.1f
                ? cast.Height
                : (assetMeta != null && assetMeta.DefaultHeight > 0.1f ? assetMeta.DefaultHeight : 1.6f);

            Float3 pc = assetMeta != null ? assetMeta.PerformanceCenter : new Float3(0f, 0f, 0f);
            float c = MathF.Cos(yawRh);
            float s = MathF.Sin(yawRh);

            // RH localToWorld({center: basePosRh, yaw: yawRh}, pc)
            Float3 anchorRh = new Float3(
                basePosRh.X + c * pc.X + s * pc.Z,
                basePosRh.Y + pc.Y,
                basePosRh.Z - s * pc.X + c * pc.Z);

            return (MathUtil.StageRhToUnityLh(anchorRh), MathUtil.StageYawRhToUnityDegrees(yawRh), height);
        }
    }
}

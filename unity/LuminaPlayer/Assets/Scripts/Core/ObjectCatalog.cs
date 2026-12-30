using System;
using System.Collections.Generic;
using Newtonsoft.Json.Linq;

namespace Lumina.Core
{
    public sealed class StaticPropCatalogItem
    {
        public string Id = "";
        public string Name = "";
        public float Size = 0.15f;
        public float Scale = 1f;
        public string PlyRelPath = "";
        public ActorCalibration Calibration = new ActorCalibration();
    }

    /// <summary>
    /// Parses ar/content/objects/catalog.json and provides exact display-table.ply calibration
    /// matching ar/xr/objects/table.js so native props and display tables sit upright on the stage.
    /// </summary>
    public static class ObjectCatalogParser
    {
        public const float DisplayTableScale = 0.294f;
        public const float DisplayTableTopHeightMeters = 0.75f;

        /// <summary>
        /// Exact Web ar/xr/objects/table.js TABLE_SLOTS (local X, Z meters on the tabletop).
        /// </summary>
        public static readonly (string AssetId, float SlotX, float SlotZ)[] DisplayTableSlots =
        {
            ("jake",     -0.18f,  -0.10f),
            ("kunkun",    0.00f,  -0.10f),
            ("shiba",     0.18f,  -0.10f),
            ("yes_hand", -0.095f,  0.10f),
            ("squirtle",  0.10f,   0.10f)
        };

        /// <summary>
        /// Exact calibration from ar/xr/objects/table.js loadDisplayTable():
        /// Web pivot [1.60495903, -0.54980926, 1.86433374] is the center of the tabletop (0.75m above ground)
        /// at scale=0.294. Shifting pivot down along sourceUp by (0.75 / 0.294) grounds the table feet at Y=0
        /// and places the flat tabletop at Y=+0.75m when rendered with targetHeightMeters=1.0.
        /// </summary>
        public static ActorCalibration CreateDisplayTableCalibration()
        {
            var right = new Float3(-0.76303862f, 0.11264221f, 0.63646193f).Normalized();
            var up = new Float3(-0.61204230f, 0.19064118f, -0.76750255f).Normalized();
            var front = new Float3(-0.20778904f, -0.97517571f, -0.07652479f).Normalized();
            var tabletopPivot = new Float3(1.60495903f, -0.54980926f, 1.86433374f);
            float downSource = DisplayTableTopHeightMeters / DisplayTableScale;
            var groundPivot = new Float3(
                tabletopPivot.X - up.X * downSource,
                tabletopPivot.Y - up.Y * downSource,
                tabletopPivot.Z - up.Z * downSource);

            return new ActorCalibration
            {
                SourceRight = right,
                SourceUp = up,
                SourceFront = front,
                Pivot = groundPivot,
                ReferenceHeight = 1f / DisplayTableScale
            };
        }

        public static Dictionary<string, StaticPropCatalogItem> Parse(string json)
        {
            var result = new Dictionary<string, StaticPropCatalogItem>(StringComparer.Ordinal);
            var root = JObject.Parse(json);
            if (!(root["items"] is JArray items)) return result;

            foreach (JObject obj in items)
            {
                string id = obj.Value<string>("id") ?? "";
                if (string.IsNullOrEmpty(id)) continue;

                float scale = obj.Value<float?>("scale") ?? 1f;
                float size = obj.Value<float?>("size") ?? 0.15f;
                var cal = GsseqContainer.ParseCalibrationObject(obj);
                // In objects/catalog.json, scale maps source units -> meters directly; store ReferenceHeight = 1/scale
                // so BuildSourceToUnityActorMatrix(1f) produces exact meter scale!
                cal.ReferenceHeight = scale > 1e-5f ? 1f / scale : 1f;

                string plyPath = obj["resources"]?["ply"]?.Value<string>("path") ?? $"{id}/{id}.ply";
                result[id] = new StaticPropCatalogItem
                {
                    Id = id,
                    Name = obj.Value<string>("name") ?? id,
                    Size = size,
                    Scale = scale,
                    PlyRelPath = plyPath,
                    Calibration = cal
                };
            }
            return result;
        }
    }
}

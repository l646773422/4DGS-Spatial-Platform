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
    /// Parses ar/content/objects/catalog.json so native props match web orientation and scale.
    /// </summary>
    public static class ObjectCatalogParser
    {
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

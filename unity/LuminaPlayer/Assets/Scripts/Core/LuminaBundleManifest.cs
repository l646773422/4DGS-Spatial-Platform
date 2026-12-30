using System;
using System.Collections.Generic;
using Newtonsoft.Json.Linq;

namespace Lumina.Core
{
    public sealed class LuminaBundleShowEntry
    {
        public string Id = "";
        public string Title = "";
        public string StageId = "";
        public bool IsDefault;
        public string AudioSourceStageId = "";
    }

    public sealed class LuminaBundleFileEntry
    {
        public string Path = "";
        public long Bytes;
        public string Sha256 = "";
    }

    /// <summary>
    /// Pure C# manifest model and parser for StreamingAssets/LuminaBundle/bundle-manifest.json
    /// plus LAN UDP 18765 discovery beacon payload parsing (LUMINA-DIRECTOR-DISCOVER-V1).
    /// </summary>
    public sealed class LuminaBundleManifest
    {
        public const int CurrentSchemaVersion = 1;
        public const string DefaultShowIdFallback = "celestial-pavilion";
        public const string BundleFolderName = "LuminaBundle";
        public const string ManifestFileName = "bundle-manifest.json";

        public static readonly string[] FlagshipShowIds =
        {
            "celestial-pavilion",
            "yangshuo-karst",
            "xiata-ancient-path",
            "heidu-mountain",
            "coastal-retreat",
            "madagascar-island",
            "seychelles-beach",
            "dunhuang-grotto"
        };

        public int SchemaVersion = CurrentSchemaVersion;
        public string ManifestHash = "";
        public string GeneratedUtc = "";
        public string DefaultShowId = DefaultShowIdFallback;
        public long TotalBytes;
        public List<LuminaBundleShowEntry> Shows = new List<LuminaBundleShowEntry>();
        public List<LuminaBundleFileEntry> Files = new List<LuminaBundleFileEntry>();

        private readonly Dictionary<string, LuminaBundleFileEntry> _filesByPath =
            new Dictionary<string, LuminaBundleFileEntry>(StringComparer.OrdinalIgnoreCase);

        public static string NormalizeRelPath(string rawPath)
        {
            if (string.IsNullOrWhiteSpace(rawPath)) return "";
            string p = rawPath.Trim().Replace('\\', '/');
            while (p.StartsWith("/", StringComparison.Ordinal))
                p = p.Substring(1);
            if (p.StartsWith("./", StringComparison.Ordinal))
                p = p.Substring(2);
            if (p.Contains(".."))
                throw new ArgumentException($"Relative bundle path must not traverse parent directories: '{rawPath}'");
            return p;
        }

        public bool TryGetFile(string relPath, out LuminaBundleFileEntry entry)
        {
            entry = null;
            if (string.IsNullOrWhiteSpace(relPath)) return false;
            string norm;
            try { norm = NormalizeRelPath(relPath); }
            catch { return false; }
            return _filesByPath.TryGetValue(norm, out entry);
        }

        public bool ContainsFile(string relPath) => TryGetFile(relPath, out _);

        public void RebuildIndex()
        {
            _filesByPath.Clear();
            long total = 0;
            for (int i = 0; i < Files.Count; i++)
            {
                var f = Files[i];
                if (f == null || string.IsNullOrWhiteSpace(f.Path)) continue;
                f.Path = NormalizeRelPath(f.Path);
                _filesByPath[f.Path] = f;
                if (f.Bytes > 0) total += f.Bytes;
            }
            if (TotalBytes <= 0) TotalBytes = total;
        }

        public static LuminaBundleManifest ParseJson(string json)
        {
            if (string.IsNullOrWhiteSpace(json))
                throw new ArgumentException("Bundle manifest JSON is empty.");

            var root = JObject.Parse(json);
            int ver = root.Value<int?>("schemaVersion") ?? 0;
            if (ver != CurrentSchemaVersion)
                throw new InvalidOperationException($"Unsupported LuminaBundle manifest schemaVersion={ver}.");

            var manifest = new LuminaBundleManifest
            {
                SchemaVersion = ver,
                ManifestHash = root.Value<string>("manifestHash") ?? "",
                GeneratedUtc = root.Value<string>("generatedUtc") ?? "",
                DefaultShowId = root.Value<string>("defaultShowId") ?? DefaultShowIdFallback,
                TotalBytes = root.Value<long?>("totalBytes") ?? 0
            };

            if (root["shows"] is JArray showsArr)
            {
                foreach (JObject s in showsArr)
                {
                    string id = s.Value<string>("id") ?? "";
                    if (string.IsNullOrWhiteSpace(id)) continue;
                    string stageId = s.Value<string>("stageId") ?? id;
                    manifest.Shows.Add(new LuminaBundleShowEntry
                    {
                        Id = id,
                        Title = s.Value<string>("title") ?? id,
                        StageId = stageId,
                        IsDefault = s.Value<bool?>("isDefault") ?? string.Equals(id, manifest.DefaultShowId, StringComparison.OrdinalIgnoreCase),
                        AudioSourceStageId = s.Value<string>("audioSourceStageId") ?? stageId
                    });
                }
            }

            if (root["files"] is JArray filesArr)
            {
                foreach (JObject f in filesArr)
                {
                    string rawPath = f.Value<string>("path") ?? "";
                    if (string.IsNullOrWhiteSpace(rawPath)) continue;
                    manifest.Files.Add(new LuminaBundleFileEntry
                    {
                        Path = NormalizeRelPath(rawPath),
                        Bytes = f.Value<long?>("bytes") ?? 0,
                        Sha256 = f.Value<string>("sha256") ?? ""
                    });
                }
            }

            manifest.RebuildIndex();
            return manifest;
        }
    }

    public readonly struct LanDiscoveryBeaconResult
    {
        public readonly bool Valid;
        public readonly string BaseUrl;
        public readonly string Name;
        public readonly int Port;

        public LanDiscoveryBeaconResult(bool valid, string baseUrl, string name, int port)
        {
            Valid = valid;
            BaseUrl = baseUrl ?? "";
            Name = name ?? "";
            Port = port;
        }
    }

    public static class LanDiscoveryParser
    {
        public const string DiscoveryMagic = "LUMINA-DIRECTOR-DISCOVER-V1";
        public const int DiscoveryUdpPort = 18765;

        public static LanDiscoveryBeaconResult ParseBeaconResponse(string senderIp, string jsonPayload)
        {
            if (string.IsNullOrWhiteSpace(senderIp) || string.IsNullOrWhiteSpace(jsonPayload))
                return default;
            try
            {
                var obj = JObject.Parse(jsonPayload);
                string service = obj.Value<string>("service") ?? "";
                if (!string.Equals(service, "lumina-director", StringComparison.OrdinalIgnoreCase))
                    return default;
                int port = obj.Value<int?>("port") ?? 0;
                if (port <= 0 || port > 65535)
                    return default;
                string name = obj.Value<string>("name") ?? "LUMINA Director";
                string scheme = (port == 443 || port == 8443) ? "https" : "http";
                string url = $"{scheme}://{senderIp.Trim()}:{port}";
                return new LanDiscoveryBeaconResult(true, url, name, port);
            }
            catch
            {
                return default;
            }
        }
    }
}

using System;
using System.Collections.Generic;
using System.Net;
using System.Net.Http;
using System.Net.Security;
using System.Security.Cryptography.X509Certificates;
using System.Threading;
using System.Threading.Tasks;
using Lumina.Core;
using Newtonsoft.Json.Linq;

namespace Lumina.Playback
{
    public sealed class RemoteShowSummary
    {
        public string Id;
        public string Title;
        public string StageId;
        public bool IsDefault;
    }

    public sealed class RemoteSequenceSummary
    {
        public string Id;
        public string Name;
        public int Version;
        public string Codec;
        public long Bytes;
    }

    /// <summary>
    /// Talks to the existing serve.py / Start-PICO-WiFi LAN server (:8765 HTTP / :8443 HTTPS)
    /// to fetch ShowBlueprint v2 JSONs, FTC1 assets, stage.glb, and HTTP Range slices of .gsseq files.
    /// </summary>
    public sealed class LuminaLanClient : IDisposable
    {
        public string BaseUrl { get; private set; }
        private readonly HttpClient _http;

        public LuminaLanClient(string baseUrl)
        {
            BaseUrl = (baseUrl ?? "http://127.0.0.1:8765").TrimEnd('/');
            if (ServicePointManager.DefaultConnectionLimit < 16)
                ServicePointManager.DefaultConnectionLimit = 16;
            var handler = new HttpClientHandler
            {
                UseProxy = false,
                ServerCertificateCustomValidationCallback = ValidateLanCertificate
            };
            _http = new HttpClient(handler)
            {
                Timeout = TimeSpan.FromSeconds(30)
            };
        }

        public void SetBaseUrl(string baseUrl)
        {
            BaseUrl = (baseUrl ?? "http://127.0.0.1:8765").TrimEnd('/');
        }

        public async Task<(string defaultShowId, List<RemoteShowSummary> shows)> ListShowsAsync(CancellationToken ct = default)
        {
            string json = await GetStringAsync("/api/shows", ct);
            var root = JObject.Parse(json);
            string defId = root.Value<string>("defaultShowId") ?? "celestial-pavilion";
            var list = new List<RemoteShowSummary>();
            if (root["items"] is JArray items)
            {
                foreach (JObject item in items)
                {
                    string id = item.Value<string>("id") ?? "";
                    list.Add(new RemoteShowSummary
                    {
                        Id = id,
                        Title = item.Value<string>("title") ?? id,
                        StageId = item.Value<string>("stageId") ?? id,
                        IsDefault = id == defId
                    });
                }
            }
            return (defId, list);
        }

        public async Task<ShowBlueprintModel> GetShowBlueprintAsync(string showId, CancellationToken ct = default)
        {
            string json = await GetStringAsync($"/api/shows/{Uri.EscapeDataString(showId)}", ct);
            return ShowBlueprintEvaluator.ParseBlueprintJson(json);
        }

        public async Task<List<RemoteSequenceSummary>> ListLocalSequencesAsync(CancellationToken ct = default)
        {
            string json = await GetStringAsync("/api/local-media", ct);
            var root = JObject.Parse(json);
            var list = new List<RemoteSequenceSummary>();
            var seqs = root["sequences"] as JArray ?? root["sequences"]?["items"] as JArray;
            if (seqs != null)
            {
                foreach (JObject s in seqs)
                {
                    list.Add(new RemoteSequenceSummary
                    {
                        Id = s.Value<string>("id") ?? "",
                        Name = s.Value<string>("name") ?? s.Value<string>("id") ?? "",
                        Version = s.Value<int?>("version") ?? 0,
                        Codec = s.Value<string>("codec") ?? "",
                        Bytes = s.Value<long?>("bytes") ?? 0
                    });
                }
            }
            return list;
        }

        public async Task<(byte[] ftcBytes, ActorCalibration calibration)> DownloadCatalogActorAsync(string assetId, CancellationToken ct = default)
        {
            string id = string.IsNullOrWhiteSpace(assetId) ? "id01" : assetId;
            string cfgJson = await GetStringAsync($"/ar/content/{Uri.EscapeDataString(id)}/config.json", ct);
            var cfgObj = JObject.Parse(cfgJson);
            ActorCalibration cal = GsseqContainer.ParseCalibrationObject(cfgObj);
            string assetRel = cfgObj.Value<string>("asset") ?? "./model.ftc";
            string fileName = assetRel.StartsWith("./", StringComparison.Ordinal) ? assetRel.Substring(2) : assetRel;
            byte[] ftcBytes = await GetBytesAsync($"/ar/content/{Uri.EscapeDataString(id)}/{fileName}", ct);
            return (ftcBytes, cal);
        }

        public string GetStageGlbUrl(string stageId, bool premiere = true) =>
            premiere
                ? $"{BaseUrl}/ar/content/stages/{Uri.EscapeDataString(stageId)}/premiere/stage.glb"
                : $"{BaseUrl}/ar/content/stages/{Uri.EscapeDataString(stageId)}/stage.glb";

        public string GetObjectCatalogUrl() => $"{BaseUrl}/ar/content/objects/catalog.json";

        public string GetStageAudioOggUrl(string stageId) =>
            $"{BaseUrl}/ar/content/stages/{Uri.EscapeDataString(stageId)}/audio/main.ogg";

        public string GetLocalAudioPcmUrl(string mediaId) =>
            $"{BaseUrl}/ar/content/local-media/audio/{Uri.EscapeDataString(mediaId)}/track.pcm";

        public string GetLocalSequenceUrl(string mediaId) =>
            $"{BaseUrl}/ar/content/local-media/sequences/{Uri.EscapeDataString(mediaId)}/actor.gsseq";

        public string GetPropPlyUrl(string assetId)
        {
            if (assetId == "display-table") return $"{BaseUrl}/ar/content/objects/display-table.ply";
            return $"{BaseUrl}/ar/content/objects/{Uri.EscapeDataString(assetId)}/{Uri.EscapeDataString(assetId)}.ply";
        }

        public async Task<GsseqManifest> InspectRemoteGsseqAsync(string url, CancellationToken ct = default)
        {
            // Fetch initial 64 KiB prefix to read headerLen and file size
            var (prefix, totalSize) = await GetRangeAsync(url, 0, 65535, ct);
            if (prefix.Length < 8) throw new InvalidOperationException("Remote GSSEQ prefix too short.");
            uint headerLen = BitConverter.ToUInt32(prefix, 4);
            long needEnd = 8L + headerLen - 1L;
            if (prefix.Length >= 8 + (int)headerLen)
            {
                return GsseqContainer.ParseHeader(prefix, totalSize, "remote-gsseq");
            }
            var (fullHeader, totalSize2) = await GetRangeAsync(url, 0, needEnd, ct);
            return GsseqContainer.ParseHeader(fullHeader, totalSize2, "remote-gsseq");
        }

        public async Task<(byte[] data, long totalLength)> GetRangeAsync(string absoluteOrRelUrl, long start, long endInclusive, CancellationToken ct = default)
        {
            string url = absoluteOrRelUrl.StartsWith("http", StringComparison.OrdinalIgnoreCase)
                ? absoluteOrRelUrl
                : BaseUrl + absoluteOrRelUrl;
            using var req = new HttpRequestMessage(HttpMethod.Get, url);
            req.Headers.Range = new System.Net.Http.Headers.RangeHeaderValue(start, endInclusive);
            using var resp = await _http.SendAsync(req, HttpCompletionOption.ResponseHeadersRead, ct);
            resp.EnsureSuccessStatusCode();
            byte[] data = await resp.Content.ReadAsByteArrayAsync();
            long total = resp.Content.Headers.ContentRange?.Length ?? data.Length;
            return (data, total);
        }

        public async Task<string> GetStringAsync(string relPath, CancellationToken ct = default)
        {
            using var resp = await _http.GetAsync(BaseUrl + relPath, ct);
            resp.EnsureSuccessStatusCode();
            return await resp.Content.ReadAsStringAsync();
        }

        public async Task<byte[]> GetBytesAsync(string relPath, CancellationToken ct = default)
        {
            using var resp = await _http.GetAsync(BaseUrl + relPath, ct);
            resp.EnsureSuccessStatusCode();
            return await resp.Content.ReadAsByteArrayAsync();
        }

        private static bool ValidateLanCertificate(HttpRequestMessage req, X509Certificate2 cert, X509Chain chain, SslPolicyErrors errors)
        {
            if (errors == SslPolicyErrors.None) return true;
            // Allow self-signed local LAN certificates (serve.py :8443 / Start-PICO-WiFi :443) only on private IPs / loopback.
            string host = req?.RequestUri?.Host ?? "";
            if (host.Equals("localhost", StringComparison.OrdinalIgnoreCase)) return true;
            if (IPAddress.TryParse(host, out IPAddress ip))
            {
                if (IPAddress.IsLoopback(ip)) return true;
                byte[] b = ip.GetAddressBytes();
                if (b.Length == 4)
                {
                    if (b[0] == 10) return true;
                    if (b[0] == 172 && b[1] >= 16 && b[1] <= 31) return true;
                    if (b[0] == 192 && b[1] == 168) return true;
                }
            }
            return false;
        }

        public void Dispose()
        {
            _http.Dispose();
        }
    }
}

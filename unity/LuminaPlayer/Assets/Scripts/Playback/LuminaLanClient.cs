using System;
using System.Collections.Generic;
using System.Net;
using System.Net.Http;
using System.Net.Security;
using System.Net.Sockets;
using System.Security.Cryptography.X509Certificates;
using System.Text;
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
    /// Optional LAN client for serve.py / Start-PICO-WiFi (:8765 HTTP / :8443 HTTPS)
    /// with fast 2.5s probe timeout, circuit-breaker reachability tracking, and UDP 18765
    /// auto-discovery (LUMINA-DIRECTOR-DISCOVER-V1).
    /// </summary>
    public sealed class LuminaLanClient : IDisposable
    {
        public const double DefaultProbeTimeoutSec = 2.5;

        public string BaseUrl { get; private set; }
        public bool IsReachable { get; private set; }
        public string LastError { get; private set; } = "";
        public string DiscoveredName { get; private set; } = "";

        private readonly HttpClient _http;
        private readonly HttpClient _probeHttp;

        public LuminaLanClient(string baseUrl)
        {
            BaseUrl = NormalizeBaseUrl(baseUrl);
            if (ServicePointManager.DefaultConnectionLimit < 16)
                ServicePointManager.DefaultConnectionLimit = 16;

            var handler = new HttpClientHandler
            {
                UseProxy = false,
                ServerCertificateCustomValidationCallback = ValidateLanCertificate
            };
            _http = new HttpClient(handler)
            {
                Timeout = TimeSpan.FromSeconds(15)
            };

            var probeHandler = new HttpClientHandler
            {
                UseProxy = false,
                ServerCertificateCustomValidationCallback = ValidateLanCertificate
            };
            _probeHttp = new HttpClient(probeHandler)
            {
                Timeout = TimeSpan.FromSeconds(DefaultProbeTimeoutSec)
            };
        }

        public static string NormalizeBaseUrl(string baseUrl)
        {
            string trimmed = (baseUrl ?? "http://127.0.0.1:8765").Trim().TrimEnd('/');
            if (string.IsNullOrEmpty(trimmed)) return "http://127.0.0.1:8765";
            if (!trimmed.StartsWith("http://", StringComparison.OrdinalIgnoreCase) &&
                !trimmed.StartsWith("https://", StringComparison.OrdinalIgnoreCase))
            {
                trimmed = "http://" + trimmed;
            }
            return trimmed;
        }

        public void SetBaseUrl(string baseUrl)
        {
            BaseUrl = NormalizeBaseUrl(baseUrl);
            IsReachable = false;
            LastError = "";
        }

        public void MarkUnreachable(string error)
        {
            IsReachable = false;
            LastError = error ?? "unreachable";
        }

        /// <summary>
        /// Sends a quick UDP 18765 broadcast/loopback probe matching director_hub.py DiscoveryBeacon
        /// and returns the first valid LAN server URL found within timeoutMs.
        /// </summary>
        public static async Task<LanDiscoveryBeaconResult> DiscoverUdpLanServerAsync(int timeoutMs = 1200, CancellationToken ct = default)
        {
            byte[] probe = Encoding.ASCII.GetBytes(LanDiscoveryParser.DiscoveryMagic);
            using var udp = new UdpClient(AddressFamily.InterNetwork);
            try
            {
                udp.EnableBroadcast = true;
                udp.Client.ReceiveTimeout = Math.Max(200, timeoutMs);

                try
                {
                    await udp.SendAsync(probe, probe.Length, new IPEndPoint(IPAddress.Broadcast, LanDiscoveryParser.DiscoveryUdpPort));
                }
                catch { /* broadcast may fail without Wi-Fi */ }

                try
                {
                    await udp.SendAsync(probe, probe.Length, new IPEndPoint(IPAddress.Loopback, LanDiscoveryParser.DiscoveryUdpPort));
                }
                catch { }

                using var deadlineCts = CancellationTokenSource.CreateLinkedTokenSource(ct);
                deadlineCts.CancelAfter(Math.Max(200, timeoutMs));

                while (!deadlineCts.IsCancellationRequested)
                {
                    Task<UdpReceiveResult> recvTask = udp.ReceiveAsync();
                    var delayTask = Task.Delay(Timeout.Infinite, deadlineCts.Token);
                    Task finished = await Task.WhenAny(recvTask, delayTask);
                    if (finished != recvTask) break;

                    UdpReceiveResult res = await recvTask;
                    string payload = Encoding.UTF8.GetString(res.Buffer);
                    var parsed = LanDiscoveryParser.ParseBeaconResponse(res.RemoteEndPoint.Address.ToString(), payload);
                    if (parsed.Valid) return parsed;
                }
            }
            catch
            {
                // UDP discovery is strictly best-effort and must never throw
            }
            return default;
        }

        /// <summary>
        /// Fast 2.5s health + catalog probe against the current BaseUrl.
        /// Updates IsReachable and trips the circuit breaker immediately on failure.
        /// </summary>
        public async Task<(bool ok, string defaultShowId, List<RemoteShowSummary> shows)> ProbeAndListShowsAsync(CancellationToken ct = default)
        {
            try
            {
                using var resp = await _probeHttp.GetAsync(BaseUrl + "/api/shows", ct);
                resp.EnsureSuccessStatusCode();
                string json = await resp.Content.ReadAsStringAsync();
                var parsed = ParseShowsResponse(json);
                IsReachable = parsed.shows.Count > 0;
                LastError = IsReachable ? "" : "empty shows list";
                return (IsReachable, parsed.defaultShowId, parsed.shows);
            }
            catch (OperationCanceledException) when (ct.IsCancellationRequested)
            {
                throw;
            }
            catch (Exception ex)
            {
                IsReachable = false;
                LastError = ex.Message;
                return (false, LuminaBundleManifest.DefaultShowIdFallback, new List<RemoteShowSummary>());
            }
        }

        public void SetDiscoveredName(string name)
        {
            DiscoveredName = name ?? "";
        }

        public async Task<(string defaultShowId, List<RemoteShowSummary> shows)> ListShowsAsync(CancellationToken ct = default)
        {
            string json = await GetStringAsync("/api/shows", ct);
            var parsed = ParseShowsResponse(json);
            IsReachable = parsed.shows.Count > 0;
            LastError = "";
            return parsed;
        }

        private static (string defaultShowId, List<RemoteShowSummary> shows) ParseShowsResponse(string json)
        {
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
            _probeHttp.Dispose();
        }
    }
}

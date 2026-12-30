using System;
using System.Collections.Generic;
using System.Globalization;
using System.Text;
using System.Text.RegularExpressions;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;

namespace Lumina.Core
{
    public enum DirectorClientState
    {
        Dormant = 0,
        Connecting = 1,
        Connected = 2,
        Reconnecting = 3
    }

    public sealed class DirectorShowEntry
    {
        public string Id = "";
        public string Title = "";
        public string StageId = "";
    }

    public sealed class DirectorCastEntry
    {
        public string Kind = "catalog";
        public string Id = "id01";
        public string Name = "";
        public string CastValue = "cat:id01";
        public bool Ready = true;
    }

    public sealed class DirectorRegisterResponse
    {
        public string DeviceId = "";
        public string Name = "";
        public long ServerTimeMs;
        public int Cursor;
    }

    public sealed class DirectorCommandEnvelope
    {
        public int CmdId;
        public int Seq;
        public string Action = "";
        public JObject Payload = new JObject();
    }

    public sealed class DirectorAckPayload
    {
        public int CmdId;
        public bool Ok;
        public string Status = "done";
        public string Message = "";
    }

    public sealed class DirectorTelemetrySnapshot
    {
        public string Phase = "cinema";
        public string DeviceMode = "desktop";
        public string ShowId = "";
        public string StageId = "cinema-lobby";
        public string ActorId = "id01";
        public string ActorName = "";
        public string CastValue = "cat:id01";
        public bool HasClock;
        public double ClockTime;
        public bool ClockPlaying;
        public bool ClockEnded;
        public double ClockDuration = 28.0;
        public double ClockIntroDuration;
        public double ClockAwakenAtSec = 6.0;
        public bool Standby;
        public bool IsInVr = true;
        public bool PalmMode;
        public bool Lens;
        public bool Sandbox;
        public bool Muted;
        public bool ReducedMotion;
        public bool KioskLock;
        public bool WaterReflection;
        public bool ActorFusion = true;
        public bool StageAtmosphere = true;
        public string QualityPreset = "balanced";
        public float QualityRenderScale = 0.85f;
        public int QualityMsaa = 4;
        public string QualityFoveation = "medium";
        public float Fps;
        public string LastError;
    }

    public readonly struct DirectorSseEvent
    {
        public readonly string EventType;
        public readonly string Data;
        public readonly string Id;

        public DirectorSseEvent(string eventType, string data, string id)
        {
            EventType = eventType ?? "message";
            Data = data ?? "";
            Id = id ?? "";
        }
    }

    /// <summary>
    /// Incremental Server-Sent Events (SSE) parser matching director_hub.py framing:
    ///   id: 3\n event: command\n data: {...}\n\n
    ///   : ping\n\n
    /// Handles arbitrary TCP chunk splits, LF / CRLF line endings, and multi-line data fields.
    /// </summary>
    public sealed class DirectorSseParser
    {
        private readonly StringBuilder _lineBuf = new StringBuilder(256);
        private readonly StringBuilder _dataBuf = new StringBuilder(512);
        private string _eventType = "";
        private string _eventId = "";
        private bool _hasData;

        public void Reset()
        {
            _lineBuf.Clear();
            _dataBuf.Clear();
            _eventType = "";
            _eventId = "";
            _hasData = false;
        }

        public List<DirectorSseEvent> Feed(string chunk)
        {
            var events = new List<DirectorSseEvent>();
            if (string.IsNullOrEmpty(chunk)) return events;

            for (int i = 0; i < chunk.Length; i++)
            {
                char ch = chunk[i];
                if (ch == '\r') continue;
                if (ch == '\n')
                {
                    string line = _lineBuf.ToString();
                    _lineBuf.Clear();
                    ProcessLine(line, events);
                }
                else
                {
                    _lineBuf.Append(ch);
                }
            }
            return events;
        }

        public bool FeedLine(string line, out DirectorSseEvent dispatched)
        {
            var list = new List<DirectorSseEvent>(1);
            ProcessLine((line ?? "").TrimEnd('\r'), list);
            if (list.Count > 0)
            {
                dispatched = list[0];
                return true;
            }
            dispatched = default;
            return false;
        }

        private void ProcessLine(string line, List<DirectorSseEvent> events)
        {
            if (line.Length == 0)
            {
                if (_hasData)
                {
                    string evName = string.IsNullOrEmpty(_eventType) ? "message" : _eventType;
                    events.Add(new DirectorSseEvent(evName, _dataBuf.ToString(), _eventId));
                }
                _dataBuf.Clear();
                _eventType = "";
                _eventId = "";
                _hasData = false;
                return;
            }

            if (line[0] == ':')
            {
                // SSE keepalive comment (e.g. ": ping")
                return;
            }

            int colon = line.IndexOf(':');
            string field = colon >= 0 ? line.Substring(0, colon) : line;
            string value = colon >= 0 ? line.Substring(colon + 1) : "";
            if (value.Length > 0 && value[0] == ' ') value = value.Substring(1);

            switch (field)
            {
                case "event":
                    _eventType = value;
                    break;
                case "id":
                    _eventId = value;
                    break;
                case "data":
                    if (_hasData) _dataBuf.Append('\n');
                    _dataBuf.Append(value);
                    _hasData = true;
                    break;
            }
        }
    }

    /// <summary>
    /// Pure C# protocol serializer, command deduplicator, cursor tracker, and exponential-backoff
    /// state machine for director_hub.py / ar/xr/premiere/remote-director.js parity.
    /// </summary>
    public sealed class DirectorProtocolStateMachine
    {
        public const int MaxPayloadBytes = 16384;
        public const int InitialBackoffMs = 1000;
        public const int MaxBackoffMs = 15000;

        private static readonly Regex ValidDeviceIdRegex = new Regex("^[A-Za-z0-9_-]{1,80}$", RegexOptions.Compiled);

        public string DeviceId { get; }
        public string AssignedName { get; private set; }
        public DirectorClientState State { get; private set; } = DirectorClientState.Dormant;
        public int Cursor { get; private set; }
        public int ConsecutiveFailures { get; private set; }
        public int LastProcessedSeq { get; private set; }
        public string LastCommandAction { get; private set; } = "";
        public int ExecutedCommandCount { get; private set; }
        public string LastError { get; private set; } = "";

        private bool _hasCursor;

        public DirectorProtocolStateMachine(string deviceId, string initialName = "")
        {
            DeviceId = SanitizeDeviceId(deviceId);
            AssignedName = SanitizeDisplayName(initialName);
        }

        public static string SanitizeDeviceId(string raw)
        {
            if (!string.IsNullOrWhiteSpace(raw))
            {
                var sb = new StringBuilder(Math.Min(80, raw.Length));
                for (int i = 0; i < raw.Length && sb.Length < 80; i++)
                {
                    char c = raw[i];
                    if ((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') ||
                        (c >= '0' && c <= '9') || c == '_' || c == '-')
                    {
                        sb.Append(c);
                    }
                    else if (c == ' ' || c == '.')
                    {
                        sb.Append('-');
                    }
                }
                string cleaned = sb.ToString();
                if (ValidDeviceIdRegex.IsMatch(cleaned)) return cleaned;
            }
            return "lumina-" + Guid.NewGuid().ToString("N").Substring(0, 12);
        }

        public static bool IsValidDeviceId(string id) =>
            !string.IsNullOrEmpty(id) && ValidDeviceIdRegex.IsMatch(id);

        public static string SanitizeDisplayName(string name)
        {
            if (string.IsNullOrWhiteSpace(name)) return "";
            string trimmed = name.Trim();
            return trimmed.Length > 48 ? trimmed.Substring(0, 48) : trimmed;
        }

        public static string NormalizeBaseUrl(string baseUrl)
        {
            string norm = (baseUrl ?? "http://127.0.0.1:8765").Trim().TrimEnd('/');
            if (string.IsNullOrEmpty(norm)) return "http://127.0.0.1:8765";
            if (!norm.StartsWith("http://", StringComparison.OrdinalIgnoreCase) &&
                !norm.StartsWith("https://", StringComparison.OrdinalIgnoreCase))
            {
                norm = "http://" + norm;
            }
            return norm;
        }

        public static string BuildRegisterUrl(string baseUrl) =>
            NormalizeBaseUrl(baseUrl) + "/ar/api/director/devices/register";

        public static string BuildCommandsSseUrl(string baseUrl, string deviceId, int sinceCursor) =>
            $"{NormalizeBaseUrl(baseUrl)}/ar/api/director/devices/{Uri.EscapeDataString(deviceId)}/commands?since={Math.Max(0, sinceCursor)}";

        public static string BuildTelemetryUrl(string baseUrl, string deviceId) =>
            $"{NormalizeBaseUrl(baseUrl)}/ar/api/director/devices/{Uri.EscapeDataString(deviceId)}/telemetry";

        public static string BuildAckUrl(string baseUrl, string deviceId) =>
            $"{NormalizeBaseUrl(baseUrl)}/ar/api/director/devices/{Uri.EscapeDataString(deviceId)}/ack";

        public static int ComputeBackoffDelayMs(int consecutiveFailures)
        {
            if (consecutiveFailures <= 0) return 0;
            int shift = Math.Min(5, consecutiveFailures - 1);
            int delay = InitialBackoffMs * (1 << shift);
            return Math.Min(MaxBackoffMs, delay);
        }

        public void MarkDormant()
        {
            State = DirectorClientState.Dormant;
            ConsecutiveFailures = 0;
            LastError = "";
        }

        public void MarkConnecting()
        {
            State = ConsecutiveFailures > 0 ? DirectorClientState.Reconnecting : DirectorClientState.Connecting;
        }

        public void ApplyRegistration(DirectorRegisterResponse response)
        {
            if (response == null) throw new ArgumentNullException(nameof(response));
            if (!string.IsNullOrWhiteSpace(response.Name))
                AssignedName = SanitizeDisplayName(response.Name);

            // Match remote-director.js: keep local cursor across reconnects unless the hub restarted (lower cursor).
            int serverCursor = Math.Max(0, response.Cursor);
            if (!_hasCursor)
            {
                Cursor = serverCursor;
                LastProcessedSeq = serverCursor;
                _hasCursor = true;
            }
            else if (serverCursor < Cursor)
            {
                Cursor = serverCursor;
                LastProcessedSeq = serverCursor;
            }
            else
            {
                Cursor = Math.Min(Cursor, serverCursor);
            }
        }

        public void MarkStreamOpened()
        {
            State = DirectorClientState.Connected;
            ConsecutiveFailures = 0;
            LastError = "";
        }

        public void UpdateAssignedName(string nextName)
        {
            if (!string.IsNullOrWhiteSpace(nextName))
                AssignedName = SanitizeDisplayName(nextName);
        }

        public int RecordFailure(string error)
        {
            ConsecutiveFailures++;
            LastError = error ?? "connection lost";
            State = DirectorClientState.Reconnecting;
            return ComputeBackoffDelayMs(ConsecutiveFailures);
        }

        /// <summary>
        /// Validates sequence monotonicity and deduplicates replayed SSE commands.
        /// Returns true if the command is fresh and should be executed.
        /// </summary>
        public bool TryAcceptCommand(DirectorCommandEnvelope cmd)
        {
            if (cmd == null || string.IsNullOrWhiteSpace(cmd.Action)) return false;
            if (cmd.Seq > 0 && cmd.Seq <= LastProcessedSeq) return false;

            if (cmd.Seq > 0)
            {
                LastProcessedSeq = cmd.Seq;
                Cursor = cmd.Seq;
            }
            LastCommandAction = cmd.Action;
            ExecutedCommandCount++;
            return true;
        }

        public static DirectorRegisterResponse ParseRegisterResponse(string json)
        {
            if (string.IsNullOrWhiteSpace(json))
                throw new FormatException("Empty register response JSON.");
            var obj = JObject.Parse(json);
            return new DirectorRegisterResponse
            {
                DeviceId = obj.Value<string>("deviceId") ?? "",
                Name = obj.Value<string>("name") ?? "",
                ServerTimeMs = obj.Value<long?>("serverTime") ?? 0,
                Cursor = obj.Value<int?>("cursor") ?? 0
            };
        }

        public static bool TryParseCommandEnvelope(string json, out DirectorCommandEnvelope envelope)
        {
            envelope = null;
            if (string.IsNullOrWhiteSpace(json)) return false;
            try
            {
                var obj = JObject.Parse(json);
                string action = (obj.Value<string>("action") ?? "").Trim();
                if (string.IsNullOrEmpty(action)) return false;
                int seq = obj.Value<int?>("seq") ?? 0;
                int cmdId = obj.Value<int?>("cmdId") ?? seq;
                var payload = obj["payload"] as JObject ?? new JObject();
                envelope = new DirectorCommandEnvelope
                {
                    CmdId = cmdId,
                    Seq = seq > 0 ? seq : cmdId,
                    Action = action,
                    Payload = payload
                };
                return true;
            }
            catch
            {
                return false;
            }
        }

        public static string SerializeRegisterPayload(
            string deviceId,
            string deviceName,
            string userAgent,
            bool isXr,
            bool hasOfflineBundle,
            string platformTag,
            IReadOnlyList<DirectorCastEntry> localCasts,
            IReadOnlyList<DirectorShowEntry> availableShows)
        {
            var obj = new JObject
            {
                ["deviceId"] = SanitizeDeviceId(deviceId),
                ["name"] = SanitizeDisplayName(deviceName),
                ["userAgent"] = string.IsNullOrWhiteSpace(userAgent) ? "LuminaNative/Unity6" : userAgent.Trim(),
                ["capabilities"] = new JObject
                {
                    ["xr"] = isXr,
                    ["offline"] = hasOfflineBundle,
                    ["native"] = true,
                    ["platform"] = string.IsNullOrWhiteSpace(platformTag) ? (isXr ? "pico" : "pc") : platformTag
                }
            };

            var castsArr = new JArray();
            if (localCasts != null)
            {
                for (int i = 0; i < localCasts.Count && i < 16; i++)
                {
                    var c = localCasts[i];
                    if (c == null) continue;
                    castsArr.Add(new JObject
                    {
                        ["kind"] = c.Kind ?? "catalog",
                        ["id"] = c.Id ?? "",
                        ["name"] = string.IsNullOrEmpty(c.Name) ? (c.Id ?? "") : c.Name,
                        ["castValue"] = string.IsNullOrEmpty(c.CastValue) ? ("cat:" + (c.Id ?? "")) : c.CastValue,
                        ["ready"] = c.Ready
                    });
                }
            }
            obj["localCasts"] = castsArr;

            var showsArr = new JArray();
            if (availableShows != null)
            {
                int limit = Math.Min(availableShows.Count, 64);
                for (int i = 0; i < limit; i++)
                {
                    var s = availableShows[i];
                    if (s == null || string.IsNullOrWhiteSpace(s.Id)) continue;
                    showsArr.Add(new JObject
                    {
                        ["id"] = Truncate(s.Id, 80),
                        ["title"] = Truncate(string.IsNullOrEmpty(s.Title) ? s.Id : s.Title, 80),
                        ["stageId"] = Truncate(string.IsNullOrEmpty(s.StageId) ? s.Id : s.StageId, 80)
                    });
                }
            }
            obj["availableShows"] = showsArr;

            string json = obj.ToString(Formatting.None);
            if (Encoding.UTF8.GetByteCount(json) > MaxPayloadBytes)
            {
                // Trim show list conservatively to guarantee director_hub.py 16 KiB body limit
                while (showsArr.Count > 8 && Encoding.UTF8.GetByteCount(json) > MaxPayloadBytes - 256)
                {
                    showsArr.RemoveAt(showsArr.Count - 1);
                    json = obj.ToString(Formatting.None);
                }
            }
            return json;
        }

        public static string SerializeTelemetryPayload(DirectorTelemetrySnapshot snap, IReadOnlyList<DirectorCastEntry> localCasts = null)
        {
            snap ??= new DirectorTelemetrySnapshot();
            var obj = new JObject
            {
                ["phase"] = string.IsNullOrEmpty(snap.Phase) ? "cinema" : snap.Phase,
                ["deviceMode"] = string.IsNullOrEmpty(snap.DeviceMode) ? "desktop" : snap.DeviceMode,
                ["showId"] = snap.ShowId ?? "",
                ["stageId"] = string.IsNullOrEmpty(snap.StageId) ? "cinema-lobby" : snap.StageId,
                ["actorId"] = snap.ActorId ?? "id01",
                ["actorName"] = snap.ActorName ?? "",
                ["castValue"] = string.IsNullOrEmpty(snap.CastValue) ? "cat:id01" : snap.CastValue,
                ["flags"] = new JObject
                {
                    ["standby"] = snap.Standby,
                    ["isInVr"] = snap.IsInVr,
                    ["palmMode"] = snap.PalmMode,
                    ["lens"] = snap.Lens,
                    ["sandbox"] = snap.Sandbox,
                    ["muted"] = snap.Muted,
                    ["reducedMotion"] = snap.ReducedMotion,
                    ["kioskLock"] = snap.KioskLock,
                    ["waterReflection"] = snap.WaterReflection,
                    ["actorFusion"] = snap.ActorFusion,
                    ["stageAtmosphere"] = snap.StageAtmosphere
                },
                ["quality"] = new JObject
                {
                    ["preset"] = string.IsNullOrEmpty(snap.QualityPreset) ? "balanced" : snap.QualityPreset,
                    ["renderScale"] = SafeRound(snap.QualityRenderScale, 2),
                    ["msaa"] = Math.Max(1, snap.QualityMsaa),
                    ["foveation"] = string.IsNullOrEmpty(snap.QualityFoveation) ? "medium" : snap.QualityFoveation
                },
                ["fps"] = (int)Math.Round(SafeFinite(snap.Fps, 0f)),
                ["lastError"] = string.IsNullOrEmpty(snap.LastError) ? null : snap.LastError
            };

            if (snap.HasClock)
            {
                obj["clock"] = new JObject
                {
                    ["time"] = SafeRound(snap.ClockTime, 3),
                    ["playing"] = snap.ClockPlaying,
                    ["ended"] = snap.ClockEnded,
                    ["duration"] = SafeRound(snap.ClockDuration, 3),
                    ["introDuration"] = SafeRound(snap.ClockIntroDuration, 3),
                    ["awakenAtSec"] = SafeRound(snap.ClockAwakenAtSec, 3)
                };
            }
            else
            {
                obj["clock"] = null;
            }

            if (localCasts != null && localCasts.Count > 0)
            {
                var castsArr = new JArray();
                for (int i = 0; i < localCasts.Count && i < 16; i++)
                {
                    var c = localCasts[i];
                    if (c == null) continue;
                    castsArr.Add(new JObject
                    {
                        ["kind"] = c.Kind ?? "catalog",
                        ["id"] = c.Id ?? "",
                        ["name"] = string.IsNullOrEmpty(c.Name) ? (c.Id ?? "") : c.Name,
                        ["castValue"] = string.IsNullOrEmpty(c.CastValue) ? ("cat:" + (c.Id ?? "")) : c.CastValue,
                        ["ready"] = c.Ready
                    });
                }
                obj["localCasts"] = castsArr;
            }

            return obj.ToString(Formatting.None);
        }

        public static string SerializeAckPayload(DirectorAckPayload ack)
        {
            ack ??= new DirectorAckPayload();
            var obj = new JObject
            {
                ["cmdId"] = ack.CmdId,
                ["ok"] = ack.Ok,
                ["status"] = string.IsNullOrEmpty(ack.Status) ? (ack.Ok ? "done" : "error") : ack.Status,
                ["message"] = Truncate(ack.Message ?? (ack.Ok ? "已执行" : "执行失败"), 200)
            };
            return obj.ToString(Formatting.None);
        }

        public static string NormalizeActionName(string raw)
        {
            if (string.IsNullOrWhiteSpace(raw)) return "";
            string s = raw.Trim();
            // Canonicalize snake_case / kebab-case / camelCase to lowercase compact key for robust dispatch
            var sb = new StringBuilder(s.Length);
            for (int i = 0; i < s.Length; i++)
            {
                char c = s[i];
                if (c == '_' || c == '-') continue;
                sb.Append(char.ToLowerInvariant(c));
            }
            return sb.ToString();
        }

        public static string ReadStringField(JObject payload, params string[] keys)
        {
            if (payload == null || keys == null) return null;
            for (int i = 0; i < keys.Length; i++)
            {
                string val = payload.Value<string>(keys[i]);
                if (!string.IsNullOrWhiteSpace(val)) return val.Trim();
            }
            return null;
        }

        public static bool? ReadBoolField(JObject payload, params string[] keys)
        {
            if (payload == null || keys == null) return null;
            for (int i = 0; i < keys.Length; i++)
            {
                JToken tok = payload[keys[i]];
                if (tok != null && tok.Type == JTokenType.Boolean)
                    return tok.Value<bool>();
            }
            return null;
        }

        public static double? ReadDoubleField(JObject payload, params string[] keys)
        {
            if (payload == null || keys == null) return null;
            for (int i = 0; i < keys.Length; i++)
            {
                JToken tok = payload[keys[i]];
                if (tok == null) continue;
                if (tok.Type == JTokenType.Float || tok.Type == JTokenType.Integer)
                {
                    double v = tok.Value<double>();
                    if (double.IsFinite(v)) return v;
                }
                else if (tok.Type == JTokenType.String &&
                         double.TryParse(tok.Value<string>(), NumberStyles.Float, CultureInfo.InvariantCulture, out double parsed) &&
                         double.IsFinite(parsed))
                {
                    return parsed;
                }
            }
            return null;
        }

        private static double SafeFinite(double v, double fallback) =>
            double.IsNaN(v) || double.IsInfinity(v) ? fallback : v;

        private static double SafeRound(double v, int digits) =>
            Math.Round(SafeFinite(v, 0.0), digits);

        private static string Truncate(string s, int maxLen)
        {
            if (string.IsNullOrEmpty(s)) return "";
            return s.Length <= maxLen ? s : s.Substring(0, maxLen);
        }
    }
}

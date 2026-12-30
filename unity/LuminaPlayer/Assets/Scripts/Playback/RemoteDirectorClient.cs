using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.IO;
using System.Net;
using System.Net.Http;
using System.Net.Security;
using System.Security.Cryptography.X509Certificates;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using Lumina.Core;
using Newtonsoft.Json.Linq;
using UnityEngine;
using UnityEngine.XR;

namespace Lumina.Playback
{
    /// <summary>
    /// Native Unity 6 runtime client for serve.py / director_hub.py Remote Director protocol.
    /// - Strictly dormant (0 sockets, 0 background tasks, 0 Update overhead) when running offline.
    /// - Automatically registers on LAN connect, maintains an SSE command stream + periodic telemetry heartbeat,
    ///   executes remote commands sequentially on the Unity main thread, posts ACK + immediate state push,
    ///   and reconnects with exponential backoff on disconnect.
    /// - Cleanly cancels & disposes all HTTP streams on Quit/Destroy (0 zombie threads, 0 abort_threads).
    /// </summary>
    public sealed class RemoteDirectorClient : MonoBehaviour
    {
        public ShowPlayerController controller;

        public event Action<bool, string> OnConnectionStatusChanged;

        public bool IsConnected => _protocol != null && _protocol.State == DirectorClientState.Connected;
        public DirectorClientState ConnectionState => _protocol != null ? _protocol.State : DirectorClientState.Dormant;
        public string ClientId => _protocol?.DeviceId ?? "";
        public string DeviceName => _protocol?.AssignedName ?? "";
        public string LastCommandAction => _protocol?.LastCommandAction ?? "";
        public int LastCommandSeq => _protocol?.LastProcessedSeq ?? 0;
        public int ExecutedCommandCount => _protocol?.ExecutedCommandCount ?? 0;
        public string BaseUrl => _baseUrl ?? "";

        private DirectorProtocolStateMachine _protocol;
        private readonly ConcurrentQueue<DirectorCommandEnvelope> _pendingCommands = new ConcurrentQueue<DirectorCommandEnvelope>();
        private readonly object _snapshotLock = new object();

        private string _baseUrl = "";
        private string _initialDeviceName = "";
        private string _userAgent = "";
        private string _platformTag = "pc";
        private CancellationTokenSource _sessionCts;
        private HttpClient _postHttp;
        private HttpClient _sseHttp;
        private HttpResponseMessage _activeSseResponse;
        private Task _sessionTask;
        private bool _executingCommand;
        private bool _lastReportedConnected;
        private string _lastReportedStatus = "";
        private float _nextSnapshotRefreshTime;
        private bool _forceImmediateTelemetry;

        private DirectorTelemetrySnapshot _latestSnapshot = new DirectorTelemetrySnapshot();
        private List<DirectorShowEntry> _cachedShows = new List<DirectorShowEntry>();
        private List<DirectorCastEntry> _cachedCasts = new List<DirectorCastEntry>();

        private void Awake()
        {
            if (controller == null)
                controller = GetComponent<ShowPlayerController>();

            bool isAndroid = Application.platform == RuntimePlatform.Android;
            _platformTag = isAndroid ? "pico" : "pc";
            string model = string.IsNullOrWhiteSpace(SystemInfo.deviceModel) ? (isAndroid ? "PICO" : "PC") : SystemInfo.deviceModel.Trim();
            string devName = string.IsNullOrWhiteSpace(SystemInfo.deviceName) ? model : SystemInfo.deviceName.Trim();
            _initialDeviceName = isAndroid ? $"PICO · {model}" : $"Lumina PC · {devName}";
            _userAgent = $"LuminaNative/Unity6 ({Application.platform}; {model})";

            string persistedId = PlayerPrefs.GetString("LuminaDirectorDeviceId", "");
            if (string.IsNullOrWhiteSpace(persistedId) || !DirectorProtocolStateMachine.IsValidDeviceId(persistedId))
            {
                persistedId = DirectorProtocolStateMachine.SanitizeDeviceId(
                    $"unity-{_platformTag}-{Guid.NewGuid().ToString("N").Substring(0, 8)}");
                PlayerPrefs.SetString("LuminaDirectorDeviceId", persistedId);
                PlayerPrefs.Save();
            }
            _protocol = new DirectorProtocolStateMachine(persistedId, _initialDeviceName);
        }

        private void OnApplicationQuit()
        {
            Disconnect();
        }

        private void OnDestroy()
        {
            Disconnect();
        }

        /// <summary>
        /// Attaches to a reachable LAN serve.py endpoint. Safe to call repeatedly when LAN URL changes.
        /// Never called during pure offline boot.
        /// </summary>
        public void AttachToLan(string baseUrl)
        {
            if (string.IsNullOrWhiteSpace(baseUrl)) return;
            string norm = DirectorProtocolStateMachine.NormalizeBaseUrl(baseUrl);
            if (_sessionCts != null && !_sessionCts.IsCancellationRequested &&
                string.Equals(_baseUrl, norm, StringComparison.OrdinalIgnoreCase))
            {
                RefreshMainThreadSnapshot();
                _forceImmediateTelemetry = true;
                return;
            }

            Disconnect();
            _baseUrl = norm;
            RefreshMainThreadSnapshot();

            _sessionCts = new CancellationTokenSource();
            _postHttp = CreateLanHttpClient(TimeSpan.FromSeconds(5));
            _sseHttp = CreateLanHttpClient(Timeout.InfiniteTimeSpan);
            _protocol.MarkConnecting();
            NotifyStatusIfChanged();

            CancellationToken ct = _sessionCts.Token;
            _sessionTask = Task.Run(() => RunSessionLoopAsync(norm, ct), ct);
            Debug.Log($"[Lumina.Director] Attached to LAN hub {norm} (deviceId={_protocol.DeviceId}, name={_initialDeviceName})");
        }

        public void Disconnect()
        {
            var cts = _sessionCts;
            _sessionCts = null;
            if (cts != null)
            {
                try { cts.Cancel(); } catch { }
            }

            var sseResp = Interlocked.Exchange(ref _activeSseResponse, null);
            if (sseResp != null)
            {
                try { sseResp.Dispose(); } catch { }
            }

            var sse = _sseHttp;
            _sseHttp = null;
            if (sse != null)
            {
                try { sse.CancelPendingRequests(); sse.Dispose(); } catch { }
            }

            var post = _postHttp;
            _postHttp = null;
            if (post != null)
            {
                try { post.CancelPendingRequests(); post.Dispose(); } catch { }
            }

            var task = _sessionTask;
            _sessionTask = null;
            if (task != null && !task.IsCompleted)
            {
                try { task.Wait(250); } catch { }
            }

            cts?.Dispose();
            while (_pendingCommands.TryDequeue(out _)) { }
            _executingCommand = false;
            _protocol?.MarkDormant();
            NotifyStatusIfChanged();
        }

        private void Update()
        {
            if (_sessionCts == null) return;

            NotifyStatusIfChanged();

            if (Time.unscaledTime >= _nextSnapshotRefreshTime)
            {
                _nextSnapshotRefreshTime = Time.unscaledTime + 0.35f;
                RefreshMainThreadSnapshot();
            }

            if (!_executingCommand && _pendingCommands.TryDequeue(out DirectorCommandEnvelope cmd))
            {
                _executingCommand = true;
                _ = ExecuteCommandOnMainThreadAsync(cmd);
            }
        }

        private void NotifyStatusIfChanged()
        {
            if (_protocol == null) return;
            bool conn = _protocol.State == DirectorClientState.Connected;
            string status = _protocol.State switch
            {
                DirectorClientState.Connected => $"导播台在线 ({_protocol.AssignedName})",
                DirectorClientState.Connecting => "导播台连接中...",
                DirectorClientState.Reconnecting => "导播台重连中...",
                _ => ""
            };
            if (conn != _lastReportedConnected || !string.Equals(status, _lastReportedStatus, StringComparison.Ordinal))
            {
                _lastReportedConnected = conn;
                _lastReportedStatus = status;
                OnConnectionStatusChanged?.Invoke(conn, status);
            }
        }

        private void RefreshMainThreadSnapshot()
        {
            var ctrl = controller;
            if (ctrl == null) return;

            OpeningFrameState op = ctrl.LastOpening;
            bool inOpening = !ctrl.InCinemaLobby && !ctrl.IsStandby && op.HasPrologue;
            string phase = ctrl.InCinemaLobby ? "cinema"
                : ctrl.IsStandby ? "standby"
                : inOpening ? "intro"
                : ctrl.IsPlaying ? "playing" : "paused";

            var qs = ctrl.CurrentQualitySettings;
            var snap = new DirectorTelemetrySnapshot
            {
                Phase = phase,
                DeviceMode = XRSettings.isDeviceActive ? "xr" : "desktop",
                ShowId = ctrl.CurrentShowId,
                StageId = ctrl.InCinemaLobby ? "cinema-lobby" : ctrl.CurrentStageId,
                ActorId = ctrl.ActiveActorId,
                ActorName = ctrl.ActiveActorName,
                CastValue = "cat:" + ctrl.ActiveActorId,
                HasClock = !ctrl.InCinemaLobby,
                ClockTime = ctrl.PlaybackClock,
                ClockPlaying = !ctrl.InCinemaLobby && !ctrl.IsStandby && ctrl.IsPlaying,
                ClockEnded = false,
                ClockDuration = ctrl.ActiveDurationSec,
                ClockIntroDuration = op.PrologueDurationSec,
                ClockAwakenAtSec = ctrl.AwakenAtSec,
                Standby = ctrl.IsStandby,
                IsInVr = ctrl.InVrMode,
                PalmMode = ctrl.interactionController != null && ctrl.interactionController.PalmModeActive,
                Lens = ctrl.interactionController != null && ctrl.interactionController.XrayMode != 0,
                Sandbox = (ctrl.lotusRelic != null && ctrl.lotusRelic.IsActive) ||
                          (ctrl.propManager != null && ctrl.propManager.ShowcaseTableActive),
                Muted = ctrl.IsMuted,
                ReducedMotion = ctrl.ReducedMotion,
                KioskLock = false,
                WaterReflection = ctrl.waterReflectionEnabled,
                ActorFusion = ctrl.actorFusionEnabled,
                StageAtmosphere = ctrl.StageAtmosphereEnabled,
                QualityPreset = GraphicsQualityConfig.GetPresetKey(ctrl.ActiveQualityPreset),
                QualityRenderScale = qs.RenderScale,
                QualityMsaa = qs.MsaaSamples,
                QualityFoveation = GraphicsQualityConfig.GetFoveationKey(qs.Foveation),
                Fps = ctrl.SmoothedFps,
                LastError = null
            };

            var shows = new List<DirectorShowEntry>();
            var avail = ctrl.AvailableShows;
            if (avail != null)
            {
                for (int i = 0; i < avail.Count; i++)
                {
                    if (avail[i] == null) continue;
                    shows.Add(new DirectorShowEntry
                    {
                        Id = avail[i].Id ?? "",
                        Title = avail[i].Title ?? avail[i].Id ?? "",
                        StageId = avail[i].StageId ?? avail[i].Id ?? ""
                    });
                }
            }

            var casts = new List<DirectorCastEntry>
            {
                new DirectorCastEntry { Kind = "catalog", Id = "id01", Name = "古典舞 · ID01", CastValue = "cat:id01", Ready = true }
            };
            if (!string.Equals(ctrl.ActiveActorId, "id01", StringComparison.OrdinalIgnoreCase))
            {
                casts.Add(new DirectorCastEntry
                {
                    Kind = "catalog",
                    Id = ctrl.ActiveActorId,
                    Name = string.IsNullOrWhiteSpace(ctrl.ActiveActorName) ? ctrl.ActiveActorId : ctrl.ActiveActorName,
                    CastValue = "cat:" + ctrl.ActiveActorId,
                    Ready = true
                });
            }

            lock (_snapshotLock)
            {
                _latestSnapshot = snap;
                _cachedShows = shows;
                _cachedCasts = casts;
            }
        }

        private async Task RunSessionLoopAsync(string baseUrl, CancellationToken ct)
        {
            while (!ct.IsCancellationRequested)
            {
                try
                {
                    _protocol.MarkConnecting();
                    List<DirectorShowEntry> shows;
                    List<DirectorCastEntry> casts;
                    bool isXr;
                    bool hasOffline;
                    lock (_snapshotLock)
                    {
                        shows = new List<DirectorShowEntry>(_cachedShows);
                        casts = new List<DirectorCastEntry>(_cachedCasts);
                        isXr = _latestSnapshot.DeviceMode == "xr";
                        hasOffline = controller != null && controller.OfflineBundleLoaded;
                    }

                    string regBody = DirectorProtocolStateMachine.SerializeRegisterPayload(
                        _protocol.DeviceId,
                        string.IsNullOrEmpty(_protocol.AssignedName) ? _initialDeviceName : _protocol.AssignedName,
                        _userAgent,
                        isXr,
                        hasOffline,
                        _platformTag,
                        casts,
                        shows);

                    string regJson = await PostJsonAsync(
                        DirectorProtocolStateMachine.BuildRegisterUrl(baseUrl), regBody, ct);
                    var regResp = DirectorProtocolStateMachine.ParseRegisterResponse(regJson);
                    _protocol.ApplyRegistration(regResp);

                    using var linkedCts = CancellationTokenSource.CreateLinkedTokenSource(ct);
                    Task heartbeatTask = RunHeartbeatLoopAsync(baseUrl, linkedCts.Token);
                    try
                    {
                        await RunCommandSseStreamAsync(baseUrl, linkedCts.Token);
                    }
                    finally
                    {
                        try { linkedCts.Cancel(); } catch { }
                        try { await heartbeatTask; } catch { }
                    }
                }
                catch (OperationCanceledException) when (ct.IsCancellationRequested)
                {
                    break;
                }
                catch (Exception ex)
                {
                    if (ct.IsCancellationRequested) break;
                    int backoffMs = _protocol.RecordFailure(ex.Message);
                    Debug.LogWarning($"[Lumina.Director] Disconnected ({ex.Message}); retrying in {backoffMs}ms...");
                    try { await Task.Delay(backoffMs, ct); }
                    catch (OperationCanceledException) { break; }
                }
            }
        }

        private async Task RunCommandSseStreamAsync(string baseUrl, CancellationToken ct)
        {
            var client = _sseHttp;
            if (client == null) return;

            string sseUrl = DirectorProtocolStateMachine.BuildCommandsSseUrl(baseUrl, _protocol.DeviceId, _protocol.Cursor);
            using var req = new HttpRequestMessage(HttpMethod.Get, sseUrl);
            req.Headers.Accept.ParseAdd("text/event-stream");
            if (_protocol.Cursor > 0)
                req.Headers.TryAddWithoutValidation("Last-Event-ID", _protocol.Cursor.ToString());

            using var resp = await client.SendAsync(req, HttpCompletionOption.ResponseHeadersRead, ct);
            resp.EnsureSuccessStatusCode();
            Interlocked.Exchange(ref _activeSseResponse, resp);
            using var cancelReg = ct.Register(() =>
            {
                try { resp.Dispose(); } catch { }
            });

            try
            {
                _protocol.MarkStreamOpened();
                _forceImmediateTelemetry = true;
                Debug.Log($"[Lumina.Director] Connected SSE command stream (deviceId={_protocol.DeviceId}, name={_protocol.AssignedName}, cursor={_protocol.Cursor})");

                using Stream stream = await resp.Content.ReadAsStreamAsync();
                using var reader = new StreamReader(stream, Encoding.UTF8, detectEncodingFromByteOrderMarks: false, bufferSize: 2048);
                var parser = new DirectorSseParser();
                char[] buf = new char[1024];

                while (!ct.IsCancellationRequested)
                {
                    int read = await reader.ReadAsync(buf, 0, buf.Length);
                    if (read <= 0) break;

                    var events = parser.Feed(new string(buf, 0, read));
                    for (int i = 0; i < events.Count; i++)
                    {
                        HandleSseEvent(events[i]);
                    }
                }
            }
            finally
            {
                Interlocked.CompareExchange(ref _activeSseResponse, null, resp);
            }
        }

        private void HandleSseEvent(DirectorSseEvent ev)
        {
            if (string.Equals(ev.EventType, "device", StringComparison.OrdinalIgnoreCase))
            {
                try
                {
                    var obj = JObject.Parse(ev.Data);
                    string nextName = obj.Value<string>("name");
                    if (!string.IsNullOrWhiteSpace(nextName))
                        _protocol.UpdateAssignedName(nextName);
                }
                catch { }
                return;
            }

            if (string.Equals(ev.EventType, "command", StringComparison.OrdinalIgnoreCase))
            {
                if (DirectorProtocolStateMachine.TryParseCommandEnvelope(ev.Data, out var cmd))
                {
                    if (_protocol.TryAcceptCommand(cmd))
                    {
                        _pendingCommands.Enqueue(cmd);
                    }
                }
            }
        }

        private async Task RunHeartbeatLoopAsync(string baseUrl, CancellationToken ct)
        {
            // Push initial telemetry right away, then periodically every 1.2s (or immediately on command ACK)
            double nextSendAt = 0.0;
            var sw = System.Diagnostics.Stopwatch.StartNew();

            while (!ct.IsCancellationRequested)
            {
                double now = sw.Elapsed.TotalSeconds;
                bool immediate = _forceImmediateTelemetry;
                if (immediate || now >= nextSendAt)
                {
                    _forceImmediateTelemetry = false;
                    DirectorTelemetrySnapshot snap;
                    List<DirectorCastEntry> casts;
                    lock (_snapshotLock)
                    {
                        snap = _latestSnapshot;
                        casts = _cachedCasts;
                    }
                    string body = DirectorProtocolStateMachine.SerializeTelemetryPayload(snap, casts);
                    await PostJsonAsync(DirectorProtocolStateMachine.BuildTelemetryUrl(baseUrl, _protocol.DeviceId), body, ct);
                    nextSendAt = sw.Elapsed.TotalSeconds + (snap.Phase == "cinema" ? 1.8 : 1.0);
                }
                await Task.Delay(120, ct);
            }
        }

        private async Task ExecuteCommandOnMainThreadAsync(DirectorCommandEnvelope cmd)
        {
            var ack = new DirectorAckPayload { CmdId = cmd.CmdId, Ok = true, Status = "done", Message = "已执行" };
            try
            {
                string msg = await DispatchCommandAsync(cmd);
                if (!string.IsNullOrWhiteSpace(msg)) ack.Message = msg;
            }
            catch (Exception ex)
            {
                ack.Ok = false;
                ack.Status = "error";
                ack.Message = ex.Message;
                Debug.LogWarning($"[Lumina.Director] Command '{cmd.Action}' (seq={cmd.Seq}) failed: {ex.Message}");
            }
            finally
            {
                RefreshMainThreadSnapshot();
                _forceImmediateTelemetry = true;
                _executingCommand = false;
            }

            // Send ACK & push fresh telemetry snapshot asynchronously
            var cts = _sessionCts;
            string url = _baseUrl;
            if (cts != null && !cts.IsCancellationRequested && !string.IsNullOrEmpty(url))
            {
                try
                {
                    string ackJson = DirectorProtocolStateMachine.SerializeAckPayload(ack);
                    await PostJsonAsync(DirectorProtocolStateMachine.BuildAckUrl(url, _protocol.DeviceId), ackJson, cts.Token);
                    DirectorTelemetrySnapshot snap;
                    List<DirectorCastEntry> casts;
                    lock (_snapshotLock)
                    {
                        snap = _latestSnapshot;
                        casts = _cachedCasts;
                    }
                    string telJson = DirectorProtocolStateMachine.SerializeTelemetryPayload(snap, casts);
                    await PostJsonAsync(DirectorProtocolStateMachine.BuildTelemetryUrl(url, _protocol.DeviceId), telJson, cts.Token);
                }
                catch (OperationCanceledException) { }
                catch (Exception ex)
                {
                    Debug.LogWarning($"[Lumina.Director] ACK/telemetry push failed: {ex.Message}");
                }
            }
        }

        private async Task<string> DispatchCommandAsync(DirectorCommandEnvelope cmd)
        {
            var ctrl = controller;
            if (ctrl == null) throw new InvalidOperationException("播放器未就绪");

            string key = DirectorProtocolStateMachine.NormalizeActionName(cmd.Action);
            JObject p = cmd.Payload ?? new JObject();
            Debug.Log($"[Lumina.Director] Executing remote command seq={cmd.Seq} action='{cmd.Action}' payload={p.ToString(Newtonsoft.Json.Formatting.None)}");

            switch (key)
            {
                case "returntocinema":
                case "backtolobby":
                case "entercinemalobby":
                    ctrl.EnterCinemaLobby();
                    return "已退回星穹影院大厅";

                case "openshow":
                {
                    string target = DirectorProtocolStateMachine.ReadStringField(p, "showId", "stageId", "id") ?? ctrl.CurrentShowId;
                    if (string.IsNullOrWhiteSpace(target)) throw new InvalidOperationException("未指定剧目");
                    bool autoStart = DirectorProtocolStateMachine.ReadBoolField(p, "autoStart") ?? false;
                    string openingVar = DirectorProtocolStateMachine.ReadStringField(p, "openingVariant", "variant");
                    await ctrl.EnterTheatreShowAsync(target, autoStart: autoStart, openingVariantOverride: openingVar);
                    return autoStart ? $"已启动剧目 {target}" : $"已打开剧目 {target}，进入候场";
                }

                case "selectshow":
                case "switchstage":
                case "selectstage":
                {
                    string target = DirectorProtocolStateMachine.ReadStringField(p, "showId", "stageId", "id");
                    if (string.IsNullOrWhiteSpace(target)) throw new InvalidOperationException("未指定剧目或舞台");
                    bool autoStart = DirectorProtocolStateMachine.ReadBoolField(p, "autoStart") ?? true;
                    string openingVar = DirectorProtocolStateMachine.ReadStringField(p, "openingVariant", "variant");
                    await ctrl.EnterTheatreShowAsync(target, autoStart: autoStart, openingVariantOverride: openingVar);
                    bool? skipIntro = DirectorProtocolStateMachine.ReadBoolField(p, "skipIntro", "skipOpening");
                    if (skipIntro == true) ctrl.SkipPrologue();
                    return $"已切换至 {target}";
                }

                case "startshow":
                case "play":
                {
                    string target = DirectorProtocolStateMachine.ReadStringField(p, "showId", "stageId");
                    if (ctrl.InCinemaLobby)
                    {
                        if (string.IsNullOrWhiteSpace(target))
                            target = ctrl.AvailableShows.Count > 0 ? ctrl.AvailableShows[0].Id : "celestial-pavilion";
                        await ctrl.EnterTheatreShowAsync(target, autoStart: true);
                        return $"已从影院启动 {target}";
                    }
                    ctrl.DirectorPlay();
                    return "已开始播放";
                }

                case "pause":
                    ctrl.DirectorPause();
                    return "已暂停";

                case "toggleplay":
                    ctrl.DirectorTogglePlay();
                    return ctrl.IsPlaying ? "继续播放" : "已暂停";

                case "replay":
                    ctrl.DirectorReplay();
                    return "已重新开始演出";

                case "seek":
                {
                    double? tSec = DirectorProtocolStateMachine.ReadDoubleField(p, "time", "timeSec");
                    double? frac = DirectorProtocolStateMachine.ReadDoubleField(p, "fraction");
                    if (tSec.HasValue) ctrl.SeekToTime(tSec.Value);
                    else if (frac.HasValue) ctrl.SeekToFraction((float)frac.Value);
                    else throw new InvalidOperationException("缺少有效时间参数");
                    return $"已跳转至 {ctrl.PlaybackClock:F1}s";
                }

                case "skipintro":
                case "skipopening":
                case "skipprologue":
                {
                    bool skipped = ctrl.SkipPrologue();
                    return skipped ? $"已跳过序章 -> {ctrl.PlaybackClock:F1}s" : "当前不在序章阶段";
                }

                case "returntostandby":
                    ctrl.ReturnToStandby();
                    return "已回到候场铭牌";

                case "reality":
                case "setreality":
                case "togglemr":
                {
                    bool? vr = DirectorProtocolStateMachine.ReadBoolField(p, "vr");
                    bool? mr = DirectorProtocolStateMachine.ReadBoolField(p, "mr");
                    bool? enabled = DirectorProtocolStateMachine.ReadBoolField(p, "enabled");
                    bool wantVr = vr ?? (mr.HasValue ? !mr.Value : (enabled.HasValue ? !enabled.Value : !ctrl.InVrMode));
                    ctrl.SetRealityMode(wantVr);
                    return wantVr ? "已切换至 VR 舞台" : "已切换至 MR 透视";
                }

                case "swapactor":
                case "swapcast":
                case "selectactor":
                case "slapswipe":
                {
                    bool ok = ctrl.TriggerActorSwap();
                    return ok ? "已触发横扫换装" : "当前不可换装";
                }

                case "snap":
                case "triggersnap":
                {
                    string mode = DirectorProtocolStateMachine.ReadStringField(p, "mode", "kind") ?? "quick";
                    bool charged = mode.Equals("charged", StringComparison.OrdinalIgnoreCase) ||
                                   mode.Equals("charge", StringComparison.OrdinalIgnoreCase);
                    var decision = ctrl.TriggerSnap(charged ? SnapTriggerKind.Charged : SnapTriggerKind.Quick);
                    return $"响指已触发 ({decision.Action})";
                }

                case "waterreflection":
                case "togglewaterreflection":
                {
                    bool want = DirectorProtocolStateMachine.ReadBoolField(p, "enabled") ?? !ctrl.waterReflectionEnabled;
                    ctrl.SetWaterReflection(want);
                    return want ? "水面倒影已开启" : "水面倒影已关闭";
                }

                case "props":
                case "toggleprops":
                case "sandbox":
                {
                    bool want = DirectorProtocolStateMachine.ReadBoolField(p, "enabled") ??
                                !(ctrl.propManager != null && ctrl.propManager.ShowcaseTableActive);
                    await ctrl.SetPropsVisibleAsync(want);
                    return want ? "道具展示台已开启" : "道具展示台已收起";
                }

                case "qualitypreset":
                case "setqualitypreset":
                {
                    string presetRaw = DirectorProtocolStateMachine.ReadStringField(p, "preset", "tier", "quality") ?? "balanced";
                    if (!GraphicsQualityConfig.TryParsePreset(presetRaw, out QualityPresetId preset))
                        throw new InvalidOperationException($"未知画质预设: {presetRaw}");
                    ctrl.ApplyQualityPreset(preset, persist: true);
                    return $"画质预设已切换为 {GraphicsQualityConfig.GetPresetDisplayName(preset)}";
                }

                case "qualityoption":
                case "setqualityoption":
                {
                    var qs = ctrl.CurrentQualitySettings;
                    double? rs = DirectorProtocolStateMachine.ReadDoubleField(p, "renderScale");
                    if (rs.HasValue) qs.RenderScale = (float)rs.Value;
                    double? msaa = DirectorProtocolStateMachine.ReadDoubleField(p, "msaa");
                    if (msaa.HasValue) qs.MsaaSamples = (int)Math.Round(msaa.Value);
                    string fov = DirectorProtocolStateMachine.ReadStringField(p, "foveation", "ffr");
                    if (!string.IsNullOrEmpty(fov) && GraphicsQualityConfig.TryParseFoveation(fov, out FoveationTier ft))
                        qs.Foveation = ft;
                    bool? wr = DirectorProtocolStateMachine.ReadBoolField(p, "waterReflection");
                    if (wr.HasValue) qs.WaterReflection = wr.Value;
                    bool? af = DirectorProtocolStateMachine.ReadBoolField(p, "actorFusion");
                    if (af.HasValue) qs.ActorFusion = af.Value;
                    bool? atmo = DirectorProtocolStateMachine.ReadBoolField(p, "stageAtmosphere", "atmosphere");
                    if (atmo.HasValue) qs.StageAtmosphere = atmo.Value;
                    bool? rm = DirectorProtocolStateMachine.ReadBoolField(p, "reducedMotion", "comfort");
                    if (rm.HasValue) qs.ReducedMotion = rm.Value;
                    ctrl.ApplyQualitySettings(qs, persist: true);
                    return $"画质参数已更新 ({GraphicsQualityConfig.GetPresetKey(ctrl.ActiveQualityPreset)})";
                }

                case "mute":
                {
                    bool want = DirectorProtocolStateMachine.ReadBoolField(p, "muted", "enabled") ?? !ctrl.IsMuted;
                    ctrl.SetMuted(want);
                    return want ? "已静音" : "已取消静音";
                }

                case "comfort":
                {
                    bool want = DirectorProtocolStateMachine.ReadBoolField(p, "enabled") ?? !ctrl.ReducedMotion;
                    var qs = ctrl.CurrentQualitySettings;
                    qs.ReducedMotion = want;
                    ctrl.ApplyQualitySettings(qs, persist: true);
                    return want ? "已开启低动效舒适模式" : "已关闭舒适模式";
                }

                case "palm":
                {
                    bool? want = DirectorProtocolStateMachine.ReadBoolField(p, "enabled");
                    if (ctrl.interactionController != null && (!want.HasValue || ctrl.interactionController.PalmModeActive != want.Value))
                        ctrl.interactionController.TogglePalmMode();
                    return "已切换掌心微缩模式";
                }

                case "lens":
                {
                    bool? want = DirectorProtocolStateMachine.ReadBoolField(p, "enabled");
                    if (ctrl.interactionController != null)
                    {
                        bool active = ctrl.interactionController.XrayMode != 0;
                        if (!want.HasValue || active != want.Value)
                            ctrl.interactionController.CycleXrayMode();
                    }
                    return "已切换透视镜模式";
                }

                case "wave":
                {
                    Vector3 pos = ctrl.actorRenderer != null ? ctrl.actorRenderer.transform.position : Vector3.zero;
                    ctrl.spectacleController?.TriggerWaveRipple(pos);
                    return "已触发光波";
                }

                case "ignite":
                {
                    if (ctrl.IsStandby) ctrl.IgniteFromStandby();
                    else ctrl.TriggerSnap(SnapTriggerKind.Quick);
                    return "已点燃星核";
                }

                case "kiosklock":
                    return "已同步展厅锁状态";

                default:
                    throw new InvalidOperationException($"不支持的导播指令: {cmd.Action}");
            }
        }

        private async Task<string> PostJsonAsync(string url, string jsonBody, CancellationToken ct)
        {
            var client = _postHttp;
            if (client == null) throw new OperationCanceledException("Director HTTP client disposed.");

            byte[] bytes = Encoding.UTF8.GetBytes(jsonBody);
            using var content = new ByteArrayContent(bytes);
            content.Headers.ContentType = new System.Net.Http.Headers.MediaTypeHeaderValue("application/json") { CharSet = "utf-8" };
            content.Headers.ContentLength = bytes.Length;

            using var resp = await client.PostAsync(url, content, ct);
            string text = await resp.Content.ReadAsStringAsync();
            if (!resp.IsSuccessStatusCode)
                throw new InvalidOperationException($"HTTP {(int)resp.StatusCode}: {text}");
            return text;
        }

        private static HttpClient CreateLanHttpClient(TimeSpan timeout)
        {
            var handler = new HttpClientHandler
            {
                UseProxy = false,
                ServerCertificateCustomValidationCallback = ValidateLanCertificate
            };
            return new HttpClient(handler) { Timeout = timeout };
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
    }
}

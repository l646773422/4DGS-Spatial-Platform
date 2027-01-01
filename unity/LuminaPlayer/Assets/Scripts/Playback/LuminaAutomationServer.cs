using System;
using System.Collections;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using Lumina.Core;
using Lumina.Rendering;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;
using UnityEngine;
using UnityEngine.Rendering;
using UnityEngine.Rendering.Universal;
using UnityEngine.XR;

namespace Lumina.Playback
{
    /// <summary>
    /// Built-in lightweight loopback HTTP automation server for deterministic PC & Android E2E testing.
    /// Completely dormant (zero sockets, zero log hooks, zero Update cost) unless started with:
    /// - PC CLI:     --automation-port <port>
    /// - Android:    adb shell am start ... --ei automation_port <port>
    /// Binds strictly to 127.0.0.1:<port>.
    /// Endpoints:
    ///   GET  /health
    ///   GET  /state
    ///   GET  /screenshot[?path=<abs_path>&format=json]
    ///   POST /action  (JSON body: open_show, start_show, skip_opening, switch_stage, toggle_water_reflection,
    ///                  toggle_props, toggle_mr, toggle_lotus, click_dock, back_to_lobby, set_camera, seek, quit)
    /// </summary>
    public sealed class LuminaAutomationServer : MonoBehaviour
    {
        public ShowPlayerController controller;

        public bool IsRunning => _port > 0 && _listener != null;
        public int Port => _port;

        private sealed class HttpResponsePayload
        {
            public int StatusCode = 200;
            public string StatusText = "OK";
            public string ContentType = "application/json; charset=utf-8";
            public byte[] Body = Array.Empty<byte>();
        }

        private sealed class PendingWorkItem
        {
            public string Method;
            public string Path;
            public Dictionary<string, string> Query;
            public string BodyText;
            public TaskCompletionSource<HttpResponsePayload> Tcs;
        }

        private int _port;
        private TcpListener _listener;
        private CancellationTokenSource _serverCts;
        private Thread _acceptThread;
        private readonly ConcurrentQueue<PendingWorkItem> _mainThreadQueue = new ConcurrentQueue<PendingWorkItem>();

        private readonly object _logLock = new object();
        private readonly Queue<string> _recentErrors = new Queue<string>(64);
        private int _errorCount;
        private int _warningCount;
        private int _renderGraphErrorCount;
        private int _kinematicWarningCount;
        private int _exceptionCount;

        private void Awake()
        {
            if (controller == null)
                controller = GetComponent<ShowPlayerController>();

            int port = ResolveRequestedPort();
            if (port <= 0) return;

            StartServer(port);
        }

        private void OnDestroy()
        {
            StopServer();
        }

        private void OnApplicationQuit()
        {
            StopServer();
        }

        private static int ResolveRequestedPort()
        {
            if (AutomationCommandParser.TryParseAutomationPort(Environment.GetCommandLineArgs(), out int cliPort))
                return cliPort;

#if UNITY_ANDROID && !UNITY_EDITOR
            try
            {
                using var unityPlayer = new AndroidJavaClass("com.unity3d.player.UnityPlayer");
                using var activity = unityPlayer.GetStatic<AndroidJavaObject>("currentActivity");
                using var intent = activity?.Call<AndroidJavaObject>("getIntent");
                if (intent != null)
                {
                    int extraInt = intent.Call<int>("getIntExtra", "automation_port", 0);
                    if (extraInt >= AutomationCommandParser.MinPort && extraInt <= AutomationCommandParser.MaxPort)
                        return extraInt;
                    string extraStr = intent.Call<string>("getStringExtra", "automation_port");
                    if (AutomationCommandParser.TryValidatePortString(extraStr, out int parsedStrPort))
                        return parsedStrPort;
                }
            }
            catch (Exception ex)
            {
                Debug.LogWarning($"[Lumina.Automation] Android intent extra check skipped: {ex.Message}");
            }
#endif
            return 0;
        }

        private void StartServer(int port)
        {
            try
            {
                _serverCts = new CancellationTokenSource();
                _listener = new TcpListener(IPAddress.Loopback, port);
                _listener.Start();
                _port = port;
                Application.logMessageReceivedThreaded += OnUnityLogMessage;

                _acceptThread = new Thread(AcceptLoop)
                {
                    Name = "LuminaAutomationHttp",
                    IsBackground = true
                };
                _acceptThread.Start();
                Debug.Log($"[Lumina.Automation] Listening on http://127.0.0.1:{_port}/");
            }
            catch (Exception ex)
            {
                Debug.LogError($"[Lumina.Automation] Failed to bind 127.0.0.1:{port}: {ex.Message}");
                StopServer();
            }
        }

        private void StopServer()
        {
            if (_port > 0)
            {
                Application.logMessageReceivedThreaded -= OnUnityLogMessage;
            }
            _port = 0;

            try { _serverCts?.Cancel(); } catch { }
            try { _listener?.Stop(); } catch { }
            _listener = null;

            if (_acceptThread != null && _acceptThread.IsAlive)
            {
                try { _acceptThread.Join(300); } catch { }
            }
            _acceptThread = null;

            while (_mainThreadQueue.TryDequeue(out var pending))
            {
                pending.Tcs.TrySetCanceled();
            }

            _serverCts?.Dispose();
            _serverCts = null;
        }

        private void OnUnityLogMessage(string condition, string stackTrace, LogType type)
        {
            lock (_logLock)
            {
                string msg = condition ?? "";
                if (type == LogType.Error || type == LogType.Exception || type == LogType.Assert)
                {
                    _errorCount++;
                    if (type == LogType.Exception || msg.IndexOf("Exception", StringComparison.OrdinalIgnoreCase) >= 0)
                        _exceptionCount++;
                    if (msg.IndexOf("render graph API", StringComparison.OrdinalIgnoreCase) >= 0)
                        _renderGraphErrorCount++;
                    EnqueueRecentLocked($"[{type}] {msg}");
                }
                else if (type == LogType.Warning)
                {
                    _warningCount++;
                    if (msg.IndexOf("kinematic body", StringComparison.OrdinalIgnoreCase) >= 0)
                    {
                        _kinematicWarningCount++;
                        EnqueueRecentLocked($"[Warning] {msg}");
                    }
                }
            }
        }

        private void EnqueueRecentLocked(string line)
        {
            if (_recentErrors.Count >= 40) _recentErrors.Dequeue();
            _recentErrors.Enqueue(line.Length > 320 ? line.Substring(0, 320) : line);
        }

        private void Update()
        {
            if (_port <= 0) return;

            int processed = 0;
            while (processed < 8 && _mainThreadQueue.TryDequeue(out var item))
            {
                processed++;
                HandleWorkItemOnMainThread(item);
            }
        }

        private void HandleWorkItemOnMainThread(PendingWorkItem item)
        {
            try
            {
                if (item.Method == "GET" && item.Path == "/health")
                {
                    item.Tcs.TrySetResult(JsonOk(new JObject { ["ok"] = true, ["port"] = _port }));
                    return;
                }

                if (item.Method == "GET" && item.Path == "/state")
                {
                    item.Tcs.TrySetResult(JsonOk(BuildStateJson()));
                    return;
                }

                if (item.Method == "GET" && item.Path == "/screenshot")
                {
                    string outPath = item.Query != null && item.Query.TryGetValue("path", out var p) ? p : null;
                    bool wantJson = item.Query != null && item.Query.TryGetValue("format", out var fmt) &&
                                    string.Equals(fmt, "json", StringComparison.OrdinalIgnoreCase);
                    StartCoroutine(CaptureScreenshotCoroutine(outPath, wantJson, item.Query, item.Tcs));
                    return;
                }

                if (item.Method == "GET" && item.Path == "/ui-follow-probe")
                {
                    StartCoroutine(UiFollowSmoothnessProbeCoroutine(item.Tcs));
                    return;
                }

                if (item.Method == "POST" && item.Path == "/action")
                {
                    _ = ExecuteActionAsync(item.BodyText, item.Tcs);
                    return;
                }

                item.Tcs.TrySetResult(JsonError(404, "Not Found", $"Unknown route {item.Method} {item.Path}"));
            }
            catch (Exception ex)
            {
                item.Tcs.TrySetResult(JsonError(500, "Internal Server Error", ex.Message));
            }
        }

        private JObject BuildStateJson()
        {
            var ctrl = controller;
            var lobby = ctrl?.cinemaLobby;
            var opening = ctrl?.openingCeremony;
            var dock = ctrl?.stageDock;
            var audio = ctrl?.audioController;
            var props = ctrl?.propManager;
            var stage = ctrl?.stageManager;

            var showsArr = new JArray();
            if (lobby != null && lobby.IsOpen)
            {
                var cards = lobby.GetCardInfos();
                for (int i = 0; i < cards.Count; i++)
                {
                    var c = cards[i];
                    showsArr.Add(new JObject
                    {
                        ["index"] = c.Index,
                        ["id"] = c.Id,
                        ["title"] = c.Title,
                        ["stageId"] = c.StageId,
                        ["coverLoaded"] = c.CoverLoaded
                    });
                }
            }
            else if (ctrl != null)
            {
                var list = ctrl.AvailableShows;
                for (int i = 0; i < list.Count; i++)
                {
                    showsArr.Add(new JObject
                    {
                        ["index"] = i,
                        ["id"] = list[i].Id ?? "",
                        ["title"] = list[i].Title ?? "",
                        ["stageId"] = list[i].StageId ?? "",
                        ["coverLoaded"] = false
                    });
                }
            }

            OpeningFrameState op = ctrl != null ? ctrl.LastOpening : default;
            bool inOpening = ctrl != null && !ctrl.InCinemaLobby && !ctrl.IsStandby && op.HasPrologue;
            float openingRem = inOpening ? Mathf.Max(0f, op.PrologueDurationSec - op.PrologueTimeSec) : 0f;

            string mode = ctrl == null ? "initializing"
                : ctrl.InCinemaLobby ? "lobby"
                : ctrl.IsStandby ? "standby"
                : inOpening ? "opening"
                : "live";

            JArray recentArr;
            int errCnt, warnCnt, rgErrCnt, kinWarnCnt, excCnt;
            lock (_logLock)
            {
                errCnt = _errorCount;
                warnCnt = _warningCount;
                rgErrCnt = _renderGraphErrorCount;
                kinWarnCnt = _kinematicWarningCount;
                excCnt = _exceptionCount;
                recentArr = new JArray(_recentErrors);
            }

            var clickable = new JArray();
            if (ctrl != null && ctrl.InCinemaLobby)
            {
                for (int i = 0; i < showsArr.Count; i++)
                    clickable.Add("show:" + showsArr[i].Value<string>("id"));
                if (lobby != null && lobby.HasMultiplePages)
                {
                    clickable.Add("page_prev");
                    clickable.Add("page_next");
                }
                clickable.Add("guide");
                clickable.Add("quality");
                clickable.Add("debug_hud");
                clickable.Add("mute");
                clickable.Add("comfort");
                clickable.Add("scan_lan");
                clickable.Add("exit");
            }
            else
            {
                if (ctrl != null && ctrl.IsStandby) clickable.Add("standby_plaque");
                if (opening != null && opening.SkipButtonVisible) clickable.Add("skip_opening");
                if (opening != null && opening.FolioBookVisible) clickable.Add("flip_book_page");
                clickable.Add("dock:play");
                clickable.Add("dock:mute");
                clickable.Add("dock:reality");
                clickable.Add("dock:more");
                clickable.Add("dock:exit");
                clickable.Add("dock:refl");
                clickable.Add("dock:fusion");
                clickable.Add("dock:swap");
                clickable.Add("dock:quality");
                clickable.Add("dock:debug");
                clickable.Add("dock:guide");
                clickable.Add("dock:sandbox");
            }

            var timedPropsArr = new JArray();
            if (props != null)
            {
                var tInfos = props.GetTimedPropInfos();
                for (int i = 0; i < tInfos.Count; i++)
                {
                    var tp = tInfos[i];
                    timedPropsArr.Add(new JObject
                    {
                        ["id"] = tp.Id,
                        ["assetId"] = tp.AssetId,
                        ["appearSec"] = double.IsInfinity(tp.AppearSec) ? -1.0 : Math.Round(tp.AppearSec, 3),
                        ["dissolveSec"] = double.IsInfinity(tp.DissolveSec) ? -1.0 : Math.Round(tp.DissolveSec, 3),
                        ["persists"] = tp.Persists,
                        ["visible"] = tp.Visible,
                        ["opacity"] = Math.Round(tp.Opacity, 3),
                        ["isHeld"] = tp.IsHeld
                    });
                }
            }

            LuminaBuildInfoData bi = ctrl?.BuildInfo ?? new LuminaBuildInfoData();
            var buildInfoObj = new JObject
            {
                ["version"] = bi.Version ?? LuminaBuildInfo.DefaultVersion,
                ["branch"] = bi.Branch ?? "dev",
                ["shortBranch"] = bi.ShortBranch,
                ["commit"] = bi.Commit ?? "0000000",
                ["dirty"] = bi.Dirty,
                ["builtAt"] = bi.BuiltAt ?? "",
                ["platform"] = bi.Platform ?? "PC",
                ["bundleShowCount"] = bi.BundleShowCount,
                ["bundleGsseqCount"] = bi.BundleGsseqCount,
                ["bundleHash"] = bi.BundleHash ?? "",
                ["bundleSummary"] = ctrl?.EffectiveBundleSummary ?? (bi.BundleSummary ?? ""),
                ["lobbyBanner"] = ctrl?.BuildVersionLobbyBanner ?? LuminaBuildInfo.FormatLobbyBanner(bi)
            };

            return new JObject
            {
                ["ok"] = true,
                ["mode"] = mode,
                ["buildInfo"] = buildInfoObj,
                ["debugHudVisible"] = ctrl != null && ctrl.DebugHudVisible,
                ["worldHudActive"] = ctrl != null && ctrl.WorldHudPanelActive,
                ["activeActorSource"] = ctrl?.ActiveActorSourceSummary ?? "",
                ["activeActorIsFallback"] = ctrl != null && ctrl.ActiveActorIsFallback,
                ["activeActorFallbackReason"] = ctrl?.ActiveActorFallbackReason ?? "",
                ["inCinemaLobby"] = ctrl != null && ctrl.InCinemaLobby,
                ["inVrMode"] = ctrl == null || ctrl.InVrMode,
                ["mrDesktopHintVisible"] = dock != null && dock.DesktopMrHintVisible,
                ["offlineBundleLoaded"] = ctrl != null && ctrl.OfflineBundleLoaded,
                ["offlineBundleShowCount"] = ctrl != null ? ctrl.OfflineBundleShowCount : 0,
                ["lanConnected"] = ctrl != null && ctrl.LanConnected,
                ["lanServerUrl"] = ctrl?.ActiveLanServerUrl ?? "",
                ["directorConnected"] = ctrl != null && ctrl.DirectorConnected,
                ["directorClientId"] = ctrl?.DirectorClientId ?? "",
                ["directorDeviceName"] = ctrl?.DirectorDeviceName ?? "",
                ["lastDirectorCommand"] = ctrl?.LastDirectorCommand ?? "",
                ["lastDirectorCommandSeq"] = ctrl != null ? ctrl.LastDirectorCommandSeq : 0,
                ["directorCommandCount"] = ctrl != null ? ctrl.DirectorCommandCount : 0,
                ["hasHybridGrass"] = ctrl != null && ctrl.HasHybridGrass,
                ["hybridGrassBladeCount"] = ctrl != null ? ctrl.HybridGrassBladeCount : 0,
                ["hybridGrassMode"] = ctrl?.HybridGrassMode ?? "none",
                ["cloudMaterialCount"] = ctrl != null ? ctrl.CloudMaterialCount : 0,
                ["cloudAnimationPhase"] = ctrl != null ? Math.Round(ctrl.CloudAnimationPhase, 4) : 0.0,
                ["stageReady"] = ctrl != null && ctrl.IsStageReady,
                ["actorReady"] = ctrl != null && ctrl.IsActorReady,
                ["openingReadinessHeld"] = ctrl != null && ctrl.OpeningReadinessHeld,
                ["openingHoldSec"] = ctrl != null ? Math.Round(ctrl.OpeningReadinessHoldSec, 3) : 0.0,
                ["windowWidth"] = Screen.width,
                ["windowHeight"] = Screen.height,
                ["isFullscreen"] = ctrl != null && ctrl.IsFullscreen,
                ["liveGestureStripVisible"] = dock != null && dock.LiveGestureStripVisible,
                ["liveGestureStripItemCount"] = dock != null ? dock.LiveGestureStripItemCount : 0,
                ["liveGestureStripAtlasReady"] = dock != null && dock.LiveGestureStripAtlasReady,
                ["liveGestureStripFrameIndex"] = dock != null ? dock.LiveGestureStripFrameIndex : 0,
                ["shows"] = showsArr,
                ["allCoversLoaded"] = lobby != null && lobby.IsOpen && lobby.AreAllCoversLoaded(),
                ["lobbyPage"] = lobby != null ? lobby.CurrentPageNumber : 1,
                ["lobbyPageIndex"] = lobby != null ? lobby.CurrentPageIndex : 0,
                ["lobbyTotalPages"] = lobby != null ? lobby.TotalPages : 1,
                ["totalShowCount"] = lobby != null && lobby.IsOpen ? lobby.TotalShowCount : (ctrl != null ? ctrl.AvailableShows.Count : 0),
                ["currentShowId"] = ctrl?.CurrentShowId ?? "",
                ["currentStageId"] = ctrl?.CurrentStageId ?? "",
                ["currentTitle"] = ctrl?.CurrentTitle ?? "",
                ["standby"] = ctrl != null && ctrl.IsStandby,
                ["inOpening"] = inOpening,
                ["openingVariant"] = ctrl?.CurrentOpeningVariant ?? "default",
                ["openingDurationSec"] = Math.Round(op.PrologueDurationSec, 2),
                ["openingRemainingSec"] = Math.Round(openingRem, 2),
                ["skipOpeningVisible"] = opening != null && opening.SkipButtonVisible,
                ["starVaultVisible"] = opening != null && opening.StarVaultVisible,
                ["folioBookVisible"] = opening != null && opening.FolioBookVisible,
                ["bookPage"] = opening != null ? opening.BookCurrentPage : 0,
                ["bookTotalPages"] = opening != null ? opening.BookTotalPages : 0,
                ["bookIsFlipping"] = opening != null && opening.BookIsFlipping,
                ["plaqueYawErrorDeg"] = opening != null ? Math.Round(opening.PlaqueYawErrorDeg, 2) : 0.0,
                ["plaqueDistanceMeters"] = opening != null ? Math.Round(opening.PlaqueDistanceMeters, 3) : 0.0,
                ["plaqueFollowing"] = opening != null && opening.PlaqueFollowing,
                ["playing"] = ctrl != null && ctrl.IsPlaying,
                ["playbackClock"] = ctrl != null ? Math.Round(ctrl.PlaybackClock, 3) : 0.0,
                ["splatCount"] = ctrl?.actorRenderer != null ? ctrl.actorRenderer.SplatCount : 0,
                ["sortBitMode"] = GaussianSplatRenderer.ActiveSortBitModeKey,
                ["sortPasses"] = GaussianSplatRenderer.ActiveSortPassCount,
                ["tightOpacityCutoff"] = GaussianSplatRenderer.GlobalTightOpacityCutoff,
                ["waterReflection"] = ctrl != null && ctrl.waterReflectionEnabled,
                ["actorFusion"] = ctrl != null && ctrl.actorFusionEnabled,
                ["fusionMode"] = ctrl != null ? GraphicsQualityConfig.GetFusionModeKey(ctrl.ActiveFusionMode) : "phase2",
                ["sh9Active"] = LuminaActorShadowFeature.Sh9Active,
                ["rimActive"] = LuminaActorShadowFeature.RimActive,
                ["shadowVolumeMode"] = LuminaActorShadowFeature.ActiveVolumeMode == ShadowVolumeEvolutionMode.Phase2EsmVsmRgba16F ? "rgba16f_vsm" : "rg16f",
                ["ribbonSoftCurveActive"] = LuminaActorShadowFeature.InTheatreActive && LuminaActorShadowFeature.ActivePhase2Profile.RibbonSoftCurveEnabled,
                ["bidirectionalShadowActive"] = LuminaActorShadowFeature.InTheatreActive
                    && LuminaActorShadowFeature.ActivePhase2Profile.BidirectionalShadowEnabled
                    && (LuminaActorShadowFeature.ActiveRig?.Phase2?.BidirectionalMeshShadowEnabled ?? false)
                    && LuminaActorShadowFeature.HasStageFlipbook,
                ["dynamicShadowMode"] = ctrl != null ? GraphicsQualityConfig.GetDynamicShadowKey(ctrl.ActiveDynamicShadowMode) : "realistic",
                ["shadowEffectiveTier"] = LuminaActorShadowFeature.ActiveProfile.Tier.ToString().ToLowerInvariant(),
                ["shadowPassActive"] = LuminaActorShadowFeature.LastFramePassExecuted,
                ["shadowSunMapSize"] = LuminaActorShadowFeature.AllocatedSunMapSize,
                ["shadowContactAoSize"] = LuminaActorShadowFeature.AllocatedContactAoSize,
                ["shadowVramBytes"] = LuminaActorShadowFeature.AllocatedVramBytes,
                ["shadowWeight"] = ctrl != null ? Math.Round(ctrl.StageShadowWeight, 3) : 0.0,
                ["shadowActiveCasters"] = LuminaActorShadowFeature.LastFrameCasterCount,
                ["shadowCatcherActive"] = stage != null && stage.ShadowCatcherActive,
                ["palmMode"] = ctrl != null && ctrl.PalmModeActive,
                ["atmosphereEnabled"] = ctrl != null && ctrl.StageAtmosphereEnabled,
                ["atmosphereActive"] = ctrl != null && ctrl.StageAtmosphereActive,
                ["reducedMotion"] = ctrl != null && ctrl.ReducedMotion,
                ["qualityPanelOpen"] = ctrl != null && ctrl.QualityPanelOpen,
                ["qualityPreset"] = ctrl != null ? GraphicsQualityConfig.GetPresetKey(ctrl.ActiveQualityPreset) : "balanced",
                ["qualityRenderScale"] = ctrl != null ? Math.Round(ctrl.CurrentQualitySettings.RenderScale, 2) : 1.00,
                ["qualityMsaa"] = ctrl != null ? ctrl.CurrentQualitySettings.MsaaSamples : 4,
                ["qualityFoveation"] = ctrl != null ? GraphicsQualityConfig.GetFoveationKey(ctrl.CurrentQualitySettings.Foveation) : "low",
                ["xrRenderScale"] = ctrl?.xrBootstrap != null ? Math.Round(ctrl.xrBootstrap.xrEyeResolutionScale, 2) : 1.00,
                ["xrFoveationLevel"] = ctrl?.xrBootstrap != null ? Math.Round(ctrl.xrBootstrap.foveationLevel, 2) : 0.25,
                ["xrFoveationApi"] = ctrl?.xrBootstrap?.ActiveFoveationApiName ?? "None",
                ["xrRefreshRateHz"] = Math.Round(Lumina.XR.LuminaOpenXrHardwareFeature.ActiveRefreshRateHz, 1),
                ["xrEyeTrackedFoveation"] = Lumina.XR.LuminaOpenXrHardwareFeature.EyeTrackedFoveationAvailable,
                ["xrEyeGazeEnabled"] = Lumina.XR.LuminaOpenXrHardwareFeature.EyeGazeExtensionEnabled,
                ["gazeMode"] = ctrl?.GazeModeApiName ?? "desktop",
                ["eyeTrackingActive"] = ctrl != null && ctrl.EyeTrackingActive,
                ["eyeTrackingSupported"] = ctrl != null && ctrl.EyeTrackingSupported,
                ["eyeTrackingAuthorized"] = ctrl == null || ctrl.EyeTrackingAuthorized,
                ["legacyRayEnabled"] = ctrl != null && ctrl.LegacyRayEnabled,
                ["visibleRayBeamCount"] = ctrl != null ? ctrl.VisibleRayBeamCount : 0,
                ["hoveredTargetId"] = ctrl?.HoveredTargetId ?? "",
                ["reticleVisible"] = ctrl != null && ctrl.ReticleVisible,
                ["gazeSimulated"] = ctrl != null && ctrl.IsGazeSimulationActive,
                ["prePinchLocked"] = ctrl != null && ctrl.PrePinchLocked,
                ["muted"] = ctrl != null && ctrl.IsMuted,
                ["uiHoverSoundCount"] = ctrl != null ? ctrl.UiHoverSoundCount : 0,
                ["uiConfirmSoundCount"] = ctrl != null ? ctrl.UiConfirmSoundCount : 0,
                ["uiScrubTickSoundCount"] = ctrl != null ? ctrl.UiScrubTickSoundCount : 0,
                ["uiMutedSuppressedCount"] = ctrl != null ? ctrl.UiMutedSuppressedCount : 0,
                ["uiHoverHapticCount"] = ctrl != null ? ctrl.UiHoverHapticCount : 0,
                ["uiConfirmHapticCount"] = ctrl != null ? ctrl.UiConfirmHapticCount : 0,
                ["dockExpanded"] = ctrl != null && ctrl.DockExpanded,
                ["dockScrubbing"] = ctrl != null && ctrl.DockScrubbing,
                ["dockScrubFraction"] = ctrl != null ? Math.Round(ctrl.DockScrubFraction, 3) : 0.0,
                ["xrCompositionSuperSampling"] = Lumina.XR.LuminaOpenXrHardwareFeature.CompositionSuperSamplingActive,
                ["inlineToneMap"] = ctrl?.xrBootstrap != null ? Math.Round(ctrl.xrBootstrap.ActiveInlineToneMap, 2) : 0.0,
                ["globalMipBiasOffset"] = ctrl?.xrBootstrap != null ? Math.Round(ctrl.xrBootstrap.ActiveGlobalMipBiasOffset, 2) : 0.0,
                ["cameraNearClipPlane"] = ctrl?.xrBootstrap != null ? Math.Round(ctrl.xrBootstrap.ActiveNearClipPlane, 3) : 0.10,
                ["spatialEnvRockMipBias"] = stage != null ? Math.Round(stage.SpatialEnvRockMipBias, 2) : 0.0,
                ["xrStatusSummary"] = ctrl?.xrBootstrap?.StatusSummary ?? "",
                ["cameraBreathFovDeltaDeg"] = ctrl?.orbitCamera != null ? Math.Round(ctrl.orbitCamera.ActiveBreathFovDeltaDeg, 3) : 0.0,
                ["cameraBreathYOffset"] = ctrl?.orbitCamera != null ? Math.Round(ctrl.orbitCamera.ActiveBreathOffset.y, 4) : 0.0,
                ["hasWaterPlane"] = stage != null && stage.HasWaterPlane,
                ["propsVisible"] = props != null && (props.ShowcaseTableActive || props.ActivePropCount > 0),
                ["activePropCount"] = props != null ? props.ActivePropCount : 0,
                ["spawnedPropCount"] = props != null ? props.SpawnedPropCount : 0,
                ["hasTimedProps"] = props != null && props.HasTimedProps,
                ["timedProps"] = timedPropsArr,
                ["gestureGuideOpen"] = ctrl != null && ctrl.GestureGuideOpen,
                ["gestureGuideAtlasLoaded"] = ctrl != null && ctrl.GestureGuideAtlasLoaded,
                ["gestureGuideCardCount"] = ctrl != null ? ctrl.GestureGuideCardCount : 0,
                ["canSwapActor"] = ctrl != null && ctrl.CanSwapActor,
                ["hasSwapRoster"] = ctrl != null && ctrl.HasSwapRoster,
                ["swapRosterCount"] = ctrl != null ? ctrl.SwapRosterCount : 0,
                ["isActorSwapping"] = ctrl != null && ctrl.IsActorSwapping,
                ["actorSwapPhase"] = ctrl?.ActorSwapPhaseName ?? "Idle",
                ["swapPhase"] = ctrl?.ActorSwapPhaseName ?? "Idle",
                ["actorSwapScanProgress"] = ctrl != null ? Math.Round(ctrl.ActorSwapScanProgress, 3) : 1.0,
                ["swapScanProgress"] = ctrl != null ? Math.Round(ctrl.ActorSwapScanProgress, 3) : 1.0,
                ["swapLockedFrame"] = ctrl != null ? ctrl.SwapLockedFrame : 0,
                ["dualRendererActive"] = ctrl != null && ctrl.DualRendererActive,
                ["actorId"] = ctrl?.ActiveActorId ?? StageActorCasting.DunhuangGoldActorId,
                ["activeActorId"] = ctrl?.ActiveActorId ?? StageActorCasting.DunhuangGoldActorId,
                ["activeActorName"] = ctrl?.ActiveActorName ?? "",
                ["actorFrameIndex"] = ctrl != null ? ctrl.CurrentActorFrameIndex : 0,
                ["actorTotalFrames"] = ctrl != null ? ctrl.CurrentActorTotalFrames : 0,
                ["completedSwapCount"] = ctrl != null ? ctrl.CompletedSwapCount : 0,
                ["lastSnapKind"] = ctrl?.LastSnapKind ?? "none",
                ["lastSnapAction"] = ctrl?.LastSnapAction ?? "none",
                ["lastSnapStrength"] = ctrl != null ? Math.Round(ctrl.LastSnapStrength, 3) : 0.0,
                ["snapTriggerCount"] = ctrl != null ? ctrl.SnapTriggerCount : 0,
                ["xrayMode"] = ctrl != null ? ctrl.EffectiveXrayMode : 0,
                ["xrayLabel"] = ctrl?.ActiveXrayLabel ?? "Off",
                ["xraySource"] = ctrl?.ActiveXraySource ?? "off",
                ["xrayRingVisible"] = ctrl != null && ctrl.XrayRingVisible,
                ["xrayLensRadius"] = ctrl != null ? Math.Round(ctrl.XrayLensRadius, 4) : 0.0,
                ["palmModeActive"] = ctrl != null && ctrl.PalmModeActive,
                ["palmPhase"] = ctrl?.PalmPhaseName ?? "StageIdle",
                ["palmPhaseProgress"] = ctrl != null ? Math.Round(ctrl.PalmPhaseProgress, 3) : 1.0,
                ["palmOpacity"] = ctrl != null ? Math.Round(ctrl.PalmOpacity, 3) : 1.0,
                ["palmAtHand"] = ctrl != null && ctrl.PalmAtHand,
                ["palmVisible"] = ctrl == null || ctrl.PalmVisible,
                ["actorTargetHeight"] = ctrl != null ? Math.Round(ctrl.ActorTargetHeight, 3) : 1.6,
                ["actorPos"] = ctrl != null
                    ? new JArray(Math.Round(ctrl.ActorWorldPosition.x, 3), Math.Round(ctrl.ActorWorldPosition.y, 3), Math.Round(ctrl.ActorWorldPosition.z, 3))
                    : new JArray(0.0, 0.0, 0.0),
                ["lotusActive"] = ctrl?.lotusRelic != null && ctrl.lotusRelic.IsActive,
                ["audioLoaded"] = audio != null && audio.IsMainLoaded,
                ["audioPlaying"] = audio != null && audio.IsPlaying,
                ["audioSourceStageId"] = audio?.LoadedStageAudioId ?? "",
                ["audioError"] = audio?.LastAudioError ?? "",
                ["fps"] = ctrl != null ? Math.Round(ctrl.SmoothedFps, 1) : 0.0,
                ["cpuFrameMs"] = ctrl?.benchRecorder != null ? Math.Round(ctrl.benchRecorder.LastCpuMs, 3) : 0.0,
                ["gpuFrameMs"] = ctrl?.benchRecorder != null ? Math.Round(ctrl.benchRecorder.LastGpuMs, 3) : 0.0,
                ["frameIntervalMs"] = Math.Round(Time.smoothDeltaTime * 1000.0, 3),
                ["errorCount"] = errCnt,
                ["warningCount"] = warnCnt,
                ["renderGraphErrorCount"] = rgErrCnt,
                ["kinematicWarningCount"] = kinWarnCnt,
                ["exceptionCount"] = excCnt,
                ["recentErrors"] = recentArr,
                ["availableActions"] = new JArray(
                    "open_show", "start_show", "skip_opening", "set_opening_variant", "flip_book_page",
                    "switch_stage", "lobby_page", "connect_lan",
                    "toggle_quality_panel", "set_quality_preset", "set_quality_option", "reset_quality_defaults",
                    "set_dynamic_shadow", "set_fusion_mode", "toggle_actor_fusion", "toggle_palm", "set_xray",
                    "set_sort_mode", "set_tight_cutoff",
                    "set_debug_hud", "toggle_debug_hud",
                    "set_gaze_sim", "gaze_confirm", "pinch_confirm", "set_legacy_ray", "simulate_eye_fallback",
                    "scrub_timeline", "set_mute", "reset_ui_feedback_counters",
                    "toggle_water_reflection", "toggle_props", "load_timed_props_demo",
                    "toggle_gesture_guide", "trigger_slap_swipe", "swap_cast", "seek_frame", "freeze_swap_at", "trigger_snap",
                    "set_xray_lens", "set_palm_mode", "freeze_palm_at",
                    "toggle_mr", "toggle_lotus",
                    "click_dock", "back_to_lobby", "set_camera", "set_head_pose", "seek", "quit"),
                ["clickableElements"] = clickable
            };
        }

        private async Task ExecuteActionAsync(string bodyText, TaskCompletionSource<HttpResponsePayload> tcs)
        {
            if (controller == null)
            {
                tcs.TrySetResult(JsonError(503, "Service Unavailable", "ShowPlayerController not ready."));
                return;
            }

            AutomationActionRequest req;
            try
            {
                req = AutomationCommandParser.ParseActionJson(bodyText);
            }
            catch (Exception ex)
            {
                tcs.TrySetResult(JsonError(400, "Bad Request", ex.Message));
                return;
            }

            try
            {
                var detail = new JObject { ["ok"] = true, ["action"] = req.Action };
                switch (req.Action)
                {
                    case "open_show":
                    {
                        string targetId = ResolveShowTarget(req);
                        if (string.IsNullOrEmpty(targetId))
                        {
                            tcs.TrySetResult(JsonError(400, "Bad Request", "open_show requires stageId, showId, or valid index."));
                            return;
                        }
                        await controller.EnterTheatreShowAsync(targetId, autoStart: req.AutoStart ?? false, openingVariantOverride: req.OpeningVariant);
                        detail["showId"] = targetId;
                        detail["openingVariant"] = controller.CurrentOpeningVariant;
                        break;
                    }
                    case "set_opening_variant":
                    {
                        string v = !string.IsNullOrWhiteSpace(req.OpeningVariant) ? req.OpeningVariant : "default";
                        bool ok = controller.SetOpeningVariantAndStart(v, req.TimeSec ?? -1.0);
                        if (!ok)
                        {
                            tcs.TrySetResult(JsonError(400, "Bad Request", $"Cannot activate opening variant '{v}' (enter a theatre show first or use default/antigravity/codex/codebuddy)."));
                            return;
                        }
                        detail["openingVariant"] = controller.CurrentOpeningVariant;
                        detail["playbackClock"] = Math.Round(controller.PlaybackClock, 3);
                        break;
                    }
                    case "flip_book_page":
                    {
                        var opening = controller.openingCeremony;
                        if (opening == null)
                        {
                            tcs.TrySetResult(JsonError(400, "Bad Request", "OpeningCeremonyController unavailable."));
                            return;
                        }
                        int targetPage;
                        if (req.Page.HasValue)
                            targetPage = opening.FlipBookToPage(req.Page.Value);
                        else if (string.Equals(req.Direction, "prev", StringComparison.OrdinalIgnoreCase) ||
                                 string.Equals(req.Direction, "previous", StringComparison.OrdinalIgnoreCase))
                            targetPage = opening.FlipBookPrev();
                        else
                            targetPage = opening.FlipBookNext();
                        detail["targetPage"] = targetPage;
                        detail["bookPage"] = opening.BookCurrentPage;
                        detail["bookTotalPages"] = opening.BookTotalPages;
                        break;
                    }
                    case "lobby_page":
                    {
                        var lobby = controller.cinemaLobby;
                        if (lobby == null || !lobby.IsOpen)
                        {
                            tcs.TrySetResult(JsonError(400, "Bad Request", "Cinema lobby is not open."));
                            return;
                        }
                        bool changed;
                        if (req.Page.HasValue)
                        {
                            // Accept 1-based page number (e.g. page=2 -> index 1), or 0 -> index 0
                            int idx = req.Page.Value > 0 ? req.Page.Value - 1 : 0;
                            changed = lobby.GoToPage(idx);
                        }
                        else if (string.Equals(req.Direction, "prev", StringComparison.OrdinalIgnoreCase) ||
                                 string.Equals(req.Direction, "previous", StringComparison.OrdinalIgnoreCase))
                        {
                            changed = lobby.PreviousPage();
                        }
                        else
                        {
                            changed = lobby.NextPage();
                        }
                        detail["changed"] = changed;
                        detail["lobbyPage"] = lobby.CurrentPageNumber;
                        detail["lobbyTotalPages"] = lobby.TotalPages;
                        detail["totalShowCount"] = lobby.TotalShowCount;
                        detail["cardCount"] = lobby.CardCount;
                        break;
                    }
                    case "connect_lan":
                    {
                        string url = !string.IsNullOrWhiteSpace(req.LanUrl) ? req.LanUrl : controller.ActiveLanServerUrl;
                        bool connected = await controller.ConnectLanUrlAsync(url);
                        detail["connected"] = connected;
                        detail["lanServerUrl"] = controller.ActiveLanServerUrl;
                        detail["totalShowCount"] = controller.AvailableShows.Count;
                        if (controller.cinemaLobby != null && controller.cinemaLobby.IsOpen)
                        {
                            detail["lobbyPage"] = controller.cinemaLobby.CurrentPageNumber;
                            detail["lobbyTotalPages"] = controller.cinemaLobby.TotalPages;
                        }
                        break;
                    }
                    case "toggle_quality_panel":
                    {
                        bool want = req.Enabled ?? !controller.QualityPanelOpen;
                        controller.SetQualityPanelOpen(want);
                        detail["qualityPanelOpen"] = controller.QualityPanelOpen;
                        detail["qualityPreset"] = GraphicsQualityConfig.GetPresetKey(controller.ActiveQualityPreset);
                        break;
                    }
                    case "set_quality_preset":
                    {
                        if (!GraphicsQualityConfig.TryParsePreset(req.Preset, out QualityPresetId preset))
                        {
                            tcs.TrySetResult(JsonError(400, "Bad Request", $"Unknown quality preset '{req.Preset}'. Use low, balanced, or high."));
                            return;
                        }
                        controller.ApplyQualityPreset(preset, persist: true);
                        var qs = controller.CurrentQualitySettings;
                        detail["qualityPreset"] = GraphicsQualityConfig.GetPresetKey(controller.ActiveQualityPreset);
                        detail["renderScale"] = Math.Round(qs.RenderScale, 2);
                        detail["msaa"] = qs.MsaaSamples;
                        detail["foveation"] = GraphicsQualityConfig.GetFoveationKey(qs.Foveation);
                        detail["waterReflection"] = qs.WaterReflection;
                        detail["actorFusion"] = qs.ActorFusion;
                        detail["fusionMode"] = GraphicsQualityConfig.GetFusionModeKey(qs.FusionMode);
                        detail["dynamicShadowMode"] = GraphicsQualityConfig.GetDynamicShadowKey(qs.DynamicShadow);
                        detail["atmosphereEnabled"] = qs.StageAtmosphere;
                        detail["reducedMotion"] = qs.ReducedMotion;
                        break;
                    }
                    case "set_quality_option":
                    {
                        var qs = controller.CurrentQualitySettings;
                        if (req.RenderScale.HasValue) qs.RenderScale = req.RenderScale.Value;
                        if (req.Msaa.HasValue) qs.MsaaSamples = req.Msaa.Value;
                        if (!string.IsNullOrWhiteSpace(req.Foveation) && GraphicsQualityConfig.TryParseFoveation(req.Foveation, out FoveationTier fTier))
                            qs.Foveation = fTier;
                        if (req.WaterReflection.HasValue) qs.WaterReflection = req.WaterReflection.Value;
                        if (!string.IsNullOrWhiteSpace(req.FusionMode) && GraphicsQualityConfig.TryParseFusionMode(req.FusionMode, out ActorFusionMode optFMode))
                            qs.FusionMode = optFMode;
                        else if (req.ActorFusion.HasValue) qs.ActorFusion = req.ActorFusion.Value;
                        if (!string.IsNullOrWhiteSpace(req.DynamicShadow) && GraphicsQualityConfig.TryParseDynamicShadow(req.DynamicShadow, out DynamicShadowMode dsMode))
                            qs.DynamicShadow = dsMode;
                        if (req.StageAtmosphere.HasValue) qs.StageAtmosphere = req.StageAtmosphere.Value;
                        if (req.ReducedMotion.HasValue) qs.ReducedMotion = req.ReducedMotion.Value;
                        controller.ApplyQualitySettings(qs, persist: true);
                        var applied = controller.CurrentQualitySettings;
                        detail["qualityPreset"] = GraphicsQualityConfig.GetPresetKey(controller.ActiveQualityPreset);
                        detail["renderScale"] = Math.Round(applied.RenderScale, 2);
                        detail["msaa"] = applied.MsaaSamples;
                        detail["foveation"] = GraphicsQualityConfig.GetFoveationKey(applied.Foveation);
                        detail["waterReflection"] = applied.WaterReflection;
                        detail["actorFusion"] = applied.ActorFusion;
                        detail["fusionMode"] = GraphicsQualityConfig.GetFusionModeKey(applied.FusionMode);
                        detail["dynamicShadowMode"] = GraphicsQualityConfig.GetDynamicShadowKey(applied.DynamicShadow);
                        detail["atmosphereEnabled"] = applied.StageAtmosphere;
                        detail["reducedMotion"] = applied.ReducedMotion;
                        break;
                    }
                    case "set_fusion_mode":
                    {
                        string rawMode = !string.IsNullOrWhiteSpace(req.FusionMode) ? req.FusionMode : req.SnapMode;
                        if (!GraphicsQualityConfig.TryParseFusionMode(rawMode, out ActorFusionMode fMode))
                        {
                            tcs.TrySetResult(JsonError(400, "Bad Request", $"Unknown fusion mode '{rawMode}'. Use off, phase1, or phase2."));
                            return;
                        }
                        controller.SetFusionMode(fMode, persist: true);
                        detail["fusionMode"] = GraphicsQualityConfig.GetFusionModeKey(controller.ActiveFusionMode);
                        detail["actorFusion"] = controller.actorFusionEnabled;
                        detail["dynamicShadowMode"] = GraphicsQualityConfig.GetDynamicShadowKey(controller.ActiveDynamicShadowMode);
                        detail["sh9Active"] = LuminaActorShadowFeature.Sh9Active;
                        detail["rimActive"] = LuminaActorShadowFeature.RimActive;
                        detail["shadowVolumeMode"] = LuminaActorShadowFeature.ActiveVolumeMode == ShadowVolumeEvolutionMode.Phase2EsmVsmRgba16F ? "rgba16f_vsm" : "rg16f";
                        break;
                    }
                    case "set_sort_mode":
                    {
                        string rawSort = !string.IsNullOrWhiteSpace(req.SortMode) ? req.SortMode : req.SnapMode;
                        if (!RadixSortReference.TryParseSortBitMode(rawSort, out GaussianSortBitMode sortMode))
                        {
                            tcs.TrySetResult(JsonError(400, "Bad Request", $"Unknown sort mode '{rawSort}'. Use 16bit or 32bit."));
                            return;
                        }
                        GaussianSplatRenderer.GlobalSortBitMode = sortMode;
                        detail["sortBitMode"] = GaussianSplatRenderer.ActiveSortBitModeKey;
                        detail["sortPasses"] = GaussianSplatRenderer.ActiveSortPassCount;
                        break;
                    }
                    case "set_tight_cutoff":
                    {
                        bool wantCutoff;
                        if (req.Enabled.HasValue)
                        {
                            wantCutoff = req.Enabled.Value;
                        }
                        else if (AutomationCommandParser.TryParseOnOff(req.TightCutoff ?? req.SnapMode, out bool parsedCutoff))
                        {
                            wantCutoff = parsedCutoff;
                        }
                        else
                        {
                            tcs.TrySetResult(JsonError(400, "Bad Request", $"Invalid tight cutoff value '{req.TightCutoff ?? req.SnapMode}'. Use on/off or enabled:true/false."));
                            return;
                        }
                        GaussianSplatRenderer.GlobalTightOpacityCutoff = wantCutoff;
                        detail["tightOpacityCutoff"] = GaussianSplatRenderer.GlobalTightOpacityCutoff;
                        break;
                    }
                    case "set_dynamic_shadow":
                    {
                        string rawMode = !string.IsNullOrWhiteSpace(req.DynamicShadow) ? req.DynamicShadow : req.SnapMode;
                        if (!GraphicsQualityConfig.TryParseDynamicShadow(rawMode, out DynamicShadowMode dsMode))
                        {
                            tcs.TrySetResult(JsonError(400, "Bad Request", $"Unknown dynamic shadow mode '{rawMode}'. Use realistic, eco, or off."));
                            return;
                        }
                        controller.SetDynamicShadowMode(dsMode, persist: true);
                        detail["dynamicShadowMode"] = GraphicsQualityConfig.GetDynamicShadowKey(controller.ActiveDynamicShadowMode);
                        detail["actorFusion"] = controller.actorFusionEnabled;
                        break;
                    }
                    case "toggle_actor_fusion":
                    {
                        bool want = req.Enabled ?? !controller.actorFusionEnabled;
                        controller.SetActorFusion(want, persist: true);
                        detail["actorFusion"] = controller.actorFusionEnabled;
                        detail["dynamicShadowMode"] = GraphicsQualityConfig.GetDynamicShadowKey(controller.ActiveDynamicShadowMode);
                        break;
                    }
                    case "toggle_palm":
                    {
                        bool want = req.Enabled ?? !controller.PalmModeActive;
                        controller.SetPalmMode(want);
                        detail["palmMode"] = controller.PalmModeActive;
                        break;
                    }
                    case "set_xray":
                    {
                        int targetMode = req.XrayMode ?? req.Index ?? 0;
                        controller.SetXrayMode(targetMode);
                        detail["xrayMode"] = controller.XrayMode;
                        break;
                    }
                    case "reset_quality_defaults":
                    {
                        controller.ResetQualityDefaults(persist: true);
                        detail["qualityPreset"] = GraphicsQualityConfig.GetPresetKey(controller.ActiveQualityPreset);
                        break;
                    }
                    case "start_show":
                    {
                        controller.IgniteFromStandby();
                        detail["standby"] = controller.IsStandby;
                        break;
                    }
                    case "skip_opening":
                    {
                        bool skipped = controller.SkipPrologue();
                        detail["skipped"] = skipped;
                        detail["playbackClock"] = Math.Round(controller.PlaybackClock, 3);
                        break;
                    }
                    case "switch_stage":
                    {
                        string targetStage = !string.IsNullOrWhiteSpace(req.StageId) ? req.StageId : req.ShowId;
                        if (string.IsNullOrWhiteSpace(targetStage))
                        {
                            tcs.TrySetResult(JsonError(400, "Bad Request", "switch_stage requires stageId."));
                            return;
                        }
                        await controller.EnterTheatreShowAsync(targetStage, autoStart: req.AutoStart ?? true);
                        detail["stageId"] = targetStage;
                        break;
                    }
                    case "toggle_water_reflection":
                    {
                        bool want = req.Enabled ?? !controller.waterReflectionEnabled;
                        controller.SetWaterReflection(want);
                        detail["waterReflection"] = controller.waterReflectionEnabled;
                        break;
                    }
                    case "toggle_props":
                    {
                        bool want = req.Enabled ?? !(controller.propManager != null && controller.propManager.ShowcaseTableActive);
                        await controller.SetPropsVisibleAsync(want);
                        detail["propsVisible"] = controller.propManager != null && controller.propManager.ShowcaseTableActive;
                        detail["activePropCount"] = controller.propManager != null ? controller.propManager.ActivePropCount : 0;
                        break;
                    }
                    case "load_timed_props_demo":
                    {
                        double appearSec = req.AppearSec ?? 12.0;
                        double dissolveSec = req.DissolveSec ?? 20.0;
                        await controller.LoadTimedPropsDemoAsync(appearSec, dissolveSec);
                        detail["appearSec"] = appearSec;
                        detail["dissolveSec"] = dissolveSec;
                        detail["spawnedPropCount"] = controller.propManager != null ? controller.propManager.SpawnedPropCount : 0;
                        detail["activePropCount"] = controller.propManager != null ? controller.propManager.ActivePropCount : 0;
                        break;
                    }
                    case "toggle_gesture_guide":
                    {
                        bool want = req.Enabled ?? !controller.GestureGuideOpen;
                        controller.SetGestureGuideOpen(want);
                        detail["gestureGuideOpen"] = controller.GestureGuideOpen;
                        detail["gestureGuideAtlasLoaded"] = controller.GestureGuideAtlasLoaded;
                        detail["gestureGuideCardCount"] = controller.GestureGuideCardCount;
                        break;
                    }
                    case "trigger_slap_swipe":
                    case "swap_cast":
                    {
                        bool triggered = controller.TriggerActorSwap();
                        detail["triggered"] = triggered;
                        detail["isActorSwapping"] = controller.IsActorSwapping;
                        detail["actorSwapPhase"] = controller.ActorSwapPhaseName;
                        detail["swapPhase"] = controller.ActorSwapPhaseName;
                        detail["swapLockedFrame"] = controller.SwapLockedFrame;
                        detail["actorId"] = controller.ActiveActorId;
                        detail["activeActorId"] = controller.ActiveActorId;
                        detail["actorFrameIndex"] = controller.CurrentActorFrameIndex;
                        break;
                    }
                    case "seek_frame":
                    {
                        int target = req.FrameIndex ?? 0;
                        int exact = await controller.SeekToFrameAsync(target, req.Pause);
                        detail["actorId"] = controller.ActiveActorId;
                        detail["actorFrameIndex"] = exact;
                        detail["actorTotalFrames"] = controller.CurrentActorTotalFrames;
                        detail["playing"] = controller.IsPlaying;
                        break;
                    }
                    case "freeze_swap_at":
                    {
                        float? hold = req.ScanProgress;
                        if (hold.HasValue && hold.Value < 0f) hold = null;
                        controller.SetSwapDebugHold(hold);
                        detail["freezeSwapAt"] = hold.HasValue ? (JToken)Math.Round(hold.Value, 3) : JValue.CreateNull();
                        detail["swapPhase"] = controller.ActorSwapPhaseName;
                        detail["swapScanProgress"] = Math.Round(controller.ActorSwapScanProgress, 3);
                        detail["dualRendererActive"] = controller.DualRendererActive;
                        break;
                    }
                    case "trigger_snap":
                    {
                        bool isCharged = string.Equals(req.SnapMode, "charged", StringComparison.OrdinalIgnoreCase) ||
                                         string.Equals(req.SnapMode, "charge", StringComparison.OrdinalIgnoreCase);
                        SnapTriggerKind kind = isCharged ? SnapTriggerKind.Charged : SnapTriggerKind.Quick;
                        SnapActionDecision decision = controller.TriggerSnap(kind);
                        detail["snapKind"] = isCharged ? "charged" : "quick";
                        detail["snapAction"] = decision.Action.ToString();
                        detail["strength"] = Math.Round(decision.Strength, 3);
                        detail["standby"] = controller.IsStandby;
                        break;
                    }
                    case "set_xray_lens":
                    {
                        int mode = req.XrayMode ?? (req.Enabled.HasValue ? (req.Enabled.Value ? 1 : 0) : 1);
                        Vector3? center = req.Position.HasValue
                            ? new Vector3(req.Position.Value.X, req.Position.Value.Y, req.Position.Value.Z)
                            : (Vector3?)null;
                        controller.SetXrayLensFromAutomation(mode, req.Source, center, req.Radius);
                        detail["xrayMode"] = controller.EffectiveXrayMode;
                        detail["xraySource"] = controller.ActiveXraySource;
                        detail["xrayLabel"] = controller.ActiveXrayLabel;
                        break;
                    }
                    case "set_palm_mode":
                    {
                        bool want = req.Enabled ?? !controller.PalmModeActive;
                        controller.SetPalmModeFromAutomation(want);
                        detail["palmModeActive"] = want;
                        detail["palmPhase"] = controller.PalmPhaseName;
                        detail["palmPhaseProgress"] = Math.Round(controller.PalmPhaseProgress, 3);
                        break;
                    }
                    case "freeze_palm_at":
                    {
                        if (string.IsNullOrWhiteSpace(req.HoldPhase) ||
                            string.Equals(req.HoldPhase, "none", StringComparison.OrdinalIgnoreCase) ||
                            string.Equals(req.HoldPhase, "clear", StringComparison.OrdinalIgnoreCase))
                        {
                            controller.SetPalmDebugHold(null, null);
                            detail["holdPhase"] = JValue.CreateNull();
                        }
                        else if (PalmDancerTransitionStateMachine.TryParsePhase(req.HoldPhase, out PalmDancerPhase parsedPhase))
                        {
                            float prog = req.HoldProgress ?? req.ScanProgress ?? 0.5f;
                            controller.SetPalmDebugHold(parsedPhase, prog);
                            detail["holdPhase"] = parsedPhase.ToString();
                            detail["holdProgress"] = Math.Round(prog, 3);
                        }
                        else
                        {
                            tcs.TrySetResult(JsonError(400, "Bad Request", $"Unknown palm holdPhase '{req.HoldPhase}'."));
                            return;
                        }
                        detail["palmPhase"] = controller.PalmPhaseName;
                        detail["palmPhaseProgress"] = Math.Round(controller.PalmPhaseProgress, 3);
                        break;
                    }
                    case "toggle_mr":
                    {
                        bool wantMr = req.Enabled ?? controller.InVrMode;
                        controller.SetRealityMode(!wantMr);
                        detail["inVrMode"] = controller.InVrMode;
                        break;
                    }
                    case "toggle_lotus":
                    {
                        bool want = req.Enabled ?? !(controller.lotusRelic != null && controller.lotusRelic.IsActive);
                        controller.SetLotusActive(want);
                        detail["lotusActive"] = controller.lotusRelic != null && controller.lotusRelic.IsActive;
                        break;
                    }
                    case "set_debug_hud":
                    {
                        bool want = req.Enabled ?? true;
                        controller.SetDebugHudVisible(want, persist: true);
                        detail["debugHudVisible"] = controller.DebugHudVisible;
                        detail["worldHudActive"] = controller.WorldHudPanelActive;
                        break;
                    }
                    case "toggle_debug_hud":
                    {
                        controller.ToggleDebugHud(persist: true);
                        detail["debugHudVisible"] = controller.DebugHudVisible;
                        detail["worldHudActive"] = controller.WorldHudPanelActive;
                        break;
                    }
                    case "set_legacy_ray":
                    {
                        bool want = req.Enabled ?? !controller.LegacyRayEnabled;
                        controller.SetLegacyRayEnabled(want, persist: true);
                        detail["legacyRayEnabled"] = controller.LegacyRayEnabled;
                        detail["gazeMode"] = controller.GazeModeApiName;
                        detail["visibleRayBeamCount"] = controller.VisibleRayBeamCount;
                        break;
                    }
                    case "set_gaze_sim":
                    {
                        bool simEnabled = req.Enabled ?? true;
                        GazePointerMode? parsedMode = null;
                        if (!string.IsNullOrWhiteSpace(req.GazeMode) &&
                            GazePointerConfig.TryParseMode(req.GazeMode, out GazePointerMode gm))
                        {
                            if (gm == GazePointerMode.DesktopMouse && !req.Enabled.HasValue)
                                simEnabled = false;
                            else
                                parsedMode = gm;
                        }

                        Vector3? originWs = req.Origin.HasValue
                            ? new Vector3(req.Origin.Value.X, req.Origin.Value.Y, req.Origin.Value.Z)
                            : (Vector3?)null;
                        Vector3? dirWs = req.GazeDirection.HasValue
                            ? new Vector3(req.GazeDirection.Value.X, req.GazeDirection.Value.Y, req.GazeDirection.Value.Z)
                            : (Vector3?)null;

                        if (!string.IsNullOrWhiteSpace(req.TargetId))
                        {
                            if (!controller.ResolveGazeTargetWorldPoint(req.TargetId, out Vector3 targetPt))
                            {
                                tcs.TrySetResult(JsonError(400, "Bad Request", $"Cannot resolve gaze target '{req.TargetId}'."));
                                return;
                            }
                            Vector3 camPos = originWs ?? (Camera.main != null ? Camera.main.transform.position : new Vector3(0f, 1.55f, -4.2f));
                            originWs = camPos;
                            dirWs = (targetPt - camPos).normalized;
                            detail["resolvedTargetPoint"] = new JArray(Math.Round(targetPt.x, 3), Math.Round(targetPt.y, 3), Math.Round(targetPt.z, 3));
                        }
                        else if (req.LookAt.HasValue)
                        {
                            Vector3 camPos = originWs ?? (Camera.main != null ? Camera.main.transform.position : new Vector3(0f, 1.55f, -4.2f));
                            Vector3 lookPt = new Vector3(req.LookAt.Value.X, req.LookAt.Value.Y, req.LookAt.Value.Z);
                            originWs = camPos;
                            dirWs = (lookPt - camPos).normalized;
                        }

                        controller.ConfigureGazeSimulationFromAutomation(
                            enabled: simEnabled,
                            mode: parsedMode,
                            eyeTracked: req.EyeTracked,
                            forceHeadFallback: parsedMode == GazePointerMode.HeadGaze ? true : (parsedMode == GazePointerMode.EyeGaze ? false : (bool?)null),
                            originWS: originWs,
                            directionWS: dirWs,
                            pinchClose01: req.PinchClose01);

                        if (req.Confirm == true)
                        {
                            bool left = string.Equals(req.Hand, "left", StringComparison.OrdinalIgnoreCase);
                            controller.QueueSimulatedConfirmFromAutomation(leftHand: left);
                        }

                        detail["gazeSimulated"] = controller.IsGazeSimulationActive;
                        detail["gazeMode"] = controller.GazeModeApiName;
                        detail["eyeTrackingActive"] = controller.EyeTrackingActive;
                        detail["legacyRayEnabled"] = controller.LegacyRayEnabled;
                        detail["visibleRayBeamCount"] = controller.VisibleRayBeamCount;
                        detail["hoveredTargetId"] = controller.HoveredTargetId;
                        detail["reticleVisible"] = controller.ReticleVisible;
                        break;
                    }
                    case "gaze_confirm":
                    case "pinch_confirm":
                    {
                        bool left = string.Equals(req.Hand, "left", StringComparison.OrdinalIgnoreCase);
                        controller.QueueSimulatedConfirmFromAutomation(leftHand: left);
                        detail["confirmed"] = true;
                        detail["hand"] = left ? "left" : "right";
                        detail["hoveredTargetId"] = controller.HoveredTargetId;
                        break;
                    }
                    case "simulate_eye_fallback":
                    {
                        bool fallback = req.Enabled ?? true;
                        controller.ConfigureGazeSimulationFromAutomation(
                            enabled: true,
                            mode: fallback ? GazePointerMode.HeadGaze : GazePointerMode.EyeGaze,
                            eyeTracked: !fallback,
                            forceHeadFallback: fallback);
                        detail["fallbackActive"] = fallback;
                        detail["gazeMode"] = controller.GazeModeApiName;
                        detail["eyeTrackingActive"] = controller.EyeTrackingActive;
                        detail["reticleVisible"] = controller.ReticleVisible;
                        break;
                    }
                    case "scrub_timeline":
                    {
                        float startF = req.StartFraction ?? (controller.ActiveDurationSec > 0.1
                            ? (float)(controller.PlaybackClock / controller.ActiveDurationSec)
                            : 0.15f);
                        float deltaM = req.DeltaMeters ?? (req.TargetFraction.HasValue
                            ? (req.TargetFraction.Value - startF) * LookPinchScrubStateMachine.DefaultFullBarHandTravelMeters
                            : 0.18f);
                        int steps = Mathf.Clamp(req.Steps ?? 6, 2, 20);
                        StartCoroutine(ScrubTimelineCoroutine(startF, deltaM, steps, tcs));
                        return;
                    }
                    case "set_mute":
                    {
                        bool wantMute = req.Enabled ?? !controller.IsMuted;
                        controller.SetMuted(wantMute);
                        detail["muted"] = controller.IsMuted;
                        break;
                    }
                    case "reset_ui_feedback_counters":
                    {
                        controller.ResetUiFeedbackCounters();
                        detail["reset"] = true;
                        break;
                    }
                    case "click_dock":
                    {
                        bool ok = controller.stageDock != null && controller.stageDock.TriggerActionById(req.DockId, req.Fraction ?? 0f);
                        if (!ok)
                        {
                            tcs.TrySetResult(JsonError(400, "Bad Request", $"Unknown dock button id '{req.DockId}'."));
                            return;
                        }
                        detail["dockId"] = req.DockId;
                        break;
                    }
                    case "back_to_lobby":
                    {
                        controller.EnterCinemaLobby();
                        detail["inCinemaLobby"] = controller.InCinemaLobby;
                        break;
                    }
                    case "set_camera":
                    {
                        if (controller.orbitCamera != null)
                        {
                            Vector3? pos = req.Position.HasValue ? new Vector3(req.Position.Value.X, req.Position.Value.Y, req.Position.Value.Z) : (Vector3?)null;
                            Vector3? lookAt = req.LookAt.HasValue ? new Vector3(req.LookAt.Value.X, req.LookAt.Value.Y, req.LookAt.Value.Z) : (Vector3?)null;
                            controller.orbitCamera.SetPoseFromAutomation(req.YawDeg, req.PitchDeg, req.Distance, pos, lookAt);
                        }
                        break;
                    }
                    case "set_head_pose":
                    {
                        if (controller.orbitCamera != null)
                        {
                            Vector3? pos = req.Position.HasValue ? new Vector3(req.Position.Value.X, req.Position.Value.Y, req.Position.Value.Z) : (Vector3?)null;
                            controller.orbitCamera.SetHeadPoseFromAutomation(pos, req.YawDeg, req.PitchDeg);
                        }
                        detail["plaqueYawErrorDeg"] = controller.openingCeremony != null ? Math.Round(controller.openingCeremony.PlaqueYawErrorDeg, 2) : 0.0;
                        break;
                    }
                    case "seek":
                    {
                        if (req.TimeSec.HasValue) controller.SeekToTime(req.TimeSec.Value);
                        else if (req.Fraction.HasValue) controller.SeekToFraction(req.Fraction.Value);
                        detail["playbackClock"] = Math.Round(controller.PlaybackClock, 3);
                        break;
                    }
                    case "quit":
                    {
                        detail["quitting"] = true;
                        tcs.TrySetResult(JsonOk(detail));
                        StartCoroutine(DelayedQuitCoroutine());
                        return;
                    }
                    default:
                    {
                        tcs.TrySetResult(JsonError(400, "Bad Request", $"Unsupported action '{req.Action}'."));
                        return;
                    }
                }

                tcs.TrySetResult(JsonOk(detail));
            }
            catch (Exception ex)
            {
                tcs.TrySetResult(JsonError(500, "Internal Server Error", ex.Message));
            }
        }

        private string ResolveShowTarget(AutomationActionRequest req)
        {
            if (!string.IsNullOrWhiteSpace(req.ShowId)) return req.ShowId.Trim();
            if (!string.IsNullOrWhiteSpace(req.StageId)) return req.StageId.Trim();
            if (req.Index.HasValue && controller != null)
            {
                int idx = req.Index.Value;
                var list = controller.AvailableShows;
                if (idx >= 0 && idx < list.Count) return list[idx].Id;
            }
            return null;
        }

        private IEnumerator DelayedQuitCoroutine()
        {
            yield return new WaitForSecondsRealtime(0.15f);
            controller?.TriggerQuitCleanly();
        }

        private IEnumerator ScrubTimelineCoroutine(float startFraction, float deltaMeters, int steps, TaskCompletionSource<HttpResponsePayload> tcs)
        {
            var dock = controller?.stageDock;
            if (dock == null)
            {
                tcs.TrySetResult(JsonError(400, "Bad Request", "StageDockController unavailable."));
                yield break;
            }

            int ticksBefore = controller.UiScrubTickSoundCount;
            dock.BeginLookPinchScrubFromAutomation(startFraction);
            for (int i = 1; i <= steps; i++)
            {
                yield return new WaitForSecondsRealtime(0.06f);
                dock.StepLookPinchScrubFromAutomation(deltaMeters * (i / (float)steps));
            }
            float finalFrac = dock.EndLookPinchScrubFromAutomation();
            int ticksAfter = controller.UiScrubTickSoundCount;

            tcs.TrySetResult(JsonOk(new JObject
            {
                ["ok"] = true,
                ["action"] = "scrub_timeline",
                ["startFraction"] = Math.Round(startFraction, 3),
                ["finalFraction"] = Math.Round(finalFrac, 3),
                ["playbackClock"] = Math.Round(controller.PlaybackClock, 3),
                ["scrubTicksEmitted"] = ticksAfter - ticksBefore,
                ["uiScrubTickSoundCount"] = ticksAfter
            }));
        }

        private IEnumerator UiFollowSmoothnessProbeCoroutine(TaskCompletionSource<HttpResponsePayload> tcs)
        {
            var ctrl = controller;
            var cam = ctrl?.orbitCamera;
            var dock = ctrl?.stageDock;
            if (ctrl == null || cam == null || dock == null || Camera.main == null)
            {
                tcs.TrySetResult(JsonError(400, "Bad Request", "Camera or StageDock unavailable for UI follow probe."));
                yield break;
            }

            const int sweepFrames = 20;
            const int settleFrames = 12;
            const float startYaw = -16f;
            const float endYaw = 16f;

            // Snap to start yaw and allow a few frames to settle cleanly
            cam.SetPoseFromAutomation(startYaw, null, null, null, null);
            for (int w = 0; w < 10; w++)
                yield return new WaitForEndOfFrame();

            var samples = new JArray();
            int reverseBounceCount = 0;
            bool monotonicSettle = true;
            float maxAngularErrDeg = 0f;
            float maxScreenXJump = 0f;
            float prevScreenX = -1f;
            float prevSettleErr = float.MaxValue;
            float prevWorldAzimuth = float.NaN;
            int totalFrames = sweepFrames + settleFrames;

            for (int i = 0; i < totalFrames; i++)
            {
                bool inSweep = i < sweepFrames;
                float t = inSweep ? (i / (float)(sweepFrames - 1)) : 1f;
                float targetYaw = Mathf.Lerp(startYaw, endYaw, t);
                cam.SetPoseFromAutomation(targetYaw, null, null, null, null);

                // Wait until DesktopOrbitCamera.LateUpdate(-50) and StageDockController.LateUpdate(+200) complete
                yield return new WaitForEndOfFrame();

                Camera mainCam = Camera.main;
                Transform camT = mainCam.transform;
                Vector3 dockPos = dock.DockWorldPosition;
                Vector3 vp = mainCam.WorldToViewportPoint(dockPos);
                Vector3 toDock = dockPos - camT.position;
                float angleToFwd = Vector3.Angle(toDock, camT.forward);
                float angErr = dock.LastDockAngularErrorDeg;
                float dockAzimuth = Mathf.Atan2(toDock.x, toDock.z) * Mathf.Rad2Deg;

                if (angErr > maxAngularErrDeg) maxAngularErrDeg = angErr;
                float dxScreen = prevScreenX >= 0f ? Mathf.Abs(vp.x - prevScreenX) : 0f;
                if (dxScreen > maxScreenXJump) maxScreenXJump = dxScreen;
                prevScreenX = vp.x;

                // During positive yaw sweep (-16 -> +16 deg), dock azimuth must advance monotonically without reverse bounce
                if (inSweep && !float.IsNaN(prevWorldAzimuth))
                {
                    float dAz = Mathf.DeltaAngle(prevWorldAzimuth, dockAzimuth);
                    if (dAz < -0.05f)
                    {
                        reverseBounceCount++;
                    }
                }
                prevWorldAzimuth = dockAzimuth;

                // During settle phase, angular error to target must decay monotonically
                if (!inSweep)
                {
                    if (angErr > prevSettleErr + 0.05f)
                    {
                        monotonicSettle = false;
                    }
                    prevSettleErr = angErr;
                }

                samples.Add(new JObject
                {
                    ["frame"] = i,
                    ["phase"] = inSweep ? "sweep" : "settle",
                    ["camYawDeg"] = Math.Round(cam.yawDeg, 3),
                    ["dockPos"] = new JArray(Math.Round(dockPos.x, 4), Math.Round(dockPos.y, 4), Math.Round(dockPos.z, 4)),
                    ["dockViewport"] = new JArray(Math.Round(vp.x, 4), Math.Round(vp.y, 4), Math.Round(vp.z, 4)),
                    ["dockAzimuthDeg"] = Math.Round(dockAzimuth, 3),
                    ["angleToCamFwdDeg"] = Math.Round(angleToFwd, 3),
                    ["angularErrorDeg"] = Math.Round(angErr, 3)
                });
            }

            float finalErr = dock.LastDockAngularErrorDeg;
            // Restore camera cleanly to stage default seat
            ctrl.ResetDesktopCameraForStage(ctrl.CurrentStageId);

            bool passed = reverseBounceCount == 0 && monotonicSettle && finalErr < 1.5f && maxScreenXJump < 0.08f;
            tcs.TrySetResult(JsonOk(new JObject
            {
                ["ok"] = true,
                ["passed"] = passed,
                ["sweepFrames"] = sweepFrames,
                ["settleFrames"] = settleFrames,
                ["reverseBounceCount"] = reverseBounceCount,
                ["monotonicSettle"] = monotonicSettle,
                ["maxAngularErrorDeg"] = Math.Round(maxAngularErrDeg, 3),
                ["finalAngularErrorDeg"] = Math.Round(finalErr, 3),
                ["maxScreenXJump"] = Math.Round(maxScreenXJump, 4),
                ["frames"] = samples
            }));
        }

        private static bool TryParseVec3Csv(Dictionary<string, string> query, string key, out Vector3 v)
        {
            v = Vector3.zero;
            if (query == null || !query.TryGetValue(key, out string raw) || string.IsNullOrWhiteSpace(raw))
                return false;
            string[] parts = raw.Split(',');
            if (parts.Length != 3) return false;
            if (float.TryParse(parts[0], System.Globalization.NumberStyles.Float, System.Globalization.CultureInfo.InvariantCulture, out float x) &&
                float.TryParse(parts[1], System.Globalization.NumberStyles.Float, System.Globalization.CultureInfo.InvariantCulture, out float y) &&
                float.TryParse(parts[2], System.Globalization.NumberStyles.Float, System.Globalization.CultureInfo.InvariantCulture, out float z))
            {
                v = new Vector3(x, y, z);
                return true;
            }
            return false;
        }

        private IEnumerator TryCaptureRealXrStereoEyeCoroutine(
            Action<Texture2D, int, int, double, double, string> onDone)
        {
            Camera mainCam = Camera.main;
            if (mainCam == null)
            {
                onDone(null, 0, 0, 0.0, 0.0, "Camera.main is null");
                yield break;
            }

            int eyeW = Math.Max(64, XRSettings.eyeTextureWidth);
            int eyeH = Math.Max(64, XRSettings.eyeTextureHeight);
            int outW = 1024;
            int outH = Math.Max(256, (int)Math.Round(1024.0 * eyeH / Math.Max(1, eyeW)));

            var dstDesc = new RenderTextureDescriptor(outW, outH)
            {
                graphicsFormat = UnityEngine.Experimental.Rendering.GraphicsFormat.R8G8B8A8_SRGB,
                depthStencilFormat = UnityEngine.Experimental.Rendering.GraphicsFormat.None,
                msaaSamples = 1,
                useMipMap = false,
                autoGenerateMips = false
            };
            var dstRt = new RenderTexture(dstDesc) { name = "LuminaAutomationStereoReadbackRT" };
            dstRt.Create();

            RTHandle dstHandle = RTHandles.Alloc(dstRt);
            var req = new Lumina.Rendering.GaussianSplatRenderFeature.StereoCaptureRequest
            {
                TargetCamera = mainCam,
                DestRTHandle = dstHandle,
                Completed = false,
                Diag = "pending"
            };

            Lumina.Rendering.GaussianSplatRenderFeature.PendingStereoCapture = req;
            int waitFrames = 0;
            while (!req.Completed && waitFrames < 12)
            {
                waitFrames++;
                yield return new WaitForEndOfFrame();
            }
            if (ReferenceEquals(Lumina.Rendering.GaussianSplatRenderFeature.PendingStereoCapture, req))
            {
                Lumina.Rendering.GaussianSplatRenderFeature.PendingStereoCapture = null;
            }

            RenderTexture prevActive = RenderTexture.active;
            try
            {
                if (!req.Completed)
                {
                    onDone(null, 0, 0, 0.0, 0.0, $"stereo pass did not fire within {waitFrames} frames");
                    yield break;
                }

                RenderTexture.active = dstRt;
                var tex = new Texture2D(outW, outH, TextureFormat.RGB24, false);
                tex.ReadPixels(new Rect(0, 0, outW, outH), 0, 0);
                tex.Apply(false, false);
                RenderTexture.active = prevActive;

                ComputeBrightnessStats(tex, out double meanLuma, out double nonBlackPct);
                string diag = $"{req.Diag} meanLuma={meanLuma:F1} nonBlack={nonBlackPct:F1}%";
                Debug.Log($"[Lumina.Automation] StereoEyeCapture: {diag}");
                onDone(tex, outW, outH, meanLuma, nonBlackPct, diag);
            }
            catch (Exception ex)
            {
                onDone(null, 0, 0, 0.0, 0.0, $"stereo readback exception: {ex.Message}");
            }
            finally
            {
                RenderTexture.active = prevActive;
                dstHandle?.Release();
                if (dstRt != null)
                {
                    dstRt.Release();
                    Destroy(dstRt);
                }
            }
        }

        private static void ComputeBrightnessStats(Texture2D tex, out double meanLuma, out double nonBlackPct)
        {
            meanLuma = 0.0;
            nonBlackPct = 0.0;
            if (tex == null) return;
            Color32[] px = tex.GetPixels32();
            if (px == null || px.Length == 0) return;
            double sum = 0.0;
            int nb = 0;
            for (int i = 0; i < px.Length; i++)
            {
                int r = px[i].r, g = px[i].g, b = px[i].b;
                sum += 0.2126 * r + 0.7152 * g + 0.0722 * b;
                if (r > 8 || g > 8 || b > 8) nb++;
            }
            meanLuma = sum / px.Length;
            nonBlackPct = 100.0 * nb / px.Length;
        }

        private IEnumerator CaptureScreenshotCoroutine(string outPath, bool wantJson, Dictionary<string, string> query, TaskCompletionSource<HttpResponsePayload> tcs)
        {
            Texture2D tex = null;
            RenderTexture xrRt = null;
            GameObject xrCamGo = null;
            RenderTexture prevActive = RenderTexture.active;
            string captureModeUsed = "screen";
            string captureDiag = "";
            double meanLuma = 0.0;
            double nonBlackPct = 0.0;

            string reqMode = (query != null && query.TryGetValue("mode", out string mVal) && !string.IsNullOrWhiteSpace(mVal))
                ? mVal.Trim().ToLowerInvariant()
                : "";
            bool hasPoseOverride = TryParseVec3Csv(query, "pos", out Vector3 qPos);
            bool wantStereo = XRSettings.isDeviceActive &&
                              (reqMode == "stereo" || (string.IsNullOrEmpty(reqMode) && !hasPoseOverride));

            int w = Screen.width;
            int h = Screen.height;

            if (wantStereo)
            {
                yield return TryCaptureRealXrStereoEyeCoroutine((capturedTex, cw, ch, luma, nbPct, diag) =>
                {
                    tex = capturedTex;
                    w = cw;
                    h = ch;
                    meanLuma = luma;
                    nonBlackPct = nbPct;
                    captureDiag = diag;
                });
                if (tex != null)
                {
                    captureModeUsed = "xr-stereo-rendergraph";
                }
            }
            else
            {
                yield return new WaitForEndOfFrame();
            }

            try
            {
                if (tex != null)
                {
                    // Already captured via real XR stereo RenderGraph pass
                }
                else if (XRSettings.isDeviceActive && Camera.main != null && reqMode != "stereo")
                {
                    // Fallback / explicit pose-override monocular capture on live GPU
                    int reqMsaa = 1;
                    if (query != null && query.TryGetValue("msaa", out string msaaRaw) && int.TryParse(msaaRaw, out int parsedMsaa))
                    {
                        if (parsedMsaa == 2 || parsedMsaa == 4) reqMsaa = parsedMsaa;
                    }
                    captureModeUsed = reqMsaa > 1 ? $"xr-monocular-msaa{reqMsaa}x" : "xr-monocular-camera";
                    w = 1280;
                    h = 720;
                    var desc = new RenderTextureDescriptor(w, h)
                    {
                        graphicsFormat = UnityEngine.Experimental.Rendering.GraphicsFormat.R8G8B8A8_SRGB,
                        depthStencilFormat = UnityEngine.Experimental.Rendering.GraphicsFormat.D24_UNorm,
                        msaaSamples = reqMsaa,
                        useMipMap = false,
                        autoGenerateMips = false
                    };
                    xrRt = new RenderTexture(desc) { name = "LuminaAutomationXrCaptureRT" };
                    xrRt.Create();

                    Camera mainCam = Camera.main;
                    xrCamGo = new GameObject("LuminaAutomationXrCaptureCam");
                    var shotCam = xrCamGo.AddComponent<Camera>();
                    shotCam.enabled = false;
                    shotCam.clearFlags = mainCam.clearFlags;
                    shotCam.backgroundColor = mainCam.backgroundColor;
                    shotCam.cullingMask = mainCam.cullingMask;
                    shotCam.nearClipPlane = mainCam.nearClipPlane;
                    shotCam.farClipPlane = mainCam.farClipPlane;
                    shotCam.fieldOfView = 55f;
                    shotCam.allowHDR = false;
                    shotCam.allowMSAA = reqMsaa > 1;
                    shotCam.targetTexture = xrRt;

                    var camData = xrCamGo.AddComponent<UniversalAdditionalCameraData>();
                    camData.renderPostProcessing = false;
                    camData.antialiasing = AntialiasingMode.None;
                    camData.allowXRRendering = false;
                    camData.renderShadows = false;

                    if (hasPoseOverride)
                    {
                        xrCamGo.transform.position = qPos;
                        if (TryParseVec3Csv(query, "lookAt", out Vector3 qLook))
                            xrCamGo.transform.LookAt(qLook, Vector3.up);
                        else
                            xrCamGo.transform.rotation = mainCam.transform.rotation;
                    }
                    else
                    {
                        xrCamGo.transform.SetPositionAndRotation(mainCam.transform.position, mainCam.transform.rotation);
                    }

                    shotCam.Render();
                    RenderTexture.active = xrRt;
                    tex = new Texture2D(w, h, TextureFormat.RGB24, false);
                    tex.ReadPixels(new Rect(0, 0, w, h), 0, 0);
                    tex.Apply(false, false);
                    RenderTexture.active = prevActive;
                    ComputeBrightnessStats(tex, out meanLuma, out nonBlackPct);
                    captureDiag = $"camera msaa={reqMsaa}x meanLuma={meanLuma:F1} nonBlack={nonBlackPct:F1}%";
                }
                else if (wantStereo)
                {
                    tcs.TrySetResult(JsonError(500, "Internal Server Error", $"Real XR stereo capture failed: {captureDiag}"));
                    yield break;
                }
                else
                {
                    tex = new Texture2D(w, h, TextureFormat.RGB24, false);
                    tex.ReadPixels(new Rect(0, 0, w, h), 0, 0);
                    tex.Apply(false, false);
                    ComputeBrightnessStats(tex, out meanLuma, out nonBlackPct);
                }

                byte[] png = tex.EncodeToPNG();

                if (!string.IsNullOrWhiteSpace(outPath))
                {
                    string dir = Path.GetDirectoryName(outPath);
                    if (!string.IsNullOrEmpty(dir)) Directory.CreateDirectory(dir);
                    File.WriteAllBytes(outPath, png);
                }

                if (wantJson)
                {
                    tcs.TrySetResult(JsonOk(new JObject
                    {
                        ["ok"] = true,
                        ["mode"] = captureModeUsed,
                        ["diag"] = captureDiag,
                        ["meanLuma"] = Math.Round(meanLuma, 2),
                        ["nonBlackPct"] = Math.Round(nonBlackPct, 2),
                        ["path"] = outPath ?? "",
                        ["width"] = w,
                        ["height"] = h,
                        ["bytes"] = png.Length
                    }));
                }
                else
                {
                    tcs.TrySetResult(new HttpResponsePayload
                    {
                        StatusCode = 200,
                        StatusText = "OK",
                        ContentType = "image/png",
                        Body = png
                    });
                }
            }
            catch (Exception ex)
            {
                tcs.TrySetResult(JsonError(500, "Internal Server Error", $"Screenshot capture failed: {ex.Message}"));
            }
            finally
            {
                RenderTexture.active = prevActive;
                if (xrCamGo != null) Destroy(xrCamGo);
                if (xrRt != null)
                {
                    xrRt.Release();
                    Destroy(xrRt);
                }
                if (tex != null) Destroy(tex);
            }
        }

        private void AcceptLoop()
        {
            var token = _serverCts != null ? _serverCts.Token : CancellationToken.None;
            while (!token.IsCancellationRequested && _listener != null)
            {
                try
                {
                    TcpClient client = _listener.AcceptTcpClient();
                    ThreadPool.QueueUserWorkItem(_ => HandleClientConnection(client, token));
                }
                catch (SocketException)
                {
                    break;
                }
                catch (ObjectDisposedException)
                {
                    break;
                }
                catch
                {
                    if (token.IsCancellationRequested) break;
                }
            }
        }

        private void HandleClientConnection(TcpClient client, CancellationToken ct)
        {
            using (client)
            {
                try
                {
                    client.ReceiveTimeout = 5000;
                    client.SendTimeout = 10000;
                    using NetworkStream stream = client.GetStream();

                    if (!TryReadHttpRequest(stream, out string method, out string rawTarget, out string body))
                    {
                        WriteHttpResponse(stream, JsonError(400, "Bad Request", "Malformed HTTP request."));
                        return;
                    }

                    string path = rawTarget;
                    string queryStr = "";
                    int qIdx = rawTarget.IndexOf('?');
                    if (qIdx >= 0)
                    {
                        path = rawTarget.Substring(0, qIdx);
                        queryStr = rawTarget.Substring(qIdx + 1);
                    }

                    var item = new PendingWorkItem
                    {
                        Method = method.ToUpperInvariant(),
                        Path = path,
                        Query = AutomationCommandParser.ParseQueryString(queryStr),
                        BodyText = body,
                        Tcs = new TaskCompletionSource<HttpResponsePayload>(TaskCreationOptions.RunContinuationsAsynchronously)
                    };
                    _mainThreadQueue.Enqueue(item);

                    HttpResponsePayload resp;
                    if (item.Tcs.Task.Wait(25000, ct))
                    {
                        resp = item.Tcs.Task.Result;
                    }
                    else
                    {
                        resp = JsonError(504, "Gateway Timeout", "Unity main thread action timed out.");
                    }

                    WriteHttpResponse(stream, resp);
                }
                catch
                {
                    // Client disconnected or server shutting down
                }
            }
        }

        private static bool TryReadHttpRequest(NetworkStream stream, out string method, out string target, out string body)
        {
            method = "";
            target = "";
            body = "";

            var headerBytes = new List<byte>(1024);
            var buf = new byte[1];
            int state = 0;
            while (headerBytes.Count < 16384)
            {
                int r = stream.Read(buf, 0, 1);
                if (r <= 0) return false;
                byte b = buf[0];
                headerBytes.Add(b);
                if ((state == 0 && b == '\r') || (state == 1 && b == '\n') || (state == 2 && b == '\r') || (state == 3 && b == '\n'))
                {
                    state++;
                    if (state == 4) break;
                }
                else
                {
                    state = (b == '\r') ? 1 : 0;
                }
            }

            if (state != 4) return false;
            string headerText = Encoding.ASCII.GetString(headerBytes.ToArray());
            string[] lines = headerText.Split(new[] { "\r\n" }, StringSplitOptions.None);
            if (lines.Length == 0) return false;

            string[] reqParts = lines[0].Split(' ');
            if (reqParts.Length < 2) return false;
            method = reqParts[0].Trim();
            target = reqParts[1].Trim();

            int contentLength = 0;
            for (int i = 1; i < lines.Length; i++)
            {
                int colon = lines[i].IndexOf(':');
                if (colon <= 0) continue;
                string k = lines[i].Substring(0, colon).Trim();
                string v = lines[i].Substring(colon + 1).Trim();
                if (string.Equals(k, "Content-Length", StringComparison.OrdinalIgnoreCase))
                {
                    int.TryParse(v, out contentLength);
                }
            }

            if (contentLength > 0 && contentLength <= 65536)
            {
                var bodyBytes = new byte[contentLength];
                int read = 0;
                while (read < contentLength)
                {
                    int n = stream.Read(bodyBytes, read, contentLength - read);
                    if (n <= 0) break;
                    read += n;
                }
                body = Encoding.UTF8.GetString(bodyBytes, 0, read);
            }
            return true;
        }

        private static void WriteHttpResponse(NetworkStream stream, HttpResponsePayload resp)
        {
            byte[] body = resp.Body ?? Array.Empty<byte>();
            string head =
                $"HTTP/1.1 {resp.StatusCode} {resp.StatusText}\r\n" +
                $"Content-Type: {resp.ContentType}\r\n" +
                $"Content-Length: {body.Length}\r\n" +
                "Cache-Control: no-store\r\n" +
                "Connection: close\r\n\r\n";
            byte[] headBytes = Encoding.ASCII.GetBytes(head);
            stream.Write(headBytes, 0, headBytes.Length);
            if (body.Length > 0) stream.Write(body, 0, body.Length);
            stream.Flush();
        }

        private static HttpResponsePayload JsonOk(JObject obj) => new HttpResponsePayload
        {
            StatusCode = 200,
            StatusText = "OK",
            ContentType = "application/json; charset=utf-8",
            Body = Encoding.UTF8.GetBytes(obj.ToString(Formatting.None))
        };

        private static HttpResponsePayload JsonError(int code, string status, string message) => new HttpResponsePayload
        {
            StatusCode = code,
            StatusText = status,
            ContentType = "application/json; charset=utf-8",
            Body = Encoding.UTF8.GetBytes(new JObject { ["ok"] = false, ["error"] = message }.ToString(Formatting.None))
        };
    }
}

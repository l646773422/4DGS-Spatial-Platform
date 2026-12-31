using System;
using System.Collections;
using System.Collections.Generic;
using System.IO;
using System.Threading;
using System.Threading.Tasks;
using Lumina.Cinema;
using Lumina.Core;
using Lumina.Interaction;
using Lumina.Rendering;
using Lumina.Stages;
using Lumina.Vfx;
using Lumina.XR;
using UnityEngine;

namespace Lumina.Playback
{
    /// <summary>
    /// Top-level native player controller wiring StageManager (all 9 stages + HDR + widgets),
    /// ShowSpectacleController (Star Core, Follow Shaft, Floor Sigil, Particle Swarm),
    /// ShowPropManager (3DGS display table + grabbable props), ShowInteractionController
    /// (X-Ray Lens, Palm Mode, Ignite, Grab, Wave Ripples), ShowAudioController, and GPU 4DGS playback.
    /// </summary>
    public sealed class ShowPlayerController : MonoBehaviour
    {
        [Header("Scene References")]
        public GaussianSplatRenderer actorRenderer;
        public Transform stageContainer;
        public StageManager stageManager;
        public ShowSpectacleController spectacleController;
        public ShowPropManager propManager;
        public ShowInteractionController interactionController;
        public CinemaLobbyController cinemaLobby;
        public StageDockController stageDock;
        public InteractionGuideOverlay interactionGuide;
        public QualitySettingsPanel qualitySettingsPanel;
        public ViewingZoneGuide viewingZoneGuide;
        public OpeningCeremonyController openingCeremony;
        public OpenXrHandsBridge handsBridge;
        public OpenXrEyeGazeBridge eyeGazeBridge;
        public XrOriginRig xrOrigin;
        public XrPointerRayVisual pointerRay;
        public NativeStageAtmosphere nativeAtmosphere;
        public GestureVfxAndConsole gestureVfx;
        public LotusRelicController lotusRelic;
        public DesktopOrbitCamera orbitCamera;
        public PicoOpenXrBootstrap xrBootstrap;
        public ShowAudioController audioController;
        public LuminaBenchRecorder benchRecorder;
        public WorldSpaceHud worldHud;
        public LuminaAutomationServer automationServer;
        public RemoteDirectorClient directorClient;

        [Header("Connection & Startup")]
        public string lanServerUrl = "http://127.0.0.1:8765";
        public bool autoLoadOnStart = true;
        public bool startInCinemaLobby = true;
        public bool showDebugHud = DebugHudConfig.DefaultVisible;
        public bool showLegacyOnGui = false;

        private LuminaBuildInfoData _buildInfo = new LuminaBuildInfoData();
        private string _activeActorSourceFile = "";
        private string _activeActorSourceStrategy = "";
        private bool _activeActorIsFallback;
        private string _activeActorFallbackReason = "";
        private string _incomingActorSourceStrategy = "";

        private LuminaLanClient _lanClient;
        private LuminaAssetStore _assetStore;
        private readonly XrInputAdapter _input = new XrInputAdapter();
        private readonly HandGestureRecognizer _gestureRecognizer = new HandGestureRecognizer();
        private readonly BareHandGestureSession _bareHandSession = new BareHandGestureSession();
        private readonly PalmDancerTransitionStateMachine _palmTransition = new PalmDancerTransitionStateMachine();
        private PalmDancerTransitionOutput _lastPalmOutput = new PalmDancerTransitionOutput { IsVisible = true, OpacityMultiplier = 1f, TargetHeightMeters = 1.6f };
        private Vector3 _lastPalmAnchorPos = new Vector3(0f, 1.15f, -3.5f);
        private bool _hasLastPalmAnchor;
        private readonly ActorSwapStateMachine _actorSwap = new ActorSwapStateMachine();
        private readonly OpeningReadinessGate _openingReadinessGate = new OpeningReadinessGate();
        private readonly UiFeedbackGate _uiFeedback = new UiFeedbackGate();
        private int _savedWindowWidth = DesktopWindowPolicy.FallbackWidth;
        private int _savedWindowHeight = DesktopWindowPolicy.FallbackHeight;
        private CancellationTokenSource _actorSwapCts;
        private string _lastSnapKind = "none";
        private string _lastSnapAction = "none";
        private float _lastSnapStrength;
        private int _snapTriggerCount;
        private bool _inVrMode = true;
        private bool _desktopTelekinesisActive;
        private readonly List<RemoteShowSummary> _availableShows = new List<RemoteShowSummary>();
        private readonly List<RemoteSequenceSummary> _availableSequences = new List<RemoteSequenceSummary>();
        private Dictionary<string, ActorCatalogEntry> _actorCatalog = new Dictionary<string, ActorCatalogEntry>(StringComparer.OrdinalIgnoreCase);
        private string _defaultShowId = LuminaBundleManifest.DefaultShowIdFallback;
        private int _currentShowIdx = -1;
        private string _localRepoRoot;
        private bool _inCinemaLobby;
        private bool _standby;
        private double _plaqueIgnitedAt = -999.0;
        private OpeningFrameState _lastOpening;
        private bool _muted;
        private bool _reducedMotion;
        private GraphicsQualitySettings _qualitySettings = GraphicsQualityConfig.Default;
        [Header("Configurable Stage Optics")]
        public bool waterReflectionEnabled = false;
        public bool actorFusionEnabled = true;
        public bool stageAtmosphereEnabled = true;
        private float _stageShadowWeight = 1.0f;
        private float _stageActorReferenceHeight = 1.62f;

        private ShowBlueprintModel _blueprint;
        private PresentationLine _line;
        private FtcSequenceInfo _ftcSequence;
        private byte[] _ftcBytes;
        private ActorCalibration _ftcCalibration;
        private int _activeFtcSegment = -1;
        private readonly DecodedGaussianFrame[] _ftcDecodedSegments = new DecodedGaussianFrame[64];
        private CancellationTokenSource _ftcDecodeCts;
        private Task _ftcDecodeTask;
        private SequenceStreamer _gsseqStreamer;
        private SequenceStreamer _incomingGsseqStreamer;
        private DecodedGaussianFrame _incomingSwapFrame;
        private GaussianSplatRenderer _transitionActorRenderer;
        private Vector3 _incomingAlignedLocalPos;
        private Quaternion _incomingLocalRot;
        private float _incomingTargetHeight = 1.6f;
        private double _actorAnimClockSec;
        private int _lastUploadedGsseqFrame = -1;
        private float _nextActorLogTime;

        private bool _playing = true;
        private double _playbackClock;
        private string _statusText = "Initializing...";
        private float _smoothedFps = 90f;
        private readonly CancellationTokenSource _cts = new CancellationTokenSource();
        private int _showLoadGeneration;
        private CancellationTokenSource _showLoadCts;
        private bool _lanProbeRunning;
        private bool _skipStartupLanProbe;

        // Public read-only accessors for LuminaAutomationServer & diagnostics
        public bool InCinemaLobby => _inCinemaLobby;
        public bool InVrMode => _inVrMode;
        public bool IsStandby => _standby;
        public bool IsPlaying => _playing;
        public bool IsMuted => _muted;
        public bool DebugHudVisible => showDebugHud;
        public bool WorldHudPanelActive => worldHud != null && worldHud.IsPanelActive;
        public GazePointerMode CurrentGazeMode => _input.CurrentGazeMode;
        public string GazeModeApiName => GazePointerConfig.ToApiString(_input.CurrentGazeMode);
        public bool EyeTrackingActive => _input.EyeTrackingActive;
        public bool EyeTrackingSupported => _input.EyeTrackingSupported;
        public bool EyeTrackingAuthorized => _input.EyeTrackingAuthorized;
        public bool LegacyRayEnabled => _input.LegacyRayEnabled;
        public bool IsGazeSimulationActive => _input.IsGazeSimulationActive;
        public bool PrePinchLocked => _input.PrePinchLocked;
        public int VisibleRayBeamCount => pointerRay != null ? pointerRay.VisibleRayBeamCount : 0;
        public string HoveredTargetId => _input.HoveredTargetId ?? "";
        public bool ReticleVisible => pointerRay != null && pointerRay.ReticleVisible;
        public int UiHoverSoundCount => _uiFeedback.HoverSoundCount;
        public int UiConfirmSoundCount => _uiFeedback.ConfirmSoundCount;
        public int UiScrubTickSoundCount => _uiFeedback.ScrubTickSoundCount;
        public int UiMutedSuppressedCount => _uiFeedback.MutedSuppressedCount;
        public int UiHoverHapticCount => _uiFeedback.HoverHapticCount;
        public int UiConfirmHapticCount => _uiFeedback.ConfirmHapticCount;
        public bool DockExpanded => stageDock != null && stageDock.Expanded;
        public bool DockScrubbing => stageDock != null && stageDock.IsScrubbing;
        public float DockScrubFraction => stageDock != null ? stageDock.ScrubFraction : 0f;
        public LuminaBuildInfoData BuildInfo => _buildInfo;
        public string BuildVersionLobbyBanner => LuminaBuildInfo.FormatLobbyBanner(_buildInfo, _assetStore?.Manifest);
        public string EffectiveBundleSummary => LuminaBuildInfo.ResolveEffectiveBundleSummary(_buildInfo, _assetStore?.Manifest);
        public bool BuildBundleHealthy => LuminaBuildInfo.IsBundleHealthy(_buildInfo, _assetStore?.Manifest);
        public string ActiveActorSourceSummary => DebugHudConfig.FormatActorSourceLine(
            _activeActorSourceFile, _activeActorSourceStrategy, _activeActorIsFallback, _activeActorFallbackReason);
        public bool ActiveActorIsFallback => _activeActorIsFallback;
        public string ActiveActorFallbackReason => _activeActorFallbackReason;
        public bool DirectorConnected => directorClient != null && directorClient.IsConnected;
        public string DirectorClientId => directorClient?.ClientId ?? "";
        public string DirectorDeviceName => directorClient?.DeviceName ?? "";
        public string LastDirectorCommand => directorClient?.LastCommandAction ?? "";
        public int LastDirectorCommandSeq => directorClient != null ? directorClient.LastCommandSeq : 0;
        public int DirectorCommandCount => directorClient != null ? directorClient.ExecutedCommandCount : 0;
        public bool HasHybridGrass => stageManager != null && stageManager.HasHybridGrass;
        public int HybridGrassBladeCount => stageManager != null ? stageManager.HybridGrassBladeCount : 0;
        public string HybridGrassMode => stageManager?.HybridGrassMode ?? "none";
        public int CloudMaterialCount => stageManager != null ? stageManager.CloudMaterialCount : 0;
        public float CloudAnimationPhase => stageManager != null ? stageManager.CloudAnimationPhase : 0f;
        public bool IsStageReady => stageManager != null && stageManager.IsStageReady;
        public bool IsActorReady => actorRenderer != null && actorRenderer.SplatCount > 0;
        public bool OpeningReadinessHeld => _openingReadinessGate.IsHolding;
        public double OpeningReadinessHoldSec => _openingReadinessGate.HoldElapsedSec;
        public bool IsFullscreen => Screen.fullScreenMode != FullScreenMode.Windowed;
        public int WindowWidth => Screen.width;
        public int WindowHeight => Screen.height;
        public double PlaybackClock => _playbackClock;
        public OpeningFrameState LastOpening => _lastOpening;
        public float SmoothedFps => _smoothedFps;
        public string CurrentShowId => _blueprint?.Id ?? "";
        public string CurrentStageId => _blueprint?.StageId ?? "";
        public string CurrentTitle => _blueprint?.Title ?? "";
        public bool OfflineBundleLoaded => _assetStore != null && _assetStore.HasOfflineBundle;
        public int OfflineBundleShowCount => _assetStore?.Manifest?.Shows?.Count ?? 0;
        public bool LanConnected => _lanClient != null && _lanClient.IsReachable;
        public string ActiveLanServerUrl => _lanClient?.BaseUrl ?? lanServerUrl;
        public IReadOnlyList<RemoteShowSummary> AvailableShows => _availableShows;
        public double ActiveDurationSec => _line?.Duration ?? 28.0;
        public double AwakenAtSec => _line?.AwakenAtSec ?? 6.0;
        public bool GestureGuideOpen => interactionGuide != null && interactionGuide.IsOpen;
        public bool GestureGuideAtlasLoaded => interactionGuide != null && interactionGuide.IsAtlasLoaded;
        public int GestureGuideCardCount => interactionGuide != null ? interactionGuide.VisibleCardCount : 0;
        public bool QualityPanelOpen => qualitySettingsPanel != null && qualitySettingsPanel.IsOpen;
        public GraphicsQualitySettings CurrentQualitySettings => _qualitySettings;
        public QualityPresetId ActiveQualityPreset => GraphicsQualityConfig.MatchPreset(_qualitySettings);
        public ActorFusionMode ActiveFusionMode => _qualitySettings.FusionMode;
        public DynamicShadowMode ActiveDynamicShadowMode => _qualitySettings.DynamicShadow;
        public float StageShadowWeight => _stageShadowWeight;
        public int XrayMode => interactionController != null ? interactionController.XrayMode : GaussianSplatRenderer.GlobalLensMode;
        public bool StageAtmosphereEnabled => _qualitySettings.StageAtmosphere;
        public bool StageAtmosphereActive => nativeAtmosphere != null && nativeAtmosphere.IsVisible;
        public bool ReducedMotion => _reducedMotion;
        public string CurrentOpeningVariant => _blueprint?.OpeningVariant ?? "default";
        public bool CanSwapActor => _actorSwap.CanTrigger(_inCinemaLobby, _standby, _blueprint?.Interactions == null || _blueprint.Interactions.AllowActorSwap);
        public bool HasSwapRoster => _actorSwap.HasSwapRoster;
        public bool IsActorSwapping => _actorSwap.IsSwapping;
        public string ActorSwapPhaseName => _actorSwap.Phase.ToString();
        public float ActorSwapScanProgress => _actorSwap.ScanProgress;
        public int SwapLockedFrame => _actorSwap.LockedTargetFrame;
        public bool DualRendererActive => _actorSwap.DualRendererActive
            && _transitionActorRenderer != null
            && _transitionActorRenderer.gameObject.activeSelf
            && _transitionActorRenderer.HasData;
        public int CurrentActorFrameIndex => _gsseqStreamer != null && _gsseqStreamer.Manifest.Frames.Length > 0
            ? Math.Max(0, _lastUploadedGsseqFrame)
            : 0;
        public int CurrentActorTotalFrames => _gsseqStreamer?.Manifest?.Frames?.Length ?? 0;
        public string ActiveActorId => _actorSwap.CurrentSource != null
            ? StageActorCasting.ResolveCanonicalActorId(_actorSwap.CurrentSource)
            : StageActorCasting.DunhuangGoldActorId;
        public string ActiveActorName => _actorSwap.CurrentActorDisplayName;
        public int SwapRosterCount => _actorSwap.Roster.Count;
        public int CompletedSwapCount => _actorSwap.CompletedSwapCount;
        public string LastSnapKind => _lastSnapKind;
        public string LastSnapAction => _lastSnapAction;
        public float LastSnapStrength => _lastSnapStrength;
        public int SnapTriggerCount => _snapTriggerCount;
        public int EffectiveXrayMode => interactionController != null ? interactionController.EffectiveXrayMode : 0;
        public string ActiveXraySource => interactionController?.ActiveXraySource ?? "off";
        public string ActiveXrayLabel => interactionController?.ActiveXrayLabel ?? "Off";
        public bool XrayRingVisible => interactionController != null && interactionController.LensRingVisible;
        public float XrayLensRadius => interactionController != null ? interactionController.EffectiveLensRadius : 0f;
        public bool PalmModeActive => _palmTransition.IsPalmModeEngaged;
        public string PalmPhaseName => _palmTransition.Phase.ToString();
        public float PalmPhaseProgress => _palmTransition.PhaseProgress;
        public float PalmOpacity => _lastPalmOutput.OpacityMultiplier;
        public bool PalmAtHand => _palmTransition.IsAtPalm;
        public bool PalmVisible => _lastPalmOutput.IsVisible;
        public Vector3 ActorWorldPosition => actorRenderer != null ? actorRenderer.transform.position : Vector3.zero;
        public float ActorTargetHeight => actorRenderer != null ? actorRenderer.targetHeightMeters : 0f;

        private static readonly string[] BuiltinStages = {
            "yangshuo-karst", "xiata-ancient-path", "heidu-mountain",
            "coastal-retreat", "madagascar-island", "seychelles-beach",
            "snowfield-sunrise", "basketball-arena",
            "sponza-courtyard", "xiata-valley", "bistro-plaza", "panorama-meadow",
            "celestial-pavilion", "prism-nova", "abyssal-aurora", "cyber-observatory",
            "neon-arena", "dunhuang-grotto", "steppe-horizon", "snow-sunrise-16k"
        };
        private int _stageCycleIdx;

        private void Start()
        {
            Application.runInBackground = true;
            ApplyDesktopDefaultWindowOnStart();
            string cliLanUrl = GetCommandLineArg("--lan-url") ?? GetCommandLineArg("-lan-url");
            if (!string.IsNullOrWhiteSpace(cliLanUrl))
            {
                lanServerUrl = LuminaLanClient.NormalizeBaseUrl(cliLanUrl);
            }
            _skipStartupLanProbe = HasCommandLineFlag("--offline") || HasCommandLineFlag("-offline");
            _localRepoRoot = FindLocalRepoRoot();
            _assetStore = new LuminaAssetStore(_localRepoRoot);
            _lanClient = new LuminaLanClient(lanServerUrl);
            if (orbitCamera == null && Camera.main != null)
                orbitCamera = Camera.main.GetComponent<DesktopOrbitCamera>();
            if (actorRenderer != null)
                actorRenderer.shadowCasterRole = ShadowCasterRole.PrimaryActor;
            if (xrOrigin == null)
                xrOrigin = FindFirstObjectByType<XrOriginRig>();
            if (handsBridge != null && handsBridge.xrOrigin == null)
                handsBridge.xrOrigin = xrOrigin;
            if (eyeGazeBridge == null)
                eyeGazeBridge = GetComponent<OpenXrEyeGazeBridge>() ?? gameObject.AddComponent<OpenXrEyeGazeBridge>();
            if (eyeGazeBridge != null && eyeGazeBridge.xrOrigin == null)
                eyeGazeBridge.xrOrigin = xrOrigin;
            if (xrBootstrap != null)
            {
                if (xrBootstrap.xrOrigin == null) xrBootstrap.xrOrigin = xrOrigin;
                if (xrBootstrap.handsBridge == null) xrBootstrap.handsBridge = handsBridge;
            }
            if (pointerRay == null)
                pointerRay = GetComponent<XrPointerRayVisual>() ?? gameObject.AddComponent<XrPointerRayVisual>();
            if (interactionGuide == null)
                interactionGuide = GetComponent<InteractionGuideOverlay>() ?? gameObject.AddComponent<InteractionGuideOverlay>();
            if (qualitySettingsPanel == null)
                qualitySettingsPanel = GetComponent<QualitySettingsPanel>() ?? gameObject.AddComponent<QualitySettingsPanel>();
            if (nativeAtmosphere == null)
                nativeAtmosphere = GetComponent<NativeStageAtmosphere>() ?? gameObject.AddComponent<NativeStageAtmosphere>();
            if (automationServer == null)
                automationServer = GetComponent<LuminaAutomationServer>() ?? gameObject.AddComponent<LuminaAutomationServer>();
            if (automationServer != null)
                automationServer.controller = this;
            if (directorClient == null)
                directorClient = GetComponent<RemoteDirectorClient>() ?? gameObject.AddComponent<RemoteDirectorClient>();
            if (directorClient != null)
            {
                directorClient.controller = this;
                directorClient.OnConnectionStatusChanged += (_, __) => UpdateLobbyLanStatusUi();
            }

            if (interactionGuide != null)
            {
                interactionGuide.OnAtlasLoaded += tex => stageDock?.SetGestureAtlasTexture(tex);
                if (interactionGuide.AtlasTexture != null)
                    stageDock?.SetGestureAtlasTexture(interactionGuide.AtlasTexture);
            }

            WireCinemaAndDockEvents();
            LoadBuildInfoAndDebugHudPreference();
            LoadPersistedQualitySettings();

            string visualOutDir = GetCommandLineArg("-lumina-visual-test");
            if (!string.IsNullOrEmpty(visualOutDir))
            {
                StartCoroutine(RunVisualSelfTestCoroutine(visualOutDir));
                return;
            }
            string spatialOutDir = GetCommandLineArg("-lumina-spatial-test");
            if (!string.IsNullOrEmpty(spatialOutDir))
            {
                StartCoroutine(RunSpatialEnvVisualTestCoroutine(spatialOutDir));
                return;
            }

            if (autoLoadOnStart)
            {
                _ = LoadInitialContentAsync();
            }
        }

        private void WireCinemaAndDockEvents()
        {
            if (cinemaLobby != null)
            {
                cinemaLobby.OnShowSelected += showId => _ = EnterTheatreShowAsync(showId);
                cinemaLobby.OnToggleGuide += ToggleGestureGuide;
                cinemaLobby.OnToggleQuality += ToggleQualityPanel;
                cinemaLobby.OnToggleDebugHud += () => ToggleDebugHud(persist: true);
                cinemaLobby.OnToggleMute += ToggleMute;
                cinemaLobby.OnToggleComfort += ToggleComfort;
                cinemaLobby.OnExitCinema += ExitApplicationCleanly;
                cinemaLobby.OnScanLanRequested += () => _ = ProbeLanInBackgroundAsync(userInitiated: true);
            }

            if (qualitySettingsPanel != null)
            {
                qualitySettingsPanel.OnPresetSelected += preset => ApplyQualityPreset(preset, persist: true);
                qualitySettingsPanel.OnSettingsChanged += settings => ApplyQualitySettings(settings, persist: true);
                qualitySettingsPanel.OnResetDefaults += () => ResetQualityDefaults(persist: true);
                qualitySettingsPanel.OnLegacyRayToggled += enabled => SetLegacyRayEnabled(enabled, persist: true);
            }

            if (openingCeremony != null)
            {
                openingCeremony.OnPlaqueIgnited += IgniteFromStandby;
                openingCeremony.OnSkipPrologueRequested += () => SkipPrologue();
            }
            if (gestureVfx != null)
            {
                gestureVfx.OnRealityConsolePressed += ToggleRealityMode;
            }
            if (lotusRelic != null)
            {
                lotusRelic.OnShieldDeflected += pos =>
                {
                    audioController?.PlayShieldBell();
                    spectacleController?.TriggerWaveRipple(pos);
                };
            }

            if (stageDock != null)
            {
                stageDock.OnPlayPause += () =>
                {
                    if (_standby) IgniteFromStandby();
                    else _playing = !_playing;
                };
                stageDock.OnSeek += frac =>
                {
                    if (_standby) IgniteFromStandby();
                    if (_line != null && _line.Duration > 0.1)
                    {
                        _playbackClock = MathUtil.Clamp(frac, 0f, 0.999f) * _line.Duration;
                        propManager?.UpdateAtTime(_line, _playbackClock, _standby);
                    }
                };
                stageDock.OnScrubTick += OnDockScrubTick;
                stageDock.OnToggleMute += ToggleMute;
                stageDock.OnToggleReality += ToggleRealityMode;
                stageDock.OnExitToCinema += EnterCinemaLobby;
                stageDock.OnReplay += () =>
                {
                    if (_lastOpening.IsPrologueSkippable && _line != null)
                    {
                        SkipPrologue();
                    }
                    else
                    {
                        _standby = false;
                        _plaqueIgnitedAt = -999.0;
                        _playbackClock = 0.0;
                        _actorAnimClockSec = 0.0;
                        _playing = true;
                        audioController?.ResetRunCues();
                        spectacleController?.ResetShow(_blueprint);
                        propManager?.ResetPropsToHome();
                        propManager?.UpdateAtTime(_line, _playbackClock, _standby);
                    }
                };
                stageDock.OnNextVenue += AdvanceToNextShow;
                stageDock.OnRecenter += () =>
                {
                    ApplyStageAudienceSeat(_blueprint?.StageId);
                };
                stageDock.OnSwapActor += () => TriggerActorSwap();
                stageDock.OnTogglePalm += () =>
                {
                    if (_blueprint?.Interactions == null || _blueprint.Interactions.AllowPalmMode)
                        interactionController?.TogglePalmMode();
                };
                stageDock.OnToggleLens += () =>
                {
                    if (_blueprint?.Interactions == null || _blueprint.Interactions.AllowXrayLens)
                        interactionController?.CycleXrayMode();
                };
                stageDock.OnToggleComfort += ToggleComfort;
                stageDock.OnToggleWaterReflection += ToggleWaterReflection;
                stageDock.OnToggleActorFusion += ToggleActorFusion;
                stageDock.OnToggleQuality += ToggleQualityPanel;
                stageDock.OnToggleDebugHud += () => ToggleDebugHud(persist: true);
                stageDock.OnToggleGuide += ToggleGestureGuide;
                stageDock.OnToggleSandbox += () =>
                {
                    if (_standby || _lastOpening.HasPrologue) return;
                    if (lotusRelic != null) lotusRelic.ToggleActive();
                    else if (propManager != null)
                        _ = propManager.ToggleShowcaseTableAsync(_lanClient, _localRepoRoot, _cts.Token, _assetStore);
                };
            }
        }

        public bool SkipPrologue()
        {
            if (_standby)
            {
                IgniteFromStandby();
            }
            if (_line == null) return false;
            bool beforeAwaken = _playbackClock < _line.AwakenAtSec;
            if (_line.IntroDuration <= 0.0 && !_lastOpening.IsPrologueSkippable && !beforeAwaken) return false;
            _playbackClock = Math.Max(0.0, _line.AwakenAtSec);
            _playing = true;
            Debug.Log($"[Lumina.Opening] Skipped intro/prologue -> t={_playbackClock:F2}s");
            return true;
        }

        public void SetWaterReflection(bool enabled)
        {
            if (waterReflectionEnabled == enabled) return;
            ToggleWaterReflection();
        }

        public void SetActorFusion(bool enabled, bool persist = true)
        {
            if (_qualitySettings.ActorFusion == enabled) return;
            var next = _qualitySettings;
            next.ActorFusion = enabled;
            ApplyQualitySettings(next, persist);
        }

        public void SetFusionMode(ActorFusionMode mode, bool persist = true)
        {
            if (_qualitySettings.FusionMode == mode) return;
            var next = _qualitySettings;
            next.FusionMode = mode;
            ApplyQualitySettings(next, persist);
        }

        public void SetDynamicShadowMode(DynamicShadowMode mode, bool persist = true)
        {
            if (_qualitySettings.DynamicShadow == mode) return;
            var next = _qualitySettings;
            next.DynamicShadow = mode;
            ApplyQualitySettings(next, persist);
        }

        public void SetPalmMode(bool active)
        {
            SetPalmModeFromAutomation(active);
        }

        public void SetXrayMode(int mode)
        {
            interactionController?.SetXrayMode(mode);
        }

        public void SetRealityMode(bool vrMode)
        {
            if (_inVrMode == vrMode) return;
            ToggleRealityMode();
        }

        public void SetLotusActive(bool active)
        {
            if (lotusRelic == null) return;
            if (active && (_standby || _lastOpening.HasPrologue)) return;
            lotusRelic.SetActive(active);
        }

        public async Task SetPropsVisibleAsync(bool visible)
        {
            if (propManager == null) return;
            if (visible && !propManager.ShowcaseTableActive)
            {
                await propManager.ToggleShowcaseTableAsync(_lanClient, _localRepoRoot, _cts.Token, _assetStore);
            }
            else if (!visible && propManager.ShowcaseTableActive)
            {
                propManager.ClearProps();
            }
        }

        public void SetGestureGuideOpen(bool open)
        {
            if (interactionGuide == null) return;
            if (open && qualitySettingsPanel != null && qualitySettingsPanel.IsOpen)
                qualitySettingsPanel.SetOpen(false);
            if (open && !interactionGuide.IsAtlasLoaded && _assetStore != null)
            {
                _ = interactionGuide.EnsureAtlasLoadedAsync(_assetStore, _lanClient, _cts.Token);
            }
            interactionGuide.SetOpen(open);
        }

        public void ToggleGestureGuide()
        {
            if (interactionGuide == null) return;
            SetGestureGuideOpen(!interactionGuide.IsOpen);
        }

        public void SetQualityPanelOpen(bool open)
        {
            if (qualitySettingsPanel == null) return;
            if (open && interactionGuide != null && interactionGuide.IsOpen)
                interactionGuide.SetOpen(false);
            qualitySettingsPanel.SyncSettings(_qualitySettings);
            qualitySettingsPanel.SetOpen(open);
        }

        public void ToggleQualityPanel()
        {
            if (qualitySettingsPanel == null) return;
            SetQualityPanelOpen(!qualitySettingsPanel.IsOpen);
        }

        private void LoadPersistedQualitySettings()
        {
            string savedJson = PlayerPrefs.GetString(GraphicsQualityConfig.PlayerPrefsKey, "");
            GraphicsQualitySettings loaded = string.IsNullOrWhiteSpace(savedJson)
                ? GraphicsQualityConfig.Default
                : GraphicsQualityConfig.DeserializeFromJson(savedJson);
            ApplyQualitySettings(loaded, persist: false);
        }

        public void ApplyQualityPreset(QualityPresetId preset, bool persist = true)
        {
            var next = GraphicsQualityConfig.GetPreset(preset);
            next.ReducedMotion = _qualitySettings.ReducedMotion;
            ApplyQualitySettings(next, persist);
        }

        public void ResetQualityDefaults(bool persist = true)
        {
            ApplyQualitySettings(GraphicsQualityConfig.Default, persist);
        }

        public void ApplyQualitySettings(GraphicsQualitySettings settings, bool persist = true)
        {
            _qualitySettings = GraphicsQualityConfig.Normalize(settings);
            waterReflectionEnabled = _qualitySettings.WaterReflection;
            actorFusionEnabled = _qualitySettings.ActorFusion;
            stageAtmosphereEnabled = _qualitySettings.StageAtmosphere;
            _reducedMotion = _qualitySettings.ReducedMotion;

            xrBootstrap?.ApplyQualitySettings(_qualitySettings);
            stageManager?.SetOpticsOptions(waterReflectionEnabled, actorFusionEnabled);
            stageManager?.SetQualitySettings(ActiveQualityPreset, _reducedMotion);
            cinemaLobby?.SyncSettings(_muted, _reducedMotion);
            openingCeremony?.SetReducedMotion(_reducedMotion);
            qualitySettingsPanel?.SyncSettings(_qualitySettings);
            if (!stageAtmosphereEnabled) nativeAtmosphere?.SetVisible(false);

            if (persist)
            {
                PlayerPrefs.SetString(GraphicsQualityConfig.PlayerPrefsKey, GraphicsQualityConfig.SerializeToJson(_qualitySettings));
                PlayerPrefs.Save();
            }
        }

        public bool SetOpeningVariantAndStart(string variant, double seekTimeSec = -1.0)
        {
            if (_blueprint == null || _inCinemaLobby) return false;
            string norm = string.IsNullOrWhiteSpace(variant) ? "default" : variant.Trim().ToLowerInvariant();
            if (norm != "default" && norm != "antigravity" && norm != "codex" && norm != "codebuddy")
                return false;

            _blueprint.OpeningEnabled = true;
            _blueprint.OpeningVariant = norm;
            _line = ShowBlueprintEvaluator.BuildPresentationLine(_blueprint);
            openingCeremony?.ConfigureForShow(_blueprint, _lanClient, _cts.Token);
            openingCeremony?.SetReducedMotion(_reducedMotion);
            _standby = false;
            _plaqueIgnitedAt = -999.0;
            _playbackClock = seekTimeSec >= 0.0 ? MathUtil.Clamp(seekTimeSec, 0.0, Math.Max(0.1, _line.IntroDuration - 0.1)) : 0.0;
            _playing = true;
            Debug.Log($"[Lumina.Opening] Activated variant='{norm}' duration={_line.IntroDuration:F0}s clock={_playbackClock:F2}s");
            return true;
        }

        public async Task<bool> ConnectLanUrlAsync(string baseUrl)
        {
            if (string.IsNullOrWhiteSpace(baseUrl) || _lanClient == null) return false;
            string norm = LuminaLanClient.NormalizeBaseUrl(baseUrl);
            _lanClient.SetBaseUrl(norm);
            var (ok, defId, shows) = await _lanClient.ProbeAndListShowsAsync(_cts.Token);
            if (ok && shows.Count > 0)
            {
                OnLanConnected(norm, "", defId, shows);
                return true;
            }
            UpdateLobbyLanStatusUi();
            return false;
        }

        public async Task LoadTimedPropsDemoAsync(double appearSec, double dissolveSec)
        {
            if (propManager == null) return;
            await propManager.LoadTimedShowcasePropsAsync(appearSec, dissolveSec, _lanClient, _localRepoRoot, _cts.Token, _assetStore);
            propManager.UpdateAtTime(_line, _playbackClock, _standby);
        }

        public bool TriggerActorSwap(Vector3? triggerPos = null)
        {
            bool allowSwap = _blueprint?.Interactions == null || _blueprint.Interactions.AllowActorSwap;
            if (!_actorSwap.HasSwapRoster || !allowSwap)
            {
                if (!_inCinemaLobby && !_standby && !_actorSwap.IsSwapping)
                {
                    _statusText = "当前为单人演出剧目（无需双人切换）";
                    Debug.Log($"[Lumina.Swap] Ignored swap on single-actor stage '{_blueprint?.StageId}' (actor={ActiveActorId}).");
                }
                return false;
            }

            int lockedFrame = Math.Max(0, CurrentActorFrameIndex);
            if (!_actorSwap.TryTriggerSwap(lockedFrame, _inCinemaLobby, _standby, allowSwap, out ShowActorSource nextSource, out int swapGen))
                return false;

            audioController?.PlayStageStinger(4, 0.36f);
            Vector3 fxPos = triggerPos ?? (actorRenderer != null ? actorRenderer.transform.position : Vector3.zero);
            if (_blueprint?.Interactions == null || _blueprint.Interactions.AllowWaveRipple)
                spectacleController?.TriggerWaveRipple(fxPos);
            _statusText = $"横扫换装 (第 {lockedFrame} 帧) -> {ActorSwapStateMachine.FormatActorDisplayName(nextSource)}";
            Debug.Log($"[Lumina.Swap] Triggered 3-phase frame-synced swap gen={swapGen} frame={lockedFrame} -> {nextSource.SourceId} ({ActorSwapStateMachine.FormatActorDisplayName(nextSource)})");
            _ = PrepareIncomingSwapActorAsync(nextSource, lockedFrame, swapGen);
            return true;
        }

        public void SetSwapDebugHold(float? scanProgress)
        {
            _actorSwap.SetDebugHoldScanProgress(scanProgress);
        }

        public void SetPalmModeFromAutomation(bool enabled)
        {
            if (_blueprint?.Interactions != null && !_blueprint.Interactions.AllowPalmMode && enabled) return;
            interactionController?.SetManualPalmMode(enabled);
        }

        public void SetPalmDebugHold(PalmDancerPhase? phase, float? progress)
        {
            _palmTransition.SetDebugHold(phase, progress);
        }

        public void SetXrayLensFromAutomation(int mode, string source = null, Vector3? centerWS = null, float? radius = null)
        {
            if (_blueprint?.Interactions != null && !_blueprint.Interactions.AllowXrayLens && mode > 0) return;
            interactionController?.SetAutomationLensOverride(mode, source, centerWS, null, radius);
        }

        public async Task<int> SeekToFrameAsync(int frameIndex, bool? pauseAfterSeek = null)
        {
            if (_standby) IgniteFromStandby();
            if (_gsseqStreamer == null || _gsseqStreamer.Manifest == null || _gsseqStreamer.Manifest.Frames.Length == 0)
                return CurrentActorFrameIndex;

            int total = _gsseqStreamer.Manifest.Frames.Length;
            int exact = ActorSwapStateMachine.ComputeSyncedTargetFrame(frameIndex, total);
            DecodedGaussianFrame decoded = await _gsseqStreamer.LoadFrameImmediateAsync(exact, _cts.Token);
            if (actorRenderer != null && decoded != null)
            {
                actorRenderer.UploadFrame(decoded, _gsseqStreamer.Calibration);
            }
            _lastUploadedGsseqFrame = exact;
            _actorAnimClockSec = ActorSwapStateMachine.ComputeResumeClipTimeSec(exact, _gsseqStreamer.Manifest.Fps);
            if (pauseAfterSeek.HasValue)
            {
                _playing = !pauseAfterSeek.Value;
            }
            Debug.Log($"[Lumina.Actor] Seeked actor '{ActiveActorId}' to exact frame {exact}/{total} (playing={_playing})");
            return exact;
        }

        public SnapActionDecision TriggerSnap(SnapTriggerKind kind, Vector3? snapWorldPos = null)
        {
            bool wantsStandby = _blueprint == null || _blueprint.OpeningStartMode != "auto";
            double sincePlaque = _plaqueIgnitedAt > -100.0 ? (Time.realtimeSinceStartup - _plaqueIgnitedAt) : -1.0;
            SnapActionDecision decision = SnapGestureEvaluator.ResolveAction(
                kind, _standby, wantsStandby, sincePlaque, _blueprint?.Interactions);

            _lastSnapKind = kind == SnapTriggerKind.Charged ? "charged"
                : (kind == SnapTriggerKind.Quick ? "quick" : "none");
            _lastSnapAction = decision.Action.ToString();
            _lastSnapStrength = decision.Strength;
            if (decision.Action != SnapActionType.None) _snapTriggerCount++;

            Vector3 pos = snapWorldPos ?? (actorRenderer != null ? actorRenderer.transform.position : Vector3.zero);
            switch (decision.Action)
            {
                case SnapActionType.IgniteFromStandby:
                    IgniteFromStandby();
                    gestureVfx?.TriggerSnapImpact(pos, warmGold: true);
                    if (decision.EmitRipple)
                        spectacleController?.TriggerWaveRipple(actorRenderer != null ? actorRenderer.transform.position : pos);
                    if (kind == SnapTriggerKind.Charged)
                        audioController?.PlayStageStinger(6, 0.44f);
                    break;

                case SnapActionType.ReturnToStandby:
                    ReturnToStandby();
                    gestureVfx?.TriggerSnapImpact(pos, warmGold: false);
                    audioController?.PlaySnapImpact(warmGold: false);
                    break;

                case SnapActionType.LiveQuickCue:
                    gestureVfx?.TriggerSnapImpact(pos, warmGold: true);
                    audioController?.PlaySnapImpact(warmGold: true);
                    if (decision.EmitRipple)
                        spectacleController?.TriggerWaveRipple(actorRenderer != null ? actorRenderer.transform.position : pos);
                    if (actorRenderer != null) actorRenderer.stagePulse = Mathf.Max(actorRenderer.stagePulse, 0.72f);
                    break;

                case SnapActionType.LiveChargedCue:
                    gestureVfx?.TriggerSnapImpact(pos, warmGold: true);
                    audioController?.PlaySnapImpact(warmGold: true);
                    audioController?.PlayStageStinger(6, 0.44f);
                    if (decision.EmitRipple)
                        spectacleController?.TriggerWaveRipple(actorRenderer != null ? actorRenderer.transform.position : pos);
                    if (actorRenderer != null) actorRenderer.stagePulse = 1.0f;
                    break;
            }

            Debug.Log($"[Lumina.Snap] kind={_lastSnapKind} -> action={_lastSnapAction} strength={_lastSnapStrength:F2} standby={_standby}");
            return decision;
        }

        public void SeekToTime(double sec)
        {
            if (_standby) IgniteFromStandby();
            double dur = _line != null && _line.Duration > 0.1 ? _line.Duration : 28.0;
            _playbackClock = MathUtil.Clamp(sec, 0.0, Math.Max(0.0, dur - 0.05));
            propManager?.UpdateAtTime(_line, _playbackClock, _standby);
        }

        public void SeekToFraction(float frac)
        {
            double dur = _line != null && _line.Duration > 0.1 ? _line.Duration : 28.0;
            SeekToTime(MathUtil.Clamp(frac, 0f, 0.999f) * dur);
        }

        public void TriggerQuitCleanly()
        {
            ExitApplicationCleanly();
        }

        private void ExitApplicationCleanly()
        {
            Debug.Log("[Lumina.Cinema] User requested Exit Cinema -> quitting app.");
            ShutdownBackgroundTasksCleanly();
            Application.Quit(0);
#if UNITY_ANDROID && !UNITY_EDITOR
            try
            {
                using var unityPlayer = new AndroidJavaClass("com.unity3d.player.UnityPlayer");
                using var activity = unityPlayer.GetStatic<AndroidJavaObject>("currentActivity");
                activity?.Call("finish");
            }
            catch { }
#endif
        }

        public void SetMuted(bool muted)
        {
            if (_muted == muted) return;
            _muted = muted;
            audioController?.SetMuted(_muted);
            cinemaLobby?.SyncSettings(_muted, _reducedMotion, showDebugHud);
        }

        private void LoadBuildInfoAndDebugHudPreference()
        {
            TextAsset ta = Resources.Load<TextAsset>(LuminaBuildInfo.ResourceName);
            _buildInfo = LuminaBuildInfo.ParseJson(ta != null ? ta.text : null);
            bool persisted = DebugHudConfig.ResolvePersistedState(
                PlayerPrefs.HasKey(DebugHudConfig.PlayerPrefsKey),
                PlayerPrefs.GetInt(DebugHudConfig.PlayerPrefsKey, 0));
            SetDebugHudVisible(persisted, persist: false);
            bool persistedLegacyRay = GazePointerConfig.ResolvePersistedLegacyRay(
                PlayerPrefs.HasKey(GazePointerConfig.LegacyRayPlayerPrefsKey),
                PlayerPrefs.GetInt(GazePointerConfig.LegacyRayPlayerPrefsKey, 0));
            SetLegacyRayEnabled(persistedLegacyRay, persist: false);
            Debug.Log($"[Lumina.Build] {BuildVersionLobbyBanner} | DebugHud={(showDebugHud ? "ON" : "OFF")} | LegacyRay={(persistedLegacyRay ? "ON" : "OFF")}");
        }

        public void SetLegacyRayEnabled(bool enabled, bool persist = true)
        {
            _input.SetLegacyRayEnabled(enabled);
            if (persist)
            {
                PlayerPrefs.SetInt(GazePointerConfig.LegacyRayPlayerPrefsKey, GazePointerConfig.EncodePersistedLegacyRay(enabled));
                PlayerPrefs.Save();
            }
            qualitySettingsPanel?.SyncLegacyRayEnabled(enabled);
            Debug.Log($"[Lumina.Gaze] LegacyRay debug switch -> {(enabled ? "ON" : "OFF")} (persisted={persist})");
        }

        public void ConfigureGazeSimulationFromAutomation(
            bool enabled,
            GazePointerMode? mode = null,
            bool? eyeTracked = null,
            bool? forceHeadFallback = null,
            Vector3? originWS = null,
            Vector3? directionWS = null,
            float? pinchClose01 = null)
        {
            _input.ConfigureGazeSimulation(enabled, mode, eyeTracked, forceHeadFallback, originWS, directionWS, pinchClose01);
        }

        public void QueueSimulatedConfirmFromAutomation(bool leftHand = false)
        {
            _input.QueueSimulatedConfirm(leftHand);
        }

        public void ResetUiFeedbackCounters()
        {
            _uiFeedback.ResetCounters();
        }

        public float RunDockScrubFromAutomation(float startFraction, float handDeltaRightMeters, int steps = 8)
        {
            if (stageDock == null) return startFraction;
            _uiFeedback.ClearScrubAnchor();
            return stageDock.RunLookPinchScrubFromAutomation(startFraction, handDeltaRightMeters, steps);
        }

        private void OnDockScrubTick(float frac)
        {
            UiFeedbackEmission em = _uiFeedback.EvaluateScrubStep(frac, Time.unscaledTimeAsDouble, _muted, _input.CanSendControllerHaptics);
            if (em.PlayAudio) audioController?.PlayUiScrubTick();
            if (em.TriggerHaptic) _input.TrySendLightHaptic(_input.DominantPointerHand == PointerHandSide.Left, em.HapticAmplitude, em.HapticDurationSec);
        }

        private void DispatchUiHoverAndConfirmFeedback()
        {
            double now = Time.unscaledTimeAsDouble;
            bool haptics = _input.CanSendControllerHaptics;

            UiFeedbackEmission hoverEm = _uiFeedback.EvaluateHover(_input.HoveredTargetId, now, _muted, haptics);
            if (hoverEm.PlayAudio) audioController?.PlayUiHoverTick();
            if (hoverEm.TriggerHaptic) _input.TrySendLightHaptic(_input.DominantPointerHand == PointerHandSide.Left, hoverEm.HapticAmplitude, hoverEm.HapticDurationSec);

            if (_input.AnyUiConfirmClickedThisFrame)
            {
                UiFeedbackEmission confirmEm = _uiFeedback.EvaluateConfirm(now, _muted, haptics);
                if (confirmEm.PlayAudio) audioController?.PlayUiConfirmClick();
                if (confirmEm.TriggerHaptic) _input.TrySendLightHaptic(_input.LastConfirmWasLeftHand, confirmEm.HapticAmplitude, confirmEm.HapticDurationSec);
            }
        }

        public bool ResolveGazeTargetWorldPoint(string targetId, out Vector3 worldPoint)
        {
            worldPoint = Vector3.zero;
            if (string.IsNullOrWhiteSpace(targetId)) return false;
            string t = targetId.Trim();

            if (string.Equals(t, "stage_empty", StringComparison.OrdinalIgnoreCase) ||
                string.Equals(t, "stage", StringComparison.OrdinalIgnoreCase) ||
                string.Equals(t, "dancer", StringComparison.OrdinalIgnoreCase) ||
                string.Equals(t, "sky", StringComparison.OrdinalIgnoreCase))
            {
                worldPoint = actorRenderer != null
                    ? actorRenderer.transform.position + Vector3.up * 1.1f
                    : new Vector3(0f, 1.2f, 0f);
                return true;
            }

            if (qualitySettingsPanel != null && qualitySettingsPanel.IsOpen &&
                qualitySettingsPanel.TryGetTargetWorldPoint(t, out worldPoint))
                return true;

            if (_inCinemaLobby && cinemaLobby != null &&
                cinemaLobby.TryGetTargetWorldPoint(t, out worldPoint))
                return true;

            if (!_inCinemaLobby && stageDock != null &&
                stageDock.TryGetTargetWorldPoint(t, out worldPoint))
                return true;

            if (string.Equals(t, "prop:lotus", StringComparison.OrdinalIgnoreCase) && lotusRelic != null && lotusRelic.IsActive)
            {
                var col = lotusRelic.GetComponentInChildren<SphereCollider>();
                if (col != null)
                {
                    worldPoint = col.bounds.center;
                    return true;
                }
            }

            return false;
        }

        public void SetDebugHudVisible(bool visible, bool persist = true)
        {
            showDebugHud = visible;
            if (persist)
            {
                PlayerPrefs.SetInt(DebugHudConfig.PlayerPrefsKey, DebugHudConfig.EncodePersistedState(visible));
                PlayerPrefs.Save();
            }
            worldHud?.SetVisibility(showDebugHud, !_inCinemaLobby);
            cinemaLobby?.SyncSettings(_muted, _reducedMotion, showDebugHud);
        }

        public void ToggleDebugHud(bool persist = true)
        {
            SetDebugHudVisible(!showDebugHud, persist);
            Debug.Log($"[Lumina.DebugHud] Toggled -> {(showDebugHud ? "ON" : "OFF")}");
        }

        public void DirectorPlay()
        {
            if (_standby) IgniteFromStandby();
            else _playing = true;
        }

        public void DirectorPause()
        {
            _playing = false;
        }

        public void DirectorTogglePlay()
        {
            if (_standby) IgniteFromStandby();
            else _playing = !_playing;
        }

        public void DirectorReplay()
        {
            _standby = false;
            _plaqueIgnitedAt = -999.0;
            _playbackClock = 0.0;
            _playing = true;
            audioController?.ResetRunCues();
            spectacleController?.ResetShow(_blueprint);
            propManager?.ResetPropsToHome();
            propManager?.UpdateAtTime(_line, _playbackClock, _standby);
        }

        private void ToggleMute()
        {
            SetMuted(!_muted);
        }

        private void ToggleRealityMode()
        {
            _inVrMode = !_inVrMode;
            stageManager?.SetMrPassthroughMode(!_inVrMode);
            gestureVfx?.SetInVrMode(_inVrMode);
            Vector3 mid = Camera.main != null
                ? Camera.main.transform.position + Camera.main.transform.forward * 1.15f
                : new Vector3(0f, 1.45f, -3.0f);
            gestureVfx?.TriggerRealityRipBurst(mid, enteringVr: _inVrMode);
            audioController?.PlayConsolePress(_inVrMode);
            _statusText = _inVrMode ? "已切换至 VR 星穹舞台" : "已切换至 MR 透视现实模式";
            Debug.Log($"[Lumina.Reality] Mode -> {(_inVrMode ? "VR" : "MR")}");
        }

        private void ToggleComfort()
        {
            var next = _qualitySettings;
            next.ReducedMotion = !next.ReducedMotion;
            ApplyQualitySettings(next, persist: true);
        }

        private void ToggleWaterReflection()
        {
            var next = _qualitySettings;
            next.WaterReflection = !next.WaterReflection;
            ApplyQualitySettings(next, persist: true);
            Debug.Log($"[Lumina.Optics] WaterReflection={(waterReflectionEnabled ? "ON" : "OFF")} | ActorFusion={(actorFusionEnabled ? "ON" : "OFF")}");
        }

        private void ToggleActorFusion()
        {
            var next = _qualitySettings;
            next.FusionMode = GraphicsQualityConfig.CycleFusionMode(next.FusionMode);
            ApplyQualitySettings(next, persist: true);
            Debug.Log($"[Lumina.Optics] WaterReflection={(waterReflectionEnabled ? "ON" : "OFF")} | FusionMode={GraphicsQualityConfig.GetFusionModeKey(_qualitySettings.FusionMode)}");
        }

        private void AdvanceToNextShow()
        {
            if (_availableShows.Count > 0)
            {
                _currentShowIdx = (_currentShowIdx + 1) % _availableShows.Count;
                _ = EnterTheatreShowAsync(_availableShows[_currentShowIdx].Id);
            }
            else
            {
                _stageCycleIdx = (_stageCycleIdx + 1) % BuiltinStages.Length;
                _ = SwitchStageOnlyAsync(BuiltinStages[_stageCycleIdx]);
            }
        }

        public void IgniteFromStandby()
        {
            if (!_standby) return;
            _standby = false;
            _plaqueIgnitedAt = Time.realtimeSinceStartup;
            _playbackClock = 0.0;
            _playing = true;
            audioController?.ResetRunCues();
            audioController?.PlaySnapImpact(warmGold: true);
            spectacleController?.ResetShow(_blueprint);
            Debug.Log($"[Lumina.Opening] Curtain raised for '{_blueprint?.Title}' (mode={_blueprint?.EntryMode}, intro={_line?.IntroDuration ?? 0:F0}s)");
        }

        public void ReturnToStandby()
        {
            ResetBareHandGestureState(restoreActorPose: true);
            _standby = true;
            _playing = false;
            _playbackClock = 0.0;
            _plaqueIgnitedAt = -999.0;
            audioController?.StopAndClear();
            spectacleController?.ResetShow(_blueprint);
            Debug.Log($"[Lumina.Opening] Returned to Standby Plaque for '{_blueprint?.Title}'");
        }

        private void ResetBareHandGestureState(bool restoreActorPose)
        {
            int controllerLensMode = interactionController != null ? interactionController.XrayMode : 0;
            BareHandGestureActions resetActions = _bareHandSession.Reset(controllerLensMode, restoreActorPose);
            interactionController?.SetBareHandLensOverride(false, 0, Vector3.zero, new Vector3(0f, 0f, -1f), 0.12f);
            if (resetActions.RestoreLensMode)
            {
                GaussianSplatRenderer.GlobalLensMode = resetActions.RestoredLensMode;
            }

            PalmDancerTransitionOutput palmReset = _palmTransition.Reset(restoreActorPose);
            _lastPalmOutput = palmReset;
            _hasLastPalmAnchor = false;
            interactionController?.SyncExternalPalmState(false);
            interactionController?.UpdatePalmArrivalHalo(false, Vector3.zero, 0f, false, 0f);

            if (actorRenderer != null)
            {
                if (palmReset.RestoreToStageNow)
                {
                    var p = palmReset.SavedStagePose;
                    actorRenderer.targetHeightMeters = p.TargetHeightMeters;
                    actorRenderer.transform.position = new Vector3(p.Position.X, p.Position.Y, p.Position.Z);
                    actorRenderer.transform.rotation = new Quaternion(p.Rotation.X, p.Rotation.Y, p.Rotation.Z, p.Rotation.W);
                }
                else if (resetActions.RestoreActorPose)
                {
                    var p = resetActions.RestoredActorPose;
                    actorRenderer.targetHeightMeters = p.TargetHeightMeters;
                    actorRenderer.transform.position = new Vector3(p.Position.X, p.Position.Y, p.Position.Z);
                    actorRenderer.transform.rotation = new Quaternion(p.Rotation.X, p.Rotation.Y, p.Rotation.Z, p.Rotation.W);
                }
                if (actorRenderer.fxMode == PalmDancerTransitionStateMachine.FxModeVanish ||
                    actorRenderer.fxMode == PalmDancerTransitionStateMachine.FxModeAppear)
                {
                    actorRenderer.fxMode = 0;
                    actorRenderer.fxProgress = 1f;
                }
                actorRenderer.globalOpacity = 1f;
            }
        }

        public void EnterCinemaLobby()
        {
            CancelActiveShowLoad();
            CancelActorSwap();
            _inCinemaLobby = true;
            _standby = false;
            _playing = false;
            ResetBareHandGestureState(restoreActorPose: false);
            interactionController?.ResetInteractionState(restoreActorTransform: false);
            audioController?.StopAndClear();
            propManager?.ClearProps();
            stageManager?.ClearForLobby();
            LuminaActorShadowFeature.ResetForLobby();
            _stageShadowWeight = 0f;
            spectacleController?.SetVisible(false);
            nativeAtmosphere?.SetVisible(false);
            openingCeremony?.HideAll();
            gestureVfx?.SetConsoleVisible(false);
            lotusRelic?.SetActive(false);
            audioController?.SetPalmAcousticMode(false);
            _inVrMode = true;
            gestureVfx?.SetInVrMode(true);
            _desktopTelekinesisActive = false;
            _gestureRecognizer.Reset();
            _input.ResetPinchArmed();
            interactionGuide?.SetOpen(false);
            qualitySettingsPanel?.SetOpen(false);
            stageDock?.ResetAnchor();
            if (actorRenderer != null) actorRenderer.gameObject.SetActive(false);
            if (propManager != null && propManager.ShowcaseTableActive)
            {
                propManager.ClearProps();
            }

            StageAudienceSeatSpec lobbySeat = StageActorCasting.ResolveAudienceSeat(null);
            viewingZoneGuide?.ConfigureForSeat(
                new Vector3(lobbySeat.ViewingZoneCenterUnity.X, lobbySeat.ViewingZoneCenterUnity.Y, lobbySeat.ViewingZoneCenterUnity.Z),
                lobbySeat.ViewingZoneRadius,
                lobbySeat.ViewingZoneMaxZUnity);
            gestureVfx?.SetStageConsoleLayout(
                new Vector3(lobbySeat.RealityConsoleDesktopPosUnity.X, lobbySeat.RealityConsoleDesktopPosUnity.Y, lobbySeat.RealityConsoleDesktopPosUnity.Z),
                new Vector3(lobbySeat.RealityConsoleXrPosUnity.X, lobbySeat.RealityConsoleXrPosUnity.Y, lobbySeat.RealityConsoleXrPosUnity.Z),
                new Vector3(lobbySeat.XrSeatFloorPosUnity.X, lobbySeat.XrSeatFloorPosUnity.Y, lobbySeat.XrSeatFloorPosUnity.Z));
            if (UnityEngine.XR.XRSettings.isDeviceActive && xrOrigin != null)
            {
                xrOrigin.RecenterToPremiereSeat(
                    new Vector3(lobbySeat.XrSeatFloorPosUnity.X, lobbySeat.XrSeatFloorPosUnity.Y, lobbySeat.XrSeatFloorPosUnity.Z),
                    lobbySeat.XrDeviceFallbackEyeHeight);
            }
            orbitCamera?.ResetToPremiereSeat(inCinemaLobby: true);
            worldHud?.SetVisibility(showDebugHud, inTheatre: false);
            cinemaLobby?.SetBuildVersionBanner(BuildVersionLobbyBanner, BuildBundleHealthy);
            cinemaLobby?.OpenLobby(_availableShows, _defaultShowId, _muted, _reducedMotion, _lanClient, _localRepoRoot, _cts.Token, _assetStore, debugHudVisible: showDebugHud);
            UpdateLobbyLanStatusUi();
            _statusText = "星穹影院大厅 · 请选择剧目";
        }

        private int BeginNewShowLoad(out CancellationToken showCt)
        {
            CancelActiveShowLoad();
            _showLoadCts = CancellationTokenSource.CreateLinkedTokenSource(_cts.Token);
            showCt = _showLoadCts.Token;
            return _showLoadGeneration;
        }

        private void CancelActiveShowLoad()
        {
            _showLoadGeneration++;
            if (_showLoadCts != null)
            {
                try { _showLoadCts.Cancel(); } catch { }
                _showLoadCts.Dispose();
                _showLoadCts = null;
            }
        }

        public async Task EnterTheatreShowAsync(string showId, bool autoStart = false, string openingVariantOverride = null)
        {
            int gen = BeginNewShowLoad(out CancellationToken showCt);
            _inCinemaLobby = false;
            if (actorRenderer != null) actorRenderer.gameObject.SetActive(true);
            try
            {
                stageManager?.SetOpticsOptions(waterReflectionEnabled, actorFusionEnabled);
                if (_availableShows.Count > 0)
                {
                    int idx = _availableShows.FindIndex(s => string.Equals(s.Id, showId, StringComparison.OrdinalIgnoreCase));
                    if (idx >= 0) _currentShowIdx = idx;
                    await LoadRemoteShowAsync(showId, gen, showCt);
                }
                else
                {
                    await SwitchStageOnlyAsync(showId, gen, showCt);
                }
            }
            catch (OperationCanceledException)
            {
                return;
            }
            finally
            {
                if (gen == _showLoadGeneration && !_inCinemaLobby && !_cts.IsCancellationRequested)
                {
                    if (!string.IsNullOrWhiteSpace(openingVariantOverride) && _blueprint != null)
                    {
                        _blueprint.OpeningEnabled = true;
                        _blueprint.OpeningVariant = openingVariantOverride.Trim().ToLowerInvariant();
                        _line = ShowBlueprintEvaluator.BuildPresentationLine(_blueprint);
                    }
                    cinemaLobby?.CloseLobby();
                    interactionGuide?.SetOpen(false);
                    qualitySettingsPanel?.SetOpen(false);
                    worldHud?.SetVisibility(showDebugHud, inTheatre: true);
                    _input.ResetPinchArmed();
                    ApplyStageAudienceSeat(_blueprint?.StageId);
                    nativeAtmosphere?.ConfigureForStage(_blueprint?.StageId ?? "celestial-pavilion");
                    stageManager?.SetOpticsOptions(waterReflectionEnabled, actorFusionEnabled);
                    xrBootstrap?.SetStageRenderProfile(SpatialEnvStageRegistry.IsSpatialEnvStage(_blueprint?.StageId));
                    openingCeremony?.ConfigureForShow(_blueprint, _lanClient, showCt);
                    openingCeremony?.SetReducedMotion(_reducedMotion);
                    bool wantsStandby = !autoStart && (_blueprint == null || _blueprint.OpeningStartMode != "auto");
                    _standby = wantsStandby;
                    _plaqueIgnitedAt = -999.0;
                    _playbackClock = 0.0;
                    _actorAnimClockSec = 0.0;
                    _openingReadinessGate.Reset();
                    _playing = !wantsStandby;
                }
            }
        }

        private void OnApplicationQuit()
        {
            ShutdownBackgroundTasksCleanly();
        }

        private void OnDestroy()
        {
            ShutdownBackgroundTasksCleanly();
            _cts.Dispose();
            _lanClient?.Dispose();
        }

        private void ShutdownBackgroundTasksCleanly()
        {
            directorClient?.Disconnect();
            CancelActiveShowLoad();
            CancelActorSwap();
            CancelAndAwaitFtcDecode(timeoutMs: 600);
            try { _cts.Cancel(); } catch { }
            ClearCurrentMedia();
        }

        private void CancelActorSwap()
        {
            _actorSwap.Cancel();
            if (_actorSwapCts != null)
            {
                try { _actorSwapCts.Cancel(); } catch { }
                _actorSwapCts.Dispose();
                _actorSwapCts = null;
            }
            DisposeIncomingSwapResources();
            if (actorRenderer != null && (actorRenderer.fxMode == 14 || actorRenderer.fxMode == 15 || actorRenderer.fxMode == 1))
            {
                actorRenderer.fxMode = 0;
                actorRenderer.fxProgress = 1f;
            }
        }

        private void DisposeIncomingSwapResources()
        {
            _incomingSwapFrame = null;
            if (_incomingGsseqStreamer != null)
            {
                _incomingGsseqStreamer.Dispose();
                _incomingGsseqStreamer = null;
            }
            if (_transitionActorRenderer != null)
            {
                _transitionActorRenderer.ClearData();
                _transitionActorRenderer.fxMode = 0;
                _transitionActorRenderer.fxProgress = 1f;
                if (_transitionActorRenderer.gameObject.activeSelf)
                    _transitionActorRenderer.gameObject.SetActive(false);
            }
        }

        private GaussianSplatRenderer EnsureTransitionActorRenderer()
        {
            if (_transitionActorRenderer != null) return _transitionActorRenderer;
            if (actorRenderer == null) return null;

            var go = new GameObject("TransitionGaussianActor");
            if (actorRenderer.transform.parent != null)
                go.transform.SetParent(actorRenderer.transform.parent, false);
            go.SetActive(false);

            var r = go.AddComponent<GaussianSplatRenderer>();
            r.shadowCasterRole = ShadowCasterRole.TransitionActor;
            r.preprocessShader = actorRenderer.preprocessShader;
            r.radixSortShader = actorRenderer.radixSortShader;
            r.renderShader = actorRenderer.renderShader;
            r.targetHeightMeters = actorRenderer.targetHeightMeters;
            r.nearClamp = actorRenderer.nearClamp;
            r.frustumPad = actorRenderer.frustumPad;
            _transitionActorRenderer = r;
            return r;
        }

        private async Task PrepareIncomingSwapActorAsync(ShowActorSource nextSource, int lockedFrame, int swapGen)
        {
            if (nextSource == null)
            {
                _actorSwap.NotifyLoadFailed(swapGen);
                return;
            }

            if (_actorSwapCts != null)
            {
                try { _actorSwapCts.Cancel(); } catch { }
                _actorSwapCts.Dispose();
            }
            DisposeIncomingSwapResources();
            _actorSwapCts = CancellationTokenSource.CreateLinkedTokenSource(_cts.Token);
            CancellationToken ct = _actorSwapCts.Token;

            SequenceStreamer incomingStreamer = null;
            string incomingStrategy = "remote-lan";
            try
            {
                bool filterIso = _blueprint != null && _blueprint.Cast.Count > 0 && _blueprint.Cast[0].FilterIsolatedSplats;

                if (string.Equals(nextSource.Kind, StageActorCasting.SourceKindBundleGsseq, StringComparison.OrdinalIgnoreCase))
                {
                    string relPath = StageActorCasting.ResolveBundleRelPath(nextSource);
                    string distName = StageActorCasting.ResolveFileName(nextSource);
                    GsseqLocalSource src = await _assetStore.ResolveGsseqSourceAsync(relPath, distName, ct);
                    if (ct.IsCancellationRequested || swapGen != _actorSwap.SwapGeneration) return;
                    if (!src.IsValid)
                    {
                        Debug.LogWarning($"[Lumina.Swap] Authoritative GSSEQ '{distName}' unavailable.");
                        _actorSwap.NotifyLoadFailed(swapGen);
                        return;
                    }
                    incomingStrategy = src.Strategy;

                    GsseqManifest manifest = await Task.Run(() =>
                    {
                        using var fs = new FileStream(src.FilePath, FileMode.Open, FileAccess.Read, FileShare.Read);
                        return GsseqContainer.ParseFromStream(fs, distName, src.BaseOffset, src.Length);
                    }, ct);
                    if (ct.IsCancellationRequested || swapGen != _actorSwap.SwapGeneration) return;

                    int prefetch = SequenceStreamer.RecommendPrefetchAhead(manifest, Application.isMobilePlatform, isRemote: false);
                    incomingStreamer = new SequenceStreamer(manifest, src.FilePath, prefetchAhead: prefetch, filterIsolated: filterIso, baseOffset: src.BaseOffset);
                }
                else if (string.Equals(nextSource.Kind, "local-media", StringComparison.OrdinalIgnoreCase) &&
                         !string.IsNullOrWhiteSpace(nextSource.MediaId) &&
                         _lanClient != null && _lanClient.IsReachable)
                {
                    string url = _lanClient.GetLocalSequenceUrl(nextSource.MediaId);
                    GsseqManifest manifest = await _lanClient.InspectRemoteGsseqAsync(url, ct);
                    if (ct.IsCancellationRequested || swapGen != _actorSwap.SwapGeneration) return;
                    int prefetch = SequenceStreamer.RecommendPrefetchAhead(manifest, Application.isMobilePlatform, isRemote: true);
                    incomingStreamer = new SequenceStreamer(manifest, _lanClient, url, prefetchAhead: prefetch, filterIsolated: filterIso);
                }
                else
                {
                    Debug.LogWarning($"[Lumina.Swap] Unsupported swap source kind '{nextSource.Kind}'.");
                    _actorSwap.NotifyLoadFailed(swapGen);
                    return;
                }

                int targetTotal = incomingStreamer.Manifest.Frames.Length;
                int targetFrame = ActorSwapStateMachine.ComputeSyncedTargetFrame(lockedFrame, targetTotal);
                DecodedGaussianFrame inFrame = await incomingStreamer.LoadFrameImmediateAsync(targetFrame, ct);
                if (ct.IsCancellationRequested || swapGen != _actorSwap.SwapGeneration)
                {
                    incomingStreamer.Dispose();
                    return;
                }

                // Warm upcoming frames [targetFrame .. targetFrame + 6] concurrently during PreHold/DualScan for stutter-free resume
                incomingStreamer.SchedulePrefetch(targetFrame);

                // Compute horizontal XZ alignment so outgoing upper-half & incoming lower-half meet cleanly at waist during DualScan
                DecodedGaussianFrame outFrame = null;
                if (_gsseqStreamer != null)
                {
                    if (!_gsseqStreamer.TryGetFrame(lockedFrame, out outFrame))
                    {
                        try { outFrame = await _gsseqStreamer.LoadFrameImmediateAsync(lockedFrame, ct); }
                        catch { outFrame = null; }
                    }
                }
                if (ct.IsCancellationRequested || swapGen != _actorSwap.SwapGeneration)
                {
                    incomingStreamer.Dispose();
                    return;
                }

                float targetH = actorRenderer != null ? actorRenderer.targetHeightMeters : 1.62f;
                Vector3 baseLocalPos = actorRenderer != null ? actorRenderer.transform.localPosition : Vector3.zero;
                Quaternion baseLocalRot = actorRenderer != null ? actorRenderer.transform.localRotation : Quaternion.identity;

                Float3 alignLocal = StageActorCasting.ComputeSwapHorizontalAlignmentOffset(
                    outFrame,
                    _gsseqStreamer?.Calibration ?? actorRenderer?.CurrentCalibration,
                    inFrame,
                    incomingStreamer.Calibration,
                    targetH);
                Vector3 rotatedOffset = baseLocalRot * new Vector3(alignLocal.X, 0f, alignLocal.Z);

                _incomingGsseqStreamer = incomingStreamer;
                incomingStreamer = null;
                _incomingSwapFrame = inFrame;
                _incomingActorSourceStrategy = incomingStrategy;
                _incomingAlignedLocalPos = baseLocalPos + rotatedOffset;
                _incomingLocalRot = baseLocalRot;
                _incomingTargetHeight = targetH;

                var trans = EnsureTransitionActorRenderer();
                if (trans != null)
                {
                    trans.transform.localPosition = _incomingAlignedLocalPos;
                    trans.transform.localRotation = _incomingLocalRot;
                    trans.targetHeightMeters = _incomingTargetHeight;
                    trans.fxMode = 15;
                    trans.fxProgress = 0f;
                    trans.revealProgress = 1f;
                    trans.globalOpacity = _lastOpening.ActorOpacity;
                    trans.stageLight = actorRenderer != null ? actorRenderer.stageLight : 0f;
                    trans.UploadFrame(inFrame, _incomingGsseqStreamer.Calibration);
                    trans.gameObject.SetActive(false); // Activated on exact PreHold -> DualScan boundary
                }

                if (_actorSwap.NotifyIncomingReady(swapGen, targetTotal, out int resolvedFrame))
                {
                    Debug.Log($"[Lumina.Swap] Incoming actor ready: {nextSource.SourceId} frame={resolvedFrame}/{targetTotal} (splats={inFrame.Count:N0}, alignXZ=({rotatedOffset.x:F3},{rotatedOffset.z:F3}))");
                }
            }
            catch (OperationCanceledException)
            {
                incomingStreamer?.Dispose();
            }
            catch (Exception ex)
            {
                incomingStreamer?.Dispose();
                Debug.LogWarning($"[Lumina.Swap] Incoming actor preparation failed: {ex.Message}");
                _actorSwap.NotifyLoadFailed(swapGen);
            }
        }

        private void PromoteIncomingActorToPrimary()
        {
            if (_incomingGsseqStreamer == null || _incomingSwapFrame == null) return;

            int lockedFrame = _actorSwap.LockedTargetFrame;
            SequenceStreamer nextStreamer = _incomingGsseqStreamer;
            DecodedGaussianFrame nextFrame = _incomingSwapFrame;
            _incomingGsseqStreamer = null;
            _incomingSwapFrame = null;

            // Dispose outgoing media without clearing _incomingGsseqStreamer (already detached above)
            CancelAndAwaitFtcDecode(timeoutMs: 300);
            _gsseqStreamer?.Dispose();
            _gsseqStreamer = nextStreamer;
            _ftcSequence = null;
            _ftcBytes = null;
            _activeFtcSegment = -1;
            for (int i = 0; i < _ftcDecodedSegments.Length; i++)
            {
                _ftcDecodedSegments[i]?.Dispose();
                _ftcDecodedSegments[i] = null;
            }

            if (actorRenderer != null)
            {
                actorRenderer.transform.localPosition = _incomingAlignedLocalPos;
                actorRenderer.transform.localRotation = _incomingLocalRot;
                actorRenderer.targetHeightMeters = _incomingTargetHeight;
                actorRenderer.fxMode = 0;
                actorRenderer.fxProgress = 1f;
                actorRenderer.revealProgress = 1f;
                actorRenderer.UploadFrame(nextFrame, _gsseqStreamer.Calibration);
            }

            _lastUploadedGsseqFrame = lockedFrame;
            _actorAnimClockSec = ActorSwapStateMachine.ComputeResumeClipTimeSec(lockedFrame, _gsseqStreamer.Manifest.Fps);
            _gsseqStreamer.SchedulePrefetch(lockedFrame);

            // Hide and release transition GPU buffers immediately (zero VRAM leak)
            if (_transitionActorRenderer != null)
            {
                _transitionActorRenderer.ClearData();
                _transitionActorRenderer.fxMode = 0;
                _transitionActorRenderer.fxProgress = 1f;
                _transitionActorRenderer.gameObject.SetActive(false);
            }

            audioController?.PlayStageStinger(6, 0.30f);
            _activeActorSourceFile = StageActorCasting.ResolveFileName(_actorSwap.CurrentSource);
            _activeActorSourceStrategy = _incomingActorSourceStrategy;
            _activeActorIsFallback = false;
            _activeActorFallbackReason = "";
            _statusText = $"换装就绪: {ActiveActorName} (第 {lockedFrame} 帧)";
            Debug.Log($"[Lumina.Swap] Promoted incoming actor -> {ActiveActorId} ({ActiveActorName}) locked at frame {lockedFrame}/{CurrentActorTotalFrames} (splats={nextFrame.Count:N0})");
        }

        private void CancelAndAwaitFtcDecode(int timeoutMs = 400)
        {
            var cts = _ftcDecodeCts;
            _ftcDecodeCts = null;
            if (cts != null)
            {
                try { cts.Cancel(); } catch { }
            }
            var task = _ftcDecodeTask;
            _ftcDecodeTask = null;
            if (task != null && !task.IsCompleted)
            {
                try { task.Wait(timeoutMs); } catch { }
            }
            cts?.Dispose();
        }

        private async Task LoadInitialContentAsync()
        {
            // 1. Drop-in local .gsseq on headset persistentDataPath
            string localGsseq = Path.Combine(Application.persistentDataPath, "actor.gsseq");
            if (File.Exists(localGsseq))
            {
                await _assetStore.InitializeAsync(_cts.Token);
                await LoadActorCatalogAsync();
                await LoadLocalGsseqAsync(localGsseq);
                return;
            }

            // 2. Zero-network-wait offline-first boot: initialize LuminaBundle (StreamingAssets) & Actor catalog
            bool bundleOk = await _assetStore.InitializeAsync(_cts.Token);
            await LoadActorCatalogAsync();
            if (interactionGuide != null)
            {
                _ = interactionGuide.EnsureAtlasLoadedAsync(_assetStore, _lanClient, _cts.Token);
            }

            if (bundleOk)
            {
                _defaultShowId = _assetStore.Manifest.DefaultShowId;
                _availableShows.Clear();
                _availableShows.AddRange(_assetStore.BuildBundledShowList());
                Debug.Log($"[Lumina] Offline-first ready: {_availableShows.Count} flagship shows loaded from LuminaBundle (0ms network wait).");
            }
            else if (!string.IsNullOrEmpty(_localRepoRoot))
            {
                PopulateLocalFallbackShows();
                Debug.Log($"[Lumina] Dev repo fallback ready: {_availableShows.Count} shows loaded from disk.");
            }
            else
            {
                PopulateBuiltinFlagshipMetadataFallback();
            }

            // 3. First frame straight into 3D Star Dome Cinema Lobby (NEVER empty skybox / 60s freeze!)
            if (startInCinemaLobby && cinemaLobby != null)
            {
                EnterCinemaLobby();
                // Background optional LAN discovery (2.5s timeout + UDP 18765) — never blocks UI
                if (!_skipStartupLanProbe)
                    _ = ProbeLanInBackgroundAsync(userInitiated: false);
                return;
            }

            _currentShowIdx = Math.Max(0, _availableShows.FindIndex(s => s.Id == _defaultShowId));
            await EnterTheatreShowAsync(_defaultShowId);
            if (!_skipStartupLanProbe)
                _ = ProbeLanInBackgroundAsync(userInitiated: false);
        }

        private void PopulateBuiltinFlagshipMetadataFallback()
        {
            _availableShows.Clear();
            foreach (string stageId in LuminaBundleManifest.FlagshipShowIds)
            {
                _availableShows.Add(new RemoteShowSummary
                {
                    Id = stageId,
                    Title = LuminaUiHelper.GetStageDisplayName(stageId),
                    StageId = stageId,
                    IsDefault = string.Equals(stageId, LuminaBundleManifest.DefaultShowIdFallback, StringComparison.OrdinalIgnoreCase)
                });
            }
            _defaultShowId = LuminaBundleManifest.DefaultShowIdFallback;
        }

        private async Task ProbeLanInBackgroundAsync(bool userInitiated)
        {
            if (_lanProbeRunning || _cts.IsCancellationRequested) return;
            _lanProbeRunning = true;
            try
            {
                if (userInitiated)
                    cinemaLobby?.SetLanStatus(false, "正在扫描局域网 serve.py (UDP 18765)...");

                var candidates = new List<string>();
                string savedUrl = PlayerPrefs.GetString("LuminaLastLanUrl", "");
                if (!string.IsNullOrWhiteSpace(savedUrl)) candidates.Add(LuminaLanClient.NormalizeBaseUrl(savedUrl));
                if (!string.IsNullOrWhiteSpace(lanServerUrl))
                {
                    string normDef = LuminaLanClient.NormalizeBaseUrl(lanServerUrl);
                    if (!candidates.Contains(normDef)) candidates.Add(normDef);
                }

                // Concurrent UDP 18765 discovery beacon probe (director_hub.py)
                var udpTask = LuminaLanClient.DiscoverUdpLanServerAsync(timeoutMs: 1200, _cts.Token);

                bool found = false;
                for (int i = 0; i < candidates.Count && !found; i++)
                {
                    _lanClient.SetBaseUrl(candidates[i]);
                    var (ok, defId, shows) = await _lanClient.ProbeAndListShowsAsync(_cts.Token);
                    if (ok && shows.Count > 0)
                    {
                        found = true;
                        OnLanConnected(candidates[i], "", defId, shows);
                    }
                }

                if (!found)
                {
                    LanDiscoveryBeaconResult beacon = await udpTask;
                    if (beacon.Valid && !string.IsNullOrWhiteSpace(beacon.BaseUrl))
                    {
                        _lanClient.SetBaseUrl(beacon.BaseUrl);
                        var (ok, defId, shows) = await _lanClient.ProbeAndListShowsAsync(_cts.Token);
                        if (ok && shows.Count > 0)
                        {
                            found = true;
                            _lanClient.SetDiscoveredName(beacon.Name);
                            OnLanConnected(beacon.BaseUrl, beacon.Name, defId, shows);
                        }
                    }
                }

                if (!found)
                {
                    _lanClient.MarkUnreachable("LAN server offline (running in offline flagship mode)");
                    UpdateLobbyLanStatusUi();
                    if (userInitiated)
                    {
                        Debug.Log("[Lumina] LAN scan finished: no serve.py found; staying in offline flagship mode.");
                    }
                }
            }
            catch (OperationCanceledException) { }
            catch (Exception ex)
            {
                _lanClient.MarkUnreachable(ex.Message);
                UpdateLobbyLanStatusUi();
            }
            finally
            {
                _lanProbeRunning = false;
            }
        }

        private void OnLanConnected(string baseUrl, string hostName, string defId, List<RemoteShowSummary> lanShows)
        {
            lanServerUrl = baseUrl;
            PlayerPrefs.SetString("LuminaLastLanUrl", baseUrl);
            PlayerPrefs.Save();

            // Merge any extra LAN shows not already in the offline flagship catalog
            var existing = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            for (int i = 0; i < _availableShows.Count; i++) existing.Add(_availableShows[i].Id);
            for (int i = 0; i < lanShows.Count; i++)
            {
                if (existing.Add(lanShows[i].Id))
                    _availableShows.Add(lanShows[i]);
            }

            _ = LoadOptionalLanSequencesAsync();
            directorClient?.AttachToLan(baseUrl);
            if (_inCinemaLobby && cinemaLobby != null)
            {
                cinemaLobby.RefreshCatalog(_availableShows, _defaultShowId, _lanClient, _localRepoRoot, _cts.Token, _assetStore);
            }
            UpdateLobbyLanStatusUi();
            Debug.Log($"[Lumina] Background LAN connected: {baseUrl} ({lanShows.Count} LAN shows, total={_availableShows.Count})");
        }

        private async Task LoadOptionalLanSequencesAsync()
        {
            if (_lanClient == null || !_lanClient.IsReachable) return;
            try
            {
                var seqs = await _lanClient.ListLocalSequencesAsync(_cts.Token);
                _availableSequences.Clear();
                _availableSequences.AddRange(seqs);
            }
            catch { }
        }

        private void UpdateLobbyLanStatusUi()
        {
            if (cinemaLobby == null) return;
            int totalShows = cinemaLobby.IsOpen ? Math.Max(_availableShows.Count, cinemaLobby.TotalShowCount) : _availableShows.Count;
            if (_lanClient != null && _lanClient.IsReachable)
            {
                string dirTag = directorClient != null && directorClient.IsConnected
                    ? " · 导播在线"
                    : (directorClient != null && directorClient.ConnectionState != DirectorClientState.Dormant ? " · 导播重连中" : "");
                string hostTag = string.IsNullOrWhiteSpace(_lanClient.DiscoveredName)
                    ? _lanClient.BaseUrl.Replace("http://", "").Replace("https://", "")
                    : _lanClient.DiscoveredName;
                cinemaLobby.SetLanStatus(true, $"LAN 已连接{dirTag} · {totalShows} 套剧目 · {hostTag}");
            }
            else if (OfflineBundleLoaded)
            {
                cinemaLobby.SetLanStatus(false, $"离线旗舰模式 · {OfflineBundleShowCount} 套剧目就绪");
            }
            else
            {
                cinemaLobby.SetLanStatus(false, $"本地模式 · {totalShows} 套剧目就绪");
            }
        }

        private async Task LoadActorCatalogAsync()
        {
            try
            {
                string json = await _assetStore.ReadStringAsync("ar/content/catalog.json", _lanClient, _cts.Token);
                if (!string.IsNullOrEmpty(json))
                {
                    _actorCatalog = ActorCatalog.ParseJson(json);
                }
                if (!_actorCatalog.ContainsKey("menggu-dance"))
                {
                    _actorCatalog["menggu-dance"] = new ActorCatalogEntry
                    {
                        Id = "menggu-dance",
                        Type = "4dgs",
                        Name = "蒙古舞 · Menggu",
                        DefaultHeight = 1.6f
                    };
                }
            }
            catch (Exception ex)
            {
                Debug.LogWarning($"[Lumina] Actor catalog load skipped: {ex.Message}");
            }
        }

        private void PopulateLocalFallbackShows()
        {
            _availableShows.Clear();
            foreach (string stageId in LuminaBundleManifest.FlagshipShowIds)
            {
                string showPath = Path.Combine(_localRepoRoot, "ar", "content", "stages", stageId, "show.json");
                string title = LuminaUiHelper.GetStageDisplayName(stageId);
                if (File.Exists(showPath))
                {
                    try
                    {
                        var bp = ShowBlueprintEvaluator.ParseBlueprintJson(File.ReadAllText(showPath));
                        if (!string.IsNullOrWhiteSpace(bp.Title)) title = bp.Title;
                    }
                    catch { }
                }
                _availableShows.Add(new RemoteShowSummary
                {
                    Id = stageId,
                    Title = title,
                    StageId = stageId,
                    IsDefault = string.Equals(stageId, LuminaBundleManifest.DefaultShowIdFallback, StringComparison.OrdinalIgnoreCase)
                });
            }
            _defaultShowId = LuminaBundleManifest.DefaultShowIdFallback;
        }

        public Task LoadRemoteShowAsync(string showId)
        {
            int gen = BeginNewShowLoad(out CancellationToken showCt);
            return LoadRemoteShowAsync(showId, gen, showCt);
        }

        private async Task<ShowBlueprintModel> ResolveShowBlueprintAsync(string showId, CancellationToken ct)
        {
            // 1. Offline-first: read stage show.json directly from LuminaBundle / local repo (0ms network wait!)
            string localShowJson = await _assetStore.ReadStringAsync($"ar/content/stages/{showId}/show.json", null, ct);
            if (!string.IsNullOrWhiteSpace(localShowJson))
            {
                var bp = ShowBlueprintEvaluator.ParseBlueprintJson(localShowJson);
                if (string.IsNullOrWhiteSpace(bp.Id)) bp.Id = showId;
                if (string.IsNullOrWhiteSpace(bp.StageId)) bp.StageId = showId;
                if (string.IsNullOrWhiteSpace(bp.Title)) bp.Title = LuminaUiHelper.GetStageDisplayName(bp.StageId);
                return bp;
            }

            // 2. Live LAN server fallback for custom shows created in Show Editor
            if (_lanClient != null && _lanClient.IsReachable)
            {
                try { return await _lanClient.GetShowBlueprintAsync(showId, ct); }
                catch (OperationCanceledException) { throw; }
                catch (Exception ex)
                {
                    Debug.LogWarning($"[Lumina] LAN show blueprint fetch failed for '{showId}': {ex.Message}");
                }
            }

            // 3. Minimal synthesized fallback
            return new ShowBlueprintModel
            {
                Id = showId,
                StageId = showId,
                Title = LuminaUiHelper.GetStageDisplayName(showId)
            };
        }

        private async Task<(byte[] ftcBytes, ActorCalibration calibration)> LoadCatalogActorOfflineFirstAsync(string assetId, CancellationToken ct)
        {
            string id = string.IsNullOrWhiteSpace(assetId) ? "id01" : assetId;
            string cfgJson = await _assetStore.ReadStringAsync($"ar/content/{id}/config.json", _lanClient, ct);
            ActorCalibration cal = null;
            string fileName = "model.ftc";
            if (!string.IsNullOrWhiteSpace(cfgJson))
            {
                var cfgObj = Newtonsoft.Json.Linq.JObject.Parse(cfgJson);
                cal = GsseqContainer.ParseCalibrationObject(cfgObj);
                string assetRel = cfgObj.Value<string>("asset") ?? "./model.ftc";
                fileName = assetRel.StartsWith("./", StringComparison.Ordinal) ? assetRel.Substring(2) : assetRel;
            }
            byte[] ftcBytes = await _assetStore.ReadBytesAsync($"ar/content/{id}/{fileName}", _lanClient, ct);
            return (ftcBytes, cal);
        }

        private async Task LoadRemoteShowAsync(string showId, int gen, CancellationToken ct)
        {
            _statusText = $"Loading show '{showId}'...";
            ShowBlueprintModel bp = await ResolveShowBlueprintAsync(showId, ct);
            if (gen != _showLoadGeneration || ct.IsCancellationRequested) return;

            _blueprint = bp;
            _line = ShowBlueprintEvaluator.BuildPresentationLine(_blueprint);
            _playbackClock = 0.0;
            CancelActorSwap();
            ResetBareHandGestureState(restoreActorPose: false);
            interactionController?.ResetInteractionState(restoreActorTransform: false);
            interactionController?.ClearManualFxOverride();
            spectacleController?.ResetShow(_blueprint);
            stageManager?.SetOpticsOptions(waterReflectionEnabled, actorFusionEnabled);

            Task stageTask = stageManager != null
                ? stageManager.LoadStageAsync(_blueprint, _lanClient, _localRepoRoot, ct, _assetStore)
                : Task.CompletedTask;
            if (propManager != null)
            {
                _ = propManager.LoadBlueprintPropsAsync(_blueprint, _lanClient, _localRepoRoot, ct, _assetStore);
            }
            if (audioController != null)
            {
                _ = audioController.LoadAudioAsync(_lanClient, _blueprint.Audio, _line, _blueprint.StageId, _localRepoRoot, ct, _assetStore);
            }

            var cast = _blueprint.Cast.Count > 0 ? _blueprint.Cast[0] : new ShowCastEntry();
            ApplyWave2CastingPlan(_blueprint, cast);
            ApplyCastPlacement(cast);

            if (string.Equals(cast.Source.Kind, StageActorCasting.SourceKindBundleGsseq, StringComparison.OrdinalIgnoreCase))
            {
                bool loaded = await LoadBundleGsseqAsync(cast.Source, cast.FilterIsolatedSplats, $"Show: {_blueprint.Title}", gen, ct);
                if (gen != _showLoadGeneration || ct.IsCancellationRequested) return;
                if (!loaded)
                {
                    string reason = !string.IsNullOrWhiteSpace(_assetStore?.LastGsseqResolveFailureReason)
                        ? _assetStore.LastGsseqResolveFailureReason
                        : $"missing-{StageActorCasting.ResolveFileName(cast.Source)}";
                    _activeActorSourceFile = "FTC1 (id01)";
                    _activeActorSourceStrategy = "fallback";
                    _activeActorIsFallback = true;
                    _activeActorFallbackReason = reason;
                    Debug.LogWarning($"[Lumina.Actor] Authoritative bundle GSSEQ '{cast.Source.SourceId}' unavailable ({reason}); falling back to catalog actor FTC1 (id01).");
                    var (bytes, cal) = await LoadCatalogActorOfflineFirstAsync("id01", ct);
                    if (gen != _showLoadGeneration || ct.IsCancellationRequested) return;
                    if (bytes != null && bytes.Length > 8)
                        await LoadFtcBytesAsync(bytes, cal, $"Show: {_blueprint.Title} | FALLBACK: FTC1 (id01) [{reason}]", ct);
                }
            }
            else if (cast.Source.Kind == "local-media" && !string.IsNullOrEmpty(cast.Source.MediaId) && _lanClient != null && _lanClient.IsReachable)
            {
                _activeActorSourceFile = cast.Source.MediaId;
                _activeActorSourceStrategy = "remote-lan";
                _activeActorIsFallback = false;
                _activeActorFallbackReason = "";
                await LoadRemoteSequenceAsync(cast.Source.MediaId, cast.FilterIsolatedSplats, $"Show: {_blueprint.Title}", ct);
            }
            else
            {
                string assetId = cast.Source.AssetId ?? "id01";
                _activeActorSourceFile = $"FTC1 ({assetId})";
                _activeActorSourceStrategy = "catalog-ftc";
                _activeActorIsFallback = false;
                _activeActorFallbackReason = "";
                var (bytes, cal) = await LoadCatalogActorOfflineFirstAsync(assetId, ct);
                if (gen != _showLoadGeneration || ct.IsCancellationRequested) return;
                if (bytes != null && bytes.Length > 8)
                {
                    await LoadFtcBytesAsync(bytes, cal, $"Show: {_blueprint.Title} | FTC1 ({assetId})", ct);
                }
                else
                {
                    Debug.LogWarning($"[Lumina.Actor] Catalog actor '{assetId}' bytes unavailable.");
                }
            }

            // Wait for stage GLB/dressing to finish so SetOpticsOptions and standby reveal never race ahead of LoadStageAsync
            await stageTask;
        }

        private void ApplyWave2CastingPlan(ShowBlueprintModel bp, ShowCastEntry cast)
        {
            if (bp == null || cast == null) return;
            StageActorCastingPlan plan = StageActorCasting.ResolveForStage(bp.StageId);

            bool hasCustomExternalSeq = cast.Source != null
                && string.Equals(cast.Source.Kind, "local-media", StringComparison.OrdinalIgnoreCase)
                && !string.IsNullOrWhiteSpace(cast.Source.MediaId);

            if (!hasCustomExternalSeq)
            {
                cast.Source = new ShowActorSource
                {
                    Kind = plan.PrimarySource.Kind,
                    AssetId = plan.PrimarySource.AssetId,
                    MediaId = plan.PrimarySource.MediaId
                };
                cast.SwapCast = new List<ShowActorSource>(plan.SwapRoster);
                cast.Height = plan.DefaultHeightMeters;
                cast.FilterIsolatedSplats = plan.FilterIsolatedSplats;
                if (Mathf.Abs(cast.Position.X) < 1e-4f && Mathf.Abs(cast.Position.Y) < 1e-4f && Mathf.Abs(cast.Position.Z) < 1e-4f)
                {
                    cast.Position = plan.DefaultAnchorRh;
                }
                if (bp.Interactions != null)
                {
                    bp.Interactions.AllowActorSwap = plan.AllowActorSwap;
                }
            }

            _actorSwap.ConfigureRoster(cast.SwapCast, cast.Source);
        }

        private async Task<bool> LoadBundleGsseqAsync(ShowActorSource source, bool filterIsolated, string labelPrefix, int gen, CancellationToken ct)
        {
            if (source == null || _assetStore == null) return false;
            string relPath = StageActorCasting.ResolveBundleRelPath(source);
            string fileName = StageActorCasting.ResolveFileName(source);

            GsseqLocalSource gsseqSrc = await _assetStore.ResolveGsseqSourceAsync(relPath, fileName, ct);
            if (gen != _showLoadGeneration || ct.IsCancellationRequested) return false;
            if (!gsseqSrc.IsValid) return false;

            GsseqManifest manifest = await Task.Run(() =>
            {
                using var fs = new FileStream(gsseqSrc.FilePath, FileMode.Open, FileAccess.Read, FileShare.Read);
                return GsseqContainer.ParseFromStream(fs, fileName, gsseqSrc.BaseOffset, gsseqSrc.Length);
            }, ct);
            if (gen != _showLoadGeneration || ct.IsCancellationRequested) return false;

            int prefetch = SequenceStreamer.RecommendPrefetchAhead(manifest, Application.isMobilePlatform, isRemote: false);
            var streamer = new SequenceStreamer(manifest, gsseqSrc.FilePath, prefetchAhead: prefetch, filterIsolated: filterIsolated, baseOffset: gsseqSrc.BaseOffset);
            try
            {
                DecodedGaussianFrame f0 = await streamer.LoadFrameImmediateAsync(0, ct);
                if (gen != _showLoadGeneration || ct.IsCancellationRequested)
                {
                    streamer.Dispose();
                    return false;
                }
                SwitchToGsseq(streamer);
                actorRenderer.UploadFrame(f0, _gsseqStreamer.Calibration);
                _lastUploadedGsseqFrame = 0;
                _actorAnimClockSec = 0.0;
                _gsseqStreamer.SchedulePrefetch(0);
                _activeActorSourceFile = fileName;
                _activeActorSourceStrategy = gsseqSrc.Strategy;
                _activeActorIsFallback = false;
                _activeActorFallbackReason = "";
                Debug.Log($"[Lumina.Actor] Loaded Wave 3 GSSEQ '{fileName}' via {gsseqSrc.Strategy} (v{manifest.Version} {manifest.Codec}, {manifest.Frames.Length}f @ {manifest.Fps:F1}fps, f0={f0.Count:N0} pts, offset={gsseqSrc.BaseOffset})");
                _statusText = $"{labelPrefix} | {StageActorCasting.FormatDisplayName(source)} (v{manifest.Version}, {f0.Count:N0} pts)";
                return true;
            }
            catch
            {
                if (_gsseqStreamer != streamer) streamer.Dispose();
                throw;
            }
        }

        public Task SwitchStageOnlyAsync(string stageId)
        {
            int gen = BeginNewShowLoad(out CancellationToken showCt);
            return SwitchStageOnlyAsync(stageId, gen, showCt);
        }

        private async Task SwitchStageOnlyAsync(string stageId, int gen, CancellationToken ct)
        {
            CancelActorSwap();
            ResetBareHandGestureState(restoreActorPose: true);
            if (_blueprint == null) _blueprint = new ShowBlueprintModel();
            _blueprint.StageId = stageId;
            string stageShowJson = await _assetStore.ReadStringAsync($"ar/content/stages/{stageId}/show.json", _lanClient, ct);
            if (!string.IsNullOrWhiteSpace(stageShowJson))
            {
                var stageBp = ShowBlueprintEvaluator.ParseBlueprintJson(stageShowJson);
                _blueprint.Tint = stageBp.Tint;
                _blueprint.Gold = stageBp.Gold;
                _blueprint.Widgets = stageBp.Widgets;
                _blueprint.Effects = stageBp.Effects;
                _blueprint.Audio = stageBp.Audio;
            }
            spectacleController?.ResetShow(_blueprint);
            stageManager?.SetOpticsOptions(waterReflectionEnabled, actorFusionEnabled);
            if (stageManager != null)
            {
                await stageManager.LoadStageAsync(_blueprint, _lanClient, _localRepoRoot, ct, _assetStore);
            }
            if (gen != _showLoadGeneration || ct.IsCancellationRequested) return;
            _statusText = $"Stage: {stageId} | Splats: {(actorRenderer != null ? actorRenderer.SplatCount : 0):N0}";
        }

        public Task LoadRemoteSequenceAsync(string mediaId, bool filterIsolated, string labelPrefix = "LAN GSSEQ")
            => LoadRemoteSequenceAsync(mediaId, filterIsolated, labelPrefix, _cts.Token);

        private async Task LoadRemoteSequenceAsync(string mediaId, bool filterIsolated, string labelPrefix, CancellationToken ct)
        {
            string url = _lanClient.GetLocalSequenceUrl(mediaId);
            var manifest = await _lanClient.InspectRemoteGsseqAsync(url, ct);
            if (ct.IsCancellationRequested) return;
            int prefetch = Application.isMobilePlatform ? 10 : 20;
            var streamer = new SequenceStreamer(manifest, _lanClient, url, prefetchAhead: prefetch, filterIsolated: filterIsolated);
            try
            {
                DecodedGaussianFrame f0 = await streamer.LoadFrameImmediateAsync(0);
                if (ct.IsCancellationRequested)
                {
                    streamer.Dispose();
                    return;
                }
                SwitchToGsseq(streamer);
                actorRenderer.UploadFrame(f0, _gsseqStreamer.Calibration);
                _lastUploadedGsseqFrame = 0;
                _actorAnimClockSec = 0.0;
                _playbackClock = 0.0;
                // Warm a short initial buffer over Wi-Fi so playback begins smoothly right at awaken
                await _gsseqStreamer.PrebufferAsync(0, Math.Min(8, manifest.Frames.Length), ct);
                if (ct.IsCancellationRequested) return;
                Debug.Log($"[Lumina.Actor] Loaded remote GSSEQ '{mediaId}' v{manifest.Version} ({manifest.Codec}, {manifest.Frames.Length}f @ {manifest.Fps:F1}fps, {f0.Count:N0} pts, cached={_gsseqStreamer.CachedFrameCount})");
                _statusText = $"{labelPrefix} | GSSEQ v{manifest.Version} ({manifest.Codec}, {f0.Count:N0} pts)";
            }
            catch
            {
                if (_gsseqStreamer != streamer) streamer.Dispose();
                throw;
            }
        }

        public async Task LoadLocalFtcAsync(string ftcPath, string configPath)
        {
            _statusText = $"Loading local FTC1: {Path.GetFileName(ftcPath)}...";
            byte[] bytes = await Task.Run(() => File.ReadAllBytes(ftcPath), _cts.Token);
            ActorCalibration cal = null;
            if (!string.IsNullOrEmpty(configPath) && File.Exists(configPath))
            {
                string cfgJson = await Task.Run(() => File.ReadAllText(configPath), _cts.Token);
                cal = GsseqContainer.ParseCalibrationObject(Newtonsoft.Json.Linq.JObject.Parse(cfgJson));
            }
            await LoadFtcBytesAsync(bytes, cal, $"Local FTC1: {Path.GetFileName(ftcPath)}");
        }

        public async Task LoadLocalGsseqAsync(string gsseqPath)
        {
            _statusText = $"Opening local GSSEQ: {Path.GetFileName(gsseqPath)}...";
            GsseqManifest manifest = await Task.Run(() =>
            {
                using var fs = File.OpenRead(gsseqPath);
                return GsseqContainer.ParseFromStream(fs, Path.GetFileNameWithoutExtension(gsseqPath));
            }, _cts.Token);

            SwitchToGsseq(new SequenceStreamer(manifest, gsseqPath));
            DecodedGaussianFrame first = await _gsseqStreamer.LoadFrameImmediateAsync(0);
            actorRenderer.UploadFrame(first, _gsseqStreamer.Calibration);
            _lastUploadedGsseqFrame = 0;
            _actorAnimClockSec = 0.0;
            _playbackClock = 0.0;
            _statusText = $"Local GSSEQ v{manifest.Version} ({manifest.Codec}, {manifest.Frames.Length}f @ {manifest.Fps}fps)";
        }

        private Task LoadFtcBytesAsync(byte[] bytes, ActorCalibration cal, string label)
            => LoadFtcBytesAsync(bytes, cal, label, _cts.Token);

        private async Task LoadFtcBytesAsync(byte[] bytes, ActorCalibration cal, string label, CancellationToken ct)
        {
            FtcSequenceInfo seq = await Task.Run(() => FtcDecoder.InspectSequence(bytes), ct);
            if (ct.IsCancellationRequested) return;
            if (seq == null || seq.Segments.Length == 0)
            {
                _statusText = "Invalid FTC1 file.";
                return;
            }

            var seg0 = seq.Segments[0];
            DecodedGaussianFrame f0 = await Task.Run(() =>
                FtcDecoder.DecodeSegment(bytes, seg0.ByteStart, seg0.ByteEnd, cal, ct), ct);
            if (ct.IsCancellationRequested)
            {
                f0?.Dispose();
                return;
            }

            ClearCurrentMedia();
            _ftcBytes = bytes;
            _ftcCalibration = cal;
            _ftcSequence = seq;
            _ftcDecodedSegments[0] = f0;
            _activeFtcSegment = 0;
            actorRenderer.UploadFrame(f0, _ftcCalibration);
            _statusText = $"{label} | {f0.Count:N0} splats ({_ftcSequence.Segments.Length} segs)";

            var capturedSeq = _ftcSequence;
            _ftcDecodeCts = CancellationTokenSource.CreateLinkedTokenSource(_cts.Token, ct);
            CancellationToken decodeCt = _ftcDecodeCts.Token;
            _ftcDecodeTask = Task.Run(() =>
            {
                try
                {
                    for (int i = 1; i < capturedSeq.Segments.Length && i < _ftcDecodedSegments.Length; i++)
                    {
                        if (decodeCt.IsCancellationRequested || _ftcSequence != capturedSeq) break;
                        var seg = capturedSeq.Segments[i];
                        var decoded = FtcDecoder.DecodeSegment(bytes, seg.ByteStart, seg.ByteEnd, cal, decodeCt);
                        if (decodeCt.IsCancellationRequested || _ftcSequence != capturedSeq)
                        {
                            decoded?.Dispose();
                            break;
                        }
                        _ftcDecodedSegments[i] = decoded;
                    }
                }
                catch (OperationCanceledException)
                {
                    // Clean cancellation on show switch or application quit
                }
            }, decodeCt);
        }

        private void ApplyCastPlacement(ShowCastEntry cast)
        {
            if (actorRenderer == null || cast == null) return;
            ActorCatalogEntry meta = null;
            if (cast.Source != null && cast.Source.Kind == "catalog" && !string.IsNullOrEmpty(cast.Source.AssetId))
            {
                _actorCatalog.TryGetValue(cast.Source.AssetId, out meta);
            }
            var (posUnity, yawDeg, height) = ActorCatalog.ResolveActorUnityTransform(cast, meta);
            float extraYaw = StageActorCasting.ResolveExtraYawDeg(cast.Source);
            actorRenderer.transform.localPosition = new Vector3(posUnity.X, posUnity.Y, posUnity.Z);
            actorRenderer.transform.localRotation = Quaternion.Euler(0f, yawDeg + extraYaw, 0f);
            actorRenderer.targetHeightMeters = height;
            actorRenderer.shadowCasterRole = ShadowCasterRole.PrimaryActor;
            _stageActorReferenceHeight = Mathf.Max(0.4f, height);
            _stageShadowWeight = 1.0f;
        }

        public void ApplyStageAudienceSeat(string stageId)
        {
            StageAudienceSeatSpec seat = StageActorCasting.ResolveAudienceSeat(stageId);
            viewingZoneGuide?.ConfigureForSeat(
                new Vector3(seat.ViewingZoneCenterUnity.X, seat.ViewingZoneCenterUnity.Y, seat.ViewingZoneCenterUnity.Z),
                seat.ViewingZoneRadius,
                seat.ViewingZoneMaxZUnity);
            gestureVfx?.SetStageConsoleLayout(
                new Vector3(seat.RealityConsoleDesktopPosUnity.X, seat.RealityConsoleDesktopPosUnity.Y, seat.RealityConsoleDesktopPosUnity.Z),
                new Vector3(seat.RealityConsoleXrPosUnity.X, seat.RealityConsoleXrPosUnity.Y, seat.RealityConsoleXrPosUnity.Z),
                new Vector3(seat.XrSeatFloorPosUnity.X, seat.XrSeatFloorPosUnity.Y, seat.XrSeatFloorPosUnity.Z));

            if (UnityEngine.XR.XRSettings.isDeviceActive && xrOrigin != null)
            {
                xrOrigin.RecenterToPremiereSeat(
                    new Vector3(seat.XrSeatFloorPosUnity.X, seat.XrSeatFloorPosUnity.Y, seat.XrSeatFloorPosUnity.Z),
                    seat.XrDeviceFallbackEyeHeight);
            }
            else
            {
                ResetDesktopCameraForStage(stageId);
            }
        }

        public void ResetDesktopCameraForStage(string stageId)
        {
            if (orbitCamera == null) return;
            StageAudienceSeatSpec seat = StageActorCasting.ResolveAudienceSeat(stageId);
            orbitCamera.ResetToPremiereSeat(
                inCinemaLobby: false,
                focusOverride: new Vector3(seat.DesktopFocusPosUnity.X, seat.DesktopFocusPosUnity.Y, seat.DesktopFocusPosUnity.Z),
                seatOverride: new Vector3(seat.DesktopEyePosUnity.X, seat.DesktopEyePosUnity.Y, seat.DesktopEyePosUnity.Z));
        }

        private void SwitchToGsseq(SequenceStreamer streamer)
        {
            ClearCurrentMedia();
            _gsseqStreamer = streamer;
            _lastUploadedGsseqFrame = -1;
        }

        private void ClearCurrentMedia()
        {
            CancelAndAwaitFtcDecode(timeoutMs: 300);
            DisposeIncomingSwapResources();
            _gsseqStreamer?.Dispose();
            _gsseqStreamer = null;
            _ftcSequence = null;
            _ftcBytes = null;
            _activeFtcSegment = -1;
            _lastUploadedGsseqFrame = -1;
            _actorAnimClockSec = 0.0;
            for (int i = 0; i < _ftcDecodedSegments.Length; i++)
            {
                _ftcDecodedSegments[i]?.Dispose();
                _ftcDecodedSegments[i] = null;
            }
        }

        private void Update()
        {
            float dt = Time.deltaTime;
            if (dt > 1e-5f) _smoothedFps = Mathf.Lerp(_smoothedFps, 1f / dt, 0.08f);

            // Poll OpenXR 21-joint hands and OpenXR Eye Gaze first (in XR Origin world space)
            handsBridge?.PollHands(dt);
            eyeGazeBridge?.PollEyeGaze();
            _input.Poll(xrOrigin, handsBridge, eyeGazeBridge);

            if (_input.ToggleHudPressed)
            {
                ToggleDebugHud(persist: true);
            }
            if (_input.MutePressed) ToggleMute();
            if (_input.ToggleGuidePressed) ToggleGestureGuide();
            if (_input.ToggleQualityPressed) ToggleQualityPanel();
            if (_input.ToggleFullscreenPressed) ToggleDesktopFullscreen();

            if (_inCinemaLobby)
            {
                bool modalOpen = (interactionGuide != null && interactionGuide.IsOpen)
                                 || (qualitySettingsPanel != null && qualitySettingsPanel.IsOpen);
                interactionGuide?.UpdateGuide(_input, null, canSwapActor: true, inStandby: false);
                qualitySettingsPanel?.UpdatePanel(_input);
                cinemaLobby?.UpdateLobby(_input, dt, blockClicks: modalOpen);
                stageDock?.UpdateDock(activeInTheatre: false, _input, default);
                viewingZoneGuide?.UpdateZone(activeInTheatre: false, dt);
                nativeAtmosphere?.SetVisible(false);
                _input.FinalizeFrameHover(dt);
                DispatchUiHoverAndConfirmFeedback();
                pointerRay?.UpdateRay(_input, inLobbyOrModal: true);
                return;
            }

            interactionGuide?.UpdateGuide(_input, _blueprint?.Interactions, CanSwapActor || HasSwapRoster, _standby);
            qualitySettingsPanel?.UpdatePanel(_input);

            // Run 6-tier gesture priority arbiter with eye-local world-space hands
            HandFrame21 leftHand = handsBridge != null ? handsBridge.LeftHand : default;
            HandFrame21 rightHand = handsBridge != null ? handsBridge.RightHand : default;
            Transform camT = Camera.main != null ? Camera.main.transform : transform;
            Vector3 eyePos = camT.position;
            Vector3 eyeFwd = camT.forward;
            Vector3 eyeRight = camT.right;

            bool modalOrPropClaimed = (interactionGuide != null && interactionGuide.IsOpen)
                                      || (qualitySettingsPanel != null && qualitySettingsPanel.IsOpen)
                                      || (lotusRelic != null && lotusRelic.IsHeld);
            bool passiveUiHover = (stageDock != null && stageDock.PointerOverDock)
                                  || (gestureVfx != null && gestureVfx.PointerOverConsole)
                                  || (lotusRelic != null && lotusRelic.PointerOverRelic);
            HandGestureResult gestures = _gestureRecognizer.Update(
                leftHand, rightHand,
                new Float3(eyePos.x, eyePos.y, eyePos.z),
                new Float3(eyeFwd.x, eyeFwd.y, eyeFwd.z),
                new Float3(eyeRight.x, eyeRight.y, eyeRight.z),
                Time.realtimeSinceStartupAsDouble, dt,
                externalUiOrPropClaimed: modalOrPropClaimed || passiveUiHover,
                inStandby: _standby,
                allowActorSwap: CanSwapActor,
                allowTwoHandDuringUiHover: !modalOrPropClaimed);

            if (_input.EscapePressed && cinemaLobby != null)
            {
                EnterCinemaLobby();
                return;
            }
            if (_input.CycleHandSkinPressed) handsBridge?.CycleSkin();
            if (_input.RealityTogglePressed || gestures.RipTriggered) ToggleRealityMode();
            bool allowTelekinesis = _blueprint?.Interactions == null || _blueprint.Interactions.AllowTelekinesis;
            if (_input.TelekinesisTogglePressed && !_standby && allowTelekinesis) _desktopTelekinesisActive = !_desktopTelekinesisActive;
            if (!allowTelekinesis) _desktopTelekinesisActive = false;
            if (_input.ToggleLotusPressed && !_standby && !_lastOpening.HasPrologue && lotusRelic != null)
                lotusRelic.ToggleActive();
            if (_input.SkipProloguePressed && _lastOpening.IsPrologueSkippable)
                SkipPrologue();

            if (_input.ChargedSnapPressed || gestures.ChargedSnapTriggered)
            {
                Vector3? pos = gestures.ChargedSnapTriggered
                    ? new Vector3(gestures.SnapWorldPos.X, gestures.SnapWorldPos.Y, gestures.SnapWorldPos.Z)
                    : (Vector3?)null;
                TriggerSnap(SnapTriggerKind.Charged, pos);
            }
            else if (_input.SnapPressed || gestures.QuickSnapTriggered)
            {
                Vector3? pos = gestures.QuickSnapTriggered
                    ? new Vector3(gestures.SnapWorldPos.X, gestures.SnapWorldPos.Y, gestures.SnapWorldPos.Z)
                    : (Vector3?)null;
                TriggerSnap(SnapTriggerKind.Quick, pos);
            }
            if (_input.SwapActorPressed)
            {
                TriggerActorSwap();
            }
            if (gestures.PalmMenuTriggered && stageDock != null)
            {
                stageDock.SetExpanded(!stageDock.Expanded);
            }

            int controllerXrayMode = interactionController != null ? interactionController.XrayMode : 0;
            ActorPoseSnapshot currentActorPose = actorRenderer != null
                ? new ActorPoseSnapshot(
                    new Float3(actorRenderer.transform.position.x, actorRenderer.transform.position.y, actorRenderer.transform.position.z),
                    new Float4(actorRenderer.transform.rotation.x, actorRenderer.transform.rotation.y, actorRenderer.transform.rotation.z, actorRenderer.transform.rotation.w),
                    actorRenderer.targetHeightMeters)
                : default;

            BareHandGestureActions handActions = _bareHandSession.Evaluate(
                gestures, _blueprint?.Interactions, _standby, controllerXrayMode, currentActorPose);
            HandGestureResult effectiveGestures = handActions.FilteredGestures;

            if (handActions.TriggerWaveRipple)
            {
                spectacleController?.TriggerWaveRipple(new Vector3(handActions.WaveRipplePos.X, 0f, handActions.WaveRipplePos.Z));
                audioController?.PlayStageStinger(0, 0.45f);
            }
            if (handActions.TriggerActorSwap)
            {
                TriggerActorSwap(new Vector3(handActions.SwapSwipePos.X, handActions.SwapSwipePos.Y, handActions.SwapSwipePos.Z));
            }
            if (handActions.ApplyTwoHandLens && actorRenderer != null)
            {
                interactionController?.SetBareHandLensOverride(
                    true,
                    handActions.LensModeToApply,
                    new Vector3(handActions.LensCenter.X, handActions.LensCenter.Y, handActions.LensCenter.Z),
                    new Vector3(handActions.LensNormal.X, handActions.LensNormal.Y, handActions.LensNormal.Z),
                    handActions.LensRadius);
            }
            else if (handActions.RestoreLensMode || !handActions.ApplyTwoHandLens)
            {
                interactionController?.SetBareHandLensOverride(false, 0, Vector3.zero, new Vector3(0f, 0f, -1f), 0.12f);
            }
            if (handActions.ApplyTelekinesis && actorRenderer != null && !_palmTransition.IsAtPalm && !_palmTransition.IsTransitioning)
            {
                Vector3 nextPos = actorRenderer.transform.position + new Vector3(handActions.TelekinesisDeltaXZ.X, 0f, handActions.TelekinesisDeltaXZ.Z);
                Vector2 flat = new Vector2(nextPos.x, nextPos.z);
                if (flat.magnitude > 1.8f) flat = flat.normalized * 1.8f;
                actorRenderer.transform.position = new Vector3(flat.x, nextPos.y, flat.y);
                actorRenderer.transform.Rotate(0f, handActions.TelekinesisDeltaYawRad * Mathf.Rad2Deg, 0f, Space.World);
            }
            if (_input.PlayPausePressed)
            {
                if (_standby) IgniteFromStandby();
                else _playing = !_playing;
            }
            if (_input.RestartPressed)
            {
                _standby = false;
                _plaqueIgnitedAt = -999.0;
                _playbackClock = 0.0;
                _playing = true;
                audioController?.ResetRunCues();
                spectacleController?.ResetShow(_blueprint);
                propManager?.ResetPropsToHome();
                propManager?.UpdateAtTime(_line, _playbackClock, _standby);
            }
            if (_input.CycleFfrPressed && xrBootstrap != null) xrBootstrap.CycleFoveationLevel();
            if (_input.ToggleBenchPressed && benchRecorder != null)
            {
                benchRecorder.ToggleRecording(_blueprint?.Id ?? "local");
            }
            if (_input.TogglePropsTablePressed && propManager != null)
            {
                _ = propManager.ToggleShowcaseTableAsync(_lanClient, _localRepoRoot, _cts.Token, _assetStore);
            }
            if (_input.NextShowPressed)
            {
                AdvanceToNextShow();
            }
            if (UnityEngine.XR.XRSettings.isDeviceActive && xrOrigin != null)
            {
                // In 6DoF VR, thumbsticks smoothly walk & turn the viewer's XR Origin around the stage
                xrOrigin.ApplyVrLocomotion(_input.MoveStick, _input.TurnAxis, dt);
            }
            else if (actorRenderer != null && (interactionController == null || !interactionController.PalmModeActive))
            {
                if (_input.MoveStick.sqrMagnitude > 0.04f)
                {
                    actorRenderer.transform.Translate(
                        new Vector3(_input.MoveStick.x, 0f, _input.MoveStick.y) * (dt * 1.2f),
                        Space.World);
                }
                if (Mathf.Abs(_input.TurnAxis) > 0.15f)
                {
                    actorRenderer.transform.Rotate(0f, _input.TurnAxis * dt * 90f, 0f, Space.World);
                }
            }

            if (_playing && !_standby) _playbackClock += dt;

            // Pre-reveal 100% readiness gate: never lift the prologue curtain onto an unready stage/actor/materials
            bool hasPrologueTimeline = _line != null && _line.IntroDuration > 0.0;
            var readinessSnap = new OpeningReadinessSnapshot(
                stageReady: stageManager == null || stageManager.IsStageReady,
                actorReady: actorRenderer == null || actorRenderer.SplatCount > 0,
                materialsReady: stageManager == null || !stageManager.IsStageLoading);
            OpeningReadinessDecision gateDecision = _openingReadinessGate.Evaluate(
                _playbackClock,
                _line != null ? _line.IntroDuration : 0.0,
                hasPrologueTimeline && !_standby,
                readinessSnap,
                dt);
            if (gateDecision.IsHolding)
            {
                _playbackClock = gateDecision.EffectiveShowTime;
            }

            // Evaluate Opening Choreography (Standby Plaque, 18/20/24s Prologue, all 6 entryModes, Jade Sign)
            double sincePlaque = _plaqueIgnitedAt > -100.0 ? (Time.realtimeSinceStartup - _plaqueIgnitedAt) : -1.0;
            _lastOpening = OpeningChoreography.Evaluate(_line, _blueprint, _standby, sincePlaque, _playbackClock);
            if ((_standby || _lastOpening.HasPrologue) && lotusRelic != null && lotusRelic.IsActive)
                lotusRelic.SetActive(false);
            openingCeremony?.SetReducedMotion(_reducedMotion);
            openingCeremony?.UpdateOpening(_lastOpening, _input, dt);

            // Consume ShowBlueprint camera breathing parameters (Desktop only; strictly zeroed in VR 6DoF & Comfort mode)
            CameraBreathingConfig breathCfg = _blueprint != null ? _blueprint.CameraBreathing : CameraBreathingConfig.Default;
            CameraBreathingSample breath = CameraBreathingEvaluator.Evaluate(
                breathCfg,
                _lastOpening,
                _playbackClock,
                UnityEngine.XR.XRSettings.isDeviceActive,
                _reducedMotion,
                _standby);
            orbitCamera?.SetBreathingOffset(
                new Vector3(breath.PositionOffsetUnity.X, breath.PositionOffsetUnity.Y, breath.PositionOffsetUnity.Z),
                breath.FovDeltaDeg);

            // Update 2-row World-Space StagePillV2 Dock & Viewing Comfort Zone Guide
            if (stageDock != null)
            {
                stageDock.UpdateDock(activeInTheatre: true, _input, new StageDockState
                {
                    Title = _blueprint?.Title ?? "LUMINA",
                    Playing = _playing,
                    Ended = _line != null && !_line.Continuous && _playbackClock >= _line.Duration - 0.05,
                    Standby = _standby,
                    Skippable = _lastOpening.IsPrologueSkippable,
                    Continuous = _line != null && _line.Continuous,
                    TimeSec = _playbackClock,
                    DurationSec = _line?.Duration ?? 28.0,
                    Muted = _muted,
                    InVr = _inVrMode,
                    Palm = _palmTransition.IsPalmModeEngaged,
                    Lens = interactionController != null && interactionController.EffectiveXrayMode != 0,
                    ReducedMotion = _reducedMotion,
                    SandboxProps = (lotusRelic != null && lotusRelic.IsActive) || (propManager != null && propManager.ShowcaseTableActive),
                    WaterReflection = waterReflectionEnabled,
                    ActorFusion = actorFusionEnabled,
                    FusionMode = _qualitySettings.FusionMode,
                    DebugHudVisible = showDebugHud,
                    CanSwapActor = HasSwapRoster,
                    IsSwappingActor = _actorSwap.IsSwapping,
                    SwapActorName = _actorSwap.CurrentActorDisplayName,
                    Interactions = _blueprint?.Interactions
                });
            }
            viewingZoneGuide?.UpdateZone(activeInTheatre: true, dt);
            lotusRelic?.UpdateRelic(_input, dt);

            bool showConsole = !_standby && _lastOpening.StageReveal > 0.35f && _line != null && _playbackClock >= _line.AwakenAtSec;
            Vector3 actorP = actorRenderer != null ? actorRenderer.transform.position : Vector3.zero;
            float actorYaw = actorRenderer != null ? actorRenderer.transform.eulerAngles.y : 0f;
            gestureVfx?.UpdateAll(activeInTheatre: true, showConsole, _input, leftHand, rightHand, effectiveGestures, actorP, actorYaw, dt);
            if (_desktopTelekinesisActive && gestureVfx != null && !effectiveGestures.TelekinesisLocked)
            {
                gestureVfx.SetTelekinesisVisualActive(true, actorP, actorYaw);
            }

            // Update interactions only when pointer is not over Dock, Reality Console, Lotus Relic, or Standby Plaque / Prologue Card
            bool uiClaimed = (interactionGuide != null && interactionGuide.IsOpen)
                             || (qualitySettingsPanel != null && qualitySettingsPanel.IsOpen)
                             || (stageDock != null && stageDock.PointerOverDock)
                             || (gestureVfx != null && gestureVfx.PointerOverConsole)
                             || (lotusRelic != null && (lotusRelic.PointerOverRelic || lotusRelic.IsHeld))
                             || (openingCeremony != null && openingCeremony.PointerOverInteractiveOpening)
                             || _standby;
            if (!uiClaimed)
            {
                interactionController?.UpdateInteractions(_input, _blueprint, _playbackClock, dt);
            }
            if (_input.ConsumePrimaryButtonIfUnusedByUi())
            {
                if (_standby) IgniteFromStandby();
                else _playing = !_playing;
            }
            _input.FinalizeFrameHover(dt);
            if (stageDock == null || !stageDock.IsScrubbing) _uiFeedback.ClearScrubAnchor();
            DispatchUiHoverAndConfirmFeedback();
            bool anyModalOpen = (interactionGuide != null && interactionGuide.IsOpen)
                                || (qualitySettingsPanel != null && qualitySettingsPanel.IsOpen);
            pointerRay?.UpdateRay(_input, inLobbyOrModal: anyModalOpen);

            // Always update X-Ray Lens shader uniforms & holographic reticle (including immediately on Dock click & bare-hand ring)
            interactionController?.UpdateLensSystem(_input, _blueprint, allowPointerAim: !uiClaimed, _playbackClock, dt);

            // Unified Palm Dancer multi-phase choreography: Stage Vanish -> Invisible Gap -> Palm Materialize (and symmetric exit)
            bool allowPalmMode = _blueprint?.Interactions == null || _blueprint.Interactions.AllowPalmMode;
            bool manualPalmWant = interactionController != null && interactionController.ManualPalmRequested;
            bool bareHandPalmWant = handActions.ApplyJoinedPalms;
            bool wantPalmNow = !_standby && allowPalmMode && (manualPalmWant || bareHandPalmWant);
            float palmTargetH = bareHandPalmWant
                ? BareHandGestureSession.JoinedPalmsTargetHeightMeters
                : PalmDancerTransitionStateMachine.DefaultPalmHeightMeters;

            Vector3 palmAnchorWS;
            if (bareHandPalmWant)
            {
                palmAnchorWS = new Vector3(handActions.PalmAnchorPos.X, handActions.PalmAnchorPos.Y, handActions.PalmAnchorPos.Z);
                _lastPalmAnchorPos = palmAnchorWS;
                _hasLastPalmAnchor = true;
            }
            else if (UnityEngine.XR.XRSettings.isDeviceActive && _input.HasLeftController)
            {
                palmAnchorWS = _input.LeftControllerPos + Vector3.up * 0.06f;
                _lastPalmAnchorPos = palmAnchorWS;
                _hasLastPalmAnchor = true;
            }
            else if (!manualPalmWant && _hasLastPalmAnchor)
            {
                // Keep dissolving in place at the hand's last palm position during ExitingVanish
                palmAnchorWS = _lastPalmAnchorPos;
            }
            else if (Camera.main != null)
            {
                var ct = Camera.main.transform;
                palmAnchorWS = ct.position + ct.forward * 0.72f - ct.up * 0.16f;
                _lastPalmAnchorPos = palmAnchorWS;
                _hasLastPalmAnchor = true;
            }
            else
            {
                palmAnchorWS = new Vector3(0f, 1.1f, -0.8f);
                _lastPalmAnchorPos = palmAnchorWS;
                _hasLastPalmAnchor = true;
            }

            _lastPalmOutput = _palmTransition.Update(wantPalmNow, dt, currentActorPose, palmTargetH);
            interactionController?.SyncExternalPalmState(_palmTransition.IsPalmModeEngaged);
            if (actorRenderer != null)
            {
                if (_lastPalmOutput.RelocateToPalmNow)
                {
                    // Actor is 100% invisible inside EnteringGap -> snap cleanly onto palm with zero mid-air flight
                    actorRenderer.targetHeightMeters = _lastPalmOutput.TargetHeightMeters;
                    actorRenderer.transform.position = palmAnchorWS + Vector3.up * _lastPalmOutput.PalmVerticalSettleOffsetMeters;
                    Vector3 toEye = eyePos - actorRenderer.transform.position;
                    toEye.y = 0f;
                    if (toEye.sqrMagnitude > 1e-4f)
                        actorRenderer.transform.rotation = Quaternion.LookRotation(-toEye.normalized, Vector3.up);
                }
                else if (_lastPalmOutput.RestoreToStageNow)
                {
                    // Actor is 100% invisible inside ExitingGap -> restore exact saved stage pose cleanly
                    var saved = _lastPalmOutput.SavedStagePose;
                    actorRenderer.targetHeightMeters = saved.TargetHeightMeters;
                    actorRenderer.transform.position = new Vector3(saved.Position.X, saved.Position.Y, saved.Position.Z);
                    actorRenderer.transform.rotation = new Quaternion(saved.Rotation.X, saved.Rotation.Y, saved.Rotation.Z, saved.Rotation.W);
                }
                else if (_lastPalmOutput.IsAtPalm)
                {
                    actorRenderer.targetHeightMeters = _lastPalmOutput.TargetHeightMeters;
                    Vector3 desiredPalmPos = palmAnchorWS + Vector3.up * _lastPalmOutput.PalmVerticalSettleOffsetMeters;
                    if (!_lastPalmOutput.IsVisible)
                    {
                        actorRenderer.transform.position = desiredPalmPos;
                    }
                    else
                    {
                        actorRenderer.transform.position = Vector3.Lerp(actorRenderer.transform.position, desiredPalmPos, 1f - Mathf.Exp(-dt / 0.045f));
                    }
                    Vector3 toEye = eyePos - actorRenderer.transform.position;
                    toEye.y = 0f;
                    if (toEye.sqrMagnitude > 1e-4f)
                        actorRenderer.transform.rotation = Quaternion.LookRotation(-toEye.normalized, Vector3.up);
                }
            }

            Vector3 haloPos = _lastPalmOutput.ArrivalHaloAtPalm
                ? palmAnchorWS
                : new Vector3(_lastPalmOutput.SavedStagePose.Position.X, _lastPalmOutput.SavedStagePose.Position.Y, _lastPalmOutput.SavedStagePose.Position.Z);
            interactionController?.UpdatePalmArrivalHalo(
                _lastPalmOutput.ShowArrivalHalo,
                haloPos,
                _lastPalmOutput.ArrivalHaloProgress,
                _lastPalmOutput.ArrivalHaloAtPalm,
                (float)_playbackClock);
            audioController?.SetPalmAcousticMode(_lastPalmOutput.AcousticPalmMode);

            // Advance Wave 2 three-phase frame-synced bottom-to-top dual-actor scan state machine
            ActorSwapStepResult swapStep = _actorSwap.Update(dt);
            if (swapStep.EnterDualScan)
            {
                if (_transitionActorRenderer != null && _transitionActorRenderer.HasData)
                {
                    _transitionActorRenderer.fxMode = 15;
                    _transitionActorRenderer.fxProgress = 0f;
                    _transitionActorRenderer.gameObject.SetActive(true);
                }
            }
            if (swapStep.PromoteIncoming)
            {
                PromoteIncomingActorToPrimary();
            }
            if (swapStep.CompletedSwap)
            {
                if (_gsseqStreamer != null && _gsseqStreamer.Manifest != null)
                {
                    _actorAnimClockSec = ActorSwapStateMachine.ComputeResumeClipTimeSec(swapStep.ResumedFrameIndex, _gsseqStreamer.Manifest.Fps);
                    _lastUploadedGsseqFrame = swapStep.ResumedFrameIndex;
                }
                _playing = true;
                Debug.Log($"[Lumina.Swap] PostHold complete -> seamlessly resuming '{ActiveActorId}' from frame {swapStep.ResumedFrameIndex}");
            }

            double clipTime = _playbackClock;
            CueSample cue = default;
            if (_line != null)
            {
                if (!_line.Continuous && _playbackClock >= _line.Duration)
                {
                    _playbackClock %= Math.Max(1.0, _line.Duration);
                    spectacleController?.ResetShow(_blueprint);
                    propManager?.ResetPropsToHome();
                }

                double? clipLengthOpt = _gsseqStreamer != null && _gsseqStreamer.Manifest.Frames.Length > 0
                    ? _gsseqStreamer.Manifest.Frames.Length / Math.Max(1.0, (double)_gsseqStreamer.Manifest.Fps)
                    : (_ftcSequence != null && _ftcSequence.TotalDurationSec > 0.05f ? (double?)_ftcSequence.TotalDurationSec : null);

                cue = ShowBlueprintEvaluator.SampleCue(_line, _playbackClock, clipLengthOpt);
                clipTime = cue.ActorClipTime;

                bool canAdvanceActorAnim = _playing && !_standby && !_actorSwap.IsSwapping
                    && !cue.Hold && _playbackClock >= _line.AwakenAtSec;
                if (canAdvanceActorAnim)
                {
                    _actorAnimClockSec += dt;
                    if (clipLengthOpt.HasValue && clipLengthOpt.Value > 0.05)
                        _actorAnimClockSec %= clipLengthOpt.Value;
                }

                if (actorRenderer != null)
                {
                    if (_actorSwap.Phase == ActorSwapPhase.DualScan)
                    {
                        float p = Mathf.Clamp01(_actorSwap.ScanProgress);
                        actorRenderer.fxMode = 14; // Outgoing disappears bottom-to-top (keeps normY >= scanY)
                        actorRenderer.fxProgress = p;
                        actorRenderer.revealProgress = 1f;
                        actorRenderer.globalOpacity = _lastOpening.ActorOpacity;
                        if (_transitionActorRenderer != null && _transitionActorRenderer.gameObject.activeSelf)
                        {
                            _transitionActorRenderer.fxMode = 15; // Incoming appears bottom-to-top (keeps normY <= scanY)
                            _transitionActorRenderer.fxProgress = p;
                            _transitionActorRenderer.fxClock = (float)_playbackClock;
                            _transitionActorRenderer.revealProgress = 1f;
                            _transitionActorRenderer.globalOpacity = _lastOpening.ActorOpacity;
                        }
                    }
                    else if (_actorSwap.IsSwapping)
                    {
                        // PreHold or PostHold: hold current actor cleanly frozen at locked frame N with no clip
                        actorRenderer.fxMode = 0;
                        actorRenderer.fxProgress = 1f;
                        actorRenderer.revealProgress = 1f;
                        actorRenderer.globalOpacity = _lastOpening.ActorOpacity;
                    }
                    else if (interactionController != null && interactionController.ManualFxOverrideMode != 0)
                    {
                        actorRenderer.fxMode = interactionController.ManualFxOverrideMode;
                        actorRenderer.fxProgress = Mathf.Clamp01(interactionController.ManualFxProgress);
                        actorRenderer.revealProgress = 1f;
                        actorRenderer.globalOpacity = _lastOpening.ActorOpacity;
                    }
                    else
                    {
                        actorRenderer.revealProgress = 1f;
                        actorRenderer.globalOpacity = _lastOpening.ActorOpacity;
                        actorRenderer.fxMode = cue.ActorFx switch
                        {
                            "gather" => 12,
                            "statue" => 9,
                            "awaken" => 10,
                            "dissolve" => 13,
                            _ => 0
                        };
                        actorRenderer.fxProgress = (float)cue.FxProgress;
                    }
                }
            }
            else if (actorRenderer != null)
            {
                if (_playing && !_standby && !_actorSwap.IsSwapping)
                    _actorAnimClockSec += dt;

                if (_actorSwap.Phase == ActorSwapPhase.DualScan)
                {
                    float p = Mathf.Clamp01(_actorSwap.ScanProgress);
                    actorRenderer.fxMode = 14;
                    actorRenderer.fxProgress = p;
                    if (_transitionActorRenderer != null && _transitionActorRenderer.gameObject.activeSelf)
                    {
                        _transitionActorRenderer.fxMode = 15;
                        _transitionActorRenderer.fxProgress = p;
                        _transitionActorRenderer.fxClock = (float)_playbackClock;
                    }
                }
                else if (_actorSwap.IsSwapping)
                {
                    actorRenderer.fxMode = 0;
                    actorRenderer.fxProgress = 1f;
                }
                else if (interactionController != null)
                {
                    actorRenderer.fxMode = interactionController.ManualFxOverrideMode;
                    actorRenderer.fxProgress = Mathf.Clamp01(interactionController.ManualFxProgress);
                }
            }

            // Apply Palm Dancer Vanish -> Invisible Gap -> Materialize shader effect (never overrides active DualScan)
            if (actorRenderer != null && _lastPalmOutput.IsTransitioning && _actorSwap.Phase != ActorSwapPhase.DualScan)
            {
                actorRenderer.fxMode = _lastPalmOutput.ShaderFxMode;
                actorRenderer.fxProgress = _lastPalmOutput.ShaderFxProgress;
                actorRenderer.revealProgress = 1f;
                actorRenderer.globalOpacity = _lastOpening.ActorOpacity * _lastPalmOutput.OpacityMultiplier;
            }

            // Update 3DGS props AppearSec/DissolveSec time windows (fade-in/out, scrub/loop consistency, auto-drop)
            propManager?.UpdateAtTime(_line, _playbackClock, _standby);

            // Evaluate actionCues[] & stage-specific couplings (tideAt / alignmentAt)
            ActionCouplingState coupling = ActionCuesEvaluator.Evaluate(_line, _blueprint?.ActionCues, _playbackClock, clipTime);

            // Hide stage geometry & transparent lanterns cleanly while inside deep-space wormhole prologue
            bool showStageNow = _inVrMode && (_standby || _lastOpening.StageReveal > 0.01f);
            stageManager?.SetStageAndDressingVisible(showStageNow);

            // Keep authentic captured 4DGS shading on natural daylight/grotto/Stage 4A venues (NO fake spinning neon rim!)
            if (actorRenderer != null)
            {
                string sid = _blueprint?.StageId ?? "";
                bool isNaturalVenue = Stage4StageRegistry.IsNaturalVenueStage(sid);
                actorRenderer.stageLight = isNaturalVenue ? 0f : 0.22f;
                if (_transitionActorRenderer != null)
                {
                    _transitionActorRenderer.stageLight = actorRenderer.stageLight;
                    _transitionActorRenderer.stageClock = actorRenderer.stageClock;
                    _transitionActorRenderer.stagePulse = actorRenderer.stagePulse;
                    _transitionActorRenderer.stageTint = actorRenderer.stageTint;
                    _transitionActorRenderer.stageGold = actorRenderer.stageGold;
                }
            }

            // Update Stage Atmosphere, Widgets, Restored Quality-Gated NativeStageAtmosphere & Show Spectacle VFX
            spectacleController?.UpdateSpectacle(_blueprint, _line, cue, _playbackClock, dt, _lastOpening, coupling);

            // Wave 4.5 + VFX Polish: Smoothly fade stage shadow out during EnteringVanish and skip pass (0.00ms/0B) during EnteringGap..PalmActive
            StageAudienceSeatSpec activeSeat = StageActorCasting.ResolveAudienceSeat(_blueprint?.StageId);
            float groundY = (stageContainer != null ? stageContainer.position.y : 0f) + activeSeat.GroundY;
            float currentActorH = actorRenderer != null ? actorRenderer.targetHeightMeters : _stageActorReferenceHeight;
            float actorOpacityNow = actorRenderer != null ? actorRenderer.globalOpacity : 0f;
            bool inLiveStageShadow = !_inCinemaLobby && (!_lastOpening.HasPrologue || _lastOpening.StageReveal > 0.05f);
            bool palmBlocksStageShadow = _lastPalmOutput.Phase != PalmDancerPhase.StageIdle
                                         && _lastPalmOutput.Phase != PalmDancerPhase.ExitingAppear;
            float targetShadowWeight = inLiveStageShadow
                ? StageFusionLightingRigRegistry.ComputeTargetStageShadowWeight(
                    currentActorH, _stageActorReferenceHeight, actorP.y, groundY, palmBlocksStageShadow, actorOpacityNow)
                : 0f;
            _stageShadowWeight = inLiveStageShadow
                ? StageFusionLightingRigRegistry.StepPalmLinkedStageShadowWeight(
                    _stageShadowWeight, targetShadowWeight, _lastPalmOutput.Phase, _lastPalmOutput.PhaseProgress, dt)
                : StageFusionLightingRigRegistry.StepStageShadowWeight(_stageShadowWeight, 0f, dt);

            bool isMobileOrXr = Application.isMobilePlatform || UnityEngine.XR.XRSettings.isDeviceActive;
            bool mrMode = !_inVrMode;
            LuminaActorShadowFeature.ConfigureRuntime(
                _blueprint?.StageId ?? "",
                mrMode,
                _qualitySettings,
                isMobileOrXr,
                inTheatreActive: inLiveStageShadow,
                actorAnchorWS: actorP,
                groundY: groundY,
                actorHeightMeters: _stageActorReferenceHeight,
                stageShadowWeight: _stageShadowWeight);

            stageManager?.UpdateShadowCatcher(
                inTheatreActive: inLiveStageShadow,
                shadowEnabled: LuminaActorShadowFeature.ActiveProfile.IsEnabled,
                stageShadowWeight: _stageShadowWeight,
                lightingGain: _lastOpening.LightingGain,
                actorPosUnity: actorP,
                rig: LuminaActorShadowFeature.ActiveRig);

            stageManager?.UpdateAtmosphereAtTime(
                _blueprint, _playbackClock,
                spectacleController != null ? spectacleController.TwilightSkyAlpha : 0f,
                _lastOpening.LightingGain,
                actorRenderer != null ? actorRenderer.stagePulse : 0f,
                coupling.TideRingPulse,
                actorP);
            bool showAtmo = stageAtmosphereEnabled && _inVrMode && !_standby && !_lastOpening.HasPrologue && _lastOpening.StageReveal > 0.25f;
            nativeAtmosphere?.ConfigureForStage(_blueprint?.StageId ?? "celestial-pavilion");
            nativeAtmosphere?.UpdateAtmosphere(
                showAtmo,
                _playbackClock,
                _lastOpening.LightingGain,
                actorRenderer != null ? actorRenderer.stagePulse : 0f,
                leftHand,
                rightHand,
                _reducedMotion);
            audioController?.SyncToClock(_playbackClock, _playing && !_standby);

            // Advance FTC1 or GSSEQ actor playback
            if (_ftcSequence != null && actorRenderer != null)
            {
                double loopTime = _ftcSequence.TotalDurationSec > 0f
                    ? clipTime % _ftcSequence.TotalDurationSec
                    : 0.0;

                int segIdx = 0;
                for (int i = 0; i < _ftcSequence.Segments.Length; i++)
                {
                    var seg = _ftcSequence.Segments[i];
                    if (loopTime >= seg.StartSec && loopTime < seg.StartSec + seg.DurationSec)
                    {
                        segIdx = i;
                        break;
                    }
                    segIdx = i;
                }

                if (segIdx != _activeFtcSegment && _ftcDecodedSegments[segIdx] != null)
                {
                    _activeFtcSegment = segIdx;
                    actorRenderer.UploadFrame(_ftcDecodedSegments[segIdx], _ftcCalibration);
                }

                var activeSeg = _ftcSequence.Segments[Math.Max(0, _activeFtcSegment)];
                actorRenderer.ftcPlaybackTime = (float)(loopTime - activeSeg.StartSec);
            }
            else if (_gsseqStreamer != null && actorRenderer != null && !_actorSwap.IsSwapping)
            {
                int frameCount = _gsseqStreamer.Manifest.Frames.Length;
                int targetFrame = frameCount > 0
                    ? (int)Math.Floor(Math.Max(0.0, _actorAnimClockSec) * _gsseqStreamer.Manifest.Fps) % frameCount
                    : 0;
                _gsseqStreamer.SchedulePrefetch(targetFrame);
                if (targetFrame != _lastUploadedGsseqFrame &&
                    _gsseqStreamer.TryGetBestAvailableFrame(targetFrame, _lastUploadedGsseqFrame, out int actualFrame, out var decoded))
                {
                    actorRenderer.UploadFrame(decoded, _gsseqStreamer.Calibration);
                    _lastUploadedGsseqFrame = actualFrame;
                }
            }

            if (Time.unscaledTime >= _nextActorLogTime)
            {
                _nextActorLogTime = Time.unscaledTime + 4.0f;
                if (_gsseqStreamer != null)
                {
                    int fc = _gsseqStreamer.Manifest.Frames.Length;
                    int tf = fc > 0 ? (int)Math.Floor(Math.Max(0.0, clipTime) * _gsseqStreamer.Manifest.Fps) % fc : 0;
                    Debug.Log($"[Lumina.Actor] show={_blueprint?.Id} standby={_standby} playing={_playing} clock={_playbackClock:F2}s clip={clipTime:F2}s target={tf}/{fc} uploaded={_lastUploadedGsseqFrame} cached={_gsseqStreamer.CachedFrameCount} inflight={_gsseqStreamer.InFlightCount}");
                }
                else if (_ftcSequence != null && actorRenderer != null)
                {
                    Debug.Log($"[Lumina.Actor] show={_blueprint?.Id} standby={_standby} playing={_playing} clock={_playbackClock:F2}s clip={clipTime:F2}s ftcSeg={_activeFtcSegment}/{_ftcSequence.Segments.Length} ftcTime={actorRenderer.ftcPlaybackTime:F2}s");
                }
            }

            if (worldHud != null && showDebugHud && !_inCinemaLobby)
            {
                int splats = actorRenderer != null ? actorRenderer.SplatCount : 0;
                string rec = benchRecorder != null && benchRecorder.IsRecording ? " [REC]" : "";
                string timing = benchRecorder != null
                    ? $"CPU {benchRecorder.LastCpuMs:F2}ms | GPU {benchRecorder.LastGpuMs:F2}ms"
                    : "";
                string xray = interactionController != null ? interactionController.ActiveXrayLabel : "Off";
                string palm = interactionController != null && interactionController.PalmModeActive ? "Palm" : "Stage";
                string header = LuminaBuildInfo.FormatDebugHeader(_buildInfo, _assetStore?.Manifest);
                string showTitle = _blueprint != null && !string.IsNullOrWhiteSpace(_blueprint.Title) ? _blueprint.Title : "LUMINA";
                string actorLine = ActiveActorSourceSummary;
                worldHud.SetText(
                    $"{header}{rec}\n" +
                    $"Show: {showTitle} | {actorLine}\n" +
                    $"FPS: {_smoothedFps:F1} | Splats: {splats:N0} | {timing}\n" +
                    $"X-Ray: {xray} | Scale: {palm} | Props: {(propManager != null ? propManager.ActivePropCount : 0)} | F3/影院可关");
            }
        }

        private void OnGUI()
        {
            if (!showLegacyOnGui) return;
            GUILayout.BeginArea(new Rect(14, 14, 540, 320), GUI.skin.box);
            GUILayout.Label("<b>Lumina Native Player (Unity 6 + Stages + VFX + Interactions)</b>");
            GUILayout.Label($"Status: {_statusText}");
            int splats = actorRenderer != null ? actorRenderer.SplatCount : 0;
            int sh = actorRenderer != null ? actorRenderer.ShCoeffs : 0;
            string timing = benchRecorder != null
                ? $" | CPU {benchRecorder.LastCpuMs:F2}ms GPU {benchRecorder.LastGpuMs:F2}ms"
                : "";
            GUILayout.Label($"FPS: {_smoothedFps:F1}{timing} | Splats: {splats:N0} | SH: {sh} | t={_playbackClock:F2}s");
            if (xrBootstrap != null) GUILayout.Label($"XR: {xrBootstrap.StatusSummary}");

            GUILayout.BeginHorizontal();
            lanServerUrl = GUILayout.TextField(lanServerUrl, GUILayout.Width(340));
            if (GUILayout.Button("Connect LAN", GUILayout.Width(110)))
            {
                _lanClient.SetBaseUrl(lanServerUrl);
                _ = LoadInitialContentAsync();
            }
            GUILayout.EndHorizontal();

            GUILayout.BeginHorizontal();
            if (GUILayout.Button(_playing ? "Pause (Space)" : "Play (Space)")) _playing = !_playing;
            if (GUILayout.Button("Restart (R)")) { _playbackClock = 0.0; spectacleController?.ResetShow(_blueprint); }
            if (GUILayout.Button("Next Show/Stage (N)"))
            {
                if (_availableShows.Count > 0)
                {
                    _currentShowIdx = (_currentShowIdx + 1) % _availableShows.Count;
                    _ = LoadRemoteShowAsync(_availableShows[_currentShowIdx].Id);
                }
                else
                {
                    _stageCycleIdx = (_stageCycleIdx + 1) % BuiltinStages.Length;
                    _ = SwitchStageOnlyAsync(BuiltinStages[_stageCycleIdx]);
                }
            }
            if (benchRecorder != null && GUILayout.Button(benchRecorder.IsRecording ? "Stop Bench (B)" : "Rec Bench (B)"))
                benchRecorder.ToggleRecording(_blueprint?.Id ?? "local");
            GUILayout.EndHorizontal();

            // Interactive FX & Mode bar
            GUILayout.BeginHorizontal();
            if (interactionController != null)
            {
                if (GUILayout.Button($"X-Ray (X): {interactionController.ActiveXrayLabel}"))
                    interactionController.CycleXrayMode();
                if (GUILayout.Button($"Scale (P): {(interactionController.PalmModeActive ? "Palm" : "Stage")}"))
                    interactionController.TogglePalmMode();
                if (GUILayout.Button($"FX (E): {interactionController.ActiveFxOverrideLabel}"))
                    interactionController.CycleActorFxPreview();
            }
            GUILayout.EndHorizontal();

            GUILayout.BeginHorizontal();
            if (propManager != null && GUILayout.Button($"3DGS Props Table (G): {(propManager.ShowcaseTableActive ? "ON" : "OFF")}"))
                _ = propManager.ToggleShowcaseTableAsync(_lanClient, _localRepoRoot, _cts.Token, _assetStore);
            if (spectacleController != null && GUILayout.Button("Wave Ripple"))
                spectacleController.TriggerWaveRipple(actorRenderer != null ? actorRenderer.transform.position : Vector3.zero);
            if (xrBootstrap != null && GUILayout.Button($"FFR:{xrBootstrap.foveationLevel:F2}"))
                xrBootstrap.CycleFoveationLevel();
            if (GUILayout.Button($"WaterRefl:{(waterReflectionEnabled ? "ON" : "OFF")}"))
                ToggleWaterReflection();
            if (GUILayout.Button($"Fusion:{(actorFusionEnabled ? "ON" : "OFF")}"))
                ToggleActorFusion();
            GUILayout.EndHorizontal();

            if (_availableSequences.Count > 0)
            {
                GUILayout.BeginHorizontal();
                GUILayout.Label("Seq:", GUILayout.Width(36));
                for (int i = 0; i < Math.Min(4, _availableSequences.Count); i++)
                {
                    var seq = _availableSequences[i];
                    if (GUILayout.Button(seq.Id))
                    {
                        audioController?.StopAndClear();
                        _ = LoadRemoteSequenceAsync(seq.Id, seq.Codec == "sog-quantized", "LAN GSSEQ");
                    }
                }
                GUILayout.EndHorizontal();
            }
            GUILayout.EndArea();
        }

        private void ApplyDesktopDefaultWindowOnStart()
        {
#if (UNITY_STANDALONE_WIN || UNITY_STANDALONE_OSX || UNITY_STANDALONE_LINUX) && !UNITY_EDITOR
            if (UnityEngine.XR.XRSettings.isDeviceActive) return;
            string[] args = Environment.GetCommandLineArgs();
            if (DesktopWindowPolicy.HasExplicitScreenArgs(args))
            {
                _savedWindowWidth = Screen.width;
                _savedWindowHeight = Screen.height;
                Debug.Log($"[Lumina.Window] Respecting explicit CLI screen args ({Screen.width}x{Screen.height}, mode={Screen.fullScreenMode}).");
                return;
            }
            int dispW = Display.main != null ? Display.main.systemWidth : 1920;
            int dispH = Display.main != null ? Display.main.systemHeight : 1080;
            WindowSizePx target = DesktopWindowPolicy.ComputeDefaultWindowSize(dispW, dispH);
            _savedWindowWidth = target.Width;
            _savedWindowHeight = target.Height;
            Screen.SetResolution(target.Width, target.Height, FullScreenMode.Windowed);
            Debug.Log($"[Lumina.Window] Initialized desktop preview window {target.Width}x{target.Height} (display={dispW}x{dispH}, resizable=true).");
#endif
        }

        public void ToggleDesktopFullscreen()
        {
#if (UNITY_STANDALONE_WIN || UNITY_STANDALONE_OSX || UNITY_STANDALONE_LINUX) && !UNITY_EDITOR
            if (UnityEngine.XR.XRSettings.isDeviceActive) return;
            int dispW = Display.main != null ? Display.main.systemWidth : Screen.currentResolution.width;
            int dispH = Display.main != null ? Display.main.systemHeight : Screen.currentResolution.height;
            DesktopFullscreenTransition tr = DesktopWindowPolicy.ComputeToggleFullscreen(
                currentlyFullscreen: Screen.fullScreenMode != FullScreenMode.Windowed,
                currentWidth: Screen.width,
                currentHeight: Screen.height,
                savedWindowWidth: _savedWindowWidth,
                savedWindowHeight: _savedWindowHeight,
                displayWidth: dispW,
                displayHeight: dispH);
            _savedWindowWidth = tr.SavedWindowWidth;
            _savedWindowHeight = tr.SavedWindowHeight;
            Screen.SetResolution(
                tr.TargetWidth,
                tr.TargetHeight,
                tr.TargetFullscreen ? FullScreenMode.FullScreenWindow : FullScreenMode.Windowed);
            Debug.Log($"[Lumina.Window] Toggled fullscreen -> {(tr.TargetFullscreen ? "FullScreenWindow" : "Windowed")} ({tr.TargetWidth}x{tr.TargetHeight})");
#endif
        }

        private static string GetCommandLineArg(string name)
        {
            string[] args = Environment.GetCommandLineArgs();
            for (int i = 0; i < args.Length - 1; i++)
            {
                if (string.Equals(args[i], name, StringComparison.OrdinalIgnoreCase))
                    return args[i + 1];
            }
            return null;
        }

        private static bool HasCommandLineFlag(string name)
        {
            string[] args = Environment.GetCommandLineArgs();
            for (int i = 0; i < args.Length; i++)
            {
                if (string.Equals(args[i], name, StringComparison.OrdinalIgnoreCase))
                    return true;
            }
            return false;
        }

        private IEnumerator RunVisualSelfTestCoroutine(string outDir)
        {
            Directory.CreateDirectory(outDir);
            Debug.Log($"[Lumina.VisualTest] Starting Batch 2 All-6-Stages visual sweep -> {outDir}");

            Task initTask = LoadInitialContentAsync();
            float deadline = Time.realtimeSinceStartup + 15f;
            while (!initTask.IsCompleted && Time.realtimeSinceStartup < deadline)
                yield return null;
            yield return new WaitForSecondsRealtime(0.8f);

            // Capture Cinema Lobby + Interaction Guide overlay to verify crisp layout & zero magenta
            interactionGuide?.SetOpen(true);
            yield return new WaitForSecondsRealtime(0.25f);
            yield return CaptureVisualFrame(Path.Combine(outDir, "00_cinema_lobby_guide.png"));
            interactionGuide?.SetOpen(false);

            // 0. Capture full 1:1 Antigravity Opening: Peak 56m/s Wormhole Wave + Sunlit Rocky Cavern Arrival + FTC1 motion check
            Task tWormhole = EnterTheatreShowAsync("opening-antigravity", autoStart: true);
            while (!tWormhole.IsCompleted) yield return null;
            yield return new WaitForSecondsRealtime(1.6f);
            _playbackClock = 4.15;
            yield return new WaitForSecondsRealtime(0.25f);
            yield return CaptureVisualFrame(Path.Combine(outDir, "00a_wormhole_peak.png"));
            _playbackClock = 11.40;
            yield return new WaitForSecondsRealtime(0.25f);
            yield return CaptureVisualFrame(Path.Combine(outDir, "00b_sunlit_grotto_crystals.png"));
            _playbackClock = 13.60;
            yield return new WaitForSecondsRealtime(0.25f);
            yield return CaptureVisualFrame(Path.Combine(outDir, "00c_sunlit_grotto_title.png"));
            _playbackClock = 19.50;
            yield return new WaitForSecondsRealtime(0.20f);
            float ftcT0 = actorRenderer != null ? actorRenderer.ftcPlaybackTime : -1f;
            yield return new WaitForSecondsRealtime(1.05f);
            float ftcT1 = actorRenderer != null ? actorRenderer.ftcPlaybackTime : -1f;
            Debug.Log($"[Lumina.VisualTest] FTC1 motion check (opening-antigravity): ftcTime {ftcT0:F2}s -> {ftcT1:F2}s (delta={ftcT1 - ftcT0:F2}s)");

            string[] stages =
            {
                "prism-nova",
                "cyber-observatory",
                "dunhuang-grotto",
                "snowfield-sunrise",
                "steppe-horizon",
                "neon-arena"
            };

            for (int i = 0; i < stages.Length; i++)
            {
                string sid = stages[i];
                Task tLoad = EnterTheatreShowAsync(sid, autoStart: true);
                while (!tLoad.IsCompleted) yield return null;
                yield return new WaitForSecondsRealtime(2.0f);
                // Jump cleanly past any 18s/20s/24s opening wormhole prologue into the live stage
                _playbackClock = Math.Max(10.5, (_line?.AwakenAtSec ?? 6.0) + 2.0);
                yield return new WaitForSecondsRealtime(0.25f);
                int fStart = _lastUploadedGsseqFrame;
                yield return CaptureVisualFrame(Path.Combine(outDir, $"{i + 1:D2}_{sid}.png"));
                if (sid == "snowfield-sunrise")
                {
                    yield return new WaitForSecondsRealtime(1.10f);
                    int fEnd = _lastUploadedGsseqFrame;
                    Debug.Log($"[Lumina.VisualTest] GSSEQ motion check (snowfield-sunrise latin-solo-120k): uploadedFrame {fStart} -> {fEnd} (delta={fEnd - fStart}, cached={_gsseqStreamer?.CachedFrameCount ?? 0})");
                    yield return CaptureVisualFrame(Path.Combine(outDir, $"{i + 1:D2}_{sid}_t1.png"));
                }
            }

            Debug.Log("[Lumina.VisualTest] COMPLETE (Cinema+Guide, Antigravity Wormhole+Grotto, 6 Stages + Motion Check saved).");
            yield return new WaitForSecondsRealtime(0.4f);
            Application.Quit(0);
        }

        private IEnumerator RunSpatialEnvVisualTestCoroutine(string outDir)
        {
            Directory.CreateDirectory(outDir);
            Debug.Log($"[Lumina.VisualTest] Starting 6 Hero SpatialSystemEnv Unity verification sweep -> {outDir}");

            Task initTask = LoadInitialContentAsync();
            float deadline = Time.realtimeSinceStartup + 15f;
            while (!initTask.IsCompleted && Time.realtimeSinceStartup < deadline)
                yield return null;
            yield return new WaitForSecondsRealtime(1.0f);
            yield return CaptureVisualFrame(Path.Combine(outDir, "00_cinema_lobby.png"));

            string[] heroes = SpatialEnvStageRegistry.HeroStageIds;
            for (int i = 0; i < heroes.Length; i++)
            {
                string sid = heroes[i];
                Task tLoad = EnterTheatreShowAsync(sid, autoStart: true);
                float tDead = Time.realtimeSinceStartup + 30f;
                while (!tLoad.IsCompleted && Time.realtimeSinceStartup < tDead) yield return null;
                yield return new WaitForSecondsRealtime(2.5f);
                _playbackClock = Math.Max(8.0, (_line?.AwakenAtSec ?? 6.0) + 2.0);
                yield return new WaitForSecondsRealtime(0.35f);
                yield return CaptureVisualFrame(Path.Combine(outDir, $"{i + 1:D2}_{sid}.png"));
            }

            Debug.Log("[Lumina.VisualTest] SpatialSystemEnv 6-Hero Sweep COMPLETE.");
            yield return new WaitForSecondsRealtime(0.3f);
            Application.Quit(0);
        }

        private static IEnumerator CaptureVisualFrame(string path)
        {
            yield return null;
            yield return null;
            yield return new WaitForEndOfFrame();
            int w = Screen.width;
            int h = Screen.height;
            var tex = new Texture2D(w, h, TextureFormat.RGB24, false);
            tex.ReadPixels(new Rect(0, 0, w, h), 0, 0);
            tex.Apply(false, false);

            // Count Unity InternalErrorShader magenta pixels (#FF00FF) as an automated sanity metric
            Color32[] px = tex.GetPixels32();
            int magenta = 0;
            for (int i = 0; i < px.Length; i++)
            {
                if (px[i].r > 240 && px[i].g < 15 && px[i].b > 240) magenta++;
            }
            float magPct = px.Length > 0 ? (100f * magenta / px.Length) : 0f;

            byte[] png = tex.EncodeToPNG();
            Destroy(tex);
            File.WriteAllBytes(path, png);
            Debug.Log($"[Lumina.VisualTest] Captured {Path.GetFileName(path)} ({w}x{h}, {png.Length / 1024} KiB, magenta={magPct:F2}%)");
            yield return null;
        }

        private static string FindLocalRepoRoot()
        {
            string dir = Directory.GetCurrentDirectory();
            for (int depth = 0; depth < 6 && dir != null; depth++)
            {
                if (File.Exists(Path.Combine(dir, "ar", "content", "catalog.json")) ||
                    File.Exists(Path.Combine(dir, "ar", "content", "id01", "model.ftc")))
                    return dir;
                dir = Directory.GetParent(dir)?.FullName;
            }
            return null;
        }
    }
}

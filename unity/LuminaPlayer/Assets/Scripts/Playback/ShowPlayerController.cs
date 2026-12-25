using System;
using System.Collections;
using System.Collections.Generic;
using System.IO;
using System.Threading;
using System.Threading.Tasks;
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
        public PicoOpenXrBootstrap xrBootstrap;
        public ShowAudioController audioController;
        public LuminaBenchRecorder benchRecorder;
        public WorldSpaceHud worldHud;

        [Header("Connection & Startup")]
        public string lanServerUrl = "http://127.0.0.1:8765";
        public bool autoLoadOnStart = true;
        public bool showDebugHud = true;

        private LuminaLanClient _lanClient;
        private readonly XrInputAdapter _input = new XrInputAdapter();
        private readonly List<RemoteShowSummary> _availableShows = new List<RemoteShowSummary>();
        private readonly List<RemoteSequenceSummary> _availableSequences = new List<RemoteSequenceSummary>();
        private int _currentShowIdx = -1;
        private string _localRepoRoot;

        private ShowBlueprintModel _blueprint;
        private PresentationLine _line;
        private FtcSequenceInfo _ftcSequence;
        private byte[] _ftcBytes;
        private ActorCalibration _ftcCalibration;
        private int _activeFtcSegment = -1;
        private readonly DecodedGaussianFrame[] _ftcDecodedSegments = new DecodedGaussianFrame[64];
        private SequenceStreamer _gsseqStreamer;
        private int _lastUploadedGsseqFrame = -1;

        private bool _playing = true;
        private double _playbackClock;
        private string _statusText = "Initializing...";
        private float _smoothedFps = 90f;
        private readonly CancellationTokenSource _cts = new CancellationTokenSource();

        private static readonly string[] BuiltinStages = {
            "celestial-pavilion", "prism-nova", "abyssal-aurora", "cyber-observatory",
            "neon-arena", "dunhuang-grotto", "snowfield-sunrise", "steppe-horizon", "snow-sunrise-16k"
        };
        private int _stageCycleIdx;

        private void Start()
        {
            _localRepoRoot = FindLocalRepoRoot();
            _lanClient = new LuminaLanClient(lanServerUrl);

            string visualOutDir = GetCommandLineArg("-lumina-visual-test");
            if (!string.IsNullOrEmpty(visualOutDir))
            {
                StartCoroutine(RunVisualSelfTestCoroutine(visualOutDir));
                return;
            }

            if (autoLoadOnStart)
            {
                _ = LoadInitialContentAsync();
            }
        }

        private void OnDestroy()
        {
            _cts.Cancel();
            _cts.Dispose();
            ClearCurrentMedia();
            _lanClient?.Dispose();
        }

        private async Task LoadInitialContentAsync()
        {
            // 1. Drop-in local .gsseq on headset persistentDataPath
            string localGsseq = Path.Combine(Application.persistentDataPath, "actor.gsseq");
            if (File.Exists(localGsseq))
            {
                await LoadLocalGsseqAsync(localGsseq);
                return;
            }

            // 2. Live LAN server (serve.py :8765 / :8443) for default ShowBlueprint v2
            try
            {
                _statusText = $"Connecting to {lanServerUrl}...";
                var (defId, shows) = await _lanClient.ListShowsAsync(_cts.Token);
                _availableShows.Clear();
                _availableShows.AddRange(shows);
                try
                {
                    var seqs = await _lanClient.ListLocalSequencesAsync(_cts.Token);
                    _availableSequences.Clear();
                    _availableSequences.AddRange(seqs);
                }
                catch { /* local-media optional */ }

                _currentShowIdx = _availableShows.FindIndex(s => s.Id == defId);
                await LoadRemoteShowAsync(defId);
                return;
            }
            catch (Exception ex)
            {
                Debug.LogWarning($"[Lumina] LAN server unavailable ({ex.Message}); trying local repo fallback.");
            }

            // 3. Desktop/Editor fallback: read directly from sibling ar/content/
            if (!string.IsNullOrEmpty(_localRepoRoot))
            {
                string showPath = Path.Combine(_localRepoRoot, "ar", "content", "stages", "celestial-pavilion", "show.json");
                if (File.Exists(showPath))
                {
                    _blueprint = ShowBlueprintEvaluator.ParseBlueprintJson(File.ReadAllText(showPath));
                    _line = ShowBlueprintEvaluator.BuildPresentationLine(_blueprint);
                    spectacleController?.ResetShow(_blueprint);
                    if (stageManager != null) _ = stageManager.LoadStageAsync(_blueprint, null, _localRepoRoot, _cts.Token);
                }

                string repoFtc = Path.Combine(_localRepoRoot, "ar", "content", "id01", "model.ftc");
                string repoCfg = Path.Combine(_localRepoRoot, "ar", "content", "id01", "config.json");
                if (File.Exists(repoFtc))
                {
                    await LoadLocalFtcAsync(repoFtc, repoCfg);
                    return;
                }
            }

            _statusText = "No local asset or LAN server found. Enter serve.py URL in HUD.";
        }

        public async Task LoadRemoteShowAsync(string showId)
        {
            _statusText = $"Loading show '{showId}'...";
            _blueprint = await _lanClient.GetShowBlueprintAsync(showId, _cts.Token);
            _line = ShowBlueprintEvaluator.BuildPresentationLine(_blueprint);
            _playbackClock = 0.0;
            interactionController?.ClearManualFxOverride();
            spectacleController?.ResetShow(_blueprint);

            if (stageManager != null)
            {
                _ = stageManager.LoadStageAsync(_blueprint, _lanClient, _localRepoRoot, _cts.Token);
            }
            if (propManager != null)
            {
                _ = propManager.LoadBlueprintPropsAsync(_blueprint, _lanClient, _localRepoRoot, _cts.Token);
            }
            if (audioController != null)
            {
                _ = audioController.LoadAudioAsync(_lanClient, _blueprint.Audio, _blueprint.StageId, _cts.Token);
            }

            var cast = _blueprint.Cast.Count > 0 ? _blueprint.Cast[0] : new ShowCastEntry();
            ApplyCastPlacement(cast);

            if (cast.Source.Kind == "local-media" && !string.IsNullOrEmpty(cast.Source.MediaId))
            {
                await LoadRemoteSequenceAsync(cast.Source.MediaId, cast.FilterIsolatedSplats, $"Show: {_blueprint.Title}");
            }
            else
            {
                string assetId = cast.Source.AssetId ?? "id01";
                var (bytes, cal) = await _lanClient.DownloadCatalogActorAsync(assetId, _cts.Token);
                await LoadFtcBytesAsync(bytes, cal, $"Show: {_blueprint.Title} | FTC1 ({assetId})");
            }
        }

        public async Task SwitchStageOnlyAsync(string stageId)
        {
            if (_blueprint == null) _blueprint = new ShowBlueprintModel();
            _blueprint.StageId = stageId;
            if (!string.IsNullOrEmpty(_localRepoRoot))
            {
                string showPath = Path.Combine(_localRepoRoot, "ar", "content", "stages", stageId, "show.json");
                if (File.Exists(showPath))
                {
                    var stageBp = ShowBlueprintEvaluator.ParseBlueprintJson(File.ReadAllText(showPath));
                    _blueprint.Tint = stageBp.Tint;
                    _blueprint.Gold = stageBp.Gold;
                    _blueprint.Widgets = stageBp.Widgets;
                    _blueprint.Effects = stageBp.Effects;
                }
            }
            spectacleController?.ResetShow(_blueprint);
            if (stageManager != null)
            {
                await stageManager.LoadStageAsync(_blueprint, _lanClient, _localRepoRoot, _cts.Token);
            }
            _statusText = $"Stage: {stageId} | Splats: {(actorRenderer != null ? actorRenderer.SplatCount : 0):N0}";
        }

        public async Task LoadRemoteSequenceAsync(string mediaId, bool filterIsolated, string labelPrefix = "LAN GSSEQ")
        {
            string url = _lanClient.GetLocalSequenceUrl(mediaId);
            var manifest = await _lanClient.InspectRemoteGsseqAsync(url, _cts.Token);
            SwitchToGsseq(new SequenceStreamer(manifest, _lanClient, url, prefetchAhead: 5, filterIsolated: filterIsolated));
            DecodedGaussianFrame f0 = await _gsseqStreamer.LoadFrameImmediateAsync(0);
            actorRenderer.UploadFrame(f0, _gsseqStreamer.Calibration);
            _lastUploadedGsseqFrame = 0;
            _playbackClock = 0.0;
            _statusText = $"{labelPrefix} | GSSEQ v{manifest.Version} ({manifest.Codec}, {f0.Count:N0} pts)";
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
            _playbackClock = 0.0;
            _statusText = $"Local GSSEQ v{manifest.Version} ({manifest.Codec}, {manifest.Frames.Length}f @ {manifest.Fps}fps)";
        }

        private async Task LoadFtcBytesAsync(byte[] bytes, ActorCalibration cal, string label)
        {
            ClearCurrentMedia();
            _ftcBytes = bytes;
            _ftcCalibration = cal;
            _ftcSequence = await Task.Run(() => FtcDecoder.InspectSequence(bytes), _cts.Token);
            if (_ftcSequence == null || _ftcSequence.Segments.Length == 0)
            {
                _statusText = "Invalid FTC1 file.";
                return;
            }

            var seg0 = _ftcSequence.Segments[0];
            DecodedGaussianFrame f0 = await Task.Run(() =>
                FtcDecoder.DecodeSegment(_ftcBytes, seg0.ByteStart, seg0.ByteEnd, _ftcCalibration), _cts.Token);
            _ftcDecodedSegments[0] = f0;
            _activeFtcSegment = 0;
            actorRenderer.UploadFrame(f0, _ftcCalibration);
            _statusText = $"{label} | {f0.Count:N0} splats ({_ftcSequence.Segments.Length} segs)";

            _ = Task.Run(() =>
            {
                for (int i = 1; i < _ftcSequence.Segments.Length && i < _ftcDecodedSegments.Length; i++)
                {
                    if (_cts.IsCancellationRequested) break;
                    var seg = _ftcSequence.Segments[i];
                    _ftcDecodedSegments[i] = FtcDecoder.DecodeSegment(_ftcBytes, seg.ByteStart, seg.ByteEnd, _ftcCalibration);
                }
            }, _cts.Token);
        }

        private void ApplyCastPlacement(ShowCastEntry cast)
        {
            if (actorRenderer == null || cast == null) return;
            Float3 posUnity = MathUtil.StageRhToUnityLh(cast.Position);
            actorRenderer.transform.localPosition = new Vector3(posUnity.X, posUnity.Y, posUnity.Z);
            actorRenderer.transform.localRotation = Quaternion.Euler(0f, MathUtil.StageYawRhToUnityDegrees(cast.Yaw), 0f);
            actorRenderer.targetHeightMeters = cast.Height > 0.1f ? cast.Height : 1.6f;
        }

        private void SwitchToGsseq(SequenceStreamer streamer)
        {
            ClearCurrentMedia();
            _gsseqStreamer = streamer;
            _lastUploadedGsseqFrame = -1;
        }

        private void ClearCurrentMedia()
        {
            _gsseqStreamer?.Dispose();
            _gsseqStreamer = null;
            _ftcSequence = null;
            _ftcBytes = null;
            _activeFtcSegment = -1;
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

            _input.Poll();
            if (_input.PlayPausePressed) _playing = !_playing;
            if (_input.RestartPressed)
            {
                _playbackClock = 0.0;
                spectacleController?.ResetShow(_blueprint);
            }
            if (_input.ToggleHudPressed)
            {
                showDebugHud = !showDebugHud;
                if (worldHud != null) worldHud.visibleInXr = !worldHud.visibleInXr;
            }
            if (_input.CycleFfrPressed && xrBootstrap != null) xrBootstrap.CycleFoveationLevel();
            if (_input.ToggleBenchPressed && benchRecorder != null)
            {
                benchRecorder.ToggleRecording(_blueprint?.Id ?? "local");
            }
            if (_input.TogglePropsTablePressed && propManager != null)
            {
                _ = propManager.ToggleShowcaseTableAsync(_lanClient, _localRepoRoot, _cts.Token);
            }
            if (_input.NextShowPressed)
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
            if (actorRenderer != null && (interactionController == null || !interactionController.PalmModeActive))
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

            if (_playing) _playbackClock += dt;

            // Update interactions (Star Core ignition, X-Ray Lens, Palm Mode, Prop Grab, Floor Ripple)
            interactionController?.UpdateInteractions(_input, _blueprint, _playbackClock, dt);

            double clipTime = _playbackClock;
            CueSample cue = default;
            if (_line != null)
            {
                if (!_line.Continuous && _playbackClock >= _line.Duration)
                {
                    _playbackClock %= Math.Max(1.0, _line.Duration);
                    spectacleController?.ResetShow(_blueprint);
                }

                cue = ShowBlueprintEvaluator.SampleCue(_line, _playbackClock);
                clipTime = cue.ActorClipTime;

                if (actorRenderer != null)
                {
                    if (interactionController != null && interactionController.ManualFxOverrideMode != 0)
                    {
                        actorRenderer.fxMode = interactionController.ManualFxOverrideMode;
                        actorRenderer.fxProgress = Mathf.Clamp01(interactionController.ManualFxProgress);
                        actorRenderer.revealProgress = 1f;
                        actorRenderer.globalOpacity = 1f;
                    }
                    else
                    {
                        actorRenderer.revealProgress = 1f;
                        actorRenderer.globalOpacity = 1f;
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
            else if (actorRenderer != null && interactionController != null)
            {
                actorRenderer.fxMode = interactionController.ManualFxOverrideMode;
                actorRenderer.fxProgress = Mathf.Clamp01(interactionController.ManualFxProgress);
            }

            // Update Stage Atmosphere, Widgets & Show Spectacle VFX
            spectacleController?.UpdateSpectacle(_blueprint, _line, cue, _playbackClock, dt);
            stageManager?.UpdateAtmosphereAtTime(_blueprint, _playbackClock, spectacleController != null ? spectacleController.TwilightSkyAlpha : 0f);
            audioController?.SyncToClock(_playbackClock, _playing);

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
            else if (_gsseqStreamer != null && actorRenderer != null)
            {
                int frameCount = _gsseqStreamer.Manifest.Frames.Length;
                int targetFrame = (int)Math.Floor(clipTime * _gsseqStreamer.Manifest.Fps) % frameCount;
                if (targetFrame != _lastUploadedGsseqFrame && _gsseqStreamer.TryGetFrame(targetFrame, out var decoded))
                {
                    actorRenderer.UploadFrame(decoded, _gsseqStreamer.Calibration);
                    _lastUploadedGsseqFrame = targetFrame;
                }
            }

            if (worldHud != null)
            {
                int splats = actorRenderer != null ? actorRenderer.SplatCount : 0;
                string rec = benchRecorder != null && benchRecorder.IsRecording ? " [REC]" : "";
                string timing = benchRecorder != null
                    ? $"CPU {benchRecorder.LastCpuMs:F2}ms | GPU {benchRecorder.LastGpuMs:F2}ms"
                    : "";
                string xray = interactionController != null ? interactionController.ActiveXrayLabel : "Off";
                string palm = interactionController != null && interactionController.PalmModeActive ? "Palm" : "Stage";
                worldHud.SetText(
                    $"Lumina Native{rec}\n{_statusText}\n" +
                    $"FPS: {_smoothedFps:F1} | Splats: {splats:N0} | {timing}\n" +
                    $"X-Ray: {xray} | Scale: {palm} | Props: {(propManager != null ? propManager.ActivePropCount : 0)}\n" +
                    $"A:Play B:Show LTrig:XRay LGrip:Palm RTrig:Ignite/Grab");
            }
        }

        private void OnGUI()
        {
            if (!showDebugHud) return;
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
                _ = propManager.ToggleShowcaseTableAsync(_lanClient, _localRepoRoot, _cts.Token);
            if (spectacleController != null && GUILayout.Button("Wave Ripple"))
                spectacleController.TriggerWaveRipple(actorRenderer != null ? actorRenderer.transform.position : Vector3.zero);
            if (xrBootstrap != null && GUILayout.Button($"FFR:{xrBootstrap.foveationLevel:F2}"))
                xrBootstrap.CycleFoveationLevel();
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

        private IEnumerator RunVisualSelfTestCoroutine(string outDir)
        {
            Directory.CreateDirectory(outDir);
            Debug.Log($"[Lumina.VisualTest] Starting visual sweep -> {outDir}");

            Task initTask = LoadInitialContentAsync();
            float deadline = Time.realtimeSinceStartup + 15f;
            while (!initTask.IsCompleted && Time.realtimeSinceStartup < deadline)
                yield return null;

            // Allow GLB + HDR async tasks to settle
            yield return new WaitForSecondsRealtime(2.5f);

            // 1. Default show (celestial-pavilion GLB + HDR + id01 awakened + VFX)
            _playbackClock = 10.5;
            yield return CaptureVisualFrame(Path.Combine(outDir, "01_celestial_pavilion.png"));

            // 2. Prism Nova + X-Ray Lens (Core) + Wave Ripple
            Task t2 = SwitchStageOnlyAsync("prism-nova");
            while (!t2.IsCompleted) yield return null;
            interactionController?.CycleXrayMode();
            spectacleController?.TriggerWaveRipple(actorRenderer != null ? actorRenderer.transform.position : Vector3.zero);
            yield return new WaitForSecondsRealtime(0.8f);
            yield return CaptureVisualFrame(Path.Combine(outDir, "02_prism_nova_xray.png"));
            // Turn X-Ray off (1->2->3->0)
            if (interactionController != null)
            {
                while (interactionController.XrayMode != 0) interactionController.CycleXrayMode();
            }

            // 3. Procedural Neon Arena + all 6 dynamic widgets
            Task t3 = SwitchStageOnlyAsync("neon-arena");
            while (!t3.IsCompleted) yield return null;
            yield return new WaitForSecondsRealtime(0.8f);
            yield return CaptureVisualFrame(Path.Combine(outDir, "03_neon_arena_widgets.png"));

            // 4. Snow Sunrise 16K Cubemap + Showcase Table & 5 Static 3DGS Props
            Task t4 = SwitchStageOnlyAsync("snow-sunrise-16k");
            while (!t4.IsCompleted) yield return null;
            if (propManager != null)
            {
                Task tp = propManager.ToggleShowcaseTableAsync(_lanClient, _localRepoRoot, _cts.Token);
                while (!tp.IsCompleted) yield return null;
            }
            yield return new WaitForSecondsRealtime(1.0f);
            yield return CaptureVisualFrame(Path.Combine(outDir, "04_snow_sunrise_props.png"));
            if (propManager != null && propManager.ShowcaseTableActive)
            {
                Task tc = propManager.ToggleShowcaseTableAsync(_lanClient, _localRepoRoot, _cts.Token);
                while (!tc.IsCompleted) yield return null;
            }

            // 5. Dunhuang Grotto GLB + Actor GPU FX (Stardust)
            Task t5 = SwitchStageOnlyAsync("dunhuang-grotto");
            while (!t5.IsCompleted) yield return null;
            interactionController?.CycleActorFxPreview(); // Scan
            interactionController?.CycleActorFxPreview(); // Stardust
            yield return new WaitForSecondsRealtime(1.0f);
            yield return CaptureVisualFrame(Path.Combine(outDir, "05_dunhuang_stardust_fx.png"));
            interactionController?.ClearManualFxOverride();

            // 6. Cyber Observatory GLB + remote GSSEQ sequence (if available)
            Task t6 = SwitchStageOnlyAsync("cyber-observatory");
            while (!t6.IsCompleted) yield return null;
            if (_availableSequences.Count > 0)
            {
                var seq = _availableSequences[0];
                Task ts = LoadRemoteSequenceAsync(seq.Id, seq.Codec == "sog-quantized", "VisualTest GSSEQ");
                while (!ts.IsCompleted) yield return null;
            }
            yield return new WaitForSecondsRealtime(1.0f);
            yield return CaptureVisualFrame(Path.Combine(outDir, "06_cyber_observatory_seq.png"));

            Debug.Log("[Lumina.VisualTest] COMPLETE (6 screenshots saved).");
            yield return new WaitForSecondsRealtime(0.5f);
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
                if (File.Exists(Path.Combine(dir, "ar", "content", "id01", "model.ftc")))
                    return dir;
                dir = Directory.GetParent(dir)?.FullName;
            }
            return null;
        }
    }
}

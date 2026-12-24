using System;
using System.Collections.Generic;
using System.IO;
using System.Threading;
using System.Threading.Tasks;
using GLTFast;
using Lumina.Core;
using Lumina.Rendering;
using Lumina.XR;
using UnityEngine;

namespace Lumina.Playback
{
    /// <summary>
    /// Top-level native player controller.
    /// Connects to the existing Lumina LAN server (serve.py) or local files, loads ShowBlueprint v2,
    /// loads stage.glb via glTFast, syncs audio, and drives GPU-sorted 3DGS/4DGS playback (FTC1, GSSEQ v1/v2/v4, PLY).
    /// </summary>
    public sealed class ShowPlayerController : MonoBehaviour
    {
        [Header("Scene References")]
        public GaussianSplatRenderer actorRenderer;
        public Transform stageContainer;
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

        private ShowBlueprintModel _blueprint;
        private PresentationLine _line;
        private FtcSequenceInfo _ftcSequence;
        private byte[] _ftcBytes;
        private ActorCalibration _ftcCalibration;
        private int _activeFtcSegment = -1;
        private readonly DecodedGaussianFrame[] _ftcDecodedSegments = new DecodedGaussianFrame[64];
        private SequenceStreamer _gsseqStreamer;
        private int _lastUploadedGsseqFrame = -1;
        private GameObject _loadedStageInstance;

        private bool _playing = true;
        private double _playbackClock;
        private string _statusText = "Initializing...";
        private float _smoothedFps = 90f;
        private readonly CancellationTokenSource _cts = new CancellationTokenSource();

        private void Start()
        {
            _lanClient = new LuminaLanClient(lanServerUrl);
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

            // 3. Desktop/Editor fallback: read directly from sibling ar/content/id01/model.ftc
            string repoFtc = FindLocalRepoAsset(Path.Combine("ar", "content", "id01", "model.ftc"));
            string repoCfg = FindLocalRepoAsset(Path.Combine("ar", "content", "id01", "config.json"));
            if (repoFtc != null && repoCfg != null)
            {
                await LoadLocalFtcAsync(repoFtc, repoCfg);
                string stageGlb = FindLocalRepoAsset(Path.Combine("ar", "content", "stages", "celestial-pavilion", "stage.glb"));
                if (stageGlb != null) _ = LoadStageGlbAsync(stageGlb, isLocalFile: true);
                return;
            }

            _statusText = "No local asset or LAN server found. Enter serve.py URL in HUD.";
        }

        public async Task LoadRemoteShowAsync(string showId)
        {
            _statusText = $"Loading show '{showId}'...";
            _blueprint = await _lanClient.GetShowBlueprintAsync(showId, _cts.Token);
            _line = ShowBlueprintEvaluator.BuildPresentationLine(_blueprint);
            _playbackClock = 0.0;

            if (!string.IsNullOrEmpty(_blueprint.StageId))
            {
                _ = LoadStageGlbAsync(_blueprint.StageId, isLocalFile: false);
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

        private async Task LoadStageGlbAsync(string stageIdOrLocalPath, bool isLocalFile = false)
        {
            if (stageContainer == null) return;
            try
            {
                var gltf = new GltfImport();
                bool ok;
                if (isLocalFile)
                {
                    ok = await gltf.Load("file://" + stageIdOrLocalPath.Replace('\\', '/'));
                }
                else
                {
                    byte[] glbBytes = await _lanClient.GetBytesAsync(
                        $"/ar/content/stages/{Uri.EscapeDataString(stageIdOrLocalPath)}/stage.glb", _cts.Token);
                    if (_cts.IsCancellationRequested) return;
                    ok = await gltf.LoadGltfBinary(glbBytes, new Uri(_lanClient.GetStageGlbUrl(stageIdOrLocalPath)));
                }
                if (!ok || _cts.IsCancellationRequested) return;

                if (_loadedStageInstance != null) Destroy(_loadedStageInstance);
                _loadedStageInstance = new GameObject("StageGlb");
                _loadedStageInstance.transform.SetParent(stageContainer, false);
                await gltf.InstantiateMainSceneAsync(_loadedStageInstance.transform);
                Debug.Log($"[Lumina] Loaded stage GLB: {stageIdOrLocalPath}");
            }
            catch (Exception ex)
            {
                Debug.LogWarning($"[Lumina] Stage GLB load skipped ({stageIdOrLocalPath}): {ex.Message}");
            }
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
            if (_input.RestartPressed) _playbackClock = 0.0;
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
            if (_input.NextShowPressed && _availableShows.Count > 0)
            {
                _currentShowIdx = (_currentShowIdx + 1) % _availableShows.Count;
                _ = LoadRemoteShowAsync(_availableShows[_currentShowIdx].Id);
            }
            if (actorRenderer != null)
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

            double clipTime = _playbackClock;
            if (_line != null)
            {
                if (!_line.Continuous && _playbackClock >= _line.Duration)
                    _playbackClock %= Math.Max(1.0, _line.Duration);

                CueSample cue = ShowBlueprintEvaluator.SampleCue(_line, _playbackClock);
                clipTime = cue.ActorClipTime;
                if (actorRenderer != null)
                {
                    if (cue.ActorFx == "gather") actorRenderer.revealProgress = (float)cue.FxProgress;
                    else actorRenderer.revealProgress = 1f;
                    actorRenderer.globalOpacity = cue.ActorFx == "dissolve" ? (float)(1.0 - cue.FxProgress) : 1f;
                }
            }

            if (audioController != null)
            {
                audioController.SyncToClock(_playbackClock, _playing);
            }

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
                worldHud.SetText(
                    $"Lumina Native{rec}\n{_statusText}\n" +
                    $"FPS: {_smoothedFps:F1} | Splats: {splats:N0} | {timing}\n" +
                    $"{xrBootstrap?.StatusSummary}\n" +
                    $"A:Play/Pause  B:Next Show  Grip:HUD  Menu:Bench");
            }
        }

        private void OnGUI()
        {
            if (!showDebugHud) return;
            GUILayout.BeginArea(new Rect(14, 14, 500, 260), GUI.skin.box);
            GUILayout.Label("<b>Lumina Native Player (Unity 6 + GPU Compute Radix Sort)</b>");
            GUILayout.Label($"Status: {_statusText}");
            int splats = actorRenderer != null ? actorRenderer.SplatCount : 0;
            int sh = actorRenderer != null ? actorRenderer.ShCoeffs : 0;
            string timing = benchRecorder != null
                ? $" | CPU {benchRecorder.LastCpuMs:F2}ms GPU {benchRecorder.LastGpuMs:F2}ms"
                : "";
            GUILayout.Label($"FPS: {_smoothedFps:F1}{timing} | Splats: {splats:N0} | SH: {sh} | t={_playbackClock:F2}s");
            if (xrBootstrap != null) GUILayout.Label($"XR: {xrBootstrap.StatusSummary}");

            GUILayout.BeginHorizontal();
            lanServerUrl = GUILayout.TextField(lanServerUrl, GUILayout.Width(310));
            if (GUILayout.Button("Connect LAN", GUILayout.Width(110)))
            {
                _lanClient.SetBaseUrl(lanServerUrl);
                _ = LoadInitialContentAsync();
            }
            GUILayout.EndHorizontal();

            GUILayout.BeginHorizontal();
            if (GUILayout.Button(_playing ? "Pause (Space)" : "Play (Space)")) _playing = !_playing;
            if (GUILayout.Button("Restart (R)")) _playbackClock = 0.0;
            if (_availableShows.Count > 1 && GUILayout.Button("Next Show (N)"))
            {
                _currentShowIdx = (_currentShowIdx + 1) % _availableShows.Count;
                _ = LoadRemoteShowAsync(_availableShows[_currentShowIdx].Id);
            }
            if (xrBootstrap != null && GUILayout.Button($"FFR:{xrBootstrap.foveationLevel:F2}"))
                xrBootstrap.CycleFoveationLevel();
            if (benchRecorder != null && GUILayout.Button(benchRecorder.IsRecording ? "Stop Bench (B)" : "Rec Bench (B)"))
                benchRecorder.ToggleRecording(_blueprint?.Id ?? "local");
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
                        _blueprint = null;
                        _line = null;
                        audioController?.StopAndClear();
                        _ = LoadRemoteSequenceAsync(seq.Id, seq.Codec == "sog-quantized", "LAN GSSEQ");
                    }
                }
                GUILayout.EndHorizontal();
            }
            GUILayout.EndArea();
        }

        private static string FindLocalRepoAsset(string relPath)
        {
            string dir = Directory.GetCurrentDirectory();
            for (int depth = 0; depth < 6 && dir != null; depth++)
            {
                string candidate = Path.Combine(dir, relPath);
                if (File.Exists(candidate)) return candidate;
                dir = Directory.GetParent(dir)?.FullName;
            }
            return null;
        }
    }
}

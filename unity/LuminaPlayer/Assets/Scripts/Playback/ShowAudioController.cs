using System;
using System.Collections.Generic;
using System.IO;
using System.Threading;
using System.Threading.Tasks;
using Lumina.Core;
using UnityEngine;

namespace Lumina.Playback
{
    /// <summary>
    /// Full P4 Web Premiere-aligned audio engine for Unity 6 (Windows + PICO ARM64 IL2CPP):
    /// - Native pure-C# Ogg Opus decoding via Concentus (plays ALL stage main.ogg & phrase-01..08.ogg offline/online!)
    /// - Local-media 48 kHz stereo int16 PCM tracks
    /// - 3-track programme awareness (introTrack, transitionCue/procedural 1046.5Hz glassChime, mainTrack + blackout-drop dip)
    /// - Procedural SFX bank (Snap impact, Reality Console press, Shield deflection bell, Glass Chime)
    /// - Palm Miniature Mode 280 Hz High-Pass Filter & Comfort Mode bass attenuation
    /// </summary>
    [RequireComponent(typeof(AudioSource))]
    public sealed class ShowAudioController : MonoBehaviour
    {
        private AudioSource _mainSource;
        private AudioSource _introSource;
        private AudioSource _sfxSource;
        private AudioHighPassFilter _palmHpf;

        private AudioClip _mainClip;
        private AudioClip _introClip;
        private AudioClip _chimeClip;
        private AudioClip _snapGoldClip;
        private AudioClip _snapCyanClip;
        private AudioClip _consoleVrClip;
        private AudioClip _consoleMrClip;
        private AudioClip _shieldClip;
        private AudioClip _uiHoverClip;
        private AudioClip _uiConfirmClip;
        private AudioClip _uiScrubTickClip;
        private readonly List<AudioClip> _stageStingers = new List<AudioClip>();

        private ShowAudioConfig _config;
        private PresentationLine _line;
        private bool _mainLoaded;
        private bool _muted;
        private bool _chimeFiredForRun;
        private int _loadGeneration;
        private CancellationTokenSource _loadCts;

        public bool IsMainLoaded => _mainLoaded;
        public bool IsPlaying => (_mainSource != null && _mainSource.isPlaying) || (_introSource != null && _introSource.isPlaying);
        public string LoadedStageAudioId { get; private set; } = "";
        public string LastAudioError { get; private set; } = "";

        private void Awake()
        {
            _mainSource = GetComponent<AudioSource>();
            _mainSource.playOnAwake = false;
            _mainSource.spatialBlend = 0f;

            _introSource = gameObject.AddComponent<AudioSource>();
            _introSource.playOnAwake = false;
            _introSource.spatialBlend = 0f;

            _sfxSource = gameObject.AddComponent<AudioSource>();
            _sfxSource.playOnAwake = false;
            _sfxSource.spatialBlend = 0f;

            _palmHpf = gameObject.AddComponent<AudioHighPassFilter>();
            _palmHpf.cutoffFrequency = 16f;
            _palmHpf.highpassResonanceQ = 1f;
            _palmHpf.enabled = false;

            // Pre-bake procedural Web Premiere SFX clips once (zero disk I/O)
            _chimeClip = CreateClipFromPcm("proc-glass-chime", OggOpusDecoder.SynthesizeGlassChime());
            _snapGoldClip = CreateClipFromPcm("proc-snap-gold", OggOpusDecoder.SynthesizeSnapImpact(warmGold: true));
            _snapCyanClip = CreateClipFromPcm("proc-snap-cyan", OggOpusDecoder.SynthesizeSnapImpact(warmGold: false));
            _consoleVrClip = CreateClipFromPcm("proc-console-vr", OggOpusDecoder.SynthesizeConsolePress(enteringVr: true));
            _consoleMrClip = CreateClipFromPcm("proc-console-mr", OggOpusDecoder.SynthesizeConsolePress(enteringVr: false));
            _shieldClip = CreateClipFromPcm("proc-shield-bell", OggOpusDecoder.SynthesizeShieldBell());
            _uiHoverClip = CreateClipFromPcm("proc-ui-hover", OggOpusDecoder.SynthesizeUiHoverTick());
            _uiConfirmClip = CreateClipFromPcm("proc-ui-confirm", OggOpusDecoder.SynthesizeUiConfirmClick());
            _uiScrubTickClip = CreateClipFromPcm("proc-ui-scrub-tick", OggOpusDecoder.SynthesizeUiScrubTick());
        }

        private void OnDestroy()
        {
            CancelActiveLoad();
            ReleaseShowClips();
            DestroyIfNotNull(_chimeClip);
            DestroyIfNotNull(_snapGoldClip);
            DestroyIfNotNull(_snapCyanClip);
            DestroyIfNotNull(_consoleVrClip);
            DestroyIfNotNull(_consoleMrClip);
            DestroyIfNotNull(_shieldClip);
            DestroyIfNotNull(_uiHoverClip);
            DestroyIfNotNull(_uiConfirmClip);
            DestroyIfNotNull(_uiScrubTickClip);
        }

        public void SetMuted(bool muted)
        {
            _muted = muted;
            if (_mainSource != null) _mainSource.mute = muted;
            if (_introSource != null) _introSource.mute = muted;
            if (_sfxSource != null) _sfxSource.mute = muted;
        }

        public void SetPalmAcousticMode(bool palmActive)
        {
            if (_palmHpf != null)
            {
                _palmHpf.enabled = palmActive;
                _palmHpf.cutoffFrequency = palmActive ? 280f : 16f;
            }
        }

        public void ResetRunCues()
        {
            _chimeFiredForRun = false;
        }

        public void PlaySnapImpact(bool warmGold)
        {
            if (_muted || _sfxSource == null) return;
            var clip = warmGold ? _snapGoldClip : _snapCyanClip;
            if (clip != null) _sfxSource.PlayOneShot(clip, 0.72f);
        }

        public void PlayConsolePress(bool enteringVr)
        {
            if (_muted || _sfxSource == null) return;
            var clip = enteringVr ? _consoleVrClip : _consoleMrClip;
            if (clip != null) _sfxSource.PlayOneShot(clip, 0.78f);
        }

        public void PlayGlassChime()
        {
            if (_muted || _sfxSource == null || _chimeClip == null) return;
            _sfxSource.PlayOneShot(_chimeClip, 0.65f);
        }

        public void PlayShieldBell()
        {
            if (_muted || _sfxSource == null || _shieldClip == null) return;
            _sfxSource.PlayOneShot(_shieldClip, 0.68f);
        }

        public void PlayUiHoverTick()
        {
            if (_muted || _sfxSource == null || _uiHoverClip == null) return;
            _sfxSource.PlayOneShot(_uiHoverClip, 0.18f);
        }

        public void PlayUiConfirmClick()
        {
            if (_muted || _sfxSource == null || _uiConfirmClip == null) return;
            _sfxSource.PlayOneShot(_uiConfirmClip, 0.36f);
        }

        public void PlayUiScrubTick()
        {
            if (_muted || _sfxSource == null || _uiScrubTickClip == null) return;
            _sfxSource.PlayOneShot(_uiScrubTickClip, 0.14f);
        }

        public void PlayStageStinger(int index, float volume = 0.55f)
        {
            if (_muted || _sfxSource == null) return;
            if (index >= 0 && index < _stageStingers.Count && _stageStingers[index] != null)
                _sfxSource.PlayOneShot(_stageStingers[index], volume);
            else if (_chimeClip != null)
                _sfxSource.PlayOneShot(_chimeClip, volume * 0.6f);
        }

        private void CancelActiveLoad()
        {
            _loadGeneration++;
            if (_loadCts != null)
            {
                try { _loadCts.Cancel(); } catch { }
                _loadCts.Dispose();
                _loadCts = null;
            }
        }

        private bool IsStale(int generation, CancellationToken ct) =>
            generation != _loadGeneration || ct.IsCancellationRequested;

        public void StopAndClear()
        {
            CancelActiveLoad();
            if (_mainSource != null) _mainSource.Stop();
            if (_introSource != null) _introSource.Stop();
            ReleaseShowClips();
            _config = null;
            _line = null;
            _mainLoaded = false;
            _chimeFiredForRun = false;
            LoadedStageAudioId = "";
            LastAudioError = "";
        }

        public async Task LoadAudioAsync(
            LuminaLanClient lanClient,
            ShowAudioConfig config,
            PresentationLine line,
            string fallbackStageId,
            string localRepoRoot,
            CancellationToken ct,
            LuminaAssetStore assetStore = null)
        {
            StopAndClear();
            int gen = _loadGeneration;
            _loadCts = CancellationTokenSource.CreateLinkedTokenSource(ct);
            CancellationToken linkedCt = _loadCts.Token;

            _config = config ?? new ShowAudioConfig();
            _line = line;
            _mainSource.volume = Mathf.Clamp01(_config.Volume);
            _mainSource.loop = _config.Fit == "loop" || (line != null && line.Continuous);
            SetMuted(_muted);

            if (_config.MainTrack == null || _config.MainTrack.Kind == "none") return;

            try
            {
                // 1. Load main track (local-media PCM OR stage Ogg Opus decoded natively in pure C#!)
                if (_config.MainTrack.Kind == "local-media" && !string.IsNullOrEmpty(_config.MainTrack.MediaId))
                {
                    if (lanClient == null || !lanClient.IsReachable) return;
                    byte[] pcm = await lanClient.GetBytesAsync(
                        $"/ar/content/local-media/audio/{Uri.EscapeDataString(_config.MainTrack.MediaId)}/track.pcm", linkedCt);
                    if (IsStale(gen, linkedCt)) return;
                    float[] samples = await Task.Run(() => AudioPcmDecoder.DecodeInt16LeToFloat(pcm), linkedCt);
                    if (IsStale(gen, linkedCt)) return;
                    _mainClip = CreateClipFromPcm("local-pcm-" + _config.MainTrack.MediaId,
                        new DecodedPcmAudio { SampleRate = AudioPcmDecoder.SampleRate, Channels = AudioPcmDecoder.Channels, Samples = samples });
                    _mainSource.clip = _mainClip;
                    _mainLoaded = _mainClip != null;
                    LoadedStageAudioId = _config.MainTrack.MediaId;
                    Debug.Log($"[Lumina.Audio] Loaded local PCM main track '{_config.MainTrack.MediaId}' ({_mainClip?.length:F2}s)");
                }
                else
                {
                    string stageId = ShowBlueprintEvaluator.ResolveStageAudioId(_config, fallbackStageId);
                    if (!string.IsNullOrEmpty(stageId))
                    {
                        byte[] oggBytes = await FetchStageAudioBytesAsync(assetStore, lanClient, localRepoRoot, stageId, "main.ogg", linkedCt);
                        if (IsStale(gen, linkedCt)) return;
                        if (oggBytes != null && OggOpusDecoder.IsOggOpus(oggBytes))
                        {
                            var decoded = await Task.Run(() => OggOpusDecoder.Decode(oggBytes), linkedCt);
                            if (IsStale(gen, linkedCt)) return;
                            _mainClip = CreateClipFromPcm($"stage-opus-{stageId}", decoded);
                            _mainSource.clip = _mainClip;
                            _mainLoaded = _mainClip != null;
                            LoadedStageAudioId = stageId;
                            Debug.Log($"[Lumina.Audio] Decoded stage Ogg Opus '{stageId}/main.ogg' natively ({decoded.DurationSec:F2}s, {decoded.Channels}ch)");
                        }
                        else
                        {
                            LastAudioError = $"Stage audio '{stageId}/main.ogg' not found or invalid Ogg Opus.";
                            Debug.LogWarning($"[Lumina.Audio] {LastAudioError}");
                        }

                        // Preload first 2 interactive phrase stingers in background
                        for (int p = 1; p <= 2; p++)
                        {
                            if (IsStale(gen, linkedCt)) return;
                            byte[] pBytes = await FetchStageAudioBytesAsync(assetStore, lanClient, localRepoRoot, stageId, $"phrase-{p:D2}.ogg", linkedCt);
                            if (IsStale(gen, linkedCt)) return;
                            if (pBytes != null && OggOpusDecoder.IsOggOpus(pBytes))
                            {
                                var pDec = await Task.Run(() => OggOpusDecoder.Decode(pBytes), linkedCt);
                                if (IsStale(gen, linkedCt)) return;
                                _stageStingers.Add(CreateClipFromPcm($"stinger-{stageId}-{p}", pDec));
                            }
                        }
                    }
                }

                // 2. Optional Intro Track (local-media PCM)
                if (!IsStale(gen, linkedCt) && _config.IntroTrack != null && _config.IntroTrack.Kind == "local-media" &&
                    !string.IsNullOrEmpty(_config.IntroTrack.MediaId) && lanClient != null && lanClient.IsReachable)
                {
                    byte[] pcm = await lanClient.GetBytesAsync(
                        $"/ar/content/local-media/audio/{Uri.EscapeDataString(_config.IntroTrack.MediaId)}/track.pcm", linkedCt);
                    if (IsStale(gen, linkedCt)) return;
                    float[] samples = await Task.Run(() => AudioPcmDecoder.DecodeInt16LeToFloat(pcm), linkedCt);
                    if (IsStale(gen, linkedCt)) return;
                    _introClip = CreateClipFromPcm("intro-pcm-" + _config.IntroTrack.MediaId,
                        new DecodedPcmAudio { SampleRate = AudioPcmDecoder.SampleRate, Channels = AudioPcmDecoder.Channels, Samples = samples });
                    _introSource.clip = _introClip;
                    _introSource.volume = 0.85f * Mathf.Clamp01(_config.Volume);
                }
            }
            catch (OperationCanceledException)
            {
                // Normal cancellation on rapid stage/show switch
            }
            catch (Exception ex)
            {
                if (!IsStale(gen, linkedCt))
                {
                    LastAudioError = ex.Message;
                    Debug.LogWarning($"[Lumina.Audio] Audio load note: {ex.Message}");
                }
            }
        }

        public void SyncToClock(double showClockSec, bool playing)
        {
            if (_mainSource == null) return;

            if (!playing)
            {
                if (_mainSource.isPlaying) _mainSource.Pause();
                if (_introSource != null && _introSource.isPlaying) _introSource.Pause();
                return;
            }

            // Fire glass chime at TransitionSec during prologues or blackout-drop
            if (_line != null && !_chimeFiredForRun && (_line.IntroDuration > 0.0 || _line.EntryMode == "blackout-drop"))
            {
                if (showClockSec >= _line.TransitionSec && showClockSec < _line.AwakenAtSec)
                {
                    _chimeFiredForRun = true;
                    PlayGlassChime();
                }
            }

            // Intro track playback (0 .. TransitionSec)
            if (_introSource != null && _introClip != null && _line != null && _line.IntroDuration > 0.0)
            {
                if (showClockSec < _line.TransitionSec && showClockSec < _introClip.length)
                {
                    if (!_introSource.isPlaying)
                    {
                        _introSource.time = Mathf.Clamp((float)showClockSec, 0f, _introClip.length - 0.02f);
                        _introSource.Play();
                    }
                }
                else if (_introSource.isPlaying)
                {
                    _introSource.Stop();
                }
            }

            if (!_mainLoaded || _mainSource.clip == null) return;

            // Main track starts at AwakenAtSec when a long prologue is active, else 0
            double begin = (_line != null && _line.IntroDuration > 0.0) ? _line.AwakenAtSec : 0.0;
            double target = (showClockSec - begin) - (_config?.OffsetSec ?? 0.0);
            if (target < 0.0)
            {
                if (_mainSource.isPlaying) _mainSource.Pause();
                return;
            }

            // Blackout-drop volume dip (0.08) between TransitionSec and AwakenAtSec
            float vol = Mathf.Clamp01(_config?.Volume ?? 0.9f);
            if (_line != null && _line.EntryMode == "blackout-drop" && _line.IntroDuration <= 0.0
                && showClockSec >= _line.TransitionSec && showClockSec < _line.AwakenAtSec)
            {
                vol *= 0.08f;
            }
            _mainSource.volume = vol;

            float clipLen = _mainSource.clip.length;
            if (clipLen <= 0.05f) return;

            if (_mainSource.loop) target %= clipLen;
            else if (target >= clipLen)
            {
                if (_mainSource.isPlaying) _mainSource.Stop();
                return;
            }

            if (!_mainSource.isPlaying)
            {
                _mainSource.time = Mathf.Clamp((float)target, 0f, clipLen - 0.02f);
                _mainSource.Play();
            }
            else if (Math.Abs(_mainSource.time - target) > 0.22)
            {
                _mainSource.time = Mathf.Clamp((float)target, 0f, clipLen - 0.02f);
            }
        }

        private static async Task<byte[]> FetchStageAudioBytesAsync(
            LuminaAssetStore assetStore,
            LuminaLanClient lanClient,
            string localRepoRoot,
            string stageId,
            string fileName,
            CancellationToken ct)
        {
            string relPath = $"ar/content/stages/{stageId}/audio/{fileName}";
            if (assetStore != null)
            {
                return await assetStore.ReadBytesAsync(relPath, lanClient, ct);
            }
            if (!string.IsNullOrEmpty(localRepoRoot))
            {
                string path = Path.Combine(localRepoRoot, "ar", "content", "stages", stageId, "audio", fileName);
                if (File.Exists(path)) return await Task.Run(() => File.ReadAllBytes(path), ct);
            }
            if (lanClient != null && lanClient.IsReachable)
            {
                try { return await lanClient.GetBytesAsync($"/ar/content/stages/{Uri.EscapeDataString(stageId)}/audio/{fileName}", ct); }
                catch { }
            }
            return null;
        }

        private static AudioClip CreateClipFromPcm(string name, DecodedPcmAudio pcm)
        {
            if (pcm == null || pcm.Samples == null || pcm.Samples.Length == 0 || pcm.Channels <= 0) return null;
            int frames = pcm.Samples.Length / pcm.Channels;
            if (frames <= 0) return null;
            var clip = AudioClip.Create(name, frames, pcm.Channels, pcm.SampleRate, stream: false);
            clip.SetData(pcm.Samples, 0);
            return clip;
        }

        private void ReleaseShowClips()
        {
            if (_mainSource != null) _mainSource.clip = null;
            if (_introSource != null) _introSource.clip = null;
            DestroyIfNotNull(_mainClip); _mainClip = null;
            DestroyIfNotNull(_introClip); _introClip = null;
            for (int i = 0; i < _stageStingers.Count; i++) DestroyIfNotNull(_stageStingers[i]);
            _stageStingers.Clear();
        }

        private static void DestroyIfNotNull(UnityEngine.Object obj)
        {
            if (obj != null) Destroy(obj);
        }
    }
}

using System;
using System.Collections;
using System.Threading;
using System.Threading.Tasks;
using Lumina.Core;
using UnityEngine;
using UnityEngine.Networking;

namespace Lumina.Playback
{
    /// <summary>
    /// Plays stage OGG audio tracks or local-media 48kHz stereo int16 PCM tracks in sync
    /// with ShowBlueprint v2 playback.
    /// </summary>
    [RequireComponent(typeof(AudioSource))]
    public sealed class ShowAudioController : MonoBehaviour
    {
        private AudioSource _source;
        private AudioClip _ownedClip;
        private ShowAudioConfig _config;
        private bool _loaded;

        private void Awake()
        {
            _source = GetComponent<AudioSource>();
            _source.playOnAwake = false;
            _source.spatialBlend = 0f;
        }

        private void OnDestroy()
        {
            ReleaseClip();
        }

        public void StopAndClear()
        {
            if (_source != null) _source.Stop();
            ReleaseClip();
            _config = null;
            _loaded = false;
        }

        public async Task LoadAudioAsync(LuminaLanClient lanClient, ShowAudioConfig config, string fallbackStageId, CancellationToken ct)
        {
            StopAndClear();
            if (config == null || config.MainTrack == null || config.MainTrack.Kind == "none") return;
            _config = config;
            _source.volume = Mathf.Clamp01(config.Volume);
            _source.loop = config.Fit == "loop";

            try
            {
                if (config.MainTrack.Kind == "local-media" && !string.IsNullOrEmpty(config.MainTrack.MediaId))
                {
                    byte[] pcm = await lanClient.GetBytesAsync(
                        $"/ar/content/local-media/audio/{Uri.EscapeDataString(config.MainTrack.MediaId)}/track.pcm", ct);
                    if (ct.IsCancellationRequested) return;
                    float[] samples = await Task.Run(() => AudioPcmDecoder.DecodeInt16LeToFloat(pcm), ct);
                    if (ct.IsCancellationRequested) return;

                    int sampleFrames = samples.Length / AudioPcmDecoder.Channels;
                    _ownedClip = AudioClip.Create(
                        "local-pcm-" + config.MainTrack.MediaId,
                        sampleFrames,
                        AudioPcmDecoder.Channels,
                        AudioPcmDecoder.SampleRate,
                        stream: false);
                    _ownedClip.SetData(samples, 0);
                    _source.clip = _ownedClip;
                    _loaded = true;
                }
                else
                {
                    string stageId = !string.IsNullOrEmpty(config.MainTrack.StageId) ? config.MainTrack.StageId : fallbackStageId;
                    if (string.IsNullOrEmpty(stageId)) return;
                    byte[] oggBytes = await lanClient.GetBytesAsync(
                        $"/ar/content/stages/{Uri.EscapeDataString(stageId)}/audio/main.ogg", ct);
                    if (ct.IsCancellationRequested) return;
                    string tmpOgg = System.IO.Path.Combine(Application.temporaryCachePath, $"lumina-stage-{stageId}.ogg");
                    await Task.Run(() => System.IO.File.WriteAllBytes(tmpOgg, oggBytes), ct);
                    if (ct.IsCancellationRequested) return;
                    StartCoroutine(LoadOggCoroutine("file://" + tmpOgg.Replace('\\', '/')));
                }
            }
            catch (Exception ex)
            {
                Debug.LogWarning($"[Lumina.Audio] Audio load skipped: {ex.Message}");
            }
        }

        private IEnumerator LoadOggCoroutine(string url)
        {
            using var req = UnityWebRequestMultimedia.GetAudioClip(url, AudioType.OGGVORBIS);
            req.certificateHandler = new LanCertificateHandler();
            yield return req.SendWebRequest();
            if (req.result != UnityWebRequest.Result.Success)
            {
                Debug.LogWarning($"[Lumina.Audio] Failed to load stage audio ({url}): {req.error}");
                yield break;
            }
            _ownedClip = DownloadHandlerAudioClip.GetContent(req);
            _source.clip = _ownedClip;
            _loaded = _ownedClip != null;
        }

        public void SyncToClock(double showClockSec, bool playing)
        {
            if (!_loaded || _source == null || _source.clip == null) return;

            double target = showClockSec - (_config?.OffsetSec ?? 0.0);
            if (!playing || target < 0.0)
            {
                if (_source.isPlaying) _source.Pause();
                return;
            }

            float clipLen = _source.clip.length;
            if (clipLen <= 0.05f) return;

            if (_source.loop) target %= clipLen;
            else if (target >= clipLen)
            {
                if (_source.isPlaying) _source.Stop();
                return;
            }

            if (!_source.isPlaying)
            {
                _source.time = Mathf.Clamp((float)target, 0f, clipLen - 0.02f);
                _source.Play();
            }
            else if (Math.Abs(_source.time - target) > 0.18)
            {
                _source.time = Mathf.Clamp((float)target, 0f, clipLen - 0.02f);
            }
        }

        private void ReleaseClip()
        {
            if (_source != null) _source.clip = null;
            if (_ownedClip != null)
            {
                Destroy(_ownedClip);
                _ownedClip = null;
            }
        }

        private sealed class LanCertificateHandler : CertificateHandler
        {
            protected override bool ValidateCertificate(byte[] certificateData) => true;
        }
    }
}

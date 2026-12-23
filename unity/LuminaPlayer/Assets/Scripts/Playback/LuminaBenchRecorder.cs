using System;
using System.Collections.Generic;
using System.IO;
using Lumina.Rendering;
using Lumina.XR;
using Newtonsoft.Json;
using UnityEngine;
using UnityEngine.XR;

namespace Lumina.Playback
{
    /// <summary>
    /// Captures native Vulkan/DX11 frame timing metrics (frame interval, FrameTimingManager CPU/GPU ms,
    /// splat counts, stereo eye resolution, FFR level) and writes a JSON report to persistentDataPath
    /// for direct apples-to-apples comparison against WebGL2 PICO benchmarks.
    /// </summary>
    public sealed class LuminaBenchRecorder : MonoBehaviour
    {
        public GaussianSplatRenderer actorRenderer;
        public PicoOpenXrBootstrap xrBootstrap;

        public bool IsRecording { get; private set; }
        public string LastSavedPath { get; private set; }
        public float LastCpuMs { get; private set; }
        public float LastGpuMs { get; private set; }

        private readonly List<float> _frameIntervalsMs = new List<float>(4096);
        private readonly List<float> _cpuMs = new List<float>(4096);
        private readonly List<float> _gpuMs = new List<float>(4096);
        private readonly FrameTiming[] _timings = new FrameTiming[2];
        private string _sessionLabel = "native-run";

        public void ToggleRecording(string label)
        {
            if (IsRecording) StopAndSave();
            else StartRecording(label);
        }

        public void StartRecording(string label)
        {
            _sessionLabel = string.IsNullOrWhiteSpace(label) ? "native-run" : label;
            _frameIntervalsMs.Clear();
            _cpuMs.Clear();
            _gpuMs.Clear();
            IsRecording = true;
            Debug.Log($"[Lumina.Bench] Recording started: {_sessionLabel}");
        }

        public string StopAndSave()
        {
            if (!IsRecording) return LastSavedPath;
            IsRecording = false;

            var report = new
            {
                timestampUtc = DateTime.UtcNow.ToString("O"),
                label = _sessionLabel,
                deviceModel = SystemInfo.deviceModel,
                graphicsDevice = SystemInfo.graphicsDeviceName,
                graphicsApi = SystemInfo.graphicsDeviceType.ToString(),
                xrActive = XRSettings.isDeviceActive,
                stereoMode = XRSettings.stereoRenderingMode.ToString(),
                eyeWidth = XRSettings.eyeTextureWidth,
                eyeHeight = XRSettings.eyeTextureHeight,
                foveationLevel = xrBootstrap != null ? xrBootstrap.foveationLevel : 0f,
                splatCount = actorRenderer != null ? actorRenderer.SplatCount : 0,
                shCoeffs = actorRenderer != null ? actorRenderer.ShCoeffs : 0,
                samples = _frameIntervalsMs.Count,
                frameMs = Summarize(_frameIntervalsMs),
                cpuMs = Summarize(_cpuMs),
                gpuMs = Summarize(_gpuMs)
            };

            string fileName = $"lumina-native-bench-{DateTime.UtcNow:yyyyMMdd-HHmmss}.json";
            string outPath = Path.Combine(Application.persistentDataPath, fileName);
            File.WriteAllText(outPath, JsonConvert.SerializeObject(report, Formatting.Indented));
            LastSavedPath = outPath;
            Debug.Log($"[Lumina.Bench] Saved {report.samples} samples -> {outPath}");
            return outPath;
        }

        private void Update()
        {
            FrameTimingManager.CaptureFrameTimings();
            uint count = FrameTimingManager.GetLatestTimings(1, _timings);
            if (count > 0)
            {
                LastCpuMs = (float)_timings[0].cpuFrameTime;
                LastGpuMs = (float)_timings[0].gpuFrameTime;
            }

            if (!IsRecording) return;
            _frameIntervalsMs.Add(Time.unscaledDeltaTime * 1000f);
            if (count > 0)
            {
                if (_timings[0].cpuFrameTime > 0) _cpuMs.Add((float)_timings[0].cpuFrameTime);
                if (_timings[0].gpuFrameTime > 0) _gpuMs.Add((float)_timings[0].gpuFrameTime);
            }
        }

        private static object Summarize(List<float> values)
        {
            if (values.Count == 0) return new { p50 = (float?)null, p95 = (float?)null, p99 = (float?)null, max = (float?)null };
            var sorted = new List<float>(values);
            sorted.Sort();
            float Q(float p) => sorted[Mathf.Clamp((int)((sorted.Count - 1) * p), 0, sorted.Count - 1)];
            return new
            {
                p50 = MathF.Round(Q(0.50f), 3),
                p95 = MathF.Round(Q(0.95f), 3),
                p99 = MathF.Round(Q(0.99f), 3),
                max = MathF.Round(sorted[sorted.Count - 1], 3)
            };
        }
    }
}

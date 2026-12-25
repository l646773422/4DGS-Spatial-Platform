using System.Collections.Generic;
using UnityEngine;
using UnityEngine.XR;
using UnityEngine.XR.OpenXR;
using UnityEngine.XR.OpenXR.Features.Extensions.PerformanceSettings;

namespace Lumina.XR
{
    /// <summary>
    /// Configures OpenXR hardware acceleration on PICO (B3110 / PICO 4 Ultra) and Quest:
    /// - Hardware Vulkan Fixed/Eye-Tracked Foveated Rendering (XR_FB_foveation_vulkan + XR_META_foveation_eye_tracked)
    /// - GPU Boost / CPU SustainedHigh Performance Hints (XR_EXT_performance_settings)
    /// - 90Hz Display Refresh Rate via LuminaOpenXrHardwareFeature (XR_FB_display_refresh_rate)
    /// - Live SpaceWarp/Passthrough/6DoF/HandTracking telemetry for ADB hardware verification
    /// </summary>
    public sealed class PicoOpenXrBootstrap : MonoBehaviour
    {
        [Range(0f, 1f)]
        public float foveationLevel = 0.5f;
        public bool useNonUniformFoveation = true;

        public XrOriginRig xrOrigin;
        public OpenXrHandsBridge handsBridge;

        public string StatusSummary { get; private set; } = "Desktop (Non-XR)";

        private readonly List<XRDisplaySubsystem> _displays = new List<XRDisplaySubsystem>();
        private float _telemetryTimer;
        private float _fpsSmooth = 90f;

        private void Start()
        {
            ApplyXrSettings();
        }

        private void Update()
        {
            float dt = Time.unscaledDeltaTime;
            if (dt > 1e-5f) _fpsSmooth = Mathf.Lerp(_fpsSmooth, 1f / dt, 0.08f);

            if (!XRSettings.isDeviceActive) return;

            _telemetryTimer += dt;
            if (_telemetryTimer >= 5.0f)
            {
                _telemetryTimer = 0f;
                Vector3 hmdLocal = xrOrigin != null ? xrOrigin.LastHmdLocalPos : Vector3.zero;
                Vector3 eyeWorld = xrOrigin != null ? xrOrigin.WorldEyePosition : Vector3.zero;
                string originMode = xrOrigin != null ? xrOrigin.ActiveTrackingOrigin.ToString() : "None";
                bool hmdOk = xrOrigin != null && xrOrigin.HasHmdPose;
                bool handsRun = handsBridge != null && handsBridge.HandSubsystemRunning;
                bool handsTrk = handsBridge != null && handsBridge.AnyHandTracked;
                Debug.Log($"[Lumina.Telemetry] FPS={_fpsSmooth:F1} | Hz={LuminaOpenXrHardwareFeature.ActiveRefreshRateHz:F0} | 6DoF={hmdOk} ({originMode}) hmdLocal={hmdLocal:F2} eyeWorld={eyeWorld:F2} | Hands(run={handsRun},trk={handsTrk}) | FFR={foveationLevel:F2}");
            }
        }

        public void CycleFoveationLevel()
        {
            foveationLevel = foveationLevel < 0.2f ? 0.5f : (foveationLevel < 0.7f ? 0.85f : 0f);
            ApplyXrSettings();
        }

        public void ApplyXrSettings()
        {
            _displays.Clear();
            SubsystemManager.GetSubsystems(_displays);
            if (_displays.Count == 0 || !_displays[0].running)
            {
                StatusSummary = $"Desktop | {SystemInfo.graphicsDeviceType} ({SystemInfo.graphicsDeviceName})";
                return;
            }

            XRDisplaySubsystem display = _displays[0];
            display.foveatedRenderingLevel = foveationLevel;
            display.foveatedRenderingFlags = useNonUniformFoveation
                ? XRDisplaySubsystem.FoveatedRenderingFlags.GazeAllowed
                : XRDisplaySubsystem.FoveatedRenderingFlags.None;

            // Request SustainedHigh GPU & CPU clocks via XR_EXT_performance_settings so 90Hz + GPU 4DGS + Bloom stay silky
            bool gpuHigh = false;
            bool cpuHigh = false;
            try
            {
                gpuHigh = XrPerformanceSettingsFeature.SetPerformanceLevelHint(
                    PerformanceDomain.Gpu, PerformanceLevelHint.SustainedHigh);
                cpuHigh = XrPerformanceSettingsFeature.SetPerformanceLevelHint(
                    PerformanceDomain.Cpu, PerformanceLevelHint.SustainedHigh);
            }
            catch { }

            var hwFeat = OpenXRSettings.Instance != null
                ? OpenXRSettings.Instance.GetFeature<LuminaOpenXrHardwareFeature>()
                : null;
            hwFeat?.TryRequestBestRefreshRate(90f);

            string stereo = XRSettings.stereoRenderingMode.ToString();
            float hz = LuminaOpenXrHardwareFeature.ActiveRefreshRateHz;
            StatusSummary = $"OpenXR {stereo} | {SystemInfo.graphicsDeviceType} | {XRSettings.eyeTextureWidth}x{XRSettings.eyeTextureHeight}@{hz:F0}Hz | FFR={foveationLevel:F2} | Perf(GPU={gpuHigh},CPU={cpuHigh})";
            Debug.Log($"[Lumina.XR] {StatusSummary}");
        }
    }
}

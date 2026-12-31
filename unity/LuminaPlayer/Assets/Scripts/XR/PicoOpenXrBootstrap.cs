using System.Collections.Generic;
using Lumina.Core;
using UnityEngine;
using UnityEngine.Rendering;
using UnityEngine.Rendering.Universal;
using UnityEngine.XR;
using UnityEngine.XR.OpenXR;
using UnityEngine.XR.OpenXR.Features.Extensions.PerformanceSettings;

namespace Lumina.XR
{
    /// <summary>
    /// Configures OpenXR hardware acceleration on PICO (B3110 Space Pro / PICO 4 Ultra) and Quest,
    /// aligned with SpatialSystemEnv.apk visual stability & sharpness:
    /// - 4x MSAA + hardware AlphaToMask (Alpha-to-Coverage) + ForceEnable 16x Anisotropic Filtering
    /// - Native 1.00x eyeTextureResolutionScale + gentle 0.25 SRPFoveation (GazeAllowed when eye tracking available)
    /// - Disables mobile HDR + full-screen Bloom and activates lightweight inline Filmic highlight soft-shoulder
    /// - GPU/CPU SustainedHigh Performance Hints (XR_EXT_performance_settings)
    /// - 72Hz stable Display Refresh Rate (XR_FB_display_refresh_rate) + Display P3 Color Space + Compositor SS
    /// - Live rolling P50/P95 CPU/GPU & 6DoF/HandTracking telemetry for ADB profiling
    /// </summary>
    public sealed class PicoOpenXrBootstrap : MonoBehaviour
    {
        [Range(0f, 1f)]
        public float foveationLevel = 0.25f;
        [Range(0.6f, 1.25f)]
        public float xrEyeResolutionScale = 1.00f;
        public bool useNonUniformFoveation = true;

        public XrOriginRig xrOrigin;
        public OpenXrHandsBridge handsBridge;

        public string StatusSummary { get; private set; } = "Desktop (Non-XR)";
        public float ActiveInlineToneMap { get; private set; }
        public float ActiveGlobalMipBiasOffset { get; private set; }
        public string ActiveFoveationApiName { get; private set; } = "None";
        public float ActiveNearClipPlane => Camera.main != null ? Camera.main.nearClipPlane : OpenXrCompositionPolicy.MainCameraNearClipPlaneMeters;

        private static readonly int IdLuminaInlineToneMap = Shader.PropertyToID("_LuminaInlineToneMap");
        private static readonly int IdLuminaGlobalMipBiasOffset = Shader.PropertyToID("_LuminaGlobalMipBiasOffset");

        private readonly List<XRDisplaySubsystem> _displays = new List<XRDisplaySubsystem>();
        private readonly FrameTiming[] _timings = new FrameTiming[2];
        private readonly List<float> _windowCpuMs = new List<float>(512);
        private readonly List<float> _windowGpuMs = new List<float>(512);
        private float _telemetryTimer;
        private float _fpsSmooth = 90f;
        private int _frameCounter;

        private void Awake()
        {
            ApplyMobileGraphicsProfile();
        }

        private void Start()
        {
            ApplyMobileGraphicsProfile();
            ApplyXrSettings();
        }

        private void Update()
        {
            float dt = Time.unscaledDeltaTime;
            if (dt > 1e-5f) _fpsSmooth = Mathf.Lerp(_fpsSmooth, 1f / dt, 0.08f);

            if (!XRSettings.isDeviceActive) return;

            _frameCounter++;
            if ((_frameCounter & 3) == 0)
            {
                FrameTimingManager.CaptureFrameTimings();
                if (FrameTimingManager.GetLatestTimings(1, _timings) > 0)
                {
                    if (_timings[0].cpuFrameTime > 0.01) _windowCpuMs.Add((float)_timings[0].cpuFrameTime);
                    if (_timings[0].gpuFrameTime > 0.01) _windowGpuMs.Add((float)_timings[0].gpuFrameTime);
                }
            }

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
                string perf = FormatPerfWindow();
                Debug.Log($"[Lumina.Telemetry] FPS={_fpsSmooth:F1} | Hz={LuminaOpenXrHardwareFeature.ActiveRefreshRateHz:F0} | {perf} | 6DoF={hmdOk} ({originMode}) eyeWorld={eyeWorld:F2} | Hands(run={handsRun},trk={handsTrk}) | Scale={XRSettings.eyeTextureResolutionScale:F2} FFR={foveationLevel:F2} FovAPI={ActiveFoveationApiName} CompSS={LuminaOpenXrHardwareFeature.CompositionSuperSamplingActive} ToneMap={ActiveInlineToneMap:F0} MipOff={ActiveGlobalMipBiasOffset:+0.00;-0.00;0.00}");
            }
        }

        private string FormatPerfWindow()
        {
            float cpuP50 = Percentile(_windowCpuMs, 0.50f);
            float cpuP95 = Percentile(_windowCpuMs, 0.95f);
            float gpuP50 = Percentile(_windowGpuMs, 0.50f);
            float gpuP95 = Percentile(_windowGpuMs, 0.95f);
            _windowCpuMs.Clear();
            _windowGpuMs.Clear();
            return $"CPU={cpuP50:F1}/{cpuP95:F1}ms GPU={gpuP50:F1}/{gpuP95:F1}ms";
        }

        private static float Percentile(List<float> list, float p)
        {
            if (list.Count == 0) return 0f;
            list.Sort();
            int idx = Mathf.Clamp((int)((list.Count - 1) * p), 0, list.Count - 1);
            return list[idx];
        }

        private void ApplyMobileGraphicsProfile()
        {
            QualitySettings.anisotropicFiltering = AnisotropicFiltering.ForceEnable;
            if (Camera.main != null)
            {
                Camera.main.nearClipPlane = OpenXrCompositionPolicy.MainCameraNearClipPlaneMeters;
                if (Camera.main.farClipPlane < 220f) Camera.main.farClipPlane = 220f;
            }

            if (!Application.isMobilePlatform && !XRSettings.isDeviceActive)
            {
                ActiveInlineToneMap = 0f;
                ActiveGlobalMipBiasOffset = 0f;
                Shader.SetGlobalFloat(IdLuminaInlineToneMap, 0f);
                Shader.SetGlobalFloat(IdLuminaGlobalMipBiasOffset, 0f);
                return;
            }

            // Keep user-configured MSAA (default 4x), disable mobile HDR + full-screen Bloom + unused shadow map,
            // and activate lightweight inline Filmic highlight soft-shoulder in Lumina/SpatialEnvUnlit.
            if (GraphicsSettings.currentRenderPipeline is UniversalRenderPipelineAsset urp)
            {
                urp.msaaSampleCount = _configuredMsaaSamples;
                urp.supportsHDR = false;
                urp.shadowDistance = 0f;
            }
            if (Camera.main != null)
            {
                Camera.main.allowHDR = false;
                var camData = Camera.main.GetComponent<UniversalAdditionalCameraData>();
                if (camData != null)
                {
                    camData.renderPostProcessing = false;
                    camData.antialiasing = AntialiasingMode.None;
                }
            }
            var volumes = FindObjectsByType<Volume>(FindObjectsSortMode.None);
            for (int i = 0; i < volumes.Length; i++)
            {
                if (volumes[i] != null) volumes[i].enabled = false;
            }

            ActiveInlineToneMap = 1f;
            ActiveGlobalMipBiasOffset = SpatialEnvStageRegistry.ResolveDynamicMipBiasOffset(true, xrEyeResolutionScale);
            Shader.SetGlobalFloat(IdLuminaInlineToneMap, ActiveInlineToneMap);
            Shader.SetGlobalFloat(IdLuminaGlobalMipBiasOffset, ActiveGlobalMipBiasOffset);
        }

        private bool _hasExplicitQualityOverride;
        private int _configuredMsaaSamples = 4;

        public void ApplyQualitySettings(GraphicsQualitySettings settings)
        {
            settings = GraphicsQualityConfig.Normalize(settings);
            _hasExplicitQualityOverride = true;
            xrEyeResolutionScale = Mathf.Clamp(settings.RenderScale, 0.6f, 1.25f);
            foveationLevel = GraphicsQualityConfig.FoveationTierToLevel(settings.Foveation);
            _configuredMsaaSamples = GraphicsQualityConfig.SnapMsaa(settings.MsaaSamples);

            if (GraphicsSettings.currentRenderPipeline is UniversalRenderPipelineAsset urp)
            {
                urp.msaaSampleCount = _configuredMsaaSamples;
                if (!XRSettings.isDeviceActive)
                {
                    // On PC desktop, keep Balanced & High crisp at native 1.0x renderScale (avoiding 0.85x upscale jaggies);
                    // still honor explicit Low (<0.80) scale for performance testing.
                    urp.renderScale = xrEyeResolutionScale >= 0.82f ? Mathf.Max(1.0f, xrEyeResolutionScale) : xrEyeResolutionScale;
                }
            }
            QualitySettings.antiAliasing = _configuredMsaaSamples <= 1 ? 0 : _configuredMsaaSamples;
            if (!XRSettings.isDeviceActive && !Application.isMobilePlatform && Camera.main != null)
            {
                var camData = Camera.main.GetComponent<UniversalAdditionalCameraData>();
                if (camData != null)
                {
                    camData.antialiasing = _configuredMsaaSamples >= 2
                        ? AntialiasingMode.SubpixelMorphologicalAntiAliasing
                        : AntialiasingMode.None;
                    camData.antialiasingQuality = AntialiasingQuality.High;
                }
            }

            ApplyXrSettings();
            Debug.Log($"[Lumina.Quality] Applied real-time graphics: scale={xrEyeResolutionScale:F2} msaa={_configuredMsaaSamples}x ffr={foveationLevel:F2} (xr={XRSettings.isDeviceActive})");
        }

        public void SetStageRenderProfile(bool isSpatialEnvUnlit)
        {
            if (_hasExplicitQualityOverride) return;
            // Keep PICO 72Hz sharp & anti-shimmer at native 1.00x + gentle 0.25 foveation
            float targetScale = 1.00f;
            float targetFfr = isSpatialEnvUnlit ? 0.25f : 0.30f;
            if (Mathf.Abs(xrEyeResolutionScale - targetScale) > 0.01f || Mathf.Abs(foveationLevel - targetFfr) > 0.01f)
            {
                xrEyeResolutionScale = targetScale;
                foveationLevel = targetFfr;
                ApplyXrSettings();
            }
        }

        public void CycleFoveationLevel()
        {
            foveationLevel = foveationLevel < 0.1f ? 0.25f : (foveationLevel < 0.30f ? 0.40f : (foveationLevel < 0.50f ? 0.65f : 0f));
            ApplyXrSettings();
        }

        public void ApplyXrSettings()
        {
            _displays.Clear();
            SubsystemManager.GetSubsystems(_displays);
            if (_displays.Count == 0 || !_displays[0].running)
            {
                ApplyMobileGraphicsProfile();
                StatusSummary = $"Desktop | {SystemInfo.graphicsDeviceType} ({SystemInfo.graphicsDeviceName})";
                return;
            }

            ApplyMobileGraphicsProfile();
            XRSettings.eyeTextureResolutionScale = Mathf.Clamp(xrEyeResolutionScale, 0.6f, 1.25f);

            XRDisplaySubsystem display = _displays[0];
            display.foveatedRenderingLevel = foveationLevel;
            display.foveatedRenderingFlags = useNonUniformFoveation
                ? XRDisplaySubsystem.FoveatedRenderingFlags.GazeAllowed
                : XRDisplaySubsystem.FoveatedRenderingFlags.None;

            // Request SustainedHigh GPU & CPU clocks via XR_EXT_performance_settings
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
            hwFeat?.TryRequestBestRefreshRate(OpenXrCompositionPolicy.PreferredMobileRefreshRateHz);
            hwFeat?.TryRequestWideColorSpace();

            ActiveFoveationApiName = OpenXRSettings.Instance != null
                ? OpenXRSettings.Instance.foveatedRenderingApi.ToString()
                : "None";

            string stereo = XRSettings.stereoRenderingMode.ToString();
            float hz = LuminaOpenXrHardwareFeature.ActiveRefreshRateHz;
            int msaa = GraphicsSettings.currentRenderPipeline is UniversalRenderPipelineAsset u ? u.msaaSampleCount : 4;
            bool hdr = GraphicsSettings.currentRenderPipeline is UniversalRenderPipelineAsset u2 && u2.supportsHDR;
            string cs = LuminaOpenXrHardwareFeature.ActiveColorSpaceName;
            bool etfr = LuminaOpenXrHardwareFeature.EyeTrackedFoveationAvailable;
            bool eyeGaze = LuminaOpenXrHardwareFeature.EyeGazeExtensionEnabled;
            bool compSs = LuminaOpenXrHardwareFeature.CompositionSuperSamplingActive;
            bool ptExt = LuminaOpenXrHardwareFeature.PassthroughExtensionEnabled;
            bool ptAb = LuminaOpenXrHardwareFeature.AlphaBlendSupported;
            StatusSummary = $"OpenXR {stereo} | {SystemInfo.graphicsDeviceType} | {XRSettings.eyeTextureWidth}x{XRSettings.eyeTextureHeight}@{hz:F0}Hz | Scale={XRSettings.eyeTextureResolutionScale:F2} MSAA={msaa}x HDR={hdr} InlineTM={ActiveInlineToneMap:F0} MipOff={ActiveGlobalMipBiasOffset:+0.00;-0.00;0.00} Near={ActiveNearClipPlane:F2} | FFR={foveationLevel:F2}({ActiveFoveationApiName},ETFR={etfr},EyeGaze={eyeGaze}) CompSS={compSs} CS={cs} PT(fb={ptExt},ab={ptAb}) | Perf(GPU={gpuHigh},CPU={cpuHigh})";
            Debug.Log($"[Lumina.XR] {StatusSummary}");
        }
    }
}

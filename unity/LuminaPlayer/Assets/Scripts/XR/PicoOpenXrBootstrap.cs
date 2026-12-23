using System.Collections.Generic;
using UnityEngine;
using UnityEngine.XR;

namespace Lumina.XR
{
    /// <summary>
    /// Configures OpenXR display features on PICO (B3110 / PICO 4 Ultra) and Quest:
    /// hardware Fixed Foveated Rendering (FFR), Vulkan single-pass stereo telemetry,
    /// and target refresh rate selection.
    /// </summary>
    public sealed class PicoOpenXrBootstrap : MonoBehaviour
    {
        [Range(0f, 1f)]
        public float foveationLevel = 0.5f;
        public bool useNonUniformFoveation = true;

        public string StatusSummary { get; private set; } = "Desktop (Non-XR)";

        private readonly List<XRDisplaySubsystem> _displays = new List<XRDisplaySubsystem>();

        private void Start()
        {
            ApplyXrSettings();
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

            string stereo = XRSettings.stereoRenderingMode.ToString();
            StatusSummary = $"OpenXR {stereo} | {SystemInfo.graphicsDeviceType} | {XRSettings.eyeTextureWidth}x{XRSettings.eyeTextureHeight} | FFR={foveationLevel:F2}";
            Debug.Log($"[Lumina.XR] {StatusSummary}");
        }
    }
}

using System;
using System.Runtime.InteropServices;
using UnityEngine;
using UnityEngine.XR.OpenXR;
using UnityEngine.XR.OpenXR.Features;
#if UNITY_EDITOR
using UnityEditor;
using UnityEditor.XR.OpenXR.Features;
#endif

namespace Lumina.XR
{
    /// <summary>
    /// Enables optional PICO / Meta OpenXR hardware extensions (XR_FB_display_refresh_rate)
    /// to lock native 90Hz display refresh rate and report live XR_FB_space_warp / XR_FB_passthrough availability.
    /// Safe no-op on runtimes that do not advertise the extension.
    /// </summary>
#if UNITY_EDITOR
    [OpenXRFeature(
        UiName = "Lumina PICO Hardware Refresh Rate & Color Space",
        BuildTargetGroups = new[] { BuildTargetGroup.Android },
        Company = "i3DV",
        Desc = "Requests 90Hz display refresh rate (XR_FB_display_refresh_rate) and Display P3 color gamut (XR_FB_color_space) on PICO / Meta OpenXR runtimes.",
        OpenxrExtensionStrings = "XR_FB_display_refresh_rate XR_FB_color_space",
        Version = "1.1.0",
        Required = false,
        FeatureId = featureId
    )]
#endif
    public sealed class LuminaOpenXrHardwareFeature : OpenXRFeature
    {
        public const string featureId = "com.i3dv.lumina.openxr.hardware";
        private const string ExtDisplayRefreshRate = "XR_FB_display_refresh_rate";
        private const string ExtColorSpace = "XR_FB_color_space";

        // XrColorSpaceFB enum values from Khronos OpenXR specification
        private const int XrColorSpaceRec709Fb = 2;
        private const int XrColorSpaceP3Fb = 6;
        private const int XrColorSpaceAdobeRgbFb = 7;

        public static float ActiveRefreshRateHz { get; private set; }
        public static bool DisplayRefreshRateExtensionEnabled { get; private set; }
        public static bool ColorSpaceExtensionEnabled { get; private set; }
        public static string ActiveColorSpaceName { get; private set; } = "Default";
        public static bool SpaceWarpExtensionAvailable { get; private set; }
        public static bool EyeTrackedFoveationAvailable { get; private set; }

        [UnmanagedFunctionPointer(CallingConvention.Cdecl)]
        private delegate int XrEnumerateDisplayRefreshRatesFB(
            ulong session,
            uint displayRefreshRateCapacityInput,
            out uint displayRefreshRateCountOutput,
            [Out] float[] displayRefreshRates);

        [UnmanagedFunctionPointer(CallingConvention.Cdecl)]
        private delegate int XrRequestDisplayRefreshRateFB(ulong session, float displayRefreshRate);

        [UnmanagedFunctionPointer(CallingConvention.Cdecl)]
        private delegate int XrGetDisplayRefreshRateFB(ulong session, out float displayRefreshRate);

        [UnmanagedFunctionPointer(CallingConvention.Cdecl)]
        private delegate int XrEnumerateColorSpacesFB(
            ulong session,
            uint colorSpaceCapacityInput,
            out uint colorSpaceCountOutput,
            [Out] int[] colorSpaces);

        [UnmanagedFunctionPointer(CallingConvention.Cdecl)]
        private delegate int XrSetColorSpaceFB(ulong session, int colorSpace);

        private XrEnumerateDisplayRefreshRatesFB _fnEnumerate;
        private XrRequestDisplayRefreshRateFB _fnRequest;
        private XrGetDisplayRefreshRateFB _fnGet;
        private XrEnumerateColorSpacesFB _fnEnumColorSpaces;
        private XrSetColorSpaceFB _fnSetColorSpace;
        private ulong _session;

        protected override bool OnInstanceCreate(ulong xrInstance)
        {
            DisplayRefreshRateExtensionEnabled = OpenXRRuntime.IsExtensionEnabled(ExtDisplayRefreshRate);
            ColorSpaceExtensionEnabled = OpenXRRuntime.IsExtensionEnabled(ExtColorSpace);
            SpaceWarpExtensionAvailable = OpenXRRuntime.IsExtensionEnabled("XR_FB_space_warp");
            EyeTrackedFoveationAvailable =
                OpenXRRuntime.IsExtensionEnabled("XR_META_foveation_eye_tracked") ||
                OpenXRRuntime.IsExtensionEnabled("XR_FB_eye_tracking_social");

            if (DisplayRefreshRateExtensionEnabled)
            {
                _fnEnumerate = GetDelegate<XrEnumerateDisplayRefreshRatesFB>(xrInstance, "xrEnumerateDisplayRefreshRatesFB");
                _fnRequest = GetDelegate<XrRequestDisplayRefreshRateFB>(xrInstance, "xrRequestDisplayRefreshRateFB");
                _fnGet = GetDelegate<XrGetDisplayRefreshRateFB>(xrInstance, "xrGetDisplayRefreshRateFB");
            }
            if (ColorSpaceExtensionEnabled)
            {
                _fnEnumColorSpaces = GetDelegate<XrEnumerateColorSpacesFB>(xrInstance, "xrEnumerateColorSpacesFB");
                _fnSetColorSpace = GetDelegate<XrSetColorSpaceFB>(xrInstance, "xrSetColorSpaceFB");
            }
            Debug.Log($"[Lumina.XR] Extensions: RefreshRate={DisplayRefreshRateExtensionEnabled}, ColorSpace={ColorSpaceExtensionEnabled}, ETFR={EyeTrackedFoveationAvailable}, SpaceWarp={SpaceWarpExtensionAvailable}");
            return true;
        }

        protected override void OnSessionCreate(ulong xrSession)
        {
            _session = xrSession;
            TryRequestBestRefreshRate(90f);
            TryRequestWideColorSpace();
        }

        protected override void OnSessionBegin(ulong xrSession)
        {
            _session = xrSession;
            TryRequestBestRefreshRate(90f);
            TryRequestWideColorSpace();
        }

        public void TryRequestWideColorSpace()
        {
            if (!ColorSpaceExtensionEnabled || _session == 0 || _fnEnumColorSpaces == null || _fnSetColorSpace == null)
                return;

            try
            {
                if (_fnEnumColorSpaces(_session, 0, out uint count, null) != 0 || count == 0)
                    return;
                var spaces = new int[count];
                if (_fnEnumColorSpaces(_session, count, out count, spaces) != 0)
                    return;

                // Prefer Display P3 (matches SpatialSystemEnv.apk SRGB_DISPLAY_P3 textures), fallback to Rec.709
                int chosen = -1;
                for (int i = 0; i < count; i++)
                {
                    if (spaces[i] == XrColorSpaceP3Fb) { chosen = XrColorSpaceP3Fb; break; }
                }
                if (chosen < 0)
                {
                    for (int i = 0; i < count; i++)
                    {
                        if (spaces[i] == XrColorSpaceRec709Fb) { chosen = XrColorSpaceRec709Fb; break; }
                    }
                }
                if (chosen < 0) return;

                int res = _fnSetColorSpace(_session, chosen);
                ActiveColorSpaceName = chosen == XrColorSpaceP3Fb ? "DisplayP3" : (chosen == XrColorSpaceRec709Fb ? "Rec709" : $"CS({chosen})");
                Debug.Log($"[Lumina.XR] ColorSpace requested={ActiveColorSpaceName} (res={res}), supported=[{string.Join(",", spaces)}]");
            }
            catch (Exception ex)
            {
                Debug.LogWarning($"[Lumina.XR] ColorSpace query note: {ex.Message}");
            }
        }

        public void TryRequestBestRefreshRate(float preferredHz = 90f)
        {
            if (!DisplayRefreshRateExtensionEnabled || _session == 0 || _fnEnumerate == null || _fnRequest == null)
                return;

            try
            {
                if (_fnEnumerate(_session, 0, out uint count, null) != 0 || count == 0)
                    return;

                var rates = new float[count];
                if (_fnEnumerate(_session, count, out count, rates) != 0)
                    return;

                float chosen = rates[0];
                float bestDiff = Mathf.Abs(chosen - preferredHz);
                for (int i = 1; i < count; i++)
                {
                    float diff = Mathf.Abs(rates[i] - preferredHz);
                    if (diff < bestDiff)
                    {
                        bestDiff = diff;
                        chosen = rates[i];
                    }
                }

                int res = _fnRequest(_session, chosen);
                if (_fnGet != null && _fnGet(_session, out float cur) == 0)
                    ActiveRefreshRateHz = cur;
                else
                    ActiveRefreshRateHz = chosen;

                Debug.Log($"[Lumina.XR] DisplayRefreshRate requested={chosen:F0}Hz (res={res}), active={ActiveRefreshRateHz:F0}Hz, supported=[{string.Join(",", rates)}]");
            }
            catch (Exception ex)
            {
                Debug.LogWarning($"[Lumina.XR] DisplayRefreshRate query note: {ex.Message}");
            }
        }

        [UnmanagedFunctionPointer(CallingConvention.Cdecl)]
        private delegate int PfnXrGetInstanceProcAddr(
            ulong instance,
            [MarshalAs(UnmanagedType.LPStr)] string name,
            out IntPtr function);

        private static T GetDelegate<T>(ulong xrInstance, string fnName) where T : Delegate
        {
            IntPtr procAddrFnPtr = xrGetInstanceProcAddr;
            if (procAddrFnPtr == IntPtr.Zero || xrInstance == 0) return null;
            try
            {
                var getProcAddr = Marshal.GetDelegateForFunctionPointer<PfnXrGetInstanceProcAddr>(procAddrFnPtr);
                if (getProcAddr(xrInstance, fnName, out IntPtr ptr) == 0 && ptr != IntPtr.Zero)
                    return Marshal.GetDelegateForFunctionPointer<T>(ptr);
            }
            catch { }
            return null;
        }
    }
}

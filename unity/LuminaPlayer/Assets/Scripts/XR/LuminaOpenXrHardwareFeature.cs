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
        UiName = "Lumina PICO Hardware Refresh Rate",
        BuildTargetGroups = new[] { BuildTargetGroup.Android },
        Company = "i3DV",
        Desc = "Requests 90Hz display refresh rate via XR_FB_display_refresh_rate on PICO / Meta OpenXR runtimes.",
        OpenxrExtensionStrings = "XR_FB_display_refresh_rate",
        Version = "1.0.0",
        Required = false,
        FeatureId = featureId
    )]
#endif
    public sealed class LuminaOpenXrHardwareFeature : OpenXRFeature
    {
        public const string featureId = "com.i3dv.lumina.openxr.hardware";
        private const string ExtDisplayRefreshRate = "XR_FB_display_refresh_rate";

        public static float ActiveRefreshRateHz { get; private set; }
        public static bool DisplayRefreshRateExtensionEnabled { get; private set; }
        public static bool SpaceWarpExtensionAvailable { get; private set; }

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

        private XrEnumerateDisplayRefreshRatesFB _fnEnumerate;
        private XrRequestDisplayRefreshRateFB _fnRequest;
        private XrGetDisplayRefreshRateFB _fnGet;
        private ulong _session;

        protected override bool OnInstanceCreate(ulong xrInstance)
        {
            DisplayRefreshRateExtensionEnabled = OpenXRRuntime.IsExtensionEnabled(ExtDisplayRefreshRate);
            SpaceWarpExtensionAvailable = OpenXRRuntime.IsExtensionEnabled("XR_FB_space_warp");

            if (DisplayRefreshRateExtensionEnabled)
            {
                _fnEnumerate = GetDelegate<XrEnumerateDisplayRefreshRatesFB>(xrInstance, "xrEnumerateDisplayRefreshRatesFB");
                _fnRequest = GetDelegate<XrRequestDisplayRefreshRateFB>(xrInstance, "xrRequestDisplayRefreshRateFB");
                _fnGet = GetDelegate<XrGetDisplayRefreshRateFB>(xrInstance, "xrGetDisplayRefreshRateFB");
            }
            return true;
        }

        protected override void OnSessionCreate(ulong xrSession)
        {
            _session = xrSession;
            TryRequestBestRefreshRate(90f);
        }

        protected override void OnSessionBegin(ulong xrSession)
        {
            _session = xrSession;
            TryRequestBestRefreshRate(90f);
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

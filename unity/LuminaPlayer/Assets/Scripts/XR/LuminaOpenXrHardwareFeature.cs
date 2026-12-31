using System;
using System.Runtime.InteropServices;
using System.Threading;
using Lumina.Core;
using UnityEngine;
using UnityEngine.XR.OpenXR;
using UnityEngine.XR.OpenXR.Features;
using UnityEngine.XR.OpenXR.NativeTypes;
#if UNITY_EDITOR
using UnityEditor;
using UnityEditor.XR.OpenXR.Features;
#endif

namespace Lumina.XR
{
    /// <summary>
    /// Enables optional PICO / Meta OpenXR hardware extensions:
    /// - XR_FB_display_refresh_rate (72Hz stable refresh rate lock to prevent ATW shimmer)
    /// - XR_FB_color_space (Display P3 color gamut matching SpatialSystemEnv.apk)
    /// - XR_FB_passthrough + XrEnvironmentBlendMode.AlphaBlend (real VST MR passthrough)
    /// - XR_FB_composition_layer_settings (NORMAL_SUPER_SAMPLING only, sharpening strictly off)
    /// Safe no-op on runtimes or desktop hosts that do not advertise these extensions.
    /// </summary>
#if UNITY_EDITOR
    [OpenXRFeature(
        UiName = "Lumina PICO Hardware Refresh Rate, Color Space, Passthrough & Compositor SS",
        BuildTargetGroups = new[] { BuildTargetGroup.Android },
        Company = "i3DV",
        Desc = "Requests 72Hz stable refresh rate (XR_FB_display_refresh_rate), Display P3 gamut (XR_FB_color_space), MR VST passthrough (XR_FB_passthrough), and NORMAL_SUPER_SAMPLING compositor filtering (XR_FB_composition_layer_settings) on PICO / Meta OpenXR runtimes.",
        OpenxrExtensionStrings = "XR_FB_display_refresh_rate XR_FB_color_space XR_FB_passthrough XR_FB_composition_layer_settings",
        Version = "1.3.0",
        Required = false,
        FeatureId = featureId
    )]
#endif
    public sealed class LuminaOpenXrHardwareFeature : OpenXRFeature
    {
        public const string featureId = "com.i3dv.lumina.openxr.hardware";
        private const string ExtDisplayRefreshRate = "XR_FB_display_refresh_rate";
        private const string ExtColorSpace = "XR_FB_color_space";
        private const string ExtPassthrough = "XR_FB_passthrough";
        private const string ExtCompositionLayerSettings = OpenXrCompositionPolicy.ExtCompositionLayerSettings;

        // XrColorSpaceFB enum values from Khronos OpenXR specification
        private const int XrColorSpaceRec709Fb = 2;
        private const int XrColorSpaceP3Fb = 6;

        // Khronos OpenXR core, XR_FB_passthrough & XR_FB_composition_layer_settings constants
        private const uint XrTypeCompositionLayerProjection = 35u;
        private const uint XrTypePassthroughCreateInfoFb = 1000118001u;
        private const uint XrTypePassthroughLayerCreateInfoFb = 1000118002u;
        private const uint XrTypeCompositionLayerPassthroughFb = 1000118003u;
        private const uint XrTypeCompositionLayerSettingsFb = OpenXrCompositionPolicy.XrTypeCompositionLayerSettingsFb;
        private const int XrPassthroughLayerPurposeReconstructionFb = 0;
        private const ulong XrCompositionLayerBlendTextureSourceAlphaBit = 1UL << 1;
        private const int XrViewConfigurationPrimaryStereo = 2;
        private const int XrEnvironmentBlendModeAlphaBlendValue = 3;

        public static float ActiveRefreshRateHz { get; private set; }
        public static bool DisplayRefreshRateExtensionEnabled { get; private set; }
        public static bool ColorSpaceExtensionEnabled { get; private set; }
        public static string ActiveColorSpaceName { get; private set; } = "Default";
        public static bool PassthroughExtensionEnabled { get; private set; }
        public static bool AlphaBlendSupported { get; private set; }
        public static bool PassthroughActive { get; private set; }
        public static string PassthroughModeSummary { get; private set; } = "Off";
        public static bool SpaceWarpExtensionAvailable { get; private set; }
        public static bool EyeTrackedFoveationAvailable { get; private set; }
        public static bool EyeGazeExtensionEnabled { get; private set; }
        public static bool CompositionLayerSettingsExtensionEnabled { get; private set; }
        public static bool CompositionSuperSamplingActive =>
            CompositionLayerSettingsExtensionEnabled &&
            Volatile.Read(ref _injectCompLayerSettings) != 0 &&
            Volatile.Read(ref _compLayerSettingsFailed) == 0;

        [StructLayout(LayoutKind.Sequential)]
        private struct XrPassthroughCreateInfoFB
        {
            public uint Type;
            public IntPtr Next;
            public ulong Flags;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct XrPassthroughLayerCreateInfoFB
        {
            public uint Type;
            public IntPtr Next;
            public ulong Passthrough;
            public ulong Flags;
            public int Purpose;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct XrCompositionLayerBaseHeader
        {
            public uint Type;
            public IntPtr Next;
            public ulong LayerFlags;
            public ulong Space;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct XrCompositionLayerProjection
        {
            public uint Type;
            public IntPtr Next;
            public ulong LayerFlags;
            public ulong Space;
            public uint ViewCount;
            public IntPtr Views;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct XrCompositionLayerPassthroughFB
        {
            public uint Type;
            public IntPtr Next;
            public ulong Flags;
            public ulong Space;
            public ulong LayerHandle;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct XrCompositionLayerSettingsFB
        {
            public uint Type;
            public IntPtr Next;
            public ulong LayerFlags;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct XrFrameEndInfo
        {
            public uint Type;
            public IntPtr Next;
            public long DisplayTime;
            public int EnvironmentBlendMode;
            public uint LayerCount;
            public IntPtr Layers;
        }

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

        [UnmanagedFunctionPointer(CallingConvention.Cdecl)]
        private delegate int XrEnumerateEnvironmentBlendModes(
            ulong instance,
            ulong systemId,
            int viewConfigurationType,
            uint environmentBlendModeCapacityInput,
            out uint environmentBlendModeCountOutput,
            [Out] int[] environmentBlendModes);

        [UnmanagedFunctionPointer(CallingConvention.Cdecl)]
        private delegate int XrCreatePassthroughFB(
            ulong session,
            ref XrPassthroughCreateInfoFB createInfo,
            out ulong outPassthrough);

        [UnmanagedFunctionPointer(CallingConvention.Cdecl)]
        private delegate int XrDestroyPassthroughFB(ulong passthrough);

        [UnmanagedFunctionPointer(CallingConvention.Cdecl)]
        private delegate int XrPassthroughStartFB(ulong passthrough);

        [UnmanagedFunctionPointer(CallingConvention.Cdecl)]
        private delegate int XrPassthroughPauseFB(ulong passthrough);

        [UnmanagedFunctionPointer(CallingConvention.Cdecl)]
        private delegate int XrCreatePassthroughLayerFB(
            ulong session,
            ref XrPassthroughLayerCreateInfoFB createInfo,
            out ulong outLayer);

        [UnmanagedFunctionPointer(CallingConvention.Cdecl)]
        private delegate int XrDestroyPassthroughLayerFB(ulong layer);

        [UnmanagedFunctionPointer(CallingConvention.Cdecl)]
        private delegate int XrPassthroughLayerPauseFB(ulong layer);

        [UnmanagedFunctionPointer(CallingConvention.Cdecl)]
        private delegate int XrPassthroughLayerResumeFB(ulong layer);

        [UnmanagedFunctionPointer(CallingConvention.Cdecl)]
        private delegate int PfnXrGetInstanceProcAddrRaw(
            ulong instance,
            IntPtr namePtr,
            out IntPtr function);

        [UnmanagedFunctionPointer(CallingConvention.Cdecl)]
        private delegate int PfnXrEndFrame(ulong session, IntPtr frameEndInfo);

        [UnmanagedFunctionPointer(CallingConvention.Cdecl)]
        private delegate int PfnXrGetInstanceProcAddr(
            ulong instance,
            [MarshalAs(UnmanagedType.LPStr)] string name,
            out IntPtr function);

        // Static hook delegates kept alive for the lifetime of the process (IL2CPP AOT safe)
        private static readonly PfnXrGetInstanceProcAddrRaw HookedProcAddrDelegate = HookedGetInstanceProcAddr;
        private static readonly PfnXrEndFrame HookedEndFrameDelegate = HookedEndFrame;
        private static PfnXrGetInstanceProcAddrRaw _origProcAddr;
        private static PfnXrEndFrame _origEndFrame;
        private static IntPtr _hookedEndFramePtr;

        // Render-thread shared passthrough & compositor supersampling state (accessed via Volatile)
        private static int _injectPassthroughLayer;
        private static int _passthroughLayerInjectFailed;
        private static long _passthroughLayerHandleStatic;
        private static int _injectCompLayerSettings;
        private static int _compLayerSettingsFailed;
        private static long _compLayerSettingsFlagsStatic;

        private static LuminaOpenXrHardwareFeature _activeInstance;

        private XrEnumerateDisplayRefreshRatesFB _fnEnumerate;
        private XrRequestDisplayRefreshRateFB _fnRequest;
        private XrGetDisplayRefreshRateFB _fnGet;
        private XrEnumerateColorSpacesFB _fnEnumColorSpaces;
        private XrSetColorSpaceFB _fnSetColorSpace;
        private XrEnumerateEnvironmentBlendModes _fnEnumBlendModes;
        private XrCreatePassthroughFB _fnCreatePassthrough;
        private XrDestroyPassthroughFB _fnDestroyPassthrough;
        private XrPassthroughStartFB _fnStartPassthrough;
        private XrPassthroughPauseFB _fnPausePassthrough;
        private XrCreatePassthroughLayerFB _fnCreatePassthroughLayer;
        private XrDestroyPassthroughLayerFB _fnDestroyPassthroughLayer;
        private XrPassthroughLayerPauseFB _fnPausePassthroughLayer;
        private XrPassthroughLayerResumeFB _fnResumePassthroughLayer;

        private ulong _instance;
        private ulong _systemId;
        private ulong _session;
        private ulong _passthroughHandle;
        private ulong _passthroughLayerHandle;
        private bool _passthroughStarted;
        private bool _passthroughLayerResumed;
        private bool _desiredPassthrough;

        protected override IntPtr HookGetInstanceProcAddr(IntPtr func)
        {
            if (func == IntPtr.Zero || IntPtr.Size != 8)
                return func;
            try
            {
                _origProcAddr = Marshal.GetDelegateForFunctionPointer<PfnXrGetInstanceProcAddrRaw>(func);
                _hookedEndFramePtr = Marshal.GetFunctionPointerForDelegate(HookedEndFrameDelegate);
                return Marshal.GetFunctionPointerForDelegate(HookedProcAddrDelegate);
            }
            catch (Exception ex)
            {
                Debug.LogWarning($"[Lumina.XR] HookGetInstanceProcAddr fallback to native: {ex.Message}");
                return func;
            }
        }

        [AOT.MonoPInvokeCallback(typeof(PfnXrGetInstanceProcAddrRaw))]
        private static int HookedGetInstanceProcAddr(ulong instance, IntPtr namePtr, out IntPtr function)
        {
            function = IntPtr.Zero;
            var orig = _origProcAddr;
            if (orig == null) return -7; // XR_ERROR_FUNCTION_UNSUPPORTED

            int res = orig(instance, namePtr, out function);
            if (res == 0 && function != IntPtr.Zero && namePtr != IntPtr.Zero)
            {
                string fnName = Marshal.PtrToStringAnsi(namePtr);
                if (string.Equals(fnName, "xrEndFrame", StringComparison.Ordinal))
                {
                    _origEndFrame = Marshal.GetDelegateForFunctionPointer<PfnXrEndFrame>(function);
                    if (_hookedEndFramePtr != IntPtr.Zero)
                        function = _hookedEndFramePtr;
                }
            }
            return res;
        }

        [AOT.MonoPInvokeCallback(typeof(PfnXrEndFrame))]
        private static unsafe int HookedEndFrame(ulong session, IntPtr frameEndInfoPtr)
        {
            var orig = _origEndFrame;
            if (orig == null) return -7;
            if (frameEndInfoPtr == IntPtr.Zero) return orig(session, frameEndInfoPtr);

            bool wantPt = Volatile.Read(ref _injectPassthroughLayer) != 0 &&
                          Volatile.Read(ref _passthroughLayerInjectFailed) == 0;
            ulong ptLayerHandle = wantPt ? (ulong)Volatile.Read(ref _passthroughLayerHandleStatic) : 0UL;
            if (ptLayerHandle == 0UL) wantPt = false;

            bool wantSs = Volatile.Read(ref _injectCompLayerSettings) != 0 &&
                          Volatile.Read(ref _compLayerSettingsFailed) == 0;
            ulong ssFlags = wantSs
                ? ((ulong)Volatile.Read(ref _compLayerSettingsFlagsStatic) & ~OpenXrCompositionPolicy.ForbiddenSharpeningMask)
                : 0UL;
            if (ssFlags == 0UL) wantSs = false;

            if (!wantPt && !wantSs)
            {
                return orig(session, frameEndInfoPtr);
            }

            XrFrameEndInfo* origInfo = (XrFrameEndInfo*)frameEndInfoPtr;
            uint origCount = origInfo->LayerCount;
            uint maxOrig = wantPt ? 15u : 16u;
            if (origCount > maxOrig || (origCount > 0u && origInfo->Layers == IntPtr.Zero))
            {
                return orig(session, frameEndInfoPtr);
            }

            XrCompositionLayerPassthroughFB ptLayer = new XrCompositionLayerPassthroughFB
            {
                Type = XrTypeCompositionLayerPassthroughFb,
                Next = IntPtr.Zero,
                Flags = XrCompositionLayerBlendTextureSourceAlphaBit,
                Space = 0UL,
                LayerHandle = ptLayerHandle
            };

            IntPtr* layers = stackalloc IntPtr[16];
            XrCompositionLayerProjection* projCopies = stackalloc XrCompositionLayerProjection[4];
            XrCompositionLayerSettingsFB* ssCopies = stackalloc XrCompositionLayerSettingsFB[4];
            int projCopyCount = 0;
            int dstIdx = 0;
            bool anyModified = false;

            if (wantPt)
            {
                layers[dstIdx++] = (IntPtr)(&ptLayer);
                anyModified = true;
            }

            IntPtr* srcLayers = (IntPtr*)origInfo->Layers;
            for (int i = 0; i < (int)origCount; i++)
            {
                IntPtr srcPtr = srcLayers[i];
                if (srcPtr != IntPtr.Zero && projCopyCount < 4)
                {
                    XrCompositionLayerBaseHeader* hdr = (XrCompositionLayerBaseHeader*)srcPtr;
                    if (hdr->Type == XrTypeCompositionLayerProjection)
                    {
                        bool needAlpha = wantPt && (hdr->LayerFlags & XrCompositionLayerBlendTextureSourceAlphaBit) == 0;
                        if (needAlpha || wantSs)
                        {
                            projCopies[projCopyCount] = *(XrCompositionLayerProjection*)srcPtr;
                            if (needAlpha)
                                projCopies[projCopyCount].LayerFlags |= XrCompositionLayerBlendTextureSourceAlphaBit;
                            if (wantSs)
                            {
                                ssCopies[projCopyCount] = new XrCompositionLayerSettingsFB
                                {
                                    Type = XrTypeCompositionLayerSettingsFb,
                                    Next = projCopies[projCopyCount].Next,
                                    LayerFlags = ssFlags
                                };
                                projCopies[projCopyCount].Next = (IntPtr)(&ssCopies[projCopyCount]);
                            }
                            layers[dstIdx++] = (IntPtr)(&projCopies[projCopyCount]);
                            projCopyCount++;
                            anyModified = true;
                            continue;
                        }
                    }
                }
                layers[dstIdx++] = srcPtr;
            }

            if (!anyModified)
            {
                return orig(session, frameEndInfoPtr);
            }

            XrFrameEndInfo modInfo = *origInfo;
            modInfo.LayerCount = (uint)dstIdx;
            modInfo.Layers = (IntPtr)layers;

            int result = orig(session, (IntPtr)(&modInfo));
            if (result < 0)
            {
                // Transparent fallback: disable rejected layer injection and submit unmodified frame immediately
                if (wantSs) Volatile.Write(ref _compLayerSettingsFailed, 1);
                if (wantPt) Volatile.Write(ref _passthroughLayerInjectFailed, 1);
                return orig(session, frameEndInfoPtr);
            }
            return result;
        }

        protected override bool OnInstanceCreate(ulong xrInstance)
        {
            _activeInstance = this;
            _instance = xrInstance;
            Volatile.Write(ref _injectPassthroughLayer, 0);
            Volatile.Write(ref _passthroughLayerInjectFailed, 0);
            Volatile.Write(ref _passthroughLayerHandleStatic, 0L);

            DisplayRefreshRateExtensionEnabled = OpenXRRuntime.IsExtensionEnabled(ExtDisplayRefreshRate);
            ColorSpaceExtensionEnabled = OpenXRRuntime.IsExtensionEnabled(ExtColorSpace);
            PassthroughExtensionEnabled = OpenXRRuntime.IsExtensionEnabled(ExtPassthrough);
            CompositionLayerSettingsExtensionEnabled = OpenXRRuntime.IsExtensionEnabled(ExtCompositionLayerSettings);
            SpaceWarpExtensionAvailable = OpenXRRuntime.IsExtensionEnabled("XR_FB_space_warp");
            EyeGazeExtensionEnabled = OpenXRRuntime.IsExtensionEnabled("XR_EXT_eye_gaze_interaction");
            EyeTrackedFoveationAvailable =
                OpenXRRuntime.IsExtensionEnabled("XR_META_foveation_eye_tracked") ||
                OpenXRRuntime.IsExtensionEnabled("XR_FB_eye_tracking_social");

            ulong ssFlags = OpenXrCompositionPolicy.ResolveProjectionLayerSettingsFlags(
                CompositionLayerSettingsExtensionEnabled, enableSuperSampling: true);
            Volatile.Write(ref _compLayerSettingsFlagsStatic, (long)ssFlags);
            Volatile.Write(ref _compLayerSettingsFailed, 0);
            Volatile.Write(ref _injectCompLayerSettings, ssFlags != 0UL ? 1 : 0);

            _fnEnumBlendModes = GetDelegate<XrEnumerateEnvironmentBlendModes>(xrInstance, "xrEnumerateEnvironmentBlendModes");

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
            if (PassthroughExtensionEnabled)
            {
                _fnCreatePassthrough = GetDelegate<XrCreatePassthroughFB>(xrInstance, "xrCreatePassthroughFB");
                _fnDestroyPassthrough = GetDelegate<XrDestroyPassthroughFB>(xrInstance, "xrDestroyPassthroughFB");
                _fnStartPassthrough = GetDelegate<XrPassthroughStartFB>(xrInstance, "xrPassthroughStartFB");
                _fnPausePassthrough = GetDelegate<XrPassthroughPauseFB>(xrInstance, "xrPassthroughPauseFB");
                _fnCreatePassthroughLayer = GetDelegate<XrCreatePassthroughLayerFB>(xrInstance, "xrCreatePassthroughLayerFB");
                _fnDestroyPassthroughLayer = GetDelegate<XrDestroyPassthroughLayerFB>(xrInstance, "xrDestroyPassthroughLayerFB");
                _fnPausePassthroughLayer = GetDelegate<XrPassthroughLayerPauseFB>(xrInstance, "xrPassthroughLayerPauseFB");
                _fnResumePassthroughLayer = GetDelegate<XrPassthroughLayerResumeFB>(xrInstance, "xrPassthroughLayerResumeFB");
            }

            Debug.Log($"[Lumina.XR] Extensions: RefreshRate={DisplayRefreshRateExtensionEnabled}, ColorSpace={ColorSpaceExtensionEnabled}, PassthroughFB={PassthroughExtensionEnabled}, CompLayerSettings={CompositionLayerSettingsExtensionEnabled}(SS={ssFlags != 0UL}), EyeGaze={EyeGazeExtensionEnabled}, ETFR={EyeTrackedFoveationAvailable}, SpaceWarp={SpaceWarpExtensionAvailable}");
            return true;
        }

        protected override void OnSystemChange(ulong xrSystem)
        {
            _systemId = xrSystem;
            QuerySupportedBlendModes();
        }

        protected override void OnSessionCreate(ulong xrSession)
        {
            _session = xrSession;
            QuerySupportedBlendModes();
            TryRequestBestRefreshRate(OpenXrCompositionPolicy.PreferredMobileRefreshRateHz);
            TryRequestWideColorSpace();
        }

        protected override void OnSessionBegin(ulong xrSession)
        {
            _session = xrSession;
            TryRequestBestRefreshRate(OpenXrCompositionPolicy.PreferredMobileRefreshRateHz);
            TryRequestWideColorSpace();
            if (_desiredPassthrough)
                ApplyPassthroughState(true);
        }

        protected override void OnSessionEnd(ulong xrSession)
        {
            ShutdownPassthroughResources(resetDesired: false, allowBlendModeReset: true);
        }

        protected override void OnSessionDestroy(ulong xrSession)
        {
            // Never call SetEnvironmentBlendMode during session teardown — NativeConfig_SetEnvironmentBlendMode
            // dereferences the already-released native session pointer (SIGSEGV fault addr 0x1b4 on PICO exit).
            ShutdownPassthroughResources(resetDesired: true, allowBlendModeReset: false);
            _session = 0;
        }

        protected override void OnInstanceDestroy(ulong xrInstance)
        {
            ShutdownPassthroughResources(resetDesired: true, allowBlendModeReset: false);
            if (_activeInstance == this) _activeInstance = null;
            _instance = 0;
            _systemId = 0;
            _session = 0;
            PassthroughExtensionEnabled = false;
            AlphaBlendSupported = false;
            PassthroughActive = false;
            PassthroughModeSummary = "Off";
            CompositionLayerSettingsExtensionEnabled = false;
            EyeGazeExtensionEnabled = false;
            Volatile.Write(ref _injectCompLayerSettings, 0);
            Volatile.Write(ref _compLayerSettingsFlagsStatic, 0L);
        }

        /// <summary>
        /// Enables or disables physical OpenXR MR passthrough (XR_FB_passthrough and/or AlphaBlend VST).
        /// Safe no-op on desktop or runtimes without passthrough support (zero exceptions).
        /// </summary>
        public static bool SetPassthroughEnabled(bool enabled)
        {
            try
            {
                var inst = _activeInstance;
                if (inst == null && OpenXRSettings.Instance != null)
                {
                    inst = OpenXRSettings.Instance.GetFeature<LuminaOpenXrHardwareFeature>();
                }
                if (inst == null || !inst.enabled)
                {
                    PassthroughActive = false;
                    PassthroughModeSummary = enabled ? "Desktop/Non-XR" : "Off";
                    return false;
                }
                return inst.ApplyPassthroughState(enabled);
            }
            catch (Exception ex)
            {
                Debug.LogWarning($"[Lumina.XR] SetPassthroughEnabled({enabled}) graceful fallback: {ex.Message}");
                PassthroughActive = false;
                PassthroughModeSummary = "ErrorFallback";
                return false;
            }
        }

        private bool ApplyPassthroughState(bool enabled)
        {
            _desiredPassthrough = enabled;
            if (_session == 0)
            {
                PassthroughActive = false;
                PassthroughModeSummary = enabled ? "PendingSession" : "Off";
                return false;
            }

            if (!enabled)
            {
                Volatile.Write(ref _injectPassthroughLayer, 0);
                if (PassthroughExtensionEnabled)
                {
                    if (_passthroughLayerHandle != 0 && _passthroughLayerResumed && _fnPausePassthroughLayer != null)
                    {
                        _fnPausePassthroughLayer(_passthroughLayerHandle);
                        _passthroughLayerResumed = false;
                    }
                    if (_passthroughHandle != 0 && _passthroughStarted && _fnPausePassthrough != null)
                    {
                        _fnPausePassthrough(_passthroughHandle);
                        _passthroughStarted = false;
                    }
                }
                if (AlphaBlendSupported)
                {
                    SetEnvironmentBlendMode(XrEnvironmentBlendMode.Opaque);
                }
                PassthroughActive = false;
                PassthroughModeSummary = "Off";
                Debug.Log("[Lumina.XR] MR Passthrough -> OFF (Opaque)");
                return true;
            }

            bool fbReady = false;
            if (PassthroughExtensionEnabled &&
                _fnCreatePassthrough != null && _fnStartPassthrough != null &&
                _fnCreatePassthroughLayer != null && _fnResumePassthroughLayer != null)
            {
                if (_passthroughHandle == 0)
                {
                    var createInfo = new XrPassthroughCreateInfoFB
                    {
                        Type = XrTypePassthroughCreateInfoFb,
                        Next = IntPtr.Zero,
                        Flags = 0UL
                    };
                    int resCreate = _fnCreatePassthrough(_session, ref createInfo, out ulong pt);
                    if (resCreate == 0 && pt != 0)
                    {
                        _passthroughHandle = pt;
                    }
                    else
                    {
                        Debug.LogWarning($"[Lumina.XR] xrCreatePassthroughFB failed (res={resCreate})");
                    }
                }

                if (_passthroughHandle != 0 && _passthroughLayerHandle == 0)
                {
                    var layerInfo = new XrPassthroughLayerCreateInfoFB
                    {
                        Type = XrTypePassthroughLayerCreateInfoFb,
                        Next = IntPtr.Zero,
                        Passthrough = _passthroughHandle,
                        Flags = 0UL,
                        Purpose = XrPassthroughLayerPurposeReconstructionFb
                    };
                    int resLayer = _fnCreatePassthroughLayer(_session, ref layerInfo, out ulong layer);
                    if (resLayer == 0 && layer != 0)
                    {
                        _passthroughLayerHandle = layer;
                        Volatile.Write(ref _passthroughLayerHandleStatic, (long)layer);
                    }
                    else
                    {
                        Debug.LogWarning($"[Lumina.XR] xrCreatePassthroughLayerFB failed (res={resLayer})");
                    }
                }

                if (_passthroughHandle != 0 && _passthroughLayerHandle != 0)
                {
                    int rStart = _passthroughStarted ? 0 : _fnStartPassthrough(_passthroughHandle);
                    if (rStart == 0) _passthroughStarted = true;
                    int rResume = _passthroughLayerResumed ? 0 : _fnResumePassthroughLayer(_passthroughLayerHandle);
                    if (rResume == 0) _passthroughLayerResumed = true;
                    fbReady = _passthroughStarted && _passthroughLayerResumed;
                    if (!fbReady)
                    {
                        Debug.LogWarning($"[Lumina.XR] XR_FB_passthrough start/resume incomplete (start={rStart}, resume={rResume})");
                    }
                }
            }

            bool blendSwitched = false;
            if (AlphaBlendSupported)
            {
                SetEnvironmentBlendMode(XrEnvironmentBlendMode.AlphaBlend);
                blendSwitched = true;
            }

            // Submit XrCompositionLayerPassthroughFB underlay when XR_FB_passthrough is running
            // (with automatic retry-without-layer fallback inside HookedEndFrame if runtime only needs AlphaBlend).
            if (fbReady)
            {
                Volatile.Write(ref _passthroughLayerInjectFailed, 0);
                Volatile.Write(ref _injectPassthroughLayer, 1);
            }

            PassthroughActive = fbReady || blendSwitched;
            PassthroughModeSummary = (fbReady && blendSwitched) ? "XR_FB_passthrough+AlphaBlend"
                : fbReady ? "XR_FB_passthrough"
                : blendSwitched ? "AlphaBlend"
                : "Unsupported";
            Debug.Log($"[Lumina.XR] MR Passthrough -> ON ({PassthroughModeSummary}, active={PassthroughActive})");
            return PassthroughActive;
        }

        private void QuerySupportedBlendModes()
        {
            AlphaBlendSupported = false;
            if (_instance == 0 || _systemId == 0 || _fnEnumBlendModes == null)
                return;

            try
            {
                if (_fnEnumBlendModes(_instance, _systemId, XrViewConfigurationPrimaryStereo, 0, out uint count, null) != 0 || count == 0)
                    return;
                var modes = new int[count];
                if (_fnEnumBlendModes(_instance, _systemId, XrViewConfigurationPrimaryStereo, count, out count, modes) != 0)
                    return;

                for (int i = 0; i < count; i++)
                {
                    if (modes[i] == XrEnvironmentBlendModeAlphaBlendValue)
                    {
                        AlphaBlendSupported = true;
                        break;
                    }
                }
                Debug.Log($"[Lumina.XR] EnvironmentBlendModes=[{string.Join(",", modes)}], AlphaBlendSupported={AlphaBlendSupported}");
            }
            catch (Exception ex)
            {
                Debug.LogWarning($"[Lumina.XR] EnvironmentBlendMode query note: {ex.Message}");
            }
        }

        private void ShutdownPassthroughResources(bool resetDesired, bool allowBlendModeReset)
        {
            bool wasActive = PassthroughActive;
            Volatile.Write(ref _injectPassthroughLayer, 0);
            Volatile.Write(ref _passthroughLayerHandleStatic, 0L);

            if (_passthroughLayerHandle != 0)
            {
                try
                {
                    if (_passthroughLayerResumed && _fnPausePassthroughLayer != null)
                        _fnPausePassthroughLayer(_passthroughLayerHandle);
                    _fnDestroyPassthroughLayer?.Invoke(_passthroughLayerHandle);
                }
                catch { }
                _passthroughLayerHandle = 0;
                _passthroughLayerResumed = false;
            }
            if (_passthroughHandle != 0)
            {
                try
                {
                    if (_passthroughStarted && _fnPausePassthrough != null)
                        _fnPausePassthrough(_passthroughHandle);
                    _fnDestroyPassthrough?.Invoke(_passthroughHandle);
                }
                catch { }
                _passthroughHandle = 0;
                _passthroughStarted = false;
            }
            if (allowBlendModeReset && wasActive && AlphaBlendSupported && _session != 0)
            {
                try { SetEnvironmentBlendMode(XrEnvironmentBlendMode.Opaque); }
                catch { }
            }
            if (resetDesired) _desiredPassthrough = false;
            PassthroughActive = false;
            PassthroughModeSummary = "Off";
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

        public void TryRequestBestRefreshRate(float preferredHz = OpenXrCompositionPolicy.PreferredMobileRefreshRateHz)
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

                float chosen = OpenXrCompositionPolicy.SelectPreferredRefreshRate(rates, preferredHz);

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

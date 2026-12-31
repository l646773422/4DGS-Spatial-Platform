using System;
using System.Collections.Generic;
using UnityEngine;
using UnityEngine.XR;
#if UNITY_ANDROID && !UNITY_EDITOR
using UnityEngine.Android;
#endif
#if ENABLE_INPUT_SYSTEM
using UnityEngine.InputSystem;
using UnityEngine.InputSystem.Controls;
using UnityEngine.InputSystem.XR;
using UnityEngine.XR.OpenXR.Features.Interactions;
#endif

namespace Lumina.XR
{
    /// <summary>
    /// Reads Khronos OpenXR Eye Gaze (XR_EXT_eye_gaze_interaction) via Unity Input System
    /// (&lt;EyeGaze&gt;/pose) with fallback to UnityEngine.XR.InputDevices Eyes feature,
    /// transforms eye origin &amp; gaze ray through XrOriginRig into world space,
    /// and exposes hardware/permission/tracking status for seamless EyeGaze &lt;-&gt; HeadGaze fallback.
    /// </summary>
    public sealed class OpenXrEyeGazeBridge : MonoBehaviour
    {
        public const string PicoEyeTrackingPermission = "com.picovr.permission.EYE_TRACKING";

        public XrOriginRig xrOrigin;

        public bool IsHardwareSupported { get; private set; }
        public bool IsPermissionAuthorized { get; private set; } = true;
        public bool IsTracked { get; private set; }
        public Vector3 EyeOriginWS { get; private set; }
        public Vector3 EyeDirectionWS { get; private set; } = Vector3.forward;
        public string ActiveSourceLabel { get; private set; } = "None";

        private readonly List<UnityEngine.XR.InputDevice> _eyeDevices = new List<UnityEngine.XR.InputDevice>();
        private bool _permissionDeniedThisSession;
        private bool _loggedFirstSample;
        private float _nextPermRecheckTime;

        public void OnPermissionResult(bool granted)
        {
            IsPermissionAuthorized = granted;
            _permissionDeniedThisSession = !granted;
            Debug.Log($"[Lumina.EyeGaze] Runtime permission {PicoEyeTrackingPermission} -> granted={granted}");
        }

        public void PollEyeGaze()
        {
            IsTracked = false;

            if (!XRSettings.isDeviceActive)
            {
                IsHardwareSupported = false;
                ActiveSourceLabel = "None";
                return;
            }

            bool extEnabled = LuminaOpenXrHardwareFeature.EyeGazeExtensionEnabled;

#if UNITY_ANDROID && !UNITY_EDITOR
            if (Time.unscaledTime >= _nextPermRecheckTime)
            {
                _nextPermRecheckTime = Time.unscaledTime + 1.5f;
                try
                {
                    IsPermissionAuthorized = Permission.HasUserAuthorizedPermission(PicoEyeTrackingPermission);
                }
                catch
                {
                    IsPermissionAuthorized = !_permissionDeniedThisSession;
                }
            }
            if (!IsPermissionAuthorized)
            {
                IsHardwareSupported = extEnabled;
                ActiveSourceLabel = "Unauthorized";
                return;
            }
#endif

            // 1. Primary path: Unity Input System OpenXR EyeGazeInteraction (<EyeGaze>/pose)
#if ENABLE_INPUT_SYSTEM
            var devices = InputSystem.devices;
            for (int i = 0; i < devices.Count; i++)
            {
                var dev = devices[i];
                if (dev == null || !dev.enabled) continue;

                bool isEyeDev = dev is EyeGazeInteraction.EyeGazeDevice ||
                                (dev.layout != null && dev.layout.IndexOf("EyeGaze", StringComparison.OrdinalIgnoreCase) >= 0);
                if (!isEyeDev) continue;

                IsHardwareSupported = true;
                if (TryReadEyePoseFromInputDevice(dev, out Vector3 localPos, out Quaternion localRot))
                {
                    ApplyTrackingSpacePose(localPos, localRot, $"OpenXR({dev.layout})");
                    return;
                }
            }
#endif

            // 2. Fallback path: UnityEngine.XR.InputDevices EyeTracking characteristic
            _eyeDevices.Clear();
            InputDevices.GetDevicesWithCharacteristics(InputDeviceCharacteristics.EyeTracking, _eyeDevices);
            if (_eyeDevices.Count == 0)
            {
                var head = InputDevices.GetDeviceAtXRNode(XRNode.CenterEye);
                if (head.isValid) _eyeDevices.Add(head);
            }

            for (int i = 0; i < _eyeDevices.Count; i++)
            {
                var dev = _eyeDevices[i];
                if (!dev.isValid) continue;
                if (dev.TryGetFeatureValue(UnityEngine.XR.CommonUsages.eyesData, out Eyes eyes))
                {
                    IsHardwareSupported = true;
                    bool gotL = eyes.TryGetLeftEyePosition(out Vector3 lPos);
                    bool gotR = eyes.TryGetRightEyePosition(out Vector3 rPos);
                    bool gotFix = eyes.TryGetFixationPoint(out Vector3 fixPt);
                    bool gotLRot = eyes.TryGetLeftEyeRotation(out Quaternion lRot);
                    bool gotRRot = eyes.TryGetRightEyeRotation(out Quaternion rRot);

                    if (gotL && gotR)
                    {
                        Vector3 mid = (lPos + rPos) * 0.5f;
                        if (gotFix && (fixPt - mid).sqrMagnitude > 1e-4f)
                        {
                            Vector3 dirLocal = (fixPt - mid).normalized;
                            ApplyTrackingSpaceRay(mid, dirLocal, "XRInputDevices(Fixation)");
                            return;
                        }
                        if (gotLRot || gotRRot)
                        {
                            Quaternion rotLocal = (gotLRot && gotRRot) ? Quaternion.Slerp(lRot, rRot, 0.5f) : (gotLRot ? lRot : rRot);
                            ApplyTrackingSpacePose(mid, rotLocal, "XRInputDevices(EyeRot)");
                            return;
                        }
                    }
                }
            }

            IsHardwareSupported = extEnabled;
            ActiveSourceLabel = extEnabled ? "NoSample" : "Unsupported";
        }

        private void ApplyTrackingSpacePose(Vector3 localPos, Quaternion localRot, string sourceLabel)
        {
            Vector3 worldOrigin = xrOrigin != null
                ? xrOrigin.TransformPointFromTrackingSpace(localPos)
                : localPos;
            Quaternion worldRot = xrOrigin != null
                ? xrOrigin.TransformRotationFromTrackingSpace(localRot)
                : localRot;
            Vector3 worldDir = worldRot * Vector3.forward;
            if (worldDir.sqrMagnitude < 1e-6f) return;

            EyeOriginWS = worldOrigin;
            EyeDirectionWS = worldDir.normalized;
            IsTracked = true;
            ActiveSourceLabel = sourceLabel;

            if (!_loggedFirstSample)
            {
                _loggedFirstSample = true;
                Debug.Log($"[Lumina.EyeGaze] Active eye gaze stream acquired via {sourceLabel} origin={EyeOriginWS:F2} dir={EyeDirectionWS:F2}");
            }
        }

        private void ApplyTrackingSpaceRay(Vector3 localOrigin, Vector3 localDir, string sourceLabel)
        {
            Vector3 worldOrigin = xrOrigin != null
                ? xrOrigin.TransformPointFromTrackingSpace(localOrigin)
                : localOrigin;
            Vector3 worldDir = xrOrigin != null
                ? xrOrigin.TransformDirectionFromTrackingSpace(localDir)
                : localDir;
            if (worldDir.sqrMagnitude < 1e-6f) return;

            EyeOriginWS = worldOrigin;
            EyeDirectionWS = worldDir.normalized;
            IsTracked = true;
            ActiveSourceLabel = sourceLabel;

            if (!_loggedFirstSample)
            {
                _loggedFirstSample = true;
                Debug.Log($"[Lumina.EyeGaze] Active eye gaze stream acquired via {sourceLabel} origin={EyeOriginWS:F2} dir={EyeDirectionWS:F2}");
            }
        }

#if ENABLE_INPUT_SYSTEM
        private static bool TryReadEyePoseFromInputDevice(UnityEngine.InputSystem.InputDevice dev, out Vector3 pos, out Quaternion rot)
        {
            pos = Vector3.zero;
            rot = Quaternion.identity;

            if (dev is EyeGazeInteraction.EyeGazeDevice eyeDev && eyeDev.pose != null)
            {
                PoseState ps = eyeDev.pose.ReadValue();
                bool hasRot = (ps.trackingState & InputTrackingState.Rotation) != 0;
                bool qValid = (ps.rotation.x * ps.rotation.x + ps.rotation.y * ps.rotation.y +
                               ps.rotation.z * ps.rotation.z + ps.rotation.w * ps.rotation.w) > 0.25f;
                if (ps.isTracked && (hasRot || qValid) && qValid)
                {
                    pos = ps.position;
                    rot = Quaternion.Normalize(ps.rotation);
                    return true;
                }
                return false;
            }

            var poseCtrl = dev.TryGetChildControl<PoseControl>("pose");
            if (poseCtrl != null)
            {
                PoseState ps = poseCtrl.ReadValue();
                bool qValid = (ps.rotation.x * ps.rotation.x + ps.rotation.y * ps.rotation.y +
                               ps.rotation.z * ps.rotation.z + ps.rotation.w * ps.rotation.w) > 0.25f;
                if (ps.isTracked && qValid)
                {
                    pos = ps.position;
                    rot = Quaternion.Normalize(ps.rotation);
                    return true;
                }
                return false;
            }

            var trackedCtrl = dev.TryGetChildControl<ButtonControl>("pose/isTracked");
            var posCtrl = dev.TryGetChildControl<Vector3Control>("pose/position");
            var rotCtrl = dev.TryGetChildControl<QuaternionControl>("pose/rotation");
            if (posCtrl != null && rotCtrl != null && (trackedCtrl == null || trackedCtrl.isPressed))
            {
                Vector3 p = posCtrl.ReadValue();
                Quaternion q = rotCtrl.ReadValue();
                if ((q.x * q.x + q.y * q.y + q.z * q.z + q.w * q.w) > 0.25f)
                {
                    pos = p;
                    rot = Quaternion.Normalize(q);
                    return true;
                }
            }

            return false;
        }
#endif
    }
}

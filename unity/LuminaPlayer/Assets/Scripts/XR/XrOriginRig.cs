using System.Collections.Generic;
using UnityEngine;
using UnityEngine.XR;
#if UNITY_ANDROID && !UNITY_EDITOR
using UnityEngine.Android;
#endif
#if ENABLE_INPUT_SYSTEM
using UnityEngine.InputSystem;
using UnityEngine.InputSystem.XR;
#endif

namespace Lumina.XR
{
    /// <summary>
    /// Root 6DoF OpenXR audience rig placed at Web Premiere SEAT floor (0, 0, -4.2) facing +Z.
    /// - Sets TrackingOriginModeFlags.Floor on OpenXR (falls back cleanly to 1.55m offset if Device-only).
    /// - Drives Main Camera in full 6DoF on both Update and Application.onBeforeRender (zero-latency pose).
    /// - Transforms OpenXR tracking-space hands and controllers into world space right in front of the user's eyes.
    /// - Supports 6DoF thumbstick locomotion, smooth yaw turn, and clean Recenter back to (0, 0, -4.2).
    /// - Yields completely to DesktopOrbitCamera when no XR HMD is active.
    /// Executes at order -50 so all camera-following UIs (order +200) read this frame's finalized HMD pose.
    /// </summary>
    [DefaultExecutionOrder(-50)]
    public sealed class XrOriginRig : MonoBehaviour
    {
        public static readonly Vector3 PremiereSeatFloorPos = new Vector3(0f, 0f, -4.2f);
        public const float DeviceOriginFallbackEyeHeight = 1.55f;
        public const float MaxWalkRadiusFromStage = 7.5f;

        [Header("Hierarchy")]
        public Transform cameraOffset;
        public Camera xrCamera;

        [Header("Locomotion")]
        public float walkSpeed = 1.85f;
        public float turnSpeedDeg = 68f;

        public bool HasHmdPose { get; private set; }
        public TrackingOriginModeFlags ActiveTrackingOrigin { get; private set; } = TrackingOriginModeFlags.Unknown;
        public Vector3 LastHmdLocalPos { get; private set; }
        public Quaternion LastHmdLocalRot { get; private set; } = Quaternion.identity;
        public Vector3 ActiveSeatFloorPos => _activeSeatFloorPos;
        public Vector3 WorldEyePosition => xrCamera != null ? xrCamera.transform.position : (_activeSeatFloorPos + Vector3.up * _activeDeviceFallbackEyeHeight);

        private readonly List<XRInputSubsystem> _inputSubsystems = new List<XRInputSubsystem>();
        private readonly List<InputDevice> _headDevices = new List<InputDevice>();
        private bool _xrInitialized;
        private bool _recenteredOnce;
        private float _originRetryTimer;
        private Vector3 _activeSeatFloorPos = PremiereSeatFloorPos;
        private float _activeDeviceFallbackEyeHeight = DeviceOriginFallbackEyeHeight;

        private void Awake()
        {
            EnsureHierarchy();
            ConfigureRigForActiveDevice();
        }

        private void OnEnable()
        {
            Application.onBeforeRender += OnBeforeRenderPose;
        }

        private void OnDisable()
        {
            Application.onBeforeRender -= OnBeforeRenderPose;
        }

        private void Start()
        {
#if UNITY_ANDROID && !UNITY_EDITOR
            RequestPicoPermissions();
#endif
            ConfigureRigForActiveDevice();
        }

        private void Update()
        {
            if (!XRSettings.isDeviceActive)
            {
                if (_xrInitialized)
                {
                    _xrInitialized = false;
                    transform.SetPositionAndRotation(Vector3.zero, Quaternion.identity);
                    if (cameraOffset != null) cameraOffset.localPosition = Vector3.zero;
                }
                return;
            }

            if (!_xrInitialized)
            {
                ConfigureRigForActiveDevice();
            }

            // Re-assert Floor tracking origin for the first few seconds after OpenXR focus
            if (ActiveTrackingOrigin != TrackingOriginModeFlags.Floor && _originRetryTimer < 6f)
            {
                _originRetryTimer += Time.unscaledDeltaTime;
                TryConfigureFloorOrigin();
            }

            ApplyHmdPose();

            // Once we get our first valid 6DoF HMD pose on startup, recenter XZ & yaw cleanly onto the audience seat
            if (HasHmdPose && !_recenteredOnce)
            {
                _recenteredOnce = true;
                RecenterToPremiereSeat();
            }
        }

        private void LateUpdate()
        {
            if (XRSettings.isDeviceActive)
            {
                ApplyHmdPose();
            }
        }

        private void OnBeforeRenderPose()
        {
            if (XRSettings.isDeviceActive)
            {
                ApplyHmdPose();
            }
        }

        public void EnsureHierarchy()
        {
            if (cameraOffset == null)
            {
                Transform existing = transform.Find("Camera Offset");
                if (existing != null)
                {
                    cameraOffset = existing;
                }
                else
                {
                    var offGo = new GameObject("Camera Offset");
                    offGo.transform.SetParent(transform, false);
                    cameraOffset = offGo.transform;
                }
            }

            if (xrCamera == null)
            {
                xrCamera = GetComponentInChildren<Camera>(true) ?? Camera.main;
            }

            if (xrCamera != null && xrCamera.transform.parent != cameraOffset)
            {
                xrCamera.transform.SetParent(cameraOffset, false);
            }

#if ENABLE_INPUT_SYSTEM
            if (xrCamera != null && xrCamera.GetComponent<TrackedPoseDriver>() == null)
            {
                var tpd = xrCamera.gameObject.AddComponent<TrackedPoseDriver>();
                tpd.trackingType = TrackedPoseDriver.TrackingType.RotationAndPosition;
                tpd.updateType = TrackedPoseDriver.UpdateType.UpdateAndBeforeRender;
                tpd.positionInput = new InputActionProperty(new InputAction("HMDPosition", InputActionType.Value, "<XRHMD>/centerEyePosition"));
                tpd.rotationInput = new InputActionProperty(new InputAction("HMDRotation", InputActionType.Value, "<XRHMD>/centerEyeRotation"));
            }
#endif
        }

        private void ConfigureRigForActiveDevice()
        {
            EnsureHierarchy();
            if (!XRSettings.isDeviceActive)
            {
                transform.SetPositionAndRotation(Vector3.zero, Quaternion.identity);
                if (cameraOffset != null)
                    cameraOffset.SetLocalPositionAndRotation(Vector3.zero, Quaternion.identity);
                return;
            }

            _xrInitialized = true;
            transform.SetPositionAndRotation(_activeSeatFloorPos, Quaternion.identity);
            TryConfigureFloorOrigin();
            ApplyHmdPose();
        }

        private void TryConfigureFloorOrigin()
        {
            _inputSubsystems.Clear();
            SubsystemManager.GetSubsystems(_inputSubsystems);
            for (int i = 0; i < _inputSubsystems.Count; i++)
            {
                var sub = _inputSubsystems[i];
                if (sub == null || !sub.running) continue;

                TrackingOriginModeFlags supported = sub.GetSupportedTrackingOriginModes();
                TrackingOriginModeFlags current = sub.GetTrackingOriginMode();
                if (current != TrackingOriginModeFlags.Floor && (supported & TrackingOriginModeFlags.Floor) != 0)
                {
                    bool ok = sub.TrySetTrackingOriginMode(TrackingOriginModeFlags.Floor);
                    current = sub.GetTrackingOriginMode();
                    Debug.Log($"[Lumina.XR] SetTrackingOriginMode(Floor) ok={ok} -> active={current} (supported={supported})");
                }
                ActiveTrackingOrigin = current;
                break;
            }

            if (cameraOffset != null)
            {
                bool isFloor = ActiveTrackingOrigin == TrackingOriginModeFlags.Floor;
                cameraOffset.localPosition = isFloor ? Vector3.zero : new Vector3(0f, _activeDeviceFallbackEyeHeight, 0f);
                cameraOffset.localRotation = Quaternion.identity;
            }
        }

        private void ApplyHmdPose()
        {
            if (xrCamera == null) return;

            InputDevice hmd = InputDevices.GetDeviceAtXRNode(XRNode.CenterEye);
            if (!hmd.isValid) hmd = InputDevices.GetDeviceAtXRNode(XRNode.Head);
            if (!hmd.isValid)
            {
                _headDevices.Clear();
                InputDevices.GetDevicesWithCharacteristics(InputDeviceCharacteristics.HeadMounted, _headDevices);
                if (_headDevices.Count > 0) hmd = _headDevices[0];
            }

            if (!hmd.isValid) return;

            bool gotPos = hmd.TryGetFeatureValue(CommonUsages.centerEyePosition, out Vector3 pos)
                       || hmd.TryGetFeatureValue(CommonUsages.devicePosition, out pos);
            bool gotRot = hmd.TryGetFeatureValue(CommonUsages.centerEyeRotation, out Quaternion rot)
                       || hmd.TryGetFeatureValue(CommonUsages.deviceRotation, out rot);

            if (gotPos)
            {
                LastHmdLocalPos = pos;
                xrCamera.transform.localPosition = pos;
            }
            if (gotRot)
            {
                LastHmdLocalRot = rot;
                xrCamera.transform.localRotation = rot;
            }
            if (gotPos || gotRot)
            {
                HasHmdPose = true;
            }
        }

        /// <summary>
        /// Aligns the user's current 6DoF HMD horizontal position and facing yaw back onto
        /// the active stage audience seat (default (0, floor, -4.2), or seated sofa on coastal-retreat)
        /// looking +Z toward the dancer.
        /// </summary>
        public void RecenterToPremiereSeat(Vector3? seatFloorOverride = null, float? deviceFallbackEyeHeightOverride = null)
        {
            _activeSeatFloorPos = seatFloorOverride ?? PremiereSeatFloorPos;
            _activeDeviceFallbackEyeHeight = deviceFallbackEyeHeightOverride ?? DeviceOriginFallbackEyeHeight;

            if (cameraOffset != null && XRSettings.isDeviceActive)
            {
                bool isFloor = ActiveTrackingOrigin == TrackingOriginModeFlags.Floor;
                cameraOffset.localPosition = isFloor ? Vector3.zero : new Vector3(0f, _activeDeviceFallbackEyeHeight, 0f);
            }

            if (!XRSettings.isDeviceActive) return;
            ApplyHmdPose();

            float headYaw = LastHmdLocalRot.eulerAngles.y;
            Quaternion rigRot = Quaternion.Euler(0f, -headYaw, 0f);
            Vector3 rotatedHeadXZ = rigRot * new Vector3(LastHmdLocalPos.x, 0f, LastHmdLocalPos.z);

            transform.rotation = rigRot;
            transform.position = _activeSeatFloorPos - rotatedHeadXZ;
            Debug.Log($"[Lumina.XR] Recentered 6DoF rig -> seat={_activeSeatFloorPos:F2}, rigPos={transform.position:F2}, rigYaw={-headYaw:F1} deg, hmdLocal={LastHmdLocalPos:F2}");
        }

        /// <summary>
        /// Smooth 6DoF locomotion in VR using Left Thumbstick (walk relative to HMD heading)
        /// and Right Thumbstick (smooth yaw turn around the viewer's current HMD position).
        /// </summary>
        public void ApplyVrLocomotion(Vector2 moveStick, float turnAxis, float dt)
        {
            if (!XRSettings.isDeviceActive || xrCamera == null) return;

            if (Mathf.Abs(turnAxis) > 0.16f)
            {
                Vector3 pivot = xrCamera.transform.position;
                pivot.y = transform.position.y;
                transform.RotateAround(pivot, Vector3.up, turnAxis * turnSpeedDeg * dt);
            }

            if (moveStick.sqrMagnitude > 0.03f)
            {
                Vector3 fwd = xrCamera.transform.forward;
                fwd.y = 0f;
                if (fwd.sqrMagnitude < 1e-4f) fwd = Vector3.forward;
                fwd.Normalize();
                Vector3 right = new Vector3(fwd.z, 0f, -fwd.x);

                Vector3 delta = (fwd * moveStick.y + right * moveStick.x) * (walkSpeed * dt);
                Vector3 nextRig = transform.position + delta;
                Vector3 nextEye = xrCamera.transform.position + delta;
                Vector2 eyeFlat = new Vector2(nextEye.x, nextEye.z);
                if (eyeFlat.magnitude > MaxWalkRadiusFromStage)
                {
                    Vector2 clamped = eyeFlat.normalized * MaxWalkRadiusFromStage;
                    nextRig.x += clamped.x - nextEye.x;
                    nextRig.z += clamped.y - nextEye.z;
                }
                transform.position = nextRig;
            }
        }

        public Vector3 TransformPointFromTrackingSpace(Vector3 trackingPos)
        {
            Transform space = cameraOffset != null ? cameraOffset : transform;
            return space.TransformPoint(trackingPos);
        }

        public Vector3 TransformDirectionFromTrackingSpace(Vector3 trackingDir)
        {
            Transform space = cameraOffset != null ? cameraOffset : transform;
            return space.TransformDirection(trackingDir);
        }

        public Quaternion TransformRotationFromTrackingSpace(Quaternion trackingRot)
        {
            Transform space = cameraOffset != null ? cameraOffset : transform;
            return space.rotation * trackingRot;
        }

#if UNITY_ANDROID && !UNITY_EDITOR
        private static void RequestPicoPermissions()
        {
            try
            {
                const string handPerm = "com.picovr.permission.HAND_TRACKING";
                const string eyePerm = OpenXrEyeGazeBridge.PicoEyeTrackingPermission;
                var toRequest = new List<string>(2);
                if (!Permission.HasUserAuthorizedPermission(handPerm))
                    toRequest.Add(handPerm);
                // Only request EYE_TRACKING on headsets that advertise XR_EXT_eye_gaze_interaction
                // (skips cleanly on PICO 4 Ultra which lacks eye-tracking cameras).
                if (LuminaOpenXrHardwareFeature.EyeGazeExtensionEnabled &&
                    !Permission.HasUserAuthorizedPermission(eyePerm))
                {
                    toRequest.Add(eyePerm);
                }

                if (toRequest.Count > 0)
                {
                    var callbacks = new PermissionCallbacks();
                    callbacks.PermissionGranted += perm =>
                    {
                        Debug.Log($"[Lumina.XR] Runtime permission GRANTED: {perm}");
                        if (perm == eyePerm)
                        {
                            var bridge = FindFirstObjectByType<OpenXrEyeGazeBridge>();
                            bridge?.OnPermissionResult(true);
                        }
                    };
                    callbacks.PermissionDenied += perm =>
                    {
                        Debug.LogWarning($"[Lumina.XR] Runtime permission DENIED: {perm}");
                        if (perm == eyePerm)
                        {
                            var bridge = FindFirstObjectByType<OpenXrEyeGazeBridge>();
                            bridge?.OnPermissionResult(false);
                        }
                    };
                    callbacks.PermissionDeniedAndDontAskAgain += perm =>
                    {
                        Debug.LogWarning($"[Lumina.XR] Runtime permission DENIED (dont-ask): {perm}");
                        if (perm == eyePerm)
                        {
                            var bridge = FindFirstObjectByType<OpenXrEyeGazeBridge>();
                            bridge?.OnPermissionResult(false);
                        }
                    };
                    Permission.RequestUserPermissions(toRequest.ToArray(), callbacks);
                    Debug.Log($"[Lumina.XR] Requested Android runtime permissions batch: {string.Join(", ", toRequest)}");
                }
            }
            catch (System.Exception ex)
            {
                Debug.LogWarning($"[Lumina.XR] Permission check note: {ex.Message}");
            }
        }
#endif
    }
}

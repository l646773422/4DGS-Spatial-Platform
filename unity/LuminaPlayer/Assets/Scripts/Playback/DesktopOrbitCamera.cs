using UnityEngine;
using UnityEngine.XR;
#if ENABLE_INPUT_SYSTEM
using UnityEngine.InputSystem;
#endif

namespace Lumina.Playback
{
    /// <summary>
    /// Web Premiere-aligned audience & inspection camera for Windows desktop builds.
    /// Defaults to exact Web SEAT=(0, 1.55, -4.2), FOCUS=(0, 1.25, 0), FOV=49 deg.
    /// Right-drag orbits, Middle-drag pans, Scroll zooms — leaving Left-click free for
    /// 3D Cinema Lobby posters, World-Space Dock, Star Core ignition, and 3DGS props.
    /// Automatically yields when an OpenXR HMD is active.
    /// Executes at order -50 so all camera-following UIs (order +200) read this frame's finalized camera pose.
    /// </summary>
    [DefaultExecutionOrder(-50)]
    public sealed class DesktopOrbitCamera : MonoBehaviour
    {
        public static readonly Vector3 PremiereSeatPos = new Vector3(0f, 1.55f, -4.2f);
        public static readonly Vector3 PremiereFocusPos = new Vector3(0f, 1.25f, 0f);
        public static readonly Vector3 CinemaLobbyFocusPos = new Vector3(0f, 1.48f, 0f);
        public const float PremiereFovDeg = 49f;
        public const float CinemaLobbyFovDeg = 66f;

        public Vector3 target = new Vector3(0f, 1.25f, 0f);
        public float distance = 4.2107f;
        public float yawDeg = 0f;
        public float pitchDeg = 4.0856f;
        public float orbitSpeed = 0.32f;
        public float zoomSpeed = 0.8f;

        /// <summary>
        /// When true (e.g. inside 3D Cinema Lobby), Right-drag gently pans view angle from SEAT
        /// instead of orbiting around origin, matching Web Premiere head look-around.
        /// </summary>
        public bool seatLookMode;

        private Vector3 _lastMouse;
        private Camera _cam;
        private Vector3 _breathPosOffset;
        private float _breathFovDeltaDeg;
        private float _baseFovDeg = PremiereFovDeg;
        private bool _headPoseOverrideActive;
        private Vector3 _headPoseOverridePos = PremiereSeatPos;

        public Vector3 ActiveBreathOffset => _breathPosOffset;
        public float ActiveBreathFovDeltaDeg => _breathFovDeltaDeg;

        private void Awake()
        {
            _cam = GetComponent<Camera>();
            ResetToPremiereSeat(inCinemaLobby: false);
        }

        public void ResetToPremiereSeat(bool inCinemaLobby, Vector3? focusOverride = null, Vector3? seatOverride = null)
        {
            seatLookMode = inCinemaLobby;
            _headPoseOverrideActive = false;
            _breathPosOffset = Vector3.zero;
            _breathFovDeltaDeg = 0f;
            Vector3 seat = inCinemaLobby
                ? PremiereSeatPos
                : (seatOverride ?? PremiereSeatPos);
            Vector3 focus = inCinemaLobby
                ? CinemaLobbyFocusPos
                : (focusOverride ?? PremiereFocusPos);

            _baseFovDeg = inCinemaLobby ? CinemaLobbyFovDeg : PremiereFovDeg;
            if (_cam != null && !XRSettings.isDeviceActive)
            {
                _cam.fieldOfView = _baseFovDeg;
            }

            target = focus;
            Vector3 toFocus = focus - seat;
            distance = toFocus.magnitude;
            Quaternion look = Quaternion.LookRotation(toFocus.normalized, Vector3.up);
            Vector3 e = look.eulerAngles;
            yawDeg = NormalizeAngle(e.y);
            pitchDeg = NormalizeAngle(e.x);
            ApplyPose();
        }

        /// <summary>
        /// Applies gentle desktop camera breathing offsets (strictly ignored when XR HMD is active).
        /// Applied cleanly on the single authoritative LateUpdate(-50) camera write to prevent mid-frame pose churn.
        /// </summary>
        public void SetBreathingOffset(Vector3 posOffset, float fovDeltaDeg)
        {
            if (XRSettings.isDeviceActive)
            {
                _breathPosOffset = Vector3.zero;
                _breathFovDeltaDeg = 0f;
                return;
            }
            _breathPosOffset = posOffset;
            _breathFovDeltaDeg = Mathf.Clamp(fovDeltaDeg, -14f, 14f);
        }

        public void SetHeadPoseFromAutomation(Vector3? headPos, float? yaw, float? pitch)
        {
            _headPoseOverrideActive = true;
            _headPoseOverridePos = headPos ?? (transform != null ? transform.position : PremiereSeatPos);
            if (yaw.HasValue) yawDeg = NormalizeAngle(yaw.Value);
            if (pitch.HasValue) pitchDeg = Mathf.Clamp(pitch.Value, -65f, 75f);
            ApplyPose();
        }

        public void SetPoseFromAutomation(float? yaw, float? pitch, float? dist, Vector3? pos, Vector3? lookAt)
        {
            _headPoseOverrideActive = false;
            if (pos.HasValue && lookAt.HasValue)
            {
                Vector3 toTarget = lookAt.Value - pos.Value;
                if (toTarget.sqrMagnitude > 1e-5f)
                {
                    target = lookAt.Value;
                    distance = toTarget.magnitude;
                    Quaternion look = Quaternion.LookRotation(toTarget.normalized, Vector3.up);
                    Vector3 e = look.eulerAngles;
                    yawDeg = NormalizeAngle(e.y);
                    pitchDeg = NormalizeAngle(e.x);
                }
            }
            else
            {
                if (lookAt.HasValue) target = lookAt.Value;
                if (yaw.HasValue) yawDeg = NormalizeAngle(yaw.Value);
                if (pitch.HasValue) pitchDeg = Mathf.Clamp(pitch.Value, -65f, 75f);
                if (dist.HasValue) distance = Mathf.Clamp(dist.Value, 0.75f, 16f);
            }
            ApplyPose();
        }

        private void LateUpdate()
        {
            if (XRSettings.isDeviceActive) return;

            float dragScale = seatLookMode ? orbitSpeed * 0.48f : orbitSpeed;
#if ENABLE_INPUT_SYSTEM
            var mouse = Mouse.current;
            if (mouse != null)
            {
                Vector2 delta = mouse.delta.ReadValue();
                if (mouse.rightButton.isPressed)
                {
                    yawDeg += delta.x * dragScale;
                    if (seatLookMode) yawDeg = Mathf.Clamp(yawDeg, -65f, 65f);
                    pitchDeg = Mathf.Clamp(pitchDeg - delta.y * dragScale, seatLookMode ? -35f : -65f, seatLookMode ? 35f : 75f);
                }
                else if (mouse.middleButton.isPressed && !seatLookMode)
                {
                    target -= transform.right * (delta.x * 0.003f * distance);
                    target -= transform.up * (delta.y * 0.003f * distance);
                }
                float scroll = mouse.scroll.ReadValue().y / 120f;
                if (!seatLookMode && Mathf.Abs(scroll) > 1e-4f)
                {
                    distance = Mathf.Clamp(distance * Mathf.Exp(-scroll * zoomSpeed * 0.15f), 0.75f, 16f);
                }
            }
#elif ENABLE_LEGACY_INPUT_MANAGER
            if (Input.GetMouseButtonDown(1) || Input.GetMouseButtonDown(2))
                _lastMouse = Input.mousePosition;

            if (Input.GetMouseButton(1))
            {
                Vector3 delta = Input.mousePosition - _lastMouse;
                _lastMouse = Input.mousePosition;
                yawDeg += delta.x * dragScale;
                if (seatLookMode) yawDeg = Mathf.Clamp(yawDeg, -65f, 65f);
                pitchDeg = Mathf.Clamp(pitchDeg - delta.y * dragScale, seatLookMode ? -35f : -65f, seatLookMode ? 35f : 75f);
            }
            else if (Input.GetMouseButton(2) && !seatLookMode)
            {
                Vector3 delta = Input.mousePosition - _lastMouse;
                _lastMouse = Input.mousePosition;
                target -= transform.right * (delta.x * 0.003f * distance);
                target -= transform.up * (delta.y * 0.003f * distance);
            }

            float scroll = Input.mouseScrollDelta.y;
            if (!seatLookMode && Mathf.Abs(scroll) > 1e-4f)
            {
                distance = Mathf.Clamp(distance * Mathf.Exp(-scroll * zoomSpeed * 0.15f), 0.75f, 16f);
            }
#endif

            ApplyPose();
        }

        private void ApplyPose()
        {
            Quaternion rot = Quaternion.Euler(pitchDeg, yawDeg, 0f);
            if (_headPoseOverrideActive)
            {
                transform.position = _headPoseOverridePos;
                transform.rotation = rot;
            }
            else if (seatLookMode)
            {
                transform.position = PremiereSeatPos;
                transform.rotation = rot;
            }
            else
            {
                transform.position = target - rot * Vector3.forward * distance + _breathPosOffset;
                transform.rotation = rot;
            }

            if (_cam != null && !XRSettings.isDeviceActive)
            {
                float wantFov = seatLookMode ? _baseFovDeg : Mathf.Clamp(_baseFovDeg + _breathFovDeltaDeg, 32f, 75f);
                if (Mathf.Abs(_cam.fieldOfView - wantFov) > 0.01f)
                    _cam.fieldOfView = wantFov;
            }
        }

        private static float NormalizeAngle(float deg)
        {
            while (deg > 180f) deg -= 360f;
            while (deg < -180f) deg += 360f;
            return deg;
        }
    }
}

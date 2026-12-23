using UnityEngine;
using UnityEngine.XR;
#if ENABLE_INPUT_SYSTEM
using UnityEngine.InputSystem;
#endif

namespace Lumina.Playback
{
    /// <summary>
    /// Simple orbit/pan/zoom inspection camera for Windows desktop builds.
    /// Automatically yields when an OpenXR head-mounted display is active.
    /// Supports both Unity New Input System and Legacy Input Manager.
    /// </summary>
    public sealed class DesktopOrbitCamera : MonoBehaviour
    {
        public Vector3 target = new Vector3(0f, 0.9f, 0f);
        public float distance = 3.2f;
        public float yawDeg = 0f;
        public float pitchDeg = 10f;
        public float orbitSpeed = 0.35f;
        public float zoomSpeed = 0.8f;

        private Vector3 _lastMouse;

        private void LateUpdate()
        {
            if (XRSettings.isDeviceActive) return;

#if ENABLE_INPUT_SYSTEM
            var mouse = Mouse.current;
            if (mouse != null)
            {
                Vector2 delta = mouse.delta.ReadValue();
                if (mouse.leftButton.isPressed)
                {
                    yawDeg += delta.x * orbitSpeed;
                    pitchDeg = Mathf.Clamp(pitchDeg - delta.y * orbitSpeed, -75f, 80f);
                }
                else if (mouse.rightButton.isPressed)
                {
                    target -= transform.right * (delta.x * 0.003f * distance);
                    target -= transform.up * (delta.y * 0.003f * distance);
                }
                float scroll = mouse.scroll.ReadValue().y / 120f;
                if (Mathf.Abs(scroll) > 1e-4f)
                {
                    distance = Mathf.Clamp(distance * Mathf.Exp(-scroll * zoomSpeed * 0.15f), 0.4f, 20f);
                }
            }
#elif ENABLE_LEGACY_INPUT_MANAGER
            if (Input.GetMouseButtonDown(0) || Input.GetMouseButtonDown(1))
                _lastMouse = Input.mousePosition;

            if (Input.GetMouseButton(0))
            {
                Vector3 delta = Input.mousePosition - _lastMouse;
                _lastMouse = Input.mousePosition;
                yawDeg += delta.x * orbitSpeed;
                pitchDeg = Mathf.Clamp(pitchDeg - delta.y * orbitSpeed, -75f, 80f);
            }
            else if (Input.GetMouseButton(1))
            {
                Vector3 delta = Input.mousePosition - _lastMouse;
                _lastMouse = Input.mousePosition;
                target -= transform.right * (delta.x * 0.003f * distance);
                target -= transform.up * (delta.y * 0.003f * distance);
            }

            float scroll = Input.mouseScrollDelta.y;
            if (Mathf.Abs(scroll) > 1e-4f)
            {
                distance = Mathf.Clamp(distance * Mathf.Exp(-scroll * zoomSpeed * 0.15f), 0.4f, 20f);
            }
#endif

            Quaternion rot = Quaternion.Euler(pitchDeg, yawDeg, 0f);
            transform.position = target - rot * Vector3.forward * distance;
            transform.rotation = rot;
        }
    }
}

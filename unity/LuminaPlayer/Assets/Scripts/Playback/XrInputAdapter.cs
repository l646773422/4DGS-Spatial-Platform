using System.Collections.Generic;
using UnityEngine;
using UnityEngine.XR;
#if ENABLE_INPUT_SYSTEM
using UnityEngine.InputSystem;
#endif

namespace Lumina.Playback
{
    /// <summary>
    /// Unified desktop + OpenXR controller input wrapper.
    /// Avoids InvalidOperationException when Unity New Input System is enabled alongside/instead of Legacy Input.
    /// </summary>
    public sealed class XrInputAdapter
    {
        private readonly List<InputDevice> _rightHand = new List<InputDevice>();
        private readonly List<InputDevice> _leftHand = new List<InputDevice>();
        private bool _prevPrimary;
        private bool _prevSecondary;
        private bool _prevGrip;
        private bool _prevMenu;

        public bool PlayPausePressed { get; private set; }
        public bool RestartPressed { get; private set; }
        public bool NextShowPressed { get; private set; }
        public bool ToggleHudPressed { get; private set; }
        public bool ToggleBenchPressed { get; private set; }
        public bool CycleFfrPressed { get; private set; }
        public Vector2 MoveStick { get; private set; }
        public float TurnAxis { get; private set; }

        public void Poll()
        {
            PlayPausePressed = false;
            RestartPressed = false;
            NextShowPressed = false;
            ToggleHudPressed = false;
            ToggleBenchPressed = false;
            CycleFfrPressed = false;
            MoveStick = Vector2.zero;
            TurnAxis = 0f;

#if ENABLE_INPUT_SYSTEM
            var kb = Keyboard.current;
            if (kb != null)
            {
                if (kb.spaceKey.wasPressedThisFrame) PlayPausePressed = true;
                if (kb.rKey.wasPressedThisFrame) RestartPressed = true;
                if (kb.nKey.wasPressedThisFrame) NextShowPressed = true;
                if (kb.hKey.wasPressedThisFrame) ToggleHudPressed = true;
                if (kb.bKey.wasPressedThisFrame) ToggleBenchPressed = true;
                if (kb.fKey.wasPressedThisFrame) CycleFfrPressed = true;
            }
#elif ENABLE_LEGACY_INPUT_MANAGER
            if (Input.GetKeyDown(KeyCode.Space)) PlayPausePressed = true;
            if (Input.GetKeyDown(KeyCode.R)) RestartPressed = true;
            if (Input.GetKeyDown(KeyCode.N)) NextShowPressed = true;
            if (Input.GetKeyDown(KeyCode.H)) ToggleHudPressed = true;
            if (Input.GetKeyDown(KeyCode.B)) ToggleBenchPressed = true;
            if (Input.GetKeyDown(KeyCode.F)) CycleFfrPressed = true;
#endif

            if (!XRSettings.isDeviceActive) return;

            InputDevices.GetDevicesAtXRNode(XRNode.RightHand, _rightHand);
            InputDevices.GetDevicesAtXRNode(XRNode.LeftHand, _leftHand);

            bool primary = false, secondary = false, grip = false, menu = false;
            if (_rightHand.Count > 0)
            {
                var r = _rightHand[0];
                r.TryGetFeatureValue(CommonUsages.primaryButton, out primary);
                r.TryGetFeatureValue(CommonUsages.secondaryButton, out secondary);
                r.TryGetFeatureValue(CommonUsages.gripButton, out grip);
                if (r.TryGetFeatureValue(CommonUsages.primary2DAxis, out Vector2 stick))
                    TurnAxis = stick.x;
            }
            if (_leftHand.Count > 0)
            {
                var l = _leftHand[0];
                l.TryGetFeatureValue(CommonUsages.menuButton, out menu);
                if (l.TryGetFeatureValue(CommonUsages.primary2DAxis, out Vector2 stick))
                    MoveStick = stick;
            }

            if (primary && !_prevPrimary) PlayPausePressed = true;
            if (secondary && !_prevSecondary) NextShowPressed = true;
            if (grip && !_prevGrip) ToggleHudPressed = true;
            if (menu && !_prevMenu) ToggleBenchPressed = true;

            _prevPrimary = primary;
            _prevSecondary = secondary;
            _prevGrip = grip;
            _prevMenu = menu;
        }
    }
}

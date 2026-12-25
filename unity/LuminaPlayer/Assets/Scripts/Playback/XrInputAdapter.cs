using System.Collections.Generic;
using Lumina.XR;
using UnityEngine;
using UnityEngine.XR;
#if ENABLE_INPUT_SYSTEM
using UnityEngine.InputSystem;
#endif

namespace Lumina.Playback
{
    /// <summary>
    /// Unified desktop + OpenXR controller + bare-hand pinch input wrapper.
    /// Transforms all XR controller 6DoF poses through XrOriginRig into world space so
    /// controller rays, props, dock, lobby posters, and hem-brush align 1:1 with the user's hands.
    /// When controllers are not tracked in VR, falls back seamlessly to OpenXrHandsBridge pinch-aim ray.
    /// </summary>
    public sealed class XrInputAdapter
    {
        private readonly List<InputDevice> _rightHand = new List<InputDevice>();
        private readonly List<InputDevice> _leftHand = new List<InputDevice>();
        private bool _prevPrimary;
        private bool _prevSecondary;
        private bool _prevRightGrip;
        private bool _prevLeftGrip;
        private bool _prevMenu;
        private bool _prevRightTrigger;
        private bool _prevLeftTrigger;

        public bool PlayPausePressed { get; private set; }
        public bool RestartPressed { get; private set; }
        public bool NextShowPressed { get; private set; }
        public bool ToggleHudPressed { get; private set; }
        public bool ToggleBenchPressed { get; private set; }
        public bool CycleFfrPressed { get; private set; }

        // Interaction actions
        public bool IgnitePressed { get; private set; }
        public bool CycleXrayPressed { get; private set; }
        public bool TogglePalmPressed { get; private set; }
        public bool CycleActorFxPressed { get; private set; }
        public bool TogglePropsTablePressed { get; private set; }

        public bool RightTriggerHeld { get; private set; }
        public bool RightTriggerPressed { get; private set; }
        public bool RightTriggerReleased { get; private set; }
        public bool DesktopClickPressed { get; private set; }
        public bool DesktopLeftClickPressed => DesktopClickPressed;
        public bool EscapePressed { get; private set; }
        public bool MutePressed { get; private set; }
        public bool SnapPressed { get; private set; }
        public bool RealityTogglePressed { get; private set; }
        public bool CycleHandSkinPressed { get; private set; }
        public bool TelekinesisTogglePressed { get; private set; }
        public bool ToggleLotusPressed { get; private set; }
        public Vector2 DesktopPointerScreenPos { get; private set; }

        public Vector2 MoveStick { get; private set; }
        public float TurnAxis { get; private set; }

        public bool HasRightController { get; private set; }
        public bool RightPointerIsHandAim { get; private set; }
        public Vector3 RightControllerPos { get; private set; }
        public Quaternion RightControllerRot { get; private set; } = Quaternion.identity;
        public Vector3 RightControllerVelocity { get; private set; }

        public bool HasLeftController { get; private set; }
        public Vector3 LeftControllerPos { get; private set; }
        public Quaternion LeftControllerRot { get; private set; } = Quaternion.identity;

        public void Poll(XrOriginRig xrOrigin = null, OpenXrHandsBridge hands = null)
        {
            PlayPausePressed = false;
            RestartPressed = false;
            NextShowPressed = false;
            ToggleHudPressed = false;
            ToggleBenchPressed = false;
            CycleFfrPressed = false;
            IgnitePressed = false;
            CycleXrayPressed = false;
            TogglePalmPressed = false;
            CycleActorFxPressed = false;
            TogglePropsTablePressed = false;
            RightTriggerPressed = false;
            RightTriggerReleased = false;
            DesktopClickPressed = false;
            EscapePressed = false;
            MutePressed = false;
            SnapPressed = false;
            RealityTogglePressed = false;
            CycleHandSkinPressed = false;
            TelekinesisTogglePressed = false;
            ToggleLotusPressed = false;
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
                if (kb.iKey.wasPressedThisFrame) IgnitePressed = true;
                if (kb.xKey.wasPressedThisFrame) CycleXrayPressed = true;
                if (kb.pKey.wasPressedThisFrame) TogglePalmPressed = true;
                if (kb.eKey.wasPressedThisFrame) CycleActorFxPressed = true;
                if (kb.gKey.wasPressedThisFrame) TogglePropsTablePressed = true;
                if (kb.escapeKey.wasPressedThisFrame) EscapePressed = true;
                if (kb.mKey.wasPressedThisFrame) MutePressed = true;
                if (kb.sKey.wasPressedThisFrame) SnapPressed = true;
                if (kb.vKey.wasPressedThisFrame) RealityTogglePressed = true;
                if (kb.kKey.wasPressedThisFrame) CycleHandSkinPressed = true;
                if (kb.tKey.wasPressedThisFrame) TelekinesisTogglePressed = true;
                if (kb.lKey.wasPressedThisFrame) ToggleLotusPressed = true;
            }
            var mouse = Mouse.current;
            if (mouse != null)
            {
                DesktopPointerScreenPos = mouse.position.ReadValue();
                if (mouse.leftButton.wasPressedThisFrame && (kb == null || !kb.altKey.isPressed))
                    DesktopClickPressed = true;
            }
#elif ENABLE_LEGACY_INPUT_MANAGER
            if (Input.GetKeyDown(KeyCode.Space)) PlayPausePressed = true;
            if (Input.GetKeyDown(KeyCode.R)) RestartPressed = true;
            if (Input.GetKeyDown(KeyCode.N)) NextShowPressed = true;
            if (Input.GetKeyDown(KeyCode.H)) ToggleHudPressed = true;
            if (Input.GetKeyDown(KeyCode.B)) ToggleBenchPressed = true;
            if (Input.GetKeyDown(KeyCode.F)) CycleFfrPressed = true;
            if (Input.GetKeyDown(KeyCode.I)) IgnitePressed = true;
            if (Input.GetKeyDown(KeyCode.X)) CycleXrayPressed = true;
            if (Input.GetKeyDown(KeyCode.P)) TogglePalmPressed = true;
            if (Input.GetKeyDown(KeyCode.E)) CycleActorFxPressed = true;
            if (Input.GetKeyDown(KeyCode.G)) TogglePropsTablePressed = true;
            if (Input.GetKeyDown(KeyCode.Escape)) EscapePressed = true;
            if (Input.GetKeyDown(KeyCode.M)) MutePressed = true;
            if (Input.GetKeyDown(KeyCode.S)) SnapPressed = true;
            if (Input.GetKeyDown(KeyCode.V)) RealityTogglePressed = true;
            if (Input.GetKeyDown(KeyCode.K)) CycleHandSkinPressed = true;
            if (Input.GetKeyDown(KeyCode.T)) TelekinesisTogglePressed = true;
            if (Input.GetKeyDown(KeyCode.L)) ToggleLotusPressed = true;
            DesktopPointerScreenPos = Input.mousePosition;
            if (Input.GetMouseButtonDown(0)) DesktopClickPressed = true;
#endif

            HasRightController = false;
            RightPointerIsHandAim = false;
            HasLeftController = false;
            if (!XRSettings.isDeviceActive)
            {
                RightTriggerHeld = false;
                return;
            }

            InputDevices.GetDevicesAtXRNode(XRNode.RightHand, _rightHand);
            InputDevices.GetDevicesAtXRNode(XRNode.LeftHand, _leftHand);

            bool primary = false, secondary = false, rGrip = false, lGrip = false, menu = false;
            float rTrigVal = 0f, lTrigVal = 0f;

            if (_rightHand.Count > 0)
            {
                var r = _rightHand[0];
                bool tracked = !r.TryGetFeatureValue(CommonUsages.isTracked, out bool tr) || tr;
                if (tracked &&
                    r.TryGetFeatureValue(CommonUsages.devicePosition, out Vector3 rPos) &&
                    r.TryGetFeatureValue(CommonUsages.deviceRotation, out Quaternion rRot))
                {
                    HasRightController = true;
                    RightControllerPos = xrOrigin != null ? xrOrigin.TransformPointFromTrackingSpace(rPos) : rPos;
                    RightControllerRot = xrOrigin != null ? xrOrigin.TransformRotationFromTrackingSpace(rRot) : rRot;
                }
                if (r.TryGetFeatureValue(CommonUsages.deviceVelocity, out Vector3 rVel))
                {
                    RightControllerVelocity = xrOrigin != null ? xrOrigin.TransformDirectionFromTrackingSpace(rVel) : rVel;
                }
                r.TryGetFeatureValue(CommonUsages.primaryButton, out primary);
                r.TryGetFeatureValue(CommonUsages.secondaryButton, out secondary);
                r.TryGetFeatureValue(CommonUsages.gripButton, out rGrip);
                r.TryGetFeatureValue(CommonUsages.trigger, out rTrigVal);
                if (r.TryGetFeatureValue(CommonUsages.primary2DAxis, out Vector2 stick))
                    TurnAxis = stick.x;
            }

            if (_leftHand.Count > 0)
            {
                var l = _leftHand[0];
                bool tracked = !l.TryGetFeatureValue(CommonUsages.isTracked, out bool tr) || tr;
                if (tracked &&
                    l.TryGetFeatureValue(CommonUsages.devicePosition, out Vector3 lPos) &&
                    l.TryGetFeatureValue(CommonUsages.deviceRotation, out Quaternion lRot))
                {
                    HasLeftController = true;
                    LeftControllerPos = xrOrigin != null ? xrOrigin.TransformPointFromTrackingSpace(lPos) : lPos;
                    LeftControllerRot = xrOrigin != null ? xrOrigin.TransformRotationFromTrackingSpace(lRot) : lRot;
                }
                l.TryGetFeatureValue(CommonUsages.menuButton, out menu);
                l.TryGetFeatureValue(CommonUsages.gripButton, out lGrip);
                l.TryGetFeatureValue(CommonUsages.trigger, out lTrigVal);
                if (l.TryGetFeatureValue(CommonUsages.primary2DAxis, out Vector2 stick))
                    MoveStick = stick;
            }

            bool rTrig = rTrigVal > 0.65f;
            bool lTrig = lTrigVal > 0.65f;

            // Seamless bare-hand pinch aim fallback when physical controllers are set down
            if (!HasRightController && hands != null && hands.HasHandAimRay)
            {
                HasRightController = true;
                RightPointerIsHandAim = true;
                RightControllerPos = hands.HandAimOrigin;
                RightControllerRot = hands.HandAimRotation;
                RightControllerVelocity = hands.HandAimVelocity;
                RightTriggerPressed = hands.HandPinchPressed;
                RightTriggerReleased = hands.HandPinchReleased;
                RightTriggerHeld = hands.HandPinchHeld;
            }
            else
            {
                RightTriggerPressed = rTrig && !_prevRightTrigger;
                RightTriggerReleased = !rTrig && _prevRightTrigger;
                RightTriggerHeld = rTrig;
            }

            if (primary && !_prevPrimary) PlayPausePressed = true;
            if (secondary && !_prevSecondary) NextShowPressed = true;
            if (rGrip && !_prevRightGrip) ToggleHudPressed = true;
            if (lGrip && !_prevLeftGrip) TogglePalmPressed = true;
            if (menu && !_prevMenu) ToggleBenchPressed = true;
            if (lTrig && !_prevLeftTrigger) CycleXrayPressed = true;

            _prevPrimary = primary;
            _prevSecondary = secondary;
            _prevRightGrip = rGrip;
            _prevLeftGrip = lGrip;
            _prevMenu = menu;
            _prevRightTrigger = rTrig;
            _prevLeftTrigger = lTrig;
        }
    }
}

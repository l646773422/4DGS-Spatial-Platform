using System;
using System.Collections.Generic;
using Lumina.Core;
using Lumina.XR;
using UnityEngine;
using UnityEngine.XR;
#if ENABLE_INPUT_SYSTEM
using UnityEngine.InputSystem;
using UnityEngine.InputSystem.Controls;
using UnityEngine.InputSystem.XR;
using UnityEngine.XR.OpenXR.Features.Interactions;
#endif

namespace Lumina.Playback
{
    /// <summary>
    /// Unified desktop + OpenXR controller + bare-hand pinch input wrapper.
    /// Always reads OpenXR AIM / POINTER pose (pointerPosition/pointerRotation, NOT grip sword pose!)
    /// from OculusTouchController / KHRSimpleController / HandInteractionProfile (XR_EXT_hand_interaction),
    /// transforms through XrOriginRig into world space, and fuses XR_EXT_hand_interaction pinchValue /
    /// pointerActivated with 21-joint OpenXrHandsBridge pinch so clicking works reliably with both
    /// PICO controllers and bare hands.
    /// </summary>
    public sealed class XrInputAdapter
    {
        private readonly List<UnityEngine.XR.InputDevice> _rightHand = new List<UnityEngine.XR.InputDevice>();
        private readonly List<UnityEngine.XR.InputDevice> _leftHand = new List<UnityEngine.XR.InputDevice>();
        private bool _prevPrimary;
        private bool _prevSecondary;
        private bool _prevLeftPrimary;
        private bool _prevLeftSecondary;
        private bool _prevRightGrip;
        private bool _prevLeftGrip;
        private bool _prevMenu;
        private bool _prevRightTrigger;
        private bool _prevLeftTrigger;
        private bool _rightTriggerArmed;
        private bool _leftTriggerArmed;
        private float _pinchPulseTimer;
        private float _leftTriggerPulseTimer;
        private string _lastPointerSource = "";
        private bool _hasSmoothedHandPose;
        private Vector3 _smoothedHandPos;
        private Quaternion _smoothedHandRot = Quaternion.identity;
        private readonly PointerRayArbitrator _pointerArbitrator = new PointerRayArbitrator();
        private readonly GazeStabilizer _gazeStabilizer = new GazeStabilizer();

        // Independent bare-hand left/right pinch edge state (for ambidextrous Eye/Head-Gaze confirm)
        private bool _prevLeftBarePinch;
        private bool _prevRightBarePinch;
        private bool _leftBarePinchArmed;
        private bool _rightBarePinchArmed;
        private bool _leftBarePinchPressed;
        private bool _leftBarePinchHeld;
        private bool _leftBarePinchReleased;
        private bool _rightBarePinchPressed;
        private bool _rightBarePinchHeld;
        private bool _rightBarePinchReleased;
        private Vector3 _leftBarePinchPos;
        private Vector3 _leftBareHandVel;
        private Vector3 _rightBarePinchPos;
        private Vector3 _rightBareHandVel;
        private bool _hasLeftBareHand;
        private bool _hasRightBareHand;
        private bool _primaryButtonEdgeThisFrame;
        private bool _uiConsumedPrimaryButtonThisFrame;

        // Per-frame interactive UI/prop hover telemetry (single source of truth for reticle & automation)
        private string _rawHoveredTargetThisFrame = "";
        private Vector3 _rawHitPointThisFrame;
        private float _rawHitDistThisFrame = float.MaxValue;
        private bool _hasRawHitThisFrame;
        private string _lastFrameHoveredTargetId = "";
        private Vector3 _lastFrameHitPointWS;
        private float _lastFrameHitDist;
        private bool _lastFrameHadInteractiveHit;

        // PC / Automation gaze simulation state (zero effect unless explicitly enabled)
        private bool _gazeSimEnabled;
        private GazePointerMode _gazeSimRequestedMode = GazePointerMode.EyeGaze;
        private bool _gazeSimForceHeadFallback;
        private bool _gazeSimEyeTracked = true;
        private bool _gazeSimHasCustomRay;
        private Vector3 _gazeSimOriginWS;
        private Vector3 _gazeSimDirectionWS = Vector3.forward;
        private float _gazeSimPinchClose01;
        private bool _gazeSimPendingConfirm;
        private bool _gazeSimPendingConfirmLeft;
        private bool _gazeSimConfirmPressedThisFrame;
        private bool _gazeSimConfirmHeld;
        private bool _gazeSimConfirmReleasedThisFrame;
        private Vector3 _gazeSimHandOffset = new Vector3(0.22f, -0.18f, 0.36f);
        private Vector3 _gazeSimHandVel;

        public GazePointerMode CurrentGazeMode { get; private set; } = GazePointerMode.DesktopMouse;
        public bool EyeTrackingActive { get; private set; }
        public bool EyeTrackingSupported { get; private set; }
        public bool EyeTrackingAuthorized { get; private set; } = true;
        public bool InBlinkHold { get; private set; }
        public bool PrePinchLocked { get; private set; }
        public bool LegacyRayEnabled { get; private set; } = GazePointerConfig.DefaultLegacyRayEnabled;
        public bool IsGazeSimulationActive => _gazeSimEnabled;
        public Vector3 CurrentGazeOriginWS { get; private set; }
        public Vector3 CurrentGazeDirectionWS { get; private set; } = Vector3.forward;
        public string HoveredTargetId => _hasRawHitThisFrame ? _rawHoveredTargetThisFrame : _lastFrameHoveredTargetId;
        public bool HasInteractiveHitThisFrame => _hasRawHitThisFrame;
        public Vector3 LastInteractiveHitPointWS => _hasRawHitThisFrame ? _rawHitPointThisFrame : _lastFrameHitPointWS;
        public float LastInteractiveHitDistance => _hasRawHitThisFrame ? _rawHitDistThisFrame : _lastFrameHitDist;
        public bool AnyConfirmPressed =>
            RightTriggerPressed || LeftTriggerPressed ||
            _rightBarePinchPressed || _leftBarePinchPressed ||
            _gazeSimConfirmPressedThisFrame;
        public bool AnyConfirmHeld =>
            RightTriggerHeld || LeftTriggerHeld ||
            _rightBarePinchHeld || _leftBarePinchHeld ||
            _gazeSimConfirmHeld;
        public bool AnyConfirmReleased =>
            RightTriggerReleased || LeftTriggerReleased ||
            _rightBarePinchReleased || _leftBarePinchReleased ||
            _gazeSimConfirmReleasedThisFrame;
        public bool AnyUiConfirmClickedThisFrame { get; private set; }
        public bool LastConfirmWasLeftHand { get; private set; }
        public bool CanSendControllerHaptics =>
            XRSettings.isDeviceActive && !RightPointerIsHandAim && (HasRightController || HasLeftController);

        /// <summary>
        /// Sends a gentle OpenXR controller haptic impulse (amplitude 0..1, duration in seconds).
        /// Safely no-ops on bare-hand tracking or devices without impulse haptic support.
        /// </summary>
        public bool TrySendLightHaptic(bool preferLeft, float amplitude, float durationSec)
        {
            if (!CanSendControllerHaptics) return false;
            float amp = Mathf.Clamp01(amplitude);
            float dur = Mathf.Clamp(durationSec, 0.005f, 0.10f);
            try
            {
                XRNode node = (preferLeft && HasLeftController) ? XRNode.LeftHand
                    : (HasRightController ? XRNode.RightHand : XRNode.LeftHand);
                UnityEngine.XR.InputDevice dev = InputDevices.GetDeviceAtXRNode(node);
                if (!dev.isValid) return false;
                if (dev.TryGetHapticCapabilities(out HapticCapabilities caps) && caps.supportsImpulse)
                {
                    return dev.SendHapticImpulse(0u, amp, dur);
                }
            }
            catch
            {
                // Graceful no-op on runtimes/devices that decline haptic calls
            }
            return false;
        }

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
        public bool LeftTriggerHeld { get; private set; }
        public bool LeftTriggerPressed { get; private set; }
        public bool LeftTriggerReleased { get; private set; }
        public float LeftTriggerPulse01 => Mathf.Clamp01(_leftTriggerPulseTimer / 0.26f);
        public bool DesktopClickPressed { get; private set; }
        public bool DesktopLeftClickPressed => DesktopClickPressed;
        public bool DesktopLeftClickHeld { get; private set; }
        public bool DesktopLeftClickReleased { get; private set; }
        public bool EscapePressed { get; private set; }
        public bool MutePressed { get; private set; }
        public bool SnapPressed { get; private set; }
        public bool ChargedSnapPressed { get; private set; }
        public bool SwapActorPressed { get; private set; }
        public bool ToggleGuidePressed { get; private set; }
        public bool ToggleQualityPressed { get; private set; }
        public bool PagePrevPressed { get; private set; }
        public bool PageNextPressed { get; private set; }
        public bool RealityTogglePressed { get; private set; }
        public bool CycleHandSkinPressed { get; private set; }
        public bool TelekinesisTogglePressed { get; private set; }
        public bool ToggleLotusPressed { get; private set; }
        public bool SkipProloguePressed { get; private set; }
        public bool ToggleFullscreenPressed { get; private set; }
        public Vector2 DesktopPointerScreenPos { get; private set; }

        public Vector2 MoveStick { get; private set; }
        public float TurnAxis { get; private set; }

        public bool HasRightController { get; private set; }
        public bool RightPointerIsHandAim { get; private set; }
        public float PinchClose01 { get; private set; }
        public float PinchPulse01 => Mathf.Clamp01(_pinchPulseTimer / 0.26f);
        public Vector3 RightControllerPos { get; private set; }
        public Quaternion RightControllerRot { get; private set; } = Quaternion.identity;
        public Vector3 RightControllerVelocity { get; private set; }

        public bool HasLeftController { get; private set; }
        public Vector3 LeftControllerPos { get; private set; }
        public Quaternion LeftControllerRot { get; private set; } = Quaternion.identity;
        public Vector3 LeftControllerVelocity { get; private set; }

        public string ActivePointerSource => _lastPointerSource;
        public PointerHandSide DominantPointerHand => _pointerArbitrator.DominantHand;

        public void SetLegacyRayEnabled(bool enabled)
        {
            LegacyRayEnabled = enabled;
        }

        public void ConfigureGazeSimulation(
            bool enabled,
            GazePointerMode? mode = null,
            bool? eyeTracked = null,
            bool? forceHeadFallback = null,
            Vector3? originWS = null,
            Vector3? directionWS = null,
            float? pinchClose01 = null)
        {
            _gazeSimEnabled = enabled;
            if (!enabled)
            {
                _gazeSimHasCustomRay = false;
                _gazeSimPendingConfirm = false;
                _gazeSimConfirmHeld = false;
                _gazeSimPinchClose01 = 0f;
                _gazeSimForceHeadFallback = false;
                _gazeStabilizer.Reset();
                return;
            }

            if (mode.HasValue)
            {
                _gazeSimRequestedMode = mode.Value;
                if (mode.Value == GazePointerMode.HeadGaze)
                    _gazeSimForceHeadFallback = true;
                else if (mode.Value == GazePointerMode.EyeGaze)
                    _gazeSimForceHeadFallback = false;
            }
            if (forceHeadFallback.HasValue) _gazeSimForceHeadFallback = forceHeadFallback.Value;
            if (eyeTracked.HasValue) _gazeSimEyeTracked = eyeTracked.Value;
            if (originWS.HasValue && directionWS.HasValue && directionWS.Value.sqrMagnitude > 1e-6f)
            {
                _gazeSimHasCustomRay = true;
                _gazeSimOriginWS = originWS.Value;
                _gazeSimDirectionWS = directionWS.Value.normalized;
            }
            if (pinchClose01.HasValue) _gazeSimPinchClose01 = Mathf.Clamp01(pinchClose01.Value);
        }

        public void QueueSimulatedConfirm(bool leftHand = false)
        {
            _gazeSimPendingConfirm = true;
            _gazeSimPendingConfirmLeft = leftHand;
        }

        public void SetSimulatedGrabHand(Vector3 offsetFromHead, Vector3 velocity, bool held)
        {
            _gazeSimHandOffset = offsetFromHead;
            _gazeSimHandVel = velocity;
            if (!held && _gazeSimConfirmHeld) _gazeSimConfirmReleasedThisFrame = true;
            _gazeSimConfirmHeld = held;
        }

        /// <summary>
        /// Called by UI/prop controllers whenever the pointer hits an interactive element this frame.
        /// Keeps the closest interactive hit as the authoritative hover target for subtle reticle &amp; telemetry.
        /// </summary>
        public void ReportInteractiveHover(string targetId, Vector3 hitPointWS, float distance)
        {
            if (string.IsNullOrEmpty(targetId)) return;
            if (!_hasRawHitThisFrame || distance < _rawHitDistThisFrame)
            {
                _hasRawHitThisFrame = true;
                _rawHoveredTargetThisFrame = targetId;
                _rawHitPointThisFrame = hitPointWS;
                _rawHitDistThisFrame = distance;
            }
        }

        public void FinalizeFrameHover(float dt)
        {
            var aimDir = new Float3(CurrentGazeDirectionWS.x, CurrentGazeDirectionWS.y, CurrentGazeDirectionWS.z);
            string rawId = _hasRawHitThisFrame ? _rawHoveredTargetThisFrame : null;
            string stable = _gazeStabilizer.ResolveStableTarget(rawId, aimDir, dt, allowInstantDesktop: true);
            _lastFrameHoveredTargetId = !string.IsNullOrEmpty(rawId) ? rawId : stable;
            _lastFrameHadInteractiveHit = _hasRawHitThisFrame;
            if (_hasRawHitThisFrame)
            {
                _lastFrameHitPointWS = _rawHitPointThisFrame;
                _lastFrameHitDist = _rawHitDistThisFrame;
            }
        }

        public bool ConsumePrimaryButtonIfUnusedByUi()
        {
            if (_primaryButtonEdgeThisFrame && !_uiConsumedPrimaryButtonThisFrame && !_hasRawHitThisFrame)
                return true;
            return false;
        }

        /// <summary>
        /// Returns 3D hand/controller position, velocity, and rotation for VisionOS Look-Pinch-Move manipulation.
        /// </summary>
        public bool TryGetGrabHandPose(bool isLeftHand, out Vector3 pos, out Vector3 vel, out Quaternion rot)
        {
            if (XRSettings.isDeviceActive)
            {
                if (isLeftHand)
                {
                    if (_hasLeftBareHand)
                    {
                        pos = _leftBarePinchPos;
                        vel = _leftBareHandVel;
                        rot = Quaternion.identity;
                        return true;
                    }
                    if (HasLeftController)
                    {
                        pos = LeftControllerPos;
                        vel = LeftControllerVelocity;
                        rot = LeftControllerRot;
                        return true;
                    }
                }
                else
                {
                    if (_hasRightBareHand)
                    {
                        pos = _rightBarePinchPos;
                        vel = _rightBareHandVel;
                        rot = Quaternion.identity;
                        return true;
                    }
                    if (HasRightController)
                    {
                        pos = RightControllerPos;
                        vel = RightControllerVelocity;
                        rot = RightControllerRot;
                        return true;
                    }
                }
            }
            else if (_gazeSimEnabled && Camera.main != null)
            {
                Transform ct = Camera.main.transform;
                pos = ct.position + ct.right * _gazeSimHandOffset.x + ct.up * _gazeSimHandOffset.y + ct.forward * _gazeSimHandOffset.z;
                vel = _gazeSimHandVel;
                rot = ct.rotation;
                return true;
            }

            pos = Vector3.zero;
            vel = Vector3.zero;
            rot = Quaternion.identity;
            return false;
        }

        public bool IsGrabHandHeld(bool isLeftHand)
        {
            if (XRSettings.isDeviceActive)
            {
                return isLeftHand
                    ? (LeftTriggerHeld || _leftBarePinchHeld)
                    : (RightTriggerHeld || _rightBarePinchHeld);
            }
            if (_gazeSimEnabled) return _gazeSimConfirmHeld;
            return DesktopLeftClickHeld;
        }

        public bool IsGrabHandReleased(bool isLeftHand)
        {
            if (XRSettings.isDeviceActive)
            {
                return isLeftHand
                    ? (LeftTriggerReleased || _leftBarePinchReleased)
                    : (RightTriggerReleased || _rightBarePinchReleased);
            }
            if (_gazeSimEnabled) return _gazeSimConfirmReleasedThisFrame || !_gazeSimConfirmHeld;
            return DesktopLeftClickReleased || !DesktopLeftClickHeld;
        }

        /// <summary>
        /// Disarms the pinch/trigger edge detector (matching Web AmbidextrousInputRouter.reset())
        /// so entering Cinema Lobby or Theatre NEVER fires a stray click until the user opens their hand/releases trigger.
        /// </summary>
        public void ResetPinchArmed()
        {
            _rightTriggerArmed = false;
            _leftTriggerArmed = false;
            _leftBarePinchArmed = false;
            _rightBarePinchArmed = false;
            _prevRightTrigger = false;
            _prevLeftTrigger = false;
            _prevLeftBarePinch = false;
            _prevRightBarePinch = false;
            RightTriggerPressed = false;
            RightTriggerHeld = false;
            LeftTriggerPressed = false;
            LeftTriggerHeld = false;
            _leftBarePinchPressed = false;
            _leftBarePinchHeld = false;
            _rightBarePinchPressed = false;
            _rightBarePinchHeld = false;
            _pointerArbitrator.Reset();
        }

        public bool TryGetRightPointerRay(out Ray ray)
        {
            if (XRSettings.isDeviceActive && HasRightController)
            {
                ray = new Ray(RightControllerPos, RightControllerRot * Vector3.forward);
                return true;
            }
            ray = default;
            return false;
        }

        public bool TryGetLeftPointerRay(out Ray ray)
        {
            if (XRSettings.isDeviceActive && HasLeftController && !RightPointerIsHandAim)
            {
                ray = new Ray(LeftControllerPos, LeftControllerRot * Vector3.forward);
                return true;
            }
            ray = default;
            return false;
        }

        public bool TryGetDesktopPointerRay(out Ray ray)
        {
            if (!XRSettings.isDeviceActive && Camera.main != null)
            {
                ray = Camera.main.ScreenPointToRay(DesktopPointerScreenPos);
                return true;
            }
            ray = default;
            return false;
        }

        /// <summary>
        /// Unified Wave 5 UI/prop pointer resolver:
        /// - EyeGaze / HeadGaze (default XR &amp; PC gaze sim): stabilized gaze ray + ANY-hand Pinch / Trigger / A-button confirm (NO dwell-to-click).
        /// - LegacyRay (debug toggle ON): ambidextrous Left/Right controller or bare-hand ray via PointerRayArbitrator.
        /// - DesktopMouse (default PC): standard ScreenPointToRay + Left Click.
        /// hitDistanceTester returns hit distance (&gt;= 0) on hit, or negative (&lt; 0) on miss.
        /// </summary>
        public bool TryResolveUiPointer(
            Func<Ray, float> hitDistanceTester,
            out Ray activeRay,
            out bool clicked,
            out bool isLeftHand)
        {
            activeRay = default;
            clicked = false;
            isLeftHand = false;

            if (CurrentGazeMode == GazePointerMode.DesktopMouse)
            {
                if (!TryGetDesktopPointerRay(out Ray deskRay)) return false;
                activeRay = deskRay;
                clicked = DesktopLeftClickPressed;
                if (clicked && hitDistanceTester != null && hitDistanceTester(deskRay) >= 0f)
                {
                    AnyUiConfirmClickedThisFrame = true;
                    LastConfirmWasLeftHand = false;
                }
                return true;
            }

            if (CurrentGazeMode == GazePointerMode.EyeGaze || CurrentGazeMode == GazePointerMode.HeadGaze)
            {
                activeRay = new Ray(CurrentGazeOriginWS, CurrentGazeDirectionWS);
                float hitDist = hitDistanceTester != null ? hitDistanceTester(activeRay) : -1f;
                bool hitUi = hitDist >= 0f;

                bool leftConfirm = LeftTriggerPressed || _leftBarePinchPressed || (_gazeSimConfirmPressedThisFrame && _gazeSimPendingConfirmLeft);
                bool rightConfirm = RightTriggerPressed || _rightBarePinchPressed || (_gazeSimConfirmPressedThisFrame && !_gazeSimPendingConfirmLeft);
                bool aButtonConfirm = hitUi && _primaryButtonEdgeThisFrame;

                if (aButtonConfirm)
                {
                    _uiConsumedPrimaryButtonThisFrame = true;
                }

                clicked = leftConfirm || rightConfirm || aButtonConfirm;
                isLeftHand = leftConfirm && !rightConfirm;
                if (clicked && hitUi)
                {
                    AnyUiConfirmClickedThisFrame = true;
                    LastConfirmWasLeftHand = isLeftHand;
                }
                return true;
            }

            // LegacyRay debug mode
            if (!XRSettings.isDeviceActive && _gazeSimEnabled)
            {
                activeRay = new Ray(CurrentGazeOriginWS, CurrentGazeDirectionWS);
                clicked = _gazeSimConfirmPressedThisFrame || DesktopLeftClickPressed;
                isLeftHand = _gazeSimPendingConfirmLeft;
                if (clicked && hitDistanceTester != null && hitDistanceTester(activeRay) >= 0f)
                {
                    AnyUiConfirmClickedThisFrame = true;
                    LastConfirmWasLeftHand = isLeftHand;
                }
                return true;
            }

            bool hasRight = TryGetRightPointerRay(out Ray rRay);
            bool hasLeft = TryGetLeftPointerRay(out Ray lRay);
            float rDist = hasRight && hitDistanceTester != null ? hitDistanceTester(rRay) : -1f;
            float lDist = hasLeft && hitDistanceTester != null ? hitDistanceTester(lRay) : -1f;

            var arb = _pointerArbitrator.Resolve(new PointerArbitrationInput(
                isXrActive: true,
                hasRightRay: hasRight,
                rightIsBareHand: RightPointerIsHandAim,
                rightPressed: RightTriggerPressed,
                rightHeld: RightTriggerHeld,
                rightHitUi: rDist >= 0f,
                rightHitDistance: rDist >= 0f ? rDist : float.MaxValue,
                hasLeftRay: hasLeft,
                leftPressed: LeftTriggerPressed,
                leftHeld: LeftTriggerHeld,
                leftHitUi: lDist >= 0f,
                leftHitDistance: lDist >= 0f ? lDist : float.MaxValue));

            if (arb.ActiveSide == PointerHandSide.Left && hasLeft)
            {
                activeRay = lRay;
                clicked = arb.Clicked || (lDist >= 0f && _primaryButtonEdgeThisFrame);
                if (lDist >= 0f && _primaryButtonEdgeThisFrame) _uiConsumedPrimaryButtonThisFrame = true;
                isLeftHand = true;
                if (clicked && lDist >= 0f) { AnyUiConfirmClickedThisFrame = true; LastConfirmWasLeftHand = true; }
                return true;
            }
            if (arb.ActiveSide == PointerHandSide.Right && hasRight)
            {
                activeRay = rRay;
                clicked = arb.Clicked || (rDist >= 0f && _primaryButtonEdgeThisFrame);
                if (rDist >= 0f && _primaryButtonEdgeThisFrame) _uiConsumedPrimaryButtonThisFrame = true;
                isLeftHand = false;
                if (clicked && rDist >= 0f) { AnyUiConfirmClickedThisFrame = true; LastConfirmWasLeftHand = false; }
                return true;
            }
            return false;
        }

        public void Poll(XrOriginRig xrOrigin = null, OpenXrHandsBridge hands = null, OpenXrEyeGazeBridge eyeGaze = null)
        {
            _hasRawHitThisFrame = false;
            _rawHoveredTargetThisFrame = "";
            _rawHitDistThisFrame = float.MaxValue;
            AnyUiConfirmClickedThisFrame = false;
            _primaryButtonEdgeThisFrame = false;
            _uiConsumedPrimaryButtonThisFrame = false;
            _gazeSimConfirmPressedThisFrame = false;
            _gazeSimConfirmReleasedThisFrame = false;
            _leftBarePinchPressed = false;
            _leftBarePinchReleased = false;
            _rightBarePinchPressed = false;
            _rightBarePinchReleased = false;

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
            LeftTriggerPressed = false;
            LeftTriggerReleased = false;
            DesktopClickPressed = false;
            DesktopLeftClickHeld = false;
            DesktopLeftClickReleased = false;
            EscapePressed = false;
            MutePressed = false;
            SnapPressed = false;
            ChargedSnapPressed = false;
            SwapActorPressed = false;
            ToggleGuidePressed = false;
            ToggleQualityPressed = false;
            PagePrevPressed = false;
            PageNextPressed = false;
            RealityTogglePressed = false;
            CycleHandSkinPressed = false;
            TelekinesisTogglePressed = false;
            ToggleLotusPressed = false;
            SkipProloguePressed = false;
            ToggleFullscreenPressed = false;
            MoveStick = Vector2.zero;
            TurnAxis = 0f;

#if ENABLE_INPUT_SYSTEM
            var kb = Keyboard.current;
            if (kb != null)
            {
                if (kb.spaceKey.wasPressedThisFrame) PlayPausePressed = true;
                if (kb.rKey.wasPressedThisFrame) RestartPressed = true;
                if (kb.nKey.wasPressedThisFrame) NextShowPressed = true;
                if (kb.hKey.wasPressedThisFrame || kb.f3Key.wasPressedThisFrame) ToggleHudPressed = true;
                if (kb.bKey.wasPressedThisFrame) ToggleBenchPressed = true;
                if (kb.fKey.wasPressedThisFrame) CycleFfrPressed = true;
                if (kb.iKey.wasPressedThisFrame) IgnitePressed = true;
                if (kb.xKey.wasPressedThisFrame) CycleXrayPressed = true;
                if (kb.pKey.wasPressedThisFrame) TogglePalmPressed = true;
                if (kb.eKey.wasPressedThisFrame) CycleActorFxPressed = true;
                if (kb.gKey.wasPressedThisFrame) TogglePropsTablePressed = true;
                if (kb.escapeKey.wasPressedThisFrame) EscapePressed = true;
                if (kb.mKey.wasPressedThisFrame) MutePressed = true;
                if (kb.sKey.wasPressedThisFrame)
                {
                    if (kb.leftShiftKey.isPressed || kb.rightShiftKey.isPressed) ChargedSnapPressed = true;
                    else SnapPressed = true;
                }
                if (kb.cKey.wasPressedThisFrame) SwapActorPressed = true;
                if (kb.f1Key.wasPressedThisFrame) ToggleGuidePressed = true;
                if (kb.f2Key.wasPressedThisFrame) ToggleQualityPressed = true;
                if (kb.leftArrowKey.wasPressedThisFrame || kb.pageUpKey.wasPressedThisFrame) PagePrevPressed = true;
                if (kb.rightArrowKey.wasPressedThisFrame || kb.pageDownKey.wasPressedThisFrame) PageNextPressed = true;
                if (kb.vKey.wasPressedThisFrame) RealityTogglePressed = true;
                if (kb.kKey.wasPressedThisFrame) CycleHandSkinPressed = true;
                if (kb.tKey.wasPressedThisFrame) TelekinesisTogglePressed = true;
                if (kb.lKey.wasPressedThisFrame) ToggleLotusPressed = true;
                bool altHeld = kb.leftAltKey.isPressed || kb.rightAltKey.isPressed;
                bool enterPressed = kb.enterKey.wasPressedThisFrame || kb.numpadEnterKey.wasPressedThisFrame;
                if (kb.f11Key.wasPressedThisFrame || (altHeld && enterPressed))
                    ToggleFullscreenPressed = true;
                else if ((!altHeld && enterPressed) || kb.tabKey.wasPressedThisFrame)
                    SkipProloguePressed = true;
            }
            var mouse = Mouse.current;
            if (mouse != null)
            {
                DesktopPointerScreenPos = mouse.position.ReadValue();
                bool noAlt = kb == null || !kb.altKey.isPressed;
                if (mouse.leftButton.wasPressedThisFrame && noAlt)
                    DesktopClickPressed = true;
                if (mouse.leftButton.isPressed && noAlt)
                    DesktopLeftClickHeld = true;
                if (mouse.leftButton.wasReleasedThisFrame)
                    DesktopLeftClickReleased = true;
            }
#elif ENABLE_LEGACY_INPUT_MANAGER
            if (Input.GetKeyDown(KeyCode.Space)) PlayPausePressed = true;
            if (Input.GetKeyDown(KeyCode.R)) RestartPressed = true;
            if (Input.GetKeyDown(KeyCode.N)) NextShowPressed = true;
            if (Input.GetKeyDown(KeyCode.H) || Input.GetKeyDown(KeyCode.F3)) ToggleHudPressed = true;
            if (Input.GetKeyDown(KeyCode.B)) ToggleBenchPressed = true;
            if (Input.GetKeyDown(KeyCode.F)) CycleFfrPressed = true;
            if (Input.GetKeyDown(KeyCode.I)) IgnitePressed = true;
            if (Input.GetKeyDown(KeyCode.X)) CycleXrayPressed = true;
            if (Input.GetKeyDown(KeyCode.P)) TogglePalmPressed = true;
            if (Input.GetKeyDown(KeyCode.E)) CycleActorFxPressed = true;
            if (Input.GetKeyDown(KeyCode.G)) TogglePropsTablePressed = true;
            if (Input.GetKeyDown(KeyCode.Escape)) EscapePressed = true;
            if (Input.GetKeyDown(KeyCode.M)) MutePressed = true;
            if (Input.GetKeyDown(KeyCode.S))
            {
                if (Input.GetKey(KeyCode.LeftShift) || Input.GetKey(KeyCode.RightShift)) ChargedSnapPressed = true;
                else SnapPressed = true;
            }
            if (Input.GetKeyDown(KeyCode.C)) SwapActorPressed = true;
            if (Input.GetKeyDown(KeyCode.F1)) ToggleGuidePressed = true;
            if (Input.GetKeyDown(KeyCode.F2)) ToggleQualityPressed = true;
            if (Input.GetKeyDown(KeyCode.LeftArrow) || Input.GetKeyDown(KeyCode.PageUp)) PagePrevPressed = true;
            if (Input.GetKeyDown(KeyCode.RightArrow) || Input.GetKeyDown(KeyCode.PageDown)) PageNextPressed = true;
            if (Input.GetKeyDown(KeyCode.V)) RealityTogglePressed = true;
            if (Input.GetKeyDown(KeyCode.K)) CycleHandSkinPressed = true;
            if (Input.GetKeyDown(KeyCode.T)) TelekinesisTogglePressed = true;
            if (Input.GetKeyDown(KeyCode.L)) ToggleLotusPressed = true;
            bool legacyAlt = Input.GetKey(KeyCode.LeftAlt) || Input.GetKey(KeyCode.RightAlt);
            bool legacyEnter = Input.GetKeyDown(KeyCode.Return) || Input.GetKeyDown(KeyCode.KeypadEnter);
            if (Input.GetKeyDown(KeyCode.F11) || (legacyAlt && legacyEnter))
                ToggleFullscreenPressed = true;
            else if ((!legacyAlt && legacyEnter) || Input.GetKeyDown(KeyCode.Tab))
                SkipProloguePressed = true;
            DesktopPointerScreenPos = Input.mousePosition;
            if (Input.GetMouseButtonDown(0)) DesktopClickPressed = true;
            DesktopLeftClickHeld = Input.GetMouseButton(0);
            if (Input.GetMouseButtonUp(0)) DesktopLeftClickReleased = true;
#endif

            HasRightController = false;
            RightPointerIsHandAim = false;
            HasLeftController = false;
            PinchClose01 = 0f;
            if (_pinchPulseTimer > 0f) _pinchPulseTimer = Mathf.Max(0f, _pinchPulseTimer - Time.unscaledDeltaTime);
            if (_leftTriggerPulseTimer > 0f) _leftTriggerPulseTimer = Mathf.Max(0f, _leftTriggerPulseTimer - Time.unscaledDeltaTime);
            if (!XRSettings.isDeviceActive)
            {
                RightTriggerHeld = false;
                LeftTriggerHeld = false;
                _leftBarePinchHeld = false;
                _rightBarePinchHeld = false;
                _hasLeftBareHand = false;
                _hasRightBareHand = false;
                UpdateGazePipeline(eyeGaze: null, dt: Time.unscaledDeltaTime);
                return;
            }

            bool primary = false, secondary = false, leftPrimary = false, leftSecondary = false, rGrip = false, lGrip = false, menu = false;
            bool rTriggerActive = false;
            bool rTriggerOpen = true;
            bool lTriggerActive = false;
            string sourceLabel = "None";

#if ENABLE_INPUT_SYSTEM
            // 1. Inspect OpenXR InputSystem devices directly so we ALWAYS get aim/pose (pointerPosition/pointerRotation)
            //    rather than grip/pose (devicePosition/deviceRotation, which points like holding a sword!).
            HandInteractionProfile.HandInteraction rightHandInter = null;
            HandInteractionProfile.HandInteraction leftHandInter = null;
            HandCommonPosesInteraction.HandInteractionPoses rightCommonPoses = null;
            HandCommonPosesInteraction.HandInteractionPoses leftCommonPoses = null;
            XRController rightPhysCtrl = null;
            XRController leftPhysCtrl = null;

            var allDevices = InputSystem.devices;
            for (int i = 0; i < allDevices.Count; i++)
            {
                var dev = allDevices[i];
                if (dev == null || !dev.enabled) continue;

                bool isRight = HasUsage(dev, UnityEngine.InputSystem.CommonUsages.RightHand);
                bool isLeft = HasUsage(dev, UnityEngine.InputSystem.CommonUsages.LeftHand);
                if (!isRight && !isLeft) continue;

                if (dev is HandInteractionProfile.HandInteraction hi)
                {
                    if (isRight) rightHandInter = hi;
                    else leftHandInter = hi;
                }
                else if (dev is HandCommonPosesInteraction.HandInteractionPoses hp)
                {
                    if (isRight) rightCommonPoses = hp;
                    else leftCommonPoses = hp;
                }
                else if (dev is XRController xrc)
                {
                    // Physical controller (OculusTouchController, KHRSimpleController, etc.)
                    if (isRight) rightPhysCtrl = xrc;
                    else leftPhysCtrl = xrc;
                }
            }

            // 1A. Physical Controllers:
            // On PICO, XRHandSubsystem can remain transiently tracked while the user holds/presses controllers.
            // Always inspect physical controller buttons when a controller device is tracked so Left X (X-Ray Lens),
            // Left Y (Actor Swap), and Left Grip (Palm Dancer) are NEVER silently dropped!
            bool physRightTracked = rightPhysCtrl != null && TryReadControllerAimPose(rightPhysCtrl, out Vector3 prPos, out Quaternion prRot);
            bool physLeftTracked = leftPhysCtrl != null && TryReadControllerAimPose(leftPhysCtrl, out Vector3 plPos, out Quaternion plRot);

            bool pPrimary = false, pSecondary = false, pLeftPrimary = false, pLeftSecondary = false;
            bool pRGrip = false, pLGrip = false, pMenu = false, pRTrig = false, pLTrig = false;
            if (physLeftTracked)
                ReadControllerButtons(leftPhysCtrl, isRight: false, ref pPrimary, ref pSecondary, ref pLeftPrimary, ref pLeftSecondary, ref pRGrip, ref pLGrip, ref pMenu, ref pRTrig, ref pLTrig);
            if (physRightTracked)
                ReadControllerButtons(rightPhysCtrl, isRight: true, ref pPrimary, ref pSecondary, ref pLeftPrimary, ref pLeftSecondary, ref pRGrip, ref pLGrip, ref pMenu, ref pRTrig, ref pLTrig);

            bool anyPhysButtonPressed = pPrimary || pSecondary || pLeftPrimary || pLeftSecondary || pRGrip || pLGrip || pMenu || pRTrig || pLTrig;
            bool handsTrackedNow = hands != null && hands.AnyHandTracked;
            bool usePhysicalControllers = !handsTrackedNow || anyPhysButtonPressed;

            // Always forward physical controller action buttons even while bare hands are visible
            if (physLeftTracked || physRightTracked)
            {
                primary |= pPrimary;
                secondary |= pSecondary;
                leftPrimary |= pLeftPrimary;
                leftSecondary |= pLeftSecondary;
                rGrip |= pRGrip;
                lGrip |= pLGrip;
                menu |= pMenu;
            }

            if (physLeftTracked && usePhysicalControllers)
            {
                HasLeftController = true;
                LeftControllerPos = xrOrigin != null ? xrOrigin.TransformPointFromTrackingSpace(plPos) : plPos;
                LeftControllerRot = xrOrigin != null ? xrOrigin.TransformRotationFromTrackingSpace(plRot) : plRot;
                lTriggerActive = pLTrig;
                var velCtrl = leftPhysCtrl.TryGetChildControl<Vector3Control>("deviceVelocity");
                if (velCtrl != null)
                {
                    Vector3 lv = velCtrl.ReadValue();
                    LeftControllerVelocity = xrOrigin != null ? xrOrigin.TransformDirectionFromTrackingSpace(lv) : lv;
                }
            }

            if (physRightTracked && usePhysicalControllers)
            {
                HasRightController = true;
                RightPointerIsHandAim = false;
                RightControllerPos = xrOrigin != null ? xrOrigin.TransformPointFromTrackingSpace(prPos) : prPos;
                RightControllerRot = xrOrigin != null ? xrOrigin.TransformRotationFromTrackingSpace(prRot) : prRot;
                rTriggerActive = pRTrig;
                var velCtrl = rightPhysCtrl.TryGetChildControl<Vector3Control>("deviceVelocity");
                if (velCtrl != null)
                {
                    Vector3 rv = velCtrl.ReadValue();
                    RightControllerVelocity = xrOrigin != null ? xrOrigin.TransformDirectionFromTrackingSpace(rv) : rv;
                }
                sourceLabel = $"Controller({rightPhysCtrl.layout}:aimPose)";
            }

            // 1B. Bare Hand Tracking: use PICO OS calibrated XR_EXT_hand_interaction aimPose
            //     (checking both HandInteractionProfile and HandCommonPosesInteraction) with anti-jitter filtering,
            //     and fuse XR_EXT_hand_interaction pinchValue/pointerActivated with 21-joint OpenXrHandsBridge pinch!
            if (!HasRightController)
            {
                HandInteractionProfile.HandInteraction activeHi = null;
                bool hiRightOk = rightHandInter != null && TryReadHandAimPose(rightHandInter, out Vector3 hiRPos, out Quaternion hiRRot);
                bool hiLeftOk = leftHandInter != null && TryReadHandAimPose(leftHandInter, out Vector3 hiLPos, out Quaternion hiLRot);
                bool cpRightOk = !hiRightOk && rightCommonPoses != null && TryReadCommonHandAimPose(rightCommonPoses, out Vector3 cpRPos, out Quaternion cpRRot);
                bool cpLeftOk = !hiLeftOk && leftCommonPoses != null && TryReadCommonHandAimPose(leftCommonPoses, out Vector3 cpLPos, out Quaternion cpLRot);

                bool preferRight = hands == null || hands.RightHand.Tracked || !hands.LeftHand.Tracked;
                Vector3 rawPos = Vector3.zero;
                Quaternion rawRot = Quaternion.identity;

                if (hiRightOk && preferRight)
                {
                    activeHi = rightHandInter;
                    HasRightController = true;
                    RightPointerIsHandAim = true;
                    rawPos = xrOrigin != null ? xrOrigin.TransformPointFromTrackingSpace(hiRPos) : hiRPos;
                    rawRot = xrOrigin != null ? xrOrigin.TransformRotationFromTrackingSpace(hiRRot) : hiRRot;
                    sourceLabel = "HandInteraction(Right:aimPose)";
                }
                else if (cpRightOk && preferRight)
                {
                    HasRightController = true;
                    RightPointerIsHandAim = true;
                    rawPos = xrOrigin != null ? xrOrigin.TransformPointFromTrackingSpace(cpRPos) : cpRPos;
                    rawRot = xrOrigin != null ? xrOrigin.TransformRotationFromTrackingSpace(cpRRot) : cpRRot;
                    sourceLabel = "HandCommonPoses(Right:aimPose)";
                }
                else if (hiLeftOk)
                {
                    activeHi = leftHandInter;
                    HasRightController = true;
                    RightPointerIsHandAim = true;
                    rawPos = xrOrigin != null ? xrOrigin.TransformPointFromTrackingSpace(hiLPos) : hiLPos;
                    rawRot = xrOrigin != null ? xrOrigin.TransformRotationFromTrackingSpace(hiLRot) : hiLRot;
                    sourceLabel = "HandInteraction(Left:aimPose)";
                }
                else if (cpLeftOk)
                {
                    HasRightController = true;
                    RightPointerIsHandAim = true;
                    rawPos = xrOrigin != null ? xrOrigin.TransformPointFromTrackingSpace(cpLPos) : cpLPos;
                    rawRot = xrOrigin != null ? xrOrigin.TransformRotationFromTrackingSpace(cpLRot) : cpLRot;
                    sourceLabel = "HandCommonPoses(Left:aimPose)";
                }

                if (HasRightController && RightPointerIsHandAim)
                {
                    float pinchVal = activeHi?.pinchValue != null ? activeHi.pinchValue.ReadValue() : 0f;
                    float actVal = activeHi?.pointerActivateValue != null ? activeHi.pointerActivateValue.ReadValue() : 0f;
                    bool actBtn = activeHi?.pointerActivated != null && activeHi.pointerActivated.isPressed;
                    float jointDist = hands != null ? hands.HandPinchDistance : 1f;
                    float jointClose = Mathf.Clamp01(1f - (jointDist - 0.020f) / 0.048f);
                    PinchClose01 = Mathf.Max(Mathf.Max(pinchVal, actVal), jointClose);

                    ApplyHandRayAntiJitter(rawPos, rawRot, PinchClose01, Time.unscaledDeltaTime);

                    bool hiPinch = pinchVal > 0.78f || actVal > 0.78f || actBtn;
                    bool jointPinch = hands != null && hands.HandPinchHeld;
                    bool hiOpen = activeHi == null || (pinchVal < 0.24f && actVal < 0.24f && !actBtn);
                    bool jointOpen = hands == null || hands.HandPinchOpen;
                    rTriggerActive = hiPinch || jointPinch;
                    rTriggerOpen = hiOpen && jointOpen;
                    if (hands != null) RightControllerVelocity = hands.HandAimVelocity;
                }
            }
#endif

            // 2. Fallback to UnityEngine.XR.InputDevices (only if InputSystem didn't provide physical controller & hands aren't active)
            if (!HasRightController && (hands == null || !hands.AnyHandTracked))
            {
                InputDevices.GetDevicesAtXRNode(XRNode.RightHand, _rightHand);
                InputDevices.GetDevicesAtXRNode(XRNode.LeftHand, _leftHand);

                if (_rightHand.Count > 0)
                {
                    var r = _rightHand[0];
                    bool isHandDevice = (r.characteristics & InputDeviceCharacteristics.HandTracking) != 0;
                    bool tracked = !r.TryGetFeatureValue(UnityEngine.XR.CommonUsages.isTracked, out bool tr) || tr;
                    if (!isHandDevice && tracked &&
                        r.TryGetFeatureValue(UnityEngine.XR.CommonUsages.devicePosition, out Vector3 rPos) &&
                        r.TryGetFeatureValue(UnityEngine.XR.CommonUsages.deviceRotation, out Quaternion rRot))
                    {
                        HasRightController = true;
                        RightControllerPos = xrOrigin != null ? xrOrigin.TransformPointFromTrackingSpace(rPos) : rPos;
                        RightControllerRot = xrOrigin != null ? xrOrigin.TransformRotationFromTrackingSpace(rRot) : rRot;
                        sourceLabel = $"XRNode({r.name}:devicePose)";
                    }
                    if (r.TryGetFeatureValue(UnityEngine.XR.CommonUsages.deviceVelocity, out Vector3 rVel))
                        RightControllerVelocity = xrOrigin != null ? xrOrigin.TransformDirectionFromTrackingSpace(rVel) : rVel;
                    r.TryGetFeatureValue(UnityEngine.XR.CommonUsages.primaryButton, out primary);
                    r.TryGetFeatureValue(UnityEngine.XR.CommonUsages.secondaryButton, out secondary);
                    r.TryGetFeatureValue(UnityEngine.XR.CommonUsages.gripButton, out rGrip);
                    if (r.TryGetFeatureValue(UnityEngine.XR.CommonUsages.trigger, out float rTrigVal) && rTrigVal > 0.65f)
                        rTriggerActive = true;
                    if (r.TryGetFeatureValue(UnityEngine.XR.CommonUsages.primary2DAxis, out Vector2 stick))
                        TurnAxis = stick.x;
                }

                if (_leftHand.Count > 0 && !HasLeftController)
                {
                    var l = _leftHand[0];
                    bool isHandDevice = (l.characteristics & InputDeviceCharacteristics.HandTracking) != 0;
                    bool tracked = !l.TryGetFeatureValue(UnityEngine.XR.CommonUsages.isTracked, out bool tr) || tr;
                    if (!isHandDevice && tracked &&
                        l.TryGetFeatureValue(UnityEngine.XR.CommonUsages.devicePosition, out Vector3 lPos) &&
                        l.TryGetFeatureValue(UnityEngine.XR.CommonUsages.deviceRotation, out Quaternion lRot))
                    {
                        HasLeftController = true;
                        LeftControllerPos = xrOrigin != null ? xrOrigin.TransformPointFromTrackingSpace(lPos) : lPos;
                        LeftControllerRot = xrOrigin != null ? xrOrigin.TransformRotationFromTrackingSpace(lRot) : lRot;
                    }
                    if (l.TryGetFeatureValue(UnityEngine.XR.CommonUsages.deviceVelocity, out Vector3 lVel))
                        LeftControllerVelocity = xrOrigin != null ? xrOrigin.TransformDirectionFromTrackingSpace(lVel) : lVel;
                    l.TryGetFeatureValue(UnityEngine.XR.CommonUsages.primaryButton, out leftPrimary);
                    l.TryGetFeatureValue(UnityEngine.XR.CommonUsages.secondaryButton, out leftSecondary);
                    l.TryGetFeatureValue(UnityEngine.XR.CommonUsages.menuButton, out menu);
                    l.TryGetFeatureValue(UnityEngine.XR.CommonUsages.gripButton, out lGrip);
                    if (l.TryGetFeatureValue(UnityEngine.XR.CommonUsages.trigger, out float lTrigVal) && lTrigVal > 0.65f)
                        lTriggerActive = true;
                    if (l.TryGetFeatureValue(UnityEngine.XR.CommonUsages.primary2DAxis, out Vector2 stick))
                        MoveStick = stick;
                }
            }

            // 3. Final fallback: 21-joint OpenXrHandsBridge shoulder-to-pinch ray + joint pinch
            if (!HasRightController && hands != null && hands.HasHandAimRay)
            {
                HasRightController = true;
                RightPointerIsHandAim = true;
                float jointClose = Mathf.Clamp01(1f - (hands.HandPinchDistance - 0.020f) / 0.048f);
                PinchClose01 = jointClose;
                ApplyHandRayAntiJitter(hands.HandAimOrigin, hands.HandAimRotation, PinchClose01, Time.unscaledDeltaTime);
                RightControllerVelocity = hands.HandAimVelocity;
                rTriggerActive = hands.HandPinchHeld;
                rTriggerOpen = hands.HandPinchOpen;
                sourceLabel = hands.ActiveAimIsLeftHand ? "Hand21(Left:shoulderPinch)" : "Hand21(Right:shoulderPinch)";
            }

            if (!RightPointerIsHandAim)
            {
                _hasSmoothedHandPose = false;
                rTriggerOpen = !rTriggerActive;
            }

            if (sourceLabel != _lastPointerSource)
            {
                _lastPointerSource = sourceLabel;
                // Disarm on pointer source switch (e.g. hand just entered FOV) so startup pose cannot fire click!
                _rightTriggerArmed = false;
                Debug.Log($"[Lumina.Input] Active VR pointer -> {sourceLabel}");
            }

            // Exact Web AmbidextrousInputRouter neutral-arming discipline:
            // Click ONLY fires if user had fingers/trigger explicitly OPEN first, then deliberately pinched/pressed!
            bool nextHeld = rTriggerActive || (_prevRightTrigger && !rTriggerOpen);
            RightTriggerPressed = _rightTriggerArmed && rTriggerActive && !_prevRightTrigger;
            RightTriggerReleased = !nextHeld && _prevRightTrigger;
            RightTriggerHeld = nextHeld;
            if (rTriggerOpen) _rightTriggerArmed = true;

            if (RightTriggerPressed)
            {
                _pinchPulseTimer = 0.26f;
                Debug.Log($"[Lumina.Input] VR Right Click/Pinch PRESSED ({sourceLabel}) origin={RightControllerPos:F2} dir={(RightControllerRot * Vector3.forward):F2}");
            }

            // Left controller pointer trigger with the same neutral-arming discipline
            bool leftValid = HasLeftController && !RightPointerIsHandAim;
            bool nextLeftHeld = leftValid && lTriggerActive;
            LeftTriggerPressed = leftValid && _leftTriggerArmed && lTriggerActive && !_prevLeftTrigger;
            LeftTriggerReleased = !nextLeftHeld && _prevLeftTrigger;
            LeftTriggerHeld = nextLeftHeld;
            if (!lTriggerActive) _leftTriggerArmed = true;
            if (LeftTriggerPressed)
            {
                _leftTriggerPulseTimer = 0.26f;
                Debug.Log($"[Lumina.Input] VR Left Click PRESSED origin={LeftControllerPos:F2} dir={(LeftControllerRot * Vector3.forward):F2}");
            }

            if (primary && !_prevPrimary)
            {
                _primaryButtonEdgeThisFrame = true;
                // In Eye/Head gaze mode, A-button confirms hovered UI; Play/Pause fires only if UI didn't claim it.
                if (CurrentGazeMode == GazePointerMode.LegacyRay || CurrentGazeMode == GazePointerMode.DesktopMouse)
                    PlayPausePressed = true;
            }
            if (secondary && !_prevSecondary) NextShowPressed = true;
            if (leftPrimary && !_prevLeftPrimary) CycleXrayPressed = true;
            if (leftSecondary && !_prevLeftSecondary) SwapActorPressed = true;
            if (rGrip && !_prevRightGrip) ToggleHudPressed = true;
            if (lGrip && !_prevLeftGrip) TogglePalmPressed = true;
            if (menu && !_prevMenu) ToggleBenchPressed = true;

            _prevPrimary = primary;
            _prevSecondary = secondary;
            _prevLeftPrimary = leftPrimary;
            _prevLeftSecondary = leftSecondary;
            _prevRightGrip = rGrip;
            _prevLeftGrip = lGrip;
            _prevMenu = menu;
            _prevRightTrigger = nextHeld;
            _prevLeftTrigger = nextLeftHeld;

            UpdatePerHandBarePinch(hands);
            UpdateGazePipeline(eyeGaze, Time.unscaledDeltaTime);
        }

        private void UpdatePerHandBarePinch(OpenXrHandsBridge hands)
        {
            if (hands == null || !XRSettings.isDeviceActive)
            {
                _hasLeftBareHand = false;
                _hasRightBareHand = false;
                _leftBarePinchHeld = false;
                _rightBarePinchHeld = false;
                _prevLeftBarePinch = false;
                _prevRightBarePinch = false;
                return;
            }

            _hasLeftBareHand = hands.LeftHand.Tracked;
            _hasRightBareHand = hands.RightHand.Tracked;
            _leftBarePinchPos = hands.LeftHandPinchPos;
            _leftBareHandVel = hands.LeftHandVelocity;
            _rightBarePinchPos = hands.RightHandPinchPos;
            _rightBareHandVel = hands.RightHandVelocity;

            bool lHeld = _hasLeftBareHand && hands.LeftHandPinchHeld;
            bool lOpen = !_hasLeftBareHand || hands.LeftHandPinchOpen;
            _leftBarePinchPressed = _leftBarePinchArmed && lHeld && !_prevLeftBarePinch;
            _leftBarePinchReleased = !lHeld && _prevLeftBarePinch;
            _leftBarePinchHeld = lHeld;
            if (lOpen) _leftBarePinchArmed = true;
            _prevLeftBarePinch = lHeld;

            bool rHeld = _hasRightBareHand && hands.RightHandPinchHeld;
            bool rOpen = !_hasRightBareHand || hands.RightHandPinchOpen;
            _rightBarePinchPressed = _rightBarePinchArmed && rHeld && !_prevRightBarePinch;
            _rightBarePinchReleased = !rHeld && _prevRightBarePinch;
            _rightBarePinchHeld = rHeld;
            if (rOpen) _rightBarePinchArmed = true;
            _prevRightBarePinch = rHeld;

            float lClose = _hasLeftBareHand ? Mathf.Clamp01(1f - (hands.LeftHandPinchDistance - 0.020f) / 0.048f) : 0f;
            float rClose = _hasRightBareHand ? Mathf.Clamp01(1f - (hands.RightHandPinchDistance - 0.020f) / 0.048f) : 0f;
            PinchClose01 = Mathf.Max(PinchClose01, Mathf.Max(lClose, rClose));
        }

        private void UpdateGazePipeline(OpenXrEyeGazeBridge eyeGaze, float dt)
        {
            Camera cam = Camera.main;
            Vector3 headOrigin = cam != null ? cam.transform.position : new Vector3(0f, 1.55f, -4.2f);
            Vector3 headDir = cam != null ? cam.transform.forward : Vector3.forward;

            if (!XRSettings.isDeviceActive)
            {
                if (_gazeSimPendingConfirm)
                {
                    _gazeSimPendingConfirm = false;
                    _gazeSimConfirmPressedThisFrame = true;
                    _pinchPulseTimer = 0.26f;
                }

                if (!_gazeSimEnabled)
                {
                    CurrentGazeMode = GazePointerMode.DesktopMouse;
                    EyeTrackingActive = false;
                    EyeTrackingSupported = false;
                    EyeTrackingAuthorized = true;
                    InBlinkHold = false;
                    PrePinchLocked = false;
                    CurrentGazeOriginWS = headOrigin;
                    CurrentGazeDirectionWS = headDir;
                    return;
                }

                Vector3 simOrigin = _gazeSimHasCustomRay ? _gazeSimOriginWS : headOrigin;
                Vector3 simDir = _gazeSimHasCustomRay ? _gazeSimDirectionWS : headDir;
                bool simLegacy = LegacyRayEnabled || _gazeSimRequestedMode == GazePointerMode.LegacyRay;
                bool simForceHead = _gazeSimForceHeadFallback || _gazeSimRequestedMode == GazePointerMode.HeadGaze;

                EyeTrackingSupported = !simForceHead;
                EyeTrackingAuthorized = !simForceHead;
                PinchClose01 = Mathf.Max(PinchClose01, _gazeSimPinchClose01);

                GazeFrameOutput simOut = _gazeStabilizer.Step(new GazeFrameInput(
                    isXrOrSimulated: true,
                    legacyRayEnabled: simLegacy,
                    eyeHardwareSupported: EyeTrackingSupported,
                    eyePermissionAuthorized: EyeTrackingAuthorized,
                    eyeTracked: _gazeSimEyeTracked,
                    rawEyeOrigin: new Float3(simOrigin.x, simOrigin.y, simOrigin.z),
                    rawEyeDirection: new Float3(simDir.x, simDir.y, simDir.z),
                    headOrigin: new Float3(simOrigin.x, simOrigin.y, simOrigin.z),
                    headDirection: new Float3(simDir.x, simDir.y, simDir.z),
                    pinchClose01: PinchClose01,
                    confirmPressed: _gazeSimConfirmPressedThisFrame,
                    deltaTime: dt,
                    forceHeadGazeFallback: simForceHead));

                CurrentGazeMode = simOut.Mode;
                EyeTrackingActive = simOut.EyeTrackingActive;
                InBlinkHold = simOut.InBlinkHold;
                PrePinchLocked = simOut.PrePinchLocked;
                CurrentGazeOriginWS = new Vector3(simOut.AimOrigin.X, simOut.AimOrigin.Y, simOut.AimOrigin.Z);
                CurrentGazeDirectionWS = new Vector3(simOut.AimDirection.X, simOut.AimDirection.Y, simOut.AimDirection.Z).normalized;
                return;
            }

            // Real XR device (PICO B3110 / PICO 4 Ultra / OpenXR HMD)
            EyeTrackingSupported = eyeGaze != null && eyeGaze.IsHardwareSupported;
            EyeTrackingAuthorized = eyeGaze == null || eyeGaze.IsPermissionAuthorized;
            bool eyeTracked = eyeGaze != null && eyeGaze.IsTracked;
            Vector3 eyeOrigin = eyeTracked ? eyeGaze.EyeOriginWS : headOrigin;
            Vector3 eyeDir = eyeTracked ? eyeGaze.EyeDirectionWS : headDir;

            GazeFrameOutput xrOut = _gazeStabilizer.Step(new GazeFrameInput(
                isXrOrSimulated: true,
                legacyRayEnabled: LegacyRayEnabled,
                eyeHardwareSupported: EyeTrackingSupported,
                eyePermissionAuthorized: EyeTrackingAuthorized,
                eyeTracked: eyeTracked,
                rawEyeOrigin: new Float3(eyeOrigin.x, eyeOrigin.y, eyeOrigin.z),
                rawEyeDirection: new Float3(eyeDir.x, eyeDir.y, eyeDir.z),
                headOrigin: new Float3(headOrigin.x, headOrigin.y, headOrigin.z),
                headDirection: new Float3(headDir.x, headDir.y, headDir.z),
                pinchClose01: PinchClose01,
                confirmPressed: AnyConfirmPressed || _primaryButtonEdgeThisFrame,
                deltaTime: dt));

            GazePointerMode prevMode = CurrentGazeMode;
            CurrentGazeMode = xrOut.Mode;
            EyeTrackingActive = xrOut.EyeTrackingActive;
            InBlinkHold = xrOut.InBlinkHold;
            PrePinchLocked = xrOut.PrePinchLocked;
            CurrentGazeOriginWS = new Vector3(xrOut.AimOrigin.X, xrOut.AimOrigin.Y, xrOut.AimOrigin.Z);
            CurrentGazeDirectionWS = new Vector3(xrOut.AimDirection.X, xrOut.AimDirection.Y, xrOut.AimDirection.Z).normalized;

            if (prevMode != CurrentGazeMode)
            {
                Debug.Log($"[Lumina.Gaze] Pointer mode switched {prevMode} -> {CurrentGazeMode} (eyeSupported={EyeTrackingSupported}, eyeAuth={EyeTrackingAuthorized}, eyeTracked={eyeTracked}, legacyRay={LegacyRayEnabled})");
            }
        }

        private void ApplyHandRayAntiJitter(Vector3 rawPos, Quaternion rawRot, float pinchClose01, float dt)
        {
            if (!_hasSmoothedHandPose || dt <= 0f || dt > 0.25f)
            {
                _smoothedHandPos = rawPos;
                _smoothedHandRot = rawRot;
                _hasSmoothedHandPose = true;
            }
            else
            {
                // Tighten stabilization during pinch approach so fingertip contact never jerks the ray off a button
                float angularDeg = Quaternion.Angle(_smoothedHandRot, rawRot);
                float baseRate = pinchClose01 > 0.45f ? 5.5f : (angularDeg > 8f ? 22f : 12f);
                float alpha = 1f - Mathf.Exp(-dt * baseRate);
                _smoothedHandPos = Vector3.Lerp(_smoothedHandPos, rawPos, alpha);
                _smoothedHandRot = Quaternion.Slerp(_smoothedHandRot, rawRot, alpha);
            }
            RightControllerPos = _smoothedHandPos;
            RightControllerRot = _smoothedHandRot;
        }

#if ENABLE_INPUT_SYSTEM
        private static bool HasUsage(UnityEngine.InputSystem.InputDevice dev, UnityEngine.InputSystem.Utilities.InternedString usage)
        {
            var usages = dev.usages;
            for (int i = 0; i < usages.Count; i++)
                if (usages[i] == usage) return true;
            return false;
        }

        private static bool TryReadControllerAimPose(XRController ctrl, out Vector3 pos, out Quaternion rot)
        {
            pos = Vector3.zero;
            rot = Quaternion.identity;
            if (ctrl == null) return false;

            var trackedCtrl = ctrl.TryGetChildControl<ButtonControl>("isTracked");
            if (trackedCtrl != null && !trackedCtrl.isPressed) return false;

            // Prefer OpenXR aim/pose (pointer / pointerPosition / pointerRotation), NOT grip/pose (sword angle!)
            var ptrPosePos = ctrl.TryGetChildControl<Vector3Control>("pointer/position");
            var ptrPoseRot = ctrl.TryGetChildControl<QuaternionControl>("pointer/rotation");
            if (ptrPosePos != null && ptrPoseRot != null)
            {
                Vector3 pp = ptrPosePos.ReadValue();
                Quaternion pq = ptrPoseRot.ReadValue();
                if (pp.sqrMagnitude > 1e-6f && (pq.x != 0f || pq.y != 0f || pq.z != 0f || pq.w != 0f))
                {
                    pos = pp;
                    rot = pq;
                    return true;
                }
            }

            var ptrPos = ctrl.TryGetChildControl<Vector3Control>("pointerPosition");
            var ptrRot = ctrl.TryGetChildControl<QuaternionControl>("pointerRotation");
            if (ptrPos != null && ptrRot != null)
            {
                Vector3 p = ptrPos.ReadValue();
                Quaternion q = ptrRot.ReadValue();
                if (p.sqrMagnitude > 1e-6f && (q.x != 0f || q.y != 0f || q.z != 0f || q.w != 0f))
                {
                    pos = p;
                    rot = q;
                    return true;
                }
            }

            Vector3 dp = ctrl.devicePosition != null ? ctrl.devicePosition.ReadValue() : Vector3.zero;
            Quaternion dq = ctrl.deviceRotation != null ? ctrl.deviceRotation.ReadValue() : Quaternion.identity;
            if (dp.sqrMagnitude > 1e-6f)
            {
                pos = dp;
                rot = dq;
                return true;
            }
            return false;
        }

        private static bool TryReadHandAimPose(HandInteractionProfile.HandInteraction hi, out Vector3 pos, out Quaternion rot)
        {
            pos = Vector3.zero;
            rot = Quaternion.identity;
            if (hi == null) return false;

            // Read OpenXR /input/aim/pose from pointer PoseControl OR direct pointerPosition/pointerRotation (NEVER gripPose).
            // Note: on some PICO OpenXR runtimes pointer.isTracked may remain false while pointerPosition/pointerRotation
            // carry valid non-zero aim poses; accept valid non-zero poses when position & quaternion are populated.
            if (hi.pointer != null && hi.pointer.position != null && hi.pointer.rotation != null)
            {
                Vector3 pp = hi.pointer.position.ReadValue();
                Quaternion pq = hi.pointer.rotation.ReadValue();
                if (pp.sqrMagnitude > 1e-6f && (pq.x * pq.x + pq.y * pq.y + pq.z * pq.z + pq.w * pq.w) > 0.25f)
                {
                    pos = pp;
                    rot = Quaternion.Normalize(pq);
                    return true;
                }
            }

            if (hi.pointerPosition != null && hi.pointerRotation != null)
            {
                Vector3 p = hi.pointerPosition.ReadValue();
                Quaternion q = hi.pointerRotation.ReadValue();
                if (p.sqrMagnitude > 1e-6f && (q.x * q.x + q.y * q.y + q.z * q.z + q.w * q.w) > 0.25f)
                {
                    pos = p;
                    rot = Quaternion.Normalize(q);
                    return true;
                }
            }
            return false;
        }

        private static bool TryReadCommonHandAimPose(HandCommonPosesInteraction.HandInteractionPoses hp, out Vector3 pos, out Quaternion rot)
        {
            pos = Vector3.zero;
            rot = Quaternion.identity;
            if (hp == null || hp.pointer == null) return false;
            if (hp.pointer.position != null && hp.pointer.rotation != null)
            {
                Vector3 pp = hp.pointer.position.ReadValue();
                Quaternion pq = hp.pointer.rotation.ReadValue();
                if (pp.sqrMagnitude > 1e-6f && (pq.x * pq.x + pq.y * pq.y + pq.z * pq.z + pq.w * pq.w) > 0.25f)
                {
                    pos = pp;
                    rot = Quaternion.Normalize(pq);
                    return true;
                }
            }
            return false;
        }

        private void ReadControllerButtons(
            XRController ctrl, bool isRight,
            ref bool primary, ref bool secondary, ref bool leftPrimary, ref bool leftSecondary, ref bool rGrip, ref bool lGrip,
            ref bool menu, ref bool rTriggerActive, ref bool lTriggerActive)
        {
            var trigAxis = ctrl.TryGetChildControl<AxisControl>("trigger");
            var trigBtn = ctrl.TryGetChildControl<ButtonControl>("triggerPressed");
            bool trig = (trigAxis != null && trigAxis.ReadValue() > 0.65f) || (trigBtn != null && trigBtn.isPressed);

            var gripBtn = ctrl.TryGetChildControl<ButtonControl>("gripPressed");
            var gripAxis = ctrl.TryGetChildControl<AxisControl>("grip");
            bool grip = (gripBtn != null && gripBtn.isPressed) || (gripAxis != null && gripAxis.ReadValue() > 0.65f);

            var stick = ctrl.TryGetChildControl<Vector2Control>("thumbstick");

            if (isRight)
            {
                rTriggerActive = trig;
                rGrip = grip;
                var primBtn = ctrl.TryGetChildControl<ButtonControl>("primaryButton");
                var secBtn = ctrl.TryGetChildControl<ButtonControl>("secondaryButton");
                if (primBtn != null) primary = primBtn.isPressed;
                if (secBtn != null) secondary = secBtn.isPressed;
                if (stick != null) TurnAxis = stick.ReadValue().x;
            }
            else
            {
                lTriggerActive = trig;
                lGrip = grip;
                var primBtn = ctrl.TryGetChildControl<ButtonControl>("primaryButton");
                var secBtn = ctrl.TryGetChildControl<ButtonControl>("secondaryButton");
                if (primBtn != null) leftPrimary = primBtn.isPressed;
                if (secBtn != null) leftSecondary = secBtn.isPressed;
                var menuBtn = ctrl.TryGetChildControl<ButtonControl>("menu");
                if (menuBtn != null) menu = menuBtn.isPressed;
                if (stick != null) MoveStick = stick.ReadValue();
            }
        }
#endif
    }
}

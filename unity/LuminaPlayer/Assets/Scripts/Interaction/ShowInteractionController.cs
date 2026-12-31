using System;
using Lumina.Core;
using Lumina.Playback;
using Lumina.Rendering;
using Lumina.Vfx;
using UnityEngine;
using UnityEngine.XR;

namespace Lumina.Interaction
{
    /// <summary>
    /// Handles real-time native VR (OpenXR controllers / bare-hand) and Desktop interactions:
    /// - Star Core ignition (ray/click/key I)
    /// - Unified X-Ray Dissection Lens (3 shader modes + sleek Lumina/HologramRing reticle for BOTH
    ///   bare-hand Two-Hand Aperture AND controller/dock/desktop pointer paths, 100% Wave 4c NativeRenderPass safe)
    /// - Palm Miniature Mode intent & golden condensation arrival halo (driven by PalmDancerTransitionStateMachine)
    /// - Static 3DGS Prop grab, inspect & throw
    /// - Floor Wave Ripples & Actor garment hem brush
    /// - Interactive Actor Shader FX preview (Scan / Stardust / Portal / Statue / Awaken / Gather / Ascend)
    /// </summary>
    public sealed class ShowInteractionController : MonoBehaviour
    {
        public GaussianSplatRenderer actorRenderer;
        public ShowSpectacleController spectacle;
        public ShowPropManager propManager;

        public int XrayMode { get; private set; }
        public bool ManualPalmRequested { get; private set; }
        public bool PalmModeActive => ManualPalmRequested || _externalPalmActive;
        public int ManualFxOverrideMode { get; private set; }
        public float ManualFxProgress { get; private set; } = 1f;

        // Unified effective lens state (bare-hand Two-Hand Lens overrides controller lens while active)
        public int EffectiveXrayMode => _automationLensActive
            ? _automationLensMode
            : (_bareHandLensActive ? _bareHandLensMode : XrayMode);
        public string ActiveXraySource => EffectiveXrayMode <= 0
            ? "off"
            : (_automationLensActive ? _automationLensSource
                : (_bareHandLensActive ? "hand" : "controller"));
        public bool LensRingVisible => _lensRingRoot != null && _lensRingRoot.gameObject.activeSelf;
        public float EffectiveLensRadius => GaussianSplatRenderer.GlobalLensRadius;

        private Transform _lensRingRoot;
        private Material _lensRingMat;
        private bool _lensRingUsesHologramShader;
        private float _lensIris01;
        private int _lastVisibleLensMode;
        private Vector3 _lastLensCenterWS;
        private Vector3 _lastLensNormalWS = new Vector3(0f, 0f, -1f);
        private float _lastLensRadius = 0.38f;

        private bool _bareHandLensActive;
        private int _bareHandLensMode;
        private Vector3 _bareHandLensCenterWS;
        private Vector3 _bareHandLensNormalWS = new Vector3(0f, 0f, -1f);
        private float _bareHandLensRadius = 0.12f;

        private bool _automationLensActive;
        private int _automationLensMode;
        private string _automationLensSource = "controller";
        private Vector3? _automationLensCenterWS;
        private Vector3? _automationLensNormalWS;
        private float? _automationLensRadius;

        private bool _externalPalmActive;
        private GameObject _palmHaloGo;
        private Material _palmHaloMat;

        private GrabbableGaussianProp _heldProp;
        private bool _heldByLeft;
        private bool _heldViaLookPinchMove;
        private Vector3 _grabStartHandPos;
        private Vector3 _grabStartObjPos;
        private Vector3 _prevPropPos;
        private Vector3 _propGrabVel;
        private float _grabDistance = 1.2f;

        private static readonly int IdColor = Shader.PropertyToID("_Color");
        private static readonly int IdMode = Shader.PropertyToID("_Mode");
        private static readonly int IdProgress = Shader.PropertyToID("_Progress");
        private static readonly int IdAlpha = Shader.PropertyToID("_Alpha");
        private static readonly int IdClock = Shader.PropertyToID("_Clock");

        private static readonly int[] PreviewFxModes = { 0, 1, 2, 3, 9, 10, 12, 13 };
        private static readonly string[] PreviewFxNames = { "Auto (Show)", "Scan", "Stardust", "Portal", "Statue", "Awaken", "Gather", "Ascend" };
        private static readonly string[] XrayNames = { "Off", "Core Dissection", "Spectral Depth", "Cyber Voxel" };
        private int _fxCycleIndex;

        public string ActiveXrayLabel => XrayNames[Mathf.Clamp(EffectiveXrayMode, 0, XrayNames.Length - 1)];
        public string ActiveFxOverrideLabel => PreviewFxNames[Mathf.Clamp(_fxCycleIndex, 0, PreviewFxNames.Length - 1)];

        private void Awake()
        {
            BuildVisualGuides();
        }

        private void OnDestroy()
        {
            GaussianSplatRenderer.GlobalLensMode = 0;
            if (_lensRingMat != null) Destroy(_lensRingMat);
            if (_palmHaloMat != null) Destroy(_palmHaloMat);
        }

        public void CycleXrayMode()
        {
            _automationLensActive = false;
            XrayMode = (XrayMode + 1) % 4;
            if (XrayMode > 0)
            {
                _lastVisibleLensMode = XrayMode;
                SeedDefaultLensPoseOnActor();
            }
            Debug.Log($"[Lumina.Lens] Controller/Dock X-Ray mode -> {XrayMode} ({XrayNames[XrayMode]})");
        }

        public void SetXrayMode(int mode)
        {
            _automationLensActive = false;
            XrayMode = Mathf.Clamp(mode, 0, 3);
            if (XrayMode > 0)
            {
                _lastVisibleLensMode = XrayMode;
                SeedDefaultLensPoseOnActor();
            }
        }

        public void SetAutomationLensOverride(
            int mode,
            string source = null,
            Vector3? centerWS = null,
            Vector3? normalWS = null,
            float? radius = null)
        {
            int clamped = Mathf.Clamp(mode, 0, 3);
            if (clamped <= 0)
            {
                _automationLensActive = false;
                _automationLensMode = 0;
                XrayMode = 0;
                return;
            }
            _automationLensActive = true;
            _automationLensMode = clamped;
            _automationLensSource = string.IsNullOrWhiteSpace(source) ? "controller" : source.Trim().ToLowerInvariant();
            _automationLensCenterWS = centerWS;
            _automationLensNormalWS = normalWS;
            _automationLensRadius = radius;
            _lastVisibleLensMode = clamped;
            _lensIris01 = Mathf.Max(_lensIris01, 0.85f);
            SeedDefaultLensPoseOnActor();
        }

        public void SetBareHandLensOverride(bool active, int mode, Vector3 centerWS, Vector3 normalWS, float radius)
        {
            _bareHandLensActive = active && mode > 0;
            if (_bareHandLensActive)
            {
                _bareHandLensMode = Mathf.Clamp(mode, 1, 3);
                _bareHandLensCenterWS = centerWS;
                _bareHandLensNormalWS = normalWS.sqrMagnitude > 1e-4f ? normalWS.normalized : new Vector3(0f, 0f, -1f);
                _bareHandLensRadius = Mathf.Clamp(radius, 0.045f, 0.22f);
                _lastVisibleLensMode = _bareHandLensMode;
            }
        }

        public void TogglePalmMode()
        {
            if (actorRenderer == null) return;
            ManualPalmRequested = !ManualPalmRequested;
            Debug.Log($"[Lumina.Palm] Manual Palm Mode requested -> {(ManualPalmRequested ? "ON" : "OFF")}");
        }

        public void SetPalmMode(bool active) => SetManualPalmMode(active);

        public void SetManualPalmMode(bool active)
        {
            if (actorRenderer == null) return;
            ManualPalmRequested = active;
        }

        public void SyncExternalPalmState(bool palmEngaged)
        {
            _externalPalmActive = palmEngaged;
        }

        public void UpdatePalmArrivalHalo(bool visible, Vector3 worldPos, float progress01, bool atPalm, float clock)
        {
            if (_palmHaloGo == null) return;
            if (_palmHaloGo.activeSelf != visible) _palmHaloGo.SetActive(visible);
            if (!visible) return;

            _palmHaloGo.transform.position = worldPos + Vector3.up * (atPalm ? 0.008f : 0.018f);
            _palmHaloGo.transform.rotation = Quaternion.Euler(90f, 0f, 0f);
            float diameter = atPalm ? 0.26f : 1.45f;
            _palmHaloGo.transform.localScale = new Vector3(diameter, diameter, 1f);
            if (_palmHaloMat != null)
            {
                _palmHaloMat.SetFloat(IdProgress, Mathf.Clamp01(progress01));
                _palmHaloMat.SetFloat(IdAlpha, atPalm ? 0.85f : 0.72f);
                _palmHaloMat.SetFloat(IdClock, clock);
            }
        }

        public void CycleActorFxPreview()
        {
            _fxCycleIndex = (_fxCycleIndex + 1) % PreviewFxModes.Length;
            ManualFxOverrideMode = PreviewFxModes[_fxCycleIndex];
            ManualFxProgress = 0f;
        }

        public void ClearManualFxOverride()
        {
            _fxCycleIndex = 0;
            ManualFxOverrideMode = 0;
            ManualFxProgress = 1f;
        }

        public void ResetInteractionState(bool restoreActorTransform)
        {
            ManualPalmRequested = false;
            _externalPalmActive = false;
            if (_palmHaloGo != null && _palmHaloGo.activeSelf) _palmHaloGo.SetActive(false);

            _bareHandLensActive = false;
            _automationLensActive = false;
            _lensIris01 = 0f;
            if (XrayMode != 0 || GaussianSplatRenderer.GlobalLensMode != 0)
            {
                XrayMode = 0;
                GaussianSplatRenderer.GlobalLensMode = 0;
            }
            if (_lensRingRoot != null && _lensRingRoot.gameObject.activeSelf)
                _lensRingRoot.gameObject.SetActive(false);

            if (_heldProp != null)
            {
                _heldProp.EndGrab(Vector3.zero);
                _heldProp = null;
                _heldByLeft = false;
            }
        }

        /// <summary>
        /// Always updates X-Ray Lens shader uniforms and holographic reticle ring every theatre frame
        /// (even while hovering the Dock, so clicking the Dock Lens button or making a two-hand ring
        /// shows the reticle and Gaussian dissection IMMEDIATELY without waiting for pointer exit).
        /// </summary>
        public void UpdateLensSystem(XrInputAdapter input, ShowBlueprintModel blueprint, bool allowPointerAim, double showTime, float dt)
        {
            var inter = blueprint?.Interactions ?? new ShowInteractionsConfig();
            if (!inter.AllowXrayLens)
            {
                _bareHandLensActive = false;
                _automationLensActive = false;
                XrayMode = 0;
            }

            int targetMode = EffectiveXrayMode;
            bool opening = targetMode > 0;
            float openRate = dt / 0.22f;
            float closeRate = dt / 0.18f;
            _lensIris01 = opening
                ? Mathf.Clamp01(Mathf.Max(_lensIris01 == 0f ? 0.12f : _lensIris01, _lensIris01 + openRate))
                : Mathf.Clamp01(_lensIris01 - closeRate);

            if (_lensIris01 <= 0.001f)
            {
                GaussianSplatRenderer.GlobalLensMode = 0;
                if (_lensRingRoot != null && _lensRingRoot.gameObject.activeSelf)
                    _lensRingRoot.gameObject.SetActive(false);
                return;
            }

            int renderMode = targetMode > 0 ? targetMode : Mathf.Max(1, _lastVisibleLensMode);
            _lastVisibleLensMode = renderMode;

            if (opening)
            {
                ResolveTargetLensPose(input, allowPointerAim, out Vector3 targetCenter, out Vector3 targetNormal, out float targetRadius);
                _lastLensCenterWS = targetCenter;
                _lastLensNormalWS = targetNormal.sqrMagnitude > 1e-4f ? targetNormal.normalized : new Vector3(0f, 0f, -1f);
                _lastLensRadius = targetRadius;
            }

            float eased = opening
                ? 1f - Mathf.Pow(1f - _lensIris01, 3f)
                : (_lensIris01 * _lensIris01 * (3f - 2f * _lensIris01));
            float irisRadius = Mathf.Max(0.015f, _lastLensRadius * (0.18f + 0.82f * eased));

            GaussianSplatRenderer.GlobalLensMode = renderMode;
            GaussianSplatRenderer.GlobalLensCenterWS = _lastLensCenterWS;
            GaussianSplatRenderer.GlobalLensNormalWS = _lastLensNormalWS;
            GaussianSplatRenderer.GlobalLensRadius = irisRadius;
            GaussianSplatRenderer.GlobalLensClock = (float)showTime;

            if (_lensRingRoot != null)
            {
                if (!_lensRingRoot.gameObject.activeSelf) _lensRingRoot.gameObject.SetActive(true);
                _lensRingRoot.position = _lastLensCenterWS;
                _lensRingRoot.rotation = Quaternion.LookRotation(_lastLensNormalWS, Vector3.up);
                // Mode 1 outer ring sits at r=0.88 on a [-1,1] quad, so scaling by radius * 2.27 aligns ring rim 1:1
                float visualScale = _lensRingUsesHologramShader ? (irisRadius * 2.27f) : irisRadius;
                _lensRingRoot.localScale = Vector3.one * visualScale;

                if (_lensRingMat != null)
                {
                    Color ringCol = renderMode == 2 ? new Color(1.0f, 0.78f, 0.28f, 1f)
                                  : renderMode == 3 ? new Color(0.95f, 0.34f, 1.0f, 1f)
                                                    : new Color(0.24f, 0.94f, 1.0f, 1f);
                    if (_lensRingUsesHologramShader)
                    {
                        _lensRingMat.SetColor(IdColor, ringCol);
                        _lensRingMat.SetFloat(IdAlpha, Mathf.Clamp01(eased * 1.1f) * 0.94f);
                        _lensRingMat.SetFloat(IdClock, (float)showTime);
                    }
                    else
                    {
                        _lensRingMat.color = ringCol;
                    }
                }
            }
        }

        public void UpdateInteractions(XrInputAdapter input, ShowBlueprintModel blueprint, double showTime, float dt)
        {
            var inter = blueprint?.Interactions ?? new ShowInteractionsConfig();

            if (input.CycleXrayPressed && inter.AllowXrayLens) CycleXrayMode();
            if (input.TogglePalmPressed && inter.AllowPalmMode) TogglePalmMode();
            if (input.CycleActorFxPressed) CycleActorFxPreview();
            if (input.IgnitePressed && inter.AllowIgnite && spectacle != null)
            {
                spectacle.TryIgniteStarCore(showTime);
            }

            // Advance manual actor FX transition preview
            if (ManualFxOverrideMode != 0)
            {
                ManualFxProgress = Mathf.Repeat(ManualFxProgress + dt * 0.42f, 1.15f);
            }

            // Compute active pointer ray (ambidextrous Left/Right VR controller, bare-hand aim, or desktop mouse)
            bool hasRay = input.TryResolveUiPointer(RaycastInteractiveDistance, out Ray ray, out bool fireAction, out bool isLeftRay);

            // Update actor hem brush when controller or pointer is near actor skirt
            UpdateHemBrush(hasRay, ray, input);

            // Held 3DGS prop tracking & release (VisionOS Look-Pinch-Move in Gaze mode, ray-follow in LegacyRay/Desktop)
            if (_heldProp != null)
            {
                if (!_heldProp.gameObject.activeInHierarchy || !_heldProp.IsHeld)
                {
                    _heldProp = null;
                    _heldByLeft = false;
                    _heldViaLookPinchMove = false;
                }
                else
                {
                    Vector3 handVel = Vector3.zero;
                    if (_heldViaLookPinchMove && input.TryGetGrabHandPose(_heldByLeft, out Vector3 handPos, out handVel, out Quaternion handRot))
                    {
                        Vector3 eyePos = Camera.main != null ? Camera.main.transform.position : new Vector3(0f, 1.55f, -4.2f);
                        Float3 tgt = LookPinchMoveCalculator.ComputeTargetPosition(
                            new Float3(_grabStartObjPos.x, _grabStartObjPos.y, _grabStartObjPos.z),
                            new Float3(_grabStartHandPos.x, _grabStartHandPos.y, _grabStartHandPos.z),
                            new Float3(handPos.x, handPos.y, handPos.z),
                            new Float3(eyePos.x, eyePos.y, eyePos.z),
                            displacementGain: 1.45f,
                            minEyeDistance: 0.60f,
                            minFloorY: 0.12f);
                        Vector3 nextPos = Vector3.Lerp(_heldProp.transform.position, new Vector3(tgt.X, tgt.Y, tgt.Z), 1f - Mathf.Exp(-dt * 16f));
                        if (dt > 1e-4f) _propGrabVel = (nextPos - _prevPropPos) / dt;
                        _prevPropPos = nextPos;
                        _heldProp.transform.position = nextPos;
                        if (handRot != Quaternion.identity)
                            _heldProp.transform.rotation = Quaternion.Slerp(_heldProp.transform.rotation, handRot, dt * 14f);
                    }
                    else
                    {
                        Ray holdRay = ray;
                        bool hasHoldRay = hasRay;
                        if (XRSettings.isDeviceActive)
                        {
                            hasHoldRay = _heldByLeft
                                ? input.TryGetLeftPointerRay(out holdRay)
                                : input.TryGetRightPointerRay(out holdRay);
                        }
                        if (hasHoldRay)
                        {
                            Vector3 target = holdRay.origin + holdRay.direction * _grabDistance;
                            Vector3 nextPos = Vector3.Lerp(_heldProp.transform.position, target, dt * 18f);
                            if (dt > 1e-4f) _propGrabVel = (nextPos - _prevPropPos) / dt;
                            _prevPropPos = nextPos;
                            _heldProp.transform.position = nextPos;
                            if (XRSettings.isDeviceActive)
                            {
                                Quaternion ctrlRot = _heldByLeft ? input.LeftControllerRot : input.RightControllerRot;
                                _heldProp.transform.rotation = Quaternion.Slerp(_heldProp.transform.rotation, ctrlRot, dt * 16f);
                            }
                        }
                    }

                    bool released = (XRSettings.isDeviceActive || input.IsGazeSimulationActive)
                        ? input.IsGrabHandReleased(_heldByLeft)
                        : input.DesktopClickPressed;
                    if (released)
                    {
                        Vector3 throwVel;
                        if (_heldViaLookPinchMove)
                        {
                            Vector3 headFwd = Camera.main != null ? Camera.main.transform.forward : Vector3.forward;
                            Vector3 effVel = handVel.sqrMagnitude > _propGrabVel.sqrMagnitude ? handVel : _propGrabVel;
                            Float3 tv = LookPinchMoveCalculator.ComputeThrowVelocity(
                                new Float3(effVel.x, effVel.y, effVel.z),
                                new Float3(headFwd.x, headFwd.y, headFwd.z));
                            throwVel = new Vector3(tv.X, tv.Y, tv.Z);
                        }
                        else
                        {
                            throwVel = XRSettings.isDeviceActive
                                ? (_heldByLeft ? input.LeftControllerVelocity : input.RightControllerVelocity) * 1.4f
                                : Vector3.zero;
                        }
                        _heldProp.EndGrab(throwVel);
                        _heldProp = null;
                        _heldByLeft = false;
                        _heldViaLookPinchMove = false;
                    }
                    return;
                }
            }

            // Hover & Trigger/Pinch raycast dispatch: Star Core -> Grabbable 3DGS Prop -> Floor Ripple
            if (!hasRay) return;

            if (Physics.Raycast(ray, out RaycastHit hit, 25f))
            {
                if (inter.AllowIgnite && spectacle != null && spectacle.StarCoreObject != null &&
                    hit.collider.gameObject == spectacle.StarCoreObject)
                {
                    input.ReportInteractiveHover("prop:star_core", hit.point, hit.distance);
                    if (fireAction) spectacle.TryIgniteStarCore(showTime);
                    return;
                }

                var prop = hit.collider.GetComponentInParent<GrabbableGaussianProp>();
                if (inter.AllowPropGrab && prop != null && prop.isGrabbable)
                {
                    input.ReportInteractiveHover("prop:" + prop.name, hit.point, hit.distance);
                    if (fireAction)
                    {
                        _heldProp = prop;
                        _heldByLeft = isLeftRay;
                        _grabDistance = Mathf.Clamp(hit.distance, 0.35f, 3.0f);
                        _grabStartObjPos = prop.transform.position;
                        _prevPropPos = prop.transform.position;
                        _propGrabVel = Vector3.zero;
                        bool gazeMode = input.CurrentGazeMode == GazePointerMode.EyeGaze || input.CurrentGazeMode == GazePointerMode.HeadGaze;
                        _heldViaLookPinchMove = gazeMode && input.TryGetGrabHandPose(_heldByLeft, out _grabStartHandPos, out _, out _);
                        _heldProp.BeginGrab();
                    }
                    return;
                }

                if (fireAction && inter.AllowWaveRipple && spectacle != null && hit.point.y < 0.25f)
                {
                    spectacle.TriggerWaveRipple(hit.point);
                }
            }
        }

        private void SeedDefaultLensPoseOnActor()
        {
            Vector3 torso = ComputeActorTorsoWorldPos();
            Vector3 eye = Camera.main != null ? Camera.main.transform.position : torso + new Vector3(0f, 0.5f, -4.0f);
            Vector3 toEye = eye - torso;
            _lastLensCenterWS = torso;
            _lastLensNormalWS = toEye.sqrMagnitude > 1e-4f ? toEye.normalized : new Vector3(0f, 0f, -1f);
            _lastLensRadius = PalmModeActive ? 0.14f : 0.44f;
        }

        private Vector3 ComputeActorTorsoWorldPos()
        {
            if (actorRenderer != null)
                return actorRenderer.transform.position + Vector3.up * (Mathf.Max(0.15f, actorRenderer.targetHeightMeters) * 0.54f);
            return new Vector3(0f, 0.9f, 0f);
        }

        private void ResolveTargetLensPose(
            XrInputAdapter input,
            bool allowPointerAim,
            out Vector3 centerWS,
            out Vector3 normalWS,
            out float radius)
        {
            Vector3 eye = Camera.main != null ? Camera.main.transform.position : new Vector3(0f, 1.55f, -4.2f);
            Vector3 torso = ComputeActorTorsoWorldPos();

            if (_automationLensActive)
            {
                if (string.Equals(_automationLensSource, "hand", StringComparison.OrdinalIgnoreCase))
                {
                    // Simulate real PICO bare-hand Two-Hand Lens ring held ~0.50m in front of eyes along line of sight to dancer!
                    Vector3 toTorso = (torso - eye);
                    Vector3 aimDir = toTorso.sqrMagnitude > 1e-4f ? toTorso.normalized : Vector3.forward;
                    centerWS = _automationLensCenterWS ?? (eye + aimDir * 0.52f);
                    normalWS = _automationLensNormalWS ?? (-aimDir);
                    radius = _automationLensRadius ?? 0.095f;
                    return;
                }

                centerWS = _automationLensCenterWS ?? torso;
                Vector3 toEye = eye - centerWS;
                normalWS = _automationLensNormalWS ?? (toEye.sqrMagnitude > 1e-4f ? toEye.normalized : new Vector3(0f, 0f, -1f));
                radius = _automationLensRadius ?? (PalmModeActive ? 0.14f : 0.44f);
                return;
            }

            if (_bareHandLensActive)
            {
                centerWS = _bareHandLensCenterWS;
                normalWS = _bareHandLensNormalWS;
                radius = _bareHandLensRadius;
                return;
            }

            // Controller / Desktop pointer path: project aim ray to actor depth when actively aiming,
            // otherwise anchor cleanly on actor torso so Dock click or X key immediately displays the lens!
            if (allowPointerAim && input != null &&
                input.TryResolveUiPointer(RaycastInteractiveDistance, out Ray ray, out _, out _))
            {
                float distToActor = Vector3.Distance(ray.origin, torso);
                float aimDist = actorRenderer != null
                    ? Mathf.Clamp(distToActor, 0.45f, 4.8f)
                    : (PalmModeActive ? 0.65f : 2.2f);
                centerWS = ray.origin + ray.direction * aimDist;
                Vector3 toEye = eye - centerWS;
                normalWS = toEye.sqrMagnitude > 1e-4f ? toEye.normalized : -ray.direction;
                radius = PalmModeActive ? 0.14f : 0.44f;
                return;
            }

            centerWS = torso;
            Vector3 fallbackToEye = eye - torso;
            normalWS = fallbackToEye.sqrMagnitude > 1e-4f ? fallbackToEye.normalized : new Vector3(0f, 0f, -1f);
            radius = PalmModeActive ? 0.14f : 0.44f;
        }

        private float RaycastInteractiveDistance(Ray ray)
        {
            if (Physics.Raycast(ray, out RaycastHit hit, 25f))
            {
                if (spectacle != null && spectacle.StarCoreObject != null && hit.collider.gameObject == spectacle.StarCoreObject)
                    return hit.distance;
                if (hit.collider.GetComponentInParent<GrabbableGaussianProp>() != null)
                    return hit.distance;
            }
            return -1f;
        }

        private void UpdateHemBrush(bool hasRay, Ray ray, XrInputAdapter input)
        {
            if (actorRenderer == null) return;
            Vector3 probeWS = Vector3.zero;
            float strength = 0f;

            if (XRSettings.isDeviceActive && input.HasRightController)
            {
                probeWS = input.RightControllerPos;
                strength = 0.9f;
            }
            else if (hasRay)
            {
                float d = Vector3.Distance(ray.origin, actorRenderer.transform.position + Vector3.up * 0.45f);
                probeWS = ray.origin + ray.direction * d;
                strength = 0.55f;
            }

            Vector3 local = actorRenderer.transform.InverseTransformPoint(probeWS);
            float h = Mathf.Max(0.1f, actorRenderer.targetHeightMeters);
            Vector3 normLocal = new Vector3(local.x / h, local.y / h, -local.z / h);
            float radial = new Vector2(normLocal.x, normLocal.z).magnitude;
            if (radial < 0.55f && normLocal.y >= -0.1f && normLocal.y <= 0.65f)
            {
                actorRenderer.touchLocal = new Vector4(normLocal.x, normLocal.y, normLocal.z, strength);
            }
            else
            {
                actorRenderer.touchLocal = Vector4.zero;
            }
        }

        private void BuildVisualGuides()
        {
            Shader holoSh = Shader.Find("Lumina/HologramRing");
            if (holoSh != null)
            {
                // Sleek additive holographic X-Ray Lens reticle (Mode 1: fine ticks + rotating sweep + rim halo)
                var ringGo = GameObject.CreatePrimitive(PrimitiveType.Quad);
                ringGo.name = "XRayLensReticle";
                Destroy(ringGo.GetComponent<Collider>());
                ringGo.transform.SetParent(transform, false);
                _lensRingRoot = ringGo.transform;
                _lensRingMat = new Material(holoSh);
                _lensRingMat.SetFloat(IdMode, 1f);
                _lensRingMat.SetColor(IdColor, new Color(0.24f, 0.94f, 1.0f, 1f));
                _lensRingMat.SetFloat(IdAlpha, 0.92f);
                ringGo.GetComponent<Renderer>().sharedMaterial = _lensRingMat;
                _lensRingUsesHologramShader = true;
                ringGo.SetActive(false);

                // Golden condensation arrival halo for Palm Dancer vanish -> gap -> materialize beat
                _palmHaloGo = GameObject.CreatePrimitive(PrimitiveType.Quad);
                _palmHaloGo.name = "PalmArrivalHalo";
                Destroy(_palmHaloGo.GetComponent<Collider>());
                _palmHaloGo.transform.SetParent(transform, false);
                _palmHaloMat = new Material(holoSh);
                _palmHaloMat.SetFloat(IdMode, 0f);
                _palmHaloMat.SetColor(IdColor, new Color(1.0f, 0.80f, 0.36f, 1f));
                _palmHaloMat.SetFloat(IdAlpha, 0.85f);
                _palmHaloGo.GetComponent<Renderer>().sharedMaterial = _palmHaloMat;
                _palmHaloGo.SetActive(false);
                return;
            }

            // Minimal fallback if Lumina/HologramRing is unavailable in stripped test scenes
            var unlit = Shader.Find("Lumina/SimpleColor")
                        ?? Shader.Find("Universal Render Pipeline/Unlit")
                        ?? Shader.Find("Sprites/Default");
            if (unlit == null) return;

            var fallbackGo = new GameObject("XRayLensRing");
            fallbackGo.transform.SetParent(transform, false);
            _lensRingRoot = fallbackGo.transform;
            _lensRingMat = new Material(unlit) { color = new Color(0.22f, 0.92f, 1.0f, 1f) };
            const int segs = 36;
            float segLen = 2f * Mathf.PI / segs;
            for (int i = 0; i < segs; i++)
            {
                float a = (i / (float)segs) * Mathf.PI * 2f;
                var seg = GameObject.CreatePrimitive(PrimitiveType.Cube);
                Destroy(seg.GetComponent<Collider>());
                seg.transform.SetParent(_lensRingRoot, false);
                seg.transform.localPosition = new Vector3(Mathf.Cos(a), Mathf.Sin(a), 0f);
                seg.transform.localRotation = Quaternion.Euler(0f, 0f, a * Mathf.Rad2Deg);
                seg.transform.localScale = new Vector3(0.025f, segLen * 1.08f, 0.025f);
                seg.GetComponent<Renderer>().sharedMaterial = _lensRingMat;
            }
            fallbackGo.SetActive(false);
        }
    }
}

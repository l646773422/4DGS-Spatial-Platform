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
    /// Handles all real-time native VR (OpenXR controllers) and Desktop interactions:
    /// - Star Core ignition (ray/click/key I)
    /// - X-Ray Dissection Lens (3 shader modes + holographic lens ring)
    /// - Palm Miniature Mode (1.6m stage scale <-> 0.28m palm scale)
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
        public bool PalmModeActive { get; private set; }
        public int ManualFxOverrideMode { get; private set; }
        public float ManualFxProgress { get; private set; } = 1f;

        private Transform _lensRingRoot;
        private Material _lensRingMat;
        private GrabbableGaussianProp _heldProp;
        private bool _heldByLeft;
        private bool _heldViaLookPinchMove;
        private Vector3 _grabStartHandPos;
        private Vector3 _grabStartObjPos;
        private Vector3 _prevPropPos;
        private Vector3 _propGrabVel;
        private float _grabDistance = 1.2f;

        private Vector3 _savedStageActorPos;
        private Quaternion _savedStageActorRot = Quaternion.identity;
        private float _savedStageActorHeight = 1.6f;

        private static readonly int[] PreviewFxModes = { 0, 1, 2, 3, 9, 10, 12, 13 };
        private static readonly string[] PreviewFxNames = { "Auto (Show)", "Scan", "Stardust", "Portal", "Statue", "Awaken", "Gather", "Ascend" };
        private static readonly string[] XrayNames = { "Off", "Core Dissection", "Spectral Depth", "Cyber Voxel" };
        private int _fxCycleIndex;

        public string ActiveXrayLabel => XrayNames[Mathf.Clamp(XrayMode, 0, XrayNames.Length - 1)];
        public string ActiveFxOverrideLabel => PreviewFxNames[Mathf.Clamp(_fxCycleIndex, 0, PreviewFxNames.Length - 1)];

        private void Awake()
        {
            BuildVisualGuides();
        }

        private void OnDestroy()
        {
            GaussianSplatRenderer.GlobalLensMode = 0;
            if (_lensRingMat != null) Destroy(_lensRingMat);
        }

        public void CycleXrayMode()
        {
            SetXrayMode((XrayMode + 1) % 4);
        }

        public void SetXrayMode(int mode)
        {
            XrayMode = ((mode % 4) + 4) % 4;
            GaussianSplatRenderer.GlobalLensMode = XrayMode;
            if (_lensRingRoot != null) _lensRingRoot.gameObject.SetActive(XrayMode > 0);
            if (_lensRingMat != null)
            {
                _lensRingMat.color = XrayMode == 2 ? new Color(1.0f, 0.78f, 0.25f)
                                   : XrayMode == 3 ? new Color(0.95f, 0.32f, 1.0f)
                                                   : new Color(0.22f, 0.92f, 1.0f);
            }
        }

        public void TogglePalmMode()
        {
            SetPalmMode(!PalmModeActive);
        }

        public void SetPalmMode(bool active)
        {
            if (actorRenderer == null || PalmModeActive == active) return;
            PalmModeActive = active;
            if (PalmModeActive)
            {
                _savedStageActorPos = actorRenderer.transform.position;
                _savedStageActorRot = actorRenderer.transform.rotation;
                _savedStageActorHeight = actorRenderer.targetHeightMeters;
                actorRenderer.targetHeightMeters = 0.28f;
            }
            else
            {
                actorRenderer.targetHeightMeters = _savedStageActorHeight;
                actorRenderer.transform.position = _savedStageActorPos;
                actorRenderer.transform.rotation = _savedStageActorRot;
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
            if (PalmModeActive)
            {
                PalmModeActive = false;
                if (restoreActorTransform && actorRenderer != null)
                {
                    actorRenderer.targetHeightMeters = _savedStageActorHeight;
                    actorRenderer.transform.position = _savedStageActorPos;
                    actorRenderer.transform.rotation = _savedStageActorRot;
                }
            }
            if (XrayMode != 0 || GaussianSplatRenderer.GlobalLensMode != 0)
            {
                XrayMode = 0;
                GaussianSplatRenderer.GlobalLensMode = 0;
                if (_lensRingRoot != null) _lensRingRoot.gameObject.SetActive(false);
            }
            if (_heldProp != null)
            {
                _heldProp.EndGrab(Vector3.zero);
                _heldProp = null;
                _heldByLeft = false;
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

            // Palm mode smooth follow
            if (PalmModeActive && actorRenderer != null)
            {
                Vector3 palmTarget;
                if (XRSettings.isDeviceActive && input.HasLeftController)
                {
                    palmTarget = input.LeftControllerPos + Vector3.up * 0.06f;
                }
                else if (Camera.main != null)
                {
                    var ct = Camera.main.transform;
                    palmTarget = ct.position + ct.forward * 0.72f - ct.up * 0.16f;
                }
                else
                {
                    palmTarget = new Vector3(0f, 1.1f, -0.8f);
                }
                actorRenderer.transform.position = Vector3.Lerp(actorRenderer.transform.position, palmTarget, dt * 10f);
            }

            // Compute active pointer ray (ambidextrous Left/Right VR controller, bare-hand aim, or desktop mouse)
            // Visual VR rays + hit reticles are rendered globally by XrPointerRayVisual
            bool hasRay = input.TryResolveUiPointer(RaycastInteractiveDistance, out Ray ray, out bool fireAction, out bool isLeftRay);

            // X-Ray Lens tracking
            if (XrayMode > 0 && hasRay)
            {
                Vector3 lensPos = ray.origin + ray.direction * (PalmModeActive ? 0.65f : 2.2f);
                if (actorRenderer != null)
                {
                    float distToActor = Vector3.Distance(ray.origin, actorRenderer.transform.position + Vector3.up * (actorRenderer.targetHeightMeters * 0.5f));
                    lensPos = ray.origin + ray.direction * Mathf.Clamp(distToActor, 0.45f, 4.5f);
                }
                GaussianSplatRenderer.GlobalLensCenterWS = lensPos;
                GaussianSplatRenderer.GlobalLensRadius = PalmModeActive ? 0.14f : 0.42f;
                GaussianSplatRenderer.GlobalLensClock = (float)showTime;

                if (_lensRingRoot != null)
                {
                    _lensRingRoot.position = lensPos;
                    _lensRingRoot.localScale = Vector3.one * GaussianSplatRenderer.GlobalLensRadius;
                    if (Camera.main != null)
                        _lensRingRoot.rotation = Quaternion.LookRotation(lensPos - Camera.main.transform.position, Vector3.up);
                }
            }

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
            var unlit = Shader.Find("Lumina/SimpleColor")
                        ?? Shader.Find("Universal Render Pipeline/Unlit")
                        ?? Shader.Find("Sprites/Default");
            if (unlit == null) return;

            // Holographic X-Ray Lens Ring
            var ringGo = new GameObject("XRayLensRing");
            ringGo.transform.SetParent(transform, false);
            _lensRingRoot = ringGo.transform;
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
            ringGo.SetActive(false);
        }
    }
}

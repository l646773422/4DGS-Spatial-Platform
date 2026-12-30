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

        private LineRenderer _rayLine;
        private Transform _lensRingRoot;
        private Material _lensRingMat;
        private GrabbableGaussianProp _heldProp;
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
            XrayMode = (XrayMode + 1) % 4;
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
            if (actorRenderer == null) return;
            PalmModeActive = !PalmModeActive;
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

            // Compute active pointer ray (VR right controller/hand-aim or desktop mouse)
            // Visual VR ray + hit reticle is rendered globally by XrPointerRayVisual
            bool hasRay = TryGetPointerRay(input, out Ray ray);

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

            // Held 3DGS prop tracking & release
            if (_heldProp != null)
            {
                if (hasRay)
                {
                    Vector3 target = ray.origin + ray.direction * _grabDistance;
                    _heldProp.transform.position = Vector3.Lerp(_heldProp.transform.position, target, dt * 18f);
                    if (XRSettings.isDeviceActive && input.HasRightController)
                        _heldProp.transform.rotation = Quaternion.Slerp(_heldProp.transform.rotation, input.RightControllerRot, dt * 16f);
                }
                if (input.RightTriggerReleased || (!XRSettings.isDeviceActive && input.DesktopClickPressed))
                {
                    Vector3 throwVel = XRSettings.isDeviceActive ? input.RightControllerVelocity * 1.4f : Vector3.zero;
                    _heldProp.EndGrab(throwVel);
                    _heldProp = null;
                }
                return;
            }

            // Trigger / Click raycast dispatch: Star Core -> Grabbable 3DGS Prop -> Floor Ripple
            bool fireAction = input.RightTriggerPressed || (!XRSettings.isDeviceActive && input.DesktopClickPressed);
            if (!fireAction || !hasRay) return;

            if (Physics.Raycast(ray, out RaycastHit hit, 25f))
            {
                if (inter.AllowIgnite && spectacle != null && spectacle.StarCoreObject != null &&
                    hit.collider.gameObject == spectacle.StarCoreObject)
                {
                    spectacle.TryIgniteStarCore(showTime);
                    return;
                }

                var prop = hit.collider.GetComponentInParent<GrabbableGaussianProp>();
                if (inter.AllowPropGrab && prop != null && prop.isGrabbable)
                {
                    _heldProp = prop;
                    _grabDistance = Mathf.Clamp(hit.distance, 0.35f, 3.0f);
                    _heldProp.BeginGrab();
                    return;
                }

                if (inter.AllowWaveRipple && spectacle != null && hit.point.y < 0.25f)
                {
                    spectacle.TriggerWaveRipple(hit.point);
                }
            }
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

        private static bool TryGetPointerRay(XrInputAdapter input, out Ray ray)
        {
            if (XRSettings.isDeviceActive && input.HasRightController)
            {
                ray = new Ray(input.RightControllerPos, input.RightControllerRot * Vector3.forward);
                return true;
            }
            if (Camera.main != null)
            {
                ray = Camera.main.ScreenPointToRay(input.DesktopPointerScreenPos);
                return true;
            }
            ray = default;
            return false;
        }

        private void UpdateLaserVisual(bool show, Ray ray)
        {
            if (_rayLine == null) return;
            if (_rayLine.enabled != show) _rayLine.enabled = show;
            if (!show) return;
            _rayLine.SetPosition(0, ray.origin);
            _rayLine.SetPosition(1, ray.origin + ray.direction * 4.5f);
        }

        private void BuildVisualGuides()
        {
            var unlit = Shader.Find("Lumina/SimpleColor")
                        ?? Shader.Find("Universal Render Pipeline/Unlit")
                        ?? Shader.Find("Sprites/Default");
            if (unlit == null) return;

            // VR Laser Pointer
            var rayGo = new GameObject("XrPointerRay");
            rayGo.transform.SetParent(transform, false);
            _rayLine = rayGo.AddComponent<LineRenderer>();
            _rayLine.positionCount = 2;
            _rayLine.startWidth = 0.004f;
            _rayLine.endWidth = 0.002f;
            _rayLine.material = new Material(unlit) { color = new Color(0.45f, 0.90f, 1.0f, 0.8f) };
            _rayLine.enabled = false;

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

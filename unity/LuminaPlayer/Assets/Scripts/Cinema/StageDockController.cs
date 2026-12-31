using System;
using System.Collections.Generic;
using Lumina.Core;
using Lumina.Playback;
using UnityEngine;
using UnityEngine.UI;
using UnityEngine.XR;

namespace Lumina.Cinema
{
    public struct StageDockState
    {
        public string Title;
        public bool Playing;
        public bool Ended;
        public bool Standby;
        public bool Skippable;
        public bool Continuous;
        public double TimeSec;
        public double DurationSec;
        public bool Muted;
        public bool InVr;
        public bool Palm;
        public bool Lens;
        public bool ReducedMotion;
        public bool SandboxProps;
        public bool WaterReflection;
        public bool ActorFusion;
        public ActorFusionMode FusionMode;
        public bool DebugHudVisible;
        public bool CanSwapActor;
        public bool IsSwappingActor;
        public string SwapActorName;
        public ShowInteractionsConfig Interactions;
    }

    /// <summary>
    /// 1:1 Unity 6 port of ar/xr/premiere/dock.js + dock-renderer.js (StagePillV2):
    /// Crisp frosted-ice glass 2-row control pill with anti-aliased SDF vector icons
    /// (Play/Pause, Speaker/Muted, More dots, Close X), exact thin seek track + circular knob,
    /// VR gaze-down hysteresis (>18.7 deg open / >8 deg hold), and sleek compact desktop bottom dock.
    /// Executes at order +200 so camera-following pose ALWAYS runs in LateUpdate AFTER DesktopOrbitCamera / XrOriginRig (-50).
    /// </summary>
    [DefaultExecutionOrder(200)]
    public sealed class StageDockController : MonoBehaviour
    {
        public bool Expanded { get; private set; }
        public bool IsVisible { get; private set; }
        public bool PointerOverDock { get; private set; }
        public bool IsScrubbing => _scrub.IsScrubbing;
        public float ScrubFraction => _scrub.CurrentFraction;
        public bool DesktopMrHintVisible { get; private set; }
        public bool LiveGestureStripVisible { get; private set; }
        public int LiveGestureStripItemCount { get; private set; }
        public bool LiveGestureStripAtlasReady => _sharedGestureAtlas != null;
        public int LiveGestureStripFrameIndex { get; private set; }
        public Vector3 DockWorldPosition => _dockRoot != null ? _dockRoot.transform.position : Vector3.zero;
        public float LastDockAngularErrorDeg { get; private set; }

        public event Action OnPlayPause;
        public event Action<float> OnSeek;
        public event Action<float> OnScrubTick;
        public event Action OnToggleMute;
        public event Action OnToggleReality;
        public event Action OnExitToCinema;
        public event Action OnReplay;
        public event Action OnNextVenue;
        public event Action OnRecenter;
        public event Action OnTogglePalm;
        public event Action OnToggleLens;
        public event Action OnToggleComfort;
        public event Action OnToggleSandbox;
        public event Action OnToggleGuide;
        public event Action OnToggleQuality;
        public event Action OnToggleWaterReflection;
        public event Action OnToggleActorFusion;
        public event Action OnToggleDebugHud;
        public event Action OnSwapActor;

        private sealed class DockCell
        {
            public string Id;
            public int Row;
            public float Width;
            public BoxCollider Collider;
            public RawImage FocusBg;
            public RawImage IconImg;
            public Text Label;
        }

        private GameObject _dockRoot;
        private GameObject _row0Go;
        private GameObject _row1Go;
        private GameObject _row2Go;
        private DockCell _seekCell;
        private readonly LookPinchScrubStateMachine _scrub = new LookPinchScrubStateMachine();
        private bool _automationScrubActive;
        private RectTransform _seekFillRt;
        private RectTransform _seekKnobRt;
        private Texture2D _texPlay;
        private Texture2D _texPause;
        private Texture2D _texSoundOn;
        private Texture2D _texSoundOff;
        private Texture2D _texMore;
        private Texture2D _texClose;
        private readonly List<DockCell> _cells = new List<DockCell>();
        private readonly List<Texture2D> _ownedTextures = new List<Texture2D>();

        private sealed class GestureStripTileVisual
        {
            public GameObject RootGo;
            public RectTransform Rect;
            public CanvasGroup Group;
            public RawImage CardBg;
            public RawImage SpriteImg;
            public Text Label;
            public GestureGuideCardSpec Spec;
        }

        private bool _xrGazeOpen;
        private bool _xrAnchored;
        private Vector3 _xrAnchorEye;
        private Vector3 _xrAnchorFlatFwd = Vector3.forward;
        private Vector3 _xrTargetTowardDock = Vector3.forward;
        private readonly UiFollowSmoothSolver _desktopFollow = new UiFollowSmoothSolver();
        private readonly UiFollowSmoothSolver _xrFollow = new UiFollowSmoothSolver();
        private readonly UiFollowSmoothSolver _mrHintFollow = new UiFollowSmoothSolver();
        private bool _lastActiveInTheatre;
        private bool _lastReducedMotion;
        private bool _lastShowDesktopMrHint;
        private string _hoveredId;
        private GameObject _gestureStripGo;
        private RectTransform _gestureStripBgRt;
        private RawImage _gestureHintBg;
        private BoxCollider _gestureHintCollider;
        private Texture2D _stripCardNormalTex;
        private Texture2D _stripCardHighlightTex;
        private Texture2D _sharedGestureAtlas; // Owned by InteractionGuideOverlay; never destroyed here
        private readonly List<GestureStripTileVisual> _gestureStripTiles = new List<GestureStripTileVisual>(GestureGuideAtlas.RowCount);
        private List<GestureGuideCardSpec> _cachedStripItems = new List<GestureGuideCardSpec>(GestureGuideAtlas.RowCount);
        private string _lastGestureStripKey = "";
        private GameObject _desktopMrHintGo;

        private void Awake()
        {
            BuildDockVisuals();
        }

        private void OnDestroy()
        {
            for (int i = 0; i < _ownedTextures.Count; i++)
            {
                if (_ownedTextures[i] != null) Destroy(_ownedTextures[i]);
            }
            _ownedTextures.Clear();
        }

        public void SetGestureAtlasTexture(Texture2D atlas)
        {
            _sharedGestureAtlas = atlas;
            for (int i = 0; i < _gestureStripTiles.Count; i++)
            {
                var tile = _gestureStripTiles[i];
                if (tile.SpriteImg == null) continue;
                if (atlas != null)
                {
                    tile.SpriteImg.texture = atlas;
                    tile.SpriteImg.color = Color.white;
                }
                else
                {
                    tile.SpriteImg.texture = Texture2D.whiteTexture;
                    tile.SpriteImg.color = new Color(0.20f, 0.28f, 0.40f, 0.35f);
                }
            }
        }

        public void SetExpanded(bool expanded)
        {
            Expanded = expanded;
            if (_row1Go != null) _row1Go.SetActive(Expanded);
            if (_row2Go != null) _row2Go.SetActive(Expanded);
        }

        public void ResetAnchor()
        {
            _xrAnchored = false;
            _xrGazeOpen = false;
            _scrub.Cancel();
            _desktopFollow.Reset();
            _xrFollow.Reset();
            _mrHintFollow.Reset();
            LastDockAngularErrorDeg = 0f;
            SetExpanded(false);
        }

        public void UpdateDock(bool activeInTheatre, XrInputAdapter input, StageDockState state)
        {
            _lastActiveInTheatre = activeInTheatre;
            _lastReducedMotion = state.ReducedMotion;

            if (!activeInTheatre || Camera.main == null)
            {
                IsVisible = false;
                PointerOverDock = false;
                DesktopMrHintVisible = false;
                LiveGestureStripVisible = false;
                _lastShowDesktopMrHint = false;
                _desktopFollow.Reset();
                _xrFollow.Reset();
                _mrHintFollow.Reset();
                if (_dockRoot != null && _dockRoot.activeSelf) _dockRoot.SetActive(false);
                if (_desktopMrHintGo != null && _desktopMrHintGo.activeSelf) _desktopMrHintGo.SetActive(false);
                return;
            }

            Transform camT = Camera.main.transform;
            _lastShowDesktopMrHint = !state.InVr && !XRSettings.isDeviceActive;
            DesktopMrHintVisible = _lastShowDesktopMrHint;
            if (_desktopMrHintGo != null && _desktopMrHintGo.activeSelf != _lastShowDesktopMrHint)
            {
                _desktopMrHintGo.SetActive(_lastShowDesktopMrHint);
                if (!_lastShowDesktopMrHint) _mrHintFollow.Reset();
            }

            if (XRSettings.isDeviceActive)
            {
                bool wasVisible = IsVisible;
                float downDot = -camT.forward.y;
                if (state.Standby) _xrGazeOpen = true;
                else if (!_xrGazeOpen && downDot > 0.24f) _xrGazeOpen = true;
                else if (_xrGazeOpen && downDot < 0.11f && !Expanded) _xrGazeOpen = false;

                IsVisible = _xrGazeOpen;
                if (!IsVisible)
                {
                    _xrAnchored = false;
                    _xrFollow.Reset();
                    PointerOverDock = false;
                    LiveGestureStripVisible = false;
                    if (_dockRoot != null && _dockRoot.activeSelf) _dockRoot.SetActive(false);
                    return;
                }

                Vector3 flatFwd = new Vector3(camT.forward.x, 0f, camT.forward.z);
                if (flatFwd.sqrMagnitude < 1e-4f) flatFwd = Vector3.forward;
                flatFwd.Normalize();

                bool movedFar = _xrAnchored && Vector3.Distance(camT.position, _xrAnchorEye) > 0.45f && !Expanded && string.IsNullOrEmpty(_hoveredId);
                bool turnedFar = _xrAnchored && Vector3.Dot(flatFwd, _xrAnchorFlatFwd) < 0.74f && !Expanded && string.IsNullOrEmpty(_hoveredId);
                if (!wasVisible || !_xrAnchored || movedFar || turnedFar)
                {
                    bool firstSnap = !wasVisible || !_xrAnchored;
                    _xrAnchored = true;
                    _xrAnchorEye = camT.position;
                    _xrAnchorFlatFwd = flatFwd;
                    // Comfortable chest-height gaze angle (-24 deg pitch, 0.98m away) so Dock + Gesture Guide are always crisp
                    _xrTargetTowardDock = (flatFwd * 0.9135f - Vector3.up * 0.4067f).normalized;
                    if (firstSnap) _xrFollow.Reset();
                }
            }
            else
            {
                // Sleek compact bottom-center pill + live animated gesture strip matching Web dock-guide.js proportions
                IsVisible = true;
            }

            if (!_dockRoot.activeSelf) _dockRoot.SetActive(true);
            if (_row1Go != null && _row1Go.activeSelf != Expanded) _row1Go.SetActive(Expanded);
            if (_row2Go != null && _row2Go.activeSelf != Expanded) _row2Go.SetActive(Expanded);

            _hoveredId = null;
            float seekFraction = 0f;
            Vector3 hitPointWS = Vector3.zero;
            float bestDist = 4.0f;
            Ray ray = default;
            bool clicked = false;
            bool isLeftHand = false;
            bool hasRay = input != null && input.TryResolveUiPointer(RaycastDockDistance, out ray, out clicked, out isLeftHand);

            // Active VisionOS Look-Pinch-Scrub session: lock seek bar so viewer can look freely back at dancer
            if (_scrub.IsScrubbing)
            {
                _hoveredId = "seek";
                PointerOverDock = true;
                if (_automationScrubActive)
                {
                    if (_seekCell != null && _seekCell.Collider != null)
                    {
                        Vector3 scrubPt = _seekCell.Collider.bounds.center;
                        input?.ReportInteractiveHover("dock:seek", scrubPt, Vector3.Distance(camT.position, scrubPt));
                    }
                    RefreshVisuals(state);
                    RefreshLiveGestureStrip(state);
                    return;
                }
                float prevFrac = _scrub.CurrentFraction;
                float nextFrac = prevFrac;

                if (_scrub.UsedHandDisplacement && input != null &&
                    input.TryGetGrabHandPose(_scrub.HeldByLeftHand, out Vector3 handPos, out _, out _))
                {
                    nextFrac = _scrub.UpdateHandScrub(new Float3(handPos.x, handPos.y, handPos.z));
                }
                else if (hasRay && _seekCell != null && _seekCell.Collider != null && _dockRoot != null)
                {
                    var dockPlane = new Plane(-_dockRoot.transform.forward, _seekCell.Collider.transform.position);
                    if (dockPlane.Raycast(ray, out float enter) && enter > 0.05f && enter < 6f)
                    {
                        Vector3 planePt = ray.GetPoint(enter);
                        Vector3 localHit = _seekCell.Collider.transform.InverseTransformPoint(planePt);
                        float raw = (localHit.x / _seekCell.Width) + 0.5f;
                        nextFrac = _scrub.UpdateDirectFraction(Mathf.Clamp01((raw - 0.055f) / 0.89f));
                    }
                }

                if (_seekCell != null && _seekCell.Collider != null)
                {
                    Vector3 scrubPt = _seekCell.Collider.bounds.center;
                    input?.ReportInteractiveHover("dock:seek", scrubPt, Vector3.Distance(camT.position, scrubPt));
                }

                if (Mathf.Abs(nextFrac - prevFrac) > 0.002f)
                {
                    OnSeek?.Invoke(nextFrac);
                    OnScrubTick?.Invoke(nextFrac);
                }

                bool released = input == null || input.IsGrabHandReleased(_scrub.HeldByLeftHand) || !input.IsGrabHandHeld(_scrub.HeldByLeftHand);
                if (released)
                {
                    float finalFrac = _scrub.EndScrub();
                    OnSeek?.Invoke(finalFrac);
                }

                RefreshVisuals(state);
                RefreshLiveGestureStrip(state);
                return;
            }

            if (hasRay)
            {
                for (int i = 0; i < _cells.Count; i++)
                {
                    var cell = _cells[i];
                    if (cell.Row > 0 && !Expanded) continue;
                    if (cell.Id == "title") continue;
                    if (cell.Collider != null && cell.Collider.Raycast(ray, out RaycastHit hit, bestDist))
                    {
                        bestDist = hit.distance;
                        _hoveredId = cell.Id;
                        hitPointWS = hit.point;
                        if (cell.Id == "seek")
                        {
                            Vector3 localHit = cell.Collider.transform.InverseTransformPoint(hit.point);
                            float raw = (localHit.x / cell.Width) + 0.5f;
                            seekFraction = Mathf.Clamp01((raw - 0.055f) / 0.89f);
                        }
                    }
                }
                if (LiveGestureStripVisible && _gestureHintCollider != null && _gestureHintCollider.Raycast(ray, out RaycastHit hintHit, bestDist))
                {
                    bestDist = hintHit.distance;
                    _hoveredId = "guide";
                    hitPointWS = hintHit.point;
                }
            }

            if (!string.IsNullOrEmpty(_hoveredId))
            {
                input?.ReportInteractiveHover("dock:" + _hoveredId, hitPointWS, bestDist);
            }

            if (_gestureHintBg != null)
            {
                _gestureHintBg.color = _hoveredId == "guide"
                    ? LuminaUiHelper.Hex(0xFCE7BC, 0.98f)
                    : Color.white;
            }

            PointerOverDock = !string.IsNullOrEmpty(_hoveredId);
            RefreshVisuals(state);
            RefreshLiveGestureStrip(state);

            if (clicked && !string.IsNullOrEmpty(_hoveredId))
            {
                if (_hoveredId == "seek")
                {
                    bool gazeMode = input != null &&
                                    (input.CurrentGazeMode == GazePointerMode.EyeGaze || input.CurrentGazeMode == GazePointerMode.HeadGaze);
                    Vector3 handStartPos = Vector3.zero;
                    bool hasHandPose = gazeMode && input.TryGetGrabHandPose(isLeftHand, out handStartPos, out _, out _);
                    Vector3 hAxis = camT != null ? camT.right : Vector3.right;
                    _scrub.BeginScrub(
                        seekFraction,
                        isLeftHand,
                        hasHandPose,
                        new Float3(handStartPos.x, handStartPos.y, handStartPos.z),
                        new Float3(hAxis.x, hAxis.y, hAxis.z));
                    OnSeek?.Invoke(seekFraction);
                    OnScrubTick?.Invoke(seekFraction);
                }
                else
                {
                    DispatchAction(_hoveredId, seekFraction);
                }
            }
        }

        public void BeginLookPinchScrubFromAutomation(float startFraction)
        {
            _automationScrubActive = true;
            var hStart = new Float3(0f, 1.15f, -3.7f);
            var hAxis = new Float3(1f, 0f, 0f);
            _scrub.BeginScrub(startFraction, heldByLeftHand: false, hasHandPose: true, hStart, hAxis);
            OnSeek?.Invoke(_scrub.CurrentFraction);
            OnScrubTick?.Invoke(_scrub.CurrentFraction);
        }

        public float StepLookPinchScrubFromAutomation(float handDeltaRightMeters)
        {
            float f = _scrub.UpdateHandScrub(new Float3(handDeltaRightMeters, 1.15f, -3.7f));
            OnSeek?.Invoke(f);
            OnScrubTick?.Invoke(f);
            return f;
        }

        public float EndLookPinchScrubFromAutomation()
        {
            _automationScrubActive = false;
            float finalFrac = _scrub.EndScrub();
            OnSeek?.Invoke(finalFrac);
            return finalFrac;
        }

        /// <summary>
        /// Deterministic Look-Pinch-Scrub runner for automated PC/VR E2E verification.
        /// Exercises BeginScrub -> stepped hand displacement UpdateHandScrub -> OnSeek + OnScrubTick -> EndScrub.
        /// </summary>
        public float RunLookPinchScrubFromAutomation(float startFraction, float handDeltaRightMeters, int steps = 8)
        {
            int n = Mathf.Clamp(steps, 2, 32);
            BeginLookPinchScrubFromAutomation(startFraction);
            for (int i = 1; i <= n; i++)
            {
                StepLookPinchScrubFromAutomation(handDeltaRightMeters * (i / (float)n));
            }
            return EndLookPinchScrubFromAutomation();
        }

        public bool TryGetTargetWorldPoint(string dockId, out Vector3 worldPoint)
        {
            worldPoint = Vector3.zero;
            if (!IsVisible || string.IsNullOrEmpty(dockId)) return false;
            string norm = dockId.StartsWith("dock:", StringComparison.OrdinalIgnoreCase)
                ? dockId.Substring(5)
                : dockId;
            for (int i = 0; i < _cells.Count; i++)
            {
                var cell = _cells[i];
                if (cell.Row > 0 && !Expanded) continue;
                if (cell.Collider != null && string.Equals(cell.Id, norm, StringComparison.OrdinalIgnoreCase))
                {
                    worldPoint = cell.Collider.bounds.center;
                    return true;
                }
            }
            if (string.Equals(norm, "guide", StringComparison.OrdinalIgnoreCase) &&
                LiveGestureStripVisible && _gestureHintCollider != null)
            {
                worldPoint = _gestureHintCollider.bounds.center;
                return true;
            }
            return false;
        }

        public bool TriggerActionById(string id, float seekFraction = 0f)
        {
            if (string.IsNullOrWhiteSpace(id)) return false;
            string norm = id.Trim().ToLowerInvariant();
            switch (norm)
            {
                case "play":
                case "seek":
                case "mute":
                case "reality":
                case "more":
                case "exit":
                case "replay":
                case "venue":
                case "recenter":
                case "swap":
                case "palm":
                case "lens":
                case "comfort":
                case "refl":
                case "fusion":
                case "sandbox":
                case "quality":
                case "debug":
                case "guide":
                    DispatchAction(norm, seekFraction);
                    return true;
                default:
                    return false;
            }
        }

        /// <summary>
        /// Post-camera LateUpdate(+200): computes final smoothed world pose of StageDock + Live Gesture Strip
        /// + Desktop MR hint strictly AFTER DesktopOrbitCamera / XrOriginRig (-50) finalize Camera.main,
        /// completely eliminating 1-frame lag jitter and hard VR anchor teleports.
        /// </summary>
        private void LateUpdate()
        {
            if (!_lastActiveInTheatre || Camera.main == null) return;
            Transform camT = Camera.main.transform;
            float dt = Time.unscaledDeltaTime;
            var camPos = new Float3(camT.position.x, camT.position.y, camT.position.z);

            if (IsVisible && _dockRoot != null && _dockRoot.activeSelf)
            {
                if (XRSettings.isDeviceActive)
                {
                    var targetDir = new Float3(_xrTargetTowardDock.x, _xrTargetTowardDock.y, _xrTargetTowardDock.z);
                    UiFollowPose pose = _xrFollow.Step(
                        camPos, targetDir, 0.98f, new Float3(0f, 1f, 0f), dt,
                        UiFollowSmoothSolver.DefaultVrStiffness, _lastReducedMotion);
                    _dockRoot.transform.position = new Vector3(pose.Position.X, pose.Position.Y, pose.Position.Z);
                    _dockRoot.transform.rotation = Quaternion.LookRotation(
                        new Vector3(pose.Forward.X, pose.Forward.Y, pose.Forward.Z),
                        new Vector3(pose.Up.X, pose.Up.Y, pose.Up.Z));
                    _dockRoot.transform.localScale = Vector3.one;
                    LastDockAngularErrorDeg = pose.AngularErrorDeg;
                }
                else
                {
                    Vector3 offset = camT.forward * 1.36f - camT.up * 0.405f;
                    float targetDist = offset.magnitude;
                    Vector3 dir = offset / Mathf.Max(1e-4f, targetDist);
                    UiFollowPose pose = _desktopFollow.Step(
                        camPos,
                        new Float3(dir.x, dir.y, dir.z),
                        targetDist,
                        new Float3(camT.up.x, camT.up.y, camT.up.z),
                        dt,
                        UiFollowSmoothSolver.DefaultDesktopStiffness,
                        _lastReducedMotion);
                    _dockRoot.transform.position = new Vector3(pose.Position.X, pose.Position.Y, pose.Position.Z);
                    _dockRoot.transform.rotation = Quaternion.LookRotation(
                        new Vector3(pose.Forward.X, pose.Forward.Y, pose.Forward.Z),
                        new Vector3(pose.Up.X, pose.Up.Y, pose.Up.Z));
                    _dockRoot.transform.localScale = Vector3.one * 0.59f;
                    LastDockAngularErrorDeg = pose.AngularErrorDeg;
                }
            }

            if (_lastShowDesktopMrHint && _desktopMrHintGo != null && _desktopMrHintGo.activeSelf)
            {
                Vector3 hintOff = camT.forward * 1.45f + camT.up * 0.47f;
                float hintDist = hintOff.magnitude;
                Vector3 hintDir = hintOff / Mathf.Max(1e-4f, hintDist);
                UiFollowPose hPose = _mrHintFollow.Step(
                    camPos,
                    new Float3(hintDir.x, hintDir.y, hintDir.z),
                    hintDist,
                    new Float3(camT.up.x, camT.up.y, camT.up.z),
                    dt,
                    UiFollowSmoothSolver.DefaultDesktopStiffness,
                    _lastReducedMotion);
                _desktopMrHintGo.transform.position = new Vector3(hPose.Position.X, hPose.Position.Y, hPose.Position.Z);
                _desktopMrHintGo.transform.rotation = Quaternion.LookRotation(
                    new Vector3(hPose.Forward.X, hPose.Forward.Y, hPose.Forward.Z),
                    new Vector3(hPose.Up.X, hPose.Up.Y, hPose.Up.Z));
            }
        }

        private void DispatchAction(string id, float seekFraction)
        {
            switch (id)
            {
                case "play":     OnPlayPause?.Invoke(); break;
                case "seek":     OnSeek?.Invoke(seekFraction); break;
                case "mute":     OnToggleMute?.Invoke(); break;
                case "reality":  OnToggleReality?.Invoke(); break;
                case "more":     SetExpanded(!Expanded); break;
                case "exit":     OnExitToCinema?.Invoke(); break;
                case "replay":   OnReplay?.Invoke(); break;
                case "venue":    OnNextVenue?.Invoke(); break;
                case "recenter": OnRecenter?.Invoke(); break;
                case "swap":     OnSwapActor?.Invoke(); break;
                case "palm":     OnTogglePalm?.Invoke(); break;
                case "lens":     OnToggleLens?.Invoke(); break;
                case "comfort":  OnToggleComfort?.Invoke(); break;
                case "refl":     OnToggleWaterReflection?.Invoke(); break;
                case "fusion":   OnToggleActorFusion?.Invoke(); break;
                case "sandbox":  OnToggleSandbox?.Invoke(); break;
                case "quality":  OnToggleQuality?.Invoke(); break;
                case "debug":    OnToggleDebugHud?.Invoke(); break;
                case "guide":    OnToggleGuide?.Invoke(); break;
            }
        }

        private void RefreshVisuals(StageDockState st)
        {
            float progress = st.DurationSec > 0.05 ? Mathf.Clamp01((float)(st.TimeSec / st.DurationSec)) : 0f;
            float x = 0.055f + 0.89f * progress;
            if (_seekFillRt != null)
            {
                _seekFillRt.anchorMax = new Vector2(x, 0.635f);
            }
            if (_seekKnobRt != null)
            {
                float halfW = _scrub.IsScrubbing ? 0.030f : 0.022f;
                float padY = _scrub.IsScrubbing ? 0.018f : 0f;
                _seekKnobRt.anchorMin = new Vector2(x - halfW, 0.545f - padY);
                _seekKnobRt.anchorMax = new Vector2(x + halfW, 0.680f + padY);
            }

            string timeStr = $"{FormatTime(st.TimeSec)} / {(st.Continuous ? "∞" : FormatTime(st.DurationSec))}";
            for (int i = 0; i < _cells.Count; i++)
            {
                var c = _cells[i];
                bool focused = c.Id == _hoveredId;

                if (c.IconImg != null)
                {
                    if (c.Id == "play") c.IconImg.texture = st.Playing ? _texPause : _texPlay;
                    else if (c.Id == "mute") c.IconImg.texture = st.Muted ? _texSoundOff : _texSoundOn;
                    else if (c.Id == "more") c.IconImg.texture = _texMore;
                    else if (c.Id == "exit") c.IconImg.texture = _texClose;
                }

                if (c.Label != null)
                {
                    switch (c.Id)
                    {
                        case "title":    c.Label.text = string.IsNullOrWhiteSpace(st.Title) ? "LUMINA" : st.Title; break;
                        case "seek":     c.Label.text = timeStr; break;
                        case "reality":  c.Label.text = st.InVr ? "切至 MR" : "切至 VR"; break;
                        case "replay":   c.Label.text = st.Skippable ? "跳过序章" : "重播"; break;
                        case "venue":    c.Label.text = "下一场"; break;
                        case "recenter": c.Label.text = "归位"; break;
                        case "swap":     c.Label.text = st.IsSwappingActor ? "切换中…" : (st.CanSwapActor ? "横扫换装" : "单演员"); break;
                        case "palm":     c.Label.text = st.Palm ? "归台" : "掌上"; break;
                        case "lens":     c.Label.text = st.Lens ? "收镜" : "透视镜"; break;
                        case "comfort":  c.Label.text = st.ReducedMotion ? "标准" : "低运动"; break;
                        case "refl":     c.Label.text = st.WaterReflection ? "倒影·开" : "倒影·关"; break;
                        case "fusion":   c.Label.text = GraphicsQualityConfig.GetFusionModeDockLabel(st.ActorFusion ? (st.FusionMode == ActorFusionMode.Off ? ActorFusionMode.Phase1And2 : st.FusionMode) : ActorFusionMode.Off); break;
                        case "sandbox":  c.Label.text = st.SandboxProps ? "收回莲灯" : "流金莲灯"; break;
                        case "quality":  c.Label.text = "画质"; break;
                        case "debug":    c.Label.text = DebugHudConfig.FormatDockToggleLabel(st.DebugHudVisible); break;
                        case "guide":    c.Label.text = "指引"; break;
                    }
                }

                if (c.FocusBg != null)
                {
                    if (focused) c.FocusBg.color = LuminaUiHelper.Hex(0xFFEFC8, 0.96f);
                    else if (c.Id == "play") c.FocusBg.color = new Color(1f, 1f, 1f, 0.58f);
                    else if ((c.Id == "palm" && st.Palm) || (c.Id == "lens" && st.Lens) || (c.Id == "comfort" && st.ReducedMotion) ||
                             (c.Id == "sandbox" && st.SandboxProps) || (c.Id == "refl" && st.WaterReflection) || (c.Id == "fusion" && st.ActorFusion) ||
                             (c.Id == "debug" && st.DebugHudVisible) || (c.Id == "swap" && st.IsSwappingActor))
                        c.FocusBg.color = LuminaUiHelper.Hex(0xF4D6A1, 0.72f);
                    else c.FocusBg.color = new Color(1f, 1f, 1f, 0f);

                    float targetScale = focused ? 1.07f : 1.0f;
                    float scaleEase = st.ReducedMotion ? 1f : (1f - Mathf.Exp(-Mathf.Clamp(Time.unscaledDeltaTime, 0.001f, 0.1f) * 18f));
                    float nextScale = Mathf.Lerp(c.FocusBg.rectTransform.localScale.x, targetScale, scaleEase);
                    c.FocusBg.rectTransform.localScale = new Vector3(nextScale, nextScale, 1f);
                    if (c.IconImg != null) c.IconImg.rectTransform.localScale = new Vector3(nextScale, nextScale, 1f);
                    if (c.Label != null && c.Id != "seek" && c.Id != "title")
                        c.Label.rectTransform.localScale = new Vector3(nextScale, nextScale, 1f);
                }
            }
        }

        private void BuildDockVisuals()
        {
            _dockRoot = new GameObject("StagePillV2Dock");
            _dockRoot.transform.SetParent(transform, false);

            Texture2D focusPillTex = LuminaUiHelper.CreateRoundedPillTexture(
                140, 110, Color.white, Color.white, Color.white, 0.49f);
            _ownedTextures.Add(focusPillTex);

            Texture2D knobTex = LuminaUiHelper.CreateRoundedPillTexture(
                48, 48, Color.white, Color.white, Color.white, 0.50f);
            _ownedTextures.Add(knobTex);

            _texPlay = BuildVectorIconTex(IconKind.Play);
            _texPause = BuildVectorIconTex(IconKind.Pause);
            _texSoundOn = BuildVectorIconTex(IconKind.SoundOn);
            _texSoundOff = BuildVectorIconTex(IconKind.SoundOff);
            _texMore = BuildVectorIconTex(IconKind.More);
            _texClose = BuildVectorIconTex(IconKind.Close);
            _ownedTextures.Add(_texPlay);
            _ownedTextures.Add(_texPause);
            _ownedTextures.Add(_texSoundOn);
            _ownedTextures.Add(_texSoundOff);
            _ownedTextures.Add(_texMore);
            _ownedTextures.Add(_texClose);

            _row0Go = BuildRow("Row0", 0, 0f, DockErgonomicsSpec.Row0, focusPillTex, knobTex);
            _row1Go = BuildRow("Row1", 1, DockErgonomicsSpec.Row1OffsetYMeters, DockErgonomicsSpec.Row1, focusPillTex, knobTex);
            _row2Go = BuildRow("Row2", 2, DockErgonomicsSpec.Row2OffsetYMeters, DockErgonomicsSpec.Row2, focusPillTex, knobTex);
            BuildGestureHintStrip();
            BuildDesktopMrHintBanner();
            _row1Go.SetActive(false);
            _row2Go.SetActive(false);
            _dockRoot.SetActive(false);
        }

        private void BuildDesktopMrHintBanner()
        {
            const int pxW = 1120;
            const int pxH = 96;
            Texture2D bannerTex = LuminaUiHelper.CreateRoundedPillTexture(
                pxW, pxH,
                LuminaUiHelper.Hex(0x132036, 0.90f),
                LuminaUiHelper.Hex(0x0A1222, 0.94f),
                LuminaUiHelper.Hex(0x7CCBFF, 0.78f), 0.46f);
            _ownedTextures.Add(bannerTex);

            _desktopMrHintGo = new GameObject("DesktopMrHintBanner", typeof(RectTransform), typeof(Canvas));
            _desktopMrHintGo.transform.SetParent(transform, false);
            var canvas = _desktopMrHintGo.GetComponent<Canvas>();
            canvas.renderMode = RenderMode.WorldSpace;
            canvas.sortingOrder = 35;
            var rt = _desktopMrHintGo.GetComponent<RectTransform>();
            rt.sizeDelta = new Vector2(pxW, pxH);
            rt.localScale = Vector3.one * (0.76f / pxW);

            LuminaUiHelper.AddUiRawImage(_desktopMrHintGo.transform, "Bg", bannerTex, Color.white,
                Vector2.zero, Vector2.one, Vector2.zero, Vector2.zero);
            LuminaUiHelper.AddUiText(_desktopMrHintGo.transform, "Label",
                "桌面端无摄像头透视 · 当前为 MR 透明背景预览（按 V 或点「切至 VR」恢复舞台）",
                27, LuminaUiHelper.Hex(0xE8F4FF), TextAnchor.MiddleCenter,
                new Vector2(0.03f, 0f), new Vector2(0.97f, 1f), Vector2.zero, Vector2.zero, FontStyle.Bold);
            _desktopMrHintGo.SetActive(false);
        }

        private void BuildGestureHintStrip()
        {
            // Live animated bottom gesture strip aligned 1:1 with Web ar/xr/premiere/dock-guide.js:
            // Directly below Row 0 (-0.064m gap -> centered at -0.156m), plays offline gesture-sprites.png
            // animations in a compact frosted dark-glass tray, and opens the full 4x2 detailed tray on click.
            const float stripW = 1.052f;
            const float stripH = 0.172f;
            const int pxW = 1280;
            const int pxH = 210;

            Texture2D stripTex = OpeningCeremonyController.CreateHairlineGlassCard(
                pxW, pxH,
                LuminaUiHelper.Hex(0x0A1421, 0.88f),
                LuminaUiHelper.Hex(0x0D1928, 0.93f),
                LuminaUiHelper.Hex(0xE2F0FF, 0.44f), 28f, 2.2f);
            _stripCardNormalTex = OpeningCeremonyController.CreateHairlineGlassCard(
                240, 186,
                LuminaUiHelper.Hex(0x132236, 0.72f),
                LuminaUiHelper.Hex(0x0E1A2B, 0.78f),
                LuminaUiHelper.Hex(0xE2F0FF, 0.22f), 20f, 1.6f);
            _stripCardHighlightTex = OpeningCeremonyController.CreateHairlineGlassCard(
                240, 186,
                LuminaUiHelper.Hex(0x3F2D13, 0.86f),
                LuminaUiHelper.Hex(0x281C0C, 0.90f),
                LuminaUiHelper.Hex(0xFBBF24, 0.86f), 20f, 2.2f);
            _ownedTextures.Add(stripTex);
            _ownedTextures.Add(_stripCardNormalTex);
            _ownedTextures.Add(_stripCardHighlightTex);

            _gestureStripGo = new GameObject("LiveGestureStrip");
            _gestureStripGo.transform.SetParent(_dockRoot.transform, false);
            _gestureStripGo.transform.localPosition = new Vector3(0f, -0.150f, 0f);

            var canvasGo = new GameObject("Canvas", typeof(RectTransform), typeof(Canvas));
            canvasGo.transform.SetParent(_gestureStripGo.transform, false);
            var canvas = canvasGo.GetComponent<Canvas>();
            canvas.renderMode = RenderMode.WorldSpace;
            var crt = canvasGo.GetComponent<RectTransform>();
            crt.sizeDelta = new Vector2(pxW, pxH);
            crt.localScale = Vector3.one * (stripW / pxW);

            _gestureHintBg = LuminaUiHelper.AddUiRawImage(canvasGo.transform, "TrayBg", stripTex, Color.white,
                Vector2.zero, Vector2.one, Vector2.zero, Vector2.zero);
            _gestureStripBgRt = _gestureHintBg.rectTransform;

            // Pre-allocate 8 reusable animated tile slots (zero per-frame allocations)
            _gestureStripTiles.Clear();
            for (int i = 0; i < GestureGuideAtlas.RowCount; i++)
            {
                var tileGo = new GameObject($"GestureTile_{i}", typeof(RectTransform), typeof(CanvasGroup));
                tileGo.transform.SetParent(canvasGo.transform, false);
                var trt = tileGo.GetComponent<RectTransform>();
                trt.anchorMin = Vector2.zero;
                trt.anchorMax = Vector2.zero;
                trt.pivot = new Vector2(0f, 1f);
                trt.anchoredPosition = Vector2.zero;
                trt.sizeDelta = new Vector2(180f, 180f);

                var cardBg = LuminaUiHelper.AddUiRawImage(tileGo.transform, "TileBg", _stripCardNormalTex, Color.white,
                    Vector2.zero, Vector2.one, Vector2.zero, Vector2.zero);

                // Square 1:1 sprite frame inside upper portion of tile (matches 160x160 cell aspect)
                var spriteGo = new GameObject("Sprite", typeof(RectTransform), typeof(RawImage));
                spriteGo.transform.SetParent(tileGo.transform, false);
                var srt = spriteGo.GetComponent<RectTransform>();
                srt.anchorMin = new Vector2(0.5f, 0.58f);
                srt.anchorMax = new Vector2(0.5f, 0.58f);
                srt.pivot = new Vector2(0.5f, 0.5f);
                srt.sizeDelta = new Vector2(138f, 138f);
                var spriteImg = spriteGo.GetComponent<RawImage>();
                spriteImg.texture = _sharedGestureAtlas != null ? (Texture)_sharedGestureAtlas : Texture2D.whiteTexture;
                spriteImg.color = _sharedGestureAtlas != null ? Color.white : new Color(0.20f, 0.28f, 0.40f, 0.35f);

                var lbl = LuminaUiHelper.AddUiText(tileGo.transform, "Label", "", 24,
                    LuminaUiHelper.Hex(0xF1F5F9), TextAnchor.MiddleCenter,
                    new Vector2(0.04f, 0.02f), new Vector2(0.96f, 0.24f), Vector2.zero, Vector2.zero, FontStyle.Bold);

                tileGo.SetActive(false);
                _gestureStripTiles.Add(new GestureStripTileVisual
                {
                    RootGo = tileGo,
                    Rect = trt,
                    Group = tileGo.GetComponent<CanvasGroup>(),
                    CardBg = cardBg,
                    SpriteImg = spriteImg,
                    Label = lbl
                });
            }

            _gestureHintCollider = _gestureStripGo.AddComponent<BoxCollider>();
            _gestureHintCollider.size = new Vector3(stripW * 0.98f, stripH, 0.03f);
            _gestureStripGo.SetActive(false);
        }

        private void RefreshLiveGestureStrip(StageDockState st)
        {
            if (_gestureStripGo == null) return;

            const float pxW = 1280f;
            const float pxH = 210f;
            const float stripW = 1.052f;
            const float stripH = 0.172f;

            // Rebuild tile list, geometry & standby highlight ONLY when state/filter key changes (0 per-frame GC!)
            string key = $"{(st.Standby ? 1 : 0)}|{(st.CanSwapActor ? 1 : 0)}|" +
                         $"{(st.Interactions?.AllowSnap ?? true)}|{(st.Interactions?.AllowIgnite ?? true)}|{(st.Interactions?.AllowActorSwap ?? true)}|" +
                         $"{(st.Interactions?.AllowTelekinesis ?? true)}|{(st.Interactions?.AllowXrayLens ?? true)}|{(st.Interactions?.AllowPalmMode ?? true)}|" +
                         $"{(st.Interactions?.AllowWaveRipple ?? true)}|{(st.Interactions?.AllowPropGrab ?? true)}";
            if (key != _lastGestureStripKey)
            {
                _lastGestureStripKey = key;
                _cachedStripItems = GestureGuideAtlas.BuildDockStripItems(st.Interactions, st.CanSwapActor, st.Standby);
                int count = _cachedStripItems.Count;
                LiveGestureStripItemCount = count;
                if (count > 0)
                {
                    GestureGuideAtlas.ComputeDockStripTileMetrics(
                        count, pxW, pxH,
                        out float trayX, out float trayW, out float startX,
                        out float tileW, out float tileH, out float gap, out float padY);

                    if (_gestureStripBgRt != null)
                    {
                        _gestureStripBgRt.anchorMin = new Vector2(trayX / pxW, 0f);
                        _gestureStripBgRt.anchorMax = new Vector2((trayX + trayW) / pxW, 1f);
                        _gestureStripBgRt.offsetMin = Vector2.zero;
                        _gestureStripBgRt.offsetMax = Vector2.zero;
                    }
                    if (_gestureHintCollider != null)
                    {
                        _gestureHintCollider.size = new Vector3(stripW * (trayW / pxW), stripH, 0.03f);
                    }

                    float spriteSize = Mathf.Min(tileW - 14f, tileH - 36f);
                    for (int i = 0; i < _gestureStripTiles.Count; i++)
                    {
                        var tile = _gestureStripTiles[i];
                        bool active = i < count;
                        if (tile.RootGo.activeSelf != active) tile.RootGo.SetActive(active);
                        if (!active) continue;

                        var spec = _cachedStripItems[i];
                        tile.Spec = spec;
                        float xPx = startX + i * (tileW + gap);
                        tile.Rect.anchoredPosition = new Vector2(xPx, pxH - padY);
                        tile.Rect.sizeDelta = new Vector2(tileW, tileH);

                        if (tile.SpriteImg != null)
                        {
                            tile.SpriteImg.rectTransform.sizeDelta = new Vector2(spriteSize, spriteSize);
                        }

                        bool highlight = st.Standby && spec.StandbyReady;
                        bool dimmed = st.Standby && !spec.StandbyReady;
                        if (tile.CardBg != null)
                            tile.CardBg.texture = highlight ? _stripCardHighlightTex : _stripCardNormalTex;
                        if (tile.Group != null)
                            tile.Group.alpha = dimmed ? 0.52f : 1.0f;
                        if (tile.Label != null)
                        {
                            tile.Label.text = spec.Label;
                            tile.Label.color = highlight ? LuminaUiHelper.Hex(0xFEF3C7) : LuminaUiHelper.Hex(0xF1F5F9);
                        }
                    }
                }
            }

            bool showStrip = _cachedStripItems.Count > 0;
            LiveGestureStripVisible = showStrip;
            if (_gestureStripGo.activeSelf != showStrip) _gestureStripGo.SetActive(showStrip);
            if (!showStrip) return;

            // Update GPU sprite UV rects every frame (0 allocations, 14 FPS normal / 7 FPS reduced motion)
            if (_sharedGestureAtlas != null)
            {
                double nowSec = Time.unscaledTimeAsDouble;
                for (int i = 0; i < _cachedStripItems.Count && i < _gestureStripTiles.Count; i++)
                {
                    var tile = _gestureStripTiles[i];
                    if (tile.SpriteImg == null) continue;
                    int frame = GestureGuideAtlas.ComputeFrameIndex(nowSec, tile.Spec.PhaseOffset, st.ReducedMotion);
                    if (i == 0) LiveGestureStripFrameIndex = frame;
                    AtlasUvRect uv = GestureGuideAtlas.ComputeCellUvRect(tile.Spec.Row, frame);
                    tile.SpriteImg.uvRect = new Rect(uv.X, uv.Y, uv.Width, uv.Height);
                }
            }
        }

        private GameObject BuildRow(string name, int rowIndex, float yMeters, DockCellSpec[] spec,
            Texture2D focusPillTex, Texture2D knobTex)
        {
            float totalW = DockErgonomicsSpec.SumRowWidth(spec);
            const int pxH = 138;
            int pxW = Mathf.RoundToInt(totalW * 1400f);

            // Exact aspect-matched frosted glass capsule (pxW x 138) so semicircular end-caps are 1:1 circles (r=69px)
            Texture2D glassPillTex = LuminaUiHelper.CreateRoundedPillTexture(
                pxW, pxH,
                LuminaUiHelper.Hex(0xFFFFFF, 0.91f),
                LuminaUiHelper.Hex(0xC2D3E0, 0.80f),
                LuminaUiHelper.Hex(0xFFFFFF, 0.86f), 0.49f);
            _ownedTextures.Add(glassPillTex);

            var rowGo = new GameObject(name);
            rowGo.transform.SetParent(_dockRoot.transform, false);
            rowGo.transform.localPosition = new Vector3(0f, yMeters, 0f);

            var canvasGo = new GameObject("Canvas", typeof(RectTransform), typeof(Canvas));
            canvasGo.transform.SetParent(rowGo.transform, false);
            var canvas = canvasGo.GetComponent<Canvas>();
            canvas.renderMode = RenderMode.WorldSpace;
            var crt = canvasGo.GetComponent<RectTransform>();
            crt.sizeDelta = new Vector2(pxW, pxH);
            crt.localScale = Vector3.one * (totalW / pxW);

            LuminaUiHelper.AddUiRawImage(canvasGo.transform, "GlassBg", glassPillTex, Color.white,
                Vector2.zero, Vector2.one, Vector2.zero, Vector2.zero);

            Color inkPrimary = LuminaUiHelper.Hex(0x172E41);
            Color inkExit = LuminaUiHelper.Hex(0x603B46);

            float left = -totalW * 0.5f;
            for (int i = 0; i < spec.Length; i++)
            {
                string id = spec[i].Id;
                float w = spec[i].WidthMeters;
                float u0 = (left + totalW * 0.5f) / totalW;
                float u1 = (left + w + totalW * 0.5f) / totalW;

                RawImage focusBg = null;
                if (id != "title")
                {
                    // Inset focus capsule strictly inside outer r=69px pill with clear anti-crosstalk visual separation
                    float innerGapPx = rowIndex == 0 ? 8f : 11f;
                    float padL = (i == 0 ? 14f : innerGapPx) / pxW;
                    float padR = (i == spec.Length - 1 ? 14f : innerGapPx) / pxW;
                    focusBg = LuminaUiHelper.AddUiRawImage(canvasGo.transform, $"Focus_{id}", focusPillTex,
                        new Color(1f, 1f, 1f, 0f),
                        new Vector2(u0 + padL, 14f / pxH), new Vector2(u1 - padR, 1f - 14f / pxH),
                        Vector2.zero, Vector2.zero);
                }

                Color tint = id == "exit" ? inkExit : inkPrimary;
                Text lbl = null;
                RawImage iconImg = null;

                if (id == "play" || id == "mute" || id == "more" || id == "exit")
                {
                    float cx = (u0 + u1) * 0.5f;
                    float halfU = (pxH * 0.52f) / (2f * pxW);
                    Texture2D initTex = id == "play" ? _texPause : id == "mute" ? _texSoundOn : id == "more" ? _texMore : _texClose;
                    iconImg = LuminaUiHelper.AddUiRawImage(canvasGo.transform, $"Icon_{id}", initTex, tint,
                        new Vector2(cx - halfU, 0.24f), new Vector2(cx + halfU, 0.76f),
                        Vector2.zero, Vector2.zero);
                }
                else if (id == "seek")
                {
                    // Exact dock-renderer.js seek track (y=0.61, sleek dark-slate bar + crisp circular knob)
                    var trackContainer = new GameObject("SeekTrack", typeof(RectTransform));
                    trackContainer.transform.SetParent(canvasGo.transform, false);
                    var tcrt = trackContainer.GetComponent<RectTransform>();
                    tcrt.anchorMin = new Vector2(u0, 0f);
                    tcrt.anchorMax = new Vector2(u1, 1f);
                    tcrt.offsetMin = Vector2.zero;
                    tcrt.offsetMax = Vector2.zero;

                    LuminaUiHelper.AddUiRawImage(trackContainer.transform, "TrackBg", Texture2D.whiteTexture,
                        new Color(0.26f, 0.36f, 0.40f, 0.48f),
                        new Vector2(0.055f, 0.590f), new Vector2(0.945f, 0.635f), Vector2.zero, Vector2.zero);
                    var fill = LuminaUiHelper.AddUiRawImage(trackContainer.transform, "TrackFill", Texture2D.whiteTexture,
                        new Color(0.02f, 0.10f, 0.14f, 0.96f),
                        new Vector2(0.055f, 0.590f), new Vector2(0.25f, 0.635f), Vector2.zero, Vector2.zero);
                    _seekFillRt = fill.rectTransform;
                    var knob = LuminaUiHelper.AddUiRawImage(trackContainer.transform, "TrackKnob", knobTex,
                        new Color(0.02f, 0.11f, 0.15f, 1f),
                        new Vector2(0.23f, 0.545f), new Vector2(0.27f, 0.680f), Vector2.zero, Vector2.zero);
                    _seekKnobRt = knob.rectTransform;

                    lbl = LuminaUiHelper.AddUiText(canvasGo.transform, "SeekTime", "0:00 / 0:28", 27,
                        inkPrimary, TextAnchor.MiddleCenter,
                        new Vector2(u0, 0.08f), new Vector2(u1, 0.52f), Vector2.zero, Vector2.zero, FontStyle.Bold);
                }
                else
                {
                    int fontSize = rowIndex == 0 ? 30 : 32;
                    lbl = LuminaUiHelper.AddUiText(canvasGo.transform, $"Lbl_{id}", id, fontSize,
                        tint, TextAnchor.MiddleCenter,
                        new Vector2(u0 + (id == "title" ? 0.01f : 0f), 0f), new Vector2(u1, 1f),
                        Vector2.zero, Vector2.zero, FontStyle.Bold);
                }

                var hitGo = new GameObject($"DockHit_{id}");
                hitGo.transform.SetParent(rowGo.transform, false);
                hitGo.transform.localPosition = new Vector3(left + w * 0.5f, 0f, 0f);
                var col = hitGo.AddComponent<BoxCollider>();
                float hitW = DockErgonomicsSpec.ComputeEffectiveColliderWidth(w, rowIndex);
                float hitH = DockErgonomicsSpec.ComputeEffectiveColliderHeight(id);
                col.size = new Vector3(hitW, hitH, 0.045f);

                var entry = new DockCell
                {
                    Id = id,
                    Row = rowIndex,
                    Width = w,
                    Collider = col,
                    FocusBg = focusBg,
                    IconImg = iconImg,
                    Label = lbl
                };
                _cells.Add(entry);
                if (id == "seek") _seekCell = entry;

                left += w;
            }
            return rowGo;
        }

        private enum IconKind { Play, Pause, SoundOn, SoundOff, More, Close }

        /// <summary>Crisp 96x96 SDF vector icons matching ar/xr/premiere/dock-renderer.js icon().</summary>
        private static Texture2D BuildVectorIconTex(IconKind kind)
        {
            const int S = 96;
            var tex = new Texture2D(S, S, TextureFormat.RGBA32, false)
            {
                wrapMode = TextureWrapMode.Clamp,
                filterMode = FilterMode.Bilinear
            };
            var px = new Color32[S * S];

            float DistSeg(Vector2 p, Vector2 a, Vector2 b)
            {
                Vector2 pa = p - a, ba = b - a;
                float h = Mathf.Clamp01(Vector2.Dot(pa, ba) / Mathf.Max(1e-6f, Vector2.Dot(ba, ba)));
                return (pa - ba * h).magnitude;
            }
            float DistBox(Vector2 p, Vector2 c, Vector2 b)
            {
                Vector2 q = new Vector2(Mathf.Abs(p.x - c.x), Mathf.Abs(p.y - c.y)) - b;
                return new Vector2(Mathf.Max(q.x, 0f), Mathf.Max(q.y, 0f)).magnitude + Mathf.Min(Mathf.Max(q.x, q.y), 0f);
            }
            float DistTri(Vector2 p, Vector2 a, Vector2 b, Vector2 c)
            {
                Vector2 e0 = b - a, e1 = c - b, e2 = a - c;
                Vector2 v0 = p - a, v1 = p - b, v2 = p - c;
                Vector2 pq0 = v0 - e0 * Mathf.Clamp01(Vector2.Dot(v0, e0) / Vector2.Dot(e0, e0));
                Vector2 pq1 = v1 - e1 * Mathf.Clamp01(Vector2.Dot(v1, e1) / Vector2.Dot(e1, e1));
                Vector2 pq2 = v2 - e2 * Mathf.Clamp01(Vector2.Dot(v2, e2) / Vector2.Dot(e2, e2));
                float s = Mathf.Sign(e0.x * e2.y - e0.y * e2.x);
                float d = Mathf.Min(Mathf.Min(Vector2.Dot(pq0, pq0), Vector2.Dot(pq1, pq1)), Vector2.Dot(pq2, pq2));
                float inside = Mathf.Min(Mathf.Min(s * (v0.x * e0.y - v0.y * e0.x), s * (v1.x * e1.y - v1.y * e1.x)), s * (v2.x * e2.y - v2.y * e2.x));
                return -Mathf.Sqrt(d) * Mathf.Sign(inside);
            }

            // Coordinate space matches dock-renderer.js (-32..+32 units)
            for (int y = 0; y < S; y++)
            {
                float py = ((y + 0.5f) / S - 0.5f) * 64f;
                for (int x = 0; x < S; x++)
                {
                    float pxCoord = ((x + 0.5f) / S - 0.5f) * 64f;
                    var p = new Vector2(pxCoord, py);
                    float d = 99f;

                    switch (kind)
                    {
                        case IconKind.Pause:
                            d = Mathf.Min(DistBox(p, new Vector2(-9.5f, 0f), new Vector2(4.5f, 15.5f)) - 1.2f,
                                          DistBox(p, new Vector2(9.5f, 0f), new Vector2(4.5f, 15.5f)) - 1.2f);
                            break;
                        case IconKind.Play:
                            d = DistTri(p, new Vector2(-11f, -17f), new Vector2(17f, 0f), new Vector2(-11f, 17f)) - 1.6f;
                            break;
                        case IconKind.SoundOn:
                        case IconKind.SoundOff:
                            float body = DistBox(p, new Vector2(-18.5f, 0f), new Vector2(4.5f, 6.2f));
                            float cone = DistTri(p, new Vector2(-15f, -6.2f), new Vector2(-3f, -16f), new Vector2(-3f, 16f));
                            float cone2 = DistTri(p, new Vector2(-15f, -6.2f), new Vector2(-3f, 16f), new Vector2(-15f, 6.2f));
                            d = Mathf.Min(body, Mathf.Min(cone, cone2));
                            if (kind == IconKind.SoundOff)
                            {
                                float x1 = DistSeg(p, new Vector2(6f, -7f), new Vector2(20f, 7f)) - 2.2f;
                                float x2 = DistSeg(p, new Vector2(20f, -7f), new Vector2(6f, 7f)) - 2.2f;
                                d = Mathf.Min(d, Mathf.Min(x1, x2));
                            }
                            else
                            {
                                float ang = Mathf.Atan2(p.y, p.x);
                                float rad = p.magnitude;
                                if (Mathf.Abs(ang) < 0.78f && p.x > 0f)
                                {
                                    d = Mathf.Min(d, Mathf.Abs(rad - 12f) - 2.1f);
                                    d = Mathf.Min(d, Mathf.Abs(rad - 21f) - 2.1f);
                                }
                            }
                            break;
                        case IconKind.More:
                            d = Mathf.Min((p - new Vector2(-15f, 0f)).magnitude - 4.2f,
                                Mathf.Min((p - new Vector2(0f, 0f)).magnitude - 4.2f,
                                          (p - new Vector2(15f, 0f)).magnitude - 4.2f));
                            break;
                        case IconKind.Close:
                            d = Mathf.Min(DistSeg(p, new Vector2(-12f, -12f), new Vector2(12f, 12f)) - 2.2f,
                                          DistSeg(p, new Vector2(12f, -12f), new Vector2(-12f, 12f)) - 2.2f);
                            break;
                    }

                    float a = 1f - Mathf.Clamp01((d + 0.55f) / 1.10f);
                    px[y * S + x] = new Color32(255, 255, 255, (byte)Mathf.RoundToInt(a * 255f));
                }
            }
            tex.SetPixels32(px);
            tex.Apply(false, true);
            return tex;
        }

        private float RaycastDockDistance(Ray ray)
        {
            float best = 4.0f;
            bool hitAny = false;
            for (int i = 0; i < _cells.Count; i++)
            {
                var cell = _cells[i];
                if (cell.Row > 0 && !Expanded) continue;
                if (cell.Id == "title") continue;
                if (cell.Collider != null && cell.Collider.Raycast(ray, out RaycastHit hit, best))
                {
                    best = hit.distance;
                    hitAny = true;
                }
            }
            if (_gestureHintCollider != null && _gestureHintCollider.Raycast(ray, out RaycastHit hintHit, best))
            {
                best = hintHit.distance;
                hitAny = true;
            }
            return hitAny ? best : -1f;
        }

        private static string FormatTime(double sec)
        {
            int total = Mathf.Max(0, Mathf.FloorToInt((float)sec));
            return $"{total / 60}:{total % 60:D2}";
        }
    }
}

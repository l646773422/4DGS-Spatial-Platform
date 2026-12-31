using Lumina.Cinema;
using Lumina.Core;
using UnityEngine;
using UnityEngine.UI;
using UnityEngine.XR;

namespace Lumina.Playback
{
    /// <summary>
    /// Programmatic world-space Debug HUD visible on both PICO/OpenXR headsets and PC Desktop
    /// when explicitly enabled by the user (defaults to OFF on fresh install; toggled in Cinema Lobby,
    /// Stage Dock "More" menu, PC F3/H shortcut, or automation API).
    /// Executes at order +200 so it always follows this frame's finalized camera pose smoothly without jitter.
    /// </summary>
    [DefaultExecutionOrder(200)]
    public sealed class WorldSpaceHud : MonoBehaviour
    {
        public bool debugHudEnabled = DebugHudConfig.DefaultVisible;
        public bool showInCurrentMode = false;
        public float xrDistanceMeters = 1.65f;
        public float desktopDistanceMeters = 1.48f;

        public bool IsPanelActive => _canvas != null && _canvas.gameObject.activeInHierarchy;
        public string CurrentText => _text != null ? _text.text : "";

        private Canvas _canvas;
        private Text _text;
        private Transform _camTransform;
        private Texture2D _bgTex;
        private readonly UiFollowSmoothSolver _followSolver = new UiFollowSmoothSolver();
        private bool _wasShown;

        private void Awake()
        {
            BuildCanvas();
        }

        private void OnDestroy()
        {
            if (_bgTex != null)
            {
                Destroy(_bgTex);
                _bgTex = null;
            }
        }

        private void BuildCanvas()
        {
            var root = new GameObject("XrWorldHudCanvas");
            root.transform.SetParent(transform, false);
            _canvas = root.AddComponent<Canvas>();
            _canvas.renderMode = RenderMode.WorldSpace;
            _canvas.sortingOrder = 45;

            var rt = _canvas.GetComponent<RectTransform>();
            rt.sizeDelta = new Vector2(760f, 260f);
            rt.localScale = Vector3.one * 0.0011f;

            _bgTex = OpeningCeremonyController.CreateHairlineGlassCard(
                512, 192,
                new Color(0.03f, 0.055f, 0.105f, 0.86f),
                new Color(0.02f, 0.035f, 0.070f, 0.90f),
                LuminaUiHelper.Hex(0xF4D6A1, 0.55f), 20f, 2.2f);

            var bgGo = new GameObject("Background");
            bgGo.transform.SetParent(root.transform, false);
            var img = bgGo.AddComponent<RawImage>();
            img.texture = _bgTex;
            img.color = Color.white;
            var bgRt = bgGo.GetComponent<RectTransform>();
            bgRt.anchorMin = Vector2.zero;
            bgRt.anchorMax = Vector2.one;
            bgRt.offsetMin = Vector2.zero;
            bgRt.offsetMax = Vector2.zero;

            _text = LuminaUiHelper.AddUiText(
                bgGo.transform,
                "TelemetryText",
                "",
                21,
                new Color(0.94f, 0.97f, 1f, 1f),
                TextAnchor.UpperLeft,
                Vector2.zero,
                Vector2.one,
                new Vector2(22f, 16f),
                new Vector2(-22f, -16f),
                FontStyle.Normal);
            _text.lineSpacing = 1.18f;
            _text.horizontalOverflow = HorizontalWrapMode.Wrap;
            _text.verticalOverflow = VerticalWrapMode.Overflow;

            root.SetActive(false);
        }

        public void SetText(string content)
        {
            if (_text != null) _text.text = content ?? "";
        }

        public void SetVisibility(bool enabled, bool inTheatre)
        {
            debugHudEnabled = enabled;
            showInCurrentMode = inTheatre;
            bool show = debugHudEnabled && showInCurrentMode;
            if (_canvas != null && _canvas.gameObject.activeSelf != show)
            {
                _canvas.gameObject.SetActive(show);
                if (!show)
                {
                    _wasShown = false;
                    _followSolver.Reset();
                }
            }
        }

        private void LateUpdate()
        {
            if (_canvas == null) return;
            bool show = debugHudEnabled && showInCurrentMode;
            if (_canvas.gameObject.activeSelf != show)
            {
                _canvas.gameObject.SetActive(show);
                if (!show)
                {
                    _wasShown = false;
                    _followSolver.Reset();
                }
            }
            if (!show) return;

            if (_camTransform == null && Camera.main != null)
                _camTransform = Camera.main.transform;
            if (_camTransform == null) return;

            bool isXr = XRSettings.isDeviceActive;
            var rt = _canvas.GetComponent<RectTransform>();
            float desiredScale = isXr ? 0.00130f : 0.00096f;
            if (Mathf.Abs(rt.localScale.x - desiredScale) > 1e-5f)
                rt.localScale = Vector3.one * desiredScale;

            Vector3 offset;
            Vector3 upHint;
            float stiffness;
            if (isXr)
            {
                Vector3 fwd = Vector3.ProjectOnPlane(_camTransform.forward, Vector3.up);
                if (fwd.sqrMagnitude < 1e-4f) fwd = Vector3.forward;
                fwd.Normalize();
                Vector3 right = Vector3.Cross(Vector3.up, fwd).normalized;
                offset = fwd * xrDistanceMeters - right * 0.56f + Vector3.up * 0.28f;
                upHint = Vector3.up;
                stiffness = UiFollowSmoothSolver.DefaultVrStiffness;
            }
            else
            {
                offset = _camTransform.forward * desktopDistanceMeters
                         - _camTransform.right * 0.52f
                         + _camTransform.up * 0.30f;
                upHint = _camTransform.up;
                stiffness = UiFollowSmoothSolver.DefaultDesktopStiffness;
            }

            float dist = offset.magnitude;
            Vector3 dir = offset / Mathf.Max(1e-4f, dist);
            if (!_wasShown)
            {
                _followSolver.Reset();
                _wasShown = true;
            }

            UiFollowPose pose = _followSolver.Step(
                new Float3(_camTransform.position.x, _camTransform.position.y, _camTransform.position.z),
                new Float3(dir.x, dir.y, dir.z),
                dist,
                new Float3(upHint.x, upHint.y, upHint.z),
                Time.unscaledDeltaTime,
                stiffness,
                reducedMotion: false);

            _canvas.transform.position = new Vector3(pose.Position.X, pose.Position.Y, pose.Position.Z);
            _canvas.transform.rotation = Quaternion.LookRotation(
                new Vector3(pose.Forward.X, pose.Forward.Y, pose.Forward.Z),
                new Vector3(pose.Up.X, pose.Up.Y, pose.Up.Z));
        }
    }
}

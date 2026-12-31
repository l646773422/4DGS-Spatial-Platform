using UnityEngine;
using UnityEngine.UI;
using UnityEngine.XR;

namespace Lumina.Playback
{
    /// <summary>
    /// Programmatic world-space HUD visible inside PICO/OpenXR headsets where OnGUI() does not render.
    /// Floats cleanly to the upper-left of the viewer's comfortable gaze band.
    /// Executes at order +200 so it always follows this frame's finalized camera pose without jitter.
    /// </summary>
    [DefaultExecutionOrder(200)]
    public sealed class WorldSpaceHud : MonoBehaviour
    {
        public bool visibleInXr = true;
        public float distanceMeters = 1.65f;

        private Canvas _canvas;
        private Text _text;
        private Transform _camTransform;

        private void Awake()
        {
            BuildCanvas();
        }

        private void BuildCanvas()
        {
            var root = new GameObject("XrWorldHudCanvas");
            root.transform.SetParent(transform, false);
            _canvas = root.AddComponent<Canvas>();
            _canvas.renderMode = RenderMode.WorldSpace;

            var rt = _canvas.GetComponent<RectTransform>();
            rt.sizeDelta = new Vector2(540f, 220f);
            rt.localScale = Vector3.one * 0.0014f;

            var bgGo = new GameObject("Background");
            bgGo.transform.SetParent(root.transform, false);
            var img = bgGo.AddComponent<Image>();
            img.color = new Color(0.03f, 0.05f, 0.09f, 0.78f);
            var bgRt = bgGo.GetComponent<RectTransform>();
            bgRt.anchorMin = Vector2.zero;
            bgRt.anchorMax = Vector2.one;
            bgRt.offsetMin = Vector2.zero;
            bgRt.offsetMax = Vector2.zero;

            var txtGo = new GameObject("TelemetryText");
            txtGo.transform.SetParent(bgGo.transform, false);
            _text = txtGo.AddComponent<Text>();
            _text.font = Resources.GetBuiltinResource<Font>("LegacyRuntime.ttf");
            _text.fontSize = 22;
            _text.color = new Color(0.92f, 0.96f, 1f, 1f);
            _text.alignment = TextAnchor.UpperLeft;
            _text.horizontalOverflow = HorizontalWrapMode.Wrap;
            _text.verticalOverflow = VerticalWrapMode.Overflow;
            var txtRt = txtGo.GetComponent<RectTransform>();
            txtRt.anchorMin = Vector2.zero;
            txtRt.anchorMax = Vector2.one;
            txtRt.offsetMin = new Vector2(18f, 14f);
            txtRt.offsetMax = new Vector2(-18f, -14f);

            root.SetActive(false);
        }

        public void SetText(string content)
        {
            if (_text != null) _text.text = content;
        }

        private void LateUpdate()
        {
            if (_canvas == null) return;
            bool show = XRSettings.isDeviceActive && visibleInXr;
            if (_canvas.gameObject.activeSelf != show)
                _canvas.gameObject.SetActive(show);
            if (!show) return;

            if (_camTransform == null && Camera.main != null)
                _camTransform = Camera.main.transform;
            if (_camTransform == null) return;

            Vector3 fwd = Vector3.ProjectOnPlane(_camTransform.forward, Vector3.up);
            if (fwd.sqrMagnitude < 1e-4f) fwd = Vector3.forward;
            fwd.Normalize();
            Vector3 right = Vector3.Cross(Vector3.up, fwd).normalized;

            Vector3 targetPos = _camTransform.position + fwd * distanceMeters - right * 0.55f + Vector3.up * 0.25f;
            float dt = Mathf.Clamp(Time.unscaledDeltaTime, 0f, 0.05f);
            float alpha = 1f - Mathf.Exp(-6f * dt);
            _canvas.transform.position = Vector3.Lerp(_canvas.transform.position, targetPos, alpha);
            _canvas.transform.rotation = Quaternion.LookRotation(_canvas.transform.position - _camTransform.position, Vector3.up);
        }
    }
}

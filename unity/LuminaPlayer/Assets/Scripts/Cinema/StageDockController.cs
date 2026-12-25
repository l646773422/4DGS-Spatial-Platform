using System;
using System.Collections.Generic;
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
    }

    /// <summary>
    /// 1:1 Unity 6 port of ar/xr/premiere/dock.js + dock-renderer.js (StagePillV2):
    /// 2-row frosted glass world-space control pill (Row 0: title/play/seek/mute/reality/more/exit;
    /// Row 1 expanded: replay/venue/recenter/palm/lens/comfort/sandbox).
    /// In VR: gaze-down activation (>18.7 deg open, >8 deg hold) anchored 1.1m ahead, tilted 32 deg up.
    /// On Desktop: cleanly anchored in front-lower camera space, clickable with Left-click.
    /// </summary>
    public sealed class StageDockController : MonoBehaviour
    {
        public bool Expanded { get; private set; }
        public bool IsVisible { get; private set; }
        public bool PointerOverDock { get; private set; }

        public event Action OnPlayPause;
        public event Action<float> OnSeek;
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

        private sealed class DockCell
        {
            public string Id;
            public int Row;
            public float Width;
            public BoxCollider Collider;
            public RawImage FocusBg;
            public Text Label;
        }

        private GameObject _dockRoot;
        private GameObject _row0Go;
        private GameObject _row1Go;
        private RectTransform _seekFillRt;
        private RectTransform _seekKnobRt;
        private readonly List<DockCell> _cells = new List<DockCell>();
        private readonly List<Texture2D> _ownedTextures = new List<Texture2D>();

        private bool _xrGazeOpen;
        private bool _xrAnchored;
        private Vector3 _xrAnchorEye;
        private string _hoveredId;

        private static readonly (string Id, float Width)[] Row0Spec =
        {
            ("title",   0.206f),
            ("play",    0.112f),
            ("seek",    0.265f),
            ("mute",    0.112f),
            ("reality", 0.133f),
            ("more",    0.112f),
            ("exit",    0.112f)
        };

        private static readonly (string Id, float Width)[] Row1Spec =
        {
            ("replay",   0.126f),
            ("venue",    0.126f),
            ("recenter", 0.126f),
            ("palm",     0.126f),
            ("lens",     0.126f),
            ("comfort",  0.126f),
            ("sandbox",  0.146f)
        };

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

        public void SetExpanded(bool expanded)
        {
            Expanded = expanded;
            if (_row1Go != null) _row1Go.SetActive(Expanded);
        }

        public void ResetAnchor()
        {
            _xrAnchored = false;
            _xrGazeOpen = false;
            SetExpanded(false);
        }

        public void UpdateDock(bool activeInTheatre, XrInputAdapter input, StageDockState state)
        {
            if (!activeInTheatre || Camera.main == null)
            {
                IsVisible = false;
                PointerOverDock = false;
                if (_dockRoot != null && _dockRoot.activeSelf) _dockRoot.SetActive(false);
                return;
            }

            Transform camT = Camera.main.transform;
            if (XRSettings.isDeviceActive)
            {
                // Web Premiere gaze-down hysteresis: look down > 18.7 deg (-forward.y > 0.32) to open, hold > 0.14
                float downDot = -camT.forward.y;
                if (state.Standby) _xrGazeOpen = true;
                else if (!_xrGazeOpen && downDot > 0.32f) _xrGazeOpen = true;
                else if (_xrGazeOpen && downDot < 0.14f && !Expanded) _xrGazeOpen = false;

                IsVisible = _xrGazeOpen;
                if (!IsVisible)
                {
                    _xrAnchored = false;
                    PointerOverDock = false;
                    if (_dockRoot != null && _dockRoot.activeSelf) _dockRoot.SetActive(false);
                    return;
                }

                bool movedFar = _xrAnchored && Vector3.Distance(camT.position, _xrAnchorEye) > 0.55f && !Expanded && string.IsNullOrEmpty(_hoveredId);
                if (!_xrAnchored || movedFar)
                {
                    _xrAnchored = true;
                    _xrAnchorEye = camT.position;
                    Vector3 flatFwd = new Vector3(camT.forward.x, 0f, camT.forward.z);
                    if (flatFwd.sqrMagnitude < 1e-4f) flatFwd = Vector3.forward;
                    flatFwd.Normalize();

                    // Anchor 1.1m forward and slightly down (~32 deg), facing viewer
                    Vector3 towardDock = (flatFwd * 0.8480481f - Vector3.up * 0.5299193f).normalized;
                    _dockRoot.transform.position = camT.position + towardDock * 1.1f;
                    _dockRoot.transform.rotation = Quaternion.LookRotation(towardDock, Vector3.up);
                    _dockRoot.transform.localScale = Vector3.one;
                }
            }
            else
            {
                // Desktop: sleek floating glass pill docked cleanly at bottom-center of viewport
                IsVisible = true;
                float dist = 1.32f;
                Vector3 pos = camT.position + camT.forward * dist - camT.up * 0.49f;
                _dockRoot.transform.position = pos;
                _dockRoot.transform.rotation = Quaternion.LookRotation((pos - camT.position).normalized, camT.up);
                _dockRoot.transform.localScale = Vector3.one * 0.68f;
            }

            if (!_dockRoot.activeSelf) _dockRoot.SetActive(true);
            if (_row1Go != null && _row1Go.activeSelf != Expanded) _row1Go.SetActive(Expanded);

            // Raycast against dock cells
            _hoveredId = null;
            float seekFraction = 0f;
            bool hasRay = TryGetPointerRay(input, out Ray ray);
            bool clicked = XRSettings.isDeviceActive ? input.RightTriggerPressed : input.DesktopLeftClickPressed;

            if (hasRay)
            {
                float bestDist = 4.0f;
                for (int i = 0; i < _cells.Count; i++)
                {
                    var cell = _cells[i];
                    if (cell.Row == 1 && !Expanded) continue;
                    if (cell.Id == "title") continue;
                    if (cell.Collider != null && cell.Collider.Raycast(ray, out RaycastHit hit, bestDist))
                    {
                        bestDist = hit.distance;
                        _hoveredId = cell.Id;
                        if (cell.Id == "seek")
                        {
                            Vector3 localHit = cell.Collider.transform.InverseTransformPoint(hit.point);
                            float raw = (localHit.x / cell.Width) + 0.5f;
                            seekFraction = Mathf.Clamp01((raw - 0.055f) / 0.89f);
                        }
                    }
                }
            }

            PointerOverDock = !string.IsNullOrEmpty(_hoveredId);
            RefreshVisuals(state);

            if (clicked && !string.IsNullOrEmpty(_hoveredId))
            {
                DispatchAction(_hoveredId, seekFraction);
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
                case "palm":     OnTogglePalm?.Invoke(); break;
                case "lens":     OnToggleLens?.Invoke(); break;
                case "comfort":  OnToggleComfort?.Invoke(); break;
                case "sandbox":  OnToggleSandbox?.Invoke(); break;
            }
        }

        private void RefreshVisuals(StageDockState st)
        {
            float progress = st.DurationSec > 0.05 ? Mathf.Clamp01((float)(st.TimeSec / st.DurationSec)) : 0f;
            if (_seekFillRt != null)
            {
                _seekFillRt.anchorMax = new Vector2(0.06f + 0.88f * progress, 0.72f);
            }
            if (_seekKnobRt != null)
            {
                float x = 0.06f + 0.88f * progress;
                _seekKnobRt.anchorMin = new Vector2(x - 0.025f, 0.56f);
                _seekKnobRt.anchorMax = new Vector2(x + 0.025f, 0.80f);
            }

            string timeStr = $"{FormatTime(st.TimeSec)} / {(st.Continuous ? "∞" : FormatTime(st.DurationSec))}";
            for (int i = 0; i < _cells.Count; i++)
            {
                var c = _cells[i];
                bool focused = c.Id == _hoveredId;
                switch (c.Id)
                {
                    case "title":    c.Label.text = string.IsNullOrWhiteSpace(st.Title) ? "LUMINA" : st.Title; break;
                    case "play":     c.Label.text = st.Ended ? "再演" : (st.Playing ? "❚❚" : "▶"); break;
                    case "seek":     c.Label.text = timeStr; break;
                    case "mute":     c.Label.text = st.Muted ? "开声" : "静音"; break;
                    case "reality":  c.Label.text = st.InVr ? "VR" : "MR"; break;
                    case "more":     c.Label.text = Expanded ? "收起" : "更多"; break;
                    case "exit":     c.Label.text = "影院"; break;
                    case "replay":   c.Label.text = st.Skippable ? "跳过序章" : "重播"; break;
                    case "venue":    c.Label.text = "下一场"; break;
                    case "recenter": c.Label.text = "归位"; break;
                    case "palm":     c.Label.text = st.Palm ? "归台" : "掌上"; break;
                    case "lens":     c.Label.text = st.Lens ? "收镜" : "透视镜"; break;
                    case "comfort":  c.Label.text = st.ReducedMotion ? "标准" : "低运动"; break;
                    case "sandbox":  c.Label.text = st.SandboxProps ? "收回莲灯" : "流金莲灯"; break;
                }

                if (c.FocusBg != null)
                {
                    if (focused) c.FocusBg.color = new Color(1f, 1f, 1f, 0.92f);
                    else if (c.Id == "play") c.FocusBg.color = new Color(1f, 1f, 1f, 0.55f);
                    else if ((c.Id == "palm" && st.Palm) || (c.Id == "lens" && st.Lens) || (c.Id == "sandbox" && st.SandboxProps))
                        c.FocusBg.color = LuminaUiHelper.Hex(0xF4D6A1, 0.72f);
                    else c.FocusBg.color = new Color(1f, 1f, 1f, 0f);
                }
            }
        }

        private void BuildDockVisuals()
        {
            _dockRoot = new GameObject("StagePillV2Dock");
            _dockRoot.transform.SetParent(transform, false);

            Texture2D glassPillTex = LuminaUiHelper.CreateRoundedPillTexture(
                512, 96,
                LuminaUiHelper.Hex(0xFFFFFF, 0.92f),
                LuminaUiHelper.Hex(0xC2D3E0, 0.84f),
                LuminaUiHelper.Hex(0xFFFFFF, 0.95f), 0.48f);
            _ownedTextures.Add(glassPillTex);

            Texture2D focusPillTex = LuminaUiHelper.CreateRoundedPillTexture(
                128, 80, Color.white, Color.white, Color.white, 0.46f);
            _ownedTextures.Add(focusPillTex);

            _row0Go = BuildRow("Row0", 0, 0f, Row0Spec, glassPillTex, focusPillTex);
            _row1Go = BuildRow("Row1", 1, 0.122f, Row1Spec, glassPillTex, focusPillTex);
            _row1Go.SetActive(false);
            _dockRoot.SetActive(false);
        }

        private GameObject BuildRow(string name, int rowIndex, float yMeters, (string Id, float Width)[] spec,
            Texture2D glassPillTex, Texture2D focusPillTex)
        {
            float totalW = 0f;
            for (int i = 0; i < spec.Length; i++) totalW += spec[i].Width;
            const float rowH = 0.098f;
            const int pxH = 138;
            int pxW = Mathf.RoundToInt(totalW * 1400f);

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

            float left = -totalW * 0.5f;
            for (int i = 0; i < spec.Length; i++)
            {
                string id = spec[i].Id;
                float w = spec[i].Width;
                float u0 = (left + totalW * 0.5f) / totalW;
                float u1 = (left + w + totalW * 0.5f) / totalW;

                RawImage focusBg = null;
                if (id != "title")
                {
                    focusBg = LuminaUiHelper.AddUiRawImage(canvasGo.transform, $"Focus_{id}", focusPillTex,
                        new Color(1f, 1f, 1f, 0f),
                        new Vector2(u0 + 0.006f, 0.10f), new Vector2(u1 - 0.006f, 0.90f),
                        Vector2.zero, Vector2.zero);
                }

                Color textColor = id == "exit" ? LuminaUiHelper.Hex(0x603B46) : LuminaUiHelper.Hex(0x172E41);
                Text lbl;
                if (id == "seek")
                {
                    // Progress track + active fill + knob
                    var trackContainer = new GameObject("SeekTrack", typeof(RectTransform));
                    trackContainer.transform.SetParent(canvasGo.transform, false);
                    var tcrt = trackContainer.GetComponent<RectTransform>();
                    tcrt.anchorMin = new Vector2(u0, 0f);
                    tcrt.anchorMax = new Vector2(u1, 1f);
                    tcrt.offsetMin = Vector2.zero;
                    tcrt.offsetMax = Vector2.zero;

                    LuminaUiHelper.AddUiRawImage(trackContainer.transform, "TrackBg", Texture2D.whiteTexture,
                        LuminaUiHelper.Hex(0x425C66, 0.45f),
                        new Vector2(0.06f, 0.64f), new Vector2(0.94f, 0.72f), Vector2.zero, Vector2.zero);
                    var fill = LuminaUiHelper.AddUiRawImage(trackContainer.transform, "TrackFill", Texture2D.whiteTexture,
                        LuminaUiHelper.Hex(0x0B4B69, 0.95f),
                        new Vector2(0.06f, 0.64f), new Vector2(0.25f, 0.72f), Vector2.zero, Vector2.zero);
                    _seekFillRt = fill.rectTransform;
                    var knob = LuminaUiHelper.AddUiRawImage(trackContainer.transform, "TrackKnob", focusPillTex,
                        LuminaUiHelper.Hex(0x0B3C54, 1f),
                        new Vector2(0.22f, 0.56f), new Vector2(0.27f, 0.80f), Vector2.zero, Vector2.zero);
                    _seekKnobRt = knob.rectTransform;

                    lbl = LuminaUiHelper.AddUiText(canvasGo.transform, "SeekTime", "0:00 / 0:28", 24,
                        textColor, TextAnchor.MiddleCenter,
                        new Vector2(u0, 0.08f), new Vector2(u1, 0.54f), Vector2.zero, Vector2.zero, FontStyle.Bold);
                }
                else
                {
                    int fSize = id == "play" ? 36 : 30;
                    lbl = LuminaUiHelper.AddUiText(canvasGo.transform, $"Lbl_{id}", id, fSize,
                        textColor, TextAnchor.MiddleCenter,
                        new Vector2(u0, 0f), new Vector2(u1, 1f), Vector2.zero, Vector2.zero, FontStyle.Bold);
                }

                var hitGo = new GameObject($"DockHit_{id}");
                hitGo.transform.SetParent(rowGo.transform, false);
                hitGo.transform.localPosition = new Vector3(left + w * 0.5f, 0f, 0f);
                var col = hitGo.AddComponent<BoxCollider>();
                col.size = new Vector3(w * 0.96f, rowH, 0.03f);

                _cells.Add(new DockCell
                {
                    Id = id,
                    Row = rowIndex,
                    Width = w,
                    Collider = col,
                    FocusBg = focusBg,
                    Label = lbl
                });

                left += w;
            }
            return rowGo;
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

        private static string FormatTime(double sec)
        {
            int total = Mathf.Max(0, Mathf.FloorToInt((float)sec));
            return $"{total / 60}:{total % 60:D2}";
        }
    }
}

using System;
using System.Collections.Generic;
using Lumina.Core;
using Lumina.Playback;
using UnityEngine;
using UnityEngine.UI;
using UnityEngine.XR;

namespace Lumina.Cinema
{
    /// <summary>
    /// Real-time 3D World-Space Graphics & Comfort Settings Panel matching InteractionGuideOverlay's
    /// frosted obsidian + fine gold hairline border aesthetic:
    /// - 3 one-click presets: 流畅 (Low) / 均衡 (Balanced) / 高清 (High) + 恢复默认 + 完成
    /// - Fine-grained real-time controls:
    ///     1. 渲染缩放 (65% / 75% / 85% / 100%)
    ///     2. 抗锯齿 MSAA (关闭 / 2x / 4x)
    ///     3. PICO 注视点渲染 FFR (低 / 中 / 高; explicitly labeled VR-only on Desktop)
    ///     4. 视觉与舒适开关 (水面倒影 / 脚底融合 / 舞台氛围 / 低运动舒适)
    /// - Supports ambidextrous Left & Right OpenXR controller rays, bare-hand pinch, and PC mouse clicks.
    /// - Zero per-frame texture allocations; releases all Texture2D resources cleanly on OnDestroy.
    /// Executes at order +200 so smooth modal anchoring always reads this frame's finalized camera pose.
    /// </summary>
    [DefaultExecutionOrder(200)]
    public sealed class QualitySettingsPanel : MonoBehaviour
    {
        public bool IsOpen { get; private set; }
        public bool PointerOverPanel { get; private set; }
        public string HoveredButtonId { get; private set; }

        public event Action<QualityPresetId> OnPresetSelected;
        public event Action<GraphicsQualitySettings> OnSettingsChanged;
        public event Action OnResetDefaults;
        public event Action<bool> OnLegacyRayToggled;

        private sealed class ButtonEntry
        {
            public string Id;
            public BoxCollider Collider;
            public RawImage Bg;
            public Text Label;
        }

        private bool _legacyRayEnabled = GazePointerConfig.DefaultLegacyRayEnabled;

        private GameObject _root;
        private readonly List<ButtonEntry> _buttons = new List<ButtonEntry>(24);
        private readonly List<Texture2D> _ownedTextures = new List<Texture2D>();

        private Texture2D _panelBgTex;
        private Texture2D _rowTrackTex;
        private Texture2D _pillNormalTex;
        private Texture2D _pillActiveTex;
        private Texture2D _pillHoverTex;
        private Texture2D _closeNormalTex;
        private Texture2D _closeHoverTex;

        private Text _statusSubtitle;
        private Text _ffrHintLabel;
        private GraphicsQualitySettings _current = GraphicsQualityConfig.Default;
        private readonly UiFollowSmoothSolver _panelFollow = new UiFollowSmoothSolver();

        private void Awake()
        {
            BuildPanel();
        }

        private void OnDestroy()
        {
            for (int i = 0; i < _ownedTextures.Count; i++)
            {
                if (_ownedTextures[i] != null) Destroy(_ownedTextures[i]);
            }
            _ownedTextures.Clear();
        }

        public void SyncSettings(GraphicsQualitySettings settings)
        {
            _current = GraphicsQualityConfig.Normalize(settings);
            RefreshVisuals();
        }

        public void SyncLegacyRayEnabled(bool enabled)
        {
            _legacyRayEnabled = enabled;
            RefreshVisuals();
        }

        public bool TryGetTargetWorldPoint(string buttonId, out Vector3 worldPoint)
        {
            worldPoint = Vector3.zero;
            if (!IsOpen || string.IsNullOrEmpty(buttonId)) return false;
            string norm = buttonId.StartsWith("quality:", StringComparison.OrdinalIgnoreCase)
                ? buttonId.Substring("quality:".Length)
                : buttonId;
            for (int i = 0; i < _buttons.Count; i++)
            {
                var btn = _buttons[i];
                if (btn.Collider != null && string.Equals(btn.Id, norm, StringComparison.OrdinalIgnoreCase))
                {
                    worldPoint = btn.Collider.bounds.center;
                    return true;
                }
            }
            return false;
        }

        public void SetOpen(bool open)
        {
            IsOpen = open;
            if (_root != null) _root.SetActive(open);
            if (!open)
            {
                PointerOverPanel = false;
                HoveredButtonId = null;
                _panelFollow.Reset();
            }
            else
            {
                _panelFollow.Reset();
                AnchorInFrontOfViewer(snap: true);
                RefreshVisuals();
            }
        }

        public void Toggle() => SetOpen(!IsOpen);

        public void UpdatePanel(XrInputAdapter input)
        {
            PointerOverPanel = false;
            if (!IsOpen || _root == null) return;

            string hitId = null;
            Vector3 hitPointWS = Vector3.zero;
            float best = 10f;
            bool clicked = false;
            if (input != null && input.TryResolveUiPointer(RaycastPanelDistance, out Ray ray, out bool ptrClicked, out _))
            {
                for (int i = 0; i < _buttons.Count; i++)
                {
                    var btn = _buttons[i];
                    if (btn.Collider != null && btn.Collider.Raycast(ray, out RaycastHit hit, best))
                    {
                        best = hit.distance;
                        hitId = btn.Id;
                        hitPointWS = hit.point;
                    }
                }
                clicked = ptrClicked;
            }

            PointerOverPanel = !string.IsNullOrEmpty(hitId);
            if (PointerOverPanel)
            {
                input?.ReportInteractiveHover("quality:" + hitId, hitPointWS, best);
            }
            if (hitId != HoveredButtonId)
            {
                HoveredButtonId = hitId;
                RefreshVisuals();
            }

            // Smooth spatial micro-scale highlight for hovered buttons (zero-ray gaze clarity)
            float dt = Mathf.Clamp(Time.unscaledDeltaTime, 0.001f, 0.1f);
            float scaleEase = 1f - Mathf.Exp(-dt * 18f);
            for (int i = 0; i < _buttons.Count; i++)
            {
                var btn = _buttons[i];
                if (btn.Bg == null) continue;
                float targetScale = btn.Id == HoveredButtonId ? 1.045f : 1.0f;
                Vector3 cur = btn.Bg.rectTransform.localScale;
                float next = Mathf.Lerp(cur.x, targetScale, scaleEase);
                btn.Bg.rectTransform.localScale = new Vector3(next, next, 1f);
                if (btn.Label != null)
                    btn.Label.rectTransform.localScale = new Vector3(next, next, 1f);
            }

            if (clicked && !string.IsNullOrEmpty(hitId))
            {
                HandleButtonClick(hitId);
            }
        }

        private float RaycastPanelDistance(Ray ray)
        {
            float best = 10f;
            bool hitAny = false;
            for (int i = 0; i < _buttons.Count; i++)
            {
                var btn = _buttons[i];
                if (btn.Collider != null && btn.Collider.Raycast(ray, out RaycastHit hit, best))
                {
                    best = hit.distance;
                    hitAny = true;
                }
            }
            return hitAny ? best : -1f;
        }

        private void HandleButtonClick(string id)
        {
            if (id == "close")
            {
                SetOpen(false);
                return;
            }
            if (id == "reset")
            {
                OnResetDefaults?.Invoke();
                return;
            }
            if (id == "preset:low")
            {
                OnPresetSelected?.Invoke(QualityPresetId.Low);
                return;
            }
            if (id == "preset:balanced")
            {
                OnPresetSelected?.Invoke(QualityPresetId.Balanced);
                return;
            }
            if (id == "preset:high")
            {
                OnPresetSelected?.Invoke(QualityPresetId.High);
                return;
            }
            if (id == "debug:legacy_ray")
            {
                _legacyRayEnabled = !_legacyRayEnabled;
                RefreshVisuals();
                OnLegacyRayToggled?.Invoke(_legacyRayEnabled);
                return;
            }

            var next = _current;
            switch (id)
            {
                case "scale:75": next.RenderScale = 0.75f; break;
                case "scale:85": next.RenderScale = 0.85f; break;
                case "scale:100": next.RenderScale = 1.00f; break;
                case "scale:110": next.RenderScale = 1.10f; break;
                case "msaa:1": next.MsaaSamples = 1; break;
                case "msaa:2": next.MsaaSamples = 2; break;
                case "msaa:4": next.MsaaSamples = 4; break;
                case "ffr:low": next.Foveation = FoveationTier.Low; break;
                case "ffr:medium": next.Foveation = FoveationTier.Medium; break;
                case "ffr:high": next.Foveation = FoveationTier.High; break;
                case "fusion:off": next.FusionMode = ActorFusionMode.Off; break;
                case "fusion:phase1": next.FusionMode = ActorFusionMode.Phase1; break;
                case "fusion:phase2": next.FusionMode = ActorFusionMode.Phase1And2; break;
                case "shadow:realistic": next.DynamicShadow = DynamicShadowMode.Realistic; next.ActorFusion = true; break;
                case "shadow:eco": next.DynamicShadow = DynamicShadowMode.Eco; next.ActorFusion = true; break;
                case "shadow:off": next.DynamicShadow = DynamicShadowMode.Off; break;
                case "fx:shadow_cycle":
                    next.DynamicShadow = next.DynamicShadow switch
                    {
                        DynamicShadowMode.Realistic => DynamicShadowMode.Eco,
                        DynamicShadowMode.Eco => DynamicShadowMode.Off,
                        _ => DynamicShadowMode.Realistic
                    };
                    if (next.DynamicShadow != DynamicShadowMode.Off && !next.ActorFusion)
                        next.FusionMode = ActorFusionMode.Phase1And2;
                    break;
                case "fx:water": next.WaterReflection = !next.WaterReflection; break;
                case "fx:fusion": next.FusionMode = GraphicsQualityConfig.CycleFusionMode(next.FusionMode); break;
                case "fx:atmo": next.StageAtmosphere = !next.StageAtmosphere; break;
                case "fx:comfort": next.ReducedMotion = !next.ReducedMotion; break;
                default: return;
            }
            OnSettingsChanged?.Invoke(GraphicsQualityConfig.Normalize(next));
        }

        private void LateUpdate()
        {
            if (IsOpen && _root != null && _root.activeSelf && !XRSettings.isDeviceActive)
            {
                AnchorInFrontOfViewer(snap: false);
            }
        }

        private void AnchorInFrontOfViewer(bool snap = false)
        {
            if (_root == null) return;
            if (Camera.main != null)
            {
                Transform cam = Camera.main.transform;
                Vector3 fwd = new Vector3(cam.forward.x, 0f, cam.forward.z);
                if (fwd.sqrMagnitude < 1e-4f) fwd = Vector3.forward;
                fwd.Normalize();
                float dist = XRSettings.isDeviceActive ? 1.52f : 1.72f;
                Vector3 targetPos = cam.position + fwd * dist;
                targetPos.y = Mathf.Clamp(cam.position.y - 0.02f, 0.95f, 1.80f);
                Vector3 offset = targetPos - cam.position;
                float len = offset.magnitude;
                Vector3 dir = offset / Mathf.Max(1e-4f, len);
                var camPos = new Float3(cam.position.x, cam.position.y, cam.position.z);
                var tDir = new Float3(dir.x, dir.y, dir.z);
                UiFollowPose pose = snap
                    ? _panelFollow.Snap(camPos, tDir, len, new Float3(0f, 1f, 0f))
                    : _panelFollow.Step(camPos, tDir, len, new Float3(0f, 1f, 0f), Time.unscaledDeltaTime, 12f);
                _root.transform.position = new Vector3(pose.Position.X, pose.Position.Y, pose.Position.Z);
                Vector3 flatDir = new Vector3(pose.Forward.X, 0f, pose.Forward.Z);
                if (flatDir.sqrMagnitude < 1e-4f) flatDir = fwd;
                _root.transform.rotation = Quaternion.LookRotation(flatDir.normalized, Vector3.up);
            }
            else
            {
                _root.transform.position = new Vector3(0f, 1.48f, -2.5f);
                _root.transform.rotation = Quaternion.identity;
            }
        }

        private void RefreshVisuals()
        {
            QualityPresetId activePreset = GraphicsQualityConfig.MatchPreset(_current);
            bool isVr = XRSettings.isDeviceActive;

            if (_statusSubtitle != null)
            {
                string msaaStr = _current.MsaaSamples <= 1 ? "关闭" : $"{_current.MsaaSamples}×";
                string ffrStr = GraphicsQualityConfig.GetFoveationDisplayName(_current.Foveation);
                string fusionStr = GraphicsQualityConfig.GetFusionModeDisplayName(_current.FusionMode);
                string shadowStr = _current.ActorFusion
                    ? GraphicsQualityConfig.GetDynamicShadowDisplayName(_current.DynamicShadow)
                    : "已关 (0ms)";
                string presetName = GraphicsQualityConfig.GetPresetDisplayName(activePreset);
                _statusSubtitle.text =
                    $"当前档位：{presetName} · 缩放 {Mathf.RoundToInt(_current.RenderScale * 100f)}% · MSAA {msaaStr} · 融合 {fusionStr} · 阴影 {shadowStr} · FFR {ffrStr}" +
                    (isVr ? " (VR)" : " (桌面)");
            }

            if (_ffrHintLabel != null)
            {
                _ffrHintLabel.text = isVr
                    ? "PICO 注视点渲染（低=外圈更清晰 · 高=极限流畅）"
                    : "仅 VR 头显生效（桌面端自动保存偏好）";
            }

            for (int i = 0; i < _buttons.Count; i++)
            {
                var btn = _buttons[i];
                bool hover = btn.Id == HoveredButtonId;
                bool active = IsButtonActive(btn.Id, activePreset);

                if (btn.Id == "close" || btn.Id == "reset")
                {
                    if (btn.Bg != null) btn.Bg.texture = hover ? _closeHoverTex : _closeNormalTex;
                    if (btn.Label != null) btn.Label.color = hover ? LuminaUiHelper.Hex(0x16120C) : LuminaUiHelper.Hex(0xFFF6DF);
                    continue;
                }

                if (btn.Bg != null)
                {
                    btn.Bg.texture = active ? _pillActiveTex : (hover ? _pillHoverTex : _pillNormalTex);
                }
                if (btn.Label != null)
                {
                    btn.Label.color = active
                        ? LuminaUiHelper.Hex(0x18130B)
                        : (hover ? LuminaUiHelper.Hex(0xFFF6DE) : LuminaUiHelper.Hex(0xD8E2F2));
                }

                if (btn.Id == "fx:shadow_cycle" && btn.Label != null)
                {
                    btn.Label.text = !_current.ActorFusion || _current.DynamicShadow == DynamicShadowMode.Off
                        ? "动态影 · 关"
                        : (_current.DynamicShadow == DynamicShadowMode.Eco ? "动态影 · Eco" : "动态影 · 真实");
                }
                else if (btn.Id == "fx:water" && btn.Label != null)
                    btn.Label.text = _current.WaterReflection ? "水面倒影 · 开" : "水面倒影 · 关";
                else if (btn.Id == "fx:fusion" && btn.Label != null)
                    btn.Label.text = GraphicsQualityConfig.GetFusionModeDockLabel(_current.FusionMode);
                else if (btn.Id == "fx:atmo" && btn.Label != null)
                    btn.Label.text = _current.StageAtmosphere ? "舞台氛围 · 开" : "舞台氛围 · 关";
                else if (btn.Id == "fx:comfort" && btn.Label != null)
                    btn.Label.text = _current.ReducedMotion ? "低运动 · 开" : "低运动 · 关";
                else if (btn.Id == "debug:legacy_ray" && btn.Label != null)
                    btn.Label.text = GazePointerConfig.FormatLegacyRayToggleLabel(_legacyRayEnabled);
            }
        }

        private bool IsButtonActive(string id, QualityPresetId activePreset)
        {
            switch (id)
            {
                case "preset:low": return activePreset == QualityPresetId.Low;
                case "preset:balanced": return activePreset == QualityPresetId.Balanced;
                case "preset:high": return activePreset == QualityPresetId.High;
                case "scale:75": return Mathf.Abs(_current.RenderScale - 0.75f) < 0.01f;
                case "scale:85": return Mathf.Abs(_current.RenderScale - 0.85f) < 0.01f;
                case "scale:100": return Mathf.Abs(_current.RenderScale - 1.00f) < 0.01f;
                case "scale:110": return Mathf.Abs(_current.RenderScale - 1.10f) < 0.01f;
                case "msaa:1": return _current.MsaaSamples <= 1;
                case "msaa:2": return _current.MsaaSamples == 2;
                case "msaa:4": return _current.MsaaSamples >= 4;
                case "ffr:low": return _current.Foveation == FoveationTier.Low;
                case "ffr:medium": return _current.Foveation == FoveationTier.Medium;
                case "ffr:high": return _current.Foveation == FoveationTier.High;
                case "fusion:off": return _current.FusionMode == ActorFusionMode.Off;
                case "fusion:phase1": return _current.FusionMode == ActorFusionMode.Phase1;
                case "fusion:phase2": return _current.FusionMode == ActorFusionMode.Phase1And2;
                case "shadow:realistic": return _current.ActorFusion && _current.DynamicShadow == DynamicShadowMode.Realistic;
                case "shadow:eco": return _current.ActorFusion && _current.DynamicShadow == DynamicShadowMode.Eco;
                case "shadow:off": return !_current.ActorFusion || _current.DynamicShadow == DynamicShadowMode.Off;
                case "fx:shadow_cycle": return _current.ActorFusion && _current.DynamicShadow != DynamicShadowMode.Off;
                case "fx:water": return _current.WaterReflection;
                case "fx:fusion": return _current.ActorFusion;
                case "fx:atmo": return _current.StageAtmosphere;
                case "fx:comfort": return _current.ReducedMotion;
                case "debug:legacy_ray": return _legacyRayEnabled;
                default: return false;
            }
        }

        private void BuildPanel()
        {
            const float widthM = 1.62f;
            const float heightM = 1.32f;
            const int pxW = 1620;
            const int pxH = 1320;

            _panelBgTex = OpeningCeremonyController.CreateHairlineGlassCard(
                512, 340,
                LuminaUiHelper.Hex(0x0B1220, 0.96f),
                LuminaUiHelper.Hex(0x060A14, 0.98f),
                LuminaUiHelper.Hex(0xE8C88A, 0.84f), 26f, 2.6f);
            _rowTrackTex = OpeningCeremonyController.CreateHairlineGlassCard(
                512, 96,
                LuminaUiHelper.Hex(0x111A2C, 0.84f),
                LuminaUiHelper.Hex(0x090E1A, 0.90f),
                LuminaUiHelper.Hex(0xE8C88A, 0.34f), 20f, 1.8f);
            _pillNormalTex = LuminaUiHelper.CreateRoundedPillTexture(
                280, 76,
                LuminaUiHelper.Hex(0x172338, 0.90f),
                LuminaUiHelper.Hex(0x0E1626, 0.94f),
                LuminaUiHelper.Hex(0xC9B48B, 0.44f), 0.38f);
            _pillActiveTex = LuminaUiHelper.CreateRoundedPillTexture(
                280, 76,
                LuminaUiHelper.Hex(0xF8DDA3, 0.98f),
                LuminaUiHelper.Hex(0xE2BC73, 0.98f),
                LuminaUiHelper.Hex(0xFFF6DE, 0.98f), 0.38f);
            _pillHoverTex = LuminaUiHelper.CreateRoundedPillTexture(
                280, 76,
                LuminaUiHelper.Hex(0x283A5A, 0.96f),
                LuminaUiHelper.Hex(0x1B2942, 0.96f),
                LuminaUiHelper.Hex(0xF4D6A1, 0.86f), 0.38f);
            _closeNormalTex = LuminaUiHelper.CreateRoundedPillTexture(
                256, 76,
                LuminaUiHelper.Hex(0x241E14, 0.95f),
                LuminaUiHelper.Hex(0x14100B, 0.97f),
                LuminaUiHelper.Hex(0xF4D6A1, 0.86f), 0.44f);
            _closeHoverTex = LuminaUiHelper.CreateRoundedPillTexture(
                256, 76,
                LuminaUiHelper.Hex(0xFFE7B3, 0.99f),
                LuminaUiHelper.Hex(0xE8C37A, 0.99f),
                LuminaUiHelper.Hex(0xFFFDF5, 0.99f), 0.44f);

            _ownedTextures.Add(_panelBgTex);
            _ownedTextures.Add(_rowTrackTex);
            _ownedTextures.Add(_pillNormalTex);
            _ownedTextures.Add(_pillActiveTex);
            _ownedTextures.Add(_pillHoverTex);
            _ownedTextures.Add(_closeNormalTex);
            _ownedTextures.Add(_closeHoverTex);

            _root = new GameObject("QualitySettingsPanel");
            _root.transform.SetParent(transform, false);

            var canvasGo = new GameObject("Canvas", typeof(RectTransform), typeof(Canvas));
            canvasGo.transform.SetParent(_root.transform, false);
            var canvas = canvasGo.GetComponent<Canvas>();
            canvas.renderMode = RenderMode.WorldSpace;
            canvas.sortingOrder = 55;
            var crt = canvasGo.GetComponent<RectTransform>();
            crt.sizeDelta = new Vector2(pxW, pxH);
            crt.localScale = Vector3.one * (widthM / pxW);

            LuminaUiHelper.AddUiRawImage(canvasGo.transform, "Bg", _panelBgTex, Color.white,
                Vector2.zero, Vector2.one, Vector2.zero, Vector2.zero);

            // Header title & live summary subtitle
            LuminaUiHelper.AddUiText(canvasGo.transform, "Title",
                "画 质 与 舒 适 设 置   ·   Q U A L I T Y", 38,
                LuminaUiHelper.Hex(0xFFF3D2), TextAnchor.MiddleLeft,
                new Vector2(0.036f, 0.916f), new Vector2(0.56f, 0.968f), Vector2.zero, Vector2.zero, FontStyle.Bold);

            _statusSubtitle = LuminaUiHelper.AddUiText(canvasGo.transform, "Subtitle",
                "当前档位：均衡 · 缩放 100% · MSAA 4× · 阴影 真实动态影 · FFR 低", 21,
                LuminaUiHelper.Hex(0xB8C8DF), TextAnchor.MiddleLeft,
                new Vector2(0.036f, 0.866f), new Vector2(0.964f, 0.910f), Vector2.zero, Vector2.zero);

            // Top-right action buttons: Reset Default + Done/Close
            AddButton(canvasGo.transform, widthM, heightM, "reset", "恢复默认", 0.695f, 0.916f, 0.822f, 0.968f, 25);
            AddButton(canvasGo.transform, widthM, heightM, "close", "完成", 0.836f, 0.916f, 0.964f, 0.968f, 27);

            // Row 0: 3 One-Click Presets
            BuildRowHeader(canvasGo.transform, "一键画质预设", "快速在流畅、均衡与高清之间切换", 0.750f, 0.848f, out _);
            AddOptionRow(canvasGo.transform, widthM, heightM, 0.750f, 0.848f, new[]
            {
                ("preset:low", "流畅 · 性能优先"),
                ("preset:balanced", "均衡 · 默认推荐"),
                ("preset:high", "高清 · 极致画质")
            }, 25);

            // Row 1: Render Scale
            BuildRowHeader(canvasGo.transform, "渲染分辨率缩放", "实时调节渲染倍率（桌面 / VR 双端生效）", 0.630f, 0.728f, out _);
            AddOptionRow(canvasGo.transform, widthM, heightM, 0.630f, 0.728f, new[]
            {
                ("scale:75", "75%"),
                ("scale:85", "85%"),
                ("scale:100", "100%"),
                ("scale:110", "110%")
            }, 26);

            // Row 2: MSAA
            BuildRowHeader(canvasGo.transform, "抗锯齿 MSAA", "硬件多重采样边缘平滑", 0.510f, 0.608f, out _);
            AddOptionRow(canvasGo.transform, widthM, heightM, 0.510f, 0.608f, new[]
            {
                ("msaa:1", "关闭"),
                ("msaa:2", "2× MSAA"),
                ("msaa:4", "4× MSAA")
            }, 26);

            // Row 3: PICO FFR
            BuildRowHeader(canvasGo.transform, "PICO 注视点 FFR", "仅 VR 头显生效（桌面端自动保存偏好）", 0.390f, 0.488f, out _ffrHintLabel);
            AddOptionRow(canvasGo.transform, widthM, heightM, 0.390f, 0.488f, new[]
            {
                ("ffr:low", "低 · 边缘清晰"),
                ("ffr:medium", "中 · 均衡推荐"),
                ("ffr:high", "高 · 强力降载")
            }, 25);

            // Row 4: 3-tier Actor Fusion Mode (Wave 6B: Off 0ms / Phase 1 Basic Shadow+Bounce / Phase 1+2 Full SH9+Rim+SoftShadow)
            BuildRowHeader(canvasGo.transform, "人物融合模式", "三档切换 · 关闭 0ms · 基础光影 · 9-SH 重打光+逆光轮廓", 0.270f, 0.368f, out _);
            AddOptionRow(canvasGo.transform, widthM, heightM, 0.270f, 0.368f, new[]
            {
                ("fusion:off", "关闭 (0ms)"),
                ("fusion:phase1", "基础光影 (P1)"),
                ("fusion:phase2", "全景融合 (P1+2)")
            }, 25);

            // Row 5: Dynamic Shadow fine-tune & Visual FX / Comfort switches
            BuildRowHeader(canvasGo.transform, "阴影与视觉特效", "动态阴影细调 · 水面倒影 · 舞台氛围 · 低运动", 0.150f, 0.248f, out _);
            AddOptionRow(canvasGo.transform, widthM, heightM, 0.150f, 0.248f, new[]
            {
                ("fx:shadow_cycle", "动态影 · 真实"),
                ("fx:water", "水面倒影 · 关"),
                ("fx:atmo", "舞台氛围 · 开"),
                ("fx:comfort", "低运动 · 关")
            }, 23);

            // Row 6 (Bottom Debug Fallback): Legacy Ray Debug Toggle (default OFF, persisted in PlayerPrefs)
            BuildRowHeader(canvasGo.transform, "传统射线（调试）", "默认零射线眼动交互 · 仅调试/展会兜底开启柔和细线", 0.030f, 0.128f, out _);
            AddOptionRow(canvasGo.transform, widthM, heightM, 0.030f, 0.128f, new[]
            {
                ("debug:legacy_ray", GazePointerConfig.FormatLegacyRayToggleLabel(_legacyRayEnabled))
            }, 25);

            RefreshVisuals();
            _root.SetActive(false);
        }

        private void BuildRowHeader(Transform canvasTransform, string title, string hint, float yMin, float yMax, out Text hintText)
        {
            LuminaUiHelper.AddUiRawImage(canvasTransform, $"RowBg_{title}", _rowTrackTex, Color.white,
                new Vector2(0.032f, yMin), new Vector2(0.968f, yMax), Vector2.zero, Vector2.zero);

            LuminaUiHelper.AddUiText(canvasTransform, $"RowTitle_{title}", title, 28,
                LuminaUiHelper.Hex(0xF6E4BE), TextAnchor.MiddleLeft,
                new Vector2(0.050f, yMin + (yMax - yMin) * 0.44f), new Vector2(0.34f, yMax - 0.008f),
                Vector2.zero, Vector2.zero, FontStyle.Bold);

            hintText = LuminaUiHelper.AddUiText(canvasTransform, $"RowHint_{title}", hint, 19,
                LuminaUiHelper.Hex(0x9BB0CE), TextAnchor.MiddleLeft,
                new Vector2(0.050f, yMin + 0.010f), new Vector2(0.34f, yMin + (yMax - yMin) * 0.48f),
                Vector2.zero, Vector2.zero);
        }

        private void AddOptionRow(
            Transform canvasTransform,
            float panelW,
            float panelH,
            float yMin,
            float yMax,
            (string Id, string Label)[] options,
            int fontSize)
        {
            const float xStart = 0.355f;
            const float xEnd = 0.952f;
            const float gap = 0.010f;
            int n = options.Length;
            float cellW = (xEnd - xStart - gap * (n - 1)) / n;
            float padY = (yMax - yMin) * 0.14f;

            for (int i = 0; i < n; i++)
            {
                float x0 = xStart + i * (cellW + gap);
                float x1 = x0 + cellW;
                AddButton(canvasTransform, panelW, panelH, options[i].Id, options[i].Label,
                    x0, yMin + padY, x1, yMax - padY, fontSize);
            }
        }

        private void AddButton(
            Transform canvasTransform,
            float panelW,
            float panelH,
            string id,
            string label,
            float x0,
            float y0,
            float x1,
            float y1,
            int fontSize)
        {
            var bg = LuminaUiHelper.AddUiRawImage(canvasTransform, $"BtnBg_{id}", _pillNormalTex, Color.white,
                new Vector2(x0, y0), new Vector2(x1, y1), Vector2.zero, Vector2.zero);
            var txt = LuminaUiHelper.AddUiText(canvasTransform, $"BtnLbl_{id}", label, fontSize,
                LuminaUiHelper.Hex(0xEEF3FC), TextAnchor.MiddleCenter,
                new Vector2(x0, y0), new Vector2(x1, y1), Vector2.zero, Vector2.zero, FontStyle.Bold);

            var hitGo = new GameObject($"Hit_{id}");
            hitGo.transform.SetParent(_root.transform, false);
            float cx = ((x0 + x1) * 0.5f - 0.5f) * panelW;
            float cy = ((y0 + y1) * 0.5f - 0.5f) * panelH;
            hitGo.transform.localPosition = new Vector3(cx, cy, -0.005f);
            var col = hitGo.AddComponent<BoxCollider>();
            // Invisible ergonomic hit-slop (+18% vertical, +3% horizontal) prevents gaze edge drop-off
            col.size = new Vector3((x1 - x0) * panelW * 1.03f, (y1 - y0) * panelH * 1.18f, 0.055f);

            _buttons.Add(new ButtonEntry
            {
                Id = id,
                Collider = col,
                Bg = bg,
                Label = txt
            });
        }
    }
}

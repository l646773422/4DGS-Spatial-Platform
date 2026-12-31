using System;
using System.Collections.Generic;
using System.Threading;
using System.Threading.Tasks;
using Lumina.Core;
using Lumina.Playback;
using UnityEngine;
using UnityEngine.UI;
using UnityEngine.XR;

namespace Lumina.Cinema
{
    /// <summary>
    /// 8-group animated sprite-sheet Gesture Guide Tray aligned with ar/xr/premiere/dock-guide.js
    /// + ar/xr/premiere/gesture-sprites.png (3200x1280, 8 rows x 20 frames @ 14 FPS):
    /// - Toggleable from Cinema Lobby ("交互指引"), StageDock ("指引" / gesture hint strip), F1, or automation
    /// - Zero-network offline sprite-sheet playback via LuminaAssetStore
    /// - Ambidextrous Left + Right controller ray, bare-hand pinch, and desktop mouse close interaction
    /// - Zero per-frame texture allocations; full disposal on destroy.
    /// Executes at order +200 so smooth modal anchoring always reads this frame's finalized camera pose.
    /// </summary>
    [DefaultExecutionOrder(200)]
    public sealed class InteractionGuideOverlay : MonoBehaviour
    {
        public bool IsOpen { get; private set; }
        public bool PointerOverGuide { get; private set; }
        public bool IsAtlasLoaded => _atlasTex != null;
        public Texture2D AtlasTexture => _atlasTex;
        public int VisibleCardCount => _cards.Count;
        public int LastRenderedFrameIndex { get; private set; }

        public event Action<Texture2D> OnAtlasLoaded;

        private sealed class GestureCardVisual
        {
            public GestureGuideCardSpec Spec;
            public RawImage CardBg;
            public RawImage SpriteImg;
            public Text TitleLbl;
            public Text SubLbl;
            public CanvasGroup Group;
        }

        private GameObject _root;
        private BoxCollider _closeCollider;
        private RawImage _closeBtnBg;
        private Texture2D _panelTex;
        private Texture2D _cardNormalTex;
        private Texture2D _cardHighlightTex;
        private Texture2D _btnTex;
        private Texture2D _btnHoverTex;
        private Texture2D _atlasTex;
        private bool _closeHovered;
        private bool _atlasLoadInFlight;
        private readonly UiFollowSmoothSolver _panelFollow = new UiFollowSmoothSolver();

        private readonly List<GestureCardVisual> _cards = new List<GestureCardVisual>(GestureGuideAtlas.RowCount);
        private string _lastStyleKey = "";

        private void Awake()
        {
            BuildPanel();
        }

        private void OnDestroy()
        {
            ReleaseTextures();
        }

        private void ReleaseTextures()
        {
            if (_panelTex != null) { Destroy(_panelTex); _panelTex = null; }
            if (_cardNormalTex != null) { Destroy(_cardNormalTex); _cardNormalTex = null; }
            if (_cardHighlightTex != null) { Destroy(_cardHighlightTex); _cardHighlightTex = null; }
            if (_btnTex != null) { Destroy(_btnTex); _btnTex = null; }
            if (_btnHoverTex != null) { Destroy(_btnHoverTex); _btnHoverTex = null; }
            if (_atlasTex != null) { Destroy(_atlasTex); _atlasTex = null; }
        }

        public async Task EnsureAtlasLoadedAsync(LuminaAssetStore assetStore, LuminaLanClient lanClient, CancellationToken ct)
        {
            if (_atlasTex != null || _atlasLoadInFlight || assetStore == null) return;
            _atlasLoadInFlight = true;
            try
            {
                byte[] bytes = await assetStore.ReadBytesAsync(GestureGuideAtlas.BundleRelPath, lanClient, ct);
                if (ct.IsCancellationRequested || this == null) return;
                if (bytes != null && bytes.Length > 1024)
                {
                    ApplyAtlasBytes(bytes);
                }
                else
                {
                    Debug.LogWarning($"[Lumina.Guide] gesture-sprites.png bytes unavailable ({GestureGuideAtlas.BundleRelPath}).");
                }
            }
            catch (OperationCanceledException) { }
            catch (Exception ex)
            {
                Debug.LogWarning($"[Lumina.Guide] Failed to load gesture sprite atlas: {ex.Message}");
            }
            finally
            {
                _atlasLoadInFlight = false;
            }
        }

        public bool ApplyAtlasBytes(byte[] pngBytes)
        {
            if (pngBytes == null || pngBytes.Length < 64) return false;
            var tex = new Texture2D(2, 2, TextureFormat.RGBA32, mipChain: false)
            {
                wrapMode = TextureWrapMode.Clamp,
                filterMode = FilterMode.Bilinear
            };
            if (!tex.LoadImage(pngBytes, markNonReadable: true))
            {
                Destroy(tex);
                return false;
            }

            if (_atlasTex != null) Destroy(_atlasTex);
            _atlasTex = tex;

            for (int i = 0; i < _cards.Count; i++)
            {
                var card = _cards[i];
                if (card.SpriteImg != null)
                {
                    card.SpriteImg.texture = _atlasTex;
                    card.SpriteImg.color = Color.white;
                }
            }
            UpdateSpriteFrames(Time.unscaledTimeAsDouble);
            OnAtlasLoaded?.Invoke(_atlasTex);
            Debug.Log($"[Lumina.Guide] Loaded 8-group gesture sprite atlas ({_atlasTex.width}x{_atlasTex.height})");
            return true;
        }

        public void SetOpen(bool open)
        {
            IsOpen = open;
            if (_root != null) _root.SetActive(open);
            if (!open)
            {
                PointerOverGuide = false;
                _closeHovered = false;
                _panelFollow.Reset();
                if (_closeBtnBg != null && _btnTex != null) _closeBtnBg.texture = _btnTex;
            }
            else
            {
                _panelFollow.Reset();
                AnchorInFrontOfViewer(snap: true);
                UpdateSpriteFrames(Time.unscaledTimeAsDouble);
            }
        }

        public void Toggle() => SetOpen(!IsOpen);

        public void UpdateGuide(
            XrInputAdapter input,
            ShowInteractionsConfig interactions = null,
            bool canSwapActor = true,
            bool inStandby = false)
        {
            PointerOverGuide = false;
            if (!IsOpen || _root == null) return;

            RefreshCardAvailability(interactions, canSwapActor, inStandby);
            UpdateSpriteFrames(Time.unscaledTimeAsDouble);

            bool hitClose = false;
            RaycastHit closeHit = default;
            bool clicked = false;
            if (input != null && input.TryResolveUiPointer(RaycastCloseDistance, out Ray ray, out bool ptrClicked, out _))
            {
                hitClose = _closeCollider != null && _closeCollider.Raycast(ray, out closeHit, 10f);
                clicked = ptrClicked;
            }

            PointerOverGuide = hitClose;
            if (hitClose)
            {
                input?.ReportInteractiveHover("guide:close", closeHit.point, closeHit.distance);
            }
            if (hitClose != _closeHovered)
            {
                _closeHovered = hitClose;
                if (_closeBtnBg != null) _closeBtnBg.texture = hitClose ? _btnHoverTex : _btnTex;
            }
            if (_closeBtnBg != null)
            {
                float targetScale = hitClose ? 1.045f : 1.0f;
                float next = Mathf.Lerp(_closeBtnBg.rectTransform.localScale.x, targetScale, 1f - Mathf.Exp(-Mathf.Clamp(Time.unscaledDeltaTime, 0.001f, 0.1f) * 18f));
                _closeBtnBg.rectTransform.localScale = new Vector3(next, next, 1f);
            }

            if (clicked && hitClose)
            {
                SetOpen(false);
            }
        }

        private float RaycastCloseDistance(Ray ray)
        {
            if (_closeCollider != null && _closeCollider.Raycast(ray, out RaycastHit hit, 10f))
                return hit.distance;
            return -1f;
        }

        private void RefreshCardAvailability(ShowInteractionsConfig interactions, bool canSwapActor, bool inStandby)
        {
            var specs = GestureGuideAtlas.BuildAllEightCards(interactions, canSwapActor, inStandby);
            string key = $"{(inStandby ? 1 : 0)}|{(canSwapActor ? 1 : 0)}|{(interactions?.AllowSnap ?? true)}|{(interactions?.AllowActorSwap ?? true)}|{(interactions?.AllowTelekinesis ?? true)}|{(interactions?.AllowXrayLens ?? true)}|{(interactions?.AllowPalmMode ?? true)}|{(interactions?.AllowWaveRipple ?? true)}|{(interactions?.AllowPropGrab ?? true)}|{(interactions?.AllowIgnite ?? true)}";
            if (key == _lastStyleKey) return;
            _lastStyleKey = key;

            for (int i = 0; i < _cards.Count && i < specs.Count; i++)
            {
                var card = _cards[i];
                var spec = specs[i];
                card.Spec = spec;
                bool highlight = inStandby && spec.StandbyReady && spec.Enabled;
                if (card.CardBg != null)
                    card.CardBg.texture = highlight ? _cardHighlightTex : _cardNormalTex;
                if (card.Group != null)
                    card.Group.alpha = spec.Enabled ? 1f : 0.52f;
                if (card.TitleLbl != null)
                    card.TitleLbl.color = highlight ? LuminaUiHelper.Hex(0xFEF3C7) : LuminaUiHelper.Hex(0xF8FAFC);
            }
        }

        private void UpdateSpriteFrames(double nowSec)
        {
            if (_atlasTex == null) return;
            for (int i = 0; i < _cards.Count; i++)
            {
                var card = _cards[i];
                if (card.SpriteImg == null) continue;
                int frame = GestureGuideAtlas.ComputeFrameIndex(nowSec, card.Spec.PhaseOffset);
                if (i == 0) LastRenderedFrameIndex = frame;
                AtlasUvRect uv = GestureGuideAtlas.ComputeCellUvRect(card.Spec.Row, frame);
                card.SpriteImg.uvRect = new Rect(uv.X, uv.Y, uv.Width, uv.Height);
            }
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
                float dist = XRSettings.isDeviceActive ? 1.50f : 1.72f;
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

        private void BuildPanel()
        {
            const float wMeters = 1.44f;
            const int pxW = 1440;
            const int pxH = 880;

            _panelTex = OpeningCeremonyController.CreateHairlineGlassCard(
                pxW, pxH,
                LuminaUiHelper.Hex(0x0A1421, 0.94f),
                LuminaUiHelper.Hex(0x0D1928, 0.97f),
                LuminaUiHelper.Hex(0xE2F0FF, 0.56f), 34f, 3f);
            _cardNormalTex = OpeningCeremonyController.CreateHairlineGlassCard(
                320, 290,
                LuminaUiHelper.Hex(0x132236, 0.88f),
                LuminaUiHelper.Hex(0x0D1726, 0.92f),
                LuminaUiHelper.Hex(0xE2F0FF, 0.24f), 22f, 2f);
            _cardHighlightTex = OpeningCeremonyController.CreateHairlineGlassCard(
                320, 290,
                LuminaUiHelper.Hex(0x3B2B14, 0.92f),
                LuminaUiHelper.Hex(0x231A0E, 0.95f),
                LuminaUiHelper.Hex(0xFBBF24, 0.86f), 22f, 2.5f);
            _btnTex = OpeningCeremonyController.CreateHairlineGlassCard(
                360, 82,
                LuminaUiHelper.Hex(0xF4D6A1, 0.22f),
                LuminaUiHelper.Hex(0xF4D6A1, 0.14f),
                LuminaUiHelper.Hex(0xF4D6A1, 0.82f), 38f, 2.5f);
            _btnHoverTex = OpeningCeremonyController.CreateHairlineGlassCard(
                360, 82,
                LuminaUiHelper.Hex(0xF4D6A1, 0.88f),
                LuminaUiHelper.Hex(0xE2BC76, 0.88f),
                LuminaUiHelper.Hex(0xFFF6DF, 0.96f), 38f, 2.5f);

            _root = new GameObject("InteractionGuideOverlay", typeof(RectTransform), typeof(Canvas));
            _root.transform.SetParent(transform, false);
            var canvas = _root.GetComponent<Canvas>();
            canvas.renderMode = RenderMode.WorldSpace;
            canvas.overrideSorting = true;
            canvas.sortingOrder = 55;
            var rt = _root.GetComponent<RectTransform>();
            rt.sizeDelta = new Vector2(pxW, pxH);
            rt.localScale = Vector3.one * (wMeters / pxW);

            LuminaUiHelper.AddUiRawImage(_root.transform, "Bg", _panelTex, Color.white,
                Vector2.zero, Vector2.one, Vector2.zero, Vector2.zero);

            LuminaUiHelper.AddUiText(_root.transform, "Eyebrow", "L U M I N A   ·   8 组 裸 手 动 图 指 引 托 盘", 22,
                LuminaUiHelper.Hex(0xDFC187), TextAnchor.MiddleCenter,
                new Vector2(0.05f, 0.905f), new Vector2(0.95f, 0.965f), Vector2.zero, Vector2.zero, FontStyle.Bold);
            LuminaUiHelper.AddUiText(_root.transform, "Title", "裸手手势动图与左右手柄交互指南", 40,
                LuminaUiHelper.Hex(0xFFFAF0), TextAnchor.MiddleCenter,
                new Vector2(0.05f, 0.825f), new Vector2(0.95f, 0.905f), Vector2.zero, Vector2.zero, FontStyle.Bold);

            // 4 columns x 2 rows = 8 animated gesture sprite cards
            var initialSpecs = GestureGuideAtlas.BuildAllEightCards(null, canSwapActor: true, inStandby: false);
            const int cols = 4;
            const int rows = 2;
            const float marginX = 0.036f;
            const float gapX = 0.016f;
            const float cardW = (1f - marginX * 2f - gapX * (cols - 1)) / cols;
            const float gridTop = 0.810f;
            const float gridBottom = 0.145f;
            const float gapY = 0.022f;
            const float cardH = (gridTop - gridBottom - gapY * (rows - 1)) / rows;

            _cards.Clear();
            for (int i = 0; i < initialSpecs.Count; i++)
            {
                var spec = initialSpecs[i];
                int r = i / cols;
                int c = i % cols;
                float x0 = marginX + c * (cardW + gapX);
                float x1 = x0 + cardW;
                float y1 = gridTop - r * (cardH + gapY);
                float y0 = y1 - cardH;

                var cardGo = new GameObject($"GestureCard_{spec.Key}", typeof(RectTransform), typeof(CanvasGroup));
                cardGo.transform.SetParent(_root.transform, false);
                var crt = cardGo.GetComponent<RectTransform>();
                crt.anchorMin = new Vector2(x0, y0);
                crt.anchorMax = new Vector2(x1, y1);
                crt.offsetMin = Vector2.zero;
                crt.offsetMax = Vector2.zero;

                var bg = LuminaUiHelper.AddUiRawImage(cardGo.transform, "CardBg", _cardNormalTex, Color.white,
                    Vector2.zero, Vector2.one, Vector2.zero, Vector2.zero);

                // Square sprite viewport in top 64% of card (preserves 160x160 1:1 aspect ratio)
                var spriteImg = LuminaUiHelper.AddUiRawImage(cardGo.transform, "Sprite", Texture2D.whiteTexture,
                    new Color(0.18f, 0.25f, 0.36f, 0.35f),
                    new Vector2(0.20f, 0.32f), new Vector2(0.80f, 0.94f), Vector2.zero, Vector2.zero);

                var titleLbl = LuminaUiHelper.AddUiText(cardGo.transform, "Label", spec.Label, 28,
                    LuminaUiHelper.Hex(0xF8FAFC), TextAnchor.MiddleCenter,
                    new Vector2(0.05f, 0.16f), new Vector2(0.95f, 0.31f), Vector2.zero, Vector2.zero, FontStyle.Bold);

                var subLbl = LuminaUiHelper.AddUiText(cardGo.transform, "Sub", spec.Subtitle, 18,
                    LuminaUiHelper.Hex(0xCBD5E1), TextAnchor.MiddleCenter,
                    new Vector2(0.05f, 0.03f), new Vector2(0.95f, 0.16f), Vector2.zero, Vector2.zero);

                _cards.Add(new GestureCardVisual
                {
                    Spec = spec,
                    CardBg = bg,
                    SpriteImg = spriteImg,
                    TitleLbl = titleLbl,
                    SubLbl = subLbl,
                    Group = cardGo.GetComponent<CanvasGroup>()
                });
            }

            // Bottom dismiss button + keyboard / left-right controller hint
            LuminaUiHelper.AddUiText(_root.transform, "FooterHint",
                "眼动/头瞄注视按钮 + 任意手捏合或扣扳机/A键确认 · 键盘 C 换装 · S 响指 · F1 开关指引",
                20, LuminaUiHelper.Hex(0x94A3B8), TextAnchor.MiddleLeft,
                new Vector2(0.04f, 0.035f), new Vector2(0.67f, 0.115f), Vector2.zero, Vector2.zero);

            _closeBtnBg = LuminaUiHelper.AddUiRawImage(_root.transform, "CloseBtn", _btnTex, Color.white,
                new Vector2(0.70f, 0.032f), new Vector2(0.96f, 0.118f), Vector2.zero, Vector2.zero);
            LuminaUiHelper.AddUiText(_root.transform, "CloseLbl", "关闭指引", 28,
                LuminaUiHelper.Hex(0xFFF6DF), TextAnchor.MiddleCenter,
                new Vector2(0.70f, 0.032f), new Vector2(0.96f, 0.118f), Vector2.zero, Vector2.zero, FontStyle.Bold);

            var hitGo = new GameObject("GuideCloseHit");
            hitGo.transform.SetParent(_root.transform, false);
            hitGo.transform.localPosition = new Vector3(pxW * 0.33f, -pxH * 0.425f, 0f);
            _closeCollider = hitGo.AddComponent<BoxCollider>();
            _closeCollider.size = new Vector3(pxW * 0.28f, pxH * 0.12f, 40f);

            _root.SetActive(false);
        }
    }
}

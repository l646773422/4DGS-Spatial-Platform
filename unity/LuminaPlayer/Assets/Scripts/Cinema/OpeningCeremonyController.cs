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
    /// Renders and drives the P2 Web Premiere opening ceremony & entrance choreography:
    /// - Theater blackout veil (standby / blackout-drop / prologue hush)
    /// - Interactive calligraphic Standby Plaque ("等待好戏开幕") with 0.75s vapor dissolve
    /// - Nebula Wormhole Tunnel (18s/20s/24s prologues + wormhole-arrive express)
    /// - Floating interactive Holographic Artist Folio Card (flips 180 deg on click/trigger)
    /// - Calligraphic Prologue Title overlay
    /// - Opening Jade Sign above Star Core (statue-awaken short form + optional local-media portrait)
    /// </summary>
    public sealed class OpeningCeremonyController : MonoBehaviour
    {
        public Shader wormholeShader;
        public Shader simpleColorShader;

        public event Action OnPlaqueIgnited;

        public bool CardFlipped { get; private set; }
        public bool PointerOverInteractiveOpening { get; private set; }

        private GameObject _root;
        private GameObject _blackoutVeil;
        private Material _blackoutMat;

        private GameObject _plaqueGo;
        private CanvasGroup _plaqueGroup;
        private BoxCollider _plaqueCollider;
        private Text _plaqueTitle;
        private Text _plaqueSub;
        private Text _plaqueCta;

        private GameObject _tunnelGo;
        private Material _tunnelMat;

        private GameObject _bookGo;
        private CanvasGroup _bookGroup;
        private BoxCollider _bookCollider;
        private Text _bookTitle;
        private Text _bookHint;
        private float _cardFlipAngle;

        private GameObject _titleGo;
        private CanvasGroup _titleGroup;
        private Text _prologueTitleText;
        private Text _prologueSubText;

        private GameObject _jadeSignGo;
        private CanvasGroup _jadeSignGroup;
        private Text _jadeTitleText;
        private Text _jadeArtistText;
        private RawImage _jadePortraitImg;
        private Texture2D _loadedPortraitTex;

        private readonly List<Texture2D> _ownedTextures = new List<Texture2D>();

        private static readonly int IdAlpha = Shader.PropertyToID("_Alpha");
        private static readonly int IdProgress = Shader.PropertyToID("_Progress");
        private static readonly int IdClock = Shader.PropertyToID("_Clock");
        private static readonly int IdBurst = Shader.PropertyToID("_Burst");
        private static readonly int IdHue = Shader.PropertyToID("_Hue");

        private void Awake()
        {
            if (wormholeShader == null) wormholeShader = Shader.Find("Lumina/WormholeTunnel");
            if (simpleColorShader == null) simpleColorShader = Shader.Find("Lumina/SimpleColor");
            BuildVisuals();
        }

        private void OnDestroy()
        {
            if (_blackoutMat != null) Destroy(_blackoutMat);
            if (_tunnelMat != null) Destroy(_tunnelMat);
            if (_loadedPortraitTex != null) Destroy(_loadedPortraitTex);
            for (int i = 0; i < _ownedTextures.Count; i++)
            {
                if (_ownedTextures[i] != null) Destroy(_ownedTextures[i]);
            }
            _ownedTextures.Clear();
        }

        public void ConfigureForShow(ShowBlueprintModel bp, LuminaLanClient lanClient, CancellationToken ct)
        {
            CardFlipped = false;
            _cardFlipAngle = 0f;

            string title = !string.IsNullOrWhiteSpace(bp?.Title) ? bp.Title : "星穹首映";
            string stageName = LuminaUiHelper.GetStageDisplayName(bp?.StageId);
            string entryLabel = FormatEntryModeLabel(bp?.EntryMode, bp != null && bp.OpeningEnabled, bp?.OpeningVariant);
            string artist = !string.IsNullOrWhiteSpace(bp?.ArtistName) ? bp.ArtistName : stageName;

            if (_plaqueTitle != null) _plaqueTitle.text = $"《{title}》";
            if (_plaqueSub != null) _plaqueSub.text = $"{stageName}  ·  {entryLabel}";
            if (_bookTitle != null) _bookTitle.text = $"{title}\n<size=24>{artist}</size>";
            if (_prologueTitleText != null) _prologueTitleText.text = title;
            if (_prologueSubText != null) _prologueSubText.text = string.IsNullOrWhiteSpace(bp?.OpeningSubtitle) ? stageName : bp.OpeningSubtitle;
            if (_jadeTitleText != null) _jadeTitleText.text = title;
            if (_jadeArtistText != null) _jadeArtistText.text = artist;

            if (_tunnelMat != null && bp != null)
            {
                _tunnelMat.SetColor(IdHue, new Color(bp.Gold.X, bp.Gold.Y, bp.Gold.Z, 1f));
            }

            if (_jadePortraitImg != null) _jadePortraitImg.gameObject.SetActive(false);
            if (bp != null && !string.IsNullOrEmpty(bp.ArtistPortraitImageId) && lanClient != null)
            {
                _ = LoadPortraitAsync(bp.ArtistPortraitImageId, lanClient, ct);
            }
        }

        public void HideAll()
        {
            PointerOverInteractiveOpening = false;
            if (_blackoutVeil != null) _blackoutVeil.SetActive(false);
            if (_plaqueGo != null) _plaqueGo.SetActive(false);
            if (_tunnelGo != null) _tunnelGo.SetActive(false);
            if (_bookGo != null) _bookGo.SetActive(false);
            if (_titleGo != null) _titleGo.SetActive(false);
            if (_jadeSignGo != null) _jadeSignGo.SetActive(false);
        }

        public void FlipArtistCard()
        {
            CardFlipped = !CardFlipped;
            Debug.Log($"[Lumina.Opening] Holographic Artist Card flipped -> {(CardFlipped ? "back" : "front")}");
        }

        public void UpdateOpening(OpeningFrameState st, XrInputAdapter input, float dt)
        {
            PointerOverInteractiveOpening = false;
            bool hasRay = TryGetPointerRay(input, out Ray ray);
            bool clicked = XRSettings.isDeviceActive ? input.RightTriggerPressed : input.DesktopLeftClickPressed;

            // 1. Theater Blackout Veil (follows viewer gently, rendered behind opening canvases)
            if (_blackoutVeil != null && _blackoutMat != null)
            {
                bool showVeil = st.Darkness > 0.01f && st.TunnelAlpha < 0.85f;
                if (_blackoutVeil.activeSelf != showVeil) _blackoutVeil.SetActive(showVeil);
                if (showVeil)
                {
                    if (Camera.main != null) _blackoutVeil.transform.position = Camera.main.transform.position;
                    _blackoutMat.color = new Color(0.01f, 0.014f, 0.028f, Mathf.Clamp01(st.Darkness * 0.92f));
                }
            }

            // 2. Calligraphic Standby Plaque ("等待好戏开幕")
            if (_plaqueGo != null)
            {
                bool showPlaque = st.PlaqueVisible && st.PlaqueOpacity > 0.01f;
                if (_plaqueGo.activeSelf != showPlaque) _plaqueGo.SetActive(showPlaque);
                if (showPlaque)
                {
                    // StageRhToUnityLh([0, 1.46, 1.78]) = (0, 1.46, -1.78); rises gently as it vapor-dissolves
                    float lift = st.PlaqueDissolve * 0.35f;
                    _plaqueGo.transform.localPosition = new Vector3(0f, 1.46f + lift, -1.78f);
                    float baseScale = 2.66f / 1280f;
                    _plaqueGo.transform.localScale = Vector3.one * (baseScale * (1f + st.PlaqueDissolve * 0.08f));
                    if (_plaqueGroup != null) _plaqueGroup.alpha = st.PlaqueOpacity;

                    if (st.InStandby && hasRay && _plaqueCollider != null && _plaqueCollider.Raycast(ray, out _, 8f))
                    {
                        PointerOverInteractiveOpening = true;
                        if (clicked) OnPlaqueIgnited?.Invoke();
                    }
                }
            }

            // 3. Nebula Wormhole Tunnel
            if (_tunnelGo != null && _tunnelMat != null)
            {
                bool showTunnel = st.TunnelAlpha > 0.005f || st.TunnelImpactBurst > 0.005f;
                if (_tunnelGo.activeSelf != showTunnel) _tunnelGo.SetActive(showTunnel);
                if (showTunnel)
                {
                    if (Camera.main != null)
                    {
                        _tunnelGo.transform.position = Camera.main.transform.position;
                    }
                    _tunnelMat.SetFloat(IdAlpha, st.TunnelAlpha);
                    _tunnelMat.SetFloat(IdProgress, st.TunnelProgress);
                    _tunnelMat.SetFloat(IdClock, Time.time);
                    _tunnelMat.SetFloat(IdBurst, st.TunnelImpactBurst);
                }
            }

            // 4. Floating Holographic Artist Folio Card (Book)
            if (_bookGo != null)
            {
                bool showBook = st.BookAlpha > 0.01f;
                if (_bookGo.activeSelf != showBook) _bookGo.SetActive(showBook);
                if (showBook)
                {
                    float hoverY = Mathf.Sin(Time.time * 1.4f) * 0.04f;
                    _bookGo.transform.localPosition = new Vector3(0f, 1.48f + hoverY, -2.35f);
                    float targetFlip = CardFlipped ? 180f : 0f;
                    _cardFlipAngle = Mathf.MoveTowards(_cardFlipAngle, targetFlip, dt * (180f / 0.64f));
                    _bookGo.transform.localRotation = Quaternion.Euler(0f, _cardFlipAngle + Mathf.Sin(Time.time * 0.8f) * 5f, 0f);
                    if (_bookGroup != null) _bookGroup.alpha = st.BookAlpha;
                    if (_bookHint != null)
                    {
                        _bookHint.text = st.CanTurnCard
                            ? (CardFlipped ? "已翻阅 · 点击翻回封面" : "点击或捏合 · 翻阅演出画册")
                            : "L U M I N A  ·  剧 目 画 册";
                    }
                    if (st.CanTurnCard && hasRay && _bookCollider != null && _bookCollider.Raycast(ray, out _, 8f))
                    {
                        PointerOverInteractiveOpening = true;
                        if (clicked) FlipArtistCard();
                    }
                }
            }

            // 5. Calligraphic Prologue Title Overlay
            if (_titleGo != null)
            {
                bool showTitle = st.TitleAlpha > 0.01f;
                if (_titleGo.activeSelf != showTitle) _titleGo.SetActive(showTitle);
                if (showTitle)
                {
                    _titleGo.transform.localPosition = new Vector3(0f, 1.56f, -2.05f);
                    if (_titleGroup != null) _titleGroup.alpha = st.TitleAlpha;
                }
            }

            // 6. Opening Jade Sign above Star Core (statue-awaken short form)
            if (_jadeSignGo != null)
            {
                bool showSign = st.JadeSignOpacity > 0.01f;
                if (_jadeSignGo.activeSelf != showSign) _jadeSignGo.SetActive(showSign);
                if (showSign)
                {
                    _jadeSignGo.transform.localPosition = new Vector3(0f, 1.66f, -3.10f);
                    if (Camera.main != null)
                    {
                        Vector3 toCam = _jadeSignGo.transform.position - Camera.main.transform.position;
                        if (toCam.sqrMagnitude > 1e-4f)
                            _jadeSignGo.transform.rotation = Quaternion.LookRotation(toCam.normalized, Vector3.up);
                    }
                    if (_jadeSignGroup != null) _jadeSignGroup.alpha = st.JadeSignOpacity;
                }
            }
        }

        private void BuildVisuals()
        {
            _root = new GameObject("OpeningCeremonyRoot");
            _root.transform.SetParent(transform, false);

            // 1. Theater Blackout Veil (large sphere around viewer; transparent overlay via UI/Default or SimpleColor)
            var veilShader = Shader.Find("UI/Default") ?? simpleColorShader;
            if (veilShader != null)
            {
                _blackoutVeil = GameObject.CreatePrimitive(PrimitiveType.Sphere);
                _blackoutVeil.name = "TheaterBlackoutVeil";
                Destroy(_blackoutVeil.GetComponent<Collider>());
                _blackoutVeil.transform.SetParent(_root.transform, false);
                // Negative scale turns sphere normals inward so Cull Back renders interior cleanly
                _blackoutVeil.transform.localScale = new Vector3(-6.0f, -6.0f, -6.0f);
                _blackoutMat = new Material(veilShader) { color = new Color(0.01f, 0.014f, 0.028f, 0.9f) };
                _blackoutMat.renderQueue = 2950;
                _blackoutVeil.GetComponent<Renderer>().sharedMaterial = _blackoutMat;
                _blackoutVeil.SetActive(false);
            }

            // 2. Calligraphic Standby Plaque (2.66 x 1.52 m)
            Texture2D plaqueTex = LuminaUiHelper.CreateRoundedPillTexture(
                512, 296,
                LuminaUiHelper.Hex(0x0D1528, 0.92f),
                LuminaUiHelper.Hex(0x060A16, 0.96f),
                LuminaUiHelper.Hex(0xF4D6A1, 0.72f), 0.14f);
            _ownedTextures.Add(plaqueTex);

            Texture2D ctaTex = LuminaUiHelper.CreateRoundedPillTexture(
                384, 72,
                LuminaUiHelper.Hex(0xF4D6A1, 0.24f),
                LuminaUiHelper.Hex(0xF4D6A1, 0.12f),
                LuminaUiHelper.Hex(0xF4D6A1, 0.85f), 0.46f);
            _ownedTextures.Add(ctaTex);

            _plaqueGo = CreateWorldCanvas("StandbyPlaque", 2.66f, 1.52f, 1280, 732, out _plaqueGroup);
            _plaqueGo.transform.localPosition = new Vector3(0f, 1.46f, -1.78f);
            _plaqueGo.transform.localRotation = Quaternion.Euler(1.7f, 0f, 0f);
            _plaqueCollider = _plaqueGo.AddComponent<BoxCollider>();
            _plaqueCollider.size = new Vector3(1280f, 732f, 20f);

            LuminaUiHelper.AddUiRawImage(_plaqueGo.transform, "Bg", plaqueTex, Color.white,
                Vector2.zero, Vector2.one, Vector2.zero, Vector2.zero);
            LuminaUiHelper.AddUiText(_plaqueGo.transform, "Eyebrow", "L  U  M  I  N  A    ·    等 待 好 戏 开 幕", 30,
                LuminaUiHelper.Hex(0xF4D6A1), TextAnchor.MiddleCenter,
                new Vector2(0.08f, 0.76f), new Vector2(0.92f, 0.88f), Vector2.zero, Vector2.zero, FontStyle.Bold);
            _plaqueTitle = LuminaUiHelper.AddUiText(_plaqueGo.transform, "Title", "《水月引》", 86,
                LuminaUiHelper.Hex(0xFFFAF0), TextAnchor.MiddleCenter,
                new Vector2(0.08f, 0.44f), new Vector2(0.92f, 0.74f), Vector2.zero, Vector2.zero, FontStyle.Bold);
            _plaqueSub = LuminaUiHelper.AddUiText(_plaqueGo.transform, "Sub", "天穹水亭  ·  星核苏醒入场", 32,
                LuminaUiHelper.Hex(0xC6D5EB), TextAnchor.MiddleCenter,
                new Vector2(0.08f, 0.30f), new Vector2(0.92f, 0.44f), Vector2.zero, Vector2.zero);
            LuminaUiHelper.AddUiRawImage(_plaqueGo.transform, "CtaBg", ctaTex, Color.white,
                new Vector2(0.22f, 0.10f), new Vector2(0.78f, 0.24f), Vector2.zero, Vector2.zero);
            _plaqueCta = LuminaUiHelper.AddUiText(_plaqueGo.transform, "Cta", "✦  打响指 / 按 S / 点击启幕", 36,
                LuminaUiHelper.Hex(0xFFF3D4), TextAnchor.MiddleCenter,
                new Vector2(0.22f, 0.10f), new Vector2(0.78f, 0.24f), Vector2.zero, Vector2.zero, FontStyle.Bold);
            _plaqueGo.SetActive(false);

            // 3. Nebula Wormhole Tunnel
            if (wormholeShader != null)
            {
                _tunnelGo = GameObject.CreatePrimitive(PrimitiveType.Sphere);
                _tunnelGo.name = "WormholeTunnel";
                Destroy(_tunnelGo.GetComponent<Collider>());
                _tunnelGo.transform.SetParent(_root.transform, false);
                _tunnelGo.transform.localScale = new Vector3(16f, 16f, 24f);
                _tunnelMat = new Material(wormholeShader);
                _tunnelGo.GetComponent<Renderer>().sharedMaterial = _tunnelMat;
                _tunnelGo.SetActive(false);
            }

            // 4. Floating Holographic Artist Folio Card (Book)
            Texture2D bookTex = LuminaUiHelper.CreateRoundedPillTexture(
                256, 340,
                LuminaUiHelper.Hex(0x182542, 0.92f),
                LuminaUiHelper.Hex(0x0B1222, 0.96f),
                LuminaUiHelper.Hex(0xF6D99C, 0.85f), 0.10f);
            _ownedTextures.Add(bookTex);

            _bookGo = CreateWorldCanvas("PrologueArtistCard", 0.84f, 1.12f, 512, 682, out _bookGroup);
            _bookCollider = _bookGo.AddComponent<BoxCollider>();
            _bookCollider.size = new Vector3(512f, 682f, 20f);
            LuminaUiHelper.AddUiRawImage(_bookGo.transform, "CardBg", bookTex, Color.white,
                Vector2.zero, Vector2.one, Vector2.zero, Vector2.zero);
            LuminaUiHelper.AddUiText(_bookGo.transform, "CardTop", "P R O L O G U E   F O L I O", 22,
                LuminaUiHelper.Hex(0xF4D6A1), TextAnchor.MiddleCenter,
                new Vector2(0.08f, 0.82f), new Vector2(0.92f, 0.92f), Vector2.zero, Vector2.zero, FontStyle.Bold);
            _bookTitle = LuminaUiHelper.AddUiText(_bookGo.transform, "CardTitle", "水月引", 52,
                LuminaUiHelper.Hex(0xFFFAF0), TextAnchor.MiddleCenter,
                new Vector2(0.08f, 0.34f), new Vector2(0.92f, 0.74f), Vector2.zero, Vector2.zero, FontStyle.Bold);
            _bookHint = LuminaUiHelper.AddUiText(_bookGo.transform, "CardHint", "点击或捏合 · 翻阅演出画册", 24,
                LuminaUiHelper.Hex(0xFFE7B8), TextAnchor.MiddleCenter,
                new Vector2(0.08f, 0.10f), new Vector2(0.92f, 0.24f), Vector2.zero, Vector2.zero, FontStyle.Bold);
            _bookGo.SetActive(false);

            // 5. Calligraphic Prologue Title Overlay
            _titleGo = CreateWorldCanvas("PrologueTitle", 2.20f, 0.60f, 1100, 300, out _titleGroup);
            _prologueTitleText = LuminaUiHelper.AddUiText(_titleGo.transform, "Title", "水 月 引", 104,
                LuminaUiHelper.Hex(0xFFF3D4), TextAnchor.MiddleCenter,
                new Vector2(0f, 0.32f), new Vector2(1f, 0.96f), Vector2.zero, Vector2.zero, FontStyle.Bold);
            _prologueSubText = LuminaUiHelper.AddUiText(_titleGo.transform, "Sub", "LUMINA PREMIERE", 34,
                LuminaUiHelper.Hex(0xF4D6A1), TextAnchor.MiddleCenter,
                new Vector2(0f, 0.04f), new Vector2(1f, 0.32f), Vector2.zero, Vector2.zero, FontStyle.Bold);
            _titleGo.SetActive(false);

            // 6. Opening Jade Sign above Star Core (0.56 x 0.245 m)
            Texture2D jadeTex = LuminaUiHelper.CreateRoundedPillTexture(
                320, 140,
                LuminaUiHelper.Hex(0x162C2B, 0.90f),
                LuminaUiHelper.Hex(0x0B181C, 0.94f),
                LuminaUiHelper.Hex(0xE8CF9A, 0.78f), 0.24f);
            _ownedTextures.Add(jadeTex);

            _jadeSignGo = CreateWorldCanvas("OpeningJadeSign", 0.42f, 0.185f, 560, 245, out _jadeSignGroup);
            LuminaUiHelper.AddUiRawImage(_jadeSignGo.transform, "JadeBg", jadeTex, Color.white,
                Vector2.zero, Vector2.one, Vector2.zero, Vector2.zero);
            _jadePortraitImg = LuminaUiHelper.AddUiRawImage(_jadeSignGo.transform, "Portrait", Texture2D.whiteTexture, Color.white,
                new Vector2(0.06f, 0.18f), new Vector2(0.28f, 0.82f), Vector2.zero, Vector2.zero);
            _jadePortraitImg.gameObject.SetActive(false);
            _jadeTitleText = LuminaUiHelper.AddUiText(_jadeSignGo.transform, "JadeTitle", "水月引", 48,
                LuminaUiHelper.Hex(0xFFFAF0), TextAnchor.MiddleCenter,
                new Vector2(0.08f, 0.44f), new Vector2(0.92f, 0.86f), Vector2.zero, Vector2.zero, FontStyle.Bold);
            _jadeArtistText = LuminaUiHelper.AddUiText(_jadeSignGo.transform, "JadeArtist", "天穹水亭", 28,
                LuminaUiHelper.Hex(0xE8CF9A), TextAnchor.MiddleCenter,
                new Vector2(0.08f, 0.14f), new Vector2(0.92f, 0.44f), Vector2.zero, Vector2.zero);
            _jadeSignGo.SetActive(false);
        }

        private GameObject CreateWorldCanvas(string name, float widthM, float heightM, int pxW, int pxH, out CanvasGroup group)
        {
            var go = new GameObject(name, typeof(RectTransform), typeof(Canvas), typeof(CanvasGroup));
            go.transform.SetParent(_root.transform, false);
            var canvas = go.GetComponent<Canvas>();
            canvas.renderMode = RenderMode.WorldSpace;
            var rt = go.GetComponent<RectTransform>();
            rt.sizeDelta = new Vector2(pxW, pxH);
            rt.localScale = Vector3.one * (widthM / pxW);
            group = go.GetComponent<CanvasGroup>();
            return go;
        }

        private async Task LoadPortraitAsync(string imageId, LuminaLanClient lanClient, CancellationToken ct)
        {
            try
            {
                byte[] png = await lanClient.GetBytesAsync($"/ar/content/local-media/images/{Uri.EscapeDataString(imageId)}/image.png", ct);
                if (ct.IsCancellationRequested || png == null || png.Length < 16) return;
                if (_loadedPortraitTex != null) Destroy(_loadedPortraitTex);
                _loadedPortraitTex = new Texture2D(2, 2, TextureFormat.RGBA32, false);
                if (_loadedPortraitTex.LoadImage(png) && _jadePortraitImg != null)
                {
                    _jadePortraitImg.texture = _loadedPortraitTex;
                    _jadePortraitImg.gameObject.SetActive(true);
                }
            }
            catch { /* optional artwork */ }
        }

        private static string FormatEntryModeLabel(string entryMode, bool openingEnabled, string variant)
        {
            if (openingEnabled)
            {
                string sec = variant == "antigravity" ? "18s" : (variant == "default" || string.IsNullOrEmpty(variant) ? "20s" : "24s");
                return $"长序虫洞启幕 ({sec})";
            }
            return entryMode switch
            {
                "blackout-drop"    => "暗场骤亮入场",
                "spotlight-reveal" => "追光显现入场",
                "wormhole-arrive"  => "虫洞疾跃入场",
                "theatre-lights"   => "剧场渐亮入场",
                "first-light"      => "晨曦破晓入场",
                _                  => "星核苏醒入场"
            };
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
    }
}

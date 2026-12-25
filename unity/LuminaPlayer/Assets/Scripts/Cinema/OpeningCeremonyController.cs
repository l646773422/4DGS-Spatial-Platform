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
    /// Renders and drives the Web Premiere opening ceremony & entrance choreography:
    /// - Borderless luminous calligraphic Standby Plaque matching ar/xr/objects/stage/intro-plaque.js
    ///   (zero heavy popup boxes: pure floating typography, tapering hairline gold rule, 4-point star diamond, soft mist scrim)
    /// - Nebula Wormhole Tunnel (18s/20s/24s prologues + wormhole-arrive express)
    /// - Refined thin-hairline dark-glass Holographic Artist Folio Card (flips 180 deg on click/trigger)
    /// - Calligraphic Prologue Title overlay & Opening Jade Sign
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
        private RawImage _plaqueStarGlow;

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
            string subUpper = !string.IsNullOrWhiteSpace(bp?.OpeningSubtitle)
                ? bp.OpeningSubtitle.Trim().ToUpperInvariant()
                : (bp?.StageId ?? "LUMINA").Replace('-', ' ').ToUpperInvariant();
            string artist = !string.IsNullOrWhiteSpace(bp?.ArtistName) ? bp.ArtistName : stageName;

            if (_plaqueTitle != null) _plaqueTitle.text = SpaceOutCjk(title);
            if (_plaqueSub != null) _plaqueSub.text = $"{subUpper}   ·   {artist}";
            if (_bookTitle != null) _bookTitle.text = $"{title}\n<size=24>{artist}</size>";
            if (_prologueTitleText != null) _prologueTitleText.text = SpaceOutCjk(title);
            if (_prologueSubText != null) _prologueSubText.text = subUpper;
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

            // 1. Theater Blackout Veil (gentle atmospheric hush, never obliterating silhouettes completely in standby)
            if (_blackoutVeil != null && _blackoutMat != null)
            {
                bool showVeil = st.Darkness > 0.01f && st.TunnelAlpha < 0.85f;
                if (_blackoutVeil.activeSelf != showVeil) _blackoutVeil.SetActive(showVeil);
                if (showVeil)
                {
                    if (Camera.main != null) _blackoutVeil.transform.position = Camera.main.transform.position;
                    float alpha = st.InStandby ? Mathf.Clamp01(st.Darkness * 0.62f) : Mathf.Clamp01(st.Darkness * 0.92f);
                    _blackoutMat.color = new Color(0.008f, 0.014f, 0.028f, alpha);
                }
            }

            // 2. Borderless Luminous Calligraphic Standby Plaque (matches intro-plaque.js)
            if (_plaqueGo != null)
            {
                bool showPlaque = st.PlaqueVisible && st.PlaqueOpacity > 0.01f;
                if (_plaqueGo.activeSelf != showPlaque) _plaqueGo.SetActive(showPlaque);
                if (showPlaque)
                {
                    float lift = st.PlaqueDissolve * 0.35f;
                    _plaqueGo.transform.localPosition = new Vector3(0f, 1.46f + lift, -1.78f);
                    float baseScale = 2.66f / 1400f;
                    _plaqueGo.transform.localScale = Vector3.one * (baseScale * (1f + st.PlaqueDissolve * 0.08f));
                    if (_plaqueGroup != null) _plaqueGroup.alpha = st.PlaqueOpacity;

                    float breath = 0.66f + 0.34f * Mathf.Sin(Time.time * 1.7f);
                    if (_plaqueCta != null)
                        _plaqueCta.color = new Color(0.95f, 0.82f, 0.56f, breath);
                    if (_plaqueStarGlow != null)
                        _plaqueStarGlow.color = new Color(1.0f, 0.72f, 0.34f, 0.28f + 0.35f * breath);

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
                    if (Camera.main != null) _tunnelGo.transform.position = Camera.main.transform.position;
                    _tunnelMat.SetFloat(IdAlpha, st.TunnelAlpha);
                    _tunnelMat.SetFloat(IdProgress, st.TunnelProgress);
                    _tunnelMat.SetFloat(IdClock, Time.time);
                    _tunnelMat.SetFloat(IdBurst, st.TunnelImpactBurst);
                }
            }

            // 4. Floating Holographic Artist Folio Card (refined hairline gold glass)
            if (_bookGo != null)
            {
                bool showBook = st.BookAlpha > 0.01f;
                if (_bookGo.activeSelf != showBook) _bookGo.SetActive(showBook);
                if (showBook)
                {
                    float hoverY = Mathf.Sin(Time.time * 1.4f) * 0.035f;
                    _bookGo.transform.localPosition = new Vector3(0f, 1.48f + hoverY, -2.35f);
                    float targetFlip = CardFlipped ? 180f : 0f;
                    _cardFlipAngle = Mathf.MoveTowards(_cardFlipAngle, targetFlip, dt * (180f / 0.64f));
                    _bookGo.transform.localRotation = Quaternion.Euler(0f, _cardFlipAngle + Mathf.Sin(Time.time * 0.8f) * 4f, 0f);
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

            // 6. Opening Jade Sign above Star Core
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

            // 1. Theater Blackout Veil
            var veilShader = Shader.Find("UI/Default") ?? simpleColorShader;
            if (veilShader != null)
            {
                _blackoutVeil = GameObject.CreatePrimitive(PrimitiveType.Sphere);
                _blackoutVeil.name = "TheaterBlackoutVeil";
                Destroy(_blackoutVeil.GetComponent<Collider>());
                _blackoutVeil.transform.SetParent(_root.transform, false);
                _blackoutVeil.transform.localScale = new Vector3(-6.0f, -6.0f, -6.0f);
                _blackoutMat = new Material(veilShader) { color = new Color(0.008f, 0.014f, 0.028f, 0.7f) };
                _blackoutMat.renderQueue = 2950;
                _blackoutVeil.GetComponent<Renderer>().sharedMaterial = _blackoutMat;
                _blackoutVeil.SetActive(false);
            }

            // 2. Borderless Luminous Calligraphic Standby Plaque (1:1 visual aesthetic of intro-plaque.js)
            Texture2D softMistTex = CreateSoftEllipticalScrim(256, 160);
            Texture2D taperRuleTex = CreateTaperingGoldRule(512, 8);
            Texture2D starGlowTex = CreateStarBurstTexture(128);
            _ownedTextures.Add(softMistTex);
            _ownedTextures.Add(taperRuleTex);
            _ownedTextures.Add(starGlowTex);

            _plaqueGo = CreateWorldCanvas("StandbyPlaque", 2.66f, 1.52f, 1400, 800, out _plaqueGroup);
            _plaqueGo.transform.localPosition = new Vector3(0f, 1.46f, -1.78f);
            _plaqueGo.transform.localRotation = Quaternion.Euler(1.7f, 0f, 0f);
            _plaqueCollider = _plaqueGo.AddComponent<BoxCollider>();
            _plaqueCollider.size = new Vector3(1400f, 800f, 20f);

            // Ultra-soft dark atmospheric halo behind letters only (zero hard box/frame!)
            LuminaUiHelper.AddUiRawImage(_plaqueGo.transform, "MistScrim", softMistTex, new Color(0.01f, 0.02f, 0.045f, 0.52f),
                Vector2.zero, Vector2.one, Vector2.zero, Vector2.zero);

            LuminaUiHelper.AddUiText(_plaqueGo.transform, "Eyebrow", "L  U  M  I  N  A    ·    星  穹  剧  场", 26,
                LuminaUiHelper.Hex(0xD8B474), TextAnchor.MiddleCenter,
                new Vector2(0.08f, 0.74f), new Vector2(0.92f, 0.84f), Vector2.zero, Vector2.zero, FontStyle.Normal);

            _plaqueTitle = LuminaUiHelper.AddUiText(_plaqueGo.transform, "Title", "水  月  引", 122,
                LuminaUiHelper.Hex(0xFFFDF8), TextAnchor.MiddleCenter,
                new Vector2(0.04f, 0.45f), new Vector2(0.96f, 0.74f), Vector2.zero, Vector2.zero, FontStyle.Bold);

            // Delicate tapering gold divider rule + central four-point star diamond
            LuminaUiHelper.AddUiRawImage(_plaqueGo.transform, "GoldRule", taperRuleTex, Color.white,
                new Vector2(0.22f, 0.432f), new Vector2(0.78f, 0.440f), Vector2.zero, Vector2.zero);
            LuminaUiHelper.AddUiText(_plaqueGo.transform, "CenterStar", "✦", 20,
                LuminaUiHelper.Hex(0xF6D99C), TextAnchor.MiddleCenter,
                new Vector2(0.47f, 0.412f), new Vector2(0.53f, 0.460f), Vector2.zero, Vector2.zero);

            _plaqueSub = LuminaUiHelper.AddUiText(_plaqueGo.transform, "Sub", "CELESTIAL PAVILION   ·   天穹水亭", 26,
                LuminaUiHelper.Hex(0xC9B48A), TextAnchor.MiddleCenter,
                new Vector2(0.08f, 0.32f), new Vector2(0.92f, 0.41f), Vector2.zero, Vector2.zero);

            // Breathing golden star glow + borderless waiting cue
            _plaqueStarGlow = LuminaUiHelper.AddUiRawImage(_plaqueGo.transform, "StarGlow", starGlowTex,
                new Color(1.0f, 0.72f, 0.34f, 0.45f),
                new Vector2(0.45f, 0.16f), new Vector2(0.55f, 0.30f), Vector2.zero, Vector2.zero);
            LuminaUiHelper.AddUiText(_plaqueGo.transform, "WaitDiamond", "✦", 26,
                LuminaUiHelper.Hex(0xFFE0A3), TextAnchor.MiddleCenter,
                new Vector2(0.46f, 0.21f), new Vector2(0.54f, 0.27f), Vector2.zero, Vector2.zero);

            _plaqueCta = LuminaUiHelper.AddUiText(_plaqueGo.transform, "Cta", "等 待 启 幕   ·   打 响 指 / 按 S / 点 击", 28,
                LuminaUiHelper.Hex(0xF0D29A), TextAnchor.MiddleCenter,
                new Vector2(0.10f, 0.11f), new Vector2(0.90f, 0.20f), Vector2.zero, Vector2.zero);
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

            // 4. Refined Hairline-Gold Glass Artist Folio Card (no chunky blurry frame!)
            Texture2D bookTex = CreateHairlineGlassCard(512, 682,
                LuminaUiHelper.Hex(0x101A2E, 0.88f),
                LuminaUiHelper.Hex(0x070C17, 0.94f),
                LuminaUiHelper.Hex(0xE8C88A, 0.72f), 26, 2.5f);
            _ownedTextures.Add(bookTex);

            _bookGo = CreateWorldCanvas("PrologueArtistCard", 0.84f, 1.12f, 512, 682, out _bookGroup);
            _bookCollider = _bookGo.AddComponent<BoxCollider>();
            _bookCollider.size = new Vector3(512f, 682f, 20f);
            LuminaUiHelper.AddUiRawImage(_bookGo.transform, "CardBg", bookTex, Color.white,
                Vector2.zero, Vector2.one, Vector2.zero, Vector2.zero);
            LuminaUiHelper.AddUiRawImage(_bookGo.transform, "CardRule", taperRuleTex, new Color(1, 1, 1, 0.65f),
                new Vector2(0.18f, 0.79f), new Vector2(0.82f, 0.798f), Vector2.zero, Vector2.zero);
            LuminaUiHelper.AddUiText(_bookGo.transform, "CardTop", "P R O L O G U E   F O L I O", 20,
                LuminaUiHelper.Hex(0xE6C687), TextAnchor.MiddleCenter,
                new Vector2(0.08f, 0.82f), new Vector2(0.92f, 0.90f), Vector2.zero, Vector2.zero);
            _bookTitle = LuminaUiHelper.AddUiText(_bookGo.transform, "CardTitle", "水月引", 54,
                LuminaUiHelper.Hex(0xFFFAF0), TextAnchor.MiddleCenter,
                new Vector2(0.08f, 0.34f), new Vector2(0.92f, 0.74f), Vector2.zero, Vector2.zero, FontStyle.Bold);
            _bookHint = LuminaUiHelper.AddUiText(_bookGo.transform, "CardHint", "点击或捏合 · 翻阅演出画册", 22,
                LuminaUiHelper.Hex(0xDFC48E), TextAnchor.MiddleCenter,
                new Vector2(0.08f, 0.10f), new Vector2(0.92f, 0.22f), Vector2.zero, Vector2.zero);
            _bookGo.SetActive(false);

            // 5. Calligraphic Prologue Title Overlay
            _titleGo = CreateWorldCanvas("PrologueTitle", 2.20f, 0.60f, 1100, 300, out _titleGroup);
            _prologueTitleText = LuminaUiHelper.AddUiText(_titleGo.transform, "Title", "水  月  引", 108,
                LuminaUiHelper.Hex(0xFFF6E2), TextAnchor.MiddleCenter,
                new Vector2(0f, 0.32f), new Vector2(1f, 0.96f), Vector2.zero, Vector2.zero, FontStyle.Bold);
            _prologueSubText = LuminaUiHelper.AddUiText(_titleGo.transform, "Sub", "LUMINA PREMIERE", 30,
                LuminaUiHelper.Hex(0xDFC289), TextAnchor.MiddleCenter,
                new Vector2(0f, 0.04f), new Vector2(1f, 0.30f), Vector2.zero, Vector2.zero);
            _titleGo.SetActive(false);

            // 6. Opening Jade Sign above Star Core (refined hairline translucent jade plaque)
            Texture2D jadeTex = CreateHairlineGlassCard(560, 245,
                LuminaUiHelper.Hex(0x102226, 0.84f),
                LuminaUiHelper.Hex(0x081318, 0.90f),
                LuminaUiHelper.Hex(0xE8CF9A, 0.68f), 28, 2.5f);
            _ownedTextures.Add(jadeTex);

            _jadeSignGo = CreateWorldCanvas("OpeningJadeSign", 0.42f, 0.185f, 560, 245, out _jadeSignGroup);
            LuminaUiHelper.AddUiRawImage(_jadeSignGo.transform, "JadeBg", jadeTex, Color.white,
                Vector2.zero, Vector2.one, Vector2.zero, Vector2.zero);
            _jadePortraitImg = LuminaUiHelper.AddUiRawImage(_jadeSignGo.transform, "Portrait", Texture2D.whiteTexture, Color.white,
                new Vector2(0.06f, 0.18f), new Vector2(0.28f, 0.82f), Vector2.zero, Vector2.zero);
            _jadePortraitImg.gameObject.SetActive(false);
            _jadeTitleText = LuminaUiHelper.AddUiText(_jadeSignGo.transform, "JadeTitle", "水月引", 46,
                LuminaUiHelper.Hex(0xFFFAF0), TextAnchor.MiddleCenter,
                new Vector2(0.08f, 0.44f), new Vector2(0.92f, 0.86f), Vector2.zero, Vector2.zero, FontStyle.Bold);
            _jadeArtistText = LuminaUiHelper.AddUiText(_jadeSignGo.transform, "JadeArtist", "天穹水亭", 26,
                LuminaUiHelper.Hex(0xE4C88F), TextAnchor.MiddleCenter,
                new Vector2(0.08f, 0.14f), new Vector2(0.92f, 0.44f), Vector2.zero, Vector2.zero);
            _jadeSignGo.SetActive(false);
        }

        private static string SpaceOutCjk(string s)
        {
            if (string.IsNullOrWhiteSpace(s) || s.Length > 8) return s;
            return string.Join("  ", s.Trim().ToCharArray());
        }

        private static Texture2D CreateSoftEllipticalScrim(int w, int h)
        {
            var tex = new Texture2D(w, h, TextureFormat.RGBA32, false) { wrapMode = TextureWrapMode.Clamp };
            var px = new Color32[w * h];
            for (int y = 0; y < h; y++)
            {
                float py = (y / (float)(h - 1) - 0.5f) * 2.15f;
                for (int x = 0; x < w; x++)
                {
                    float px0 = (x / (float)(w - 1) - 0.5f) * 2.15f;
                    float a = Mathf.Exp(-(px0 * px0 * 2.4f + py * py * 2.8f));
                    px[y * w + x] = new Color(1f, 1f, 1f, a);
                }
            }
            tex.SetPixels32(px);
            tex.Apply(false, true);
            return tex;
        }

        private static Texture2D CreateTaperingGoldRule(int w, int h)
        {
            var tex = new Texture2D(w, h, TextureFormat.RGBA32, false) { wrapMode = TextureWrapMode.Clamp };
            var px = new Color32[w * h];
            for (int y = 0; y < h; y++)
            {
                float dy = Mathf.Abs((y + 0.5f) / h - 0.5f) * 2f;
                float vy = Mathf.Exp(-dy * dy * 4.5f);
                for (int x = 0; x < w; x++)
                {
                    float dx = Mathf.Abs((x + 0.5f) / w - 0.5f) * 2f;
                    float gap = Mathf.SmoothStep(0.03f, 0.08f, dx);
                    float taper = 1f - Mathf.SmoothStep(0.15f, 1.0f, dx);
                    float a = vy * gap * taper * 0.85f;
                    px[y * w + x] = new Color(0.95f, 0.78f, 0.45f, a);
                }
            }
            tex.SetPixels32(px);
            tex.Apply(false, true);
            return tex;
        }

        private static Texture2D CreateStarBurstTexture(int s)
        {
            var tex = new Texture2D(s, s, TextureFormat.RGBA32, false) { wrapMode = TextureWrapMode.Clamp };
            var px = new Color32[s * s];
            for (int y = 0; y < s; y++)
            {
                float py = (y / (float)(s - 1) - 0.5f) * 2f;
                for (int x = 0; x < s; x++)
                {
                    float px0 = (x / (float)(s - 1) - 0.5f) * 2f;
                    float r = Mathf.Sqrt(px0 * px0 + py * py);
                    float glow = Mathf.Exp(-r * r * 6.5f) * 0.65f;
                    float rays = Mathf.Exp(-Mathf.Abs(px0) * 26f - Mathf.Abs(py) * 3.5f)
                               + Mathf.Exp(-Mathf.Abs(py) * 26f - Mathf.Abs(px0) * 3.5f);
                    float a = Mathf.Clamp01((glow + rays * 0.55f) * (1f - Mathf.SmoothStep(0.65f, 1f, r)));
                    px[y * s + x] = new Color(1f, 1f, 1f, a);
                }
            }
            tex.SetPixels32(px);
            tex.Apply(false, true);
            return tex;
        }

        public static Texture2D CreateHairlineGlassCard(int w, int h, Color top, Color bottom, Color border, float radiusPx, float borderPx)
        {
            var tex = new Texture2D(w, h, TextureFormat.RGBA32, false) { wrapMode = TextureWrapMode.Clamp };
            var px = new Color32[w * h];
            float hw = w * 0.5f, hh = h * 0.5f;
            float r = Mathf.Clamp(radiusPx, 2f, Mathf.Min(hw, hh) - 2f);
            for (int y = 0; y < h; y++)
            {
                float t = y / (float)(h - 1);
                Color fill = Color.Lerp(bottom, top, t);
                float py = Mathf.Abs(y - hh + 0.5f) - (hh - r);
                for (int x = 0; x < w; x++)
                {
                    float px0 = Mathf.Abs(x - hw + 0.5f) - (hw - r);
                    float dx = Mathf.Max(px0, 0f), dy = Mathf.Max(py, 0f);
                    float d = Mathf.Sqrt(dx * dx + dy * dy) + Mathf.Min(Mathf.Max(px0, py), 0f) - r;
                    if (d > 1.2f) { px[y * w + x] = new Color32(0, 0, 0, 0); continue; }
                    float aa = Mathf.Clamp01(0.6f - d);
                    float bMix = Mathf.Clamp01((d + borderPx + 0.6f) / 1.2f) * aa;
                    Color c = Color.Lerp(fill, border, bMix);
                    c.a = Mathf.Lerp(fill.a, border.a, bMix) * aa;
                    px[y * w + x] = c;
                }
            }
            tex.SetPixels32(px);
            tex.Apply(false, true);
            return tex;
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

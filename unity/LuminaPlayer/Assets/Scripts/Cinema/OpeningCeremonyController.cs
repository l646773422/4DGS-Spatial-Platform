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
    /// - 1:1 Volumetric 4-Layer 3D Hyperspace Wormhole Tunnel ported from ar/xr/objects/stage/openings/antigravity/tunnel.js + noise.js:
    ///     Layer 1: 48 volumetric domain-warped smoky nebula slices (168m deep, 256x256 tileable RGBA FBM/wisp/irid cloud tex)
    ///     Layer 2: 320 velocity-aligned 3D rushing stardust warp ribbons with HDR blooming heads
    ///     Layer 3: 48 four-point diffraction diamond sparkle stars (128x128 diffraction sprite)
    ///     Layer 4: 320 crisp pinpoint starlight dust + central vanishing-point beacon star
    /// - Refined thin-hairline dark-glass Holographic Artist Folio Card (flips 180 deg on click/trigger)
    /// - Calligraphic Prologue Title overlay & Opening Jade Sign
    /// </summary>
    public sealed class OpeningCeremonyController : MonoBehaviour
    {
        public Shader wormholeShader;
        public Shader simpleColorShader;

        public event Action OnPlaqueIgnited;
        public event Action OnSkipPrologueRequested;

        public bool CardFlipped { get; private set; }
        public bool PointerOverInteractiveOpening { get; private set; }
        public bool SkipButtonVisible { get; private set; }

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

        // 4-Layer Volumetric 3D Hyperspace Wormhole Tunnel + 1:1 Sunlit Rocky Cavern (grotto.js)
        private GameObject _tunnelRoot;
        private AntigravityGrottoRig _grottoRig;
        private Material _nebulaMat;
        private Material _streakMat;
        private Material _sparkleMat;
        private Texture2D _cloudNoiseTex;
        private Texture2D _sparkleTex;
        private readonly List<Mesh> _ownedMeshes = new List<Mesh>();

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

        private GameObject _skipBtnGo;
        private BoxCollider _skipBtnCollider;
        private RawImage _skipBtnBg;
        private Text _skipBtnLabel;
        private bool _skipBtnHovered;

        private readonly List<Texture2D> _ownedTextures = new List<Texture2D>();

        private static readonly int IdAlpha = Shader.PropertyToID("_Alpha");
        private static readonly int IdClock = Shader.PropertyToID("_Clock");
        private static readonly int IdBurst = Shader.PropertyToID("_Burst");
        private static readonly int IdHue = Shader.PropertyToID("_Hue");
        private static readonly int IdTravel = Shader.PropertyToID("_Travel");
        private static readonly int IdSpeed = Shader.PropertyToID("_Speed");
        private static readonly int IdSpeedNorm = Shader.PropertyToID("_SpeedNorm");
        private static readonly int IdNebulaAlpha = Shader.PropertyToID("_NebulaAlpha");
        private static readonly int IdOpenProgress = Shader.PropertyToID("_OpenProgress");
        private static readonly int IdPartProgress = Shader.PropertyToID("_PartProgress");
        private static readonly int IdGain = Shader.PropertyToID("_Gain");
        private static readonly int IdFiniteWave = Shader.PropertyToID("_FiniteWave");

        private void Awake()
        {
            if (wormholeShader == null) wormholeShader = Shader.Find("Lumina/WormholeTunnel");
            if (simpleColorShader == null) simpleColorShader = Shader.Find("Lumina/SimpleColor");
            BuildVisuals();
        }

        private void OnDestroy()
        {
            if (_blackoutMat != null) Destroy(_blackoutMat);
            _grottoRig?.Dispose();
            _grottoRig = null;
            if (_nebulaMat != null) Destroy(_nebulaMat);
            if (_streakMat != null) Destroy(_streakMat);
            if (_sparkleMat != null) Destroy(_sparkleMat);
            if (_loadedPortraitTex != null) Destroy(_loadedPortraitTex);
            for (int i = 0; i < _ownedMeshes.Count; i++)
                if (_ownedMeshes[i] != null) Destroy(_ownedMeshes[i]);
            _ownedMeshes.Clear();
            for (int i = 0; i < _ownedTextures.Count; i++)
                if (_ownedTextures[i] != null) Destroy(_ownedTextures[i]);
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

            if (_nebulaMat != null && bp != null)
            {
                _nebulaMat.SetColor(IdHue, new Color(bp.Gold.X, bp.Gold.Y, bp.Gold.Z, 1f));
            }

            if (_jadePortraitImg != null) _jadePortraitImg.gameObject.SetActive(false);
            if (bp != null && !string.IsNullOrEmpty(bp.ArtistPortraitImageId) && lanClient != null && lanClient.IsReachable)
            {
                _ = LoadPortraitAsync(bp.ArtistPortraitImageId, lanClient, ct);
            }
        }

        public void HideAll()
        {
            PointerOverInteractiveOpening = false;
            SkipButtonVisible = false;
            _skipBtnHovered = false;
            if (_blackoutVeil != null) _blackoutVeil.SetActive(false);
            if (_plaqueGo != null) _plaqueGo.SetActive(false);
            if (_tunnelRoot != null) _tunnelRoot.SetActive(false);
            _grottoRig?.Hide();
            if (_bookGo != null) _bookGo.SetActive(false);
            if (_titleGo != null) _titleGo.SetActive(false);
            if (_jadeSignGo != null) _jadeSignGo.SetActive(false);
            if (_skipBtnGo != null) _skipBtnGo.SetActive(false);
        }

        public void FlipArtistCard()
        {
            CardFlipped = !CardFlipped;
            Debug.Log($"[Lumina.Opening] Holographic Artist Card flipped -> {(CardFlipped ? "back" : "front")}");
        }

        public void UpdateOpening(OpeningFrameState st, XrInputAdapter input, float dt)
        {
            PointerOverInteractiveOpening = false;
            Ray ray = default;
            bool clicked = false;
            bool hasRay = input != null && input.TryResolveUiPointer(
                r => RaycastOpeningDistance(r, st), out ray, out clicked, out _);

            // 1. Deep Cosmic Void / Theater Blackout Veil (renders at queue 2950 behind additive wormhole layers)
            if (_blackoutVeil != null && _blackoutMat != null)
            {
                float targetDark = Mathf.Max(st.Darkness, st.TunnelAlpha * 0.96f);
                bool showVeil = targetDark > 0.01f;
                if (_blackoutVeil.activeSelf != showVeil) _blackoutVeil.SetActive(showVeil);
                if (showVeil)
                {
                    if (Camera.main != null) _blackoutVeil.transform.position = Camera.main.transform.position;
                    float alpha = st.InStandby ? Mathf.Clamp01(targetDark * 0.62f) : Mathf.Clamp01(targetDark * 0.96f);
                    _blackoutMat.color = new Color(0.006f, 0.008f, 0.022f, alpha);
                }
            }

            // 2. Borderless Luminous Calligraphic Standby Plaque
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

            // 3. 1:1 Volumetric 3D Hyperspace Wormhole Tunnel + Gliding Sunlit Rocky Cavern (antigravity/timeline.js + tunnel.js + grotto.js)
            Vector3 vrAnchorOffset = Vector3.zero;
            if (Camera.main != null && XRSettings.isDeviceActive)
            {
                Vector3 camP = Camera.main.transform.position;
                vrAnchorOffset = new Vector3(camP.x, camP.y - 1.55f, camP.z + 4.2f);
            }

            if (st.HasPrologue)
            {
                // Map any prologue duration (18s antigravity / 20s default / 24s codex) onto exact 18s antigravity flight + sunlit cavern
                float mappedT = st.IsAntigravityPrologue
                    ? st.PrologueTimeSec
                    : (st.PrologueTimeSec / Mathf.Max(1f, st.PrologueDurationSec)) * AntigravityGrottoRig.Duration;
                AntigravityGrottoRig.TimelineSample tl = AntigravityGrottoRig.Sample(mappedT);

                if (_tunnelRoot != null)
                {
                    bool showTunnel = tl.NebulaAlpha > 0.002f || tl.Rush > 0.002f || tl.AccentStarsAlpha > 0.002f;
                    if (_tunnelRoot.activeSelf != showTunnel) _tunnelRoot.SetActive(showTunnel);
                    if (showTunnel)
                    {
                        _tunnelRoot.transform.position = vrAnchorOffset;
                        if (_nebulaMat != null)
                        {
                            _nebulaMat.SetFloat(IdTravel, tl.Travel);
                            _nebulaMat.SetFloat(IdSpeedNorm, tl.SpeedNorm);
                            _nebulaMat.SetFloat(IdClock, tl.Clock);
                            _nebulaMat.SetFloat(IdNebulaAlpha, tl.NebulaAlpha);
                            _nebulaMat.SetFloat(IdOpenProgress, tl.OpenProgress);
                            _nebulaMat.SetFloat(IdPartProgress, tl.PartProgress);
                            _nebulaMat.SetFloat(IdGain, Application.isMobilePlatform ? 1.65f : 1.15f);
                        }
                        if (_streakMat != null)
                        {
                            _streakMat.SetFloat(IdFiniteWave, 1.0f);
                            _streakMat.SetFloat(IdTravel, tl.Travel - AntigravityGrottoRig.PeakTravel);
                            _streakMat.SetFloat(IdSpeed, tl.Speed);
                            _streakMat.SetFloat(IdAlpha, tl.Rush);
                            _streakMat.SetFloat(IdGain, 1.35f);
                        }
                        if (_sparkleMat != null)
                        {
                            _sparkleMat.SetFloat(IdTravel, tl.Travel);
                            _sparkleMat.SetFloat(IdClock, tl.Clock);
                            _sparkleMat.SetFloat(IdAlpha, Mathf.Max(tl.NebulaAlpha * 0.65f, tl.AccentStarsAlpha * 0.78f));
                            _sparkleMat.SetFloat(IdBurst, tl.NebulaAlpha);
                            _sparkleMat.SetFloat(IdGain, 1.15f);
                        }
                    }
                }

                // Sunlit Rocky Cavern physically glides in from ahead as hyperspace speed decelerates to 0 m/s!
                _grottoRig?.Update(tl, gain: 1.15f, vrAnchorOffset);
            }
            else
            {
                _grottoRig?.Hide();
                if (_tunnelRoot != null)
                {
                    bool showTunnel = st.TunnelAlpha > 0.004f || st.TunnelImpactBurst > 0.004f;
                    if (_tunnelRoot.activeSelf != showTunnel) _tunnelRoot.SetActive(showTunnel);
                    if (showTunnel)
                    {
                        _tunnelRoot.transform.position = vrAnchorOffset;
                        float p = Mathf.Clamp01(st.TunnelProgress);
                        float openProg = SmoothStep(0.02f, 0.34f, p);
                        float partProg = SmoothStep(0.70f, 0.99f, p);
                        float speedNorm = Mathf.Clamp01(SmoothStep(0.05f, 0.35f, p) * (1f - SmoothStep(0.68f, 0.98f, p)));
                        float speed = 10f + 56f * speedNorm;
                        float travel = p * 210f + Time.time * 4.5f;
                        float rushAlpha = st.TunnelAlpha * (0.35f + 0.95f * speedNorm);

                        if (_nebulaMat != null)
                        {
                            _nebulaMat.SetFloat(IdTravel, travel);
                            _nebulaMat.SetFloat(IdSpeedNorm, speedNorm);
                            _nebulaMat.SetFloat(IdClock, Time.time);
                            _nebulaMat.SetFloat(IdNebulaAlpha, st.TunnelAlpha * 1.05f);
                            _nebulaMat.SetFloat(IdOpenProgress, openProg);
                            _nebulaMat.SetFloat(IdPartProgress, partProg);
                            _nebulaMat.SetFloat(IdGain, 1.20f + st.TunnelImpactBurst * 0.8f);
                        }
                        if (_streakMat != null)
                        {
                            _streakMat.SetFloat(IdFiniteWave, 0.0f);
                            _streakMat.SetFloat(IdTravel, travel * 1.25f);
                            _streakMat.SetFloat(IdSpeed, speed);
                            _streakMat.SetFloat(IdAlpha, rushAlpha);
                            _streakMat.SetFloat(IdGain, 1.35f + st.TunnelImpactBurst * 0.6f);
                        }
                        if (_sparkleMat != null)
                        {
                            _sparkleMat.SetFloat(IdTravel, travel);
                            _sparkleMat.SetFloat(IdClock, Time.time);
                            _sparkleMat.SetFloat(IdAlpha, Mathf.Max(st.TunnelAlpha, st.TunnelImpactBurst));
                            _sparkleMat.SetFloat(IdBurst, st.TunnelImpactBurst + 0.25f * speedNorm);
                            _sparkleMat.SetFloat(IdGain, 1.2f);
                        }
                    }
                }
            }

            // 4. Floating Holographic Artist Folio Card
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

            // 7. Prominent One-Click "跳过序章" Floating Pill Button (visible throughout 18s wormhole prologue)
            UpdateSkipPrologueButton(st, hasRay, ray, clicked);
        }

        private void UpdateSkipPrologueButton(OpeningFrameState st, bool hasRay, Ray ray, bool clicked)
        {
            if (_skipBtnGo == null) return;
            bool showSkip = st.IsPrologueSkippable && Camera.main != null;
            SkipButtonVisible = showSkip;
            if (_skipBtnGo.activeSelf != showSkip) _skipBtnGo.SetActive(showSkip);
            if (!showSkip)
            {
                _skipBtnHovered = false;
                return;
            }

            Transform camT = Camera.main.transform;
            // Place prominently in lower-right foreground so it is unmistakably readable and clickable on both PC & VR
            float dist = XRSettings.isDeviceActive ? 1.15f : 1.20f;
            Vector3 rightOff = camT.right * (XRSettings.isDeviceActive ? 0.28f : 0.36f);
            Vector3 downOff = -camT.up * (XRSettings.isDeviceActive ? 0.20f : 0.22f);
            Vector3 btnPos = camT.position + camT.forward * dist + rightOff + downOff;
            _skipBtnGo.transform.position = btnPos;
            _skipBtnGo.transform.rotation = camT.rotation;

            float remSec = Mathf.Max(1f, Mathf.Ceil(st.PrologueDurationSec - st.PrologueTimeSec));
            if (_skipBtnLabel != null)
            {
                _skipBtnLabel.text = XRSettings.isDeviceActive
                    ? $"跳过序章 ({remSec:F0}s)  ⏭"
                    : $"跳过序章 ({remSec:F0}s)  [Enter]";
            }

            bool hit = hasRay && _skipBtnCollider != null && _skipBtnCollider.Raycast(ray, out _, 5f);
            if (hit != _skipBtnHovered)
            {
                _skipBtnHovered = hit;
                if (_skipBtnBg != null)
                {
                    _skipBtnBg.color = hit
                        ? LuminaUiHelper.Hex(0xFFE7B3, 1f)
                        : Color.white;
                }
                if (_skipBtnLabel != null)
                {
                    _skipBtnLabel.color = hit
                        ? LuminaUiHelper.Hex(0x16120D)
                        : LuminaUiHelper.Hex(0xFFF6DF);
                }
            }

            if (hit)
            {
                PointerOverInteractiveOpening = true;
                if (clicked)
                {
                    OnSkipPrologueRequested?.Invoke();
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
                _blackoutMat = new Material(veilShader) { color = new Color(0.006f, 0.008f, 0.022f, 0.85f) };
                _blackoutMat.renderQueue = 2950;
                _blackoutVeil.GetComponent<Renderer>().sharedMaterial = _blackoutMat;
                _blackoutVeil.SetActive(false);
            }

            // 2. Borderless Luminous Calligraphic Standby Plaque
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

            LuminaUiHelper.AddUiRawImage(_plaqueGo.transform, "MistScrim", softMistTex, new Color(0.01f, 0.02f, 0.045f, 0.52f),
                Vector2.zero, Vector2.one, Vector2.zero, Vector2.zero);
            LuminaUiHelper.AddUiText(_plaqueGo.transform, "Eyebrow", "L  U  M  I  N  A    ·    星  穹  剧  场", 26,
                LuminaUiHelper.Hex(0xD8B474), TextAnchor.MiddleCenter,
                new Vector2(0.08f, 0.74f), new Vector2(0.92f, 0.84f), Vector2.zero, Vector2.zero, FontStyle.Normal);
            _plaqueTitle = LuminaUiHelper.AddUiText(_plaqueGo.transform, "Title", "水  月  引", 122,
                LuminaUiHelper.Hex(0xFFFDF8), TextAnchor.MiddleCenter,
                new Vector2(0.04f, 0.45f), new Vector2(0.96f, 0.74f), Vector2.zero, Vector2.zero, FontStyle.Bold);
            LuminaUiHelper.AddUiRawImage(_plaqueGo.transform, "GoldRule", taperRuleTex, Color.white,
                new Vector2(0.22f, 0.432f), new Vector2(0.78f, 0.440f), Vector2.zero, Vector2.zero);
            LuminaUiHelper.AddUiText(_plaqueGo.transform, "CenterStar", "✦", 20,
                LuminaUiHelper.Hex(0xF6D99C), TextAnchor.MiddleCenter,
                new Vector2(0.47f, 0.412f), new Vector2(0.53f, 0.460f), Vector2.zero, Vector2.zero);
            _plaqueSub = LuminaUiHelper.AddUiText(_plaqueGo.transform, "Sub", "CELESTIAL PAVILION   ·   天穹水亭", 26,
                LuminaUiHelper.Hex(0xC9B48A), TextAnchor.MiddleCenter,
                new Vector2(0.08f, 0.32f), new Vector2(0.92f, 0.41f), Vector2.zero, Vector2.zero);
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

            // 3. 1:1 Volumetric 4-Layer 3D Hyperspace Wormhole Tunnel
            BuildVolumetricWormholeTunnel();

            // 4. Refined Hairline-Gold Glass Artist Folio Card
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

            // 6. Opening Jade Sign above Star Core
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

            // 7. Prominent Floating One-Click "跳过序章" Pill Button
            Texture2D skipPillTex = LuminaUiHelper.CreateRoundedPillTexture(
                512, 128,
                LuminaUiHelper.Hex(0x282115, 0.94f),
                LuminaUiHelper.Hex(0x14100A, 0.96f),
                LuminaUiHelper.Hex(0xF8DA9B, 0.96f), 0.46f);
            _ownedTextures.Add(skipPillTex);

            _skipBtnGo = CreateWorldCanvas("SkipPrologueButton", 0.36f, 0.092f, 560, 144, out _);
            var skipCanvas = _skipBtnGo.GetComponent<Canvas>();
            if (skipCanvas != null) skipCanvas.sortingOrder = 40;
            _skipBtnCollider = _skipBtnGo.AddComponent<BoxCollider>();
            _skipBtnCollider.size = new Vector3(580f, 168f, 24f);
            _skipBtnBg = LuminaUiHelper.AddUiRawImage(_skipBtnGo.transform, "SkipBg", skipPillTex, Color.white,
                Vector2.zero, Vector2.one, Vector2.zero, Vector2.zero);
            _skipBtnLabel = LuminaUiHelper.AddUiText(_skipBtnGo.transform, "SkipLabel", "跳过序章  ⏭", 38,
                LuminaUiHelper.Hex(0xFFF6DF), TextAnchor.MiddleCenter,
                new Vector2(0.04f, 0.06f), new Vector2(0.96f, 0.94f), Vector2.zero, Vector2.zero, FontStyle.Bold);
            _skipBtnGo.SetActive(false);
        }

        private void BuildVolumetricWormholeTunnel()
        {
            Shader nebSh = Shader.Find("Lumina/WormholeNebula");
            Shader strSh = Shader.Find("Lumina/WormholeStreaks");
            Shader spkSh = Shader.Find("Lumina/WormholeSparkles");
            if (nebSh == null || strSh == null || spkSh == null) return;

            _cloudNoiseTex = CreateCloudNoiseTexture(256);
            _sparkleTex = CreateDiffractionSparkleTexture(128);
            _ownedTextures.Add(_cloudNoiseTex);
            _ownedTextures.Add(_sparkleTex);

            _tunnelRoot = new GameObject("VolumetricHyperspaceTunnel");
            _tunnelRoot.transform.SetParent(_root.transform, false);

            uint rngState = 0x91e4c207u;
            float NextRng()
            {
                rngState = unchecked(rngState * 1664525u + 1013904223u);
                return rngState / 4294967296f;
            }

            // Layer 1: Volumetric Smoky Nebula Slices (48 desktop / 20 mobile Vulkan to keep GPU < 11ms with 4x MSAA)
            int sliceCount = Application.isMobilePlatform ? 20 : 48;
            Mesh nebMesh = BuildNebulaSlicesMesh(sliceCount, 18.5f, 168f, NextRng);
            _ownedMeshes.Add(nebMesh);
            _nebulaMat = new Material(nebSh);
            _nebulaMat.SetTexture("_CloudTex", _cloudNoiseTex);
            var nebGo = new GameObject("NebulaVolumetricSlices");
            nebGo.transform.SetParent(_tunnelRoot.transform, false);
            nebGo.AddComponent<MeshFilter>().sharedMesh = nebMesh;
            nebGo.AddComponent<MeshRenderer>().sharedMaterial = _nebulaMat;

            // Layer 2: 320 Velocity-Aligned 3D Rushing Stardust Warp Streaks
            const int streakCount = 320;
            Mesh streakMesh = BuildWarpStreaksMesh(streakCount, NextRng);
            _ownedMeshes.Add(streakMesh);
            _streakMat = new Material(strSh);
            var strGo = new GameObject("HyperspaceWarpStreaks");
            strGo.transform.SetParent(_tunnelRoot.transform, false);
            strGo.AddComponent<MeshFilter>().sharedMesh = streakMesh;
            strGo.AddComponent<MeshRenderer>().sharedMaterial = _streakMat;

            // Layers 3 & 4: 48 4-Point Diffraction Sparkles + 320 Pinpoint Stars + 1 Vanishing Beacon Star
            Mesh spkMesh = BuildSparklesAndStarsMesh(48, 320, NextRng);
            _ownedMeshes.Add(spkMesh);
            _sparkleMat = new Material(spkSh);
            _sparkleMat.SetTexture("_SparkleTex", _sparkleTex);
            var spkGo = new GameObject("DiamondSparklesAndStarfield");
            spkGo.transform.SetParent(_tunnelRoot.transform, false);
            spkGo.AddComponent<MeshFilter>().sharedMesh = spkMesh;
            spkGo.AddComponent<MeshRenderer>().sharedMaterial = _sparkleMat;

            _tunnelRoot.SetActive(false);

            // Build 1:1 Sunlit Rocky Cavern / Grotto (ar/xr/objects/stage/openings/antigravity/grotto.js)
            _grottoRig = new AntigravityGrottoRig(_root.transform, _cloudNoiseTex);
        }

        private static Mesh BuildNebulaSlicesMesh(int count, float quadSize, float span, Func<float> rng)
        {
            var verts = new Vector3[count * 4];
            var uv0 = new Vector2[count * 4];
            var uv1 = new List<Vector4>(count * 4);
            var tris = new int[count * 6];
            float half = quadSize * 0.5f;

            for (int i = 0; i < count; i++)
            {
                float zOff = (i / (float)count) * span + (rng() - 0.5f) * 1.4f;
                float rot = rng() * Mathf.PI * 2f;
                float sc = 0.86f + rng() * 0.34f;
                float seed = rng();
                var slice = new Vector4(zOff, rot, sc, seed);

                int b = i * 4;
                verts[b + 0] = new Vector3(-half, -half, 0f);
                verts[b + 1] = new Vector3( half, -half, 0f);
                verts[b + 2] = new Vector3( half,  half, 0f);
                verts[b + 3] = new Vector3(-half,  half, 0f);
                uv0[b + 0] = new Vector2(0f, 0f);
                uv0[b + 1] = new Vector2(1f, 0f);
                uv0[b + 2] = new Vector2(1f, 1f);
                uv0[b + 3] = new Vector2(0f, 1f);
                for (int k = 0; k < 4; k++) uv1.Add(slice);

                int t = i * 6;
                tris[t + 0] = b + 0; tris[t + 1] = b + 1; tris[t + 2] = b + 2;
                tris[t + 3] = b + 0; tris[t + 4] = b + 2; tris[t + 5] = b + 3;
            }
            var mesh = new Mesh { name = "WormholeNebulaSlices" };
            mesh.vertices = verts;
            mesh.uv = uv0;
            mesh.SetUVs(1, uv1);
            mesh.triangles = tris;
            mesh.bounds = new Bounds(Vector3.zero, Vector3.one * 400f);
            return mesh;
        }

        private static Mesh BuildWarpStreaksMesh(int count, Func<float> rng)
        {
            var verts = new Vector3[count * 4];
            var uv0 = new Vector2[count * 4];
            var uv1 = new List<Vector4>(count * 4);
            var uv2 = new List<Vector4>(count * 4);
            var tris = new int[count * 6];

            for (int i = 0; i < count; i++)
            {
                float angle = rng() * Mathf.PI * 2f;
                float radius = 1.85f + Mathf.Pow(rng(), 1.18f) * 13.0f;
                float x = Mathf.Cos(angle) * radius;
                float y = Mathf.Sin(angle) * radius * 0.82f;
                // Exact Web tunnel.js single-wave Z placement centered ahead of viewer at PEAK_TIME (4.1s)
                float z0 = 4.2f - 18f + (rng() - 0.5f) * 66f;
                float rScale = 0.65f + rng() * 1.10f;
                var star = new Vector4(x, y, z0, rScale);

                float pick = rng();
                Vector3 tint = pick < 0.52f ? new Vector3(0.90f, 0.94f, 1.00f)
                             : pick < 0.80f ? new Vector3(0.64f, 0.82f, 1.00f)
                             : pick < 0.93f ? new Vector3(0.86f, 0.70f, 1.00f)
                             : new Vector3(1.00f, 0.86f, 0.62f);
                var ts = new Vector4(tint.x, tint.y, tint.z, rng());

                int b = i * 4;
                verts[b + 0] = new Vector3(-0.5f, -0.5f, 0f);
                verts[b + 1] = new Vector3( 0.5f, -0.5f, 0f);
                verts[b + 2] = new Vector3( 0.5f,  0.5f, 0f);
                verts[b + 3] = new Vector3(-0.5f,  0.5f, 0f);
                uv0[b + 0] = new Vector2(0f, 0f);
                uv0[b + 1] = new Vector2(1f, 0f);
                uv0[b + 2] = new Vector2(1f, 1f);
                uv0[b + 3] = new Vector2(0f, 1f);
                for (int k = 0; k < 4; k++) { uv1.Add(star); uv2.Add(ts); }

                int t = i * 6;
                tris[t + 0] = b + 0; tris[t + 1] = b + 1; tris[t + 2] = b + 2;
                tris[t + 3] = b + 0; tris[t + 4] = b + 2; tris[t + 5] = b + 3;
            }
            var mesh = new Mesh { name = "WormholeWarpStreaks" };
            mesh.vertices = verts;
            mesh.uv = uv0;
            mesh.SetUVs(1, uv1);
            mesh.SetUVs(2, uv2);
            mesh.triangles = tris;
            mesh.bounds = new Bounds(Vector3.zero, Vector3.one * 400f);
            return mesh;
        }

        private static Mesh BuildSparklesAndStarsMesh(int sparkles, int pinpoints, Func<float> rng)
        {
            int total = 1 + sparkles + pinpoints;
            var verts = new Vector3[total * 4];
            var uv0 = new Vector2[total * 4];
            var uv1 = new List<Vector4>(total * 4);
            var uv2 = new List<Vector4>(total * 4);
            var tris = new int[total * 6];

            for (int i = 0; i < total; i++)
            {
                Vector4 ps, tk;
                if (i == 0)
                {
                    // Central vanishing-point beacon star directly ahead
                    ps = new Vector4(0f, 0f, -74f, 6.2f);
                    tk = new Vector4(0.92f, 0.96f, 1.0f, 0.999f);
                }
                else if (i <= sparkles)
                {
                    // 4-point diffraction hero sparkle
                    float ang = rng() * Mathf.PI * 2f;
                    float rad = 1.6f + rng() * 6.8f;
                    ps = new Vector4(Mathf.Cos(ang) * rad, Mathf.Sin(ang) * rad * 0.85f, rng() * 130f, 0.24f + rng() * 0.36f);
                    float cool = rng();
                    tk = new Vector4(0.84f + 0.16f * cool, 0.90f + 0.10f * cool, 1.0f, 0.52f + rng() * 0.44f);
                }
                else
                {
                    // Crisp pinpoint starlight dust
                    float ang = rng() * Mathf.PI * 2f;
                    float rad = 1.55f + Mathf.Pow(rng(), 1.15f) * 16.5f;
                    ps = new Vector4(Mathf.Cos(ang) * rad, Mathf.Sin(ang) * rad * 0.72f, rng() * 68f, 0.08f + rng() * 0.14f);
                    float c = rng();
                    tk = new Vector4(0.76f + 0.22f * c, 0.82f + 0.16f * c, 1.0f, rng() * 0.48f);
                }

                int b = i * 4;
                verts[b + 0] = new Vector3(-0.5f, -0.5f, 0f);
                verts[b + 1] = new Vector3( 0.5f, -0.5f, 0f);
                verts[b + 2] = new Vector3( 0.5f,  0.5f, 0f);
                verts[b + 3] = new Vector3(-0.5f,  0.5f, 0f);
                uv0[b + 0] = new Vector2(0f, 0f);
                uv0[b + 1] = new Vector2(1f, 0f);
                uv0[b + 2] = new Vector2(1f, 1f);
                uv0[b + 3] = new Vector2(0f, 1f);
                for (int k = 0; k < 4; k++) { uv1.Add(ps); uv2.Add(tk); }

                int t = i * 6;
                tris[t + 0] = b + 0; tris[t + 1] = b + 1; tris[t + 2] = b + 2;
                tris[t + 3] = b + 0; tris[t + 4] = b + 2; tris[t + 5] = b + 3;
            }

            var mesh = new Mesh { name = "WormholeSparklesAndStars" };
            mesh.vertices = verts;
            mesh.uv = uv0;
            mesh.SetUVs(1, uv1);
            mesh.SetUVs(2, uv2);
            mesh.triangles = tris;
            mesh.bounds = new Bounds(Vector3.zero, Vector3.one * 400f);
            return mesh;
        }

        /// <summary>1:1 port of ar/xr/objects/stage/openings/antigravity/noise.js makeCloudTexture().</summary>
        private static Texture2D CreateCloudNoiseTexture(int size)
        {
            uint s = 0x41a7e823u;
            float NextRng() { s = unchecked(s * 1664525u + 1013904223u); return s / 4294967296f; }

            float[] PeriodicFbm((int freq, float amp)[] octaves)
            {
                var outArr = new float[size * size];
                float ampSum = 0f;
                for (int o = 0; o < octaves.Length; o++)
                {
                    int freq = octaves[o].freq;
                    float amp = octaves[o].amp;
                    ampSum += amp;
                    var grid = new float[freq * freq];
                    for (int i = 0; i < grid.Length; i++) grid[i] = NextRng();
                    float step = size / (float)freq;
                    int mask = freq - 1;
                    for (int y = 0; y < size; y++)
                    {
                        int gy = Mathf.FloorToInt(y / step);
                        int ny = (gy + 1) & mask;
                        float fy = y / step - gy;
                        fy = fy * fy * (3f - 2f * fy);
                        for (int x = 0; x < size; x++)
                        {
                            int gx = Mathf.FloorToInt(x / step);
                            int nx = (gx + 1) & mask;
                            float fx = x / step - gx;
                            fx = fx * fx * (3f - 2f * fx);
                            float a = grid[gy * freq + gx] * (1f - fx) + grid[gy * freq + nx] * fx;
                            float b = grid[ny * freq + gx] * (1f - fx) + grid[ny * freq + nx] * fx;
                            outArr[y * size + x] += (a * (1f - fy) + b * fy) * amp;
                        }
                    }
                }
                for (int i = 0; i < outArr.Length; i++) outArr[i] /= ampSum;
                return outArr;
            }

            var baseN = PeriodicFbm(new[] { (4, 1.0f), (8, 0.55f), (16, 0.28f), (32, 0.14f) });
            var warpX = PeriodicFbm(new[] { (4, 1.0f), (8, 0.50f), (16, 0.25f) });
            var warpY = PeriodicFbm(new[] { (4, 1.0f), (8, 0.50f), (16, 0.25f) });
            var ridge = PeriodicFbm(new[] { (8, 1.0f), (16, 0.55f), (32, 0.30f), (64, 0.16f) });

            var px = new Color32[size * size];
            int maskN = size - 1;
            for (int y = 0; y < size; y++)
            {
                for (int x = 0; x < size; x++)
                {
                    int idx = y * size + x;
                    int ox = Mathf.RoundToInt((warpX[idx] - 0.5f) * size * 0.18f);
                    int oy = Mathf.RoundToInt((warpY[idx] - 0.5f) * size * 0.18f);
                    int wx = (x + ox) & maskN;
                    int wy = (y + oy) & maskN;
                    int wIdx = wy * size + wx;

                    float billow = Mathf.Clamp01(baseN[wIdx] * 1.25f - 0.12f);
                    float wisp = Mathf.Clamp01(1f - Mathf.Abs(ridge[wIdx] * 2f - 1f));
                    float phase = Mathf.Clamp01(0.5f * warpX[idx] + 0.5f * baseN[idx]);
                    float grain = Mathf.Clamp01(ridge[idx]);
                    px[idx] = new Color32(
                        (byte)Mathf.RoundToInt(billow * 255f),
                        (byte)Mathf.RoundToInt(wisp * 255f),
                        (byte)Mathf.RoundToInt(phase * 255f),
                        (byte)Mathf.RoundToInt(grain * 255f));
                }
            }

            var tex = new Texture2D(size, size, TextureFormat.RGBA32, true, true)
            {
                name = "WormholeCloudNoise",
                wrapMode = TextureWrapMode.Repeat,
                filterMode = FilterMode.Trilinear
            };
            tex.SetPixels32(px);
            tex.Apply(true, true);
            return tex;
        }

        /// <summary>1:1 port of ar/xr/objects/stage/openings/antigravity/noise.js makeSparkleTexture().</summary>
        private static Texture2D CreateDiffractionSparkleTexture(int size)
        {
            var px = new Color32[size * size];
            float half = (size - 1) * 0.5f;
            for (int y = 0; y < size; y++)
            {
                float dy = (y - half) / half;
                for (int x = 0; x < size; x++)
                {
                    float dx = (x - half) / half;
                    float r = Mathf.Sqrt(dx * dx + dy * dy);
                    float core = Mathf.Exp(-r * r * 26.0f);
                    float halo = Mathf.Exp(-r * r * 5.2f) * 0.34f;
                    float spikeH = Mathf.Exp(-Mathf.Abs(dy) * 28.0f) * Mathf.Exp(-Mathf.Abs(dx) * 3.1f);
                    float spikeV = Mathf.Exp(-Mathf.Abs(dx) * 28.0f) * Mathf.Exp(-Mathf.Abs(dy) * 3.1f);
                    float edge = Mathf.Max(0f, 1f - Mathf.Max(0f, (r - 0.72f) / 0.28f));
                    float v = Mathf.Clamp01((core + halo + (spikeH + spikeV) * 0.85f) * edge);
                    px[y * size + x] = new Color32(
                        (byte)Mathf.RoundToInt(v * 255f),
                        (byte)Mathf.RoundToInt(Mathf.Min(1f, v * 1.04f) * 255f),
                        (byte)Mathf.RoundToInt(Mathf.Min(1f, v * 1.12f) * 255f),
                        (byte)Mathf.RoundToInt(v * 255f));
                }
            }
            var tex = new Texture2D(size, size, TextureFormat.RGBA32, true, false)
            {
                name = "WormholeSparkle4Pt",
                wrapMode = TextureWrapMode.Clamp,
                filterMode = FilterMode.Trilinear
            };
            tex.SetPixels32(px);
            tex.Apply(true, true);
            return tex;
        }

        private static float SmoothStep(float e0, float e1, float x)
        {
            float t = Mathf.Clamp01((x - e0) / Mathf.Max(1e-5f, e1 - e0));
            return t * t * (3f - 2f * t);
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

        private float RaycastOpeningDistance(Ray ray, OpeningFrameState st)
        {
            float best = 10f;
            bool hitAny = false;
            if (st.InStandby && _plaqueGo != null && _plaqueGo.activeSelf && _plaqueCollider != null &&
                _plaqueCollider.Raycast(ray, out RaycastHit hPlaque, best))
            {
                best = hPlaque.distance;
                hitAny = true;
            }
            if (st.CanTurnCard && _bookGo != null && _bookGo.activeSelf && _bookCollider != null &&
                _bookCollider.Raycast(ray, out RaycastHit hBook, best))
            {
                best = hBook.distance;
                hitAny = true;
            }
            if (st.IsPrologueSkippable && _skipBtnGo != null && _skipBtnGo.activeSelf && _skipBtnCollider != null &&
                _skipBtnCollider.Raycast(ray, out RaycastHit hSkip, best))
            {
                best = hSkip.distance;
                hitAny = true;
            }
            return hitAny ? best : -1f;
        }
    }
}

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
    /// Executes at order +200 so camera-following elements (Skip button, Standby Plaque, Blackout Veil)
    /// always update in LateUpdate AFTER DesktopOrbitCamera / XrOriginRig (-50).
    /// </summary>
    [DefaultExecutionOrder(200)]
    public sealed class OpeningCeremonyController : MonoBehaviour
    {
        public Shader wormholeShader;
        public Shader simpleColorShader;

        public event Action OnPlaqueIgnited;
        public event Action OnSkipPrologueRequested;

        public bool CardFlipped => _flipbook.CurrentPage > 0;
        public bool PointerOverInteractiveOpening { get; private set; }
        public bool SkipButtonVisible { get; private set; }
        public int BookCurrentPage => _flipbook.CurrentPage;
        public int BookTotalPages => _flipbook.LeafCount;
        public bool BookIsFlipping => _flipbook.IsFlipping;
        public bool StarVaultVisible => _starVaultRoot != null && _starVaultRoot.activeSelf;
        public bool FolioBookVisible => _folioRoot != null && _folioRoot.activeSelf;
        public float PlaqueYawErrorDeg => _plaqueFollow.CurrentPose.YawErrorDeg;
        public float PlaqueDistanceMeters => _plaqueFollow.CurrentPose.DistanceToHead;
        public bool PlaqueFollowing => _plaqueFollow.CurrentPose.IsFollowing;
        public Vector3 PlaqueWorldPosition => _plaqueGo != null ? _plaqueGo.transform.position : Vector3.zero;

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

        // 20s Default & 24s Star Vault Dome + Double-Sided 3D Flipbook
        private sealed class FolioLeafEntry
        {
            public Transform Pivot;
            public GameObject FrontGo;
            public GameObject BackGo;
            public Canvas FrontCanvas;
            public Canvas BackCanvas;
            public CanvasGroup FrontGroup;
            public CanvasGroup BackGroup;
            public Text FrontEyebrow;
            public Text FrontTitle;
            public Text FrontBody;
            public Text BackEyebrow;
            public Text BackTitle;
            public Text BackBody;
        }

        private GameObject _starVaultRoot;
        private Material _vaultDomeMat;
        private Material _vaultGoldMat;
        private Material _vaultCrystalMat;
        private readonly List<Transform> _vaultCrystals = new List<Transform>();

        private GameObject _folioRoot;
        private BoxCollider _folioCollider;
        private Text _folioHintText;
        private Material _folioBoardMat;
        private Material _folioGoldMat;
        private readonly List<FolioLeafEntry> _folioLeaves = new List<FolioLeafEntry>(FlipbookStateMachine.DefaultLeafCount);
        private readonly FlipbookStateMachine _flipbook = new FlipbookStateMachine(FlipbookStateMachine.DefaultLeafCount);
        private readonly StandbyPlaqueFollowSolver _plaqueFollow = new StandbyPlaqueFollowSolver();
        private readonly UiFollowSmoothSolver _skipBtnFollow = new UiFollowSmoothSolver();
        private OpeningFrameState _lastOpeningState;
        private bool _hasOpeningState;
        private bool _wasInStandby;
        private bool _reducedMotion;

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

        private readonly List<Texture2D> _dynamicShowTextures = new List<Texture2D>();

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
            if (_vaultDomeMat != null) Destroy(_vaultDomeMat);
            if (_vaultGoldMat != null) Destroy(_vaultGoldMat);
            if (_vaultCrystalMat != null) Destroy(_vaultCrystalMat);
            if (_folioBoardMat != null) Destroy(_folioBoardMat);
            if (_folioGoldMat != null) Destroy(_folioGoldMat);
            ReleaseDynamicShowResources();
            for (int i = 0; i < _ownedMeshes.Count; i++)
                if (_ownedMeshes[i] != null) Destroy(_ownedMeshes[i]);
            _ownedMeshes.Clear();
            for (int i = 0; i < _ownedTextures.Count; i++)
                if (_ownedTextures[i] != null) Destroy(_ownedTextures[i]);
            _ownedTextures.Clear();
        }

        private void ReleaseDynamicShowResources()
        {
            if (_loadedPortraitTex != null)
            {
                Destroy(_loadedPortraitTex);
                _loadedPortraitTex = null;
            }
            for (int i = 0; i < _dynamicShowTextures.Count; i++)
            {
                if (_dynamicShowTextures[i] != null) Destroy(_dynamicShowTextures[i]);
            }
            _dynamicShowTextures.Clear();
        }

        public void SetReducedMotion(bool reducedMotion)
        {
            _reducedMotion = reducedMotion;
        }

        public void ConfigureForShow(ShowBlueprintModel bp, LuminaLanClient lanClient, CancellationToken ct)
        {
            ReleaseDynamicShowResources();
            _flipbook.Reset();
            _plaqueFollow.Invalidate();
            _wasInStandby = false;

            string title = !string.IsNullOrWhiteSpace(bp?.Title) ? bp.Title : "星穹首映";
            string stageName = LuminaUiHelper.GetStageDisplayName(bp?.StageId);
            string subUpper = !string.IsNullOrWhiteSpace(bp?.OpeningSubtitle)
                ? bp.OpeningSubtitle.Trim().ToUpperInvariant()
                : (bp?.StageId ?? "LUMINA").Replace('-', ' ').ToUpperInvariant();
            string artist = !string.IsNullOrWhiteSpace(bp?.ArtistName) ? bp.ArtistName : stageName;

            if (_plaqueTitle != null) _plaqueTitle.text = SpaceOutCjk(title);
            if (_plaqueSub != null) _plaqueSub.text = $"{subUpper}   ·   {artist}";
            if (_prologueTitleText != null) _prologueTitleText.text = SpaceOutCjk(title);
            if (_prologueSubText != null) _prologueSubText.text = subUpper;
            if (_jadeTitleText != null) _jadeTitleText.text = title;
            if (_jadeArtistText != null) _jadeArtistText.text = artist;

            PopulateFolioSpreadTexts(bp, title, stageName, subUpper, artist);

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

        private void PopulateFolioSpreadTexts(ShowBlueprintModel bp, string title, string stageName, string subUpper, string artist)
        {
            string p0Title = bp?.OpeningPages != null && bp.OpeningPages.Count > 0 && !string.IsNullOrWhiteSpace(bp.OpeningPages[0].Title)
                ? bp.OpeningPages[0].Title : "星 穹 序 章";
            string p0Body = bp?.OpeningPages != null && bp.OpeningPages.Count > 0 && !string.IsNullOrWhiteSpace(bp.OpeningPages[0].Body)
                ? bp.OpeningPages[0].Body
                : $"穿越星尘拱顶，步入《{title}》沉浸全息剧场。\n\n本场实景舞台：{stageName}\n请佩戴舒适，静候灯火亮台。";

            string p1Title = bp?.OpeningPages != null && bp.OpeningPages.Count > 1 && !string.IsNullOrWhiteSpace(bp.OpeningPages[1].Title)
                ? bp.OpeningPages[1].Title : "舞 美 与 演 员";
            string p1Body = bp?.OpeningPages != null && bp.OpeningPages.Count > 1 && !string.IsNullOrWhiteSpace(bp.OpeningPages[1].Body)
                ? bp.OpeningPages[1].Body
                : $"领衔演出：{artist}\n场景代码：{subUpper}\n\n支持 6DoF 自由移步观演、零射线眼动交互与裸手手势操控。";

            (string fEye, string fTit, string fBody, string bEye, string bTit, string bBody)[] spreads =
            {
                (
                    "L U M I N A  ·  S T A R   F O L I O",
                    $"《{title}》",
                    $"{subUpper}\n\n领衔：{artist}\n场馆：{stageName}\n\n✦  星穹首映纪念画册  ✦",
                    "P A G E   0 1  ·  P R O L O G U E",
                    p0Title,
                    p0Body
                ),
                (
                    "P A G E   0 2  ·  A R T I S T",
                    p1Title,
                    p1Body,
                    "P A G E   0 3  ·  S T A G E   C R A F T",
                    stageName,
                    "实时 4D 高斯泼溅渲染\n支持水面倒影、脚底融合、舞台氛围与多档画质实时切换。"
                ),
                (
                    "P A G E   0 4  ·  I N T E R A C T I O N",
                    "全息手势交互",
                    "• 响指：启幕 / 舞台音浪 / 蓄力候场\n• 横扫换装：全息扫描切换舞者\n• 双掌合捧：掌上舞者微缩\n• 双手成环：透视镜探索细节",
                    "P A G E   0 5  ·  C U R T A I N   C A L L",
                    "星 穹 铭 文",
                    "「光影流转，四维如诗」\n\n序章即将落幕，灯火即将为舞台点亮。"
                ),
                (
                    "P A G E   0 6  ·  O V E R T U R E",
                    SpaceOutCjk(title),
                    $"即将切入实景主舞台\n{stageName}\n\n点击「跳过序章」可即刻亮台。",
                    "L U M I N A  ·  F I N I S",
                    "✦  L U M I N A  ✦",
                    "星穹全息影院 · 双端原声剧场"
                )
            };

            for (int i = 0; i < _folioLeaves.Count && i < spreads.Length; i++)
            {
                var leaf = _folioLeaves[i];
                var s = spreads[i];
                if (leaf.FrontEyebrow != null) leaf.FrontEyebrow.text = s.fEye;
                if (leaf.FrontTitle != null) leaf.FrontTitle.text = s.fTit;
                if (leaf.FrontBody != null) leaf.FrontBody.text = s.fBody;
                if (leaf.BackEyebrow != null) leaf.BackEyebrow.text = s.bEye;
                if (leaf.BackTitle != null) leaf.BackTitle.text = s.bTit;
                if (leaf.BackBody != null) leaf.BackBody.text = s.bBody;
            }
        }

        public void HideAll()
        {
            PointerOverInteractiveOpening = false;
            SkipButtonVisible = false;
            _skipBtnHovered = false;
            _wasInStandby = false;
            _plaqueFollow.Invalidate();
            _flipbook.Reset();
            if (_blackoutVeil != null) _blackoutVeil.SetActive(false);
            if (_plaqueGo != null) _plaqueGo.SetActive(false);
            if (_tunnelRoot != null) _tunnelRoot.SetActive(false);
            _grottoRig?.Hide();
            if (_starVaultRoot != null) _starVaultRoot.SetActive(false);
            if (_folioRoot != null) _folioRoot.SetActive(false);
            if (_titleGo != null) _titleGo.SetActive(false);
            if (_jadeSignGo != null) _jadeSignGo.SetActive(false);
            if (_skipBtnGo != null) _skipBtnGo.SetActive(false);
            ReleaseDynamicShowResources();
        }

        public void FlipArtistCard() => FlipBookNext();

        public int FlipBookNext()
        {
            _flipbook.FlipNext();
            Debug.Log($"[Lumina.Opening] Star Folio flip next -> targetPage={_flipbook.TargetPage}/{_flipbook.LeafCount}");
            return _flipbook.TargetPage;
        }

        public int FlipBookPrev()
        {
            _flipbook.FlipPrevious();
            Debug.Log($"[Lumina.Opening] Star Folio flip prev -> targetPage={_flipbook.TargetPage}/{_flipbook.LeafCount}");
            return _flipbook.TargetPage;
        }

        public int FlipBookToPage(int page)
        {
            _flipbook.SetTargetPage(page, manual: true);
            Debug.Log($"[Lumina.Opening] Star Folio set targetPage={_flipbook.TargetPage}/{_flipbook.LeafCount}");
            return _flipbook.TargetPage;
        }

        public void UpdateOpening(OpeningFrameState st, XrInputAdapter input, float dt)
        {
            _lastOpeningState = st;
            _hasOpeningState = true;
            PointerOverInteractiveOpening = false;
            Ray ray = default;
            bool clicked = false;
            bool hasRay = input != null && input.TryResolveUiPointer(
                r => RaycastOpeningDistance(r, st), out ray, out clicked, out _);

            // 1. Deep Cosmic Void / Theater Blackout Veil (position finalized in LateUpdate(+200) post-camera)
            if (_blackoutVeil != null && _blackoutMat != null)
            {
                float targetDark = Mathf.Max(st.Darkness, st.TunnelAlpha * 0.96f);
                if (st.HasPrologue && !st.IsAntigravityPrologue && st.VaultAlpha > 0.01f)
                {
                    targetDark *= 1f - Mathf.Clamp01(st.VaultAlpha);
                }
                bool showVeil = targetDark > 0.01f;
                if (_blackoutVeil.activeSelf != showVeil) _blackoutVeil.SetActive(showVeil);
                if (showVeil)
                {
                    float alpha = st.InStandby ? Mathf.Clamp01(targetDark * 0.62f) : Mathf.Clamp01(targetDark * 0.96f);
                    _blackoutMat.color = new Color(0.006f, 0.008f, 0.022f, alpha);
                }
            }

            // 2. Borderless Luminous Calligraphic Standby Plaque (6DoF pose finalized in LateUpdate(+200) post-camera)
            if (_plaqueGo != null)
            {
                bool showPlaque = st.PlaqueVisible && st.PlaqueOpacity > 0.01f;
                if (_plaqueGo.activeSelf != showPlaque) _plaqueGo.SetActive(showPlaque);
                if (showPlaque)
                {
                    float baseScale = 2.66f / 1400f;
                    _plaqueGo.transform.localScale = Vector3.one * (baseScale * (1f + st.PlaqueDissolve * 0.08f));
                    if (_plaqueGroup != null) _plaqueGroup.alpha = st.PlaqueOpacity;

                    float breath = _reducedMotion ? 0.85f : (0.66f + 0.34f * Mathf.Sin(Time.time * 1.7f));
                    if (_plaqueCta != null)
                        _plaqueCta.color = new Color(0.95f, 0.82f, 0.56f, breath);
                    if (_plaqueStarGlow != null)
                        _plaqueStarGlow.color = new Color(1.0f, 0.72f, 0.34f, 0.28f + 0.35f * breath);

                    if (st.InStandby && hasRay && _plaqueCollider != null && _plaqueCollider.Raycast(ray, out RaycastHit plaqueHit, 8f))
                    {
                        PointerOverInteractiveOpening = true;
                        input?.ReportInteractiveHover("opening:plaque", plaqueHit.point, plaqueHit.distance);
                        if (_plaqueCta != null)
                            _plaqueCta.color = new Color(1.0f, 0.92f, 0.68f, 1.0f);
                        if (clicked) OnPlaqueIgnited?.Invoke();
                    }
                }
                else if (!st.InStandby)
                {
                    _plaqueFollow.Invalidate();
                }
            }

            // 3. Prologue Variants:
            //    - 18s antigravity: Volumetric Wormhole Tunnel + Sunlit Rocky Cavern (AntigravityGrottoRig)
            //    - 20s default: Compact Nebula Portal -> Star Vault Dome + Double-Sided 3D Flipbook
            //    - 24s codex/codebuddy: Extended Wormhole Flight -> Cavern + Star Vault + Double-Sided 3D Flipbook
            Vector3 vrAnchorOffset = Vector3.zero;
            if (Camera.main != null && XRSettings.isDeviceActive)
            {
                Vector3 camP = Camera.main.transform.position;
                vrAnchorOffset = new Vector3(camP.x, camP.y - 1.55f, camP.z + 4.2f);
            }

            if (st.HasPrologue && st.IsAntigravityPrologue)
            {
                if (_starVaultRoot != null && _starVaultRoot.activeSelf) _starVaultRoot.SetActive(false);
                AntigravityGrottoRig.TimelineSample tl = AntigravityGrottoRig.Sample(st.PrologueTimeSec);
                UpdateAntigravityTunnelAndGrotto(tl, vrAnchorOffset);
            }
            else if (st.HasPrologue && st.IsDefaultPrologue)
            {
                // 20s default: short nebula portal (1.15..5.60s) -> Star Vault Dome (4.85..18.60s) + Double-Sided Folio
                _grottoRig?.Hide();
                UpdateExpressStyleTunnel(st.TunnelAlpha, st.TunnelProgress, st.TunnelImpactBurst, vrAnchorOffset);
                UpdateStarVaultDome(st.VaultAlpha, vrAnchorOffset, Time.time);
            }
            else if (st.HasPrologue && st.Is24sVariantPrologue)
            {
                // 24s codex/codebuddy: extended flight (1.60..12.60s) -> cavern arrival + star vault (10.0..22.3s) + double-sided folio (11.8..19.8s)
                float mappedGrottoT = st.PrologueTimeSec < 12.6f
                    ? st.PrologueTimeSec * (11.2f / 12.6f)
                    : 11.2f + Mathf.Clamp01((st.PrologueTimeSec - 12.6f) / 9.7f) * 4.4f;
                AntigravityGrottoRig.TimelineSample tl = AntigravityGrottoRig.Sample(mappedGrottoT);
                tl.GrottoAlpha *= Mathf.Clamp01(st.VaultAlpha * 1.1f);
                tl.BeamAlpha *= Mathf.Clamp01(st.VaultAlpha * 0.9f);
                UpdateAntigravityTunnelAndGrotto(tl, vrAnchorOffset);
                UpdateStarVaultDome(st.VaultAlpha * 0.72f, vrAnchorOffset, Time.time);
            }
            else
            {
                _grottoRig?.Hide();
                if (_starVaultRoot != null && _starVaultRoot.activeSelf) _starVaultRoot.SetActive(false);
                if (st.TunnelAlpha <= 0.004f && st.TunnelImpactBurst <= 0.004f)
                {
                    if (_tunnelRoot != null && _tunnelRoot.activeSelf) _tunnelRoot.SetActive(false);
                }
                else
                {
                    UpdateExpressStyleTunnel(st.TunnelAlpha, st.TunnelProgress, st.TunnelImpactBurst, vrAnchorOffset);
                }
            }

            // 4. Double-Sided 3D Hinged Star Folio Flipbook (20s default & 24s codex/codebuddy)
            UpdateDoubleSidedFolio(st, input, hasRay, ray, clicked, dt, vrAnchorOffset);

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
            UpdateSkipPrologueButton(st, hasRay, ray, clicked, input);
        }

        private void UpdateAntigravityTunnelAndGrotto(in AntigravityGrottoRig.TimelineSample tl, Vector3 vrAnchorOffset)
        {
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
            _grottoRig?.Update(tl, gain: 1.15f, vrAnchorOffset);
        }

        private void UpdateExpressStyleTunnel(float tunnelAlpha, float tunnelProgress, float burst, Vector3 vrAnchorOffset)
        {
            if (_tunnelRoot == null) return;
            bool showTunnel = tunnelAlpha > 0.004f || burst > 0.004f;
            if (_tunnelRoot.activeSelf != showTunnel) _tunnelRoot.SetActive(showTunnel);
            if (!showTunnel) return;

            _tunnelRoot.transform.position = vrAnchorOffset;
            float p = Mathf.Clamp01(tunnelProgress);
            float openProg = SmoothStep(0.02f, 0.34f, p);
            float partProg = SmoothStep(0.70f, 0.99f, p);
            float speedNorm = Mathf.Clamp01(SmoothStep(0.05f, 0.35f, p) * (1f - SmoothStep(0.68f, 0.98f, p)));
            float speed = 10f + 56f * speedNorm;
            float travel = p * 210f + Time.time * 4.5f;
            float rushAlpha = tunnelAlpha * (0.35f + 0.95f * speedNorm);

            if (_nebulaMat != null)
            {
                _nebulaMat.SetFloat(IdTravel, travel);
                _nebulaMat.SetFloat(IdSpeedNorm, speedNorm);
                _nebulaMat.SetFloat(IdClock, Time.time);
                _nebulaMat.SetFloat(IdNebulaAlpha, tunnelAlpha * 1.05f);
                _nebulaMat.SetFloat(IdOpenProgress, openProg);
                _nebulaMat.SetFloat(IdPartProgress, partProg);
                _nebulaMat.SetFloat(IdGain, 1.20f + burst * 0.8f);
            }
            if (_streakMat != null)
            {
                _streakMat.SetFloat(IdFiniteWave, 0.0f);
                _streakMat.SetFloat(IdTravel, travel * 1.25f);
                _streakMat.SetFloat(IdSpeed, speed);
                _streakMat.SetFloat(IdAlpha, rushAlpha);
                _streakMat.SetFloat(IdGain, 1.35f + burst * 0.6f);
            }
            if (_sparkleMat != null)
            {
                _sparkleMat.SetFloat(IdTravel, travel);
                _sparkleMat.SetFloat(IdClock, Time.time);
                _sparkleMat.SetFloat(IdAlpha, Mathf.Max(tunnelAlpha, burst));
                _sparkleMat.SetFloat(IdBurst, burst + 0.25f * speedNorm);
                _sparkleMat.SetFloat(IdGain, 1.2f);
            }
        }

        private void UpdateStarVaultDome(float vaultAlpha, Vector3 vrAnchorOffset, float clockSec)
        {
            if (_starVaultRoot == null) return;
            bool show = vaultAlpha > 0.004f;
            if (_starVaultRoot.activeSelf != show) _starVaultRoot.SetActive(show);
            if (!show) return;

            _starVaultRoot.transform.position = vrAnchorOffset;
            if (_vaultDomeMat != null)
            {
                _vaultDomeMat.SetFloat(IdClock, _reducedMotion ? 0f : clockSec);
                _vaultDomeMat.SetFloat(IdGain, Mathf.Clamp01(vaultAlpha));
            }
            if (_vaultGoldMat != null)
            {
                _vaultGoldMat.color = new Color(0.92f * vaultAlpha, 0.76f * vaultAlpha, 0.44f * vaultAlpha, vaultAlpha);
            }
            if (_vaultCrystalMat != null)
            {
                _vaultCrystalMat.color = new Color(0.68f * vaultAlpha, 0.84f * vaultAlpha, 1.0f * vaultAlpha, 0.72f * vaultAlpha);
            }
            for (int i = 0; i < _vaultCrystals.Count; i++)
            {
                Transform c = _vaultCrystals[i];
                if (c == null) continue;
                float phase = i * 2.41f;
                float side = (i % 2 == 0) ? 1f : -1f;
                float baseY = 0.85f + (i * 0.37f) % 1.85f;
                float bob = _reducedMotion ? 0f : Mathf.Sin(clockSec * 0.85f + phase) * 0.06f;
                c.localPosition = new Vector3(
                    side * (1.88f + 0.56f * Mathf.Cos(i * 2.17f)),
                    baseY + bob,
                    -1.45f + 0.72f * Mathf.Sin(i * 1.73f));
                if (!_reducedMotion)
                    c.localRotation = Quaternion.Euler(14f * i + clockSec * 12f, 38f * i + clockSec * 18f, 9f * i);
            }
        }

        private void UpdateDoubleSidedFolio(
            OpeningFrameState st,
            XrInputAdapter input,
            bool hasRay,
            Ray ray,
            bool clicked,
            float dt,
            Vector3 vrAnchorOffset)
        {
            if (_folioRoot == null) return;
            bool showBook = st.BookAlpha > 0.01f;
            if (_folioRoot.activeSelf != showBook) _folioRoot.SetActive(showBook);
            if (!showBook) return;

            // Keyboard left/right arrows also turn double-sided book pages interactively
            if (st.CanTurnCard && input != null)
            {
                if (input.PageNextPressed) FlipBookNext();
                else if (input.PagePrevPressed) FlipBookPrev();
            }

            _flipbook.Update(dt, st.BookAutoProgress, _reducedMotion);

            float hoverY = _reducedMotion ? 0f : Mathf.Sin(Time.time * 1.35f) * 0.025f;
            float arrivalScale = Mathf.Lerp(0.72f, 1.0f, SmoothStep(0f, 0.85f, st.BookAlpha));
            _folioRoot.transform.position = vrAnchorOffset + new Vector3(0f, 1.44f + hoverY, -2.28f);
            _folioRoot.transform.localScale = Vector3.one * arrivalScale;
            float swayYaw = _reducedMotion ? 0f : Mathf.Sin(Time.time * 0.65f) * 3.2f;
            _folioRoot.transform.localRotation = Quaternion.Euler(-7f, swayYaw, 0f);

            int count = _folioLeaves.Count;
            // Find topmost resting right leaf (smallest i with angle < 1 deg) and topmost resting left leaf (largest i with angle > 179 deg)
            int topRightResting = count;
            int topLeftResting = -1;
            for (int i = 0; i < count; i++)
            {
                float a = _flipbook.GetLeafAngleDeg(i);
                if (a <= 1f && i < topRightResting) topRightResting = i;
                if (a >= 179f && i > topLeftResting) topLeftResting = i;
            }

            for (int i = 0; i < count; i++)
            {
                var leaf = _folioLeaves[i];
                float angle = _flipbook.GetLeafAngleDeg(i);
                float p = _flipbook.GetLeafSmoothProgress(i);
                bool flipping = angle > 1f && angle < 179f;
                bool frontSide = angle <= 90f;

                // Show flipping leaves + the topmost leaf on each stack (and the leaf directly beneath a flipping leaf)
                bool showFront = frontSide && (flipping || i == topRightResting || (i == topRightResting + 1 && _flipbook.IsFlipping));
                bool showBack = !frontSide && (flipping || i == topLeftResting || (i == topLeftResting - 1 && _flipbook.IsFlipping));

                // Smoothly interpolate page stack depth so turned and unturned leaves never Z-fight
                float zRight = -0.005f * (count - 1 - i) - 0.006f;
                float zLeft = -0.005f * i - 0.006f;
                float zLift = -Mathf.Sin(p * Mathf.PI) * 0.036f;
                leaf.Pivot.localPosition = new Vector3(0f, 0f, Mathf.Lerp(zRight, zLeft, p) + zLift);
                leaf.Pivot.localRotation = Quaternion.Euler(0f, angle, 0f);

                if (leaf.FrontCanvas != null)
                    leaf.FrontCanvas.sortingOrder = flipping ? 32 : (20 + (count - 1 - i));
                if (leaf.BackCanvas != null)
                    leaf.BackCanvas.sortingOrder = flipping ? 32 : (20 + i);

                if (leaf.FrontGo != null && leaf.FrontGo.activeSelf != showFront)
                    leaf.FrontGo.SetActive(showFront);
                if (leaf.BackGo != null && leaf.BackGo.activeSelf != showBack)
                    leaf.BackGo.SetActive(showBack);

                if (leaf.FrontGroup != null) leaf.FrontGroup.alpha = st.BookAlpha;
                if (leaf.BackGroup != null) leaf.BackGroup.alpha = st.BookAlpha;
            }

            if (_folioHintText != null)
            {
                string pageTxt = $"第 {_flipbook.CurrentPage + 1} / {_flipbook.LeafCount + 1} 跨页";
                _folioHintText.text = st.CanTurnCard
                    ? $"{pageTxt}  ·  点击画册或按 ← / → 翻页"
                    : $"L U M I N A  星 穹 画 册  ·  {pageTxt}";
            }

            if (st.CanTurnCard && hasRay && _folioCollider != null && _folioCollider.Raycast(ray, out RaycastHit folioHit, 8f))
            {
                PointerOverInteractiveOpening = true;
                input?.ReportInteractiveHover("opening:folio", folioHit.point, folioHit.distance);
                if (clicked) FlipBookNext();
            }
        }

        private void UpdateSkipPrologueButton(OpeningFrameState st, bool hasRay, Ray ray, bool clicked, XrInputAdapter input = null)
        {
            if (_skipBtnGo == null) return;
            bool showSkip = st.IsPrologueSkippable && Camera.main != null;
            SkipButtonVisible = showSkip;
            if (_skipBtnGo.activeSelf != showSkip)
            {
                _skipBtnGo.SetActive(showSkip);
                if (!showSkip) _skipBtnFollow.Reset();
            }
            if (!showSkip)
            {
                _skipBtnHovered = false;
                return;
            }

            float remSec = Mathf.Max(1f, Mathf.Ceil(st.PrologueDurationSec - st.PrologueTimeSec));
            if (_skipBtnLabel != null)
            {
                _skipBtnLabel.text = XRSettings.isDeviceActive
                    ? $"跳过序章 ({remSec:F0}s)  ⏭"
                    : $"跳过序章 ({remSec:F0}s)  [Enter]";
            }

            RaycastHit skipHit = default;
            bool hit = hasRay && _skipBtnCollider != null && _skipBtnCollider.Raycast(ray, out skipHit, 5f);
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

            if (_skipBtnBg != null)
            {
                float targetScale = hit ? 1.06f : 1.0f;
                float next = Mathf.Lerp(_skipBtnBg.rectTransform.localScale.x, targetScale, 1f - Mathf.Exp(-Mathf.Clamp(Time.unscaledDeltaTime, 0.001f, 0.1f) * 18f));
                _skipBtnBg.rectTransform.localScale = new Vector3(next, next, 1f);
                if (_skipBtnLabel != null)
                    _skipBtnLabel.rectTransform.localScale = new Vector3(next, next, 1f);
            }

            if (hit)
            {
                PointerOverInteractiveOpening = true;
                input?.ReportInteractiveHover("opening:skip", skipHit.point, skipHit.distance);
                if (clicked)
                {
                    OnSkipPrologueRequested?.Invoke();
                }
            }
        }

        /// <summary>
        /// Post-camera LateUpdate(+200): finalizes BlackoutVeil, StandbyPlaque, and SkipPrologue button poses
        /// strictly AFTER DesktopOrbitCamera / XrOriginRig (-50) update Camera.main, eliminating 1-frame jitter.
        /// </summary>
        private void LateUpdate()
        {
            if (!_hasOpeningState || Camera.main == null) return;
            Transform camT = Camera.main.transform;
            float dt = Time.unscaledDeltaTime;

            if (_blackoutVeil != null && _blackoutVeil.activeSelf)
            {
                _blackoutVeil.transform.position = camT.position;
            }

            if (_plaqueGo != null && _plaqueGo.activeSelf)
            {
                var headP = new Float3(camT.position.x, camT.position.y, camT.position.z);
                var headF = new Float3(camT.forward.x, camT.forward.y, camT.forward.z);
                if (_lastOpeningState.InStandby && !_wasInStandby)
                {
                    _plaqueFollow.Reset(headP, headF);
                }
                StandbyPlaquePose pose = _plaqueFollow.Update(headP, headF, dt, _reducedMotion);
                float lift = _lastOpeningState.PlaqueDissolve * 0.35f;
                _plaqueGo.transform.position = new Vector3(pose.Position.X, pose.Position.Y + lift, pose.Position.Z);
                _plaqueGo.transform.rotation = Quaternion.Euler(1.7f, pose.YawDeg, 0f);
                _wasInStandby = _lastOpeningState.InStandby;
            }
            else
            {
                _wasInStandby = _lastOpeningState.InStandby;
            }

            if (SkipButtonVisible && _skipBtnGo != null && _skipBtnGo.activeSelf)
            {
                float dist = XRSettings.isDeviceActive ? 1.15f : 1.20f;
                Vector3 off = camT.forward * dist
                    + camT.right * (XRSettings.isDeviceActive ? 0.28f : 0.36f)
                    - camT.up * (XRSettings.isDeviceActive ? 0.20f : 0.22f);
                float targetDist = off.magnitude;
                Vector3 dir = off / Mathf.Max(1e-4f, targetDist);
                UiFollowPose pose = _skipBtnFollow.Step(
                    new Float3(camT.position.x, camT.position.y, camT.position.z),
                    new Float3(dir.x, dir.y, dir.z),
                    targetDist,
                    new Float3(camT.up.x, camT.up.y, camT.up.z),
                    dt,
                    XRSettings.isDeviceActive ? UiFollowSmoothSolver.DefaultVrStiffness : UiFollowSmoothSolver.DefaultDesktopStiffness,
                    _reducedMotion);
                _skipBtnGo.transform.position = new Vector3(pose.Position.X, pose.Position.Y, pose.Position.Z);
                _skipBtnGo.transform.rotation = Quaternion.LookRotation(
                    new Vector3(pose.Forward.X, pose.Forward.Y, pose.Forward.Z),
                    new Vector3(pose.Up.X, pose.Up.Y, pose.Up.Z));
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

            // 3B. Star Vault Sanctuary Dome + Oculus + Floating Prism Crystals (for 20s default & 24s codex openings)
            BuildStarVaultDome();

            // 4. Double-Sided 3D Hinged Star Folio Flipbook (front/back real 3D turning leaves)
            BuildDoubleSidedStarFolio(taperRuleTex);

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
            // Ergonomic invisible hit-slop (+16% W, +24% H) for effortless eye-gaze targeting
            _skipBtnCollider.size = new Vector3(672f, 208f, 48f);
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

        private void BuildStarVaultDome()
        {
            _starVaultRoot = new GameObject("StarVaultSanctuaryDome");
            _starVaultRoot.transform.SetParent(_root.transform, false);

            Shader domeSh = Shader.Find("Lumina/CinemaDome");
            if (domeSh != null)
            {
                var dome = GameObject.CreatePrimitive(PrimitiveType.Sphere);
                dome.name = "VaultCelestialSphere";
                Destroy(dome.GetComponent<Collider>());
                dome.transform.SetParent(_starVaultRoot.transform, false);
                dome.transform.localPosition = new Vector3(0f, 1.4f, -4.2f);
                dome.transform.localScale = Vector3.one * 34f;
                _vaultDomeMat = new Material(domeSh);
                _vaultDomeMat.SetFloat(IdGain, 1f);
                dome.GetComponent<Renderer>().sharedMaterial = _vaultDomeMat;
            }

            Shader solidSh = simpleColorShader ?? Shader.Find("Sprites/Default");
            if (solidSh != null)
            {
                _vaultGoldMat = new Material(solidSh) { color = new Color(0.92f, 0.76f, 0.44f, 1f) };
                _vaultGoldMat.SetFloat("_Lit", 0.55f);

                // Overhead celestial oculus arch ring
                const int segs = 36;
                const float r = 3.85f;
                float segLen = 2f * Mathf.PI * r / segs;
                var oculusRoot = new GameObject("VaultOculusRing").transform;
                oculusRoot.SetParent(_starVaultRoot.transform, false);
                oculusRoot.localPosition = new Vector3(0f, 4.45f, -2.6f);
                for (int i = 0; i < segs; i++)
                {
                    float a = (i / (float)segs) * Mathf.PI * 2f;
                    var seg = GameObject.CreatePrimitive(PrimitiveType.Cube);
                    Destroy(seg.GetComponent<Collider>());
                    seg.transform.SetParent(oculusRoot, false);
                    seg.transform.localPosition = new Vector3(Mathf.Sin(a) * r, 0f, Mathf.Cos(a) * r);
                    seg.transform.localRotation = Quaternion.Euler(0f, a * Mathf.Rad2Deg, 0f);
                    seg.transform.localScale = new Vector3(segLen * 1.05f, 0.08f, 0.14f);
                    seg.GetComponent<Renderer>().sharedMaterial = _vaultGoldMat;
                }

                // 12 flanking iridescent prism fragments (aligned with intro-gallery.js)
                _vaultCrystalMat = new Material(solidSh) { color = new Color(0.68f, 0.84f, 1.0f, 0.72f) };
                _vaultCrystalMat.SetFloat("_Lit", 0.85f);
                for (int i = 0; i < 12; i++)
                {
                    var shard = GameObject.CreatePrimitive(PrimitiveType.Cube);
                    shard.name = $"VaultPrism_{i}";
                    Destroy(shard.GetComponent<Collider>());
                    shard.transform.SetParent(_starVaultRoot.transform, false);
                    float s = 0.036f + 0.018f * Mathf.Sin(i * 2.1f);
                    shard.transform.localScale = new Vector3(s, s * 3.4f, s * 0.72f);
                    shard.GetComponent<Renderer>().sharedMaterial = _vaultCrystalMat;
                    _vaultCrystals.Add(shard.transform);
                }
            }

            _starVaultRoot.SetActive(false);
        }

        private void BuildDoubleSidedStarFolio(Texture2D taperRuleTex)
        {
            const float leafW = 0.56f;
            const float leafH = 0.74f;
            const int pxW = 560;
            const int pxH = 740;

            Texture2D frontPageTex = CreateHairlineGlassCard(512, 682,
                LuminaUiHelper.Hex(0x13203A, 1.00f),
                LuminaUiHelper.Hex(0x0A1122, 1.00f),
                LuminaUiHelper.Hex(0xECCB88, 0.92f), 18f, 3.2f);
            Texture2D backPageTex = CreateHairlineGlassCard(512, 682,
                LuminaUiHelper.Hex(0x1C172B, 1.00f),
                LuminaUiHelper.Hex(0x0E0B18, 1.00f),
                LuminaUiHelper.Hex(0xA6DDF0, 0.88f), 18f, 3.2f);
            Texture2D hintPillTex = LuminaUiHelper.CreateRoundedPillTexture(
                512, 72,
                LuminaUiHelper.Hex(0x12192A, 0.90f),
                LuminaUiHelper.Hex(0x080D18, 0.94f),
                LuminaUiHelper.Hex(0xF4D6A1, 0.68f), 0.44f);
            _ownedTextures.Add(frontPageTex);
            _ownedTextures.Add(backPageTex);
            _ownedTextures.Add(hintPillTex);

            _folioRoot = new GameObject("DoubleSidedStarFolio");
            _folioRoot.transform.SetParent(_root.transform, false);

            // Physical leather+gold hardcover boards and central gilded spine
            Shader solidSh = simpleColorShader ?? Shader.Find("Sprites/Default");
            if (solidSh != null)
            {
                _folioBoardMat = new Material(solidSh) { color = new Color(0.055f, 0.072f, 0.135f, 1f) };
                _folioBoardMat.SetFloat("_Lit", 0.65f);
                _folioGoldMat = new Material(solidSh) { color = new Color(0.91f, 0.74f, 0.40f, 1f) };
                _folioGoldMat.SetFloat("_Lit", 0.75f);

                var leftBoard = GameObject.CreatePrimitive(PrimitiveType.Cube);
                leftBoard.name = "FolioLeftCover";
                Destroy(leftBoard.GetComponent<Collider>());
                leftBoard.transform.SetParent(_folioRoot.transform, false);
                leftBoard.transform.localPosition = new Vector3(-(leafW * 0.5f + 0.015f), 0f, 0.016f);
                leftBoard.transform.localScale = new Vector3(leafW + 0.03f, leafH + 0.04f, 0.016f);
                leftBoard.GetComponent<Renderer>().sharedMaterial = _folioBoardMat;

                var rightBoard = GameObject.CreatePrimitive(PrimitiveType.Cube);
                rightBoard.name = "FolioRightCover";
                Destroy(rightBoard.GetComponent<Collider>());
                rightBoard.transform.SetParent(_folioRoot.transform, false);
                rightBoard.transform.localPosition = new Vector3(leafW * 0.5f + 0.015f, 0f, 0.016f);
                rightBoard.transform.localScale = new Vector3(leafW + 0.03f, leafH + 0.04f, 0.016f);
                rightBoard.GetComponent<Renderer>().sharedMaterial = _folioBoardMat;

                var spine = GameObject.CreatePrimitive(PrimitiveType.Cylinder);
                spine.name = "FolioGildedSpine";
                Destroy(spine.GetComponent<Collider>());
                spine.transform.SetParent(_folioRoot.transform, false);
                spine.transform.localPosition = new Vector3(0f, 0f, 0.012f);
                spine.transform.localScale = new Vector3(0.032f, (leafH + 0.05f) * 0.5f, 0.032f);
                spine.GetComponent<Renderer>().sharedMaterial = _folioGoldMat;
            }

            // Build 4 hinged double-sided leaves (each leaf has independent Front and Back 3D canvases!)
            _folioLeaves.Clear();
            for (int i = 0; i < FlipbookStateMachine.DefaultLeafCount; i++)
            {
                var pivotGo = new GameObject($"FolioLeafPivot_{i}");
                pivotGo.transform.SetParent(_folioRoot.transform, false);

                // Front face (visible when leaf angle in [0, 90] deg)
                var frontGo = new GameObject($"Leaf_{i}_Front", typeof(RectTransform), typeof(Canvas), typeof(CanvasGroup));
                frontGo.transform.SetParent(pivotGo.transform, false);
                frontGo.transform.localPosition = new Vector3(leafW * 0.5f, 0f, -0.002f);
                frontGo.transform.localRotation = Quaternion.identity;
                var frontCanvas = frontGo.GetComponent<Canvas>();
                frontCanvas.renderMode = RenderMode.WorldSpace;
                frontCanvas.sortingOrder = 20 + i;
                var frt = frontGo.GetComponent<RectTransform>();
                frt.sizeDelta = new Vector2(pxW, pxH);
                frt.localScale = Vector3.one * (leafW / pxW);
                var fGroup = frontGo.GetComponent<CanvasGroup>();

                LuminaUiHelper.AddUiRawImage(frontGo.transform, "Bg", frontPageTex, Color.white,
                    Vector2.zero, Vector2.one, Vector2.zero, Vector2.zero);
                LuminaUiHelper.AddUiRawImage(frontGo.transform, "Rule", taperRuleTex, Color.white,
                    new Vector2(0.14f, 0.77f), new Vector2(0.86f, 0.780f), Vector2.zero, Vector2.zero);
                var fEye = LuminaUiHelper.AddUiText(frontGo.transform, "Eyebrow", "L U M I N A", 20,
                    LuminaUiHelper.Hex(0xF0D292), TextAnchor.MiddleCenter,
                    new Vector2(0.06f, 0.81f), new Vector2(0.94f, 0.90f), Vector2.zero, Vector2.zero, FontStyle.Bold);
                var fTitle = LuminaUiHelper.AddUiText(frontGo.transform, "Title", "星穹画册", 46,
                    LuminaUiHelper.Hex(0xFFFAF0), TextAnchor.MiddleCenter,
                    new Vector2(0.06f, 0.58f), new Vector2(0.94f, 0.75f), Vector2.zero, Vector2.zero, FontStyle.Bold);
                var fBody = LuminaUiHelper.AddUiText(frontGo.transform, "Body", "", 24,
                    LuminaUiHelper.Hex(0xD8E4F6), TextAnchor.UpperCenter,
                    new Vector2(0.09f, 0.14f), new Vector2(0.91f, 0.55f), Vector2.zero, Vector2.zero);
                fBody.horizontalOverflow = HorizontalWrapMode.Wrap;
                fBody.verticalOverflow = VerticalWrapMode.Truncate;
                LuminaUiHelper.AddUiText(frontGo.transform, "PageNum", $"F · {i * 2 + 1:D2}", 20,
                    LuminaUiHelper.Hex(0xC9B080), TextAnchor.MiddleRight,
                    new Vector2(0.60f, 0.04f), new Vector2(0.92f, 0.11f), Vector2.zero, Vector2.zero);

                // Back face (rotated 180 deg around Y, visible when leaf angle in (90, 180] deg)
                var backGo = new GameObject($"Leaf_{i}_Back", typeof(RectTransform), typeof(Canvas), typeof(CanvasGroup));
                backGo.transform.SetParent(pivotGo.transform, false);
                backGo.transform.localPosition = new Vector3(leafW * 0.5f, 0f, 0.002f);
                backGo.transform.localRotation = Quaternion.Euler(0f, 180f, 0f);
                var backCanvas = backGo.GetComponent<Canvas>();
                backCanvas.renderMode = RenderMode.WorldSpace;
                backCanvas.sortingOrder = 20 + i;
                var brt = backGo.GetComponent<RectTransform>();
                brt.sizeDelta = new Vector2(pxW, pxH);
                brt.localScale = Vector3.one * (leafW / pxW);
                var bGroup = backGo.GetComponent<CanvasGroup>();

                LuminaUiHelper.AddUiRawImage(backGo.transform, "Bg", backPageTex, Color.white,
                    Vector2.zero, Vector2.one, Vector2.zero, Vector2.zero);
                LuminaUiHelper.AddUiRawImage(backGo.transform, "Rule", taperRuleTex, new Color(0.75f, 0.92f, 1f, 0.85f),
                    new Vector2(0.14f, 0.77f), new Vector2(0.86f, 0.780f), Vector2.zero, Vector2.zero);
                var bEye = LuminaUiHelper.AddUiText(backGo.transform, "Eyebrow", "S P R E A D", 20,
                    LuminaUiHelper.Hex(0xA4E0F5), TextAnchor.MiddleCenter,
                    new Vector2(0.06f, 0.81f), new Vector2(0.94f, 0.90f), Vector2.zero, Vector2.zero, FontStyle.Bold);
                var bTitle = LuminaUiHelper.AddUiText(backGo.transform, "Title", "序章", 44,
                    LuminaUiHelper.Hex(0xFFF6E0), TextAnchor.MiddleCenter,
                    new Vector2(0.06f, 0.58f), new Vector2(0.94f, 0.75f), Vector2.zero, Vector2.zero, FontStyle.Bold);
                var bBody = LuminaUiHelper.AddUiText(backGo.transform, "Body", "", 24,
                    LuminaUiHelper.Hex(0xDCEAF8), TextAnchor.UpperCenter,
                    new Vector2(0.09f, 0.14f), new Vector2(0.91f, 0.55f), Vector2.zero, Vector2.zero);
                bBody.horizontalOverflow = HorizontalWrapMode.Wrap;
                bBody.verticalOverflow = VerticalWrapMode.Truncate;
                LuminaUiHelper.AddUiText(backGo.transform, "PageNum", $"B · {i * 2 + 2:D2}", 20,
                    LuminaUiHelper.Hex(0x98C4DA), TextAnchor.MiddleLeft,
                    new Vector2(0.08f, 0.04f), new Vector2(0.40f, 0.11f), Vector2.zero, Vector2.zero);
                backGo.SetActive(false);

                _folioLeaves.Add(new FolioLeafEntry
                {
                    Pivot = pivotGo.transform,
                    FrontGo = frontGo,
                    BackGo = backGo,
                    FrontCanvas = frontCanvas,
                    BackCanvas = backCanvas,
                    FrontGroup = fGroup,
                    BackGroup = bGroup,
                    FrontEyebrow = fEye,
                    FrontTitle = fTitle,
                    FrontBody = fBody,
                    BackEyebrow = bEye,
                    BackTitle = bTitle,
                    BackBody = bBody
                });
            }

            // Bottom floating interactive hint bar below the open folio
            var hintGo = new GameObject("FolioHintBar", typeof(RectTransform), typeof(Canvas));
            hintGo.transform.SetParent(_folioRoot.transform, false);
            hintGo.transform.localPosition = new Vector3(0f, -(leafH * 0.5f + 0.085f), -0.01f);
            var hCanvas = hintGo.GetComponent<Canvas>();
            hCanvas.renderMode = RenderMode.WorldSpace;
            hCanvas.sortingOrder = 28;
            var hrt = hintGo.GetComponent<RectTransform>();
            hrt.sizeDelta = new Vector2(880f, 92f);
            hrt.localScale = Vector3.one * (0.96f / 880f);
            LuminaUiHelper.AddUiRawImage(hintGo.transform, "Bg", hintPillTex, Color.white,
                Vector2.zero, Vector2.one, Vector2.zero, Vector2.zero);
            _folioHintText = LuminaUiHelper.AddUiText(hintGo.transform, "Hint", "第 1 / 5 跨页 · 点击画册翻页", 28,
                LuminaUiHelper.Hex(0xFFF3D4), TextAnchor.MiddleCenter,
                new Vector2(0.04f, 0f), new Vector2(0.96f, 1f), Vector2.zero, Vector2.zero, FontStyle.Bold);

            _folioCollider = _folioRoot.AddComponent<BoxCollider>();
            _folioCollider.size = new Vector3(leafW * 2.08f, leafH + 0.14f, 0.12f);

            _folioRoot.SetActive(false);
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
            if (st.CanTurnCard && _folioRoot != null && _folioRoot.activeSelf && _folioCollider != null &&
                _folioCollider.Raycast(ray, out RaycastHit hBook, best))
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

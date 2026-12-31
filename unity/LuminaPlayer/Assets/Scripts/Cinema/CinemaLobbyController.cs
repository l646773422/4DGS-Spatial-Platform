using System;
using System.Collections.Generic;
using System.IO;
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
    /// 1:1 Unity 6 port of ar/xr/objects/stage/cinema-hall.js (3D Star Dome Cinema Lobby):
    /// - Deep obsidian-indigo dome with champagne sanctuary glow + aurora + pinpoint stars
    /// - 6 flanking obsidian pilasters + high oculus canopy ring
    /// - Mirror-marble floor with dynamic hovered-poster reflection pool
    /// - 56 floating golden dust motes
    /// - Curved panoramic 3:4 poster gallery with hover lift (+0.24m), scale (1.075x) & aura halo
    /// - Overhead floating marquee header + bottom utility pill bar (Mute / Comfort / Exit)
    /// Coordinates use Unity LH matching StageRhToUnityLh: SEAT_Z = -4.2, gallery curves toward +Z.
    /// </summary>
    public sealed class CinemaLobbyController : MonoBehaviour
    {
        public const float SeatZUnity = -4.2f;
        public const float ArcRadius = 2.48f;
        public const float CardY = 1.52f;
        public const float UtilityY = 0.80f;
        public const float UtilityZUnity = SeatZUnity + 2.02f; // -2.18
        public const float UtilityW = 1.38f;
        public const float UtilityH = 0.175f;
        public const float UtilityTiltDeg = -12.6f; // -0.22 rad tilted up toward viewer

        public Shader cinemaDomeShader;
        public Shader cinemaFloorShader;
        public Shader particleMoteShader;
        public Shader simpleColorShader;

        public bool IsOpen { get; private set; }
        public string HoveredItemId { get; private set; }
        public bool IsExitConfirmArmed => _exitConfirm.IsArmed;
        public int CardCount => _cards.Count;
        public int CurrentPageIndex => _pagination.CurrentPageIndex;
        public int CurrentPageNumber => _pagination.CurrentPageNumber;
        public int TotalPages => _pagination.TotalPages;
        public int TotalShowCount => _pagination.TotalItems;
        public bool HasMultiplePages => _pagination.HasMultiplePages;

        public event Action<string> OnShowSelected;
        public event Action OnToggleMute;
        public event Action OnToggleComfort;
        public event Action OnToggleGuide;
        public event Action OnToggleQuality;
        public event Action OnToggleDebugHud;
        public event Action OnExitCinema;
        public event Action OnScanLanRequested;

        public readonly struct LobbyCardInfo
        {
            public readonly int Index;
            public readonly string Id;
            public readonly string Title;
            public readonly string StageId;
            public readonly bool CoverLoaded;

            public LobbyCardInfo(int index, string id, string title, string stageId, bool coverLoaded)
            {
                Index = index;
                Id = id;
                Title = title;
                StageId = stageId;
                CoverLoaded = coverLoaded;
            }
        }

        private sealed class PosterCardEntry
        {
            public RemoteShowSummary Show;
            public float ThetaRad;
            public Transform Root;
            public Vector3 BasePos;
            public Vector3 TowardViewerNormal;
            public BoxCollider Collider;
            public RawImage Backdrop;
            public RawImage CoverPhoto;
            public RawImage Halo;
            public float Hover;
            public bool CoverLoaded;
        }

        private sealed class UtilityCellEntry
        {
            public string Id;
            public BoxCollider Collider;
            public RawImage Bg;
            public Text Label;
        }

        private GameObject _lobbyRoot;
        private Material _domeMat;
        private Material _floorMat;
        private Material _pilasterMat;
        private Material _moteMat;
        private ParticleSystem _dustPs;
        private ParticleSystem.Particle[] _dustParticles;
        private Vector4[] _dustSeeds;

        private readonly List<PosterCardEntry> _cards = new List<PosterCardEntry>();
        private readonly List<UtilityCellEntry> _utilCells = new List<UtilityCellEntry>();
        private readonly List<Texture2D> _ownedTextures = new List<Texture2D>();
        // Persistent stageId -> cover Texture2D cache so returning to lobby or flipping pages displays cached covers instantaneously
        private readonly Dictionary<string, Texture2D> _persistentCoverCache = new Dictionary<string, Texture2D>(StringComparer.OrdinalIgnoreCase);
        private readonly ExitConfirmStateMachine _exitConfirm = new ExitConfirmStateMachine();
        private readonly LobbyPaginationStateMachine<RemoteShowSummary> _pagination = new LobbyPaginationStateMachine<RemoteShowSummary>(8);

        private GameObject _cardsRoot;
        private Texture2D _haloTex;
        private Texture2D _scrimTex;
        private Texture2D _hairlineFrameTex;
        private Texture2D _ctaPillTex;
        private Texture2D _badgeDefaultTex;
        private Texture2D _badgeDarkTex;
        private CancellationTokenSource _pageCoverCts;
        private LuminaAssetStore _lastAssetStore;
        private LuminaLanClient _lastLanClient;
        private string _lastLocalRepoRoot;
        private string _lastDefaultShowId;

        private Transform _marqueeTransform;
        private Transform _paginationBarTransform;
        private Transform _utilityBarTransform;
        private Transform _lanBarTransform;
        private Transform _versionBarTransform;
        private Text _marqueeTitle;
        private Text _marqueeSub;
        private Text _pageIndicatorText;
        private Text _lanStatusText;
        private Text _versionBannerText;
        private float _focusAngle;
        private float _focusStrength;
        private string _loadingShowId;
        private string _loadingTitle;
        private bool _muted;
        private bool _reducedMotion;
        private bool _debugHudVisible = DebugHudConfig.DefaultVisible;
        private float _lobbyOpenedAt;
        private float _hoverDwellSec;
        private float _cardHeight = 0.59f;
        private float _lastAppliedEyeY = -999f;
        private string _lanStatusLabel = "离线旗舰模式 · 8 套剧目就绪";
        private bool _lanConnected;
        private string _buildVersionBanner = "构建版本：dev@0000000";
        private bool _buildBundleHealthy = true;

        private static readonly int IdClock = Shader.PropertyToID("_Clock");
        private static readonly int IdGain = Shader.PropertyToID("_Gain");
        private static readonly int IdFocusAngle = Shader.PropertyToID("_FocusAngle");
        private static readonly int IdFocusStrength = Shader.PropertyToID("_FocusStrength");

        private void Awake()
        {
            if (cinemaDomeShader == null) cinemaDomeShader = Shader.Find("Lumina/CinemaDome");
            if (cinemaFloorShader == null) cinemaFloorShader = Shader.Find("Lumina/CinemaFloor");
            if (particleMoteShader == null) particleMoteShader = Shader.Find("Lumina/ParticleMote");
            if (simpleColorShader == null) simpleColorShader = Shader.Find("Lumina/SimpleColor");
        }

        private void OnDestroy()
        {
            ClearLobby();
            foreach (var kv in _persistentCoverCache)
            {
                if (kv.Value != null) Destroy(kv.Value);
            }
            _persistentCoverCache.Clear();
        }

        public List<LobbyCardInfo> GetCardInfos()
        {
            var list = new List<LobbyCardInfo>(_cards.Count);
            for (int i = 0; i < _cards.Count; i++)
            {
                var c = _cards[i];
                list.Add(new LobbyCardInfo(
                    i,
                    c.Show?.Id ?? "",
                    c.Show?.Title ?? "",
                    c.Show?.StageId ?? "",
                    c.CoverLoaded));
            }
            return list;
        }

        public bool AreAllCoversLoaded()
        {
            if (_cards.Count == 0) return false;
            for (int i = 0; i < _cards.Count; i++)
            {
                if (!_cards[i].CoverLoaded) return false;
            }
            return true;
        }

        public void SetLanStatus(bool connected, string statusLabel)
        {
            _lanConnected = connected;
            _lanStatusLabel = string.IsNullOrWhiteSpace(statusLabel)
                ? (connected ? "LAN 已连接" : "离线旗舰模式 · 8 套剧目就绪")
                : statusLabel;
            if (_lanStatusText != null)
            {
                _lanStatusText.text = _lanStatusLabel;
                _lanStatusText.color = _lanConnected
                    ? LuminaUiHelper.Hex(0x9BF2C8)
                    : LuminaUiHelper.Hex(0xEED8A8);
            }
        }

        public void SetBuildVersionBanner(string banner, bool bundleHealthy = true)
        {
            _buildVersionBanner = string.IsNullOrWhiteSpace(banner) ? "构建版本：dev@0000000" : banner.Trim();
            _buildBundleHealthy = bundleHealthy;
            if (_versionBannerText != null)
            {
                _versionBannerText.text = _buildVersionBanner;
                _versionBannerText.color = _buildBundleHealthy
                    ? LuminaUiHelper.Hex(0xDCE6F7)
                    : LuminaUiHelper.Hex(0xFF9E9E);
            }
        }

        public void OpenLobby(
            IReadOnlyList<RemoteShowSummary> shows,
            string defaultShowId,
            bool muted,
            bool reducedMotion,
            LuminaLanClient lanClient = null,
            string localRepoRoot = null,
            CancellationToken ct = default,
            LuminaAssetStore assetStore = null,
            bool debugHudVisible = false)
        {
            ClearLobby();
            _muted = muted;
            _reducedMotion = reducedMotion;
            _debugHudVisible = debugHudVisible;
            _loadingShowId = null;
            _loadingTitle = null;
            HoveredItemId = null;
            IsOpen = true;
            _lobbyOpenedAt = Time.unscaledTime;
            _hoverDwellSec = 0f;
            _lastAppliedEyeY = -999f;
            _exitConfirm.Cancel();
            _lastAssetStore = assetStore;
            _lastLanClient = lanClient;
            _lastLocalRepoRoot = localRepoRoot;
            _lastDefaultShowId = defaultShowId;

            _lobbyRoot = new GameObject("CinemaLobbyRoot");
            _lobbyRoot.transform.SetParent(transform, false);

            var catalog = EnsureNonEmptyShowList(shows);
            _pagination.SetCatalog(
                catalog,
                s => s.Id,
                s => s.StageId,
                defaultShowId,
                BuildPriorityShowKeys(),
                resetPageToZero: true);

            BuildDomeAndArchitecture();
            BuildGoldenDustMotes();
            EnsureSharedPosterTextures();
            RebuildCurrentPageCards();
            BuildMarquee(_pagination.TotalItems);
            BuildPaginationBar();
            BuildUtilityBar();
            BuildLanStatusBar();
            BuildVersionBar();
            ApplyEyeHeightLayout(ResolveCurrentEyeY());
            RefreshPaginationVisuals();
            RefreshUtilityLabels();
            RefreshMarqueeText(null);
            StartPageCoverFetch(ct);
            Debug.Log($"[Lumina.Cinema] Opened 3D Star Dome Cinema Lobby (total={_pagination.TotalItems} shows, pages={_pagination.TotalPages}, page=1/{_pagination.TotalPages})");
        }

        /// <summary>
        /// Refreshes the full show catalog while the lobby is already open (e.g., after background LAN connects with 28-30 shows)
        /// without rebuilding the dome, floor, or lighting.
        /// </summary>
        public void RefreshCatalog(
            IReadOnlyList<RemoteShowSummary> shows,
            string defaultShowId,
            LuminaLanClient lanClient = null,
            string localRepoRoot = null,
            CancellationToken ct = default,
            LuminaAssetStore assetStore = null)
        {
            if (!IsOpen || _lobbyRoot == null) return;
            _lastAssetStore = assetStore ?? _lastAssetStore;
            _lastLanClient = lanClient ?? _lastLanClient;
            _lastLocalRepoRoot = localRepoRoot ?? _lastLocalRepoRoot;
            _lastDefaultShowId = defaultShowId ?? _lastDefaultShowId;

            var catalog = EnsureNonEmptyShowList(shows);
            int prevCount = _pagination.TotalItems;
            int prevPages = _pagination.TotalPages;
            _pagination.SetCatalog(
                catalog,
                s => s.Id,
                s => s.StageId,
                _lastDefaultShowId,
                BuildPriorityShowKeys(),
                resetPageToZero: false);

            RebuildCurrentPageCards();
            ApplyEyeHeightLayout(ResolveCurrentEyeY());
            RefreshPaginationVisuals();
            RefreshUtilityLabels();
            RefreshMarqueeText(null);
            StartPageCoverFetch(ct);
            if (_pagination.TotalItems != prevCount || _pagination.TotalPages != prevPages)
            {
                Debug.Log($"[Lumina.Cinema] Refreshed lobby catalog: {_pagination.TotalItems} shows ({_pagination.TotalPages} pages)");
            }
        }

        public bool NextPage()
        {
            if (!IsOpen || !_pagination.NextPage()) return false;
            ApplyPageSwitch();
            return true;
        }

        public bool PreviousPage()
        {
            if (!IsOpen || !_pagination.PreviousPage()) return false;
            ApplyPageSwitch();
            return true;
        }

        public bool GoToPage(int zeroBasedPageIndex)
        {
            if (!IsOpen || !_pagination.GoToPage(zeroBasedPageIndex)) return false;
            ApplyPageSwitch();
            return true;
        }

        private void ApplyPageSwitch()
        {
            HoveredItemId = null;
            _hoverDwellSec = 0f;
            RebuildCurrentPageCards();
            ApplyEyeHeightLayout(ResolveCurrentEyeY());
            RefreshPaginationVisuals();
            RefreshUtilityLabels();
            RefreshMarqueeText(null);
            StartPageCoverFetch(default);
            Debug.Log($"[Lumina.Cinema] Lobby switched to page {_pagination.CurrentPageNumber}/{_pagination.TotalPages} ({_cards.Count} cards, total={_pagination.TotalItems})");
        }

        public void RefreshEyeHeightLayout()
        {
            if (!IsOpen || _lobbyRoot == null) return;
            _lastAppliedEyeY = -999f;
            ApplyEyeHeightLayout(ResolveCurrentEyeY());
        }

        private static float ResolveCurrentEyeY()
        {
            if (!XRSettings.isDeviceActive) return LobbyLayoutMath.DefaultDesktopEyeY;
            if (Camera.main != null && Camera.main.transform.position.y > 0.25f)
                return Camera.main.transform.position.y;
            return LobbyLayoutMath.DefaultDesktopEyeY;
        }

        private void ApplyEyeHeightLayout(float eyeY)
        {
            LobbyVerticalLayout layout = LobbyLayoutMath.ComputeAdaptiveHeights(eyeY, _cardHeight, XRSettings.isDeviceActive);
            _lastAppliedEyeY = layout.ReferenceEyeY;

            for (int i = 0; i < _cards.Count; i++)
            {
                var c = _cards[i];
                c.BasePos = new Vector3(c.BasePos.x, layout.CardY, c.BasePos.z);
                float lift = 0.24f * c.Hover;
                c.Root.localPosition = c.BasePos + c.TowardViewerNormal * lift;
            }
            if (_marqueeTransform != null)
            {
                Vector3 mp = _marqueeTransform.localPosition;
                _marqueeTransform.localPosition = new Vector3(mp.x, layout.MarqueeY, mp.z);
            }
            if (_paginationBarTransform != null)
            {
                Vector3 pp = _paginationBarTransform.localPosition;
                _paginationBarTransform.localPosition = new Vector3(pp.x, layout.PaginationY, pp.z);
            }
            if (_utilityBarTransform != null)
            {
                Vector3 up = _utilityBarTransform.localPosition;
                _utilityBarTransform.localPosition = new Vector3(up.x, layout.UtilityY, up.z);
            }
            if (_lanBarTransform != null)
            {
                Vector3 lp = _lanBarTransform.localPosition;
                _lanBarTransform.localPosition = new Vector3(lp.x, layout.LanBadgeY, lp.z);
            }
            if (_versionBarTransform != null)
            {
                Vector3 vp = _versionBarTransform.localPosition;
                float vy = Mathf.Max(0.08f, layout.LanBadgeY - 0.115f);
                _versionBarTransform.localPosition = new Vector3(vp.x, vy, vp.z);
            }
        }

        public void CloseLobby()
        {
            IsOpen = false;
            HoveredItemId = null;
            _loadingShowId = null;
            _loadingTitle = null;
            ClearLobby();
        }

        public void SetLoadingShow(string showId, string title)
        {
            _loadingShowId = showId;
            _loadingTitle = title;
            RefreshMarqueeText(null);
        }

        public void SyncSettings(bool muted, bool reducedMotion)
        {
            SyncSettings(muted, reducedMotion, _debugHudVisible);
        }

        public void SyncSettings(bool muted, bool reducedMotion, bool debugHudVisible)
        {
            if (_muted == muted && _reducedMotion == reducedMotion && _debugHudVisible == debugHudVisible) return;
            _muted = muted;
            _reducedMotion = reducedMotion;
            _debugHudVisible = debugHudVisible;
            RefreshUtilityLabels();
        }

        public void UpdateLobby(XrInputAdapter input, float dt, bool blockClicks = false)
        {
            if (!IsOpen || _lobbyRoot == null) return;

            float t = Time.time;
            if (_domeMat != null) _domeMat.SetFloat(IdClock, t);
            if (_floorMat != null) _floorMat.SetFloat(IdClock, t);
            AnimateDustMotes(t);

            // Auto-expire two-step exit confirmation after timeout
            if (_exitConfirm.Update(Time.unscaledTime))
            {
                RefreshUtilityLabels();
                RefreshMarqueeText(null);
            }

            // On XR startup, HMD 6DoF Floor eye height settles a few frames after lobby opens; adapt once it shifts
            if (XRSettings.isDeviceActive && (Time.unscaledTime - _lobbyOpenedAt) < 3.5f)
            {
                float curEyeY = ResolveCurrentEyeY();
                if (Mathf.Abs(curEyeY - _lastAppliedEyeY) > 0.08f)
                {
                    ApplyEyeHeightLayout(curEyeY);
                }
            }

            // Keyboard Left/Right / PageUp/PageDown pagination support on Desktop
            if (!blockClicks && input != null && string.IsNullOrEmpty(_loadingShowId) && _pagination.HasMultiplePages)
            {
                if (input.PagePrevPressed) PreviousPage();
                else if (input.PageNextPressed) NextPage();
            }

            // Resolve interaction ray (ambidextrous Left/Right OpenXR controllers, bare-hand aim, or Desktop mouse)
            Ray ray = default;
            bool clicked = false;
            bool hasRay = !blockClicks && input != null &&
                          input.TryResolveUiPointer(RaycastLobbyDistance, out ray, out clicked, out _);

            string hitId = null;
            PosterCardEntry hoveredCard = null;
            Vector3 hitPointWS = Vector3.zero;
            float bestDist = 12f;
            if (hasRay && string.IsNullOrEmpty(_loadingShowId))
            {
                for (int i = 0; i < _cards.Count; i++)
                {
                    var card = _cards[i];
                    if (card.Collider != null && card.Collider.Raycast(ray, out RaycastHit hit, bestDist))
                    {
                        bestDist = hit.distance;
                        hitId = "show:" + card.Show.Id;
                        hoveredCard = card;
                        hitPointWS = hit.point;
                    }
                }
                for (int i = 0; i < _utilCells.Count; i++)
                {
                    var u = _utilCells[i];
                    if (u.Collider != null && u.Collider.gameObject.activeInHierarchy &&
                        u.Collider.Raycast(ray, out RaycastHit hit, bestDist))
                    {
                        bestDist = hit.distance;
                        hitId = u.Id;
                        hoveredCard = null;
                        hitPointWS = hit.point;
                    }
                }
            }

            if (!string.IsNullOrEmpty(hitId))
            {
                input?.ReportInteractiveHover(hitId, hitPointWS, bestDist);
            }

            if (hitId != HoveredItemId)
            {
                HoveredItemId = hitId;
                _hoverDwellSec = 0f;
                RefreshMarqueeText(hoveredCard);
                RefreshUtilityLabels();
            }
            else if (!string.IsNullOrEmpty(hitId))
            {
                _hoverDwellSec += dt;
            }

            // Smooth hover lift (+0.24m), scale (1.075x), dim non-hovered posters, glide floor reflection
            float ease = _reducedMotion ? 1f : (1f - Mathf.Exp(-dt * 14f));
            bool anyCardHover = hoveredCard != null;
            for (int i = 0; i < _cards.Count; i++)
            {
                var c = _cards[i];
                bool isHover = hoveredCard == c;
                bool isLoading = _loadingShowId == c.Show.Id;
                float target = (isHover || isLoading) ? 1f : 0f;
                c.Hover += (target - c.Hover) * ease;

                float lift = 0.24f * c.Hover;
                float scale = 1f + 0.075f * c.Hover;
                c.Root.localPosition = c.BasePos + c.TowardViewerNormal * lift;
                c.Root.localScale = Vector3.one * scale;

                float dim = !string.IsNullOrEmpty(_loadingShowId)
                    ? (isLoading ? 1f : 0.36f)
                    : (anyCardHover && !isHover ? 0.72f : 1f);
                Color cardTint = new Color(dim * (1f + 0.12f * c.Hover), dim * (1f + 0.12f * c.Hover), dim * (1f + 0.12f * c.Hover), 1f);
                if (c.Backdrop != null) c.Backdrop.color = cardTint;
                if (c.CoverPhoto != null && c.CoverPhoto.gameObject.activeSelf) c.CoverPhoto.color = cardTint;
                if (c.Halo != null)
                {
                    float pulse = isLoading ? (0.65f + 0.35f * Mathf.Sin(t * 5.2f)) : 1f;
                    float alpha = 0.14f + 0.58f * c.Hover * pulse;
                    c.Halo.color = new Color(1f, 0.80f, 0.38f, alpha);
                }
            }

            // Smooth spatial hover micro-scale on utility bar & pagination buttons (zero-ray gaze clarity)
            float utilScaleEase = _reducedMotion ? 1f : (1f - Mathf.Exp(-dt * 18f));
            for (int i = 0; i < _utilCells.Count; i++)
            {
                var u = _utilCells[i];
                if (u.Bg == null) continue;
                float targetScale = HoveredItemId == u.Id ? 1.055f : 1.0f;
                float next = Mathf.Lerp(u.Bg.rectTransform.localScale.x, targetScale, utilScaleEase);
                u.Bg.rectTransform.localScale = new Vector3(next, next, 1f);
                if (u.Label != null)
                    u.Label.rectTransform.localScale = new Vector3(next, next, 1f);
            }

            float wantAngle = hoveredCard != null ? hoveredCard.ThetaRad : 0f;
            float wantStr = hoveredCard != null ? 1f : 0f;
            _focusAngle += (wantAngle - _focusAngle) * ease;
            _focusStrength += (wantStr - _focusStrength) * ease;
            if (_floorMat != null)
            {
                _floorMat.SetFloat(IdFocusAngle, _focusAngle);
                _floorMat.SetFloat(IdFocusStrength, _focusStrength);
            }

            // Prevent accidental instant clicks on VR lobby startup or brief ray sweep across posters
            bool clickAllowed = !XRSettings.isDeviceActive || ((Time.unscaledTime - _lobbyOpenedAt) > 0.65f && _hoverDwellSec >= 0.06f);
            if (clicked && clickAllowed && !string.IsNullOrEmpty(hitId))
            {
                if (hitId != "exit" && _exitConfirm.IsArmed)
                {
                    _exitConfirm.Cancel();
                    RefreshUtilityLabels();
                }

                if (hitId.StartsWith("show:", StringComparison.Ordinal))
                {
                    string showId = hitId.Substring(5);
                    string title = hoveredCard?.Show?.Title ?? showId;
                    SetLoadingShow(showId, title);
                    OnShowSelected?.Invoke(showId);
                }
                else if (hitId == "mute") OnToggleMute?.Invoke();
                else if (hitId == "guide") OnToggleGuide?.Invoke();
                else if (hitId == "quality") OnToggleQuality?.Invoke();
                else if (hitId == "debug_hud") OnToggleDebugHud?.Invoke();
                else if (hitId == "comfort") OnToggleComfort?.Invoke();
                else if (hitId == "scan_lan") OnScanLanRequested?.Invoke();
                else if (hitId == "page_prev") PreviousPage();
                else if (hitId == "page_next") NextPage();
                else if (hitId == "exit")
                {
                    if (_exitConfirm.OnExitClicked(Time.unscaledTime))
                    {
                        OnExitCinema?.Invoke();
                    }
                    else
                    {
                        RefreshUtilityLabels();
                        RefreshMarqueeText(null);
                    }
                }
            }
        }

        public bool TryGetTargetWorldPoint(string targetId, out Vector3 worldPoint)
        {
            worldPoint = Vector3.zero;
            if (!IsOpen || string.IsNullOrEmpty(targetId)) return false;

            if (targetId.StartsWith("show:", StringComparison.OrdinalIgnoreCase))
            {
                string showId = targetId.Substring(5);
                for (int i = 0; i < _cards.Count; i++)
                {
                    var c = _cards[i];
                    if (c.Collider != null && c.Show != null &&
                        string.Equals(c.Show.Id, showId, StringComparison.OrdinalIgnoreCase))
                    {
                        worldPoint = c.Collider.bounds.center;
                        return true;
                    }
                }
                if (int.TryParse(showId, out int idx) && idx >= 0 && idx < _cards.Count && _cards[idx].Collider != null)
                {
                    worldPoint = _cards[idx].Collider.bounds.center;
                    return true;
                }
            }
            for (int i = 0; i < _utilCells.Count; i++)
            {
                var u = _utilCells[i];
                if (u.Collider != null && u.Collider.gameObject.activeInHierarchy &&
                    string.Equals(u.Id, targetId, StringComparison.OrdinalIgnoreCase))
                {
                    worldPoint = u.Collider.bounds.center;
                    return true;
                }
            }
            return false;
        }

        public void SimulateHoverCardIndex(int index)
        {
            if (index < 0 || index >= _cards.Count) return;
            var card = _cards[index];
            HoveredItemId = "show:" + card.Show.Id;
            card.Hover = 1f;
            card.Root.localPosition = card.BasePos + card.TowardViewerNormal * 0.24f;
            card.Root.localScale = Vector3.one * 1.075f;
            _focusAngle = card.ThetaRad;
            _focusStrength = 1f;
            if (_floorMat != null)
            {
                _floorMat.SetFloat(IdFocusAngle, _focusAngle);
                _floorMat.SetFloat(IdFocusStrength, _focusStrength);
            }
            RefreshMarqueeText(card);
        }

        private static List<string> BuildPriorityShowKeys()
        {
            var keys = new List<string>(LuminaBundleManifest.FlagshipShowIds.Length + SpatialEnvStageRegistry.HeroStageIds.Length);
            for (int i = 0; i < LuminaBundleManifest.FlagshipShowIds.Length; i++)
                keys.Add(LuminaBundleManifest.FlagshipShowIds[i]);
            for (int i = 0; i < SpatialEnvStageRegistry.HeroStageIds.Length; i++)
                keys.Add(SpatialEnvStageRegistry.HeroStageIds[i]);
            return keys;
        }

        private static List<RemoteShowSummary> EnsureNonEmptyShowList(IReadOnlyList<RemoteShowSummary> shows)
        {
            var result = new List<RemoteShowSummary>();
            if (shows != null && shows.Count > 0)
            {
                for (int i = 0; i < shows.Count; i++)
                {
                    if (shows[i] != null && !string.IsNullOrWhiteSpace(shows[i].Id))
                        result.Add(shows[i]);
                }
            }
            if (result.Count == 0)
            {
                result.Add(new RemoteShowSummary { Id = "yangshuo-karst", Title = "阳朔山水", StageId = "yangshuo-karst" });
                result.Add(new RemoteShowSummary { Id = "xiata-ancient-path", Title = "夏塔古道", StageId = "xiata-ancient-path" });
                result.Add(new RemoteShowSummary { Id = "heidu-mountain", Title = "黑独山", StageId = "heidu-mountain" });
                result.Add(new RemoteShowSummary { Id = "coastal-retreat", Title = "海岸别墅", StageId = "coastal-retreat" });
                result.Add(new RemoteShowSummary { Id = "madagascar-island", Title = "马达加斯加", StageId = "madagascar-island" });
                result.Add(new RemoteShowSummary { Id = "seychelles-beach", Title = "塞舌尔海湾", StageId = "seychelles-beach" });
                result.Add(new RemoteShowSummary { Id = "snowfield-sunrise", Title = "雪原日出", StageId = "snowfield-sunrise" });
                result.Add(new RemoteShowSummary { Id = "basketball-arena", Title = "鹏城篮球场", StageId = "basketball-arena" });
            }
            return result;
        }

        private void BuildDomeAndArchitecture()
        {
            // 1. Celestial obsidian-indigo dome (r = 18m centered at (0, 1.2, -4.2))
            if (cinemaDomeShader != null)
            {
                var dome = GameObject.CreatePrimitive(PrimitiveType.Sphere);
                dome.name = "CinemaDome";
                Destroy(dome.GetComponent<Collider>());
                dome.transform.SetParent(_lobbyRoot.transform, false);
                dome.transform.localPosition = new Vector3(0f, 1.2f, SeatZUnity);
                dome.transform.localScale = Vector3.one * 36f;
                _domeMat = new Material(cinemaDomeShader);
                _domeMat.SetFloat(IdGain, 1f);
                dome.GetComponent<Renderer>().sharedMaterial = _domeMat;
            }

            // 2. Mirror-marble obsidian floor (r = 14m, y = 0)
            if (cinemaFloorShader != null)
            {
                var floor = GameObject.CreatePrimitive(PrimitiveType.Cylinder);
                floor.name = "CinemaMirrorFloor";
                Destroy(floor.GetComponent<Collider>());
                floor.transform.SetParent(_lobbyRoot.transform, false);
                floor.transform.localPosition = new Vector3(0f, -0.02f, 0f);
                floor.transform.localScale = new Vector3(28f, 0.02f, 28f);
                _floorMat = new Material(cinemaFloorShader);
                _floorMat.SetFloat(IdGain, 1f);
                floor.GetComponent<Renderer>().sharedMaterial = _floorMat;
            }

            // 3. 6 flanking obsidian wing pilasters (|angle| >= 48 deg) + oculus canopy ring
            Shader pSh = simpleColorShader ?? Shader.Find("Sprites/Default");
            if (pSh != null)
            {
                _pilasterMat = new Material(pSh) { color = new Color(0.055f, 0.068f, 0.11f, 1f) };
                _pilasterMat.SetFloat("_Lit", 0.65f);

                float[] wingAngles = { -1.36f, -1.06f, -0.84f, 0.84f, 1.06f, 1.36f };
                const float r = 4.95f;
                for (int i = 0; i < wingAngles.Length; i++)
                {
                    float a = wingAngles[i];
                    var pillar = GameObject.CreatePrimitive(PrimitiveType.Cube);
                    pillar.name = $"WingPilaster_{i}";
                    Destroy(pillar.GetComponent<Collider>());
                    pillar.transform.SetParent(_lobbyRoot.transform, false);
                    // RH (r*sin(a), 2.7, SEAT_Z - r*cos(a)) -> Unity LH (r*sin(a), 2.7, -SEAT_Z + r*cos(a))
                    pillar.transform.localPosition = new Vector3(r * Mathf.Sin(a), 2.7f, SeatZUnity + r * Mathf.Cos(a));
                    pillar.transform.localRotation = Quaternion.Euler(0f, a * Mathf.Rad2Deg, 0f);
                    pillar.transform.localScale = new Vector3(0.24f, 5.4f, 0.42f);
                    pillar.GetComponent<Renderer>().sharedMaterial = _pilasterMat;
                }

                // High oculus canopy ring (r = 5.05m, y = 5.35m)
                const int oculusSegs = 40;
                const float oculusR = 5.05f;
                float segLen = 2f * Mathf.PI * oculusR / oculusSegs;
                var oculusRoot = new GameObject("OculusCanopyRing").transform;
                oculusRoot.SetParent(_lobbyRoot.transform, false);
                oculusRoot.localPosition = new Vector3(0f, 5.35f, SeatZUnity);
                for (int i = 0; i < oculusSegs; i++)
                {
                    float a = (i / (float)oculusSegs) * Mathf.PI * 2f;
                    var seg = GameObject.CreatePrimitive(PrimitiveType.Cube);
                    Destroy(seg.GetComponent<Collider>());
                    seg.transform.SetParent(oculusRoot, false);
                    seg.transform.localPosition = new Vector3(Mathf.Sin(a) * oculusR, 0f, Mathf.Cos(a) * oculusR);
                    seg.transform.localRotation = Quaternion.Euler(0f, a * Mathf.Rad2Deg, 0f);
                    seg.transform.localScale = new Vector3(segLen * 1.06f, 0.24f, 0.28f);
                    seg.GetComponent<Renderer>().sharedMaterial = _pilasterMat;
                }
            }
        }

        private void BuildGoldenDustMotes()
        {
            const int count = 56;
            var psGo = new GameObject("CinemaGoldenMotes");
            psGo.transform.SetParent(_lobbyRoot.transform, false);
            _dustPs = psGo.AddComponent<ParticleSystem>();
            var main = _dustPs.main;
            main.playOnAwake = false;
            main.loop = false;
            main.maxParticles = count;
            main.simulationSpace = ParticleSystemSimulationSpace.World;
            var em = _dustPs.emission; em.enabled = false;
            var sh = _dustPs.shape; sh.enabled = false;

            var psr = psGo.GetComponent<ParticleSystemRenderer>();
            Shader mSh = particleMoteShader ?? simpleColorShader;
            if (mSh != null)
            {
                _moteMat = new Material(mSh) { color = new Color(0.98f, 0.80f, 0.46f, 1f) };
                psr.sharedMaterial = _moteMat;
            }

            _dustParticles = new ParticleSystem.Particle[count];
            _dustSeeds = new Vector4[count];
            for (int i = 0; i < count; i++)
            {
                float a = (i / (float)count - 0.5f) * 2.8f + Mathf.Sin(i * 7.3f) * 0.2f;
                float r = 1.8f + ((i * 37) % 100) / 100f * 3.6f;
                float x = r * Mathf.Sin(a);
                float y = 0.75f + ((i * 53) % 100) / 100f * 3.1f;
                float z = SeatZUnity + r * Mathf.Cos(a);
                _dustSeeds[i] = new Vector4(x, y, z, (i * 19.7f) % (Mathf.PI * 2f));
            }
        }

        private void AnimateDustMotes(float t)
        {
            if (_dustPs == null || _dustParticles == null) return;
            for (int i = 0; i < _dustParticles.Length; i++)
            {
                Vector4 s = _dustSeeds[i];
                float y = s.y + Mathf.Sin(t * 0.35f + s.w) * 0.14f;
                float x = s.x + Mathf.Cos(t * 0.24f + s.w * 1.3f) * 0.08f;
                float alpha = 0.32f + 0.34f * Mathf.Sin(t * 0.9f + s.w * 2f);
                _dustParticles[i].position = new Vector3(x, y, s.z);
                _dustParticles[i].startSize = 0.055f;
                _dustParticles[i].startColor = new Color(0.98f, 0.80f, 0.46f, alpha);
                _dustParticles[i].remainingLifetime = 1f;
                _dustParticles[i].startLifetime = 1f;
            }
            _dustPs.SetParticles(_dustParticles, _dustParticles.Length);
        }

        private void EnsureSharedPosterTextures()
        {
            if (_haloTex != null) return;
            _haloTex = CreateHaloTexture();
            _scrimTex = CreatePosterVelvetScrimTexture(128, 512);
            _hairlineFrameTex = OpeningCeremonyController.CreateHairlineGlassCard(
                512, 682, new Color(0, 0, 0, 0), new Color(0, 0, 0, 0),
                LuminaUiHelper.Hex(0xE8C88A, 0.72f), 22f, 2.5f);
            _ctaPillTex = OpeningCeremonyController.CreateHairlineGlassCard(
                384, 72,
                LuminaUiHelper.Hex(0xF4D6A1, 0.22f),
                LuminaUiHelper.Hex(0xF4D6A1, 0.14f),
                LuminaUiHelper.Hex(0xF4D6A1, 0.78f), 34f, 2.5f);
            _badgeDefaultTex = OpeningCeremonyController.CreateHairlineGlassCard(
                220, 58,
                LuminaUiHelper.Hex(0xF4D6A1, 0.96f),
                LuminaUiHelper.Hex(0xE6C282, 0.96f),
                LuminaUiHelper.Hex(0xFFF6DE, 0.95f), 28f, 2f);
            _badgeDarkTex = OpeningCeremonyController.CreateHairlineGlassCard(
                220, 58,
                LuminaUiHelper.Hex(0x09101E, 0.84f),
                LuminaUiHelper.Hex(0x060A14, 0.90f),
                LuminaUiHelper.Hex(0xF4D6A1, 0.62f), 28f, 2f);

            _ownedTextures.Add(_haloTex);
            _ownedTextures.Add(_scrimTex);
            _ownedTextures.Add(_hairlineFrameTex);
            _ownedTextures.Add(_ctaPillTex);
            _ownedTextures.Add(_badgeDefaultTex);
            _ownedTextures.Add(_badgeDarkTex);
        }

        private void RebuildCurrentPageCards()
        {
            _cards.Clear();
            if (_cardsRoot != null)
            {
                Destroy(_cardsRoot);
                _cardsRoot = null;
            }
            if (_lobbyRoot == null) return;

            _cardsRoot = new GameObject("PosterGalleryPageRoot");
            _cardsRoot.transform.SetParent(_lobbyRoot.transform, false);

            LobbyPageSlice slice = _pagination.GetCurrentSlice();
            List<RemoteShowSummary> shows = _pagination.GetCurrentPageItems();
            BuildPosterGallery(shows, _lastDefaultShowId, slice.StartIndex);
        }

        private void BuildPosterGallery(List<RemoteShowSummary> shows, string defaultShowId, int globalStartIndex = 0)
        {
            int n = shows.Count;
            if (n <= 0) return;
            // Tighter 1.44 rad arc at 2.48m radius fits all 8 posters comfortably in 1280x720 desktop FOV (66 deg) and VR
            float maxArc = n <= 5 ? 1.08f : 1.44f;
            float step = Mathf.Min(0.36f, maxArc / Mathf.Max(1, n - 1));
            // Keep consistent poster size even on shorter tail pages (e.g. 4 shows on page 4)
            float cardW = n >= 6
                ? Mathf.Clamp(ArcRadius * step * 0.86f, 0.40f, 0.72f)
                : Mathf.Clamp(ArcRadius * Mathf.Min(0.30f, step) * 0.86f, 0.44f, 0.56f);
            float cardH = cardW * 1.3333f;
            _cardHeight = cardH;

            EnsureSharedPosterTextures();
            Transform parent = _cardsRoot != null ? _cardsRoot.transform : _lobbyRoot.transform;

            for (int i = 0; i < n; i++)
            {
                var show = shows[i];
                bool isDefault = string.Equals(show.Id, defaultShowId, StringComparison.OrdinalIgnoreCase);
                float theta = (i - (n - 1) * 0.5f) * step;
                float sinT = Mathf.Sin(theta);
                float cosT = Mathf.Cos(theta);

                // Unity LH curved arc in front of SEAT_Z (-4.2), curving toward +Z
                Vector3 basePos = new Vector3(ArcRadius * sinT, CardY, SeatZUnity + ArcRadius * cosT);
                Vector3 towardViewer = new Vector3(-sinT, 0f, -cosT).normalized;

                var root = new GameObject($"PosterCard_{globalStartIndex + i}_{show.Id}");
                root.transform.SetParent(parent, false);
                root.transform.localPosition = basePos;
                // Unity Canvas forward (+Z) faces away from viewer, so LookRotation(-towardViewer) faces viewer cleanly
                root.transform.localRotation = Quaternion.LookRotation(-towardViewer, Vector3.up);

                var col = root.AddComponent<BoxCollider>();
                col.size = new Vector3(cardW + 0.04f, cardH + 0.04f, 0.06f);

                // World-space Canvas (768x1024 virtual units scaled to cardW x cardH meters)
                var canvasGo = new GameObject("Canvas", typeof(RectTransform), typeof(Canvas));
                canvasGo.transform.SetParent(root.transform, false);
                var canvas = canvasGo.GetComponent<Canvas>();
                canvas.renderMode = RenderMode.WorldSpace;
                var crt = canvasGo.GetComponent<RectTransform>();
                crt.sizeDelta = new Vector2(768f, 1024f);
                crt.localScale = Vector3.one * (cardW / 768f);

                // Soft champagne aura halo slightly behind poster
                var haloImg = LuminaUiHelper.AddUiRawImage(
                    canvasGo.transform, "Halo", _haloTex,
                    new Color(1f, 0.80f, 0.38f, 0.14f),
                    new Vector2(-0.14f, -0.10f), new Vector2(1.14f, 1.10f),
                    Vector2.zero, Vector2.zero);
                haloImg.rectTransform.localPosition = new Vector3(0f, 0f, 32f);

                // Poster gradient fallback backdrop
                Texture2D bgTex = LuminaUiHelper.GetPosterBackdropTexture(show.StageId);
                var bgImg = LuminaUiHelper.AddUiRawImage(
                    canvasGo.transform, "Backdrop", bgTex, Color.white,
                    Vector2.zero, Vector2.one, Vector2.zero, Vector2.zero);

                // Full-bleed real stage cover photograph (ar/xr/review/<stageId>.jpg) loaded asynchronously
                var coverImg = LuminaUiHelper.AddUiRawImage(
                    canvasGo.transform, "CoverPhoto", Texture2D.whiteTexture, Color.white,
                    new Vector2(0.008f, 0.008f), new Vector2(0.992f, 0.992f), Vector2.zero, Vector2.zero);
                coverImg.gameObject.SetActive(false);

                // Rich top & bottom velvet scrim for high-contrast poster typography (matches cinema-hall.js)
                LuminaUiHelper.AddUiRawImage(
                    canvasGo.transform, "VelvetScrim", _scrimTex, Color.white,
                    Vector2.zero, Vector2.one, Vector2.zero, Vector2.zero);

                // Crisp hairline gold border
                LuminaUiHelper.AddUiRawImage(
                    canvasGo.transform, "HairlineFrame", _hairlineFrameTex, Color.white,
                    Vector2.zero, Vector2.one, Vector2.zero, Vector2.zero);

                // Global index pill (top-left: 01..30)
                LuminaUiHelper.AddUiRawImage(
                    canvasGo.transform, "IndexPill", _badgeDarkTex, Color.white,
                    new Vector2(0.05f, 0.90f), new Vector2(0.20f, 0.958f), Vector2.zero, Vector2.zero);
                LuminaUiHelper.AddUiText(
                    canvasGo.transform, "IndexText", (globalStartIndex + i + 1).ToString("D2"), 34,
                    LuminaUiHelper.Hex(0xF6DBA7), TextAnchor.MiddleCenter,
                    new Vector2(0.05f, 0.90f), new Vector2(0.20f, 0.958f), Vector2.zero, Vector2.zero, FontStyle.Bold);

                // Stage / Premiere badge (top-right)
                string badgeLabel = isDefault ? "首映推荐" : LuminaUiHelper.GetStageDisplayName(show.StageId);
                LuminaUiHelper.AddUiRawImage(
                    canvasGo.transform, "BadgePill", isDefault ? _badgeDefaultTex : _badgeDarkTex, Color.white,
                    new Vector2(0.60f, 0.90f), new Vector2(0.95f, 0.958f), Vector2.zero, Vector2.zero);
                LuminaUiHelper.AddUiText(
                    canvasGo.transform, "BadgeText", badgeLabel, 28,
                    isDefault ? LuminaUiHelper.Hex(0x181410) : LuminaUiHelper.Hex(0xF4E5C8), TextAnchor.MiddleCenter,
                    new Vector2(0.60f, 0.90f), new Vector2(0.95f, 0.958f), Vector2.zero, Vector2.zero, FontStyle.Bold);

                // Stage English subtitle
                string sub = (show.StageId ?? "LUMINA").Replace('-', ' ').ToUpperInvariant();
                LuminaUiHelper.AddUiText(
                    canvasGo.transform, "Subtitle", sub, 24,
                    LuminaUiHelper.Hex(0xF4D6A1), TextAnchor.LowerLeft,
                    new Vector2(0.06f, 0.23f), new Vector2(0.94f, 0.28f), Vector2.zero, Vector2.zero, FontStyle.Bold);

                // Show Title (bold Chinese typography)
                LuminaUiHelper.AddUiText(
                    canvasGo.transform, "Title", string.IsNullOrWhiteSpace(show.Title) ? show.Id : show.Title, 64,
                    LuminaUiHelper.Hex(0xFFFAF0), TextAnchor.MiddleLeft,
                    new Vector2(0.06f, 0.135f), new Vector2(0.94f, 0.235f), Vector2.zero, Vector2.zero, FontStyle.Bold);

                // Bottom CTA pill
                LuminaUiHelper.AddUiRawImage(
                    canvasGo.transform, "CtaPill", _ctaPillTex, Color.white,
                    new Vector2(0.06f, 0.042f), new Vector2(0.94f, 0.114f), Vector2.zero, Vector2.zero);
                LuminaUiHelper.AddUiText(
                    canvasGo.transform, "CtaText", "▶  进入剧场观演", 32,
                    LuminaUiHelper.Hex(0xFFF2D2), TextAnchor.MiddleCenter,
                    new Vector2(0.06f, 0.042f), new Vector2(0.94f, 0.114f), Vector2.zero, Vector2.zero, FontStyle.Bold);

                var entry = new PosterCardEntry
                {
                    Show = show,
                    ThetaRad = theta,
                    Root = root.transform,
                    BasePos = basePos,
                    TowardViewerNormal = towardViewer,
                    Collider = col,
                    Backdrop = bgImg,
                    CoverPhoto = coverImg,
                    Halo = haloImg
                };

                string sid = show.StageId ?? "celestial-pavilion";
                if (_persistentCoverCache.TryGetValue(sid, out Texture2D cached) && cached != null)
                {
                    ApplyCoverTexture(entry, cached);
                }
                _cards.Add(entry);
            }
        }

        private void BuildMarquee(int showCount)
        {
            var go = new GameObject("CinemaMarquee", typeof(RectTransform), typeof(Canvas));
            go.transform.SetParent(_lobbyRoot.transform, false);
            go.transform.localPosition = new Vector3(0f, CardY + _cardHeight * 0.5f + 0.27f, SeatZUnity + ArcRadius + 0.02f);
            go.transform.localRotation = Quaternion.identity;
            _marqueeTransform = go.transform;

            var canvas = go.GetComponent<Canvas>();
            canvas.renderMode = RenderMode.WorldSpace;
            var rt = go.GetComponent<RectTransform>();
            rt.sizeDelta = new Vector2(1536f, 256f);
            rt.localScale = Vector3.one * (2.12f / 1536f);

            Texture2D pillTex = LuminaUiHelper.CreateRoundedPillTexture(
                512, 128,
                LuminaUiHelper.Hex(0x0C1323, 0.84f),
                LuminaUiHelper.Hex(0x070C18, 0.90f),
                LuminaUiHelper.Hex(0xF4D6A1, 0.48f), 0.36f);
            _ownedTextures.Add(pillTex);

            LuminaUiHelper.AddUiRawImage(go.transform, "PillBg", pillTex, Color.white,
                new Vector2(0.08f, 0.06f), new Vector2(0.92f, 0.94f), Vector2.zero, Vector2.zero);

            LuminaUiHelper.AddUiText(go.transform, "Eyebrow", "L  U  M  I  N  A    ·    X  R    C  I  N  E  M  A", 26,
                LuminaUiHelper.Hex(0xF4D6A1), TextAnchor.MiddleCenter,
                new Vector2(0.10f, 0.68f), new Vector2(0.90f, 0.90f), Vector2.zero, Vector2.zero, FontStyle.Bold);

            _marqueeTitle = LuminaUiHelper.AddUiText(go.transform, "MainTitle", "星 穹 影 院", 60,
                LuminaUiHelper.Hex(0xFFFAF0), TextAnchor.MiddleCenter,
                new Vector2(0.10f, 0.34f), new Vector2(0.90f, 0.70f), Vector2.zero, Vector2.zero, FontStyle.Bold);

            _marqueeSub = LuminaUiHelper.AddUiText(go.transform, "Hint", "点击或注视海报 · 选择剧目进入剧场", 28,
                LuminaUiHelper.Hex(0xC6D5EB), TextAnchor.MiddleCenter,
                new Vector2(0.10f, 0.10f), new Vector2(0.90f, 0.34f), Vector2.zero, Vector2.zero);
        }

        private void BuildPaginationBar()
        {
            var barRoot = new GameObject("CinemaPaginationBar");
            barRoot.transform.SetParent(_lobbyRoot.transform, false);
            barRoot.transform.localPosition = new Vector3(0f, 1.055f, UtilityZUnity + 0.12f);
            barRoot.transform.localRotation = Quaternion.Euler(UtilityTiltDeg * 0.5f, 0f, 0f);
            _paginationBarTransform = barRoot.transform;

            const float barW = 1.08f;
            const float barH = 0.105f;
            const int pxW = 1080;
            const int pxH = 104;

            var canvasGo = new GameObject("Canvas", typeof(RectTransform), typeof(Canvas));
            canvasGo.transform.SetParent(barRoot.transform, false);
            var canvas = canvasGo.GetComponent<Canvas>();
            canvas.renderMode = RenderMode.WorldSpace;
            var rt = canvasGo.GetComponent<RectTransform>();
            rt.sizeDelta = new Vector2(pxW, pxH);
            rt.localScale = Vector3.one * (barW / pxW);

            Texture2D barTex = LuminaUiHelper.CreateRoundedPillTexture(
                512, 84,
                LuminaUiHelper.Hex(0x111B2E, 0.92f),
                LuminaUiHelper.Hex(0x080E1B, 0.95f),
                LuminaUiHelper.Hex(0xF4D6A1, 0.62f), 0.46f);
            _ownedTextures.Add(barTex);
            LuminaUiHelper.AddUiRawImage(canvasGo.transform, "PageBarBg", barTex, Color.white,
                Vector2.zero, Vector2.one, Vector2.zero, Vector2.zero);

            Texture2D btnTex = LuminaUiHelper.CreateRoundedPillTexture(256, 72, Color.white, Color.white, Color.white, 0.44f);
            _ownedTextures.Add(btnTex);

            var prevBg = LuminaUiHelper.AddUiRawImage(canvasGo.transform, "PagePrevBg", btnTex,
                new Color(1f, 1f, 1f, 0.10f),
                new Vector2(0.02f, 0.13f), new Vector2(0.30f, 0.87f), Vector2.zero, Vector2.zero);
            var prevLbl = LuminaUiHelper.AddUiText(canvasGo.transform, "PagePrevLbl", "◀  上一页", 30,
                LuminaUiHelper.Hex(0xFFF3D4), TextAnchor.MiddleCenter,
                new Vector2(0.02f, 0f), new Vector2(0.30f, 1f), Vector2.zero, Vector2.zero, FontStyle.Bold);

            _pageIndicatorText = LuminaUiHelper.AddUiText(canvasGo.transform, "PageIndicator", "1 / 1 · 8 套剧目", 30,
                LuminaUiHelper.Hex(0xF4D6A1), TextAnchor.MiddleCenter,
                new Vector2(0.31f, 0f), new Vector2(0.69f, 1f), Vector2.zero, Vector2.zero, FontStyle.Bold);

            var nextBg = LuminaUiHelper.AddUiRawImage(canvasGo.transform, "PageNextBg", btnTex,
                new Color(1f, 1f, 1f, 0.10f),
                new Vector2(0.70f, 0.13f), new Vector2(0.98f, 0.87f), Vector2.zero, Vector2.zero);
            var nextLbl = LuminaUiHelper.AddUiText(canvasGo.transform, "PageNextLbl", "下一页  ▶", 30,
                LuminaUiHelper.Hex(0xFFF3D4), TextAnchor.MiddleCenter,
                new Vector2(0.70f, 0f), new Vector2(0.98f, 1f), Vector2.zero, Vector2.zero, FontStyle.Bold);

            var prevHitGo = new GameObject("UtilHit_page_prev");
            prevHitGo.transform.SetParent(barRoot.transform, false);
            prevHitGo.transform.localPosition = new Vector3(-barW * 0.34f, 0f, 0f);
            var prevCol = prevHitGo.AddComponent<BoxCollider>();
            prevCol.size = new Vector3(barW * 0.31f, barH + 0.048f, 0.07f);
            _utilCells.Add(new UtilityCellEntry { Id = "page_prev", Collider = prevCol, Bg = prevBg, Label = prevLbl });

            var nextHitGo = new GameObject("UtilHit_page_next");
            nextHitGo.transform.SetParent(barRoot.transform, false);
            nextHitGo.transform.localPosition = new Vector3(barW * 0.34f, 0f, 0f);
            var nextCol = nextHitGo.AddComponent<BoxCollider>();
            nextCol.size = new Vector3(barW * 0.31f, barH + 0.048f, 0.07f);
            _utilCells.Add(new UtilityCellEntry { Id = "page_next", Collider = nextCol, Bg = nextBg, Label = nextLbl });
        }

        private void RefreshPaginationVisuals()
        {
            if (_paginationBarTransform == null) return;
            bool multi = _pagination.HasMultiplePages;
            _paginationBarTransform.gameObject.SetActive(multi);
            if (_pageIndicatorText != null)
            {
                _pageIndicatorText.text = $"{_pagination.CurrentPageNumber} / {_pagination.TotalPages}  ·  共 {_pagination.TotalItems} 套剧目";
            }
        }

        private void BuildUtilityBar()
        {
            var barRoot = new GameObject("CinemaUtilityBar");
            barRoot.transform.SetParent(_lobbyRoot.transform, false);
            barRoot.transform.localPosition = new Vector3(0f, UtilityY, UtilityZUnity);
            barRoot.transform.localRotation = Quaternion.Euler(UtilityTiltDeg, 0f, 0f);
            _utilityBarTransform = barRoot.transform;

            var canvasGo = new GameObject("Canvas", typeof(RectTransform), typeof(Canvas));
            canvasGo.transform.SetParent(barRoot.transform, false);
            var canvas = canvasGo.GetComponent<Canvas>();
            canvas.renderMode = RenderMode.WorldSpace;
            var rt = canvasGo.GetComponent<RectTransform>();
            rt.sizeDelta = new Vector2(1920f, 152f);
            float barWidth = UtilityW * 1.58f;
            rt.localScale = Vector3.one * (barWidth / 1920f);

            Texture2D barTex = LuminaUiHelper.CreateRoundedPillTexture(
                512, 96,
                LuminaUiHelper.Hex(0x141F34, 0.94f),
                LuminaUiHelper.Hex(0x0A101E, 0.96f),
                LuminaUiHelper.Hex(0xF4D6A1, 0.55f), 0.46f);
            _ownedTextures.Add(barTex);
            LuminaUiHelper.AddUiRawImage(canvasGo.transform, "BarBg", barTex, Color.white,
                Vector2.zero, Vector2.one, Vector2.zero, Vector2.zero);

            Texture2D cellTex = LuminaUiHelper.CreateRoundedPillTexture(
                256, 80, Color.white, Color.white, Color.white, 0.46f);
            _ownedTextures.Add(cellTex);

            string[] ids = { "guide", "quality", "debug_hud", "mute", "comfort", "exit" };
            float cellW = barWidth / ids.Length;
            for (int i = 0; i < ids.Length; i++)
            {
                float x0 = i / (float)ids.Length;
                float x1 = (i + 1) / (float)ids.Length;

                var bg = LuminaUiHelper.AddUiRawImage(canvasGo.transform, $"CellBg_{ids[i]}", cellTex,
                    new Color(1f, 1f, 1f, 0f),
                    new Vector2(x0 + 0.008f, 0.14f), new Vector2(x1 - 0.008f, 0.86f), Vector2.zero, Vector2.zero);
                var lbl = LuminaUiHelper.AddUiText(canvasGo.transform, $"CellLbl_{ids[i]}", ids[i], 31,
                    LuminaUiHelper.Hex(0xEEF3FC), TextAnchor.MiddleCenter,
                    new Vector2(x0, 0f), new Vector2(x1, 1f), Vector2.zero, Vector2.zero, FontStyle.Bold);

                var hitGo = new GameObject($"UtilHit_{ids[i]}");
                hitGo.transform.SetParent(barRoot.transform, false);
                hitGo.transform.localPosition = new Vector3(-barWidth * 0.5f + (i + 0.5f) * cellW, 0f, 0f);
                var col = hitGo.AddComponent<BoxCollider>();
                col.size = new Vector3(cellW * 0.94f, UtilityH + 0.052f, 0.07f);

                _utilCells.Add(new UtilityCellEntry { Id = ids[i], Collider = col, Bg = bg, Label = lbl });
            }
        }

        private void BuildLanStatusBar()
        {
            var barRoot = new GameObject("CinemaLanStatusBar");
            barRoot.transform.SetParent(_lobbyRoot.transform, false);
            barRoot.transform.localPosition = new Vector3(0f, UtilityY - 0.16f, UtilityZUnity);
            barRoot.transform.localRotation = Quaternion.Euler(UtilityTiltDeg, 0f, 0f);
            _lanBarTransform = barRoot.transform;

            const float barW = 1.24f;
            const float barH = 0.095f;
            const int pxW = 1240;
            const int pxH = 96;

            var canvasGo = new GameObject("Canvas", typeof(RectTransform), typeof(Canvas));
            canvasGo.transform.SetParent(barRoot.transform, false);
            var canvas = canvasGo.GetComponent<Canvas>();
            canvas.renderMode = RenderMode.WorldSpace;
            var rt = canvasGo.GetComponent<RectTransform>();
            rt.sizeDelta = new Vector2(pxW, pxH);
            rt.localScale = Vector3.one * (barW / pxW);

            Texture2D pillTex = LuminaUiHelper.CreateRoundedPillTexture(
                512, 72,
                LuminaUiHelper.Hex(0x0D1526, 0.88f),
                LuminaUiHelper.Hex(0x070C18, 0.92f),
                LuminaUiHelper.Hex(0xF4D6A1, 0.42f), 0.46f);
            _ownedTextures.Add(pillTex);
            LuminaUiHelper.AddUiRawImage(canvasGo.transform, "LanBg", pillTex, Color.white,
                Vector2.zero, Vector2.one, Vector2.zero, Vector2.zero);

            _lanStatusText = LuminaUiHelper.AddUiText(canvasGo.transform, "LanStatus", _lanStatusLabel, 28,
                _lanConnected ? LuminaUiHelper.Hex(0x9BF2C8) : LuminaUiHelper.Hex(0xEED8A8),
                TextAnchor.MiddleLeft,
                new Vector2(0.04f, 0f), new Vector2(0.72f, 1f), Vector2.zero, Vector2.zero, FontStyle.Bold);

            Texture2D btnTex = LuminaUiHelper.CreateRoundedPillTexture(256, 72, Color.white, Color.white, Color.white, 0.46f);
            _ownedTextures.Add(btnTex);
            var scanBg = LuminaUiHelper.AddUiRawImage(canvasGo.transform, "ScanLanBg", btnTex,
                new Color(1f, 1f, 1f, 0.14f),
                new Vector2(0.73f, 0.14f), new Vector2(0.97f, 0.86f), Vector2.zero, Vector2.zero);
            var scanLbl = LuminaUiHelper.AddUiText(canvasGo.transform, "ScanLanLbl", "扫描局域网", 27,
                LuminaUiHelper.Hex(0xF6E3B8), TextAnchor.MiddleCenter,
                new Vector2(0.73f, 0f), new Vector2(0.97f, 1f), Vector2.zero, Vector2.zero, FontStyle.Bold);

            var hitGo = new GameObject("UtilHit_scan_lan");
            hitGo.transform.SetParent(barRoot.transform, false);
            hitGo.transform.localPosition = new Vector3(barW * 0.35f, 0f, 0f);
            var col = hitGo.AddComponent<BoxCollider>();
            col.size = new Vector3(barW * 0.30f, barH + 0.048f, 0.07f);
            _utilCells.Add(new UtilityCellEntry { Id = "scan_lan", Collider = col, Bg = scanBg, Label = scanLbl });
        }

        private void BuildVersionBar()
        {
            var barRoot = new GameObject("CinemaBuildVersionBar");
            barRoot.transform.SetParent(_lobbyRoot.transform, false);
            barRoot.transform.localPosition = new Vector3(0f, UtilityY - 0.275f, UtilityZUnity);
            barRoot.transform.localRotation = Quaternion.Euler(UtilityTiltDeg, 0f, 0f);
            _versionBarTransform = barRoot.transform;

            const float barW = 1.66f;
            const int pxW = 1660;
            const int pxH = 84;

            var canvasGo = new GameObject("Canvas", typeof(RectTransform), typeof(Canvas));
            canvasGo.transform.SetParent(barRoot.transform, false);
            var canvas = canvasGo.GetComponent<Canvas>();
            canvas.renderMode = RenderMode.WorldSpace;
            var rt = canvasGo.GetComponent<RectTransform>();
            rt.sizeDelta = new Vector2(pxW, pxH);
            rt.localScale = Vector3.one * (barW / pxW);

            Texture2D pillTex = LuminaUiHelper.CreateRoundedPillTexture(
                512, 64,
                LuminaUiHelper.Hex(0x0B1324, 0.82f),
                LuminaUiHelper.Hex(0x060A15, 0.88f),
                LuminaUiHelper.Hex(0xA6C4E8, 0.36f), 0.46f);
            _ownedTextures.Add(pillTex);
            LuminaUiHelper.AddUiRawImage(canvasGo.transform, "VersionBg", pillTex, Color.white,
                Vector2.zero, Vector2.one, Vector2.zero, Vector2.zero);

            _versionBannerText = LuminaUiHelper.AddUiText(canvasGo.transform, "VersionText", _buildVersionBanner, 26,
                _buildBundleHealthy ? LuminaUiHelper.Hex(0xDCE6F7) : LuminaUiHelper.Hex(0xFF9E9E),
                TextAnchor.MiddleCenter,
                new Vector2(0.025f, 0f), new Vector2(0.975f, 1f), Vector2.zero, Vector2.zero, FontStyle.Bold);
        }

        private void RefreshMarqueeText(PosterCardEntry hoveredCard)
        {
            if (_marqueeTitle == null || _marqueeSub == null) return;
            if (!string.IsNullOrEmpty(_loadingTitle))
            {
                _marqueeTitle.text = $"正在载入《{_loadingTitle}》";
                _marqueeTitle.color = LuminaUiHelper.Hex(0xFFEFC8);
                _marqueeSub.text = "正在搭建舞台与 4DGS 演播流...";
                _marqueeSub.color = LuminaUiHelper.Hex(0xF4D6A1);
                return;
            }
            if (hoveredCard != null)
            {
                _marqueeTitle.text = $"《{hoveredCard.Show.Title}》";
                _marqueeTitle.color = LuminaUiHelper.Hex(0xFFEFC8);
                _marqueeSub.text = XRSettings.isDeviceActive
                    ? "已注视剧目 · 捏合或扣动扳机/按 A 键进入剧场"
                    : "已对准剧目 · 点击进入剧场";
                _marqueeSub.color = LuminaUiHelper.Hex(0xF4D6A1);
            }
            else if (HoveredItemId == "exit" || _exitConfirm.IsArmed)
            {
                _marqueeTitle.text = _exitConfirm.IsArmed ? "再次点击确认退出" : "退出星穹影院";
                _marqueeTitle.color = LuminaUiHelper.Hex(0xFFB8C3);
                _marqueeSub.text = _exitConfirm.IsArmed
                    ? "为防误触 · 请再次点击「确认退出」关闭应用"
                    : "点击一次进入退出确认（防止误触关闭）";
                _marqueeSub.color = LuminaUiHelper.Hex(0xFFD9DF);
            }
            else if (HoveredItemId == "scan_lan")
            {
                _marqueeTitle.text = "局域网服务发现";
                _marqueeTitle.color = LuminaUiHelper.Hex(0xFFEFC8);
                _marqueeSub.text = "点击扫描局域网 serve.py · 无后端时默认离线畅玩 8 套旗舰剧目";
                _marqueeSub.color = LuminaUiHelper.Hex(0xF4D6A1);
            }
            else if (HoveredItemId == "guide")
            {
                _marqueeTitle.text = "交互指引";
                _marqueeTitle.color = LuminaUiHelper.Hex(0xFFEFC8);
                _marqueeSub.text = "查看 8 组裸手手势动图与手柄按键说明";
                _marqueeSub.color = LuminaUiHelper.Hex(0xF4D6A1);
            }
            else if (HoveredItemId == "quality")
            {
                _marqueeTitle.text = "实时画质设置";
                _marqueeTitle.color = LuminaUiHelper.Hex(0xFFEFC8);
                _marqueeSub.text = "一键切换流畅/均衡/高清，实时调节缩放、MSAA、FFR 与舞台特效";
                _marqueeSub.color = LuminaUiHelper.Hex(0xF4D6A1);
            }
            else if (HoveredItemId == "debug_hud")
            {
                _marqueeTitle.text = _debugHudVisible ? "关闭调试信息浮窗" : "开启调试信息浮窗";
                _marqueeTitle.color = LuminaUiHelper.Hex(0xFFEFC8);
                _marqueeSub.text = "控制演出内左上角帧率、构建版本与演员数据源面板（默认关闭）";
                _marqueeSub.color = LuminaUiHelper.Hex(0xF4D6A1);
            }
            else if (HoveredItemId == "page_prev" || HoveredItemId == "page_next")
            {
                _marqueeTitle.text = HoveredItemId == "page_prev" ? "浏览上一页剧目" : "浏览下一页剧目";
                _marqueeTitle.color = LuminaUiHelper.Hex(0xFFEFC8);
                _marqueeSub.text = $"当前第 {_pagination.CurrentPageNumber} / {_pagination.TotalPages} 页（共 {_pagination.TotalItems} 套剧目） · 支持键盘左右键翻页";
                _marqueeSub.color = LuminaUiHelper.Hex(0xF4D6A1);
            }
            else if (HoveredItemId == "mute" || HoveredItemId == "comfort")
            {
                _marqueeTitle.text = HoveredItemId == "mute" ? (_muted ? "开启剧场声音" : "静音剧场声音") : (_reducedMotion ? "切换标准动效" : "切换低运动模式");
                _marqueeTitle.color = LuminaUiHelper.Hex(0xFFEFC8);
                _marqueeSub.text = XRSettings.isDeviceActive
                    ? "已注视设置按钮 · 捏合或扣扳机切换"
                    : "已对准设置按钮 · 点击切换";
                _marqueeSub.color = LuminaUiHelper.Hex(0xF4D6A1);
            }
            else
            {
                _marqueeTitle.text = "星 穹 影 院";
                _marqueeTitle.color = LuminaUiHelper.Hex(0xFFFAF0);
                string pageSummary = _pagination.HasMultiplePages
                    ? $"共 {_pagination.TotalItems} 套剧目 · 第 {_pagination.CurrentPageNumber}/{_pagination.TotalPages} 页"
                    : $"离线 {_pagination.TotalItems} 套旗舰已就绪";
                _marqueeSub.text = XRSettings.isDeviceActive
                    ? $"注视海报并捏合或扣扳机进入剧场 · {pageSummary}"
                    : $"左键点击海报进入剧场 · 右键环视 · ←/→ 翻页 · {pageSummary}";
                _marqueeSub.color = LuminaUiHelper.Hex(0xC6D5EB);
            }
        }

        private void RefreshUtilityLabels()
        {
            for (int i = 0; i < _utilCells.Count; i++)
            {
                var u = _utilCells[i];
                bool focused = HoveredItemId == u.Id;
                if (u.Id == "guide") u.Label.text = "交互指引";
                else if (u.Id == "quality") u.Label.text = "画质设置";
                else if (u.Id == "debug_hud") u.Label.text = DebugHudConfig.FormatLobbyToggleLabel(_debugHudVisible);
                else if (u.Id == "mute") u.Label.text = _muted ? "声音已静音" : "声音开启";
                else if (u.Id == "comfort") u.Label.text = _reducedMotion ? "低运动模式" : "标准动效";
                else if (u.Id == "exit") u.Label.text = _exitConfirm.IsArmed ? "再次点击确认退出" : "退出影院";
                else if (u.Id == "scan_lan") u.Label.text = _lanConnected ? "重新扫描 LAN" : "扫描局域网";
                else if (u.Id == "page_prev")
                {
                    bool enabled = _pagination.CanGoPrevious;
                    u.Label.text = "◀  上一页";
                    u.Bg.color = !enabled ? new Color(1f, 1f, 1f, 0.04f)
                        : (focused ? LuminaUiHelper.Hex(0xF4D6A1, 0.95f) : new Color(1f, 1f, 1f, 0.14f));
                    u.Label.color = !enabled ? LuminaUiHelper.Hex(0x6B7A94)
                        : (focused ? LuminaUiHelper.Hex(0x181510) : LuminaUiHelper.Hex(0xFFF3D4));
                    continue;
                }
                else if (u.Id == "page_next")
                {
                    bool enabled = _pagination.CanGoNext;
                    u.Label.text = "下一页  ▶";
                    u.Bg.color = !enabled ? new Color(1f, 1f, 1f, 0.04f)
                        : (focused ? LuminaUiHelper.Hex(0xF4D6A1, 0.95f) : new Color(1f, 1f, 1f, 0.14f));
                    u.Label.color = !enabled ? LuminaUiHelper.Hex(0x6B7A94)
                        : (focused ? LuminaUiHelper.Hex(0x181510) : LuminaUiHelper.Hex(0xFFF3D4));
                    continue;
                }

                if (u.Id == "exit" && _exitConfirm.IsArmed)
                {
                    u.Bg.color = LuminaUiHelper.Hex(0xE04A60, 0.96f);
                    u.Label.color = Color.white;
                }
                else if (focused)
                {
                    u.Bg.color = u.Id == "exit" ? LuminaUiHelper.Hex(0xE04A60, 0.95f) : LuminaUiHelper.Hex(0xF4D6A1, 0.95f);
                    u.Label.color = u.Id == "exit" ? Color.white : LuminaUiHelper.Hex(0x181510);
                }
                else
                {
                    if (u.Id == "debug_hud" && _debugHudVisible)
                    {
                        u.Bg.color = LuminaUiHelper.Hex(0xF4D6A1, 0.28f);
                        u.Label.color = LuminaUiHelper.Hex(0xFFE7B3);
                    }
                    else
                    {
                        u.Bg.color = u.Id == "scan_lan" ? new Color(1f, 1f, 1f, 0.14f) : new Color(1f, 1f, 1f, 0f);
                        u.Label.color = u.Id == "exit" ? LuminaUiHelper.Hex(0xFFB8C2) : LuminaUiHelper.Hex(0xEEF3FC);
                    }
                }
            }
        }

        private float RaycastLobbyDistance(Ray ray)
        {
            if (!string.IsNullOrEmpty(_loadingShowId)) return -1f;
            float best = 12f;
            bool hitAny = false;
            for (int i = 0; i < _cards.Count; i++)
            {
                var card = _cards[i];
                if (card.Collider != null && card.Collider.Raycast(ray, out RaycastHit hit, best))
                {
                    best = hit.distance;
                    hitAny = true;
                }
            }
            for (int i = 0; i < _utilCells.Count; i++)
            {
                var u = _utilCells[i];
                if (u.Collider != null && u.Collider.gameObject.activeInHierarchy &&
                    u.Collider.Raycast(ray, out RaycastHit hit, best))
                {
                    best = hit.distance;
                    hitAny = true;
                }
            }
            return hitAny ? best : -1f;
        }

        private async Task LoadPosterCoversAsync(LuminaAssetStore assetStore, LuminaLanClient lanClient, string localRepoRoot, CancellationToken ct)
        {
            // 1. Apply any already-cached covers synchronously on frame 0 (instant return-to-lobby)
            var pending = new List<(PosterCardEntry card, string stageId)>();
            for (int i = 0; i < _cards.Count; i++)
            {
                var card = _cards[i];
                string stageId = card.Show?.StageId ?? "celestial-pavilion";
                if (_persistentCoverCache.TryGetValue(stageId, out Texture2D cached) && cached != null)
                {
                    ApplyCoverTexture(card, cached);
                }
                else
                {
                    pending.Add((card, stageId));
                }
            }
            if (pending.Count == 0) return;

            // 2. Fetch remaining unique stage covers CONCURRENTLY from offline LuminaBundle -> localRepo -> LAN (only if reachable)
            var uniqueStages = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            var fetchTasks = new List<Task<(string stageId, byte[] bytes)>>();
            for (int i = 0; i < pending.Count; i++)
            {
                string sid = pending[i].stageId;
                if (uniqueStages.Add(sid))
                {
                    fetchTasks.Add(FetchStageCoverTaggedAsync(sid, assetStore, lanClient, localRepoRoot, ct));
                }
            }

            (string stageId, byte[] bytes)[] results;
            try
            {
                results = await Task.WhenAll(fetchTasks);
            }
            catch (OperationCanceledException)
            {
                return;
            }
            if (ct.IsCancellationRequested || !IsOpen) return;

            for (int i = 0; i < results.Length; i++)
            {
                var (sid, imgBytes) = results[i];
                if (imgBytes == null || imgBytes.Length <= 64) continue;
                if (!_persistentCoverCache.TryGetValue(sid, out Texture2D tex) || tex == null)
                {
                    tex = new Texture2D(2, 2, TextureFormat.RGBA32, false);
                    if (tex.LoadImage(imgBytes))
                    {
                        tex.wrapMode = TextureWrapMode.Clamp;
                        tex.filterMode = FilterMode.Bilinear;
                        _persistentCoverCache[sid] = tex;
                    }
                    else
                    {
                        Destroy(tex);
                        continue;
                    }
                }
                for (int c = 0; c < _cards.Count; c++)
                {
                    if (string.Equals(_cards[c].Show?.StageId, sid, StringComparison.OrdinalIgnoreCase))
                    {
                        ApplyCoverTexture(_cards[c], tex);
                    }
                }
            }
        }

        private static void ApplyCoverTexture(PosterCardEntry card, Texture2D tex)
        {
            if (card == null || card.CoverPhoto == null || tex == null) return;
            card.CoverPhoto.texture = tex;
            float imgAspect = tex.width / (float)Mathf.Max(1, tex.height);
            const float cardAspect = 0.75f;
            if (imgAspect > cardAspect)
            {
                float wFrac = cardAspect / imgAspect;
                card.CoverPhoto.uvRect = new Rect((1f - wFrac) * 0.5f, 0f, wFrac, 1f);
            }
            else
            {
                float hFrac = imgAspect / cardAspect;
                card.CoverPhoto.uvRect = new Rect(0f, (1f - hFrac) * 0.5f, 1f, hFrac);
            }
            card.CoverPhoto.gameObject.SetActive(true);
            card.CoverLoaded = true;
        }

        private static async Task<(string stageId, byte[] bytes)> FetchStageCoverTaggedAsync(
            string stageId,
            LuminaAssetStore assetStore,
            LuminaLanClient lanClient,
            string localRepoRoot,
            CancellationToken ct)
        {
            byte[] bytes = await FetchStageCoverBytesAsync(stageId, assetStore, lanClient, localRepoRoot, ct);
            return (stageId, bytes);
        }

        private static async Task<byte[]> FetchStageCoverBytesAsync(
            string stageId,
            LuminaAssetStore assetStore,
            LuminaLanClient lanClient,
            string localRepoRoot,
            CancellationToken ct)
        {
            string relPath = stageId == "snow-sunrise-16k"
                ? "ar/content/environments/snow-sunrise/nz.jpg"
                : $"ar/xr/review/{stageId}.jpg";

            if (assetStore != null)
            {
                return await assetStore.ReadBytesAsync(relPath, lanClient, ct);
            }
            if (!string.IsNullOrEmpty(localRepoRoot))
            {
                string diskPath = Path.Combine(localRepoRoot, relPath.Replace('/', Path.DirectorySeparatorChar));
                if (File.Exists(diskPath))
                    return await Task.Run(() => File.ReadAllBytes(diskPath), ct);
            }
            if (lanClient != null && lanClient.IsReachable)
            {
                try { return await lanClient.GetBytesAsync("/" + relPath, ct); }
                catch { }
            }
            return null;
        }

        private static Texture2D CreatePosterVelvetScrimTexture(int w, int h)
        {
            var tex = new Texture2D(w, h, TextureFormat.RGBA32, false) { wrapMode = TextureWrapMode.Clamp };
            var px = new Color32[w * h];
            for (int y = 0; y < h; y++)
            {
                float v = y / (float)(h - 1); // 0=bottom, 1=top
                float alpha = 0f;
                if (v < 0.52f)
                {
                    float u = 1f - (v / 0.52f);
                    alpha = Mathf.Clamp01(u * u * 0.96f);
                }
                else if (v > 0.78f)
                {
                    float u = (v - 0.78f) / 0.22f;
                    alpha = u * 0.72f;
                }
                Color c = new Color(0.022f, 0.036f, 0.072f, alpha);
                for (int x = 0; x < w; x++) px[y * w + x] = c;
            }
            tex.SetPixels32(px);
            tex.Apply(false, true);
            return tex;
        }

        private static Texture2D CreateHaloTexture()
        {
            const int s = 64;
            var tex = new Texture2D(s, s, TextureFormat.RGBA32, false);
            tex.wrapMode = TextureWrapMode.Clamp;
            var px = new Color32[s * s];
            for (int y = 0; y < s; y++)
            {
                float py = (y / (float)(s - 1) - 0.5f) * 2.12f;
                for (int x = 0; x < s; x++)
                {
                    float px0 = (x / (float)(s - 1) - 0.5f) * 2.0f;
                    float r = Mathf.Sqrt(px0 * px0 + py * py);
                    float a = Mathf.Exp(-r * r * 3.0f) * Mathf.Clamp01(1f - Mathf.Clamp01((r - 0.72f) / 0.28f));
                    px[y * s + x] = new Color(1f, 1f, 1f, a);
                }
            }
            tex.SetPixels32(px);
            tex.Apply(false, true);
            return tex;
        }

        private void StartPageCoverFetch(CancellationToken externalCt)
        {
            CancelPageCoverFetch();
            _pageCoverCts = externalCt.CanBeCanceled
                ? CancellationTokenSource.CreateLinkedTokenSource(externalCt)
                : new CancellationTokenSource();
            _ = LoadPosterCoversAsync(_lastAssetStore, _lastLanClient, _lastLocalRepoRoot, _pageCoverCts.Token);
        }

        private void CancelPageCoverFetch()
        {
            if (_pageCoverCts != null)
            {
                try { _pageCoverCts.Cancel(); } catch { }
                _pageCoverCts.Dispose();
                _pageCoverCts = null;
            }
        }

        private void ClearLobby()
        {
            CancelPageCoverFetch();
            _cards.Clear();
            _utilCells.Clear();
            _cardsRoot = null;
            _haloTex = _scrimTex = _hairlineFrameTex = _ctaPillTex = _badgeDefaultTex = _badgeDarkTex = null;
            _marqueeTransform = null;
            _paginationBarTransform = null;
            _utilityBarTransform = null;
            _lanBarTransform = null;
            _versionBarTransform = null;
            _marqueeTitle = null;
            _marqueeSub = null;
            _pageIndicatorText = null;
            _lanStatusText = null;
            _versionBannerText = null;
            if (_lobbyRoot != null) Destroy(_lobbyRoot);
            _lobbyRoot = null;
            if (_domeMat != null) Destroy(_domeMat);
            if (_floorMat != null) Destroy(_floorMat);
            if (_pilasterMat != null) Destroy(_pilasterMat);
            if (_moteMat != null) Destroy(_moteMat);
            _domeMat = _floorMat = _pilasterMat = _moteMat = null;
            for (int i = 0; i < _ownedTextures.Count; i++)
            {
                if (_ownedTextures[i] != null) Destroy(_ownedTextures[i]);
            }
            _ownedTextures.Clear();
        }
    }
}

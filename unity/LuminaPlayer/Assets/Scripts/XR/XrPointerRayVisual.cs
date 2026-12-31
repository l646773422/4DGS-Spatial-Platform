using Lumina.Core;
using Lumina.Playback;
using UnityEngine;
using UnityEngine.XR;

namespace Lumina.XR
{
    /// <summary>
    /// Wave 5 Zero-Ray pointer visual rig:
    /// - EyeGaze (default on eye-tracked HMDs): 0 laser beams, 0 reticle dot (pure spatial UI soft highlight).
    /// - HeadGaze (automatic fallback on non-eye-tracked HMDs or tracking loss): 0 laser beams, ultra-subtle
    ///   feathered reticle dot fading in ONLY when hovering an interactive UI/prop (100% hidden watching stage).
    /// - LegacyRay (debug toggle, default OFF): soft alpha-blended hairline using Lumina/PointerRaySoft
    ///   (ZWrite Off, Queue=Transparent+50) that never slices through the dancer when not hitting UI/props.
    /// - DesktopMouse: 0 XR beams, 0 XR reticle.
    /// </summary>
    public sealed class XrPointerRayVisual : MonoBehaviour
    {
        private sealed class RayRig
        {
            public LineRenderer Line;
            public Transform Dot;
            public Transform ClosingRing;
            public Transform ConfirmRing;
            public Material LineMat;
            public Material DotMat;
            public Material CloseRingMat;
            public Material ConfirmRingMat;

            public void SetVisible(bool visible)
            {
                if (Line != null && Line.gameObject.activeSelf != visible) Line.gameObject.SetActive(visible);
                if (!visible)
                {
                    if (Dot != null && Dot.gameObject.activeSelf) Dot.gameObject.SetActive(false);
                    if (ClosingRing != null && ClosingRing.gameObject.activeSelf) ClosingRing.gameObject.SetActive(false);
                    if (ConfirmRing != null && ConfirmRing.gameObject.activeSelf) ConfirmRing.gameObject.SetActive(false);
                }
            }

            public void Dispose()
            {
                if (LineMat != null) Destroy(LineMat);
                if (DotMat != null) Destroy(DotMat);
                if (CloseRingMat != null) Destroy(CloseRingMat);
                if (ConfirmRingMat != null) Destroy(ConfirmRingMat);
                LineMat = null;
                DotMat = null;
                CloseRingMat = null;
                ConfirmRingMat = null;
            }
        }

        private RayRig _rightRig;
        private RayRig _leftRig;
        private Transform _subtleGazeDot;
        private Material _subtleGazeDotMat;
        private Texture2D _softDotTex;
        private Texture2D _closeRingTex;
        private Texture2D _confirmRingTex;
        private float _subtleDotAlpha;

        public bool RightRayVisible => _rightRig?.Line != null && _rightRig.Line.gameObject.activeSelf;
        public bool LeftRayVisible => _leftRig?.Line != null && _leftRig.Line.gameObject.activeSelf;
        public int VisibleRayBeamCount => (RightRayVisible ? 1 : 0) + (LeftRayVisible ? 1 : 0);
        public bool ReticleVisible =>
            (_subtleGazeDot != null && _subtleGazeDot.gameObject.activeSelf && _subtleDotAlpha > 0.01f) ||
            (_rightRig?.Dot != null && _rightRig.Dot.gameObject.activeSelf) ||
            (_leftRig?.Dot != null && _leftRig.Dot.gameObject.activeSelf);

        private void Awake()
        {
            Shader softRaySh = Shader.Find("Lumina/PointerRaySoft") ?? Shader.Find("UI/Default") ?? Shader.Find("Sprites/Default");
            Shader uiSh = Shader.Find("UI/Default") ?? Shader.Find("Sprites/Default") ?? softRaySh;
            if (softRaySh == null || uiSh == null) return;

            _softDotTex = BuildSoftDotTex();
            _closeRingTex = BuildRingTex(new Color(0.75f, 0.94f, 1.0f, 0.62f), new Color(0.36f, 0.80f, 0.96f, 0.24f));
            _confirmRingTex = BuildRingTex(new Color(0.98f, 0.92f, 0.68f, 0.72f), new Color(0.86f, 0.74f, 0.42f, 0.30f));

            _rightRig = BuildRig("Right", softRaySh, uiSh, includeClosingRing: true);
            _leftRig = BuildRig("Left", softRaySh, uiSh, includeClosingRing: false);

            var gazeDotGo = GameObject.CreatePrimitive(PrimitiveType.Quad);
            gazeDotGo.name = "XrHeadGazeSubtleDot";
            Destroy(gazeDotGo.GetComponent<Collider>());
            gazeDotGo.transform.SetParent(transform, false);
            _subtleGazeDotMat = new Material(uiSh)
            {
                mainTexture = _softDotTex,
                color = new Color(1f, 0.98f, 0.92f, 0f)
            };
            _subtleGazeDotMat.renderQueue = 3260;
            gazeDotGo.GetComponent<Renderer>().sharedMaterial = _subtleGazeDotMat;
            gazeDotGo.SetActive(false);
            _subtleGazeDot = gazeDotGo.transform;
        }

        private RayRig BuildRig(string tag, Shader softRaySh, Shader uiSh, bool includeClosingRing)
        {
            var rig = new RayRig();

            var lineGo = new GameObject($"XrHandGuideBeam_{tag}");
            lineGo.transform.SetParent(transform, false);
            rig.Line = lineGo.AddComponent<LineRenderer>();
            rig.Line.positionCount = 2;
            rig.Line.startWidth = 0.0020f;
            rig.Line.endWidth = 0.0009f;
            rig.Line.useWorldSpace = true;
            rig.Line.textureMode = LineTextureMode.Stretch;
            rig.Line.shadowCastingMode = UnityEngine.Rendering.ShadowCastingMode.Off;
            rig.Line.receiveShadows = false;
            rig.LineMat = new Material(softRaySh) { color = new Color(0.76f, 0.92f, 1.0f, 0.34f) };
            rig.LineMat.renderQueue = 3050;
            rig.Line.sharedMaterial = rig.LineMat;
            lineGo.SetActive(false);

            var dotGo = GameObject.CreatePrimitive(PrimitiveType.Quad);
            dotGo.name = $"XrHandGuideDot_{tag}";
            Destroy(dotGo.GetComponent<Collider>());
            dotGo.transform.SetParent(transform, false);
            dotGo.transform.localScale = Vector3.one * 0.014f;
            rig.DotMat = new Material(uiSh)
            {
                mainTexture = _softDotTex,
                color = new Color(0.92f, 0.97f, 1.0f, 0.65f)
            };
            rig.DotMat.renderQueue = 3210;
            dotGo.GetComponent<Renderer>().sharedMaterial = rig.DotMat;
            dotGo.SetActive(false);
            rig.Dot = dotGo.transform;

            if (includeClosingRing)
            {
                rig.ClosingRing = BuildRingQuad($"XrHandGuideClosingRing_{tag}", uiSh, _closeRingTex, out rig.CloseRingMat);
            }
            rig.ConfirmRing = BuildRingQuad($"XrHandGuideConfirmRing_{tag}", uiSh, _confirmRingTex, out rig.ConfirmRingMat);
            return rig;
        }

        private Transform BuildRingQuad(string name, Shader sh, Texture2D tex, out Material mat)
        {
            var go = GameObject.CreatePrimitive(PrimitiveType.Quad);
            go.name = name;
            Destroy(go.GetComponent<Collider>());
            go.transform.SetParent(transform, false);
            mat = new Material(sh) { mainTexture = tex, color = Color.white };
            mat.renderQueue = 3200;
            go.GetComponent<Renderer>().sharedMaterial = mat;
            go.SetActive(false);
            return go.transform;
        }

        private void OnDestroy()
        {
            _rightRig?.Dispose();
            _leftRig?.Dispose();
            if (_subtleGazeDotMat != null) Destroy(_subtleGazeDotMat);
            if (_softDotTex != null) Destroy(_softDotTex);
            if (_closeRingTex != null) Destroy(_closeRingTex);
            if (_confirmRingTex != null) Destroy(_confirmRingTex);
        }

        /// <summary>
        /// Updates pointer visuals AFTER UI &amp; prop hit-testing completes for the current frame.
        /// Guarantees 0 visible laser beams by default, 0 dots in EyeGaze, subtle fade-in dot only on
        /// interactive hits in HeadGaze, and soft translucent non-piercing beam only in LegacyRay debug mode.
        /// </summary>
        public void UpdateRay(XrInputAdapter input, bool inLobbyOrModal = false)
        {
            if (input == null)
            {
                HideAll();
                return;
            }

            GazePointerMode mode = input.CurrentGazeMode;
            bool hasUiHit = input.HasInteractiveHitThisFrame;
            float dt = Mathf.Clamp(Time.unscaledDeltaTime, 0.001f, 0.1f);

            // 1. Head-Gaze ultra-subtle reticle: ONLY when HeadGaze hits an interactive UI/prop
            bool wantSubtleDot = GazePointerConfig.ShouldShowSubtleReticle(mode, hasUiHit);
            UpdateSubtleHeadGazeDot(wantSubtleDot, input.LastInteractiveHitPointWS, input.LastInteractiveHitDistance, dt);

            // 2. Legacy debug ray: strictly OFF unless LegacyRayEnabled is explicitly turned ON
            if (mode != GazePointerMode.LegacyRay || !input.LegacyRayEnabled)
            {
                _rightRig?.SetVisible(false);
                _leftRig?.SetVisible(false);
                return;
            }

            bool xrOrSim = XRSettings.isDeviceActive || input.IsGazeSimulationActive;
            if (!xrOrSim)
            {
                _rightRig?.SetVisible(false);
                _leftRig?.SetVisible(false);
                return;
            }

            // Never cut through the dancer when watching live theatre without hitting any interactive UI/prop
            bool allowLegacyBeam = hasUiHit || inLobbyOrModal;
            if (!allowLegacyBeam)
            {
                _rightRig?.SetVisible(false);
                _leftRig?.SetVisible(false);
                return;
            }

            bool showRight = (XRSettings.isDeviceActive && input.HasRightController) ||
                             (!XRSettings.isDeviceActive && input.IsGazeSimulationActive);
            bool showLeft = XRSettings.isDeviceActive && input.HasLeftController && !input.RightPointerIsHandAim;

            if (_rightRig != null)
            {
                if (!showRight)
                {
                    _rightRig.SetVisible(false);
                }
                else
                {
                    Vector3 origin;
                    Vector3 dir;
                    if (XRSettings.isDeviceActive && input.HasRightController)
                    {
                        origin = input.RightControllerPos;
                        dir = (input.RightControllerRot * Vector3.forward).normalized;
                    }
                    else if (Camera.main != null)
                    {
                        // Simulated right-hand origin on PC so debug legacy ray is clearly visible in E2E captures
                        Transform ct = Camera.main.transform;
                        origin = ct.position + ct.right * 0.22f - ct.up * 0.16f + ct.forward * 0.18f;
                        Vector3 aimEnd = hasUiHit
                            ? input.LastInteractiveHitPointWS
                            : (input.CurrentGazeOriginWS + input.CurrentGazeDirectionWS * 2.2f);
                        dir = (aimEnd - origin).normalized;
                    }
                    else
                    {
                        origin = input.CurrentGazeOriginWS;
                        dir = input.CurrentGazeDirectionWS;
                    }

                    UpdateSoftLegacyRig(
                        _rightRig,
                        origin,
                        dir,
                        hasUiHit,
                        input.LastInteractiveHitPointWS,
                        input.RightTriggerHeld,
                        input.PinchClose01,
                        input.PinchPulse01,
                        idleHitColor: new Color(0.76f, 0.92f, 1.0f, 0.38f),
                        idleMissColor: new Color(0.66f, 0.84f, 0.96f, 0.20f),
                        activeColor: new Color(0.98f, 0.92f, 0.68f, 0.52f));
                }
            }

            if (_leftRig != null)
            {
                if (!showLeft || !hasUiHit)
                {
                    _leftRig.SetVisible(false);
                }
                else
                {
                    UpdateSoftLegacyRig(
                        _leftRig,
                        input.LeftControllerPos,
                        (input.LeftControllerRot * Vector3.forward).normalized,
                        hasUiHit,
                        input.LastInteractiveHitPointWS,
                        input.LeftTriggerHeld,
                        0f,
                        input.LeftTriggerPulse01,
                        idleHitColor: new Color(0.80f, 0.90f, 1.0f, 0.34f),
                        idleMissColor: new Color(0.68f, 0.82f, 0.96f, 0.18f),
                        activeColor: new Color(1.0f, 0.90f, 0.64f, 0.48f));
                }
            }
        }

        private void HideAll()
        {
            _rightRig?.SetVisible(false);
            _leftRig?.SetVisible(false);
            _subtleDotAlpha = 0f;
            if (_subtleGazeDot != null && _subtleGazeDot.gameObject.activeSelf)
                _subtleGazeDot.gameObject.SetActive(false);
        }

        private void UpdateSubtleHeadGazeDot(bool wantVisible, Vector3 hitPointWS, float hitDistance, float dt)
        {
            if (_subtleGazeDot == null || _subtleGazeDotMat == null) return;

            float targetAlpha = wantVisible ? 0.30f : 0f;
            float rate = wantVisible ? 14f : 18f;
            _subtleDotAlpha = Mathf.MoveTowards(_subtleDotAlpha, targetAlpha, dt * rate * 0.30f);

            bool active = _subtleDotAlpha > 0.008f && wantVisible;
            if (!wantVisible && _subtleDotAlpha <= 0.008f)
            {
                if (_subtleGazeDot.gameObject.activeSelf) _subtleGazeDot.gameObject.SetActive(false);
                return;
            }

            if (wantVisible)
            {
                if (!_subtleGazeDot.gameObject.activeSelf) _subtleGazeDot.gameObject.SetActive(true);
                Camera cam = Camera.main;
                Vector3 toCam = cam != null ? (cam.transform.position - hitPointWS) : -Vector3.forward;
                float dist = toCam.magnitude;
                Vector3 pullDir = dist > 1e-4f ? (toCam / dist) : -Vector3.forward;
                Vector3 pos = hitPointWS + pullDir * 0.014f;
                float size = Mathf.Clamp((hitDistance > 0.1f ? hitDistance : dist) * 0.0095f, 0.010f, 0.024f);
                _subtleGazeDot.position = pos;
                if (cam != null)
                    _subtleGazeDot.rotation = Quaternion.LookRotation((pos - cam.transform.position).normalized, Vector3.up);
                _subtleGazeDot.localScale = Vector3.one * size;
            }

            _subtleGazeDotMat.color = new Color(1.0f, 0.96f, 0.86f, _subtleDotAlpha);
            if (!active && !wantVisible && _subtleDotAlpha <= 0.008f && _subtleGazeDot.gameObject.activeSelf)
                _subtleGazeDot.gameObject.SetActive(false);
        }

        private static void UpdateSoftLegacyRig(
            RayRig rig,
            Vector3 origin,
            Vector3 dir,
            bool hasUiHit,
            Vector3 uiHitPoint,
            bool pressed,
            float pinchClose,
            float pulse,
            Color idleHitColor,
            Color idleMissColor,
            Color activeColor)
        {
            if (rig.Line == null || rig.Dot == null) return;
            if (!rig.Line.gameObject.activeSelf) rig.Line.gameObject.SetActive(true);

            Vector3 endPt;
            float rayLen;
            if (hasUiHit)
            {
                endPt = uiHitPoint;
                rayLen = Mathf.Clamp(Vector3.Distance(origin, endPt), 0.15f, 8f);
            }
            else
            {
                // Short, gentle stub in lobby/modal when not directly hitting a button
                rayLen = 0.75f;
                endPt = origin + dir * rayLen;
            }

            rig.Line.SetPosition(0, origin + dir * 0.02f);
            rig.Line.SetPosition(1, endPt);

            Color beamColor = pressed ? activeColor : (hasUiHit ? idleHitColor : idleMissColor);
            if (rig.LineMat != null) rig.LineMat.color = beamColor;

            Vector3 reticlePos = hasUiHit ? (endPt - dir * 0.012f) : endPt;
            float baseSize = Mathf.Clamp(rayLen * 0.010f, 0.012f, 0.028f);
            Quaternion faceCam = Camera.main != null
                ? Quaternion.LookRotation((reticlePos - Camera.main.transform.position).normalized, Vector3.up)
                : Quaternion.identity;

            if (rig.Dot.gameObject.activeSelf != hasUiHit) rig.Dot.gameObject.SetActive(hasUiHit);
            if (hasUiHit)
            {
                rig.Dot.position = reticlePos;
                rig.Dot.rotation = faceCam;
                float dotSize = pressed ? baseSize * (1.12f + 0.18f * pulse) : baseSize;
                rig.Dot.localScale = Vector3.one * dotSize;
                if (rig.DotMat != null)
                {
                    rig.DotMat.color = pressed
                        ? new Color(1.0f, 0.94f, 0.72f, 0.72f)
                        : new Color(0.92f, 0.97f, 1.0f, 0.52f);
                }
            }

            if (rig.ClosingRing != null)
            {
                bool showClose = hasUiHit && !pressed && pinchClose > 0.15f;
                if (rig.ClosingRing.gameObject.activeSelf != showClose) rig.ClosingRing.gameObject.SetActive(showClose);
                if (showClose)
                {
                    float shrink = 2.2f - 1.0f * pinchClose;
                    rig.ClosingRing.position = reticlePos;
                    rig.ClosingRing.rotation = faceCam;
                    rig.ClosingRing.localScale = Vector3.one * (baseSize * shrink * 2.0f);
                    if (rig.CloseRingMat != null) rig.CloseRingMat.color = new Color(1f, 1f, 1f, 0.25f + 0.40f * pinchClose);
                }
            }

            if (rig.ConfirmRing != null)
            {
                bool showConfirm = hasUiHit && (pulse > 0.01f || pressed);
                if (rig.ConfirmRing.gameObject.activeSelf != showConfirm) rig.ConfirmRing.gameObject.SetActive(showConfirm);
                if (showConfirm)
                {
                    rig.ConfirmRing.position = reticlePos;
                    rig.ConfirmRing.rotation = faceCam;
                    if (pulse > 0.01f)
                    {
                        float p = 1f - pulse;
                        float ease = 1f - (1f - p) * (1f - p);
                        rig.ConfirmRing.localScale = Vector3.one * (baseSize * (1.25f + 2.1f * ease) * 1.9f);
                        if (rig.ConfirmRingMat != null) rig.ConfirmRingMat.color = new Color(1f, 1f, 1f, pulse * 0.68f);
                    }
                    else
                    {
                        rig.ConfirmRing.localScale = Vector3.one * (baseSize * 1.45f * 1.9f);
                        if (rig.ConfirmRingMat != null) rig.ConfirmRingMat.color = new Color(1f, 1f, 1f, 0.48f);
                    }
                }
            }
        }

        private static Texture2D BuildSoftDotTex()
        {
            const int s = 64;
            var tex = new Texture2D(s, s, TextureFormat.RGBA32, false) { wrapMode = TextureWrapMode.Clamp };
            var px = new Color32[s * s];
            float half = s * 0.5f;
            for (int y = 0; y < s; y++)
            {
                for (int x = 0; x < s; x++)
                {
                    float dx = (x + 0.5f - half) / half;
                    float dy = (y + 0.5f - half) / half;
                    float r = Mathf.Sqrt(dx * dx + dy * dy);
                    float core = Mathf.Clamp01(1f - Mathf.SmoothStep(0.18f, 0.56f, r));
                    float halo = Mathf.Clamp01(1f - Mathf.SmoothStep(0.35f, 1.0f, r)) * 0.42f;
                    float a = Mathf.Clamp01(Mathf.Max(core, halo));
                    px[y * s + x] = new Color(1f, 1f, 1f, a);
                }
            }
            tex.SetPixels32(px);
            tex.Apply(false, true);
            return tex;
        }

        private static Texture2D BuildRingTex(Color core, Color glow)
        {
            const int s = 96;
            var tex = new Texture2D(s, s, TextureFormat.RGBA32, false) { wrapMode = TextureWrapMode.Clamp };
            var px = new Color32[s * s];
            float half = s * 0.5f;
            for (int y = 0; y < s; y++)
            {
                for (int x = 0; x < s; x++)
                {
                    float r = Mathf.Sqrt((x + 0.5f - half) * (x + 0.5f - half) + (y + 0.5f - half) * (y + 0.5f - half)) / half;
                    Color c = new Color(0, 0, 0, 0);
                    if (r >= 0.60f && r <= 1.0f)
                    {
                        float d = Mathf.Abs(r - 0.84f);
                        float coreW = Mathf.Clamp01(1f - d / 0.07f);
                        float glowW = Mathf.Clamp01(1f - d / 0.22f);
                        c = Color.Lerp(glow, core, coreW);
                        c.a = Mathf.Max(glow.a * glowW, core.a * coreW);
                    }
                    px[y * s + x] = c;
                }
            }
            tex.SetPixels32(px);
            tex.Apply(false, true);
            return tex;
        }
    }
}

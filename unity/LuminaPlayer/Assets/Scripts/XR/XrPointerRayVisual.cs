using Lumina.Playback;
using UnityEngine;
using UnityEngine.XR;

namespace Lumina.XR
{
    /// <summary>
    /// Dual-hand Unity 6 port of ar/xr/objects/hand-guide.js (XRHandGuide):
    /// - Right pointer beam (controller or bare-hand aim) with pinch closing ring & confirmation ripple
    /// - Left physical controller beam with independent hit reticle & confirmation ripple
    /// - Zero per-frame raycast cost when hidden; full material & texture disposal in OnDestroy.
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
        private Texture2D _closeRingTex;
        private Texture2D _confirmRingTex;

        public bool RightRayVisible => _rightRig?.Line != null && _rightRig.Line.gameObject.activeSelf;
        public bool LeftRayVisible => _leftRig?.Line != null && _leftRig.Line.gameObject.activeSelf;

        private void Awake()
        {
            Shader simpleSh = Shader.Find("Lumina/SimpleColor") ?? Shader.Find("Sprites/Default");
            Shader uiSh = Shader.Find("UI/Default") ?? simpleSh;
            if (simpleSh == null) return;

            _closeRingTex = BuildRingTex(new Color(0.65f, 0.96f, 1.0f, 0.94f), new Color(0.28f, 0.82f, 0.95f, 0.40f));
            _confirmRingTex = BuildRingTex(new Color(0.96f, 1.0f, 0.69f, 0.98f), new Color(0.69f, 0.94f, 0.38f, 0.48f));

            _rightRig = BuildRig("Right", simpleSh, uiSh, includeClosingRing: true);
            _leftRig = BuildRig("Left", simpleSh, uiSh, includeClosingRing: false);
        }

        private RayRig BuildRig(string tag, Shader simpleSh, Shader uiSh, bool includeClosingRing)
        {
            var rig = new RayRig();

            var lineGo = new GameObject($"XrHandGuideBeam_{tag}");
            lineGo.transform.SetParent(transform, false);
            rig.Line = lineGo.AddComponent<LineRenderer>();
            rig.Line.positionCount = 2;
            rig.Line.startWidth = 0.0038f;
            rig.Line.endWidth = 0.0018f;
            rig.Line.useWorldSpace = true;
            rig.Line.shadowCastingMode = UnityEngine.Rendering.ShadowCastingMode.Off;
            rig.Line.receiveShadows = false;
            rig.LineMat = new Material(simpleSh) { color = new Color(0.47f, 0.88f, 0.96f, 0.78f) };
            rig.LineMat.SetFloat("_Lit", 0f);
            rig.Line.sharedMaterial = rig.LineMat;
            lineGo.SetActive(false);

            var dotGo = GameObject.CreatePrimitive(PrimitiveType.Sphere);
            dotGo.name = $"XrHandGuideDot_{tag}";
            Destroy(dotGo.GetComponent<Collider>());
            dotGo.transform.SetParent(transform, false);
            dotGo.transform.localScale = Vector3.one * 0.018f;
            rig.DotMat = new Material(simpleSh) { color = new Color(0.89f, 0.98f, 1.0f, 1.0f) };
            rig.DotMat.SetFloat("_Lit", 0f);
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
            if (_closeRingTex != null) Destroy(_closeRingTex);
            if (_confirmRingTex != null) Destroy(_confirmRingTex);
        }

        public void UpdateRay(XrInputAdapter input)
        {
            bool showRight = XRSettings.isDeviceActive && input != null && input.HasRightController;
            bool showLeft = XRSettings.isDeviceActive && input != null && input.HasLeftController && !input.RightPointerIsHandAim;

            if (_rightRig != null)
            {
                if (!showRight)
                {
                    _rightRig.SetVisible(false);
                }
                else
                {
                    UpdateRig(
                        _rightRig,
                        input.RightControllerPos,
                        input.RightControllerRot * Vector3.forward,
                        input.RightTriggerHeld,
                        input.PinchClose01,
                        input.PinchPulse01,
                        idleHitColor: new Color(0.47f, 0.88f, 0.96f, 0.92f),
                        idleMissColor: new Color(0.26f, 0.72f, 0.86f, 0.56f),
                        activeColor: new Color(0.95f, 1.0f, 0.66f, 0.98f));
                }
            }

            if (_leftRig != null)
            {
                if (!showLeft)
                {
                    _leftRig.SetVisible(false);
                }
                else
                {
                    UpdateRig(
                        _leftRig,
                        input.LeftControllerPos,
                        input.LeftControllerRot * Vector3.forward,
                        input.LeftTriggerHeld,
                        0f,
                        input.LeftTriggerPulse01,
                        idleHitColor: new Color(0.62f, 0.86f, 1.0f, 0.92f),
                        idleMissColor: new Color(0.36f, 0.66f, 0.92f, 0.52f),
                        activeColor: new Color(1.0f, 0.89f, 0.56f, 0.98f));
                }
            }
        }

        private static void UpdateRig(
            RayRig rig,
            Vector3 origin,
            Vector3 dir,
            bool pressed,
            float pinchClose,
            float pulse,
            Color idleHitColor,
            Color idleMissColor,
            Color activeColor)
        {
            if (rig.Line == null || rig.Dot == null) return;
            if (!rig.Line.gameObject.activeSelf) rig.Line.gameObject.SetActive(true);

            float rayLen = 3.2f;
            bool hitSomething = Physics.Raycast(new Ray(origin, dir), out RaycastHit hit, 12f);
            if (hitSomething) rayLen = hit.distance;

            Vector3 endPt = origin + dir * rayLen;
            rig.Line.SetPosition(0, origin + dir * 0.015f);
            rig.Line.SetPosition(1, endPt);

            Color beamColor = pressed ? activeColor : (hitSomething ? idleHitColor : idleMissColor);
            if (rig.LineMat != null) rig.LineMat.color = beamColor;

            Vector3 reticlePos = hitSomething ? (hit.point - dir * 0.010f) : endPt;
            float baseSize = Mathf.Clamp(rayLen * 0.0115f, 0.016f, 0.044f);
            Quaternion faceCam = Camera.main != null
                ? Quaternion.LookRotation((reticlePos - Camera.main.transform.position).normalized, Vector3.up)
                : Quaternion.identity;

            if (rig.Dot.gameObject.activeSelf != hitSomething) rig.Dot.gameObject.SetActive(hitSomething);
            if (hitSomething)
            {
                rig.Dot.position = reticlePos;
                float dotSize = pressed ? baseSize * (1.12f + 0.22f * pulse) : baseSize;
                rig.Dot.localScale = Vector3.one * dotSize;
                if (rig.DotMat != null)
                {
                    rig.DotMat.color = pressed
                        ? new Color(0.96f, 1.0f, 0.75f, 1.0f)
                        : new Color(0.89f, 0.98f, 1.0f, 1.0f);
                }
            }

            if (rig.ClosingRing != null)
            {
                bool showClose = !pressed && pinchClose > 0.10f;
                if (rig.ClosingRing.gameObject.activeSelf != showClose) rig.ClosingRing.gameObject.SetActive(showClose);
                if (showClose)
                {
                    float shrink = 2.45f - 1.25f * pinchClose;
                    rig.ClosingRing.position = reticlePos;
                    rig.ClosingRing.rotation = faceCam;
                    rig.ClosingRing.localScale = Vector3.one * (baseSize * shrink * 2.3f);
                    if (rig.CloseRingMat != null) rig.CloseRingMat.color = new Color(1f, 1f, 1f, 0.42f + 0.56f * pinchClose);
                }
            }

            if (rig.ConfirmRing != null)
            {
                bool showConfirm = pulse > 0.01f || (hitSomething && pressed);
                if (rig.ConfirmRing.gameObject.activeSelf != showConfirm) rig.ConfirmRing.gameObject.SetActive(showConfirm);
                if (showConfirm)
                {
                    rig.ConfirmRing.position = reticlePos;
                    rig.ConfirmRing.rotation = faceCam;
                    if (pulse > 0.01f)
                    {
                        float p = 1f - pulse;
                        float ease = 1f - (1f - p) * (1f - p);
                        rig.ConfirmRing.localScale = Vector3.one * (baseSize * (1.30f + 2.65f * ease) * 2.1f);
                        if (rig.ConfirmRingMat != null) rig.ConfirmRingMat.color = new Color(1f, 1f, 1f, pulse * 0.96f);
                    }
                    else
                    {
                        rig.ConfirmRing.localScale = Vector3.one * (baseSize * 1.55f * 2.1f);
                        if (rig.ConfirmRingMat != null) rig.ConfirmRingMat.color = new Color(1f, 1f, 1f, 0.68f);
                    }
                }
            }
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

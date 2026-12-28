using Lumina.Playback;
using UnityEngine;
using UnityEngine.XR;

namespace Lumina.XR
{
    /// <summary>
    /// 1:1 Unity 6 port of ar/xr/objects/hand-guide.js (XRHandGuide):
    /// - Crisp cyan aiming beam that turns blazing lime-gold while pinched
    /// - Live thumb-index closing ring contracting smoothly onto the cursor dot as fingers approach pinch
    /// - Endpoint cursor dot + expanding lime-gold confirmation ripple ring when pinch/trigger clicks!
    /// </summary>
    public sealed class XrPointerRayVisual : MonoBehaviour
    {
        private LineRenderer _line;
        private Transform _reticleDot;
        private Transform _closingRing;
        private Transform _confirmRing;
        private Material _lineMat;
        private Material _dotMat;
        private Material _closeRingMat;
        private Material _confirmRingMat;
        private Texture2D _closeRingTex;
        private Texture2D _confirmRingTex;

        private void Awake()
        {
            Shader simpleSh = Shader.Find("Lumina/SimpleColor") ?? Shader.Find("Sprites/Default");
            Shader uiSh = Shader.Find("UI/Default") ?? simpleSh;
            if (simpleSh == null) return;

            var lineGo = new GameObject("XrHandGuideBeam");
            lineGo.transform.SetParent(transform, false);
            _line = lineGo.AddComponent<LineRenderer>();
            _line.positionCount = 2;
            _line.startWidth = 0.0038f;
            _line.endWidth = 0.0018f;
            _line.useWorldSpace = true;
            _line.shadowCastingMode = UnityEngine.Rendering.ShadowCastingMode.Off;
            _line.receiveShadows = false;
            _lineMat = new Material(simpleSh) { color = new Color(0.47f, 0.88f, 0.96f, 0.78f) };
            _lineMat.SetFloat("_Lit", 0f);
            _line.sharedMaterial = _lineMat;
            lineGo.SetActive(false);

            var dotGo = GameObject.CreatePrimitive(PrimitiveType.Sphere);
            dotGo.name = "XrHandGuideDot";
            Destroy(dotGo.GetComponent<Collider>());
            dotGo.transform.SetParent(transform, false);
            dotGo.transform.localScale = Vector3.one * 0.018f;
            _dotMat = new Material(simpleSh) { color = new Color(0.89f, 0.98f, 1.0f, 1.0f) };
            _dotMat.SetFloat("_Lit", 0f);
            dotGo.GetComponent<Renderer>().sharedMaterial = _dotMat;
            dotGo.SetActive(false);
            _reticleDot = dotGo.transform;

            _closeRingTex = BuildRingTex(new Color(0.65f, 0.96f, 1.0f, 0.94f), new Color(0.28f, 0.82f, 0.95f, 0.40f));
            _confirmRingTex = BuildRingTex(new Color(0.96f, 1.0f, 0.69f, 0.98f), new Color(0.69f, 0.94f, 0.38f, 0.48f));

            _closingRing = BuildRingQuad("XrHandGuideClosingRing", uiSh, _closeRingTex, out _closeRingMat);
            _confirmRing = BuildRingQuad("XrHandGuideConfirmRing", uiSh, _confirmRingTex, out _confirmRingMat);
        }

        private Transform BuildRingQuad(string name, Shader sh, Texture2D tex, out Material mat)
        {
            var go = GameObject.CreatePrimitive(PrimitiveType.Quad);
            go.name = name;
            Destroy(go.GetComponent<Collider>());
            go.transform.SetParent(transform, false);
            mat = new Material(sh) { mainTexture = tex, color = Color.white };
            mat.renderQueue = 3150;
            go.GetComponent<Renderer>().sharedMaterial = mat;
            go.SetActive(false);
            return go.transform;
        }

        private void OnDestroy()
        {
            if (_lineMat != null) Destroy(_lineMat);
            if (_dotMat != null) Destroy(_dotMat);
            if (_closeRingMat != null) Destroy(_closeRingMat);
            if (_confirmRingMat != null) Destroy(_confirmRingMat);
            if (_closeRingTex != null) Destroy(_closeRingTex);
            if (_confirmRingTex != null) Destroy(_confirmRingTex);
        }

        public void UpdateRay(XrInputAdapter input)
        {
            bool show = XRSettings.isDeviceActive && input != null && input.HasRightController;
            if (_line == null || _reticleDot == null) return;

            if (_line.gameObject.activeSelf != show) _line.gameObject.SetActive(show);
            if (!show)
            {
                if (_reticleDot.gameObject.activeSelf) _reticleDot.gameObject.SetActive(false);
                if (_closingRing != null && _closingRing.gameObject.activeSelf) _closingRing.gameObject.SetActive(false);
                if (_confirmRing != null && _confirmRing.gameObject.activeSelf) _confirmRing.gameObject.SetActive(false);
                return;
            }

            Vector3 origin = input.RightControllerPos;
            Vector3 dir = input.RightControllerRot * Vector3.forward;
            float rayLen = 3.2f;
            bool hitSomething = Physics.Raycast(new Ray(origin, dir), out RaycastHit hit, 12f);
            if (hitSomething) rayLen = hit.distance;

            Vector3 endPt = origin + dir * rayLen;
            _line.SetPosition(0, origin + dir * 0.015f);
            _line.SetPosition(1, endPt);

            bool pinched = input.RightTriggerHeld;
            float pinchClose = input.PinchClose01;
            float pinchPulse = input.PinchPulse01;

            // Exact hand-guide.js colors: ice-cyan idle -> blazing lime-gold pinched
            Color beamColor = pinched
                ? new Color(0.95f, 1.0f, 0.66f, 0.98f)
                : (hitSomething
                    ? new Color(0.47f, 0.88f, 0.96f, 0.92f)
                    : new Color(0.26f, 0.72f, 0.86f, 0.56f));
            if (_lineMat != null) _lineMat.color = beamColor;

            Vector3 reticlePos = hitSomething ? (hit.point - dir * 0.010f) : endPt;
            float baseSize = Mathf.Clamp(rayLen * 0.0115f, 0.016f, 0.044f);
            Quaternion faceCam = Camera.main != null
                ? Quaternion.LookRotation((reticlePos - Camera.main.transform.position).normalized, Vector3.up)
                : Quaternion.identity;

            // 1. Endpoint cursor dot
            if (_reticleDot.gameObject.activeSelf != hitSomething) _reticleDot.gameObject.SetActive(hitSomething);
            if (hitSomething)
            {
                _reticleDot.position = reticlePos;
                float dotSize = pinched ? baseSize * (1.12f + 0.22f * pinchPulse) : baseSize;
                _reticleDot.localScale = Vector3.one * dotSize;
                if (_dotMat != null)
                {
                    _dotMat.color = pinched
                        ? new Color(0.96f, 1.0f, 0.75f, 1.0f)
                        : new Color(0.89f, 0.98f, 1.0f, 1.0f);
                }
            }

            // 2. Live thumb-index closing ring (contracts smoothly onto dot as fingers approach pinch!)
            if (_closingRing != null)
            {
                bool showClose = hitSomething && !pinched && pinchClose > 0.14f;
                if (_closingRing.gameObject.activeSelf != showClose) _closingRing.gameObject.SetActive(showClose);
                if (showClose)
                {
                    float shrink = 2.35f - 1.20f * pinchClose;
                    _closingRing.position = reticlePos;
                    _closingRing.rotation = faceCam;
                    _closingRing.localScale = Vector3.one * (baseSize * shrink * 2.2f);
                    if (_closeRingMat != null) _closeRingMat.color = new Color(1f, 1f, 1f, 0.34f + 0.58f * pinchClose);
                }
            }

            // 3. Crisp lime-gold pinch confirmation ripple ring!
            if (_confirmRing != null)
            {
                bool showConfirm = hitSomething && (pinchPulse > 0.01f || pinched);
                if (_confirmRing.gameObject.activeSelf != showConfirm) _confirmRing.gameObject.SetActive(showConfirm);
                if (showConfirm)
                {
                    _confirmRing.position = reticlePos;
                    _confirmRing.rotation = faceCam;
                    if (pinchPulse > 0.01f)
                    {
                        float p = 1f - pinchPulse;
                        float ease = 1f - (1f - p) * (1f - p);
                        _confirmRing.localScale = Vector3.one * (baseSize * (1.30f + 2.65f * ease) * 2.1f);
                        if (_confirmRingMat != null) _confirmRingMat.color = new Color(1f, 1f, 1f, pinchPulse * 0.96f);
                    }
                    else
                    {
                        _confirmRing.localScale = Vector3.one * (baseSize * 1.55f * 2.1f);
                        if (_confirmRingMat != null) _confirmRingMat.color = new Color(1f, 1f, 1f, 0.68f);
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

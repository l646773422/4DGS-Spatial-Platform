using System;
using System.Collections.Generic;
using Lumina.Cinema;
using Lumina.Core;
using Lumina.Playback;
using UnityEngine;
using UnityEngine.UI;
using UnityEngine.XR;

namespace Lumina.Interaction
{
    /// <summary>
    /// 1:1 Unity 6 port of ar/xr/objects/console-renderer.js + ar/xr/premiere/reality-console.js
    /// and sleek hologram gesture VFX:
    /// - Sculpted brushed-titanium Reality Console Pedestal (16-sided plinth + luminous base halo,
    ///   12-sided tapered column + 4 glowing spine ribs, 8-sided 16-deg tilted head + glowing bezel + domed push button)
    /// - Tucked cleanly at the stage edge on desktop (matching Web reality-console.js); label fades in ONLY on hover
    /// - Smooth shader-driven Snap Shockwave Ring, fine-tick Telekinesis Compass, and crisp Plasma Reality Rip seam
    /// </summary>
    public sealed class GestureVfxAndConsole : MonoBehaviour
    {
        private const float ConsoleHeight = 0.92f;
        private const float ConsoleTiltRad = 16f * Mathf.Deg2Rad;
        private const float ButtonRadius = 0.078f;
        private const float ButtonRest = 0.036f;

        public event Action OnRealityConsolePressed;

        public bool PointerOverConsole { get; private set; }
        public bool InVrMode { get; private set; } = true;

        private GameObject _consoleRoot;
        private Mesh _consoleMesh;
        private Material _consoleMat;
        private Material _consoleShockMat;
        private GameObject _consoleShockGo;
        private BoxCollider _consoleCollider;
        private CanvasGroup _consoleLabelGroup;
        private Text _consoleLabel;
        private float _consoleHover;
        private float _consolePressVisual;
        private float _consoleShockAge = 99f;
        private double _consoleCooldownUntil;
        private Vector3 _desktopConsolePos = new Vector3(2.05f, 0f, -1.25f);
        private Vector3 _xrConsolePos = new Vector3(0.53f, 0f, -3.75f);
        private Vector3 _consoleLookSeatPos = new Vector3(0f, 0f, -4.2f);

        public void SetStageConsoleLayout(Vector3 desktopPosUnity, Vector3 xrPosUnity, Vector3 lookSeatPosUnity)
        {
            _desktopConsolePos = desktopPosUnity;
            _xrConsolePos = xrPosUnity;
            _consoleLookSeatPos = lookSeatPosUnity;
        }

        private GameObject _snapOrbGo;
        private Material _snapOrbMat;
        private GameObject _snapRingGo;
        private Material _snapRingMat;
        private float _snapImpactAge = 99f;
        private Vector3 _snapImpactPos;

        private GameObject _ripSeamGo;
        private Material _ripSeamMat;
        private float _ripBurstAge = 99f;

        private GameObject _tkCompassGo;
        private Material _tkCompassMat;

        private GameObject _palmMenuBtnGo;
        private Material _palmMenuBtnMat;

        private static readonly int IdAccent = Shader.PropertyToID("_Accent");
        private static readonly int IdHover = Shader.PropertyToID("_Hover");
        private static readonly int IdPress = Shader.PropertyToID("_Press");
        private static readonly int IdPulse = Shader.PropertyToID("_Pulse");
        private static readonly int IdClock = Shader.PropertyToID("_Clock");
        private static readonly int IdColor = Shader.PropertyToID("_Color");
        private static readonly int IdMode = Shader.PropertyToID("_Mode");
        private static readonly int IdProgress = Shader.PropertyToID("_Progress");
        private static readonly int IdAlpha = Shader.PropertyToID("_Alpha");

        private static readonly Color AccentAmber = new Color(0.86f, 0.58f, 0.26f, 1f);
        private static readonly Color AccentIce = new Color(0.27f, 0.64f, 0.84f, 1f);

        private void Awake()
        {
            BuildSculptedConsole();
            BuildHologramVfx();
            SetInVrMode(true);
        }

        private void OnDestroy()
        {
            if (_consoleMesh != null) Destroy(_consoleMesh);
            if (_consoleMat != null) Destroy(_consoleMat);
            if (_consoleShockMat != null) Destroy(_consoleShockMat);
            if (_snapOrbMat != null) Destroy(_snapOrbMat);
            if (_snapRingMat != null) Destroy(_snapRingMat);
            if (_ripSeamMat != null) Destroy(_ripSeamMat);
            if (_tkCompassMat != null) Destroy(_tkCompassMat);
            if (_palmMenuBtnMat != null) Destroy(_palmMenuBtnMat);
        }

        public void SetInVrMode(bool inVr)
        {
            InVrMode = inVr;
            if (_consoleLabel != null)
                _consoleLabel.text = inVr ? "现实穿透 · MR" : "沉浸 VR";
            Color accent = inVr ? AccentAmber : AccentIce;
            if (_consoleMat != null) _consoleMat.SetColor(IdAccent, accent);
            if (_consoleShockMat != null) _consoleShockMat.SetColor(IdColor, accent);
        }

        public void TriggerSnapImpact(Vector3 worldPos, bool warmGold = true)
        {
            _snapImpactPos = worldPos;
            _snapImpactAge = 0f;
            if (_snapRingMat != null)
            {
                _snapRingMat.SetColor(IdColor, warmGold
                    ? new Color(1.0f, 0.78f, 0.34f, 1f)
                    : new Color(0.32f, 0.86f, 1.0f, 1f));
            }
        }

        public void TriggerRealityRipBurst(Vector3 midPos, bool enteringVr)
        {
            _ripBurstAge = 0f;
            if (_ripSeamGo != null)
            {
                _ripSeamGo.transform.position = midPos;
                if (Camera.main != null)
                {
                    Vector3 toCam = Camera.main.transform.position - midPos;
                    toCam.y = 0f;
                    if (toCam.sqrMagnitude > 1e-4f)
                        _ripSeamGo.transform.rotation = Quaternion.LookRotation(-toCam.normalized, Vector3.up);
                }
            }
            if (_ripSeamMat != null)
            {
                _ripSeamMat.SetColor(IdColor, enteringVr
                    ? new Color(0.28f, 0.88f, 1.0f, 1f)
                    : new Color(1.0f, 0.70f, 0.28f, 1f));
            }
        }

        public void SetConsoleVisible(bool visible)
        {
            if (_consoleRoot != null && _consoleRoot.activeSelf != visible)
                _consoleRoot.SetActive(visible);
        }

        public void UpdateAll(
            bool activeInTheatre,
            bool showConsole,
            XrInputAdapter input,
            in HandFrame21 leftHand,
            in HandFrame21 rightHand,
            in HandGestureResult gestures,
            Vector3 actorPos,
            float actorYawDeg,
            float dt)
        {
            PointerOverConsole = false;
            SetConsoleVisible(activeInTheatre && showConsole);

            // 1. Sculpted Physical Reality Console (tucked unobtrusively at far wing edge on desktop; XR at arm's reach)
            if (activeInTheatre && showConsole && _consoleRoot != null)
            {
                Vector3 desiredPos = XRSettings.isDeviceActive
                    ? _xrConsolePos
                    : _desktopConsolePos;
                float scale = XRSettings.isDeviceActive ? 0.96f : 0.68f;
                _consoleRoot.transform.localPosition = desiredPos;
                _consoleRoot.transform.localScale = Vector3.one * scale;

                Vector3 toSeat = _consoleLookSeatPos - desiredPos;
                toSeat.y = 0f;
                if (toSeat.sqrMagnitude > 1e-4f)
                    _consoleRoot.transform.localRotation = Quaternion.LookRotation(toSeat.normalized, Vector3.up);

                float targetPress = 0f;
                bool hovered = false;

                // Hand poke check against domed button center
                Vector3 btnWorld = _consoleRoot.transform.TransformPoint(new Vector3(0f, ConsoleHeight + ButtonRest, 0.015f));
                if (Time.realtimeSinceStartup >= _consoleCooldownUntil)
                {
                    float minDist = 99f;
                    if (leftHand.Tracked && leftHand.Joints != null)
                        minDist = Mathf.Min(minDist, Vector3.Distance(ToVec3(leftHand.Joints[8]), btnWorld));
                    if (rightHand.Tracked && rightHand.Joints != null)
                        minDist = Mathf.Min(minDist, Vector3.Distance(ToVec3(rightHand.Joints[8]), btnWorld));
                    if (minDist < 0.20f) hovered = true;
                    if (minDist < 0.08f)
                    {
                        targetPress = Mathf.Clamp01((0.08f - minDist) / 0.045f);
                        if (targetPress >= 0.68f) PressConsole();
                    }
                }

                if (input != null && input.TryResolveUiPointer(RaycastConsoleDistance, out Ray ray, out bool clicked, out _) &&
                    _consoleCollider != null && _consoleCollider.Raycast(ray, out RaycastHit consoleHit, 6.5f))
                {
                    PointerOverConsole = true;
                    hovered = true;
                    input.ReportInteractiveHover("console:reality", consoleHit.point, consoleHit.distance);
                    if (clicked && Time.realtimeSinceStartup >= _consoleCooldownUntil)
                        PressConsole();
                }

                _consoleHover = Mathf.MoveTowards(_consoleHover, hovered ? 1f : 0f, dt * 6f);
                _consolePressVisual = Mathf.MoveTowards(_consolePressVisual, targetPress, dt * 6f);
                _consoleShockAge += dt;
                float pulse = Mathf.Clamp01(1f - _consoleShockAge / 0.55f);

                if (_consoleMat != null)
                {
                    _consoleMat.SetFloat(IdHover, _consoleHover);
                    _consoleMat.SetFloat(IdPress, _consolePressVisual);
                    _consoleMat.SetFloat(IdPulse, pulse * pulse);
                    _consoleMat.SetFloat(IdClock, Time.time);
                }

                // Exact reality-console.js rule: label ONLY fades in on hover (zero clutter during show!)
                if (_consoleLabelGroup != null)
                {
                    _consoleLabelGroup.alpha = Mathf.SmoothStep(0f, 1f, Mathf.Clamp01((_consoleHover - 0.1f) / 0.7f));
                }

                if (_consoleShockGo != null)
                {
                    bool showShock = _consoleShockAge < 0.52f;
                    if (_consoleShockGo.activeSelf != showShock) _consoleShockGo.SetActive(showShock);
                    if (showShock && _consoleShockMat != null)
                    {
                        float p = _consoleShockAge / 0.52f;
                        _consoleShockMat.SetFloat(IdProgress, p);
                        _consoleShockMat.SetFloat(IdAlpha, 0.9f);
                    }
                }
            }

            // 2. Snap Charge Frost-Mist Orb
            if (_snapOrbGo != null)
            {
                bool charging = gestures.SnapPhase == 1 || gestures.SnapPhase == 2;
                if (_snapOrbGo.activeSelf != charging) _snapOrbGo.SetActive(charging);
                if (charging)
                {
                    _snapOrbGo.transform.position = ToVec3(gestures.SnapWorldPos);
                    if (Camera.main != null) _snapOrbGo.transform.rotation = Camera.main.transform.rotation;
                    float sz = 0.14f + 0.08f * gestures.SnapChargeProgress;
                    _snapOrbGo.transform.localScale = Vector3.one * sz;
                    if (_snapOrbMat != null)
                    {
                        _snapOrbMat.SetColor(IdColor, Color.Lerp(
                            new Color(0.62f, 0.84f, 1.0f, 1f),
                            new Color(1.0f, 0.78f, 0.30f, 1f),
                            gestures.SnapChargeProgress));
                        _snapOrbMat.SetFloat(IdAlpha, 0.55f + 0.35f * gestures.SnapChargeProgress);
                    }
                }
            }

            // 3. Snap Impact Expanding Gaussian Floor Shockwave Ring
            _snapImpactAge += dt;
            if (_snapRingGo != null)
            {
                bool showRing = _snapImpactAge < 0.78f;
                if (_snapRingGo.activeSelf != showRing) _snapRingGo.SetActive(showRing);
                if (showRing)
                {
                    float p = Mathf.Clamp01(_snapImpactAge / 0.78f);
                    _snapRingGo.transform.position = new Vector3(_snapImpactPos.x, 0.014f, _snapImpactPos.z);
                    if (_snapRingMat != null)
                    {
                        _snapRingMat.SetFloat(IdProgress, 1f - (1f - p) * (1f - p));
                        _snapRingMat.SetFloat(IdAlpha, 0.85f);
                        _snapRingMat.SetFloat(IdClock, Time.time);
                    }
                }
            }

            // 4. Crisp Plasma Crack Reality Rip Seam
            _ripBurstAge += dt;
            if (_ripSeamGo != null)
            {
                bool showRip = gestures.RipPhase >= 1 || _ripBurstAge < 0.45f;
                if (_ripSeamGo.activeSelf != showRip) _ripSeamGo.SetActive(showRip);
                if (showRip)
                {
                    float alpha = 1f;
                    if (gestures.RipPhase >= 1)
                    {
                        _ripSeamGo.transform.position = ToVec3(gestures.RipMidPos);
                        float span = Mathf.Max(0.28f, gestures.RipSpan.Length * 1.3f);
                        _ripSeamGo.transform.localScale = new Vector3(span, 0.24f, 1f);
                        alpha = 0.45f + 0.55f * gestures.RipProgress;
                    }
                    else
                    {
                        float p = _ripBurstAge / 0.45f;
                        _ripSeamGo.transform.localScale = new Vector3(0.55f + p * 1.85f, 0.32f, 1f);
                        alpha = (1f - p) * (1f - p);
                    }
                    if (_ripSeamMat != null)
                    {
                        _ripSeamMat.SetFloat(IdAlpha, alpha);
                        _ripSeamMat.SetFloat(IdClock, Time.time);
                    }
                }
            }

            // 5. Holographic Fine-Tick Telekinesis Floor Compass
            if (_tkCompassGo != null)
            {
                bool showTk = activeInTheatre && gestures.TelekinesisLocked;
                if (_tkCompassGo.activeSelf != showTk) _tkCompassGo.SetActive(showTk);
                if (showTk)
                {
                    _tkCompassGo.transform.position = new Vector3(actorPos.x, actorPos.y + 0.012f, actorPos.z);
                    _tkCompassGo.transform.rotation = Quaternion.Euler(90f, actorYawDeg, 0f);
                    if (_tkCompassMat != null) _tkCompassMat.SetFloat(IdClock, Time.time);
                }
            }

            // 6. Left Palm Menu Holographic Button
            if (_palmMenuBtnGo != null)
            {
                bool showPalmBtn = activeInTheatre && gestures.PalmMenuVisible;
                if (_palmMenuBtnGo.activeSelf != showPalmBtn) _palmMenuBtnGo.SetActive(showPalmBtn);
                if (showPalmBtn)
                {
                    _palmMenuBtnGo.transform.position = ToVec3(gestures.PalmMenuPos);
                    if (Camera.main != null) _palmMenuBtnGo.transform.rotation = Camera.main.transform.rotation;
                    float s = 0.038f * (1f + 0.16f * gestures.PalmMenuProximity);
                    _palmMenuBtnGo.transform.localScale = Vector3.one * s;
                    if (_palmMenuBtnMat != null)
                    {
                        _palmMenuBtnMat.SetColor(IdColor, gestures.PalmMenuProximity > 0.35f
                            ? new Color(0.42f, 1.0f, 0.56f, 1f)
                            : new Color(0.24f, 0.88f, 1.0f, 1f));
                    }
                }
            }
        }

        public void SetTelekinesisVisualActive(bool active, Vector3 actorPos, float actorYawDeg)
        {
            if (_tkCompassGo == null) return;
            _tkCompassGo.SetActive(active);
            if (active)
            {
                _tkCompassGo.transform.position = new Vector3(actorPos.x, actorPos.y + 0.012f, actorPos.z);
                _tkCompassGo.transform.rotation = Quaternion.Euler(90f, actorYawDeg, 0f);
                if (_tkCompassMat != null) _tkCompassMat.SetFloat(IdClock, Time.time);
            }
        }

        private void PressConsole()
        {
            _consoleCooldownUntil = Time.realtimeSinceStartup + 0.90;
            _consolePressVisual = 1f;
            _consoleShockAge = 0f;
            OnRealityConsolePressed?.Invoke();
        }

        private void BuildSculptedConsole()
        {
            Shader consoleSh = Shader.Find("Lumina/Console") ?? Shader.Find("Lumina/SimpleColor");
            Shader holoSh = Shader.Find("Lumina/HologramRing") ?? Shader.Find("Lumina/ParticleMote");
            if (consoleSh == null) return;

            _consoleRoot = new GameObject("RealityConsolePedestal");
            _consoleRoot.transform.SetParent(transform, false);

            _consoleMesh = BuildConsolePedestalMesh();
            _consoleMat = new Material(consoleSh);
            _consoleMat.SetColor(IdAccent, AccentAmber);
            _consoleMat.SetVector("_DeckNormal", new Vector4(0f, Mathf.Cos(ConsoleTiltRad), Mathf.Sin(ConsoleTiltRad), 0f));

            var meshGo = new GameObject("SculptedPedestalMesh");
            meshGo.transform.SetParent(_consoleRoot.transform, false);
            meshGo.AddComponent<MeshFilter>().sharedMesh = _consoleMesh;
            meshGo.AddComponent<MeshRenderer>().sharedMaterial = _consoleMat;

            var hitGo = new GameObject("ConsoleHitBox");
            hitGo.transform.SetParent(_consoleRoot.transform, false);
            hitGo.transform.localPosition = new Vector3(0f, ConsoleHeight + 0.02f, 0.015f);
            _consoleCollider = hitGo.AddComponent<BoxCollider>();
            _consoleCollider.size = new Vector3(0.32f, 0.22f, 0.28f);

            // Press expanding ring on deck surface
            if (holoSh != null)
            {
                _consoleShockGo = GameObject.CreatePrimitive(PrimitiveType.Quad);
                _consoleShockGo.name = "ConsolePressRing";
                Destroy(_consoleShockGo.GetComponent<Collider>());
                _consoleShockGo.transform.SetParent(_consoleRoot.transform, false);
                _consoleShockGo.transform.localPosition = new Vector3(0f, ConsoleHeight + 0.03f, 0.02f);
                _consoleShockGo.transform.localRotation = Quaternion.Euler(90f - 16f, 0f, 0f);
                _consoleShockGo.transform.localScale = Vector3.one * 0.52f;
                _consoleShockMat = new Material(holoSh);
                _consoleShockMat.SetColor(IdColor, AccentAmber);
                _consoleShockMat.SetFloat(IdMode, 0f);
                _consoleShockGo.GetComponent<Renderer>().sharedMaterial = _consoleShockMat;
                _consoleShockGo.SetActive(false);
            }

            // Hover-only subtle floating label above deck (hidden when idle!)
            var lblGo = new GameObject("ConsoleLabel", typeof(RectTransform), typeof(Canvas), typeof(CanvasGroup));
            lblGo.transform.SetParent(_consoleRoot.transform, false);
            lblGo.transform.localPosition = new Vector3(0f, 1.15f, 0.02f);
            lblGo.transform.localRotation = Quaternion.Euler(0f, 180f, 0f);
            lblGo.GetComponent<Canvas>().renderMode = RenderMode.WorldSpace;
            var rt = lblGo.GetComponent<RectTransform>();
            rt.sizeDelta = new Vector2(380f, 76f);
            rt.localScale = Vector3.one * (0.34f / 380f);
            _consoleLabelGroup = lblGo.GetComponent<CanvasGroup>();
            _consoleLabelGroup.alpha = 0f;
            _consoleLabel = LuminaUiHelper.AddUiText(lblGo.transform, "Txt", "现实穿透 · MR", 36,
                LuminaUiHelper.Hex(0xF6EAD4), TextAnchor.MiddleCenter,
                Vector2.zero, Vector2.one, Vector2.zero, Vector2.zero, FontStyle.Bold);

            _consoleRoot.SetActive(false);
        }

        private void BuildHologramVfx()
        {
            Shader holoSh = Shader.Find("Lumina/HologramRing") ?? Shader.Find("Lumina/ParticleMote");
            if (holoSh == null) return;

            // Snap Charge Orb (soft radial aura)
            _snapOrbGo = GameObject.CreatePrimitive(PrimitiveType.Quad);
            _snapOrbGo.name = "SnapChargeOrb";
            Destroy(_snapOrbGo.GetComponent<Collider>());
            _snapOrbGo.transform.SetParent(transform, false);
            _snapOrbMat = new Material(holoSh);
            _snapOrbMat.SetFloat(IdMode, 3f);
            _snapOrbMat.SetColor(IdColor, new Color(0.65f, 0.85f, 1f, 1f));
            _snapOrbGo.GetComponent<Renderer>().sharedMaterial = _snapOrbMat;
            _snapOrbGo.SetActive(false);

            // Snap Impact Floor Shockwave Ring (smooth Gaussian wave quad, 3.4m diameter)
            _snapRingGo = GameObject.CreatePrimitive(PrimitiveType.Quad);
            _snapRingGo.name = "SnapImpactRing";
            Destroy(_snapRingGo.GetComponent<Collider>());
            _snapRingGo.transform.SetParent(transform, false);
            _snapRingGo.transform.localRotation = Quaternion.Euler(90f, 0f, 0f);
            _snapRingGo.transform.localScale = new Vector3(3.4f, 3.4f, 1f);
            _snapRingMat = new Material(holoSh);
            _snapRingMat.SetFloat(IdMode, 0f);
            _snapRingMat.SetColor(IdColor, new Color(1.0f, 0.78f, 0.34f, 1f));
            _snapRingGo.GetComponent<Renderer>().sharedMaterial = _snapRingMat;
            _snapRingGo.SetActive(false);

            // Reality Rip Crisp Plasma Seam
            _ripSeamGo = GameObject.CreatePrimitive(PrimitiveType.Quad);
            _ripSeamGo.name = "RealityRipSeam";
            Destroy(_ripSeamGo.GetComponent<Collider>());
            _ripSeamGo.transform.SetParent(transform, false);
            _ripSeamMat = new Material(holoSh);
            _ripSeamMat.SetFloat(IdMode, 2f);
            _ripSeamMat.SetColor(IdColor, new Color(0.28f, 0.88f, 1f, 1f));
            _ripSeamGo.GetComponent<Renderer>().sharedMaterial = _ripSeamMat;
            _ripSeamGo.SetActive(false);

            // Delicate Holographic Telekinesis Floor Compass (1.42m diameter)
            _tkCompassGo = GameObject.CreatePrimitive(PrimitiveType.Quad);
            _tkCompassGo.name = "TelekinesisCompass";
            Destroy(_tkCompassGo.GetComponent<Collider>());
            _tkCompassGo.transform.SetParent(transform, false);
            _tkCompassGo.transform.localRotation = Quaternion.Euler(90f, 0f, 0f);
            _tkCompassGo.transform.localScale = new Vector3(1.42f, 1.42f, 1f);
            _tkCompassMat = new Material(holoSh);
            _tkCompassMat.SetFloat(IdMode, 1f);
            _tkCompassMat.SetColor(IdColor, new Color(0.36f, 0.86f, 1.0f, 1f));
            _tkCompassMat.SetFloat(IdAlpha, 0.78f);
            _tkCompassGo.GetComponent<Renderer>().sharedMaterial = _tkCompassMat;
            _tkCompassGo.SetActive(false);

            // Left Palm Menu Holographic Ring Button
            _palmMenuBtnGo = GameObject.CreatePrimitive(PrimitiveType.Quad);
            _palmMenuBtnGo.name = "LeftPalmMenuButton";
            Destroy(_palmMenuBtnGo.GetComponent<Collider>());
            _palmMenuBtnGo.transform.SetParent(transform, false);
            _palmMenuBtnMat = new Material(holoSh);
            _palmMenuBtnMat.SetFloat(IdMode, 1f);
            _palmMenuBtnMat.SetColor(IdColor, new Color(0.24f, 0.88f, 1.0f, 1f));
            _palmMenuBtnMat.SetFloat(IdAlpha, 0.9f);
            _palmMenuBtnGo.GetComponent<Renderer>().sharedMaterial = _palmMenuBtnMat;
            _palmMenuBtnGo.SetActive(false);
        }

        /// <summary>1:1 C# port of ar/xr/objects/console-renderer.js buildMeshData().</summary>
        private static Mesh BuildConsolePedestalMesh()
        {
            var verts = new List<Vector3>(2048);
            var norms = new List<Vector3>(2048);
            var uvs = new List<Vector2>(2048);
            var tris = new List<int>(4096);

            Vector3 deckLocal = new Vector3(0f, ConsoleHeight, 0.015f);
            Vector3 deckRight = new Vector3(1f, 0f, 0f);
            Vector3 deckUp = new Vector3(0f, -Mathf.Sin(ConsoleTiltRad), Mathf.Cos(ConsoleTiltRad));
            Vector3 deckNormal = new Vector3(0f, Mathf.Cos(ConsoleTiltRad), Mathf.Sin(ConsoleTiltRad));

            Vector3 DeckPt(float u, float v, float w) => deckLocal + deckRight * u + deckUp * v + deckNormal * w;
            Vector3 YRingPt(float r, float y, float a) => new Vector3(Mathf.Cos(a) * r, y, Mathf.Sin(a) * r);
            Vector3 DeckRingPt(float r, float w, float a) => DeckPt(Mathf.Cos(a) * r, Mathf.Sin(a) * r, w);

            int Push(Vector3 p, Vector3 n, float part)
            {
                verts.Add(p);
                norms.Add(n.sqrMagnitude > 1e-8f ? n.normalized : Vector3.up);
                uvs.Add(new Vector2(part, 0f));
                return verts.Count - 1;
            }

            void AddQuad(Vector3 a, Vector3 b, Vector3 c, Vector3 d, float part)
            {
                Vector3 n = Vector3.Cross(b - a, d - a);
                int ia = Push(a, n, part), ib = Push(b, n, part), ic = Push(c, n, part), id = Push(d, n, part);
                tris.Add(ia); tris.Add(ic); tris.Add(ib);
                tris.Add(ia); tris.Add(id); tris.Add(ic);
            }

            void AddLoft(int segs, (float r, float h)[] rings, Func<float, float, float, Vector3> ptAt, float part, float phase = 0f)
            {
                for (int r = 0; r < rings.Length - 1; r++)
                {
                    var r0 = rings[r];
                    var r1 = rings[r + 1];
                    for (int i = 0; i < segs; i++)
                    {
                        float a0 = phase + i * Mathf.PI * 2f / segs;
                        float a1 = phase + (i + 1) * Mathf.PI * 2f / segs;
                        AddQuad(ptAt(r0.r, r0.h, a0), ptAt(r0.r, r0.h, a1), ptAt(r1.r, r1.h, a1), ptAt(r1.r, r1.h, a0), part);
                    }
                }
            }

            void AddBox(Vector3 center, Vector3 half, float part, Vector3 rx, Vector3 ry, Vector3 rz)
            {
                Vector3 Pt(float sx, float sy, float sz) => center + rx * (sx * half.x) + ry * (sy * half.y) + rz * (sz * half.z);
                AddQuad(Pt(-1, -1, 1), Pt(1, -1, 1), Pt(1, 1, 1), Pt(-1, 1, 1), part);
                AddQuad(Pt(1, -1, -1), Pt(-1, -1, -1), Pt(-1, 1, -1), Pt(1, 1, -1), part);
                AddQuad(Pt(1, -1, 1), Pt(1, -1, -1), Pt(1, 1, -1), Pt(1, 1, 1), part);
                AddQuad(Pt(-1, -1, -1), Pt(-1, -1, 1), Pt(-1, 1, 1), Pt(-1, 1, -1), part);
                AddQuad(Pt(-1, 1, 1), Pt(1, 1, 1), Pt(1, 1, -1), Pt(-1, 1, -1), part);
                AddQuad(Pt(-1, -1, -1), Pt(1, -1, -1), Pt(1, -1, 1), Pt(-1, -1, 1), part);
            }

            // 1. Beveled floor plinth + luminous base halo ring
            AddLoft(16, new[] { (0.215f, 0f), (0.215f, 0.018f), (0.185f, 0.042f), (0.115f, 0.058f) }, YRingPt, 0f);
            AddLoft(24, new[] { (0.222f, 0.004f), (0.222f, 0.016f), (0.198f, 0.022f) }, YRingPt, 1f);

            // 2. Tapered 12-sided brushed titanium column + 4 glowing spine ribs
            AddLoft(12, new[] { (0.105f, 0.056f), (0.072f, 0.42f), (0.098f, 0.80f) }, YRingPt, 0f);
            for (int i = 0; i < 4; i++)
            {
                float a = i * Mathf.PI * 0.5f + Mathf.PI * 0.25f;
                float cx = Mathf.Cos(a), cz = Mathf.Sin(a);
                AddBox(new Vector3(cx * 0.086f, 0.43f, cz * 0.086f), new Vector3(0.011f, 0.34f, 0.008f), 1f,
                    new Vector3(cx, 0f, cz), Vector3.up, new Vector3(-cz, 0f, cx));
            }

            // 3. Tilted octagonal console head + luminous circular bezel ring
            AddLoft(8, new[] {
                (0.001f, -0.13f), (0.085f, -0.13f), (0.155f, -0.095f),
                (0.178f, -0.024f), (0.160f, 0f), (0.088f, 0f)
            }, DeckRingPt, 0f, Mathf.PI / 8f);
            AddLoft(24, new[] { (0.106f, 0f), (0.106f, 0.012f), (0.086f, 0.014f), (0.086f, 0.002f) }, DeckRingPt, 1f);

            // 4. Domed luminous push button (part = 2 so shader depresses it along _DeckNormal on press!)
            AddLoft(24, new[] {
                (ButtonRadius, 0.002f),
                (ButtonRadius, ButtonRest * 0.72f),
                (ButtonRadius * 0.86f, ButtonRest * 0.96f),
                (ButtonRadius * 0.45f, ButtonRest * 1.08f),
                (0.001f, ButtonRest * 1.12f)
            }, DeckRingPt, 2f);

            var mesh = new Mesh { name = "SculptedRealityConsole" };
            mesh.SetVertices(verts);
            mesh.SetNormals(norms);
            mesh.SetUVs(0, uvs);
            mesh.SetTriangles(tris, 0);
            mesh.RecalculateBounds();
            return mesh;
        }

        private float RaycastConsoleDistance(Ray ray)
        {
            if (_consoleCollider != null && _consoleCollider.Raycast(ray, out RaycastHit hit, 6.5f))
                return hit.distance;
            return -1f;
        }

        private static Vector3 ToVec3(Float3 v) => new Vector3(v.X, v.Y, v.Z);
    }
}

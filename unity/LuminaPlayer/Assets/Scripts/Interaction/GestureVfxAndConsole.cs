using System;
using Lumina.Cinema;
using Lumina.Core;
using Lumina.Playback;
using UnityEngine;
using UnityEngine.UI;
using UnityEngine.XR;

namespace Lumina.Interaction
{
    /// <summary>
    /// Renders and drives P3 spatial gesture VFX & the physical Reality Console Pedestal:
    /// - Physical Reality Console (height 0.92m, 16-deg deck, 0.078m domed push button, hand poke + ray + desktop click)
    /// - Snap Charge frost-mist orb + 3-stage Snap Impact flash & floor shockwave ring (0.32..3.27m)
    /// - Two-Hand Reality Rip plasma seam VFX (cyan MR->VR / amber VR->MR)
    /// - Right-Hand Telekinesis palm halo + floor compass ring with forward chevron
    /// - Left Palm Menu holographic 2cm button
    /// </summary>
    public sealed class GestureVfxAndConsole : MonoBehaviour
    {
        public event Action OnRealityConsolePressed;

        public bool PointerOverConsole { get; private set; }
        public bool InVrMode { get; private set; } = true;

        private GameObject _consoleRoot;
        private Transform _consoleButtonTransform;
        private Material _consoleBodyMat;
        private Material _consoleButtonMat;
        private Material _consoleShockMat;
        private Transform _consoleShockRing;
        private BoxCollider _consoleCollider;
        private Text _consoleLabel;
        private float _consolePressVisual;
        private float _consoleShockAge = 99f;
        private double _consoleCooldownUntil;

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

        private void Awake()
        {
            BuildConsole();
            BuildGestureVfx();
        }

        private void OnDestroy()
        {
            if (_consoleBodyMat != null) Destroy(_consoleBodyMat);
            if (_consoleButtonMat != null) Destroy(_consoleButtonMat);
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
            {
                _consoleLabel.text = inVr ? "切换现实 · MR" : "进入星穹 · VR";
            }
            if (_consoleButtonMat != null)
            {
                _consoleButtonMat.color = inVr
                    ? new Color(0.24f, 0.90f, 1.0f, 1f)
                    : new Color(1.0f, 0.72f, 0.24f, 1f);
            }
        }

        public void TriggerSnapImpact(Vector3 worldPos, bool warmGold = true)
        {
            _snapImpactPos = worldPos;
            _snapImpactAge = 0f;
            if (_snapRingMat != null)
            {
                _snapRingMat.color = warmGold
                    ? new Color(1.0f, 0.78f, 0.30f, 1f)
                    : new Color(0.26f, 0.90f, 1.0f, 1f);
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
                _ripSeamMat.color = enteringVr
                    ? new Color(0.24f, 0.92f, 1.0f, 1f)
                    : new Color(1.0f, 0.72f, 0.24f, 1f);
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

            // 1. Physical Reality Console interaction (hand push + VR ray + Desktop click)
            if (activeInTheatre && showConsole && _consoleRoot != null)
            {
                // XR placement: (0.53, 0, -3.75), Desktop placement: (1.16, 0, -1.80) facing seat (0, 1.55, -4.2)
                Vector3 desiredPos = XRSettings.isDeviceActive
                    ? new Vector3(0.53f, 0f, -3.75f)
                    : new Vector3(1.16f, 0f, -1.80f);
                _consoleRoot.transform.localPosition = desiredPos;
                Vector3 toSeat = new Vector3(0f, 0f, -4.2f) - desiredPos;
                if (toSeat.sqrMagnitude > 1e-4f)
                    _consoleRoot.transform.localRotation = Quaternion.LookRotation(-toSeat.normalized, Vector3.up);

                float targetPress = 0f;
                // Hand poke check (index/middle tips against domed button top)
                if (_consoleButtonTransform != null && Time.realtimeSinceStartup >= _consoleCooldownUntil)
                {
                    Vector3 btnWorld = _consoleButtonTransform.position;
                    float minDist = 99f;
                    if (leftHand.Tracked && leftHand.Joints != null)
                        minDist = Mathf.Min(minDist, Vector3.Distance(ToVec3(leftHand.Joints[8]), btnWorld));
                    if (rightHand.Tracked && rightHand.Joints != null)
                        minDist = Mathf.Min(minDist, Vector3.Distance(ToVec3(rightHand.Joints[8]), btnWorld));
                    if (minDist < 0.08f)
                    {
                        targetPress = Mathf.Clamp01((0.08f - minDist) / 0.045f);
                        if (targetPress >= 0.68f) PressConsole();
                    }
                }

                // Ray hit (VR controller / hand ray / Desktop mouse)
                if (TryGetPointerRay(input, out Ray ray) && _consoleCollider != null &&
                    _consoleCollider.Raycast(ray, out _, 5.5f))
                {
                    PointerOverConsole = true;
                    targetPress = Mathf.Max(targetPress, 0.35f);
                    bool clicked = XRSettings.isDeviceActive ? input.RightTriggerPressed : input.DesktopLeftClickPressed;
                    if (clicked && Time.realtimeSinceStartup >= _consoleCooldownUntil)
                        PressConsole();
                }

                _consolePressVisual = Mathf.MoveTowards(_consolePressVisual, targetPress, dt * 8f);
                if (_consoleButtonTransform != null)
                {
                    _consoleButtonTransform.localPosition = new Vector3(0f, 0.945f - _consolePressVisual * 0.026f, 0.015f);
                }

                _consoleShockAge += dt;
                if (_consoleShockRing != null)
                {
                    bool showShock = _consoleShockAge < 0.52f;
                    if (_consoleShockRing.gameObject.activeSelf != showShock)
                        _consoleShockRing.gameObject.SetActive(showShock);
                    if (showShock)
                    {
                        float p = _consoleShockAge / 0.52f;
                        float s = 0.16f + p * 0.65f;
                        _consoleShockRing.localScale = new Vector3(s, 0.008f, s);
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
                    float sz = 0.11f + 0.06f * gestures.SnapChargeProgress;
                    _snapOrbGo.transform.localScale = Vector3.one * sz;
                    if (_snapOrbMat != null)
                    {
                        _snapOrbMat.color = Color.Lerp(
                            new Color(0.62f, 0.82f, 0.98f, 1f),
                            new Color(1.0f, 0.78f, 0.25f, 1f),
                            gestures.SnapChargeProgress);
                    }
                }
            }

            // 3. Snap Impact Floor Shockwave Ring (0.32..3.27m over 0.70s)
            _snapImpactAge += dt;
            if (_snapRingGo != null)
            {
                bool showRing = _snapImpactAge < 0.72f;
                if (_snapRingGo.activeSelf != showRing) _snapRingGo.SetActive(showRing);
                if (showRing)
                {
                    float p = Mathf.Clamp01(_snapImpactAge / 0.72f);
                    float diameter = Mathf.Lerp(0.32f, 3.27f, 1f - (1f - p) * (1f - p));
                    _snapRingGo.transform.position = new Vector3(_snapImpactPos.x, 0.014f, _snapImpactPos.z);
                    _snapRingGo.transform.localScale = new Vector3(diameter, 0.01f, diameter);
                }
            }

            // 4. Two-Hand Reality Rip Plasma Seam
            _ripBurstAge += dt;
            if (_ripSeamGo != null)
            {
                bool showRip = gestures.RipPhase >= 1 || _ripBurstAge < 0.45f;
                if (_ripSeamGo.activeSelf != showRip) _ripSeamGo.SetActive(showRip);
                if (showRip)
                {
                    if (gestures.RipPhase >= 1)
                    {
                        _ripSeamGo.transform.position = ToVec3(gestures.RipMidPos);
                        float span = Mathf.Max(0.22f, gestures.RipSpan.Length * 1.25f);
                        float h = 0.08f + 0.22f * gestures.RipProgress;
                        _ripSeamGo.transform.localScale = new Vector3(span, h, 0.02f);
                    }
                    else
                    {
                        float p = _ripBurstAge / 0.45f;
                        _ripSeamGo.transform.localScale = new Vector3(0.45f + p * 1.9f, 0.28f * (1f - p), 0.02f);
                    }
                }
            }

            // 5. Telekinesis Floor Compass Ring around actor
            if (_tkCompassGo != null)
            {
                bool showTk = activeInTheatre && gestures.TelekinesisLocked;
                if (_tkCompassGo.activeSelf != showTk) _tkCompassGo.SetActive(showTk);
                if (showTk)
                {
                    _tkCompassGo.transform.position = new Vector3(actorPos.x, actorPos.y + 0.012f, actorPos.z);
                    _tkCompassGo.transform.rotation = Quaternion.Euler(0f, actorYawDeg, 0f);
                }
            }

            // 6. Left Palm Menu Holographic Button (2cm glowing disc)
            if (_palmMenuBtnGo != null)
            {
                bool showPalmBtn = activeInTheatre && gestures.PalmMenuVisible;
                if (_palmMenuBtnGo.activeSelf != showPalmBtn) _palmMenuBtnGo.SetActive(showPalmBtn);
                if (showPalmBtn)
                {
                    _palmMenuBtnGo.transform.position = ToVec3(gestures.PalmMenuPos);
                    if (Camera.main != null)
                        _palmMenuBtnGo.transform.LookAt(Camera.main.transform.position);
                    float s = 0.022f * (1f + 0.16f * gestures.PalmMenuProximity);
                    _palmMenuBtnGo.transform.localScale = new Vector3(s, s, 0.004f);
                    if (_palmMenuBtnMat != null)
                    {
                        _palmMenuBtnMat.color = gestures.PalmMenuProximity > 0.35f
                            ? new Color(0.42f, 1.0f, 0.56f, 1f)
                            : new Color(0.22f, 0.88f, 1.0f, 1f);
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
                _tkCompassGo.transform.rotation = Quaternion.Euler(0f, actorYawDeg, 0f);
            }
        }

        private void PressConsole()
        {
            _consoleCooldownUntil = Time.realtimeSinceStartup + 0.90;
            _consolePressVisual = 1f;
            _consoleShockAge = 0f;
            OnRealityConsolePressed?.Invoke();
        }

        private void BuildConsole()
        {
            Shader simple = Shader.Find("Lumina/SimpleColor") ?? Shader.Find("Sprites/Default");
            if (simple == null) return;

            _consoleRoot = new GameObject("RealityConsolePedestal");
            _consoleRoot.transform.SetParent(transform, false);

            _consoleBodyMat = new Material(simple) { color = new Color(0.11f, 0.13f, 0.17f, 1f) };
            _consoleBodyMat.SetFloat("_Lit", 1f);
            _consoleButtonMat = new Material(simple) { color = new Color(0.24f, 0.90f, 1.0f, 1f) };
            _consoleShockMat = new Material(simple) { color = new Color(0.32f, 0.95f, 1.0f, 1f) };

            // Pedestal column (height 0.90m)
            var col = GameObject.CreatePrimitive(PrimitiveType.Cylinder);
            Destroy(col.GetComponent<Collider>());
            col.transform.SetParent(_consoleRoot.transform, false);
            col.transform.localPosition = new Vector3(0f, 0.45f, 0f);
            col.transform.localScale = new Vector3(0.20f, 0.45f, 0.20f);
            col.GetComponent<Renderer>().sharedMaterial = _consoleBodyMat;

            // Angled console deck (height 0.92m, tilted 16 deg toward viewer)
            var deck = GameObject.CreatePrimitive(PrimitiveType.Cube);
            Destroy(deck.GetComponent<Collider>());
            deck.transform.SetParent(_consoleRoot.transform, false);
            deck.transform.localPosition = new Vector3(0f, 0.91f, 0.01f);
            deck.transform.localRotation = Quaternion.Euler(-16f, 0f, 0f);
            deck.transform.localScale = new Vector3(0.30f, 0.05f, 0.26f);
            deck.GetComponent<Renderer>().sharedMaterial = _consoleBodyMat;

            // Glowing domed push button (r = 0.078m)
            var btn = GameObject.CreatePrimitive(PrimitiveType.Cylinder);
            Destroy(btn.GetComponent<Collider>());
            btn.name = "ConsolePushButton";
            btn.transform.SetParent(_consoleRoot.transform, false);
            btn.transform.localPosition = new Vector3(0f, 0.945f, 0.015f);
            btn.transform.localRotation = Quaternion.Euler(-16f, 0f, 0f);
            btn.transform.localScale = new Vector3(0.156f, 0.028f, 0.156f);
            btn.GetComponent<Renderer>().sharedMaterial = _consoleButtonMat;
            _consoleButtonTransform = btn.transform;

            // Interactive hit collider covering top deck + button
            var hitGo = new GameObject("ConsoleHitBox");
            hitGo.transform.SetParent(_consoleRoot.transform, false);
            hitGo.transform.localPosition = new Vector3(0f, 0.95f, 0.015f);
            _consoleCollider = hitGo.AddComponent<BoxCollider>();
            _consoleCollider.size = new Vector3(0.34f, 0.24f, 0.30f);

            // Shock ring on press
            var shock = GameObject.CreatePrimitive(PrimitiveType.Cylinder);
            Destroy(shock.GetComponent<Collider>());
            shock.transform.SetParent(_consoleRoot.transform, false);
            shock.transform.localPosition = new Vector3(0f, 0.95f, 0.015f);
            shock.GetComponent<Renderer>().sharedMaterial = _consoleShockMat;
            shock.SetActive(false);
            _consoleShockRing = shock.transform;

            // Floating holographic label above deck
            var lblGo = new GameObject("ConsoleLabel", typeof(RectTransform), typeof(Canvas));
            lblGo.transform.SetParent(_consoleRoot.transform, false);
            lblGo.transform.localPosition = new Vector3(0f, 1.16f, 0.02f);
            lblGo.GetComponent<Canvas>().renderMode = RenderMode.WorldSpace;
            var rt = lblGo.GetComponent<RectTransform>();
            rt.sizeDelta = new Vector2(440f, 92f);
            rt.localScale = Vector3.one * (0.42f / 440f);
            _consoleLabel = LuminaUiHelper.AddUiText(lblGo.transform, "Txt", "切换现实 · MR", 42,
                LuminaUiHelper.Hex(0xE8F6FF), TextAnchor.MiddleCenter,
                Vector2.zero, Vector2.one, Vector2.zero, Vector2.zero, FontStyle.Bold);

            _consoleRoot.SetActive(false);
        }

        private void BuildGestureVfx()
        {
            Shader simple = Shader.Find("Lumina/SimpleColor") ?? Shader.Find("Sprites/Default");
            Shader mote = Shader.Find("Lumina/ParticleMote") ?? simple;
            if (simple == null) return;

            // Snap Charge Orb
            _snapOrbGo = GameObject.CreatePrimitive(PrimitiveType.Sphere);
            _snapOrbGo.name = "SnapChargeOrb";
            Destroy(_snapOrbGo.GetComponent<Collider>());
            _snapOrbGo.transform.SetParent(transform, false);
            _snapOrbMat = new Material(mote) { color = new Color(0.65f, 0.85f, 1f, 1f) };
            _snapOrbGo.GetComponent<Renderer>().sharedMaterial = _snapOrbMat;
            _snapOrbGo.SetActive(false);

            // Snap Impact Ring (24-segment glowing ring)
            _snapRingGo = new GameObject("SnapImpactRing");
            _snapRingGo.transform.SetParent(transform, false);
            _snapRingMat = new Material(simple) { color = new Color(1.0f, 0.78f, 0.30f, 1f) };
            BuildRingSegments(_snapRingGo.transform, 32, 0.5f, 0.018f, _snapRingMat);
            _snapRingGo.SetActive(false);

            // Reality Rip Plasma Seam
            _ripSeamGo = GameObject.CreatePrimitive(PrimitiveType.Quad);
            _ripSeamGo.name = "RealityRipSeam";
            Destroy(_ripSeamGo.GetComponent<Collider>());
            _ripSeamGo.transform.SetParent(transform, false);
            _ripSeamMat = new Material(mote) { color = new Color(0.24f, 0.92f, 1.0f, 1f) };
            _ripSeamGo.GetComponent<Renderer>().sharedMaterial = _ripSeamMat;
            _ripSeamGo.SetActive(false);

            // Telekinesis Floor Compass Ring + Forward Chevron
            _tkCompassGo = new GameObject("TelekinesisCompass");
            _tkCompassGo.transform.SetParent(transform, false);
            _tkCompassMat = new Material(simple) { color = new Color(0.30f, 0.92f, 1.0f, 1f) };
            BuildRingSegments(_tkCompassGo.transform, 36, 0.58f, 0.016f, _tkCompassMat);
            var chevL = GameObject.CreatePrimitive(PrimitiveType.Cube);
            Destroy(chevL.GetComponent<Collider>());
            chevL.transform.SetParent(_tkCompassGo.transform, false);
            chevL.transform.localPosition = new Vector3(-0.07f, 0.005f, -0.68f);
            chevL.transform.localRotation = Quaternion.Euler(0f, -35f, 0f);
            chevL.transform.localScale = new Vector3(0.025f, 0.01f, 0.18f);
            chevL.GetComponent<Renderer>().sharedMaterial = _tkCompassMat;
            var chevR = GameObject.CreatePrimitive(PrimitiveType.Cube);
            Destroy(chevR.GetComponent<Collider>());
            chevR.transform.SetParent(_tkCompassGo.transform, false);
            chevR.transform.localPosition = new Vector3(0.07f, 0.005f, -0.68f);
            chevR.transform.localRotation = Quaternion.Euler(0f, 35f, 0f);
            chevR.transform.localScale = new Vector3(0.025f, 0.01f, 0.18f);
            chevR.GetComponent<Renderer>().sharedMaterial = _tkCompassMat;
            _tkCompassGo.SetActive(false);

            // Left Palm Menu Button
            _palmMenuBtnGo = GameObject.CreatePrimitive(PrimitiveType.Cylinder);
            _palmMenuBtnGo.name = "LeftPalmMenuButton";
            Destroy(_palmMenuBtnGo.GetComponent<Collider>());
            _palmMenuBtnGo.transform.SetParent(transform, false);
            _palmMenuBtnMat = new Material(simple) { color = new Color(0.22f, 0.88f, 1.0f, 1f) };
            _palmMenuBtnGo.GetComponent<Renderer>().sharedMaterial = _palmMenuBtnMat;
            _palmMenuBtnGo.SetActive(false);
        }

        private static void BuildRingSegments(Transform parent, int segs, float radius, float thickness, Material mat)
        {
            float segLen = 2f * Mathf.PI * radius / segs;
            for (int i = 0; i < segs; i++)
            {
                float a = (i / (float)segs) * Mathf.PI * 2f;
                var seg = GameObject.CreatePrimitive(PrimitiveType.Cube);
                Destroy(seg.GetComponent<Collider>());
                seg.transform.SetParent(parent, false);
                seg.transform.localPosition = new Vector3(Mathf.Cos(a) * radius, 0f, Mathf.Sin(a) * radius);
                seg.transform.localRotation = Quaternion.Euler(0f, -a * Mathf.Rad2Deg, 0f);
                seg.transform.localScale = new Vector3(thickness, thickness * 0.5f, segLen * 1.06f);
                seg.GetComponent<Renderer>().sharedMaterial = mat;
            }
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

        private static Vector3 ToVec3(Float3 v) => new Vector3(v.X, v.Y, v.Z);
    }
}

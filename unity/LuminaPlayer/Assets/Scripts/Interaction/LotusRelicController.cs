using System;
using System.Collections.Generic;
using Lumina.Core;
using Lumina.Playback;
using UnityEngine;
using UnityEngine.XR;

namespace Lumina.Interaction
{
    /// <summary>
    /// 1:1 Unity 6 port of ar/xr/premiere/lotus.js + relic.js:
    /// - Sculpted double-whorl curved lotus petals (12 outer emerald-jade petals + 8 inner vermilion petals)
    ///   with engraved gold leaf veins, gilded tips & metallic reflection shader (Lumina/LotusMetal)
    /// - 48-segment lathe fluted base, burnished gold inner chalice, 4 gilded lip torus rings & sculpted flame
    /// - Warm additive floor contact halo + flame haze billboard
    /// - Smooth 84-segment additive Torus Performer Shield deflection ripple (r = 0.435m) + 4.2s auto-return arc
    /// </summary>
    public sealed class LotusRelicController : MonoBehaviour
    {
        private const float LotusBaseOffset = 0.062f;

        public Transform actorTransform;
        public event Action<Vector3> OnShieldDeflected;

        public bool IsActive { get; private set; }
        public bool IsHeld { get; private set; }
        public bool PointerOverRelic { get; private set; }

        private GameObject _relicGo;
        private Transform _flameTransform;
        private GameObject _contactGo;
        private GameObject _hazeGo;
        private GameObject _shieldWaveGo;
        private Rigidbody _rb;
        private SphereCollider _col;

        private readonly List<Material> _lotusMats = new List<Material>();
        private readonly List<Mesh> _ownedMeshes = new List<Mesh>();
        private Material _contactMat;
        private Material _hazeMat;
        private Material _shieldWaveMat;

        // Resting cleanly on the front-left of the circular pavilion stage clearly visible above the Dock
        private readonly Vector3 _homePos = new Vector3(-0.78f, LotusBaseOffset, -1.22f);
        private Vector3 _prevGrabPos;
        private Vector3 _grabVel;
        private bool _heldByLeft;
        private bool _heldViaLookPinchMove;
        private Vector3 _grabStartHandPos;
        private Vector3 _grabStartObjPos;
        private float _freeElapsed;
        private bool _returning;
        private float _returnAge;
        private Vector3 _returnStart;
        private float _shieldRippleAge = 99f;
        private Vector3 _shieldRipplePos;

        private static readonly int IdPart = Shader.PropertyToID("_Part");
        private static readonly int IdSpark = Shader.PropertyToID("_Spark");
        private static readonly int IdLampTint = Shader.PropertyToID("_LampTint");
        private static readonly int IdColor = Shader.PropertyToID("_Color");
        private static readonly int IdMode = Shader.PropertyToID("_Mode");
        private static readonly int IdAlpha = Shader.PropertyToID("_Alpha");

        private void Awake()
        {
            BuildSculptedLotus();
        }

        private void OnDestroy()
        {
            for (int i = 0; i < _lotusMats.Count; i++) if (_lotusMats[i] != null) Destroy(_lotusMats[i]);
            for (int i = 0; i < _ownedMeshes.Count; i++) if (_ownedMeshes[i] != null) Destroy(_ownedMeshes[i]);
            if (_contactMat != null) Destroy(_contactMat);
            if (_hazeMat != null) Destroy(_hazeMat);
            if (_shieldWaveMat != null) Destroy(_shieldWaveMat);
        }

        public void SetActive(bool active)
        {
            IsActive = active;
            IsHeld = false;
            _returning = false;
            _freeElapsed = 0f;
            if (_relicGo != null)
            {
                _relicGo.SetActive(active);
                if (active)
                {
                    _relicGo.transform.position = _homePos;
                    _relicGo.transform.rotation = Quaternion.identity;
                    if (_rb != null)
                    {
                        if (!_rb.isKinematic)
                        {
                            _rb.linearVelocity = Vector3.zero;
                            _rb.angularVelocity = Vector3.zero;
                        }
                        _rb.isKinematic = true;
                    }
                }
            }
            if (_contactGo != null) _contactGo.SetActive(active);
            if (_hazeGo != null) _hazeGo.SetActive(active);
            if (!active && _shieldWaveGo != null) _shieldWaveGo.SetActive(false);
        }

        public void ToggleActive() => SetActive(!IsActive);

        public void LaunchTowardActorForTest()
        {
            if (!IsActive) SetActive(true);
            if (_relicGo == null || _rb == null) return;
            IsHeld = false;
            _returning = false;
            _freeElapsed = 0f;
            Vector3 target = actorTransform != null ? actorTransform.position + Vector3.up * 0.95f : new Vector3(0f, 0.95f, 0f);
            _relicGo.transform.position = target + new Vector3(-0.46f, 0.06f, -0.44f);
            _rb.isKinematic = false;
            _rb.linearVelocity = (target - _relicGo.transform.position).normalized * 3.8f;
        }

        public void UpdateRelic(XrInputAdapter input, float dt)
        {
            PointerOverRelic = false;

            // Smooth additive Torus shield deflection wave (matches lotus.js: scale 0.083..0.553 over 0.63s)
            _shieldRippleAge += dt;
            if (_shieldWaveGo != null)
            {
                bool showWave = _shieldRippleAge < 0.63f;
                if (_shieldWaveGo.activeSelf != showWave) _shieldWaveGo.SetActive(showWave);
                if (showWave)
                {
                    float f = _shieldRippleAge / 0.63f;
                    float s = 0.083f + f * 0.48f;
                    _shieldWaveGo.transform.position = _shieldRipplePos;
                    if (Camera.main != null)
                        _shieldWaveGo.transform.rotation = Camera.main.transform.rotation;
                    _shieldWaveGo.transform.localScale = Vector3.one * s;
                    if (_shieldWaveMat != null)
                    {
                        float op = 0.78f * (1f - f) * (1f - f);
                        _shieldWaveMat.color = new Color(1.0f, 0.76f, 0.42f, op);
                    }
                }
            }

            if (!IsActive || _relicGo == null) return;

            // Living flame flicker & lacquer spark modulation (exact lotus.js formula + spatial hover glow)
            float t = Time.time;
            float spark = 0.57f + 0.13f * Mathf.Sin(4f * t) + 0.08f * Mathf.Cos(7f * t) + (IsHeld ? 0.23f : 0f);

            Ray ray = default;
            bool pressed = false;
            bool isLeftRay = false;
            bool hasRay = input != null && input.TryResolveUiPointer(RaycastRelicDistance, out ray, out pressed, out isLeftRay);

            if (!IsHeld && hasRay && _col != null && _col.Raycast(ray, out RaycastHit relicHit, 6f))
            {
                PointerOverRelic = true;
                input.ReportInteractiveHover("prop:lotus", relicHit.point, relicHit.distance);
                spark += 0.18f;
                if (pressed)
                {
                    IsHeld = true;
                    _heldByLeft = isLeftRay;
                    _returning = false;
                    _freeElapsed = 0f;
                    if (_rb != null) _rb.isKinematic = true;
                    _prevGrabPos = _relicGo.transform.position;
                    _grabStartObjPos = _relicGo.transform.position;
                    bool gazeMode = input.CurrentGazeMode == GazePointerMode.EyeGaze || input.CurrentGazeMode == GazePointerMode.HeadGaze;
                    _heldViaLookPinchMove = gazeMode && input.TryGetGrabHandPose(_heldByLeft, out _grabStartHandPos, out _, out _);
                }
            }

            for (int i = 0; i < _lotusMats.Count; i++)
                _lotusMats[i].SetFloat(IdSpark, spark);

            if (_flameTransform != null)
            {
                _flameTransform.localRotation = Quaternion.Euler(0f, 0f, 0.058f * Mathf.Sin(t * 2.5f) * Mathf.Rad2Deg);
                _flameTransform.localScale = new Vector3(1f, 0.87f + 0.18f * spark, 1f);
            }

            float targetRelicScale = (PointerOverRelic && !IsHeld) ? 1.54f : 1.45f;
            _relicGo.transform.localScale = Vector3.Lerp(_relicGo.transform.localScale, Vector3.one * targetRelicScale, 1f - Mathf.Exp(-dt * 14f));

            bool readyOnFloor = false;
            if (IsHeld)
            {
                Vector3 holdTarget = _relicGo.transform.position;
                Vector3 handVel = Vector3.zero;
                bool hasHoldRay = false;
                Ray holdRay = ray;

                if (_heldViaLookPinchMove && input != null && input.TryGetGrabHandPose(_heldByLeft, out Vector3 handPos, out handVel, out _))
                {
                    Vector3 eyePos = Camera.main != null ? Camera.main.transform.position : new Vector3(0f, 1.55f, -4.2f);
                    Float3 tgt = LookPinchMoveCalculator.ComputeTargetPosition(
                        new Float3(_grabStartObjPos.x, _grabStartObjPos.y, _grabStartObjPos.z),
                        new Float3(_grabStartHandPos.x, _grabStartHandPos.y, _grabStartHandPos.z),
                        new Float3(handPos.x, handPos.y, handPos.z),
                        new Float3(eyePos.x, eyePos.y, eyePos.z),
                        displacementGain: 1.55f,
                        minEyeDistance: 0.72f,
                        minFloorY: LotusBaseOffset);
                    holdTarget = new Vector3(tgt.X, tgt.Y, tgt.Z);
                }
                else
                {
                    hasHoldRay = hasRay;
                    if (XRSettings.isDeviceActive && input != null)
                    {
                        hasHoldRay = _heldByLeft
                            ? input.TryGetLeftPointerRay(out holdRay)
                            : input.TryGetRightPointerRay(out holdRay);
                    }
                    holdTarget = hasHoldRay ? holdRay.origin + holdRay.direction * 1.15f : _homePos;
                    if (Camera.main != null)
                    {
                        Vector3 fromEye = holdTarget - Camera.main.transform.position;
                        if (fromEye.magnitude < 0.75f)
                            holdTarget = Camera.main.transform.position + fromEye.normalized * 0.75f;
                    }
                }

                bool held = input != null && input.IsGrabHandHeld(_heldByLeft);
                bool released = input == null || input.IsGrabHandReleased(_heldByLeft);

                Vector3 nextPos = Vector3.Lerp(_relicGo.transform.position, holdTarget, 1f - Mathf.Exp(-dt * 14f));
                if (dt > 1e-4f) _grabVel = (nextPos - _prevGrabPos) / dt;
                _prevGrabPos = nextPos;
                _relicGo.transform.position = nextPos;
                _relicGo.transform.Rotate(0f, dt * 36f, 0f, Space.World);

                if (released || (!XRSettings.isDeviceActive && !input.IsGazeSimulationActive && !held))
                {
                    bool wasLookPinch = _heldViaLookPinchMove;
                    IsHeld = false;
                    _heldByLeft = false;
                    _heldViaLookPinchMove = false;
                    _freeElapsed = 0f;
                    if (_rb != null)
                    {
                        _rb.isKinematic = false;
                        Vector3 throwVel;
                        if (wasLookPinch)
                        {
                            Vector3 headFwd = Camera.main != null ? Camera.main.transform.forward : Vector3.forward;
                            Vector3 effectiveVel = handVel.sqrMagnitude > _grabVel.sqrMagnitude ? handVel : _grabVel;
                            Float3 tv = LookPinchMoveCalculator.ComputeThrowVelocity(
                                new Float3(effectiveVel.x, effectiveVel.y, effectiveVel.z),
                                new Float3(headFwd.x, headFwd.y, headFwd.z));
                            throwVel = new Vector3(tv.X, tv.Y, tv.Z);
                        }
                        else
                        {
                            throwVel = hasHoldRay ? (holdRay.direction * 4.21f + new Vector3(0f, 2.24f, 0f)) : _grabVel;
                            if (throwVel.magnitude > 5.5f) throwVel = throwVel.normalized * 5.5f;
                        }
                        _rb.linearVelocity = throwVel;
                    }
                }
            }
            else if (_rb != null && !_rb.isKinematic)
            {
                _freeElapsed += dt;
                Vector3 pos = _relicGo.transform.position;

                if (actorTransform != null)
                {
                    Vector3 shieldCenter = actorTransform.position + new Vector3(0f, 0.95f, 0f);
                    Vector3 toRelic = pos - shieldCenter;
                    Vector2 flat = new Vector2(toRelic.x, toRelic.z);
                    if (flat.magnitude < 0.48f && Mathf.Abs(toRelic.y) < 0.78f && _shieldRippleAge > 0.20f)
                    {
                        Vector3 outward = flat.sqrMagnitude > 1e-4f
                            ? new Vector3(flat.x, 0.35f, flat.y).normalized
                            : new Vector3(0f, 0.4f, -1f).normalized;
                        _rb.linearVelocity = _rb.linearVelocity * 0.45f + outward * 2.8f;
                        _shieldRipplePos = shieldCenter + outward * 0.44f;
                        _shieldRippleAge = 0f;
                        OnShieldDeflected?.Invoke(_shieldRipplePos);
                        Debug.Log("[Lumina.Relic] Lotus Relic deflected by performer shield!");
                    }
                }

                if (pos.y < LotusBaseOffset)
                {
                    pos.y = LotusBaseOffset;
                    _relicGo.transform.position = pos;
                    Vector3 v = _rb.linearVelocity;
                    if (v.y < 0f) _rb.linearVelocity = new Vector3(v.x * 0.7f, -v.y * 0.35f, v.z * 0.7f);
                }

                if (_freeElapsed >= 4.2f || pos.magnitude > 5.5f)
                {
                    _returning = true;
                    _returnAge = 0f;
                    _returnStart = pos;
                    if (!_rb.isKinematic)
                    {
                        _rb.linearVelocity = Vector3.zero;
                        _rb.angularVelocity = Vector3.zero;
                    }
                    _rb.isKinematic = true;
                }
            }
            else if (_returning)
            {
                _returnAge += dt;
                float u = Mathf.Clamp01(_returnAge / 0.70f);
                float smooth = u * u * (3f - 2f * u);
                Vector3 p = Vector3.Lerp(_returnStart, _homePos, smooth);
                p.y += Mathf.Sin(smooth * Mathf.PI) * 0.42f;
                _relicGo.transform.position = p;
                if (u >= 1f) _returning = false;
            }
            else
            {
                readyOnFloor = true;
                _relicGo.transform.position = _homePos;
                _relicGo.transform.Rotate(0f, dt * 14f, 0f, Space.World);
            }

            // Update warm floor contact glow & billboard flame haze
            if (_contactGo != null)
            {
                if (_contactGo.activeSelf != readyOnFloor) _contactGo.SetActive(readyOnFloor);
                if (readyOnFloor)
                {
                    _contactGo.transform.position = new Vector3(_relicGo.transform.position.x, 0.004f, _relicGo.transform.position.z);
                    if (_contactMat != null) _contactMat.SetFloat(IdAlpha, 0.36f + 0.06f * spark);
                }
            }
            if (_hazeGo != null)
            {
                _hazeGo.transform.position = _relicGo.transform.position + _relicGo.transform.rotation * new Vector3(0f, 0.045f, 0f);
                if (Camera.main != null) _hazeGo.transform.rotation = Camera.main.transform.rotation;
                if (_hazeMat != null) _hazeMat.SetFloat(IdAlpha, 0.24f + 0.12f * spark);
            }
        }

        private void BuildSculptedLotus()
        {
            Shader metalSh = Shader.Find("Lumina/LotusMetal") ?? Shader.Find("Lumina/SimpleColor");
            Shader holoSh = Shader.Find("Lumina/HologramRing") ?? Shader.Find("Lumina/ParticleMote");
            Shader moteSh = Shader.Find("Lumina/ParticleMote") ?? Shader.Find("Lumina/SimpleColor");
            if (metalSh == null) return;

            _relicGo = new GameObject("LotusRelicLamp");
            _relicGo.transform.SetParent(transform, false);
            _relicGo.transform.position = _homePos;
            // Scale slightly for natural prominence on the 2.4m stage while staying refined
            _relicGo.transform.localScale = Vector3.one * 1.45f;

            _col = _relicGo.AddComponent<SphereCollider>();
            _col.radius = 0.12f;
            _rb = _relicGo.AddComponent<Rigidbody>();
            _rb.mass = 0.32f;
            _rb.isKinematic = true;

            Material GetPartMat(int part)
            {
                var m = new Material(metalSh);
                m.SetFloat(IdPart, part);
                m.SetFloat(IdSpark, 0.55f);
                m.SetColor(IdLampTint, Color.white);
                _lotusMats.Add(m);
                return m;
            }

            Material matGold = GetPartMat(0);
            Material matOuterJade = GetPartMat(1);
            Material matInnerCinnabar = GetPartMat(2);
            Material matFlame = GetPartMat(3);
            Material matBase = GetPartMat(4);

            GameObject AddMesh(string name, Mesh mesh, Material mat, Transform parent = null)
            {
                _ownedMeshes.Add(mesh);
                var go = new GameObject(name);
                go.transform.SetParent(parent ?? _relicGo.transform, false);
                go.AddComponent<MeshFilter>().sharedMesh = mesh;
                go.AddComponent<MeshRenderer>().sharedMaterial = mat;
                return go;
            }

            // 1. Fluted jade-lacquer & gold lathe pedestal (exact lotus.js profile)
            AddMesh("LotusBase", BuildLatheMesh(new Vector2[] {
                new(0f, -LotusBaseOffset), new(0.045f, -LotusBaseOffset), new(0.049f, -0.056f),
                new(0.049f, -0.053f), new(0.035f, -0.047f), new(0.035f, -0.041f),
                new(0.057f, -0.027f), new(0.050f, -0.022f), new(0f, -0.022f)
            }, 48), matBase);

            // 2. 4 gilded torus trim rings
            var lips = new (float r, float h, float w)[] {
                (0.048f, -0.055f, 0.0020f),
                (0.036f, -0.046f, 0.0015f),
                (0.050f, -0.030f, 0.0025f),
                (0.039f,  0.010f, 0.0013f)
            };
            for (int i = 0; i < lips.Length; i++)
            {
                var lip = AddMesh($"GoldLip_{i}", BuildTorusMesh(lips[i].r, lips[i].w, 8, 48), matGold);
                lip.transform.localPosition = new Vector3(0f, lips[i].h, 0f);
                lip.transform.localRotation = Quaternion.Euler(90f, 0f, 0f);
            }

            // 3. Sculpted double-whorl curved petals (12 outer jade + 8 inner vermilion-gold)
            AddMesh("OuterPetals12", BuildPetalsMesh(12, outer: true), matOuterJade);
            AddMesh("InnerPetals8", BuildPetalsMesh(8, outer: false), matInnerCinnabar);

            // 4. Inner burnished gold chalice bowl
            AddMesh("InnerChalice", BuildLatheMesh(new Vector2[] {
                new(0.020f, -0.023f), new(0.037f, -0.007f), new(0.039f, 0.011f),
                new(0.037f,  0.012f), new(0.021f,  0.002f), new(0f,     0.002f)
            }, 48), matGold);

            // 5. Sculpted glowing lotus flame core
            var flameGo = AddMesh("LotusFlame", BuildLatheMesh(new Vector2[] {
                new(0f, 0.002f), new(0.018f, 0.007f), new(0.023f, 0.021f),
                new(0.019f, 0.034f), new(0.012f, 0.046f), new(0.009f, 0.053f),
                new(0.006f, 0.064f), new(0f, 0.078f)
            }, 32), matFlame);
            _flameTransform = flameGo.transform;

            // 6. Warm additive floor contact halo
            if (holoSh != null)
            {
                _contactGo = GameObject.CreatePrimitive(PrimitiveType.Quad);
                _contactGo.name = "LotusFloorHalo";
                Destroy(_contactGo.GetComponent<Collider>());
                _contactGo.transform.SetParent(transform, false);
                _contactGo.transform.localRotation = Quaternion.Euler(90f, 0f, 0f);
                _contactGo.transform.localScale = new Vector3(0.68f, 0.68f, 1f);
                _contactMat = new Material(holoSh);
                _contactMat.SetColor(IdColor, new Color(1.0f, 0.44f, 0.09f, 1f));
                _contactMat.SetFloat(IdMode, 3f);
                _contactMat.SetFloat(IdAlpha, 0.36f);
                _contactGo.GetComponent<Renderer>().sharedMaterial = _contactMat;
                _contactGo.SetActive(false);

                _hazeGo = GameObject.CreatePrimitive(PrimitiveType.Quad);
                _hazeGo.name = "LotusFlameHaze";
                Destroy(_hazeGo.GetComponent<Collider>());
                _hazeGo.transform.SetParent(transform, false);
                _hazeGo.transform.localScale = new Vector3(0.54f, 0.54f, 1f);
                _hazeMat = new Material(holoSh);
                _hazeMat.SetColor(IdColor, new Color(1.0f, 0.42f, 0.06f, 1f));
                _hazeMat.SetFloat(IdMode, 3f);
                _hazeMat.SetFloat(IdAlpha, 0.30f);
                _hazeGo.GetComponent<Renderer>().sharedMaterial = _hazeMat;
                _hazeGo.SetActive(false);
            }

            // 7. Smooth 84-segment additive Torus shield deflection wave (exact lotus.js wave mesh!)
            if (moteSh != null)
            {
                _shieldWaveMat = new Material(moteSh) { color = new Color(1.0f, 0.76f, 0.42f, 0.8f) };
                Mesh waveMesh = BuildTorusMesh(1.0f, 0.014f, 8, 84);
                _ownedMeshes.Add(waveMesh);
                _shieldWaveGo = new GameObject("PerformerShieldWave");
                _shieldWaveGo.transform.SetParent(transform, false);
                _shieldWaveGo.AddComponent<MeshFilter>().sharedMesh = waveMesh;
                _shieldWaveGo.AddComponent<MeshRenderer>().sharedMaterial = _shieldWaveMat;
                _shieldWaveGo.SetActive(false);
            }

            _relicGo.SetActive(false);
        }

        /// <summary>1:1 C# port of ar/xr/premiere/lotus.js petals(count, outer).</summary>
        private static Mesh BuildPetalsMesh(int count, bool outer)
        {
            const int nx = 12, ny = 9;
            const float tau = Mathf.PI * 2f;
            var verts = new List<Vector3>(count * (nx + 1) * (ny + 1));
            var uvs = new List<Vector2>(count * (nx + 1) * (ny + 1));
            var tris = new List<int>(count * nx * ny * 6);

            for (int i = 0; i < count; i++)
            {
                int offset = verts.Count;
                float a = tau * (i + (outer ? 0.5f : 0f)) / count;
                for (int j = 0; j <= ny; j++)
                {
                    float t = j / (float)ny;
                    float sinPiT = Mathf.Sin(Mathf.PI * t);
                    float span = 0.064f * (1f - t) + 0.007f + 0.32f * Mathf.Pow(Mathf.Max(0f, sinPiT), 0.72f);
                    for (int k = 0; k <= nx; k++)
                    {
                        float s = (k / (float)nx) * 2f - 1f;
                        float r = 0.025f + t * (outer ? 0.079f : 0.048f) - 0.006f * s * s + 0.008f * sinPiT;
                        float angle = a + s * span;
                        float h = (outer ? -0.029f : -0.017f) + (outer ? 0.049f : 0.074f) * t * t
                                  + 0.011f * sinPiT + 0.011f * s * s * sinPiT;
                        verts.Add(new Vector3(r * Mathf.Sin(angle), h, r * Mathf.Cos(angle)));
                        uvs.Add(new Vector2(k / (float)nx, t));

                        if (j < ny && k < nx)
                        {
                            int q = offset + j * (nx + 1) + k;
                            tris.Add(q); tris.Add(q + nx + 1); tris.Add(q + 1);
                            tris.Add(q + 1); tris.Add(q + nx + 1); tris.Add(q + nx + 2);
                        }
                    }
                }
            }

            var mesh = new Mesh { name = outer ? "LotusPetalsOuter" : "LotusPetalsInner" };
            mesh.SetVertices(verts);
            mesh.SetUVs(0, uvs);
            mesh.SetTriangles(tris, 0);
            mesh.RecalculateNormals();
            mesh.RecalculateBounds();
            return mesh;
        }

        private static Mesh BuildLatheMesh(Vector2[] profile, int segments)
        {
            int rows = profile.Length;
            var verts = new List<Vector3>((segments + 1) * rows);
            var uvs = new List<Vector2>((segments + 1) * rows);
            var tris = new List<int>(segments * (rows - 1) * 6);

            for (int s = 0; s <= segments; s++)
            {
                float u = s / (float)segments;
                float a = u * Mathf.PI * 2f;
                float sinA = Mathf.Sin(a);
                float cosA = Mathf.Cos(a);
                for (int r = 0; r < rows; r++)
                {
                    float rad = profile[r].x;
                    float y = profile[r].y;
                    verts.Add(new Vector3(rad * sinA, y, rad * cosA));
                    uvs.Add(new Vector2(u, r / (float)Mathf.Max(1, rows - 1)));
                }
            }

            for (int s = 0; s < segments; s++)
            {
                for (int r = 0; r < rows - 1; r++)
                {
                    int i0 = s * rows + r;
                    int i1 = (s + 1) * rows + r;
                    tris.Add(i0); tris.Add(i1); tris.Add(i0 + 1);
                    tris.Add(i0 + 1); tris.Add(i1); tris.Add(i1 + 1);
                }
            }

            var mesh = new Mesh { name = "LotusLathe" };
            mesh.SetVertices(verts);
            mesh.SetUVs(0, uvs);
            mesh.SetTriangles(tris, 0);
            mesh.RecalculateNormals();
            mesh.RecalculateBounds();
            return mesh;
        }

        private static Mesh BuildTorusMesh(float majorR, float minorR, int radialSegs, int tubularSegs)
        {
            var verts = new List<Vector3>((radialSegs + 1) * (tubularSegs + 1));
            var uvs = new List<Vector2>((radialSegs + 1) * (tubularSegs + 1));
            var tris = new List<int>(radialSegs * tubularSegs * 6);

            for (int j = 0; j <= radialSegs; j++)
            {
                float v = (j / (float)radialSegs) * Mathf.PI * 2f;
                float cosV = Mathf.Cos(v), sinV = Mathf.Sin(v);
                for (int i = 0; i <= tubularSegs; i++)
                {
                    float u = (i / (float)tubularSegs) * Mathf.PI * 2f;
                    float cosU = Mathf.Cos(u), sinU = Mathf.Sin(u);
                    float r = majorR + minorR * cosV;
                    verts.Add(new Vector3(r * cosU, r * sinU, minorR * sinV));
                    uvs.Add(new Vector2(i / (float)tubularSegs, j / (float)radialSegs));
                }
            }

            int stride = tubularSegs + 1;
            for (int j = 0; j < radialSegs; j++)
            {
                for (int i = 0; i < tubularSegs; i++)
                {
                    int a = j * stride + i;
                    int b = (j + 1) * stride + i;
                    tris.Add(a); tris.Add(b); tris.Add(a + 1);
                    tris.Add(a + 1); tris.Add(b); tris.Add(b + 1);
                }
            }

            var mesh = new Mesh { name = "LotusTorus" };
            mesh.SetVertices(verts);
            mesh.SetUVs(0, uvs);
            mesh.SetTriangles(tris, 0);
            mesh.RecalculateNormals();
            mesh.RecalculateBounds();
            return mesh;
        }

        private float RaycastRelicDistance(Ray ray)
        {
            if (_col != null && _col.Raycast(ray, out RaycastHit hit, 6f))
                return hit.distance;
            return -1f;
        }
    }
}

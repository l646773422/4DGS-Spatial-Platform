using System;
using Lumina.Playback;
using UnityEngine;
using UnityEngine.XR;

namespace Lumina.Interaction
{
    /// <summary>
    /// 1:1 Unity 6 port of ar/xr/premiere/relic.js + lotus.js:
    /// - Procedural golden-lacquer Lotus Relic Lamp (12 outer petals + 8 inner petals + glowing flame core)
    /// - Grabbable & throwable via VR controller/hand OR Desktop Left-click drag/release
    /// - Performer Shield deflection capsule (r = 0.435m around actor) with expanding additive torus shield ripple
    /// - Smooth 4.2s auto-return arc back to home pedestal
    /// </summary>
    public sealed class LotusRelicController : MonoBehaviour
    {
        public Transform actorTransform;
        public event Action<Vector3> OnShieldDeflected;

        public bool IsActive { get; private set; }
        public bool IsHeld { get; private set; }
        public bool PointerOverRelic { get; private set; }

        private GameObject _relicGo;
        private Rigidbody _rb;
        private SphereCollider _col;
        private Material _petalMat;
        private Material _flameMat;
        private Material _shieldRingMat;
        private GameObject _shieldRingGo;

        private Vector3 _homePos = new Vector3(-0.78f, 0.88f, -2.55f);
        private Vector3 _velocity;
        private Vector3 _prevGrabPos;
        private Vector3 _grabVel;
        private float _freeElapsed;
        private bool _returning;
        private float _returnAge;
        private Vector3 _returnStart;
        private float _shieldRippleAge = 99f;
        private Vector3 _shieldRipplePos;

        private void Awake()
        {
            BuildLotusVisuals();
        }

        private void OnDestroy()
        {
            if (_petalMat != null) Destroy(_petalMat);
            if (_flameMat != null) Destroy(_flameMat);
            if (_shieldRingMat != null) Destroy(_shieldRingMat);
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
                        _rb.isKinematic = true;
                        _rb.linearVelocity = Vector3.zero;
                        _rb.angularVelocity = Vector3.zero;
                    }
                }
            }
            if (!active && _shieldRingGo != null) _shieldRingGo.SetActive(false);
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
            _relicGo.transform.position = target + new Vector3(-0.48f, 0.08f, -0.45f);
            _rb.isKinematic = false;
            _rb.linearVelocity = (target - _relicGo.transform.position).normalized * 3.8f;
        }

        public void UpdateRelic(XrInputAdapter input, float dt)
        {
            PointerOverRelic = false;

            // Animate shield deflection ripple even if relic was dismissed
            _shieldRippleAge += dt;
            if (_shieldRingGo != null)
            {
                bool showShield = _shieldRippleAge < 0.63f;
                if (_shieldRingGo.activeSelf != showShield) _shieldRingGo.SetActive(showShield);
                if (showShield)
                {
                    float p = _shieldRippleAge / 0.63f;
                    float s = 0.25f + p * 1.15f;
                    _shieldRingGo.transform.position = _shieldRipplePos;
                    _shieldRingGo.transform.localScale = new Vector3(s, s, 0.03f);
                }
            }

            if (!IsActive || _relicGo == null) return;

            bool hasRay = TryGetPointerRay(input, out Ray ray);
            bool pressed = XRSettings.isDeviceActive ? input.RightTriggerPressed : input.DesktopLeftClickPressed;
            bool held = XRSettings.isDeviceActive ? input.RightTriggerHeld : input.DesktopLeftClickPressed;
            bool released = XRSettings.isDeviceActive ? input.RightTriggerReleased : (!input.DesktopLeftClickPressed && IsHeld);

            if (!IsHeld && hasRay && _col != null && _col.Raycast(ray, out _, 6f))
            {
                PointerOverRelic = true;
                if (pressed)
                {
                    IsHeld = true;
                    _returning = false;
                    _freeElapsed = 0f;
                    if (_rb != null) _rb.isKinematic = true;
                    _prevGrabPos = _relicGo.transform.position;
                }
            }

            if (IsHeld)
            {
                Vector3 holdTarget = hasRay ? ray.origin + ray.direction * 1.15f : _homePos;
                if (Camera.main != null)
                {
                    Vector3 fromEye = holdTarget - Camera.main.transform.position;
                    if (fromEye.magnitude < 0.75f)
                        holdTarget = Camera.main.transform.position + fromEye.normalized * 0.75f;
                }
                Vector3 nextPos = Vector3.Lerp(_relicGo.transform.position, holdTarget, 1f - Mathf.Exp(-dt * 12f));
                if (dt > 1e-4f) _grabVel = (nextPos - _prevGrabPos) / dt;
                _prevGrabPos = nextPos;
                _relicGo.transform.position = nextPos;
                _relicGo.transform.Rotate(0f, dt * 45f, 0f, Space.World);

                if (released || (!XRSettings.isDeviceActive && !held))
                {
                    IsHeld = false;
                    _freeElapsed = 0f;
                    if (_rb != null)
                    {
                        _rb.isKinematic = false;
                        Vector3 throwVel = hasRay ? (ray.direction * 4.21f + new Vector3(0f, 2.24f, 0f)) : _grabVel;
                        if (throwVel.magnitude > 5.5f) throwVel = throwVel.normalized * 5.5f;
                        _rb.linearVelocity = throwVel;
                    }
                }
                return;
            }

            // Free flight physics + Performer Shield capsule deflection (r = 0.435m around actor)
            if (_rb != null && !_rb.isKinematic)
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
                        if (_shieldRingGo != null)
                            _shieldRingGo.transform.rotation = Quaternion.LookRotation(outward, Vector3.up);
                        OnShieldDeflected?.Invoke(_shieldRipplePos);
                        Debug.Log("[Lumina.Relic] Lotus Relic deflected by performer shield!");
                    }
                }

                // Floor bounce
                if (pos.y < 0.11f)
                {
                    pos.y = 0.11f;
                    _relicGo.transform.position = pos;
                    Vector3 v = _rb.linearVelocity;
                    if (v.y < 0f) _rb.linearVelocity = new Vector3(v.x * 0.7f, -v.y * 0.35f, v.z * 0.7f);
                }

                // Auto-return home after 4.2s free or > 5.5m away
                if (_freeElapsed >= 4.2f || pos.magnitude > 5.5f)
                {
                    _returning = true;
                    _returnAge = 0f;
                    _returnStart = pos;
                    _rb.isKinematic = true;
                    _rb.linearVelocity = Vector3.zero;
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
                // Gentle floating hover at home pedestal
                float bob = Mathf.Sin(Time.time * 1.8f) * 0.035f;
                _relicGo.transform.position = _homePos + new Vector3(0f, bob, 0f);
                _relicGo.transform.Rotate(0f, dt * 22f, 0f, Space.World);
            }
        }

        private void BuildLotusVisuals()
        {
            Shader simple = Shader.Find("Lumina/SimpleColor") ?? Shader.Find("Sprites/Default");
            Shader mote = Shader.Find("Lumina/ParticleMote") ?? simple;
            if (simple == null) return;

            _relicGo = new GameObject("LotusRelicLamp");
            _relicGo.transform.SetParent(transform, false);
            _relicGo.transform.position = _homePos;

            _col = _relicGo.AddComponent<SphereCollider>();
            _col.radius = 0.13f;
            _rb = _relicGo.AddComponent<Rigidbody>();
            _rb.mass = 0.32f;
            _rb.isKinematic = true;

            _petalMat = new Material(simple) { color = new Color(0.95f, 0.76f, 0.34f, 1f) };
            _petalMat.SetFloat("_Lit", 0.75f);
            _flameMat = new Material(mote) { color = new Color(1.0f, 0.88f, 0.45f, 1f) };

            // Base lacquer saucer
            var saucer = GameObject.CreatePrimitive(PrimitiveType.Cylinder);
            Destroy(saucer.GetComponent<Collider>());
            saucer.transform.SetParent(_relicGo.transform, false);
            saucer.transform.localPosition = new Vector3(0f, -0.025f, 0f);
            saucer.transform.localScale = new Vector3(0.16f, 0.018f, 0.16f);
            saucer.GetComponent<Renderer>().sharedMaterial = _petalMat;

            // 12 outer petals + 8 inner petals
            BuildPetalRing(_relicGo.transform, 12, 0.085f, 0.015f, 34f, new Vector3(0.036f, 0.075f, 0.012f), _petalMat);
            BuildPetalRing(_relicGo.transform, 8, 0.052f, 0.030f, 18f, new Vector3(0.028f, 0.062f, 0.010f), _petalMat);

            // Glowing flame core
            var flame = GameObject.CreatePrimitive(PrimitiveType.Sphere);
            Destroy(flame.GetComponent<Collider>());
            flame.transform.SetParent(_relicGo.transform, false);
            flame.transform.localPosition = new Vector3(0f, 0.055f, 0f);
            flame.transform.localScale = new Vector3(0.045f, 0.085f, 0.045f);
            flame.GetComponent<Renderer>().sharedMaterial = _flameMat;

            // Performer shield deflection ripple ring
            _shieldRingGo = new GameObject("PerformerShieldRipple");
            _shieldRingGo.transform.SetParent(transform, false);
            _shieldRingMat = new Material(simple) { color = new Color(1.0f, 0.82f, 0.38f, 1f) };
            const int segs = 28;
            float segLen = 2f * Mathf.PI * 0.45f / segs;
            for (int i = 0; i < segs; i++)
            {
                float a = (i / (float)segs) * Mathf.PI * 2f;
                var seg = GameObject.CreatePrimitive(PrimitiveType.Cube);
                Destroy(seg.GetComponent<Collider>());
                seg.transform.SetParent(_shieldRingGo.transform, false);
                seg.transform.localPosition = new Vector3(Mathf.Cos(a) * 0.45f, Mathf.Sin(a) * 0.45f, 0f);
                seg.transform.localRotation = Quaternion.Euler(0f, 0f, a * Mathf.Rad2Deg);
                seg.transform.localScale = new Vector3(0.022f, segLen * 1.1f, 0.022f);
                seg.GetComponent<Renderer>().sharedMaterial = _shieldRingMat;
            }
            _shieldRingGo.SetActive(false);
            _relicGo.SetActive(false);
        }

        private static void BuildPetalRing(Transform parent, int count, float radius, float y, float tiltDeg, Vector3 scale, Material mat)
        {
            for (int i = 0; i < count; i++)
            {
                float a = (i / (float)count) * Mathf.PI * 2f;
                var p = GameObject.CreatePrimitive(PrimitiveType.Cube);
                Destroy(p.GetComponent<Collider>());
                p.transform.SetParent(parent, false);
                p.transform.localPosition = new Vector3(Mathf.Sin(a) * radius, y, Mathf.Cos(a) * radius);
                p.transform.localRotation = Quaternion.Euler(tiltDeg, a * Mathf.Rad2Deg, 0f);
                p.transform.localScale = scale;
                p.GetComponent<Renderer>().sharedMaterial = mat;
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
    }
}

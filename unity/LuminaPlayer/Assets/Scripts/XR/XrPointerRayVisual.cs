using Lumina.Playback;
using UnityEngine;
using UnityEngine.XR;

namespace Lumina.XR
{
    /// <summary>
    /// Renders a crisp, champagne-gold / ice-cyan VR pointer ray and hit reticle dot
    /// whenever an OpenXR controller OR bare-hand pinch aim ray is active in VR.
    /// Works identically in both 3D Cinema Lobby and Theatre (Standby Plaque, Dock, Console, Props, Star Core).
    /// </summary>
    public sealed class XrPointerRayVisual : MonoBehaviour
    {
        private LineRenderer _line;
        private Transform _reticle;
        private Material _lineMat;
        private Material _reticleMat;

        private void Awake()
        {
            Shader sh = Shader.Find("Lumina/SimpleColor") ?? Shader.Find("Sprites/Default");
            if (sh == null) return;

            var lineGo = new GameObject("XrPointerBeam");
            lineGo.transform.SetParent(transform, false);
            _line = lineGo.AddComponent<LineRenderer>();
            _line.positionCount = 2;
            _line.startWidth = 0.0032f;
            _line.endWidth = 0.0014f;
            _line.useWorldSpace = true;
            _line.shadowCastingMode = UnityEngine.Rendering.ShadowCastingMode.Off;
            _line.receiveShadows = false;
            _lineMat = new Material(sh) { color = new Color(0.95f, 0.80f, 0.46f, 0.85f) };
            _lineMat.SetFloat("_Lit", 0f);
            _line.sharedMaterial = _lineMat;
            lineGo.SetActive(false);

            var retGo = GameObject.CreatePrimitive(PrimitiveType.Sphere);
            retGo.name = "XrPointerReticle";
            Destroy(retGo.GetComponent<Collider>());
            retGo.transform.SetParent(transform, false);
            retGo.transform.localScale = Vector3.one * 0.016f;
            _reticleMat = new Material(sh) { color = new Color(1.0f, 0.88f, 0.56f, 1.0f) };
            _reticleMat.SetFloat("_Lit", 0f);
            retGo.GetComponent<Renderer>().sharedMaterial = _reticleMat;
            retGo.SetActive(false);
            _reticle = retGo.transform;
        }

        private void OnDestroy()
        {
            if (_lineMat != null) Destroy(_lineMat);
            if (_reticleMat != null) Destroy(_reticleMat);
        }

        public void UpdateRay(XrInputAdapter input)
        {
            bool show = XRSettings.isDeviceActive && input != null && input.HasRightController;
            if (_line == null || _reticle == null) return;

            if (_line.gameObject.activeSelf != show) _line.gameObject.SetActive(show);
            if (!show)
            {
                if (_reticle.gameObject.activeSelf) _reticle.gameObject.SetActive(false);
                return;
            }

            Vector3 origin = input.RightControllerPos;
            Vector3 dir = input.RightControllerRot * Vector3.forward;
            float rayLen = 3.2f;
            bool hitSomething = Physics.Raycast(new Ray(origin, dir), out RaycastHit hit, 12f);
            if (hitSomething) rayLen = hit.distance;

            _line.SetPosition(0, origin + dir * 0.015f);
            _line.SetPosition(1, origin + dir * rayLen);

            Color beamColor = input.RightTriggerHeld
                ? new Color(1.0f, 0.90f, 0.45f, 1.0f)
                : (hitSomething
                    ? new Color(1.0f, 0.84f, 0.48f, 0.92f)
                    : (input.RightPointerIsHandAim
                        ? new Color(0.55f, 0.86f, 1.0f, 0.55f)
                        : new Color(0.90f, 0.78f, 0.52f, 0.65f)));
            if (_lineMat != null) _lineMat.color = beamColor;

            if (_reticle.gameObject.activeSelf != hitSomething) _reticle.gameObject.SetActive(hitSomething);
            if (hitSomething)
            {
                _reticle.position = hit.point - dir * 0.008f;
                float s = Mathf.Clamp(hit.distance * 0.010f, 0.014f, 0.042f) * (input.RightTriggerHeld ? 1.45f : 1.0f);
                _reticle.localScale = Vector3.one * s;
                if (_reticleMat != null) _reticleMat.color = beamColor;
            }
        }
    }
}

using UnityEngine;
using UnityEngine.XR;

namespace Lumina.Cinema
{
    /// <summary>
    /// Port of ar/xr/premiere/viewing-zone.js + viewing-guide.js.
    /// Monitors viewer position relative to Web Premiere SEAT=(0, 1.55, -4.2) with radius 1.35 m;
    /// smoothly fades in a golden floor boundary arc when an XR user steps outside the comfort zone.
    /// </summary>
    public sealed class ViewingZoneGuide : MonoBehaviour
    {
        public const float SeatZUnity = -4.2f;
        public const float SeatRadius = 1.35f;
        public const float MinZUnity = -2.25f; // RH z >= 2.25 => Unity z <= -2.25
        public const float MinY = 0.85f;
        public const float MaxY = 2.20f;

        public bool IsOutsideZone { get; private set; }

        private GameObject _arcRoot;
        private Material _arcMat;
        private float _opacity;
        private Vector3 _seatCenterUnity = new Vector3(0f, 0f, SeatZUnity);
        private float _seatRadius = SeatRadius;
        private float _maxZUnity = MinZUnity;

        public void ConfigureForSeat(Vector3 seatCenterUnity, float radius, float maxZUnity)
        {
            _seatCenterUnity = seatCenterUnity;
            _seatRadius = Mathf.Max(0.5f, radius);
            _maxZUnity = maxZUnity;
            if (_arcRoot != null)
            {
                _arcRoot.transform.localPosition = new Vector3(_seatCenterUnity.x, _seatCenterUnity.y + 0.012f, _seatCenterUnity.z);
                float scale = _seatRadius / SeatRadius;
                _arcRoot.transform.localScale = new Vector3(scale, 1f, scale);
            }
        }

        private void Awake()
        {
            BuildFloorArc();
        }

        private void OnDestroy()
        {
            if (_arcMat != null) Destroy(_arcMat);
        }

        public void UpdateZone(bool activeInTheatre, float dt)
        {
            if (!activeInTheatre || !XRSettings.isDeviceActive || Camera.main == null)
            {
                IsOutsideZone = false;
                SetOpacity(0f);
                return;
            }

            Vector3 p = Camera.main.transform.position;
            float dx = p.x - _seatCenterUnity.x;
            float dz = p.z - _seatCenterUnity.z;
            float radial = Mathf.Sqrt(dx * dx + dz * dz);
            IsOutsideZone = radial > _seatRadius || p.z > _maxZUnity || p.y < MinY || p.y > MaxY;

            float rate = IsOutsideZone ? (dt / 0.34f) : (-dt / 0.43f);
            _opacity = Mathf.Clamp01(_opacity + rate);
            float smooth = _opacity * _opacity * (3f - 2f * _opacity);
            SetOpacity(smooth);
        }

        private void SetOpacity(float alpha)
        {
            if (_arcRoot == null) return;
            bool vis = alpha > 0.005f;
            if (_arcRoot.activeSelf != vis) _arcRoot.SetActive(vis);
            if (vis && _arcMat != null)
            {
                _arcMat.color = new Color(0.86f, 0.65f, 0.33f, 0.62f * alpha);
            }
        }

        private void BuildFloorArc()
        {
            var shader = Shader.Find("Lumina/SimpleColor") ?? Shader.Find("Sprites/Default");
            if (shader == null) return;

            _arcRoot = new GameObject("ViewingZoneArc");
            _arcRoot.transform.SetParent(transform, false);
            _arcRoot.transform.localPosition = new Vector3(0f, 0.012f, SeatZUnity);
            _arcMat = new Material(shader) { color = new Color(0.86f, 0.65f, 0.33f, 0.62f) };

            const int segs = 48;
            float segLen = 2f * Mathf.PI * SeatRadius / segs;
            for (int i = 0; i < segs; i++)
            {
                float a = (i / (float)segs) * Mathf.PI * 2f;
                var seg = GameObject.CreatePrimitive(PrimitiveType.Cube);
                Destroy(seg.GetComponent<Collider>());
                seg.transform.SetParent(_arcRoot.transform, false);
                seg.transform.localPosition = new Vector3(Mathf.Cos(a) * SeatRadius, 0f, Mathf.Sin(a) * SeatRadius);
                seg.transform.localRotation = Quaternion.Euler(0f, -a * Mathf.Rad2Deg, 0f);
                seg.transform.localScale = new Vector3(0.026f, 0.004f, segLen * 1.05f);
                seg.GetComponent<Renderer>().sharedMaterial = _arcMat;
            }
            _arcRoot.SetActive(false);
        }
    }
}

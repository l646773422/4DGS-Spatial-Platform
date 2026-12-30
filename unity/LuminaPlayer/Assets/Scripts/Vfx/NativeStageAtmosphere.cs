using System.Collections.Generic;
using Lumina.Core;
using UnityEngine;

namespace Lumina.Vfx
{
    /// <summary>
    /// Native-first GPU Atmospheric Stage Particles (single static GPU quad-batch, zero CPU per-frame loops).
    /// Stage 3 audit & safe restoration:
    /// - Eliminates foreground "floating polka-dots" via near-camera fade (1.30m..2.65m), central dancer sightline clearance,
    ///   and refined micro-mote sizing (6..17mm) with non-overexposed palettes.
    /// - Tailors subtle natural sunlit pollen/sea-mist glints for SpatialSystemEnv outdoor stages instead of neon bokeh.
    /// - Uses a PICO-friendly static particle budget (180 mobile / 280 desktop), controlled by QualitySettings (off in Low preset).
    /// </summary>
    public sealed class NativeStageAtmosphere : MonoBehaviour
    {
        private GameObject _go;
        private Mesh _mesh;
        private Material _mat;
        private string _activeStageId;
        private float _stageGainScale = 1f;
        private int _moteCount;

        public bool IsVisible => _go != null && _go.activeSelf;
        public string ActiveStageId => _activeStageId ?? "";
        public int MoteCount => _moteCount;

        private static readonly int IdClock = Shader.PropertyToID("_Clock");
        private static readonly int IdGain = Shader.PropertyToID("_Gain");
        private static readonly int IdPulse = Shader.PropertyToID("_Pulse");
        private static readonly int IdMode = Shader.PropertyToID("_Mode");
        private static readonly int IdColorA = Shader.PropertyToID("_ColorA");
        private static readonly int IdColorB = Shader.PropertyToID("_ColorB");
        private static readonly int IdBounds = Shader.PropertyToID("_Bounds");
        private static readonly int IdDrift = Shader.PropertyToID("_Drift");
        private static readonly int IdLeftHand = Shader.PropertyToID("_LeftHand");
        private static readonly int IdRightHand = Shader.PropertyToID("_RightHand");

        private void Awake()
        {
            BuildMeshAndMaterial();
        }

        private void OnDestroy()
        {
            if (_mesh != null) Destroy(_mesh);
            if (_mat != null) Destroy(_mat);
        }

        public void SetVisible(bool visible)
        {
            if (_go != null && _go.activeSelf != visible) _go.SetActive(visible);
        }

        public void ConfigureForStage(string stageId)
        {
            if (_mat == null) BuildMeshAndMaterial();
            if (_mat == null || _activeStageId == stageId) return;
            _activeStageId = stageId;

            if (SpatialEnvStageRegistry.IsSpatialEnvStage(stageId))
            {
                // Restrained sunlit pollen / coastal air glints for real-world SpatialSystemEnv stages (zero neon dots)
                _mat.SetFloat(IdMode, 1f);
                _mat.SetColor(IdColorA, new Color(0.84f, 0.78f, 0.62f, 1f));
                _mat.SetColor(IdColorB, new Color(0.68f, 0.78f, 0.84f, 1f));
                _mat.SetVector(IdBounds, new Vector4(6.8f, 3.8f, 6.8f, 0f));
                _mat.SetVector(IdDrift, new Vector4(0.14f, 0.04f, -0.05f, 0.22f));
                _stageGainScale = 0.52f;
                return;
            }

            switch (stageId)
            {
                case "celestial-pavilion":
                    // Delicate golden fireflies & silk-lantern embers rising over the moonlit lake
                    _mat.SetFloat(IdMode, 0f);
                    _mat.SetColor(IdColorA, new Color(0.96f, 0.76f, 0.36f, 1f));
                    _mat.SetColor(IdColorB, new Color(0.84f, 0.48f, 0.22f, 1f));
                    _mat.SetVector(IdBounds, new Vector4(6.2f, 3.9f, 6.2f, 0f));
                    _mat.SetVector(IdDrift, new Vector4(0.05f, 0.12f, -0.04f, 0.32f));
                    _stageGainScale = 0.85f;
                    break;

                case "dunhuang-grotto":
                    // Sunlit Mogao mineral dust motes drifting across the cave skylight shaft
                    _mat.SetFloat(IdMode, 1f);
                    _mat.SetColor(IdColorA, new Color(0.92f, 0.74f, 0.44f, 1f));
                    _mat.SetColor(IdColorB, new Color(0.72f, 0.54f, 0.30f, 1f));
                    _mat.SetVector(IdBounds, new Vector4(4.6f, 4.2f, 5.2f, 0f));
                    _mat.SetVector(IdDrift, new Vector4(0.03f, -0.03f, 0.02f, 0.22f));
                    _stageGainScale = 0.78f;
                    break;

                case "snowfield-sunrise":
                case "snow-sunrise-16k":
                    // Sunrise-gilded diamond ice crystals & gentle snow flurries
                    _mat.SetFloat(IdMode, 2f);
                    _mat.SetColor(IdColorA, new Color(0.86f, 0.92f, 1.00f, 1f));
                    _mat.SetColor(IdColorB, new Color(0.96f, 0.78f, 0.56f, 1f));
                    _mat.SetVector(IdBounds, new Vector4(7.0f, 4.4f, 7.0f, 0f));
                    _mat.SetVector(IdDrift, new Vector4(0.22f, -0.26f, -0.08f, 0.36f));
                    _stageGainScale = 0.82f;
                    break;

                case "steppe-horizon":
                case "panorama-meadow":
                case "xiata-valley":
                    // Warm summer prairie / alpine valley dandelion seeds & golden pollen on the breeze
                    _mat.SetFloat(IdMode, 3f);
                    _mat.SetColor(IdColorA, new Color(0.90f, 0.80f, 0.52f, 1f));
                    _mat.SetColor(IdColorB, new Color(0.82f, 0.86f, 0.68f, 1f));
                    _mat.SetVector(IdBounds, new Vector4(7.2f, 3.6f, 7.2f, 0f));
                    _mat.SetVector(IdDrift, new Vector4(0.32f, 0.05f, -0.10f, 0.32f));
                    _stageGainScale = stageId == "xiata-valley" ? 0.55f : 0.70f;
                    break;

                case "sponza-courtyard":
                case "bistro-plaza":
                case "basketball-arena":
                    // Restrained sunlit architectural dust motes (kept subtle so masonry/court stays crisp)
                    _mat.SetFloat(IdMode, 1f);
                    _mat.SetColor(IdColorA, new Color(0.94f, 0.84f, 0.64f, 1f));
                    _mat.SetColor(IdColorB, new Color(0.80f, 0.84f, 0.90f, 1f));
                    _mat.SetVector(IdBounds, new Vector4(6.2f, 4.0f, 6.2f, 0f));
                    _mat.SetVector(IdDrift, new Vector4(0.05f, -0.02f, 0.03f, 0.18f));
                    _stageGainScale = stageId == "basketball-arena" ? 0.32f : 0.54f;
                    break;

                case "abyssal-aurora":
                    // Bioluminescent emerald & ice-cyan deep-sea stardust rising in aurora currents
                    _mat.SetFloat(IdMode, 4f);
                    _mat.SetColor(IdColorA, new Color(0.26f, 0.96f, 0.74f, 1f));
                    _mat.SetColor(IdColorB, new Color(0.36f, 0.68f, 0.98f, 1f));
                    _mat.SetVector(IdBounds, new Vector4(6.4f, 4.2f, 6.4f, 0f));
                    _mat.SetVector(IdDrift, new Vector4(-0.05f, 0.16f, 0.04f, 0.36f));
                    _stageGainScale = 0.85f;
                    break;

                default:
                    // Prism Nova / Cyber Observatory / Neon Arena: refined cosmic bokeh glints
                    _mat.SetFloat(IdMode, 5f);
                    _mat.SetColor(IdColorA, new Color(0.56f, 0.74f, 1.00f, 1f));
                    _mat.SetColor(IdColorB, new Color(0.92f, 0.58f, 0.88f, 1f));
                    _mat.SetVector(IdBounds, new Vector4(6.4f, 4.2f, 6.4f, 0f));
                    _mat.SetVector(IdDrift, new Vector4(0.06f, 0.10f, -0.04f, 0.32f));
                    _stageGainScale = 0.76f;
                    break;
            }
        }

        public void UpdateAtmosphere(
            bool visible,
            double clockSec,
            float gain,
            float pulse,
            in HandFrame21 leftHand,
            in HandFrame21 rightHand,
            bool reducedMotion = false)
        {
            float effGain = Mathf.Clamp01(gain) * _stageGainScale * (reducedMotion ? 0.65f : 1f);
            bool show = visible && effGain > 0.03f;
            SetVisible(show);
            if (!show || _mat == null) return;

            _mat.SetFloat(IdClock, reducedMotion ? (float)(clockSec * 0.25) : (float)clockSec);
            _mat.SetFloat(IdGain, effGain);
            _mat.SetFloat(IdPulse, reducedMotion ? 0f : Mathf.Clamp01(pulse));

            if (leftHand.Tracked)
                _mat.SetVector(IdLeftHand, new Vector4(leftHand.PalmCenter.X, leftHand.PalmCenter.Y, leftHand.PalmCenter.Z, 1f));
            else
                _mat.SetVector(IdLeftHand, new Vector4(0f, -99f, 0f, 0f));

            if (rightHand.Tracked)
                _mat.SetVector(IdRightHand, new Vector4(rightHand.PalmCenter.X, rightHand.PalmCenter.Y, rightHand.PalmCenter.Z, 1f));
            else
                _mat.SetVector(IdRightHand, new Vector4(0f, -99f, 0f, 0f));
        }

        private void BuildMeshAndMaterial()
        {
            Shader sh = Shader.Find("Lumina/AmbientMote");
            if (sh == null) return;

            _mat = new Material(sh);
            _moteCount = Application.isMobilePlatform ? 180 : 280;

            var verts = new Vector3[_moteCount * 4];
            var uvs = new Vector2[_moteCount * 4];
            var seeds = new List<Vector4>(_moteCount * 4);
            var tris = new int[_moteCount * 6];

            uint rng = 0x51A7F00Du;
            float Next()
            {
                rng = unchecked(rng * 1664525u + 1013904223u);
                return rng / 4294967296f;
            }

            Vector2[] corners = { new(-1f, -1f), new(1f, -1f), new(1f, 1f), new(-1f, 1f) };

            for (int i = 0; i < _moteCount; i++)
            {
                Vector3 anchor = new Vector3(
                    (Next() * 2f - 1f) * 6.5f,
                    0.2f + Next() * 3.8f,
                    (Next() * 2f - 1f) * 6.5f);
                float phase = Next();
                float speedScale = 0.55f + Next() * 0.70f;
                // Delicate micro-mote radius (6..17mm) for crisp atmospheric depth with zero oversized polka-dots
                float size = 0.006f + Mathf.Pow(Next(), 2.2f) * 0.011f;
                float colorMix = Next();
                Vector4 seed = new Vector4(phase, speedScale, size, colorMix);

                int vBase = i * 4;
                for (int c = 0; c < 4; c++)
                {
                    verts[vBase + c] = anchor;
                    uvs[vBase + c] = corners[c];
                    seeds.Add(seed);
                }
                int tBase = i * 6;
                tris[tBase + 0] = vBase + 0;
                tris[tBase + 1] = vBase + 1;
                tris[tBase + 2] = vBase + 2;
                tris[tBase + 3] = vBase + 0;
                tris[tBase + 4] = vBase + 2;
                tris[tBase + 5] = vBase + 3;
            }

            _mesh = new Mesh { name = "NativeStageAtmosphereMotes" };
            _mesh.vertices = verts;
            _mesh.uv = uvs;
            _mesh.SetUVs(1, seeds);
            _mesh.triangles = tris;
            _mesh.bounds = new Bounds(new Vector3(0f, 2f, 0f), new Vector3(18f, 10f, 18f));

            _go = new GameObject("NativeStageAtmosphere");
            _go.transform.SetParent(transform, false);
            _go.AddComponent<MeshFilter>().sharedMesh = _mesh;
            var mr = _go.AddComponent<MeshRenderer>();
            mr.sharedMaterial = _mat;
            mr.shadowCastingMode = UnityEngine.Rendering.ShadowCastingMode.Off;
            mr.receiveShadows = false;
            _go.SetActive(false);
        }
    }
}

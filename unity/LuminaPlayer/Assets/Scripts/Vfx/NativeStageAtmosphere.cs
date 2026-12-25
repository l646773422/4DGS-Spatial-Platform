using System.Collections.Generic;
using Lumina.Core;
using UnityEngine;

namespace Lumina.Vfx
{
    /// <summary>
    /// Native-first GPU Atmospheric Stage Particles (single static GPU quad-batch, zero CPU per-frame loops).
    /// Tailors living 3D atmosphere to each LUMINA stage with HDR Bloom glints and real-time 6DoF VR hand swirl:
    /// - celestial-pavilion: warm golden fireflies & silk-lantern embers rising over the moonlit lake
    /// - dunhuang-grotto: sunlit floating mineral dust motes drifting across the cave skylight shaft
    /// - snowfield-sunrise: golden-rimmed ice crystals & gentle snow flurries catching the sunrise
    /// - steppe-horizon: sunlit golden dandelion seeds & warm summer prairie pollen drifting on the wind
    /// - abyssal-aurora: bioluminescent emerald/cyan deep-sea stardust rising with aurora currents
    /// - prism-nova / cyber-observatory / neon-arena: iridescent cosmic bokeh motes & prism micro-sparks
    /// </summary>
    public sealed class NativeStageAtmosphere : MonoBehaviour
    {
        private const int MoteCount = 420;

        private GameObject _go;
        private Mesh _mesh;
        private Material _mat;
        private string _activeStageId;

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

            switch (stageId)
            {
                case "celestial-pavilion":
                    // Golden fireflies & warm lantern embers floating gently upward
                    _mat.SetFloat(IdMode, 0f);
                    _mat.SetColor(IdColorA, new Color(1.45f, 0.92f, 0.38f, 1f));
                    _mat.SetColor(IdColorB, new Color(1.15f, 0.56f, 0.22f, 1f));
                    _mat.SetVector(IdBounds, new Vector4(6.2f, 4.0f, 6.2f, 0f));
                    _mat.SetVector(IdDrift, new Vector4(0.05f, 0.14f, -0.04f, 0.42f));
                    break;

                case "dunhuang-grotto":
                    // Sunlit golden Mogao mineral dust motes hanging in the vaulted skylight beam
                    _mat.SetFloat(IdMode, 1f);
                    _mat.SetColor(IdColorA, new Color(1.38f, 1.02f, 0.56f, 1f));
                    _mat.SetColor(IdColorB, new Color(0.95f, 0.68f, 0.36f, 1f));
                    _mat.SetVector(IdBounds, new Vector4(4.4f, 4.4f, 5.2f, 0f));
                    _mat.SetVector(IdDrift, new Vector4(0.03f, -0.04f, 0.02f, 0.28f));
                    break;

                case "snowfield-sunrise":
                case "snow-sunrise-16k":
                    // Shimmering sunrise-gilded snow crystals & diamond dust
                    _mat.SetFloat(IdMode, 2f);
                    _mat.SetColor(IdColorA, new Color(1.35f, 1.42f, 1.55f, 1f));
                    _mat.SetColor(IdColorB, new Color(1.45f, 1.08f, 0.72f, 1f));
                    _mat.SetVector(IdBounds, new Vector4(7.2f, 4.6f, 7.2f, 0f));
                    _mat.SetVector(IdDrift, new Vector4(0.28f, -0.32f, -0.10f, 0.48f));
                    break;

                case "steppe-horizon":
                    // Sun-kissed golden dandelion seeds & warm summer prairie pollen drifting on wind
                    _mat.SetFloat(IdMode, 3f);
                    _mat.SetColor(IdColorA, new Color(1.32f, 1.16f, 0.68f, 1f));
                    _mat.SetColor(IdColorB, new Color(1.18f, 1.24f, 0.96f, 1f));
                    _mat.SetVector(IdBounds, new Vector4(7.5f, 3.8f, 7.5f, 0f));
                    _mat.SetVector(IdDrift, new Vector4(0.42f, 0.06f, -0.12f, 0.45f));
                    break;

                case "abyssal-aurora":
                    // Bioluminescent emerald & ice-cyan deep-sea stardust rising in aurora currents
                    _mat.SetFloat(IdMode, 4f);
                    _mat.SetColor(IdColorA, new Color(0.32f, 1.48f, 1.08f, 1f));
                    _mat.SetColor(IdColorB, new Color(0.46f, 0.88f, 1.55f, 1f));
                    _mat.SetVector(IdBounds, new Vector4(6.4f, 4.4f, 6.4f, 0f));
                    _mat.SetVector(IdDrift, new Vector4(-0.06f, 0.22f, 0.05f, 0.50f));
                    break;

                default:
                    // Prism Nova / Cyber Observatory / Neon Arena: iridescent cosmic bokeh motes
                    _mat.SetFloat(IdMode, 5f);
                    _mat.SetColor(IdColorA, new Color(0.68f, 0.88f, 1.50f, 1f));
                    _mat.SetColor(IdColorB, new Color(1.38f, 0.68f, 1.32f, 1f));
                    _mat.SetVector(IdBounds, new Vector4(6.5f, 4.5f, 6.5f, 0f));
                    _mat.SetVector(IdDrift, new Vector4(0.07f, 0.14f, -0.05f, 0.44f));
                    break;
            }
        }

        public void UpdateAtmosphere(bool visible, double clockSec, float gain, float pulse, in HandFrame21 leftHand, in HandFrame21 rightHand)
        {
            bool show = visible && gain > 0.04f;
            SetVisible(show);
            if (!show || _mat == null) return;

            _mat.SetFloat(IdClock, (float)clockSec);
            _mat.SetFloat(IdGain, Mathf.Clamp01(gain));
            _mat.SetFloat(IdPulse, Mathf.Clamp01(pulse));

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

            var verts = new Vector3[MoteCount * 4];
            var uvs = new Vector2[MoteCount * 4];
            var seeds = new List<Vector4>(MoteCount * 4);
            var tris = new int[MoteCount * 6];

            uint rng = 0x51A7F00Du;
            float Next()
            {
                rng = unchecked(rng * 1664525u + 1013904223u);
                return rng / 4294967296f;
            }

            Vector2[] corners = { new(-1f, -1f), new(1f, -1f), new(1f, 1f), new(-1f, 1f) };

            for (int i = 0; i < MoteCount; i++)
            {
                // Spread motes across stage AND audience viewing corridor (z in [-5.8, +5.8]) so VR users feel immersed!
                Vector3 anchor = new Vector3(
                    (Next() * 2f - 1f) * 6.5f,
                    Next() * 4.2f,
                    (Next() * 2f - 1f) * 6.5f);
                float phase = Next();
                float speedScale = 0.65f + Next() * 0.85f;
                float size = 0.011f + Mathf.Pow(Next(), 2.2f) * 0.032f;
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

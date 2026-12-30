using System;
using System.Collections.Generic;
using Lumina.Core;
using UnityEngine;
using UnityEngine.Rendering;

namespace Lumina.Stages
{
    /// <summary>
    /// Single-draw-call URP + Single-Pass Instanced VR compatible GPU Hybrid Grass system.
    /// Ports both ar/xr/objects/stage/steppe-hybrid-grass.js (15,500 blades) and
    /// ar/xr/objects/stage/panorama-meadow.js (12,000 blades) into a static UInt32-indexed GPU mesh
    /// with zero per-frame CPU vertex updates and instant live density scaling via QualityPresetId.
    /// </summary>
    public sealed class HybridGrassBuilder
    {
        private GameObject _grassGo;
        private Mesh _mesh;
        private Material _material;
        private int _totalBlades;
        private int _activeBlades;
        private bool _isMeadowMode;
        private QualityPresetId _qualityPreset = QualityPresetId.Balanced;

        public bool IsActive => _grassGo != null && _activeBlades > 0;
        public int ActiveBladeCount => _activeBlades;
        public int MaxBladeCount => _totalBlades;
        public string ActiveMode => !IsActive ? "none" : (_isMeadowMode ? "panorama-meadow" : "steppe-hybrid");

        private static readonly int IdGrassMode = Shader.PropertyToID("_GrassMode");
        private static readonly int IdLandscapeCube = Shader.PropertyToID("_LandscapeCube");
        private static readonly int IdHasLandscapeCube = Shader.PropertyToID("_HasLandscapeCube");
        private static readonly int IdTurn = Shader.PropertyToID("_Turn");
        private static readonly int IdTripodHeight = Shader.PropertyToID("_TripodHeight");
        private static readonly int IdExposure = Shader.PropertyToID("_Exposure");
        private static readonly int IdSunDir = Shader.PropertyToID("_SunDir");
        private static readonly int IdSunColor = Shader.PropertyToID("_SunColor");
        private static readonly int IdHazeColor = Shader.PropertyToID("_HazeColor");
        private static readonly int IdHazeStrength = Shader.PropertyToID("_HazeStrength");
        private static readonly int IdDryMix = Shader.PropertyToID("_DryMix");
        private static readonly int IdWindScale = Shader.PropertyToID("_WindScale");
        private static readonly int IdAirMotion = Shader.PropertyToID("_AirMotion");
        private static readonly int IdLightLevel = Shader.PropertyToID("_LightLevel");
        private static readonly int IdClock = Shader.PropertyToID("_Clock");
        private static readonly int IdGain = Shader.PropertyToID("_Gain");
        private static readonly int IdContactBody = Shader.PropertyToID("_ContactBody");

        // 3-segment tapered 3D blade: 7 vertices, 5 triangles (15 indices) per blade
        private static readonly Vector3[] TemplatePos =
        {
            new(-0.50f, 0.00f, 0.000f), new(0.50f, 0.00f, 0.000f),
            new(-0.40f, 0.34f, 0.016f), new(0.40f, 0.34f, 0.016f),
            new(-0.22f, 0.68f, 0.052f), new(0.22f, 0.68f, 0.052f),
            new( 0.00f, 1.00f, 0.115f)
        };

        private static readonly Vector2[] TemplateUv =
        {
            new(0.0f, 0.00f), new(1.0f, 0.00f),
            new(0.0f, 0.34f), new(1.0f, 0.34f),
            new(0.0f, 0.68f), new(1.0f, 0.68f),
            new(0.5f, 1.00f)
        };

        private static readonly int[] TemplateTris =
        {
            0, 1, 2,  1, 3, 2,
            2, 3, 4,  3, 5, 4,
            4, 5, 6
        };

        public void BuildSteppeGrass(Transform parent, QualityPresetId preset, Vector3 sunDirRh)
        {
            Clear();
            _isMeadowMode = false;
            _qualityPreset = preset;

            Shader sh = Shader.Find("Lumina/HybridGrass");
            if (sh == null || parent == null) return;

            GrassBladeInstance[] blades = Stage4StageRegistry.GenerateSteppeGrassInstances(Stage4StageRegistry.SteppeBaseBladeCount);
            BuildMeshAndObject(parent, "SteppeHybridGrass", sh, blades, preset);

            if (_material != null)
            {
                _material.SetFloat(IdGrassMode, 0f);
                _material.SetFloat(IdHasLandscapeCube, 0f);
                _material.SetVector(IdSunDir, new Vector4(sunDirRh.x, sunDirRh.y, sunDirRh.z, 0f));
                _material.SetColor(IdSunColor, new Color(1.0f, 0.92f, 0.77f, 1f));
                _material.SetColor(IdHazeColor, new Color(0.48f, 0.62f, 0.78f, 1f));
                _material.SetFloat(IdHazeStrength, 0.20f);
                _material.SetFloat(IdDryMix, 0.24f);
                _material.SetFloat(IdWindScale, 1.0f);
                _material.SetFloat(IdAirMotion, 1.0f);
                _material.SetFloat(IdLightLevel, 1.0f);
            }

            Debug.Log($"[Lumina.Grass] Built Steppe hybrid grass ({_activeBlades:N0}/{_totalBlades:N0} blades, preset={preset}, mobile={Application.isMobilePlatform})");
        }

        public void BuildPanoramaMeadowGrass(
            Transform parent,
            QualityPresetId preset,
            Cubemap landscapeCube,
            float yawOffsetRad,
            float tripodHeight,
            float exposure,
            Vector3 sunDirRh,
            Color sunColor,
            Color hazeColor,
            float hazeStrength,
            float dryMix,
            float windScale)
        {
            Clear();
            _isMeadowMode = true;
            _qualityPreset = preset;

            Shader sh = Shader.Find("Lumina/HybridGrass");
            if (sh == null || parent == null) return;

            GrassBladeInstance[] blades = Stage4StageRegistry.GenerateMeadowGrassInstances(Stage4StageRegistry.MeadowBaseBladeCount, heightScale: 1.0f);
            BuildMeshAndObject(parent, "PanoramaMeadowGrass", sh, blades, preset);

            if (_material != null)
            {
                _material.SetFloat(IdGrassMode, 1f);
                if (landscapeCube != null)
                {
                    _material.SetTexture(IdLandscapeCube, landscapeCube);
                    _material.SetFloat(IdHasLandscapeCube, 1f);
                }
                else
                {
                    _material.SetFloat(IdHasLandscapeCube, 0f);
                }
                _material.SetVector(IdTurn, new Vector4(Mathf.Cos(yawOffsetRad), Mathf.Sin(yawOffsetRad), 0f, 0f));
                _material.SetFloat(IdTripodHeight, tripodHeight);
                _material.SetFloat(IdExposure, exposure);
                _material.SetVector(IdSunDir, new Vector4(sunDirRh.x, sunDirRh.y, sunDirRh.z, 0f));
                _material.SetColor(IdSunColor, sunColor);
                _material.SetColor(IdHazeColor, hazeColor);
                _material.SetFloat(IdHazeStrength, hazeStrength);
                _material.SetFloat(IdDryMix, dryMix);
                _material.SetFloat(IdWindScale, windScale);
                _material.SetFloat(IdAirMotion, 1.0f);
                _material.SetFloat(IdLightLevel, 1.0f);
            }

            Debug.Log($"[Lumina.Grass] Built Panorama Meadow grass ({_activeBlades:N0}/{_totalBlades:N0} blades, preset={preset}, mobile={Application.isMobilePlatform})");
        }

        public void ApplyQualityPreset(QualityPresetId preset)
        {
            _qualityPreset = preset;
            if (_mesh == null || _totalBlades <= 0) return;
            int nextCount = Stage4StageRegistry.ComputeActiveBladeCount(_totalBlades, preset, Application.isMobilePlatform);
            if (nextCount == _activeBlades) return;
            _activeBlades = nextCount;
            _mesh.SetSubMesh(0, new SubMeshDescriptor(0, _activeBlades * TemplateTris.Length, MeshTopology.Triangles),
                MeshUpdateFlags.DontRecalculateBounds | MeshUpdateFlags.DontValidateIndices);
        }

        public void Update(float clock, float gain, Vector3 actorPosUnity, bool reducedMotion)
        {
            if (_material == null) return;
            _material.SetFloat(IdClock, reducedMotion ? clock * 0.25f : clock);
            _material.SetFloat(IdGain, Mathf.Max(0.04f, gain));
            _material.SetFloat(IdLightLevel, Mathf.Clamp01(gain));
            _material.SetFloat(IdAirMotion, reducedMotion ? 0.30f : 1.0f);
            _material.SetVector(IdContactBody, new Vector4(actorPosUnity.x, actorPosUnity.y, actorPosUnity.z, 1.0f));
        }

        public void SetVisible(bool visible)
        {
            if (_grassGo != null && _grassGo.activeSelf != visible)
                _grassGo.SetActive(visible);
        }

        public void Clear()
        {
            _totalBlades = 0;
            _activeBlades = 0;
            if (_grassGo != null)
            {
                UnityEngine.Object.Destroy(_grassGo);
                _grassGo = null;
            }
            if (_mesh != null)
            {
                UnityEngine.Object.Destroy(_mesh);
                _mesh = null;
            }
            if (_material != null)
            {
                UnityEngine.Object.Destroy(_material);
                _material = null;
            }
        }

        private void BuildMeshAndObject(Transform parent, string name, Shader sh, GrassBladeInstance[] blades, QualityPresetId preset)
        {
            int count = blades.Length;
            _totalBlades = count;
            _activeBlades = Stage4StageRegistry.ComputeActiveBladeCount(count, preset, Application.isMobilePlatform);

            int vertsPerBlade = TemplatePos.Length;
            int trisPerBlade = TemplateTris.Length;
            int totalVerts = count * vertsPerBlade;
            int totalIndices = count * trisPerBlade;

            var positions = new Vector3[totalVerts];
            var uv0 = new Vector2[totalVerts];
            var uv1 = new List<Vector4>(totalVerts);
            var uv2 = new List<Vector4>(totalVerts);
            var uv3 = new List<Vector4>(totalVerts);
            var indices = new int[totalIndices];

            for (int i = 0; i < count; i++)
            {
                var b = blades[i];
                var vRootH = new Vector4(b.RootX, b.RootY, b.RootZ, b.Height);
                var vShape = new Vector4(b.Width, b.YawRad, b.Lean, b.Phase);
                var vStyle = new Vector4(b.Hue, b.Warm, 0f, 0f);

                int vBase = i * vertsPerBlade;
                for (int v = 0; v < vertsPerBlade; v++)
                {
                    positions[vBase + v] = TemplatePos[v];
                    uv0[vBase + v] = TemplateUv[v];
                    uv1.Add(vRootH);
                    uv2.Add(vShape);
                    uv3.Add(vStyle);
                }

                int tBase = i * trisPerBlade;
                for (int t = 0; t < trisPerBlade; t++)
                {
                    indices[tBase + t] = vBase + TemplateTris[t];
                }
            }

            _mesh = new Mesh
            {
                name = name + "Mesh",
                indexFormat = IndexFormat.UInt32
            };
            _mesh.SetVertices(positions);
            _mesh.SetUVs(0, uv0);
            _mesh.SetUVs(1, uv1);
            _mesh.SetUVs(2, uv2);
            _mesh.SetUVs(3, uv3);
            _mesh.SetIndices(indices, MeshTopology.Triangles, 0, calculateBounds: false);
            _mesh.SetSubMesh(0, new SubMeshDescriptor(0, _activeBlades * trisPerBlade, MeshTopology.Triangles),
                MeshUpdateFlags.DontRecalculateBounds | MeshUpdateFlags.DontValidateIndices);
            _mesh.bounds = new Bounds(new Vector3(0f, 0.5f, 0f), new Vector3(24f, 4f, 24f));

            _material = new Material(sh) { name = name + "Mat" };

            _grassGo = new GameObject(name);
            _grassGo.transform.SetParent(parent, false);
            _grassGo.AddComponent<MeshFilter>().sharedMesh = _mesh;
            var mr = _grassGo.AddComponent<MeshRenderer>();
            mr.sharedMaterial = _material;
            mr.shadowCastingMode = ShadowCastingMode.Off;
            mr.receiveShadows = false;
        }
    }
}

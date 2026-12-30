using System;
using System.Collections.Generic;
using Lumina.Core;
using UnityEngine;
using UnityEngine.Rendering;

namespace Lumina.Stages
{
    /// <summary>
    /// Applies 1:1 Web Premiere per-stage shaders, GLB texture bindings, GPU-baked sky panoramas,
    /// and procedural dressing across ALL LUMINA stages:
    /// - celestial-pavilion: Honed celadon-gold Deck, Moon+Mountains Sky, Opaque Water, 18 Silk Lanterns.
    /// - abyssal-aurora: Brass star-chart volcanic glass Deck, Aurora Curtains + Pillar Sky, Glow Runes.
    /// - prism-nova: Reflective brushed lacquer Deck, LED Silk Wall, Concave Cosmic NovaWell, Indigo Sky.
    /// - cyber-observatory: Crystal Planisphere + Brass Deck, Ray-Traced Crescent Planet + Milky Way Sky.
    /// - dunhuang-grotto: 1:1 grotto-surfaces.js + grotto-light.js across all 10 GLB finishes using real
    ///   baseMap/bumpMap/dataMap/UV1 lightMap + 12 flickering oil-lamp wicks.
    /// - snowfield-sunrise: 1:1 snow-ice.js + snow-sky.js + snow-bake.js using real GLB textures
    ///   (Deck fissure/iceNormal, Snow powder/grain, Basalt crag, Glacier relief) + baked 3-ring mountains + cirrus + skyLUT.
    /// - steppe-horizon: 1:1 steppe-grass.js + steppe-sky.js + steppe-bake.js using real GLB textures
    ///   (clay/prairie/aerial/altai/cumulus/stone/cotton/wheel) + baked yurts/Altai panorama + 42-step volumetric clouds + skyLUT.
    /// - neon-arena: 3-Tier Glossy Neon Dais + 360-deg Diamond Laser-Grid Arena Sky.
    /// </summary>
    public sealed class StageDressingController : MonoBehaviour
    {
        public bool HasCustomSkyDome => (_customSkyDome != null && _customSkyDome.activeSelf) || _spatialEnv.Active;
        public bool IsSpatialEnvActive => _spatialEnv.Active;
        public bool HasWaterPlane => _spatialEnv.HasWaterPlane;
        public bool WaterReflectionEnabled { get; private set; }
        public bool ActorFusionEnabled { get; private set; } = true;

        private readonly SpatialEnvDressingBuilder _spatialEnv = new SpatialEnvDressingBuilder();

        private GameObject _dressingRoot;
        private GameObject _customSkyDome;
        private Material _customSkyMat;
        private Material _deckMat;
        private Material _glowMat;
        private Material _extraMatA;
        private Material _extraMatB;
        private Material _extraMatC;
        private Material _hazeMat;
        private readonly List<Material> _ownedMaterials = new List<Material>();
        private readonly List<Mesh> _ownedMeshes = new List<Mesh>();
        private readonly List<Texture> _ownedTextures = new List<Texture>();
        private readonly List<RenderTexture> _ownedRTs = new List<RenderTexture>();
        private readonly List<(Transform pivot, Vector3 basePos, int idx)> _lanternPivots = new List<(Transform, Vector3, int)>();
        private readonly List<Transform> _billboardHazes = new List<Transform>();
        private readonly List<Transform> _oilFlames = new List<Transform>();
        private readonly Vector4[] _wickArray = new Vector4[12];
        private string _stageId;
        private bool _isVisible = true;

        private static readonly int IdGain = Shader.PropertyToID("_Gain");
        private static readonly int IdClock = Shader.PropertyToID("_Clock");
        private static readonly int IdLightLevel = Shader.PropertyToID("_LightLevel");
        private static readonly int IdPulse = Shader.PropertyToID("_Pulse");
        private static readonly int IdImpact = Shader.PropertyToID("_Impact");
        private static readonly int IdTidePulse = Shader.PropertyToID("_TidePulse");
        private static readonly int IdContactBody = Shader.PropertyToID("_ContactBody");
        private static readonly int IdGlowColor = Shader.PropertyToID("_GlowColor");
        private static readonly int IdUseVertexColor = Shader.PropertyToID("_UseVertexColor");
        private static readonly int IdColor = Shader.PropertyToID("_Color");
        private static readonly int IdMode = Shader.PropertyToID("_Mode");
        private static readonly int IdAlpha = Shader.PropertyToID("_Alpha");
        private static readonly int IdGlobalStageStyle = Shader.PropertyToID("_LuminaStageStyle");
        private static readonly int IdGlobalStageClock = Shader.PropertyToID("_LuminaStageClock");
        private static readonly int IdGlobalStagePulse = Shader.PropertyToID("_LuminaStagePulse");
        private static readonly int IdGlobalDunhuangWicks = Shader.PropertyToID("_DunhuangWicks");

        private static readonly int IdGltfBase = Shader.PropertyToID("_BaseColorTex");
        private static readonly int IdGltfNorm = Shader.PropertyToID("_NormalTex");
        private static readonly int IdGltfData = Shader.PropertyToID("_MetallicRoughnessTex");
        private static readonly int IdGltfOcc  = Shader.PropertyToID("_OcclusionTex");

        private static readonly Vector3[] PavilionLampSeedsRh =
        {
            new(2.17f, 0.94f, -1.58f),
            new(4.68f, 1.74f,  0.00f),
            new(4.68f, 1.74f, -2.40f),
            new(4.68f, 1.74f, -4.80f),
            new(5.72f, 2.06f, -6.08f),
            new(4.00f, 2.06f, -7.80f),
            new(4.68f, 1.74f, -10.80f),
            new(4.68f, 1.74f, -13.20f),
            new(4.68f, 1.74f, -15.60f)
        };

        private static readonly Vector3[] DunhuangLampsRh =
        {
            new(-2.446f, 0.640f,  0.148f), new(2.446f, 0.640f,  0.148f),
            new(-3.514f, 0.910f,  3.640f), new(3.514f, 0.910f,  3.640f),
            new(-3.475f, 0.860f,  1.725f), new(3.475f, 0.860f,  1.725f),
            new(-3.482f, 0.930f, -0.936f), new(3.482f, 0.930f, -0.936f),
            new(-3.465f, 0.813f, -3.085f), new(3.465f, 0.813f, -3.085f),
            new(-2.964f, 1.010f, -5.029f), new(2.964f, 1.010f, -5.029f)
        };

        private struct GlbTexSet
        {
            public Texture BaseMap;
            public Texture BumpMap;
            public Texture DataMap;
            public Texture LightMap;
        }

        private void OnDestroy()
        {
            Clear();
        }

        public void Clear()
        {
            _stageId = null;
            _spatialEnv.Clear();
            _lanternPivots.Clear();
            _billboardHazes.Clear();
            _oilFlames.Clear();
            if (_dressingRoot != null) Destroy(_dressingRoot);
            _dressingRoot = null;
            _customSkyDome = null;
            DestroyMat(ref _customSkyMat);
            DestroyMat(ref _deckMat);
            DestroyMat(ref _glowMat);
            DestroyMat(ref _extraMatA);
            DestroyMat(ref _extraMatB);
            DestroyMat(ref _extraMatC);
            DestroyMat(ref _hazeMat);
            for (int i = 0; i < _ownedMaterials.Count; i++)
                if (_ownedMaterials[i] != null) Destroy(_ownedMaterials[i]);
            _ownedMaterials.Clear();
            for (int i = 0; i < _ownedMeshes.Count; i++)
                if (_ownedMeshes[i] != null) Destroy(_ownedMeshes[i]);
            _ownedMeshes.Clear();
            for (int i = 0; i < _ownedTextures.Count; i++)
                if (_ownedTextures[i] != null) Destroy(_ownedTextures[i]);
            _ownedTextures.Clear();
            for (int i = 0; i < _ownedRTs.Count; i++)
            {
                if (_ownedRTs[i] != null)
                {
                    _ownedRTs[i].Release();
                    Destroy(_ownedRTs[i]);
                }
            }
            _ownedRTs.Clear();
            Shader.SetGlobalFloat(IdGlobalStageStyle, 0f);
        }

        public void SetVisible(bool visible)
        {
            _isVisible = visible;
            if (_dressingRoot != null && _dressingRoot.activeSelf != visible) _dressingRoot.SetActive(visible);
            _spatialEnv.SetVisible(visible);
        }

        public void SetOpticsOptions(bool waterReflection, bool actorFusion)
        {
            WaterReflectionEnabled = waterReflection;
            ActorFusionEnabled = actorFusion;
            _spatialEnv.SetOpticsOptions(waterReflection, actorFusion);
        }

        public void DressStage(string stageId, GameObject glbInstance, Transform stageRoot, byte[] glbBytes = null)
        {
            Clear();
            _stageId = stageId;
            Transform parent = stageRoot != null ? stageRoot : transform;

            if (SpatialEnvStageRegistry.IsSpatialEnvStage(stageId))
            {
                Shader.SetGlobalFloat(IdGlobalStageStyle, 0f);
                _dressingRoot = new GameObject($"Dressing_{stageId}");
                _dressingRoot.transform.SetParent(parent, false);
                _dressingRoot.SetActive(_isVisible);
                _spatialEnv.SetVisible(_isVisible);
                _spatialEnv.Build(stageId, glbInstance, _dressingRoot.transform, glbBytes, WaterReflectionEnabled, ActorFusionEnabled);
                return;
            }

            switch (stageId)
            {
                case "celestial-pavilion":
                    Shader.SetGlobalFloat(IdGlobalStageStyle, 1f);
                    BuildPavilionDressing(glbInstance, parent);
                    break;
                case "abyssal-aurora":
                    Shader.SetGlobalFloat(IdGlobalStageStyle, 2f);
                    BuildAbyssDressing(glbInstance, parent);
                    break;
                case "prism-nova":
                    Shader.SetGlobalFloat(IdGlobalStageStyle, 0f);
                    BuildPrismNovaDressing(glbInstance, parent);
                    break;
                case "cyber-observatory":
                    Shader.SetGlobalFloat(IdGlobalStageStyle, 3f);
                    BuildObservatoryDressing(glbInstance, parent);
                    break;
                case "dunhuang-grotto":
                    Shader.SetGlobalFloat(IdGlobalStageStyle, 0f);
                    BuildDunhuangDressing(glbInstance, parent);
                    break;
                case "snowfield-sunrise":
                    Shader.SetGlobalFloat(IdGlobalStageStyle, 0f);
                    BuildSnowfieldDressing(glbInstance, parent, glbBytes);
                    break;
                case "steppe-horizon":
                    Shader.SetGlobalFloat(IdGlobalStageStyle, 0f);
                    BuildSteppeDressing(glbInstance, parent, glbBytes);
                    break;
                case "neon-arena":
                    Shader.SetGlobalFloat(IdGlobalStageStyle, 0f);
                    BuildNeonArenaDressing(glbInstance, parent);
                    break;
                default:
                    Shader.SetGlobalFloat(IdGlobalStageStyle, 0f);
                    break;
            }
        }

        public void UpdateDressing(double showTime, float gain, float pulse, float tidePulse, Vector3 actorPos)
        {
            float t = (float)showTime;
            float g = Mathf.Max(0.04f, gain);
            Shader.SetGlobalFloat(IdGlobalStageClock, t);
            Shader.SetGlobalFloat(IdGlobalStagePulse, pulse);

            if (_spatialEnv.Active)
            {
                if (_isVisible)
                    _spatialEnv.Update(t, g, actorPos);
                return;
            }

            if (_stageId == "dunhuang-grotto")
            {
                for (int i = 0; i < 12; i++)
                {
                    float phase = i * 5.0387f;
                    float flick = 0.112f * Mathf.Sin((20.34f + i * 0.917f) * t + phase)
                                + 0.087f * Mathf.Sin((43.5f - i * 0.67f) * t + phase * 2.1f);
                    Vector3 rh = DunhuangLampsRh[i];
                    _wickArray[i] = new Vector4(rh.x, rh.y, rh.z, 1.0f + flick);
                }
                Shader.SetGlobalVectorArray(IdGlobalDunhuangWicks, _wickArray);
            }

            void UpdateMat(Material m)
            {
                if (m == null) return;
                m.SetFloat(IdGain, g);
                m.SetFloat(IdClock, t);
                m.SetFloat(IdLightLevel, Mathf.Clamp01(g));
                m.SetFloat(IdPulse, pulse);
                m.SetFloat(IdImpact, pulse);
                m.SetFloat(IdTidePulse, tidePulse);
                m.SetVector(IdContactBody, new Vector4(actorPos.x, actorPos.y, actorPos.z, 0f));
            }

            UpdateMat(_customSkyMat);
            UpdateMat(_deckMat);
            UpdateMat(_glowMat);
            UpdateMat(_extraMatA);
            UpdateMat(_extraMatB);
            for (int i = 0; i < _ownedMaterials.Count; i++) UpdateMat(_ownedMaterials[i]);

            float hazeGain = Mathf.Clamp01((gain - 0.05f) * 2.4f);
            if (_hazeMat != null)
            {
                _hazeMat.SetFloat(IdAlpha, 0.34f * hazeGain);
            }
            bool showHaze = hazeGain > 0.01f;

            for (int i = 0; i < _lanternPivots.Count; i++)
            {
                var (piv, _, idx) = _lanternPivots[i];
                if (piv == null) continue;
                float pitch = Mathf.Sin(1.27f * t + idx * 1.32f) * 2.2f;
                float roll = Mathf.Sin(1.51f * t + idx * 2.21f) * 2.6f;
                piv.localRotation = Quaternion.Euler(pitch, idx * 38f, roll);
            }
            for (int i = 0; i < _oilFlames.Count; i++)
            {
                var fl = _oilFlames[i];
                if (fl == null) continue;
                float flick = 0.88f + 0.16f * Mathf.Sin(t * (17.5f + i * 1.1f) + i * 3.7f);
                fl.localScale = new Vector3(0.022f, 0.062f * flick, 0.022f);
            }
            if (Camera.main != null)
            {
                Quaternion camRot = Camera.main.transform.rotation;
                for (int i = 0; i < _billboardHazes.Count; i++)
                {
                    var hz = _billboardHazes[i];
                    if (hz == null) continue;
                    if (hz.gameObject.activeSelf != showHaze) hz.gameObject.SetActive(showHaze);
                    if (showHaze) hz.rotation = camRot;
                }
            }
        }

        private void SpawnSkyDome(string name, string shaderName)
        {
            Shader skySh = Shader.Find(shaderName);
            if (skySh == null || _dressingRoot == null) return;
            _customSkyDome = GameObject.CreatePrimitive(PrimitiveType.Sphere);
            _customSkyDome.name = name;
            Destroy(_customSkyDome.GetComponent<Collider>());
            _customSkyDome.transform.SetParent(_dressingRoot.transform, false);
            _customSkyDome.transform.localScale = Vector3.one * 150f;
            _customSkyMat = new Material(skySh);
            _customSkyDome.GetComponent<Renderer>().sharedMaterial = _customSkyMat;
        }

        // ==================== 1. CELESTIAL PAVILION ====================
        private void BuildPavilionDressing(GameObject glbInstance, Transform parent)
        {
            _dressingRoot = new GameObject("Dressing_CelestialPavilion");
            _dressingRoot.transform.SetParent(parent, false);

            Shader deckSh = Shader.Find("Lumina/PavilionDeck");
            Shader glowSh = Shader.Find("Lumina/StageGlow");
            if (deckSh != null) _deckMat = new Material(deckSh);
            if (glowSh != null)
            {
                _glowMat = new Material(glowSh);
                _glowMat.SetColor(IdGlowColor, new Color(1.0f, 0.435f, 0.124f, 1f));
                _glowMat.SetFloat(IdUseVertexColor, 0f);
            }
            ApplyGlbMaterialOverrides(glbInstance, _deckMat, _glowMat, "Moonstone", new[] { "Concealed footlights", "LotusGlass" });
            SpawnSkyDome("PavilionSkyDome", "Lumina/PavilionSky");

            Shader waterSh = Shader.Find("Lumina/PavilionWater");
            if (waterSh != null)
            {
                Mesh discMesh = BuildDiscMesh(45f, 96);
                _ownedMeshes.Add(discMesh);
                var waterGo = new GameObject("PavilionMoonlitWater");
                waterGo.transform.SetParent(_dressingRoot.transform, false);
                waterGo.transform.localPosition = new Vector3(0f, -0.38f, 0f);
                _extraMatA = new Material(waterSh);
                waterGo.AddComponent<MeshFilter>().sharedMesh = discMesh;
                waterGo.AddComponent<MeshRenderer>().sharedMaterial = _extraMatA;
            }
            BuildPavilionLanterns(_dressingRoot.transform);
        }

        // ==================== 2. ABYSSAL AURORA ====================
        private void BuildAbyssDressing(GameObject glbInstance, Transform parent)
        {
            _dressingRoot = new GameObject("Dressing_AbyssalAurora");
            _dressingRoot.transform.SetParent(parent, false);

            Shader deckSh = Shader.Find("Lumina/AbyssDeck");
            Shader glowSh = Shader.Find("Lumina/StageGlow");
            if (deckSh != null) _deckMat = new Material(deckSh);
            if (glowSh != null)
            {
                _glowMat = new Material(glowSh);
                _glowMat.SetColor(IdGlowColor, new Color(0.24f, 0.96f, 0.78f, 1f));
                _glowMat.SetFloat(IdUseVertexColor, 1f);
            }
            ApplyGlbMaterialOverrides(glbInstance, _deckMat, _glowMat, "Astrolith",
                new[] { "Asterisms", "Channels", "Signals", "Intaglio", "RuneA", "RuneB", "RuneC", "RuneD", "WhaleVeins" });
            if (glbInstance != null)
            {
                foreach (var r in glbInstance.GetComponentsInChildren<MeshRenderer>(true))
                    if (r.gameObject.name == "WhaleSpine" || r.gameObject.name == "WhaleVeins")
                        r.gameObject.SetActive(false);
            }
            SpawnSkyDome("AbyssAuroraSkyDome", "Lumina/AbyssSky");
        }

        // ==================== 3. PRISM NOVA ====================
        private void BuildPrismNovaDressing(GameObject glbInstance, Transform parent)
        {
            _dressingRoot = new GameObject("Dressing_PrismNova");
            _dressingRoot.transform.SetParent(parent, false);

            Shader deckSh = Shader.Find("Lumina/PrismDeck");
            Shader wallSh = Shader.Find("Lumina/PrismWall");
            Shader wellSh = Shader.Find("Lumina/PrismWell");
            Shader glowSh = Shader.Find("Lumina/StageGlow");

            if (deckSh != null) _deckMat = new Material(deckSh);
            if (wallSh != null) _extraMatA = new Material(wallSh);
            if (wellSh != null) _extraMatB = new Material(wellSh);
            if (glowSh != null)
            {
                _glowMat = new Material(glowSh);
                _glowMat.SetColor(IdGlowColor, new Color(0.45f, 0.35f, 1.0f, 1f));
                _glowMat.SetFloat(IdUseVertexColor, 1f);
            }

            if (glbInstance != null)
            {
                foreach (var r in glbInstance.GetComponentsInChildren<MeshRenderer>(true))
                {
                    string n = r.gameObject.name;
                    var mats = r.sharedMaterials;
                    bool mod = false;
                    for (int m = 0; m < mats.Length; m++)
                    {
                        string mn = mats[m] != null ? mats[m].name : "";
                        if (_deckMat != null && (mn.StartsWith("Deck", StringComparison.OrdinalIgnoreCase) || n == "Mirror"))
                        { mats[m] = _deckMat; mod = true; }
                        else if (_extraMatA != null && (mn.StartsWith("Video", StringComparison.OrdinalIgnoreCase) || n == "Ribbon"))
                        { mats[m] = _extraMatA; mod = true; }
                        else if (_glowMat != null && (mn.StartsWith("Glow", StringComparison.OrdinalIgnoreCase)
                                 || n == "Racetrack" || n == "Aisle" || n == "Meters" || n == "Edge"
                                 || n == "Orbit" || n == "Optics" || n == "Balcony" || n == "CrownPrisms"))
                        { mats[m] = _glowMat; mod = true; }
                    }
                    if (mod) r.sharedMaterials = mats;
                    if (n == "Iris") r.gameObject.SetActive(false);
                }
            }

            if (_extraMatB != null)
            {
                Mesh wellMesh = BuildConcaveWellMesh(2.238f, 72);
                _ownedMeshes.Add(wellMesh);
                var wellGo = new GameObject("NovaWellPortal");
                wellGo.transform.SetParent(_dressingRoot.transform, false);
                wellGo.transform.localPosition = new Vector3(0f, 1.96f, 9.13f);
                wellGo.AddComponent<MeshFilter>().sharedMesh = wellMesh;
                wellGo.AddComponent<MeshRenderer>().sharedMaterial = _extraMatB;
            }
            SpawnSkyDome("PrismNovaSkyDome", "Lumina/PrismSky");
        }

        // ==================== 4. CYBER OBSERVATORY ====================
        private void BuildObservatoryDressing(GameObject glbInstance, Transform parent)
        {
            _dressingRoot = new GameObject("Dressing_CyberObservatory");
            _dressingRoot.transform.SetParent(parent, false);

            Shader deckSh = Shader.Find("Lumina/ObservatoryDeck");
            Shader glowSh = Shader.Find("Lumina/StageGlow");
            if (deckSh != null) _deckMat = new Material(deckSh);
            if (glowSh != null)
            {
                _glowMat = new Material(glowSh);
                _glowMat.SetColor(IdGlowColor, new Color(0.95f, 0.54f, 0.22f, 1f));
                _glowMat.SetFloat(IdUseVertexColor, 1f);
            }
            ApplyGlbMaterialOverrides(glbInstance, _deckMat, _glowMat, "Planisphere",
                new[] { "Chronograph", "Charger", "Beacons", "DialA", "DialB", "DialC", "MinuteScale" });
            SpawnSkyDome("ObservatorySkyDome", "Lumina/ObservatorySky");
        }

        // ==================== 5. DUNHUANG GROTTO (1:1 REAL GLB TEXTURES + grotto-surfaces.js) ====================
        private void BuildDunhuangDressing(GameObject glbInstance, Transform parent)
        {
            _dressingRoot = new GameObject("Dressing_DunhuangGrotto");
            _dressingRoot.transform.SetParent(parent, false);

            // Sun direction from dunhuang-grotto.js: direction(171.2, 32)
            Vector4 sunRh = DirectionRh(171.2f, 32f);
            for (int i = 0; i < 12; i++)
            {
                Vector3 rh = DunhuangLampsRh[i];
                _wickArray[i] = new Vector4(rh.x, rh.y, rh.z, 1.0f);
            }
            Shader.SetGlobalVectorArray(IdGlobalDunhuangWicks, _wickArray);

            Shader surfSh = Shader.Find("Lumina/DunhuangSurface");
            if (surfSh != null && glbInstance != null)
            {
                foreach (var r in glbInstance.GetComponentsInChildren<MeshRenderer>(true))
                {
                    var mats = r.sharedMaterials;
                    bool mod = false;
                    for (int m = 0; m < mats.Length; m++)
                    {
                        var src = mats[m];
                        if (src == null) continue;
                        string mn = src.name;
                        int mode = ResolveDunhuangMode(mn, r.gameObject.name, out bool doubleSided);
                        if (mode < 0) continue;

                        var tex = ReadGlbTexSet(src);
                        var dst = new Material(surfSh) { name = $"Dunhuang_{mn}" };
                        dst.SetFloat("_SurfaceMode", mode);
                        dst.SetFloat("_Cull", doubleSided ? (float)CullMode.Off : (float)CullMode.Back);
                        dst.SetVector("_Sun", sunRh);
                        BindCommonSurfaceTextures(dst, tex);
                        _ownedMaterials.Add(dst);
                        mats[m] = dst;
                        mod = true;
                    }
                    if (mod) r.sharedMaterials = mats;
                }
            }

            // 12 flickering oil-lamp flames + warm amber glow halos at exact offering lamp wicks
            Shader flameSh = Shader.Find("Lumina/StageGlow") ?? Shader.Find("Lumina/SimpleColor");
            Shader holoSh = Shader.Find("Lumina/HologramRing") ?? Shader.Find("Lumina/ParticleMote");
            if (flameSh != null)
            {
                _extraMatC = new Material(flameSh);
                _extraMatC.SetColor(IdGlowColor, new Color(2.10f, 1.02f, 0.36f, 1f));
                _extraMatC.SetFloat(IdUseVertexColor, 0f);
            }
            if (holoSh != null)
            {
                _hazeMat = new Material(holoSh);
                _hazeMat.SetColor(IdColor, new Color(1.0f, 0.50f, 0.14f, 1f));
                _hazeMat.SetFloat(IdMode, 3f);
                _hazeMat.SetFloat(IdAlpha, 0.36f);
            }

            var group = new GameObject("DunhuangOilFlames");
            group.transform.SetParent(_dressingRoot.transform, false);
            for (int i = 0; i < DunhuangLampsRh.Length; i++)
            {
                Vector3 rh = DunhuangLampsRh[i];
                Vector3 posUnity = new Vector3(rh.x, rh.y + 0.025f, -rh.z);

                var flame = GameObject.CreatePrimitive(PrimitiveType.Sphere);
                flame.name = $"OilFlame_{i}";
                Destroy(flame.GetComponent<Collider>());
                flame.transform.SetParent(group.transform, false);
                flame.transform.localPosition = posUnity;
                flame.transform.localScale = new Vector3(0.022f, 0.062f, 0.022f);
                if (_extraMatC != null) flame.GetComponent<Renderer>().sharedMaterial = _extraMatC;
                _oilFlames.Add(flame.transform);

                if (_hazeMat != null)
                {
                    var halo = GameObject.CreatePrimitive(PrimitiveType.Quad);
                    halo.name = $"OilHalo_{i}";
                    Destroy(halo.GetComponent<Collider>());
                    halo.transform.SetParent(group.transform, false);
                    halo.transform.localPosition = posUnity;
                    halo.transform.localScale = new Vector3(0.46f, 0.46f, 1f);
                    halo.GetComponent<Renderer>().sharedMaterial = _hazeMat;
                    _billboardHazes.Add(halo.transform);
                }
            }
            Debug.Log("[Lumina.Stage] Applied 1:1 Dunhuang Grotto (real GLB baseMap/bumpMap/dataMap/lightMap + 12 lamp pools).");
        }

        // ==================== 6. SNOWFIELD SUNRISE (1:1 REAL GLB TEXTURES + BAKED MOUNTAINS/CIRRUS/SKYLUT) ====================
        private void BuildSnowfieldDressing(GameObject glbInstance, Transform parent, byte[] glbBytes)
        {
            _dressingRoot = new GameObject("Dressing_SnowfieldSunrise");
            _dressingRoot.transform.SetParent(parent, false);

            var byMat = ExtractAllGlbTextures(glbInstance);
            byMat.TryGetValue("Deck", out var deckTex);
            byMat.TryGetValue("Snow", out var snowTex);
            byMat.TryGetValue("Basalt", out var basaltTex);
            byMat.TryGetValue("Glacier", out var glacierTex);

            // Settled sunrise altitude at age=4s from snow-bake.js: sunriseAltitude(4) = 4.1 deg, az = -10 deg
            Vector4 sunRh = DirectionRh(-10f, 4.1f);
            Vector4 skyLayer = new Vector4(4f, (4.1f - 2f) / (4.5f - 2f), 0f, 0f);

            Texture2D skylineTex = CreateSkylineTexture(glbBytes, fillSnowCrest: true);
            Texture2D skyLutTex = CreateSkyLutTexture(NaturalLightLut.GetSnowSkyLut(), 384);

            // GPU Bake 1: 3-ring snow-covered alpine mountains (exact snow-bake.js rock)
            RenderTexture mountainRt = null;
            Shader mtBakeSh = Shader.Find("Lumina/SnowBakeMountain");
            if (mtBakeSh != null && skylineTex != null)
            {
                var bakeMat = new Material(mtBakeSh);
                bakeMat.SetTexture("_Skyline", skylineTex);
                if (glacierTex.BaseMap != null) bakeMat.SetTexture("_Relief", glacierTex.BaseMap);
                if (basaltTex.BaseMap != null) bakeMat.SetTexture("_CragStone", basaltTex.BaseMap);
                bakeMat.SetVector("_TexSize", new Vector4(2048, 512, 0, 0));
                mountainRt = BakeRenderTexture(2048, 512, RenderTextureFormat.ARGB32, mipmaps: true, TextureWrapMode.Repeat, bakeMat);
                Destroy(bakeMat);
            }

            // GPU Bake 2: Morning cirrus cloud field (exact snow-bake.js cirrus)
            RenderTexture cirrusRt = null;
            Shader cirBakeSh = Shader.Find("Lumina/SnowBakeCirrus");
            if (cirBakeSh != null)
            {
                var bakeMat = new Material(cirBakeSh);
                cirrusRt = BakeRenderTexture(1024, 768, RenderTextureFormat.ARGB32, mipmaps: false, TextureWrapMode.Repeat, bakeMat);
                Destroy(bakeMat);
            }

            // Replace ALL 5 visible Snowfield surfaces with 1:1 snow-ice.js HLSL using REAL GLB textures
            Shader surfSh = Shader.Find("Lumina/SnowSurface");
            if (surfSh != null && glbInstance != null)
            {
                foreach (var r in glbInstance.GetComponentsInChildren<MeshRenderer>(true))
                {
                    string n = r.gameObject.name;
                    var mats = r.sharedMaterials;
                    bool isGlacier = string.Equals(n, "Seracs", StringComparison.OrdinalIgnoreCase);
                    bool mod = false;
                    for (int m = 0; m < mats.Length; m++)
                    {
                        var src = mats[m];
                        if (src == null) continue;
                        string mn = src.name;
                        if (mn.StartsWith("Glacier", StringComparison.OrdinalIgnoreCase))
                        {
                            isGlacier = true;
                            continue;
                        }
                        int mode = ResolveSnowMode(mn, n);
                        if (mode < 0) continue;

                        var tex = ReadGlbTexSet(src);
                        var dst = new Material(surfSh) { name = $"Snow_{mn}" };
                        dst.SetFloat("_SurfaceMode", mode);
                        dst.SetVector("_Sun", sunRh);
                        dst.SetVector("_SkyLayer", skyLayer);
                        BindCommonSurfaceTextures(dst, tex);
                        if (snowTex.DataMap != null) dst.SetTexture("_PowderMap", snowTex.DataMap);
                        if (snowTex.BumpMap != null) dst.SetTexture("_GrainMap", snowTex.BumpMap);
                        if (deckTex.DataMap != null) dst.SetTexture("_FissureMap", deckTex.DataMap);
                        if (deckTex.BumpMap != null) dst.SetTexture("_IceNormalMap", deckTex.BumpMap);
                        if (skylineTex != null) dst.SetTexture("_Skyline", skylineTex);
                        if (skyLutTex != null) dst.SetTexture("_SkyLUT", skyLutTex);
                        _ownedMaterials.Add(dst);
                        mats[m] = dst;
                        mod = true;
                    }
                    if (isGlacier)
                    {
                        r.gameObject.SetActive(false);
                        continue;
                    }
                    if (mod) r.sharedMaterials = mats;
                }
            }

            SpawnSkyDome("SnowfieldSkyDome", "Lumina/SnowSky");
            if (_customSkyMat != null)
            {
                _customSkyMat.SetVector("_Sun", sunRh);
                _customSkyMat.SetVector("_SkyLayer", skyLayer);
                if (mountainRt != null) _customSkyMat.SetTexture("_MountainMap", mountainRt);
                if (cirrusRt != null) _customSkyMat.SetTexture("_CirrusMap", cirrusRt);
                if (skyLutTex != null) _customSkyMat.SetTexture("_SkyLUT", skyLutTex);
            }
            Debug.Log("[Lumina.Stage] Applied 1:1 Snowfield Sunrise (real GLB fissure/iceNormal/powder/grain/basalt/relief + baked mountains & cirrus + skyLUT).");
        }

        // ==================== 7. STEPPE HORIZON (1:1 REAL GLB TEXTURES + BAKED YURTS/ALTAI/VOLUMETRIC CLOUDS) ====================
        private void BuildSteppeDressing(GameObject glbInstance, Transform parent, byte[] glbBytes)
        {
            _dressingRoot = new GameObject("Dressing_SteppeHorizon");
            _dressingRoot.transform.SetParent(parent, false);

            var byMat = ExtractAllGlbTextures(glbInstance);
            byMat.TryGetValue("Deck", out var deckTex);
            byMat.TryGetValue("Earth", out var earthTex);
            byMat.TryGetValue("Grass", out var grassTex);
            byMat.TryGetValue("BellMetal", out var bellTex);
            byMat.TryGetValue("Horse", out var horseTex);

            // Sun direction from steppe-horizon.js: direction(-35, 28)
            Vector4 sunRh = DirectionRh(-35f, 28f);

            Texture2D skylineTex = CreateSkylineTexture(glbBytes, fillSnowCrest: false);
            Texture2D skyLutTex = CreateSkyLutTexture(NaturalLightLut.GetSteppeSkyLut(), 64);
            Texture2D rootsTex = BuildSteppeRootShade(glbInstance, new Vector3(sunRh.x, sunRh.y, sunRh.z));

            // GPU Bake 1: Cylindrical skyline panorama with Altai mountains, 3 hill rings & 3 Mongolian yurts (gers!)
            RenderTexture horizonRt = null;
            Shader horBakeSh = Shader.Find("Lumina/SteppeBakeHorizon");
            if (horBakeSh != null && skylineTex != null)
            {
                var bakeMat = new Material(horBakeSh);
                bakeMat.SetVector("_Sun", sunRh);
                bakeMat.SetVector("_TexSize", new Vector4(2048, 384, 0, 0));
                bakeMat.SetTexture("_Skyline", skylineTex);
                if (bellTex.BaseMap != null) bakeMat.SetTexture("_Altai", bellTex.BaseMap);
                if (grassTex.BaseMap != null) bakeMat.SetTexture("_Aerial", grassTex.BaseMap);
                horizonRt = BakeRenderTexture(2048, 384, RenderTextureFormat.ARGB32, mipmaps: true, TextureWrapMode.Repeat, bakeMat);
                Destroy(bakeMat);
            }

            // GPU Bake 2: 42-step volumetric cumulus cloud dome steered by GLB cumulus texture
            RenderTexture cloudRt = null;
            Shader cldBakeSh = Shader.Find("Lumina/SteppeBakeClouds");
            if (cldBakeSh != null)
            {
                Texture3D vapour3d = BuildVapour3D();
                var bakeMat = new Material(cldBakeSh);
                bakeMat.SetVector("_Sun", sunRh);
                bakeMat.SetTexture("_Vapour", vapour3d);
                if (horseTex.DataMap != null) bakeMat.SetTexture("_Cumulus", horseTex.DataMap);
                cloudRt = BakeRenderTexture(2048, 576, RenderTextureFormat.ARGB32, mipmaps: false, TextureWrapMode.Repeat, bakeMat);
                Destroy(bakeMat);
                Destroy(vapour3d);
            }

            // Replace ALL 8 Steppe surfaces with 1:1 steppe-grass.js HLSL using REAL GLB textures
            Shader surfSh = Shader.Find("Lumina/SteppeSurface");
            if (surfSh != null && glbInstance != null)
            {
                foreach (var r in glbInstance.GetComponentsInChildren<MeshRenderer>(true))
                {
                    var mats = r.sharedMaterials;
                    bool mod = false;
                    for (int m = 0; m < mats.Length; m++)
                    {
                        var src = mats[m];
                        if (src == null) continue;
                        string mn = src.name;
                        int mode = ResolveSteppeMode(mn, r.gameObject.name, out bool doubleSided);
                        if (mode < 0) continue;

                        var tex = ReadGlbTexSet(src);
                        var dst = new Material(surfSh) { name = $"Steppe_{mn}" };
                        dst.SetFloat("_SurfaceMode", mode);
                        dst.SetFloat("_Cull", doubleSided ? (float)CullMode.Off : (float)CullMode.Back);
                        dst.SetVector("_Sun", sunRh);
                        BindCommonSurfaceTextures(dst, tex);
                        if (deckTex.BaseMap != null) dst.SetTexture("_ClayMap", deckTex.BaseMap);
                        if (deckTex.BumpMap != null) dst.SetTexture("_ClayNMap", deckTex.BumpMap);
                        if (earthTex.BaseMap != null) dst.SetTexture("_PrairieMap", earthTex.BaseMap);
                        if (earthTex.BumpMap != null) dst.SetTexture("_PrairieNMap", earthTex.BumpMap);
                        if (grassTex.BaseMap != null) dst.SetTexture("_AerialMap", grassTex.BaseMap);
                        if (horseTex.DataMap != null) dst.SetTexture("_CumulusMap", horseTex.DataMap);
                        if (rootsTex != null) dst.SetTexture("_RootsMap", rootsTex);
                        _ownedMaterials.Add(dst);
                        mats[m] = dst;
                        mod = true;
                    }
                    if (mod) r.sharedMaterials = mats;
                }
            }

            SpawnSkyDome("SteppeSkyDome", "Lumina/SteppeSky");
            if (_customSkyMat != null)
            {
                _customSkyMat.SetVector("_Sun", sunRh);
                if (horizonRt != null) _customSkyMat.SetTexture("_HorizonMap", horizonRt);
                if (cloudRt != null) _customSkyMat.SetTexture("_CloudMap", cloudRt);
                if (skyLutTex != null) _customSkyMat.SetTexture("_SkyLUT", skyLutTex);
            }
            Debug.Log("[Lumina.Stage] Applied 1:1 Steppe Horizon (real GLB clay/prairie/aerial/altai/cumulus/stone/cotton/wheel + baked yurts & volumetric clouds).");
        }

        // ==================== 8. NEON ARENA ====================
        private void BuildNeonArenaDressing(GameObject arenaRoot, Transform parent)
        {
            _dressingRoot = new GameObject("Dressing_NeonArena");
            _dressingRoot.transform.SetParent(parent, false);

            Shader deckSh = Shader.Find("Lumina/NeonDeck");
            Shader glowSh = Shader.Find("Lumina/StageGlow");
            if (deckSh != null) _deckMat = new Material(deckSh);
            if (glowSh != null)
            {
                _glowMat = new Material(glowSh);
                _glowMat.SetColor(IdGlowColor, new Color(1.55f, 0.45f, 1.05f, 1f));
                _glowMat.SetFloat(IdUseVertexColor, 0f);
            }
            if (arenaRoot != null && _deckMat != null)
            {
                foreach (var r in arenaRoot.GetComponentsInChildren<MeshRenderer>(true))
                {
                    if (r.gameObject.name == "ArenaDanceFloor") r.sharedMaterial = _deckMat;
                    else if (r.gameObject.name.StartsWith("NeonStepRim") && _glowMat != null) r.sharedMaterial = _glowMat;
                }
            }
            SpawnSkyDome("NeonArenaSkyDome", "Lumina/NeonSky");
        }

        // ==================== HELPERS ====================
        private static Vector4 DirectionRh(float azimuthDeg, float altitudeDeg)
        {
            float a = azimuthDeg * Mathf.Deg2Rad;
            float e = altitudeDeg * Mathf.Deg2Rad;
            return new Vector4(Mathf.Sin(a) * Mathf.Cos(e), Mathf.Sin(e), -Mathf.Cos(a) * Mathf.Cos(e), 0f);
        }

        private static Dictionary<string, GlbTexSet> ExtractAllGlbTextures(GameObject glb)
        {
            var map = new Dictionary<string, GlbTexSet>(StringComparer.OrdinalIgnoreCase);
            if (glb == null) return map;
            foreach (var r in glb.GetComponentsInChildren<MeshRenderer>(true))
            {
                var mats = r.sharedMaterials;
                for (int i = 0; i < mats.Length; i++)
                {
                    if (mats[i] == null) continue;
                    string key = mats[i].name;
                    int sp = key.IndexOf(' ');
                    if (sp > 0) key = key.Substring(0, sp);
                    if (!map.ContainsKey(key)) map[key] = ReadGlbTexSet(mats[i]);
                }
            }
            return map;
        }

        private static GlbTexSet ReadGlbTexSet(Material m)
        {
            return new GlbTexSet
            {
                BaseMap = m.HasProperty(IdGltfBase) ? m.GetTexture(IdGltfBase) : null,
                BumpMap = m.HasProperty(IdGltfNorm) ? m.GetTexture(IdGltfNorm) : null,
                DataMap = m.HasProperty(IdGltfData) ? m.GetTexture(IdGltfData) : null,
                LightMap = m.HasProperty(IdGltfOcc) ? m.GetTexture(IdGltfOcc) : null
            };
        }

        private static void BindCommonSurfaceTextures(Material dst, GlbTexSet t)
        {
            if (t.BaseMap != null) dst.SetTexture("_BaseMap", t.BaseMap);
            if (t.BumpMap != null) dst.SetTexture("_BumpMap", t.BumpMap);
            if (t.DataMap != null) dst.SetTexture("_DataMap", t.DataMap);
            if (t.LightMap != null) dst.SetTexture("_LightMap", t.LightMap);
        }

        private Texture2D CreateSkylineTexture(byte[] glbBytes, bool fillSnowCrest)
        {
            ushort[] rings = GlbExtrasReader.ExtractSkylineRings(glbBytes);
            if (rings == null) return null;
            if (fillSnowCrest) NaturalLightLut.FillSnowfieldCrest(rings);

            var raw = new byte[rings.Length * 2];
            Buffer.BlockCopy(rings, 0, raw, 0, raw.Length);
            var tex = new Texture2D(2048, 4, TextureFormat.RHalf, false, true)
            {
                name = "GlbSkylineRings",
                wrapModeU = TextureWrapMode.Repeat,
                wrapModeV = TextureWrapMode.Clamp,
                filterMode = FilterMode.Bilinear
            };
            tex.LoadRawTextureData(raw);
            tex.Apply(false, true);
            _ownedTextures.Add(tex);
            return tex;
        }

        private Texture2D CreateSkyLutTexture(float[] lutFloats, int height)
        {
            if (lutFloats == null || lutFloats.Length != 128 * height * 4) return null;
            var halfBytes = new byte[lutFloats.Length * 2];
            for (int i = 0; i < lutFloats.Length; i++)
            {
                ushort h = NaturalLightLut.FloatToHalf(lutFloats[i]);
                halfBytes[i * 2 + 0] = (byte)(h & 0xFF);
                halfBytes[i * 2 + 1] = (byte)(h >> 8);
            }
            var tex = new Texture2D(128, height, TextureFormat.RGBAHalf, false, true)
            {
                name = $"SkyLUT_{height}",
                wrapMode = TextureWrapMode.Clamp,
                filterMode = FilterMode.Bilinear
            };
            tex.LoadRawTextureData(halfBytes);
            tex.Apply(false, true);
            _ownedTextures.Add(tex);
            return tex;
        }

        private RenderTexture BakeRenderTexture(int w, int h, RenderTextureFormat fmt, bool mipmaps, TextureWrapMode wrapU, Material bakeMat)
        {
            var rt = new RenderTexture(w, h, 0, fmt, RenderTextureReadWrite.Linear)
            {
                useMipMap = mipmaps,
                autoGenerateMips = mipmaps,
                wrapModeU = wrapU,
                wrapModeV = TextureWrapMode.Clamp,
                filterMode = mipmaps ? FilterMode.Trilinear : FilterMode.Bilinear,
                anisoLevel = mipmaps ? 4 : 1
            };
            rt.Create();
            Graphics.Blit(null, rt, bakeMat);
            _ownedRTs.Add(rt);
            return rt;
        }

        private static Texture3D BuildVapour3D()
        {
            const int N = 64;
            var data = new byte[N * N * N];
            uint seed = 9361u;
            for (int i = 0; i < data.Length; i++)
            {
                seed = unchecked(seed * 1664525u + 1013904223u);
                data[i] = (byte)(seed >> 24);
            }
            var tex = new Texture3D(N, N, N, TextureFormat.R8, false)
            {
                wrapMode = TextureWrapMode.Repeat,
                filterMode = FilterMode.Bilinear
            };
            tex.SetPixelData(data, 0);
            tex.Apply(false, true);
            return tex;
        }

        private Texture2D BuildSteppeRootShade(GameObject glb, Vector3 sunRh)
        {
            const int size = 512;
            const float scale = size / 18f;
            var data = new byte[size * size];

            if (glb != null)
            {
                MeshFilter grassMf = null;
                foreach (var mf in glb.GetComponentsInChildren<MeshFilter>(true))
                {
                    if (string.Equals(mf.gameObject.name, "Feather grass", StringComparison.OrdinalIgnoreCase))
                    { grassMf = mf; break; }
                }
                if (grassMf != null && grassMf.sharedMesh != null && grassMf.sharedMesh.isReadable)
                {
                    var mesh = grassMf.sharedMesh;
                    var verts = mesh.vertices;
                    var uvs = mesh.uv;
                    float len = Mathf.Sqrt(sunRh.x * sunRh.x + sunRh.z * sunRh.z);
                    float dx = -sunRh.x / Mathf.Max(1e-5f, len);
                    float dz = -sunRh.z / Mathf.Max(1e-5f, len);
                    var xform = grassMf.transform;

                    for (int i = 0; i < verts.Length; i++)
                    {
                        // glTFast flips mesh V: original glTF uv.y <= 0.01 corresponds to 1 - uvs[i].y <= 0.01
                        if (uvs != null && i < uvs.Length && (1f - uvs[i].y) > 0.01f) continue;
                        Vector3 ws = xform.TransformPoint(verts[i]);
                        float px = ws.x, pz = -ws.z; // Web RH
                        float x = (px + 0.064f * dx) * scale + (size - 1) * 0.5f;
                        float z = (pz + 0.064f * dz) * scale + (size - 1) * 0.5f;
                        int v0 = Mathf.Max(0, Mathf.CeilToInt(z - 6f));
                        int v1 = Mathf.Min(size - 1, Mathf.FloorToInt(z + 6f));
                        int u0 = Mathf.Max(0, Mathf.CeilToInt(x - 6f));
                        int u1 = Mathf.Min(size - 1, Mathf.FloorToInt(x + 6f));
                        for (int v = v0; v <= v1; v++)
                        {
                            for (int u = u0; u <= u1; u++)
                            {
                                float a = ((u - x) * dx + (v - z) * dz) / 6f;
                                float b = ((v - z) * dx - (u - x) * dz) / 2.4f;
                                float w = Mathf.Max(0f, 1f - a * a - b * b);
                                int idx = v * size + u;
                                int val = data[idx] + Mathf.RoundToInt(54f * w * w);
                                data[idx] = (byte)(val > 255 ? 255 : val);
                            }
                        }
                    }
                }
            }

            var tex = new Texture2D(size, size, TextureFormat.R8, true, true)
            {
                name = "SteppeRootShade",
                wrapMode = TextureWrapMode.Clamp,
                filterMode = FilterMode.Trilinear
            };
            tex.SetPixelData(data, 0);
            tex.Apply(true, true);
            _ownedTextures.Add(tex);
            return tex;
        }

        private static int ResolveSteppeMode(string matName, string nodeName, out bool doubleSided)
        {
            doubleSided = false;
            if (matName.StartsWith("Deck", StringComparison.OrdinalIgnoreCase) || string.Equals(nodeName, "Deck", StringComparison.OrdinalIgnoreCase)) return 0;
            if (matName.StartsWith("Earth", StringComparison.OrdinalIgnoreCase) || string.Equals(nodeName, "Steppe", StringComparison.OrdinalIgnoreCase)) return 1;
            if (matName.StartsWith("Grass", StringComparison.OrdinalIgnoreCase) || string.Equals(nodeName, "Feather grass", StringComparison.OrdinalIgnoreCase)) { doubleSided = true; return 2; }
            if (matName.StartsWith("Stone", StringComparison.OrdinalIgnoreCase) || string.Equals(nodeName, "Ovoo", StringComparison.OrdinalIgnoreCase)) return 3;
            if (matName.StartsWith("Timber", StringComparison.OrdinalIgnoreCase) || string.Equals(nodeName, "Larch", StringComparison.OrdinalIgnoreCase)) return 4;
            if (matName.StartsWith("Cotton", StringComparison.OrdinalIgnoreCase) || string.Equals(nodeName, "Wind prayers", StringComparison.OrdinalIgnoreCase)) { doubleSided = true; return 5; }
            if (matName.StartsWith("BellMetal", StringComparison.OrdinalIgnoreCase) || matName.StartsWith("Horse", StringComparison.OrdinalIgnoreCase)
                || string.Equals(nodeName, "PrayerWheel", StringComparison.OrdinalIgnoreCase) || string.Equals(nodeName, "WindHorse", StringComparison.OrdinalIgnoreCase)) return 6;
            return -1;
        }

        private static int ResolveSnowMode(string matName, string nodeName)
        {
            if (matName.StartsWith("Deck", StringComparison.OrdinalIgnoreCase) || string.Equals(nodeName, "Deck", StringComparison.OrdinalIgnoreCase)) return 0;
            if (matName.StartsWith("Snow", StringComparison.OrdinalIgnoreCase) || string.Equals(nodeName, "Drifts", StringComparison.OrdinalIgnoreCase)) return 1;
            if (matName.StartsWith("Basalt", StringComparison.OrdinalIgnoreCase) || string.Equals(nodeName, "Jointed basalt", StringComparison.OrdinalIgnoreCase) || string.Equals(nodeName, "Sentinel", StringComparison.OrdinalIgnoreCase)) return 2;
            if (matName.StartsWith("Chime", StringComparison.OrdinalIgnoreCase) || string.Equals(nodeName, "IceChimes", StringComparison.OrdinalIgnoreCase)) return 3;
            if (matName.StartsWith("Crystal", StringComparison.OrdinalIgnoreCase) || string.Equals(nodeName, "ChimePrisms", StringComparison.OrdinalIgnoreCase)) return 4;
            return -1;
        }

        private static int ResolveDunhuangMode(string matName, string nodeName, out bool doubleSided)
        {
            doubleSided = false;
            if (matName.StartsWith("Deck", StringComparison.OrdinalIgnoreCase) || matName.StartsWith("Pavement", StringComparison.OrdinalIgnoreCase)) return 0;
            if (matName.StartsWith("Fresco", StringComparison.OrdinalIgnoreCase) || string.Equals(nodeName, "Pipa and attendants", StringComparison.OrdinalIgnoreCase)) return 1;
            if (matName.StartsWith("Niche", StringComparison.OrdinalIgnoreCase) || string.Equals(nodeName, "Sanctuary", StringComparison.OrdinalIgnoreCase)) return 2;
            if (matName.StartsWith("Roof", StringComparison.OrdinalIgnoreCase) || string.Equals(nodeName, "Painted vault", StringComparison.OrdinalIgnoreCase)) { doubleSided = true; return 3; }
            if (matName.StartsWith("Petals", StringComparison.OrdinalIgnoreCase) || matName.StartsWith("Dust", StringComparison.OrdinalIgnoreCase) || matName.StartsWith("Cliff", StringComparison.OrdinalIgnoreCase)) return 4;
            if (matName.StartsWith("Gilt", StringComparison.OrdinalIgnoreCase)) return 5;
            if (matName.StartsWith("Bronze", StringComparison.OrdinalIgnoreCase)) return 6;
            if (matName.StartsWith("Coffers", StringComparison.OrdinalIgnoreCase)) return 7;
            if (matName.StartsWith("Relief", StringComparison.OrdinalIgnoreCase)) return 8;
            if (matName.StartsWith("Silk", StringComparison.OrdinalIgnoreCase)) { doubleSided = true; return 9; }
            return -1;
        }

        private void BuildPavilionLanterns(Transform parent)
        {
            Shader glowSh = Shader.Find("Lumina/StageGlow") ?? Shader.Find("Lumina/SimpleColor");
            Shader simpleSh = Shader.Find("Lumina/SimpleColor") ?? Shader.Find("Sprites/Default");
            Shader holoSh = Shader.Find("Lumina/HologramRing") ?? Shader.Find("Lumina/ParticleMote");
            if (glowSh == null || simpleSh == null) return;

            _extraMatB = new Material(glowSh);
            _extraMatB.SetColor(IdGlowColor, new Color(1.45f, 0.68f, 0.20f, 1f));
            _extraMatB.SetFloat(IdUseVertexColor, 0f);

            _extraMatC = new Material(simpleSh) { color = new Color(0.22f, 0.14f, 0.08f, 1f) };
            _extraMatC.SetFloat("_Lit", 0.8f);

            if (holoSh != null)
            {
                _hazeMat = new Material(holoSh);
                _hazeMat.SetColor(IdColor, new Color(1.0f, 0.42f, 0.09f, 1f));
                _hazeMat.SetFloat(IdMode, 3f);
                _hazeMat.SetFloat(IdAlpha, 0.34f);
            }

            Mesh silkMesh = BuildHexLanternBodyMesh();
            Mesh capMesh = BuildHexLanternCapsMesh();
            _ownedMeshes.Add(silkMesh);
            _ownedMeshes.Add(capMesh);

            var group = new GameObject("PavilionSilkLanterns");
            group.transform.SetParent(parent, false);

            int idx = 0;
            for (int s = 0; s < PavilionLampSeedsRh.Length; s++)
            {
                Vector3 rh = PavilionLampSeedsRh[s];
                for (int side = -1; side <= 1; side += 2)
                {
                    Vector3 posUnity = new Vector3(side * rh.x, rh.y, -rh.z);
                    var pivot = new GameObject($"SilkLantern_{idx}");
                    pivot.transform.SetParent(group.transform, false);
                    pivot.transform.localPosition = posUnity;

                    var shade = new GameObject("SilkShade");
                    shade.transform.SetParent(pivot.transform, false);
                    shade.AddComponent<MeshFilter>().sharedMesh = silkMesh;
                    shade.AddComponent<MeshRenderer>().sharedMaterial = _extraMatB;

                    var caps = new GameObject("BrassCaps");
                    caps.transform.SetParent(pivot.transform, false);
                    caps.AddComponent<MeshFilter>().sharedMesh = capMesh;
                    caps.AddComponent<MeshRenderer>().sharedMaterial = _extraMatC;

                    if (_hazeMat != null)
                    {
                        var haze = GameObject.CreatePrimitive(PrimitiveType.Quad);
                        haze.name = "AmberHaze";
                        Destroy(haze.GetComponent<Collider>());
                        haze.transform.SetParent(pivot.transform, false);
                        haze.transform.localPosition = Vector3.zero;
                        haze.transform.localScale = new Vector3(1.15f, 1.22f, 1f);
                        haze.GetComponent<Renderer>().sharedMaterial = _hazeMat;
                        _billboardHazes.Add(haze.transform);
                    }

                    _lanternPivots.Add((pivot.transform, posUnity, idx));
                    idx++;
                }
            }
        }

        private static void ApplyGlbMaterialOverrides(GameObject glb, Material deckMat, Material glowMat, string deckNodeName, string[] glowNodeNames)
        {
            if (glb == null) return;
            var renderers = glb.GetComponentsInChildren<MeshRenderer>(includeInactive: true);
            for (int i = 0; i < renderers.Length; i++)
            {
                var r = renderers[i];
                string n = r.gameObject.name;
                var mats = r.sharedMaterials;
                bool modified = false;
                for (int m = 0; m < mats.Length; m++)
                {
                    string mn = mats[m] != null ? mats[m].name : "";
                    if (deckMat != null && (mn.StartsWith("Deck", StringComparison.OrdinalIgnoreCase) || string.Equals(n, deckNodeName, StringComparison.OrdinalIgnoreCase)))
                    { mats[m] = deckMat; modified = true; }
                    else if (glowMat != null && (mn.StartsWith("Glow", StringComparison.OrdinalIgnoreCase) || MatchesAny(n, glowNodeNames)))
                    { mats[m] = glowMat; modified = true; }
                }
                if (modified) r.sharedMaterials = mats;
            }
        }

        private static bool MatchesAny(string name, string[] candidates)
        {
            if (candidates == null) return false;
            for (int i = 0; i < candidates.Length; i++)
                if (string.Equals(name, candidates[i], StringComparison.OrdinalIgnoreCase)) return true;
            return false;
        }

        private static Mesh BuildDiscMesh(float radius, int segments)
        {
            var verts = new Vector3[segments + 2];
            var norms = new Vector3[segments + 2];
            var tris = new int[segments * 3];
            verts[0] = Vector3.zero;
            norms[0] = Vector3.up;
            for (int i = 0; i <= segments; i++)
            {
                float a = (i / (float)segments) * Mathf.PI * 2f;
                verts[i + 1] = new Vector3(Mathf.Cos(a) * radius, 0f, Mathf.Sin(a) * radius);
                norms[i + 1] = Vector3.up;
                if (i < segments)
                {
                    tris[i * 3 + 0] = 0;
                    tris[i * 3 + 1] = i + 2;
                    tris[i * 3 + 2] = i + 1;
                }
            }
            var mesh = new Mesh { name = "PavilionWaterDisc" };
            mesh.vertices = verts;
            mesh.normals = norms;
            mesh.triangles = tris;
            mesh.RecalculateBounds();
            return mesh;
        }

        private static Mesh BuildConcaveWellMesh(float radius, int segments)
        {
            const int rings = 4;
            var verts = new List<Vector3>((rings + 1) * (segments + 1));
            var tris = new List<int>(rings * segments * 6);
            for (int r = 0; r <= rings; r++)
            {
                float frac = r / (float)rings;
                float rad = frac * radius;
                float zBack = 0.13f + 0.82f * (1f - frac * frac);
                for (int s = 0; s <= segments; s++)
                {
                    float a = (s / (float)segments) * Mathf.PI * 2f;
                    verts.Add(new Vector3(Mathf.Cos(a) * rad, Mathf.Sin(a) * rad, zBack));
                }
            }
            int stride = segments + 1;
            for (int r = 0; r < rings; r++)
            {
                for (int s = 0; s < segments; s++)
                {
                    int i0 = r * stride + s;
                    int i1 = (r + 1) * stride + s;
                    tris.Add(i0); tris.Add(i0 + 1); tris.Add(i1);
                    tris.Add(i0 + 1); tris.Add(i1 + 1); tris.Add(i1);
                }
            }
            var mesh = new Mesh { name = "NovaWellMesh" };
            mesh.SetVertices(verts);
            mesh.SetTriangles(tris, 0);
            mesh.RecalculateNormals();
            mesh.RecalculateBounds();
            return mesh;
        }

        private static Mesh BuildHexLanternBodyMesh()
        {
            return BuildLanternLathe(new Vector2[] {
                new(0.075f, -0.155f), new(0.115f, -0.095f), new(0.130f, 0.000f),
                new(0.118f,  0.095f), new(0.082f,  0.155f)
            }, 6);
        }

        private static Mesh BuildHexLanternCapsMesh()
        {
            return BuildLanternLathe(new Vector2[] {
                new(0.001f, -0.220f), new(0.022f, -0.185f), new(0.095f, -0.160f), new(0.075f, -0.155f),
                new(0.082f,  0.155f), new(0.145f,  0.175f), new(0.065f,  0.220f), new(0.001f,  0.245f)
            }, 6);
        }

        private static Mesh BuildLanternLathe(Vector2[] profile, int segs)
        {
            int rows = profile.Length;
            var verts = new List<Vector3>((segs + 1) * rows);
            var tris = new List<int>(segs * (rows - 1) * 6);
            for (int s = 0; s <= segs; s++)
            {
                float a = (s / (float)segs) * Mathf.PI * 2f;
                float sn = Mathf.Sin(a), cs = Mathf.Cos(a);
                for (int r = 0; r < rows; r++)
                    verts.Add(new Vector3(profile[r].x * sn, profile[r].y, profile[r].x * cs));
            }
            for (int s = 0; s < segs; s++)
            {
                for (int r = 0; r < rows - 1; r++)
                {
                    if (rows == 8 && r == 3) continue;
                    int i0 = s * rows + r;
                    int i1 = (s + 1) * rows + r;
                    tris.Add(i0); tris.Add(i1); tris.Add(i0 + 1);
                    tris.Add(i0 + 1); tris.Add(i1); tris.Add(i1 + 1);
                }
            }
            var mesh = new Mesh { name = "SilkLanternLathe" };
            mesh.SetVertices(verts);
            mesh.SetTriangles(tris, 0);
            mesh.RecalculateNormals();
            mesh.RecalculateBounds();
            return mesh;
        }

        private static void DestroyMat(ref Material m)
        {
            if (m != null) { Destroy(m); m = null; }
        }
    }
}

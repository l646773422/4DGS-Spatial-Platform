using System;
using System.Collections.Generic;
using UnityEngine;

namespace Lumina.Stages
{
    /// <summary>
    /// Applies Web Premiere per-stage material overrides (Deck / Glow / Video / Coat) and procedural dressing
    /// across ALL LUMINA stages:
    /// - celestial-pavilion: Honed celadon-gold Deck, Moon+Mountains Sky, Opaque Moonlit Water Lake, 18 Silk Lanterns.
    /// - abyssal-aurora: 12-sector brass star-chart volcanic glass Deck, Aurora Curtains + Slender Altar Beam Sky.
    /// - prism-nova: Reflective brushed lacquer Deck, LED Silk Filament Wall, Concave Cosmic NovaWell, Indigo Sky.
    /// - cyber-observatory: Crystal Planisphere + Brass Chapter Ring Deck, Sunlit Crescent Planet + Milky Way Sky.
    /// - dunhuang-grotto: Sunlit Sandstone + Mandala Deck, Candlelit Mural Coat, 12 Flickering Oil-Lamp Flames.
    /// - snowfield-sunrise: Clear Cracked Glacier Pond Deck, Pastel Sunrise + 22-deg Halo + Alpine Mountains Sky.
    /// - steppe-horizon: Sun-Dappled Steppe Earth Clearing Deck, Cerulean Cumulus Cloud Sky.
    /// - neon-arena: 3-Tier Glossy Neon Magenta Circular Dais + 360-deg Diamond Laser-Grid Arena Sky.
    /// </summary>
    public sealed class StageDressingController : MonoBehaviour
    {
        public bool HasCustomSkyDome => _customSkyDome != null && _customSkyDome.activeSelf;

        private GameObject _dressingRoot;
        private GameObject _customSkyDome;
        private Material _customSkyMat;
        private Material _deckMat;
        private Material _glowMat;
        private Material _extraMatA; // Water / PrismWall
        private Material _extraMatB; // PrismWell / LanternSilk
        private Material _extraMatC; // LanternBrass / OilFlame
        private Material _hazeMat;
        private readonly List<Material> _ownedMaterials = new List<Material>();
        private readonly List<Mesh> _ownedMeshes = new List<Mesh>();
        private readonly List<(Transform pivot, Vector3 basePos, int idx)> _lanternPivots = new List<(Transform, Vector3, int)>();
        private readonly List<Transform> _billboardHazes = new List<Transform>();
        private readonly List<Transform> _oilFlames = new List<Transform>();
        private readonly List<(Transform ring, float speed, Vector3 axis)> _observatoryRings = new List<(Transform, float, Vector3)>();
        private string _stageId;

        private static readonly int IdGain = Shader.PropertyToID("_Gain");
        private static readonly int IdClock = Shader.PropertyToID("_Clock");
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

        // Exact 12 offering lamp wicks from dunhuang-grotto/premiere/stage.glb scene.extras.lamps (RH)
        private static readonly Vector3[] DunhuangLampsRh =
        {
            new(-2.446f, 0.640f,  0.148f), new(2.446f, 0.640f,  0.148f),
            new(-3.514f, 0.910f,  3.640f), new(3.514f, 0.910f,  3.640f),
            new(-3.475f, 0.860f,  1.725f), new(3.475f, 0.860f,  1.725f),
            new(-3.482f, 0.930f, -0.936f), new(3.482f, 0.930f, -0.936f),
            new(-3.465f, 0.813f, -3.085f), new(3.465f, 0.813f, -3.085f),
            new(-2.964f, 1.010f, -5.029f), new(2.964f, 1.010f, -5.029f)
        };

        private void OnDestroy()
        {
            Clear();
        }

        public void Clear()
        {
            _stageId = null;
            _lanternPivots.Clear();
            _billboardHazes.Clear();
            _oilFlames.Clear();
            _observatoryRings.Clear();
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
            Shader.SetGlobalFloat(IdGlobalStageStyle, 0f);
        }

        public void SetVisible(bool visible)
        {
            if (_dressingRoot != null) _dressingRoot.SetActive(visible);
        }

        public void DressStage(string stageId, GameObject glbInstance, Transform stageRoot)
        {
            Clear();
            _stageId = stageId;
            Transform parent = stageRoot != null ? stageRoot : transform;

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
                    Shader.SetGlobalFloat(IdGlobalStageStyle, 4f);
                    BuildDunhuangDressing(glbInstance, parent);
                    break;
                case "snowfield-sunrise":
                    Shader.SetGlobalFloat(IdGlobalStageStyle, 5f);
                    BuildSnowfieldDressing(glbInstance, parent);
                    break;
                case "steppe-horizon":
                    Shader.SetGlobalFloat(IdGlobalStageStyle, 6f);
                    BuildSteppeDressing(glbInstance, parent);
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

            void UpdateMat(Material m)
            {
                if (m == null) return;
                m.SetFloat(IdGain, g);
                m.SetFloat(IdClock, t);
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
                fl.localScale = new Vector3(0.024f, 0.068f * flick, 0.024f);
            }
            for (int i = 0; i < _observatoryRings.Count; i++)
            {
                var (ring, speed, axis) = _observatoryRings[i];
                if (ring != null) ring.localRotation = Quaternion.AngleAxis(t * speed, axis);
            }
            if (Camera.main != null)
            {
                Quaternion camRot = Camera.main.transform.rotation;
                for (int i = 0; i < _billboardHazes.Count; i++)
                {
                    if (_billboardHazes[i] != null) _billboardHazes[i].rotation = camRot;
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
            Debug.Log("[Lumina.Stage] Applied Celestial Pavilion dressing (Deck, Moon/Mountains Sky, Water, 18 Silk Lanterns).");
        }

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
                {
                    if (r.gameObject.name == "WhaleSpine" || r.gameObject.name == "WhaleVeins")
                        r.gameObject.SetActive(false);
                }
            }
            SpawnSkyDome("AbyssAuroraSkyDome", "Lumina/AbyssSky");
            Debug.Log("[Lumina.Stage] Applied Abyssal Aurora dressing (Star-Chart Deck, Aurora+Beam Sky, Glow Runes).");
        }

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
                        {
                            mats[m] = _deckMat; mod = true;
                        }
                        else if (_extraMatA != null && (mn.StartsWith("Video", StringComparison.OrdinalIgnoreCase) || n == "Ribbon"))
                        {
                            mats[m] = _extraMatA; mod = true;
                        }
                        else if (_glowMat != null && (mn.StartsWith("Glow", StringComparison.OrdinalIgnoreCase)
                                 || n == "Racetrack" || n == "Aisle" || n == "Meters" || n == "Edge"
                                 || n == "Orbit" || n == "Optics" || n == "Balcony" || n == "CrownPrisms"))
                        {
                            mats[m] = _glowMat; mod = true;
                        }
                    }
                    if (mod) r.sharedMaterials = mats;
                    if (n == "Iris") r.gameObject.SetActive(false);
                }
            }

            // Spawn concave cosmic optical portal well inside the central mechanical ring (Web z=-9.13 -> Unity z=+9.13)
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
            Debug.Log("[Lumina.Stage] Applied Prism Nova dressing (Mirror Deck, LED Ribbon Wall, Cosmic NovaWell, Indigo Sky).");
        }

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
            Debug.Log("[Lumina.Stage] Applied Cyber Observatory dressing (Planisphere Deck, Crescent Planet + Milky Way Sky).");
        }

        private void BuildDunhuangDressing(GameObject glbInstance, Transform parent)
        {
            _dressingRoot = new GameObject("Dressing_DunhuangGrotto");
            _dressingRoot.transform.SetParent(parent, false);

            Shader deckSh = Shader.Find("Lumina/DunhuangDeck");
            Shader nicheSh = Shader.Find("Lumina/DunhuangNiche");
            Shader roofSh = Shader.Find("Lumina/DunhuangRoof");
            if (deckSh != null) _deckMat = new Material(deckSh);
            if (nicheSh != null) _extraMatA = new Material(nicheSh);
            if (roofSh != null) _extraMatB = new Material(roofSh);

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
                        if (_deckMat != null && (mn.StartsWith("Deck", StringComparison.OrdinalIgnoreCase)
                                 || mn.StartsWith("Pavement", StringComparison.OrdinalIgnoreCase)
                                 || string.Equals(n, "Deck", StringComparison.OrdinalIgnoreCase)
                                 || string.Equals(n, "Pavement", StringComparison.OrdinalIgnoreCase)))
                        {
                            mats[m] = _deckMat; mod = true;
                        }
                        else if (_extraMatA != null && (mn.StartsWith("Niche", StringComparison.OrdinalIgnoreCase)
                                 || string.Equals(n, "Sanctuary", StringComparison.OrdinalIgnoreCase)))
                        {
                            mats[m] = _extraMatA; mod = true;
                        }
                        else if (_extraMatB != null && (mn.StartsWith("Roof", StringComparison.OrdinalIgnoreCase)
                                 || string.Equals(n, "Painted vault", StringComparison.OrdinalIgnoreCase)))
                        {
                            mats[m] = _extraMatB; mod = true;
                        }
                        else if (mats[m] != null && (mn.StartsWith("Fresco", StringComparison.OrdinalIgnoreCase)
                                 || string.Equals(n, "Pipa and attendants", StringComparison.OrdinalIgnoreCase)))
                        {
                            // KTX2 BasisU decodes bottom-up while glTF wall fresco UV is top-down: flip V so mural musicians stand upright
                            var flipped = new Material(mats[m]);
                            flipped.SetTextureScale("_BaseColorTex", new Vector2(1f, -1f));
                            flipped.SetTextureOffset("_BaseColorTex", new Vector2(0f, 1f));
                            _ownedMaterials.Add(flipped);
                            mats[m] = flipped;
                            mod = true;
                        }
                    }
                    if (mod) r.sharedMaterials = mats;
                }
            }

            // Spawn 12 flickering oil-lamp flames + warm amber glow halos at exact offering lamp wicks
            Shader flameSh = Shader.Find("Lumina/StageGlow") ?? Shader.Find("Lumina/SimpleColor");
            Shader holoSh = Shader.Find("Lumina/HologramRing") ?? Shader.Find("Lumina/ParticleMote");
            if (flameSh != null)
            {
                _extraMatC = new Material(flameSh);
                _extraMatC.SetColor(IdGlowColor, new Color(1.85f, 0.92f, 0.34f, 1f));
                _extraMatC.SetFloat(IdUseVertexColor, 0f);
            }
            if (holoSh != null)
            {
                _hazeMat = new Material(holoSh);
                _hazeMat.SetColor(IdColor, new Color(1.0f, 0.50f, 0.14f, 1f));
                _hazeMat.SetFloat(IdMode, 3f);
                _hazeMat.SetFloat(IdAlpha, 0.42f);
            }

            var group = new GameObject("DunhuangOilFlames");
            group.transform.SetParent(_dressingRoot.transform, false);
            for (int i = 0; i < DunhuangLampsRh.Length; i++)
            {
                Vector3 rh = DunhuangLampsRh[i];
                Vector3 posUnity = new Vector3(rh.x, rh.y + 0.03f, -rh.z);

                var flame = GameObject.CreatePrimitive(PrimitiveType.Sphere);
                flame.name = $"OilFlame_{i}";
                Destroy(flame.GetComponent<Collider>());
                flame.transform.SetParent(group.transform, false);
                flame.transform.localPosition = posUnity;
                flame.transform.localScale = new Vector3(0.024f, 0.068f, 0.024f);
                if (_extraMatC != null) flame.GetComponent<Renderer>().sharedMaterial = _extraMatC;
                _oilFlames.Add(flame.transform);

                if (_hazeMat != null)
                {
                    var halo = GameObject.CreatePrimitive(PrimitiveType.Quad);
                    halo.name = $"OilHalo_{i}";
                    Destroy(halo.GetComponent<Collider>());
                    halo.transform.SetParent(group.transform, false);
                    halo.transform.localPosition = posUnity;
                    halo.transform.localScale = new Vector3(0.52f, 0.52f, 1f);
                    halo.GetComponent<Renderer>().sharedMaterial = _hazeMat;
                    _billboardHazes.Add(halo.transform);
                }
            }
            Debug.Log("[Lumina.Stage] Applied Dunhuang Grotto dressing (Seamless Sandstone Deck+Pavement, Sanctuary Niche, Painted Vault Roof, Upright Frescos, 12 Oil Flames).");
        }

        private void BuildSnowfieldDressing(GameObject glbInstance, Transform parent)
        {
            _dressingRoot = new GameObject("Dressing_SnowfieldSunrise");
            _dressingRoot.transform.SetParent(parent, false);

            Shader deckSh = Shader.Find("Lumina/SnowDeck");
            if (deckSh != null) _deckMat = new Material(deckSh);

            if (glbInstance != null)
            {
                foreach (var r in glbInstance.GetComponentsInChildren<MeshRenderer>(true))
                {
                    string n = r.gameObject.name;
                    var mats = r.sharedMaterials;
                    bool mod = false;
                    bool isGlacierDataMesh = string.Equals(n, "Seracs", StringComparison.OrdinalIgnoreCase);
                    for (int m = 0; m < mats.Length; m++)
                    {
                        string mn = mats[m] != null ? mats[m].name : "";
                        if (mn.StartsWith("Glacier", StringComparison.OrdinalIgnoreCase))
                        {
                            isGlacierDataMesh = true;
                        }
                        else if (_deckMat != null && (mn.StartsWith("Deck", StringComparison.OrdinalIgnoreCase)
                                 || mn.StartsWith("Snow", StringComparison.OrdinalIgnoreCase)
                                 || string.Equals(n, "Deck", StringComparison.OrdinalIgnoreCase)
                                 || string.Equals(n, "Drifts", StringComparison.OrdinalIgnoreCase)))
                        {
                            mats[m] = _deckMat; mod = true;
                        }
                    }
                    // Web snowfield-sunrise.js: omitMesh: mesh => mesh.userData.finish === 'Glacier' (Glacier texture is relief data, not a visible mesh)
                    if (isGlacierDataMesh)
                    {
                        r.gameObject.SetActive(false);
                        continue;
                    }
                    if (mod) r.sharedMaterials = mats;
                }
            }

            SpawnSkyDome("SnowfieldSkyDome", "Lumina/SnowSky");
            Debug.Log("[Lumina.Stage] Applied Snowfield Sunrise dressing (Seamless Glacier Pond + Snow Drifts, Hidden Seracs Data Mesh, Sunrise+Halo+Alpine Sky).");
        }

        private void BuildSteppeDressing(GameObject glbInstance, Transform parent)
        {
            _dressingRoot = new GameObject("Dressing_SteppeHorizon");
            _dressingRoot.transform.SetParent(parent, false);

            Shader deckSh = Shader.Find("Lumina/SteppeDeck");
            Shader simpleSh = Shader.Find("Lumina/SimpleColor");
            if (deckSh != null) _deckMat = new Material(deckSh);

            Material grassMat = null, stoneMat = null, timberMat = null, giltMat = null;
            if (simpleSh != null)
            {
                grassMat = new Material(simpleSh) { color = new Color(0.32f, 0.39f, 0.09f, 1f) };
                grassMat.SetFloat("_Lit", 1.0f);
                stoneMat = new Material(simpleSh) { color = new Color(0.28f, 0.30f, 0.32f, 1f) };
                stoneMat.SetFloat("_Lit", 1.0f);
                timberMat = new Material(simpleSh) { color = new Color(0.28f, 0.16f, 0.08f, 1f) };
                timberMat.SetFloat("_Lit", 1.0f);
                giltMat = new Material(simpleSh) { color = new Color(0.86f, 0.64f, 0.16f, 1f) };
                giltMat.SetFloat("_Lit", 1.0f);
                _ownedMaterials.Add(grassMat);
                _ownedMaterials.Add(stoneMat);
                _ownedMaterials.Add(timberMat);
                _ownedMaterials.Add(giltMat);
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
                        // Web steppe-horizon.js packs data/sky maps into Earth, Grass, BellMetal & Horse slots: override with sunlit steppe materials
                        if (_deckMat != null && (mn.StartsWith("Deck", StringComparison.OrdinalIgnoreCase)
                                 || mn.StartsWith("Earth", StringComparison.OrdinalIgnoreCase)
                                 || string.Equals(n, "Deck", StringComparison.OrdinalIgnoreCase)
                                 || string.Equals(n, "Steppe", StringComparison.OrdinalIgnoreCase)))
                        {
                            mats[m] = _deckMat; mod = true;
                        }
                        else if (grassMat != null && (mn.StartsWith("Grass", StringComparison.OrdinalIgnoreCase)
                                 || string.Equals(n, "Feather grass", StringComparison.OrdinalIgnoreCase)))
                        {
                            mats[m] = grassMat; mod = true;
                        }
                        else if (stoneMat != null && (mn.StartsWith("Stone", StringComparison.OrdinalIgnoreCase)
                                 || string.Equals(n, "Ovoo", StringComparison.OrdinalIgnoreCase)))
                        {
                            mats[m] = stoneMat; mod = true;
                        }
                        else if (timberMat != null && (mn.StartsWith("Timber", StringComparison.OrdinalIgnoreCase)
                                 || string.Equals(n, "Larch", StringComparison.OrdinalIgnoreCase)))
                        {
                            mats[m] = timberMat; mod = true;
                        }
                        else if (giltMat != null && (mn.StartsWith("BellMetal", StringComparison.OrdinalIgnoreCase)
                                 || mn.StartsWith("Horse", StringComparison.OrdinalIgnoreCase)
                                 || string.Equals(n, "PrayerWheel", StringComparison.OrdinalIgnoreCase)
                                 || string.Equals(n, "WindHorse", StringComparison.OrdinalIgnoreCase)))
                        {
                            mats[m] = giltMat; mod = true;
                        }
                    }
                    if (mod) r.sharedMaterials = mats;
                }
            }

            SpawnSkyDome("SteppeSkyDome", "Lumina/SteppeSky");
            Debug.Log("[Lumina.Stage] Applied Steppe Horizon dressing (Seamless Sunlit Meadow + Earth Clearing, Golden Grass, Stone Ovoo & Gilt Prayer Wheel, Cerulean Cumulus Sky).");
        }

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
            Debug.Log("[Lumina.Stage] Applied Neon Arena dressing (Glossy Neon Mirror Deck, 360-deg Laser-Grid Arena Sky).");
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
                    {
                        mats[m] = deckMat;
                        modified = true;
                    }
                    else if (glowMat != null && (mn.StartsWith("Glow", StringComparison.OrdinalIgnoreCase) || MatchesAny(n, glowNodeNames)))
                    {
                        mats[m] = glowMat;
                        modified = true;
                    }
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
            // Concave optical well facing audience (-Z in Unity LH), bulging back toward +Z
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
                new(0.075f, -0.155f),
                new(0.115f, -0.095f),
                new(0.130f,  0.000f),
                new(0.118f,  0.095f),
                new(0.082f,  0.155f)
            }, 6);
        }

        private static Mesh BuildHexLanternCapsMesh()
        {
            return BuildLanternLathe(new Vector2[] {
                new(0.001f, -0.220f),
                new(0.022f, -0.185f),
                new(0.095f, -0.160f),
                new(0.075f, -0.155f),
                new(0.082f,  0.155f),
                new(0.145f,  0.175f),
                new(0.065f,  0.220f),
                new(0.001f,  0.245f)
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

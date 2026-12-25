using System;
using System.Collections.Generic;
using UnityEngine;

namespace Lumina.Stages
{
    /// <summary>
    /// Applies Web Premiere per-stage material overrides (Deck / Glow / Coat) and procedural dressing:
    /// - celestial-pavilion: Honed blue-grey/gold-inlay Deck, warm amber Glow, Moon+Mountains Sky Dome,
    ///   reflective Moonlit Water Lake, and 18 swaying Silk Palace Lanterns with warm haze halos.
    /// - abyssal-aurora: Engraved 12-sector brass star-chart volcanic glass Deck, pulsing cyan/emerald Glow,
    ///   and Starry Milky Way + Emerald/Violet Aurora Curtains + Slender Distant Altar Beam Sky Dome.
    /// </summary>
    public sealed class StageDressingController : MonoBehaviour
    {
        public bool HasCustomSkyDome => _customSkyDome != null && _customSkyDome.activeSelf;

        private GameObject _dressingRoot;
        private GameObject _customSkyDome;
        private Material _customSkyMat;
        private Material _deckMat;
        private Material _glowMat;
        private Material _waterMat;
        private Material _lanternSilkMat;
        private Material _lanternBrassMat;
        private Material _lanternHazeMat;
        private readonly List<Mesh> _ownedMeshes = new List<Mesh>();
        private readonly List<(Transform pivot, Vector3 basePos, int idx)> _lanternPivots = new List<(Transform, Vector3, int)>();
        private readonly List<Transform> _lanternHazes = new List<Transform>();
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

        // Exact coordinates from ar/xr/objects/stage/pavilion-lamps.js (converted RH -> Unity LH: z = -z)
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

        private void OnDestroy()
        {
            Clear();
        }

        public void Clear()
        {
            _stageId = null;
            _lanternPivots.Clear();
            _lanternHazes.Clear();
            if (_dressingRoot != null) Destroy(_dressingRoot);
            _dressingRoot = null;
            _customSkyDome = null;
            DestroyMat(ref _customSkyMat);
            DestroyMat(ref _deckMat);
            DestroyMat(ref _glowMat);
            DestroyMat(ref _waterMat);
            DestroyMat(ref _lanternSilkMat);
            DestroyMat(ref _lanternBrassMat);
            DestroyMat(ref _lanternHazeMat);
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

            if (stageId == "celestial-pavilion")
            {
                Shader.SetGlobalFloat(IdGlobalStageStyle, 1f);
                BuildPavilionDressing(glbInstance, stageRoot != null ? stageRoot : transform);
            }
            else if (stageId == "abyssal-aurora")
            {
                Shader.SetGlobalFloat(IdGlobalStageStyle, 2f);
                BuildAbyssDressing(glbInstance, stageRoot != null ? stageRoot : transform);
            }
            else
            {
                Shader.SetGlobalFloat(IdGlobalStageStyle, 0f);
            }
        }

        public void UpdateDressing(double showTime, float gain, float pulse, float tidePulse, Vector3 actorPos)
        {
            float t = (float)showTime;
            float g = Mathf.Max(0.04f, gain);
            Shader.SetGlobalFloat(IdGlobalStageClock, t);
            Shader.SetGlobalFloat(IdGlobalStagePulse, pulse);

            if (_customSkyMat != null)
            {
                _customSkyMat.SetFloat(IdGain, g);
                _customSkyMat.SetFloat(IdClock, t);
            }
            if (_deckMat != null)
            {
                _deckMat.SetFloat(IdGain, g);
                _deckMat.SetFloat(IdClock, t);
                _deckMat.SetFloat(IdImpact, pulse);
                _deckMat.SetFloat(IdTidePulse, tidePulse);
                _deckMat.SetVector(IdContactBody, new Vector4(actorPos.x, actorPos.y, actorPos.z, 0f));
            }
            if (_glowMat != null)
            {
                _glowMat.SetFloat(IdGain, g);
                _glowMat.SetFloat(IdClock, t);
                _glowMat.SetFloat(IdPulse, pulse);
            }
            if (_waterMat != null)
            {
                _waterMat.SetFloat(IdGain, g);
                _waterMat.SetFloat(IdClock, t);
            }

            // Gentle breeze sway on hanging pavilion lanterns + billboard haze
            for (int i = 0; i < _lanternPivots.Count; i++)
            {
                var (piv, _, idx) = _lanternPivots[i];
                if (piv == null) continue;
                float pitch = Mathf.Sin(1.27f * t + idx * 1.32f) * 2.2f;
                float roll = Mathf.Sin(1.51f * t + idx * 2.21f) * 2.6f;
                piv.localRotation = Quaternion.Euler(pitch, idx * 38f, roll);
            }
            if (Camera.main != null)
            {
                Quaternion camRot = Camera.main.transform.rotation;
                for (int i = 0; i < _lanternHazes.Count; i++)
                {
                    if (_lanternHazes[i] != null) _lanternHazes[i].rotation = camRot;
                }
            }
        }

        private void BuildPavilionDressing(GameObject glbInstance, Transform parent)
        {
            _dressingRoot = new GameObject("Dressing_CelestialPavilion");
            _dressingRoot.transform.SetParent(parent, false);

            // 1. Replace Deck (Moonstone) and Glow (Concealed footlights / LotusGlass) on stage.glb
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

            // 2. Moonlit Sky Dome with lunar maria craters + 3-layer ink-wash karst mountains
            Shader skySh = Shader.Find("Lumina/PavilionSky");
            if (skySh != null)
            {
                _customSkyDome = GameObject.CreatePrimitive(PrimitiveType.Sphere);
                _customSkyDome.name = "PavilionSkyDome";
                Destroy(_customSkyDome.GetComponent<Collider>());
                _customSkyDome.transform.SetParent(_dressingRoot.transform, false);
                _customSkyDome.transform.localScale = Vector3.one * 150f;
                _customSkyMat = new Material(skySh);
                _customSkyDome.GetComponent<Renderer>().sharedMaterial = _customSkyMat;
            }

            // 3. Mirror Moonlit Water Lake at y = -0.38m (exact pavilion-water.js level)
            Shader waterSh = Shader.Find("Lumina/PavilionWater");
            if (waterSh != null)
            {
                Mesh discMesh = BuildDiscMesh(45f, 96);
                _ownedMeshes.Add(discMesh);
                var waterGo = new GameObject("PavilionMoonlitWater");
                waterGo.transform.SetParent(_dressingRoot.transform, false);
                waterGo.transform.localPosition = new Vector3(0f, -0.38f, 0f);
                _waterMat = new Material(waterSh);
                waterGo.AddComponent<MeshFilter>().sharedMesh = discMesh;
                waterGo.AddComponent<MeshRenderer>().sharedMaterial = _waterMat;
            }

            // 4. 18 Sculpted Silk Palace Lanterns along both shores & pavilions
            BuildPavilionLanterns(_dressingRoot.transform);
            Debug.Log("[Lumina.Stage] Applied Celestial Pavilion dressing (Deck, Moon/Mountains Sky, Water, 18 Silk Lanterns).");
        }

        private void BuildAbyssDressing(GameObject glbInstance, Transform parent)
        {
            _dressingRoot = new GameObject("Dressing_AbyssalAurora");
            _dressingRoot.transform.SetParent(parent, false);

            // 1. Replace Deck (Astrolith) with 12-sector brass star chart & Glow meshes with emerald/cyan emission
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
            // Hide WhaleSpine/WhaleVeins from static framing (animated far overhead in Web wing-accents)
            if (glbInstance != null)
            {
                foreach (var r in glbInstance.GetComponentsInChildren<MeshRenderer>(true))
                {
                    if (r.gameObject.name == "WhaleSpine" || r.gameObject.name == "WhaleVeins")
                        r.gameObject.SetActive(false);
                }
            }

            // 2. Aurora Borealis + Starry Milky Way + Slender Distant Emerald Pillar Sky Dome
            Shader skySh = Shader.Find("Lumina/AbyssSky");
            if (skySh != null)
            {
                _customSkyDome = GameObject.CreatePrimitive(PrimitiveType.Sphere);
                _customSkyDome.name = "AbyssAuroraSkyDome";
                Destroy(_customSkyDome.GetComponent<Collider>());
                _customSkyDome.transform.SetParent(_dressingRoot.transform, false);
                _customSkyDome.transform.localScale = Vector3.one * 150f;
                _customSkyMat = new Material(skySh);
                _customSkyDome.GetComponent<Renderer>().sharedMaterial = _customSkyMat;
            }

            Debug.Log("[Lumina.Stage] Applied Abyssal Aurora dressing (Star-Chart Deck, Aurora+Beam Sky, Glow Runes).");
        }

        private void BuildPavilionLanterns(Transform parent)
        {
            Shader glowSh = Shader.Find("Lumina/StageGlow") ?? Shader.Find("Lumina/SimpleColor");
            Shader simpleSh = Shader.Find("Lumina/SimpleColor") ?? Shader.Find("Sprites/Default");
            Shader holoSh = Shader.Find("Lumina/HologramRing") ?? Shader.Find("Lumina/ParticleMote");
            if (glowSh == null || simpleSh == null) return;

            _lanternSilkMat = new Material(glowSh);
            _lanternSilkMat.SetColor(IdGlowColor, new Color(1.45f, 0.68f, 0.20f, 1f));
            _lanternSilkMat.SetFloat(IdUseVertexColor, 0f);

            _lanternBrassMat = new Material(simpleSh) { color = new Color(0.22f, 0.14f, 0.08f, 1f) };
            _lanternBrassMat.SetFloat("_Lit", 0.8f);

            if (holoSh != null)
            {
                _lanternHazeMat = new Material(holoSh);
                _lanternHazeMat.SetColor(IdColor, new Color(1.0f, 0.42f, 0.09f, 1f));
                _lanternHazeMat.SetFloat(IdMode, 3f);
                _lanternHazeMat.SetFloat(IdAlpha, 0.34f);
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
                    // StageRhToUnityLh: (x, y, z)_RH -> (x, y, -z)_Unity
                    Vector3 posUnity = new Vector3(side * rh.x, rh.y, -rh.z);
                    var pivot = new GameObject($"SilkLantern_{idx}");
                    pivot.transform.SetParent(group.transform, false);
                    pivot.transform.localPosition = posUnity;

                    var shade = new GameObject("SilkShade");
                    shade.transform.SetParent(pivot.transform, false);
                    shade.AddComponent<MeshFilter>().sharedMesh = silkMesh;
                    shade.AddComponent<MeshRenderer>().sharedMaterial = _lanternSilkMat;

                    var caps = new GameObject("BrassCaps");
                    caps.transform.SetParent(pivot.transform, false);
                    caps.AddComponent<MeshFilter>().sharedMesh = capMesh;
                    caps.AddComponent<MeshRenderer>().sharedMaterial = _lanternBrassMat;

                    if (_lanternHazeMat != null)
                    {
                        var haze = GameObject.CreatePrimitive(PrimitiveType.Quad);
                        haze.name = "AmberHaze";
                        Destroy(haze.GetComponent<Collider>());
                        haze.transform.SetParent(pivot.transform, false);
                        haze.transform.localPosition = Vector3.zero;
                        haze.transform.localScale = new Vector3(1.15f, 1.22f, 1f);
                        haze.GetComponent<Renderer>().sharedMaterial = _lanternHazeMat;
                        _lanternHazes.Add(haze.transform);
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
                    // Skip middle hollow gap in cap lathe between index 3 and 4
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

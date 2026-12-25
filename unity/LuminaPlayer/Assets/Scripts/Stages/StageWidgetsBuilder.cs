using System;
using System.Collections.Generic;
using Lumina.Cinema;
using Lumina.Core;
using UnityEngine;
using UnityEngine.UI;

namespace Lumina.Stages
{
    /// <summary>
    /// Builds and animates ShowBlueprint v2 dynamic stage widgets matching ar/xr/review/neon-arena.jpg:
    /// - halo-ring: blazing glowing thick neon torus + soft additive bloom aura
    /// - top-light-rig: dark metallic truss + luminous white-pink spotlight lenses + downward glow cones
    /// - scoreboard: dark translucent glass panel + hairline neon border + bright white digital clock
    /// - basketball-hoop: translucent frosted-glass backboard + glowing inner target box + neon rim + mesh net
    /// - balloon-cluster: lit pearlescent lavender-pink spheres + thin silver tether strings + floor weight
    /// - crystal-shards: lit faceted octagonal crystal spires with luminous lavender-white facets
    /// </summary>
    public sealed class StageWidgetsBuilder : MonoBehaviour
    {
        private sealed class WidgetInstance
        {
            public ShowWidgetEntry Spec;
            public GameObject Root;
            public Transform AnimatedPart;
            public Material EmissiveMat;
            public Color BaseColor;
            public Text ScoreboardText;
        }

        private readonly List<WidgetInstance> _instances = new List<WidgetInstance>();
        private readonly List<Material> _ownedMats = new List<Material>();
        private readonly List<Mesh> _ownedMeshes = new List<Mesh>();
        private readonly List<Texture2D> _ownedTextures = new List<Texture2D>();
        private Shader _simpleShader;
        private Shader _glowShader;
        private Shader _holoShader;

        private static readonly int IdGlowColor = Shader.PropertyToID("_GlowColor");
        private static readonly int IdColor = Shader.PropertyToID("_Color");
        private static readonly int IdMode = Shader.PropertyToID("_Mode");
        private static readonly int IdAlpha = Shader.PropertyToID("_Alpha");
        private static readonly int IdProgress = Shader.PropertyToID("_Progress");

        public void Clear()
        {
            for (int i = 0; i < _instances.Count; i++)
                if (_instances[i].Root != null) Destroy(_instances[i].Root);
            _instances.Clear();
            for (int i = 0; i < _ownedMats.Count; i++)
                if (_ownedMats[i] != null) Destroy(_ownedMats[i]);
            _ownedMats.Clear();
            for (int i = 0; i < _ownedMeshes.Count; i++)
                if (_ownedMeshes[i] != null) Destroy(_ownedMeshes[i]);
            _ownedMeshes.Clear();
            for (int i = 0; i < _ownedTextures.Count; i++)
                if (_ownedTextures[i] != null) Destroy(_ownedTextures[i]);
            _ownedTextures.Clear();
        }

        private void OnDestroy() => Clear();

        public void Rebuild(Transform parent, IReadOnlyList<ShowWidgetEntry> widgets)
        {
            Clear();
            if (parent == null || widgets == null || widgets.Count == 0) return;

            _simpleShader ??= Shader.Find("Lumina/SimpleColor") ?? Shader.Find("Sprites/Default");
            _glowShader ??= Shader.Find("Lumina/StageGlow") ?? _simpleShader;
            _holoShader ??= Shader.Find("Lumina/HologramRing") ?? _simpleShader;

            for (int i = 0; i < widgets.Count; i++)
            {
                var inst = CreateWidget(parent, widgets[i]);
                if (inst != null) _instances.Add(inst);
            }
        }

        public void UpdateWidgets(double showTime, double totalDuration)
        {
            for (int i = 0; i < _instances.Count; i++)
            {
                var w = _instances[i];
                double env = MathUtil.Clamp(Math.Min(showTime - w.Spec.AppearSec, w.Spec.DissolveSec - showTime) / 0.35, 0.0, 1.0);
                bool active = env > 0.005;
                if (w.Root.activeSelf != active) w.Root.SetActive(active);
                if (!active) continue;

                float spd = w.Spec.Speed;
                float t = (float)showTime * spd;
                if (w.AnimatedPart != null)
                {
                    switch (w.Spec.Type)
                    {
                        case "halo-ring":
                            w.AnimatedPart.localRotation = Quaternion.Euler(0f, 0f, t * 22f);
                            break;
                        case "crystal-shards":
                            w.AnimatedPart.localRotation = Quaternion.Euler(0f, t * 26f, 0f);
                            w.AnimatedPart.localPosition = new Vector3(0f, Mathf.Sin(t * 2.1f) * 0.06f, 0f);
                            break;
                        case "balloon-cluster":
                            w.AnimatedPart.localPosition = new Vector3(0f, Mathf.Sin(t * 1.5f) * 0.10f, 0f);
                            break;
                        case "top-light-rig":
                            w.AnimatedPart.localRotation = Quaternion.Euler(Mathf.Sin(t * 1.1f) * 10f, 0f, Mathf.Cos(t * 0.8f) * 6f);
                            break;
                    }
                }

                if (w.EmissiveMat != null && w.EmissiveMat.HasProperty(IdGlowColor))
                {
                    float pulse = 0.90f + 0.14f * Mathf.Sin(t * 3.0f);
                    Color c = Color.Lerp(w.BaseColor, Color.white, 0.38f) * (1.55f * w.Spec.Intensity * (float)env * pulse);
                    w.EmissiveMat.SetColor(IdGlowColor, c);
                }

                if (w.ScoreboardText != null)
                {
                    double endAt = w.Spec.CountdownSec.HasValue
                        ? w.Spec.AppearSec + w.Spec.CountdownSec.Value
                        : totalDuration;
                    int rem = Math.Max(0, (int)Math.Ceiling(endAt - showTime));
                    w.ScoreboardText.text = $"{rem / 60:00}:{rem % 60:00}";
                }
            }
        }

        private Material OwnMat(Material m) { _ownedMats.Add(m); return m; }
        private Mesh OwnMesh(Mesh m) { _ownedMeshes.Add(m); return m; }

        private WidgetInstance CreateWidget(Transform parent, ShowWidgetEntry spec)
        {
            var root = new GameObject($"Widget_{spec.Type}_{spec.Id}");
            root.transform.SetParent(parent, false);
            Float3 pos = MathUtil.StageRhToUnityLh(spec.Position);
            root.transform.localPosition = new Vector3(pos.X, pos.Y, pos.Z);
            root.transform.localRotation = Quaternion.Euler(0f, MathUtil.StageYawRhToUnityDegrees(spec.Yaw), 0f);
            root.transform.localScale = Vector3.one * Mathf.Max(0.05f, spec.Scale);

            var baseColor = new Color(spec.Color.X, spec.Color.Y, spec.Color.Z, 1f);
            var neonCoreMat = OwnMat(new Material(_glowShader));
            neonCoreMat.SetColor(IdGlowColor, Color.Lerp(baseColor, Color.white, 0.42f) * 1.65f);

            var inst = new WidgetInstance
            {
                Spec = spec,
                Root = root,
                EmissiveMat = neonCoreMat,
                BaseColor = baseColor
            };

            switch (spec.Type)
            {
                case "halo-ring":
                    inst.AnimatedPart = BuildHaloRing(root.transform, neonCoreMat, baseColor);
                    break;
                case "top-light-rig":
                    inst.AnimatedPart = BuildTopLightRig(root.transform, neonCoreMat, baseColor);
                    break;
                case "scoreboard":
                    inst.ScoreboardText = BuildGlassScoreboard(root.transform, baseColor);
                    break;
                case "crystal-shards":
                    inst.AnimatedPart = BuildFacetedCrystals(root.transform, baseColor);
                    break;
                case "balloon-cluster":
                    inst.AnimatedPart = BuildPearlescentBalloons(root.transform, baseColor);
                    break;
                case "basketball-hoop":
                    BuildGlassBasketballHoop(root.transform, neonCoreMat, baseColor);
                    break;
                default:
                    var fallback = GameObject.CreatePrimitive(PrimitiveType.Cube);
                    Destroy(fallback.GetComponent<Collider>());
                    fallback.transform.SetParent(root.transform, false);
                    fallback.transform.localScale = Vector3.one * 0.25f;
                    fallback.GetComponent<Renderer>().sharedMaterial = neonCoreMat;
                    inst.AnimatedPart = fallback.transform;
                    break;
            }
            return inst;
        }

        private Transform BuildHaloRing(Transform parent, Material coreMat, Color accent)
        {
            var holder = new GameObject("HaloRing").transform;
            holder.SetParent(parent, false);

            // Smooth thick luminous white-pink neon torus matching neon-arena.jpg
            Mesh torus = OwnMesh(BuildTorusMesh(1.0f, 0.048f, 12, 72));
            var ringGo = new GameObject("NeonTorus");
            ringGo.transform.SetParent(holder, false);
            ringGo.AddComponent<MeshFilter>().sharedMesh = torus;
            ringGo.AddComponent<MeshRenderer>().sharedMaterial = coreMat;

            // Soft outer magenta bloom halo quad
            if (_holoShader != null)
            {
                var glowQuad = GameObject.CreatePrimitive(PrimitiveType.Quad);
                Destroy(glowQuad.GetComponent<Collider>());
                glowQuad.transform.SetParent(holder, false);
                glowQuad.transform.localScale = new Vector3(2.85f, 2.85f, 1f);
                var hMat = OwnMat(new Material(_holoShader));
                hMat.SetFloat(IdMode, 0f);
                hMat.SetFloat(IdProgress, 0.65f);
                hMat.SetFloat(IdAlpha, 0.72f);
                hMat.SetColor(IdColor, Color.Lerp(accent, new Color(1f, 0.25f, 0.78f, 1f), 0.5f));
                glowQuad.GetComponent<Renderer>().sharedMaterial = hMat;
            }
            return holder;
        }

        private Transform BuildTopLightRig(Transform parent, Material lensMat, Color accent)
        {
            var darkMetal = OwnMat(new Material(_simpleShader) { color = new Color(0.10f, 0.08f, 0.14f, 1f) });
            darkMetal.SetFloat("_Lit", 1f);

            var truss = GameObject.CreatePrimitive(PrimitiveType.Cube);
            Destroy(truss.GetComponent<Collider>());
            truss.transform.SetParent(parent, false);
            truss.transform.localScale = new Vector3(3.0f, 0.10f, 0.14f);
            truss.GetComponent<Renderer>().sharedMaterial = darkMetal;

            var lamps = new GameObject("SpotlightCans").transform;
            lamps.SetParent(parent, false);
            for (int i = -2; i <= 2; i++)
            {
                var can = GameObject.CreatePrimitive(PrimitiveType.Cylinder);
                Destroy(can.GetComponent<Collider>());
                can.transform.SetParent(lamps, false);
                can.transform.localPosition = new Vector3(i * 0.58f, -0.14f, 0f);
                can.transform.localScale = new Vector3(0.18f, 0.12f, 0.18f);
                can.GetComponent<Renderer>().sharedMaterial = darkMetal;

                var lens = GameObject.CreatePrimitive(PrimitiveType.Sphere);
                Destroy(lens.GetComponent<Collider>());
                lens.transform.SetParent(lamps, false);
                lens.transform.localPosition = new Vector3(i * 0.58f, -0.24f, 0f);
                lens.transform.localScale = new Vector3(0.17f, 0.08f, 0.17f);
                lens.GetComponent<Renderer>().sharedMaterial = lensMat;
            }
            return lamps;
        }

        private Text BuildGlassScoreboard(Transform parent, Color accent)
        {
            var canvasGo = new GameObject("ScoreboardCanvas", typeof(RectTransform), typeof(Canvas));
            canvasGo.transform.SetParent(parent, false);
            canvasGo.GetComponent<Canvas>().renderMode = RenderMode.WorldSpace;
            var rt = canvasGo.GetComponent<RectTransform>();
            rt.sizeDelta = new Vector2(640f, 260f);
            rt.localScale = Vector3.one * (1.72f / 640f);

            Color borderCol = Color.Lerp(accent, Color.white, 0.45f);
            Texture2D panelTex = OpeningCeremonyController.CreateHairlineGlassCard(
                640, 260,
                new Color(0.14f, 0.03f, 0.16f, 0.62f),
                new Color(0.08f, 0.02f, 0.10f, 0.72f),
                new Color(borderCol.r, borderCol.g, borderCol.b, 0.92f), 14f, 4.5f);
            _ownedTextures.Add(panelTex);

            LuminaUiHelper.AddUiRawImage(canvasGo.transform, "GlassFrame", panelTex, Color.white,
                Vector2.zero, Vector2.one, Vector2.zero, Vector2.zero);

            return LuminaUiHelper.AddUiText(canvasGo.transform, "ClockText", "00:28", 136,
                Color.Lerp(accent, Color.white, 0.82f), TextAnchor.MiddleCenter,
                Vector2.zero, Vector2.one, Vector2.zero, Vector2.zero, FontStyle.Bold);
        }

        private Transform BuildFacetedCrystals(Transform parent, Color accent)
        {
            var holder = new GameObject("FacetedCrystals").transform;
            holder.SetParent(parent, false);

            var crystalMat = OwnMat(new Material(_simpleShader) { color = Color.Lerp(accent, new Color(0.84f, 0.74f, 1.0f, 1f), 0.68f) });
            crystalMat.SetFloat("_Lit", 1f);

            Mesh spireMesh = OwnMesh(BuildCrystalSpireMesh());
            var layouts = new (Vector3 pos, Vector3 rot, Vector3 scale)[]
            {
                (new( 0.00f, 0.00f,  0.00f), new(  0f,   0f,   0f), new(0.20f, 0.78f, 0.20f)),
                (new(-0.22f, 0.00f,  0.08f), new(  8f,  35f,  22f), new(0.15f, 0.56f, 0.15f)),
                (new( 0.21f, 0.00f, -0.06f), new( -6f, -40f, -24f), new(0.16f, 0.52f, 0.16f)),
                (new( 0.08f, 0.00f,  0.19f), new( 20f,  15f,  -8f), new(0.12f, 0.42f, 0.12f)),
                (new(-0.12f, 0.00f, -0.17f), new(-18f,  60f,  14f), new(0.11f, 0.38f, 0.11f))
            };
            for (int i = 0; i < layouts.Length; i++)
            {
                var go = new GameObject($"Shard_{i}");
                go.transform.SetParent(holder, false);
                go.transform.localPosition = layouts[i].pos;
                go.transform.localRotation = Quaternion.Euler(layouts[i].rot);
                go.transform.localScale = layouts[i].scale;
                go.AddComponent<MeshFilter>().sharedMesh = spireMesh;
                go.AddComponent<MeshRenderer>().sharedMaterial = crystalMat;
            }
            return holder;
        }

        private Transform BuildPearlescentBalloons(Transform parent, Color accent)
        {
            var holder = new GameObject("PearlescentBalloons").transform;
            holder.SetParent(parent, false);

            var pearlMat = OwnMat(new Material(_simpleShader) { color = Color.Lerp(accent, new Color(0.92f, 0.76f, 0.98f, 1f), 0.62f) });
            pearlMat.SetFloat("_Lit", 1f);
            var stringMat = OwnMat(new Material(_simpleShader) { color = new Color(0.88f, 0.85f, 0.96f, 0.8f) });

            Vector3 anchor = new Vector3(0f, -0.78f, 0f);
            var weight = GameObject.CreatePrimitive(PrimitiveType.Cylinder);
            Destroy(weight.GetComponent<Collider>());
            weight.transform.SetParent(holder, false);
            weight.transform.localPosition = anchor;
            weight.transform.localScale = new Vector3(0.14f, 0.03f, 0.14f);
            weight.GetComponent<Renderer>().sharedMaterial = stringMat;

            Vector3[] offsets = {
                new( 0.00f, 0.38f,  0.00f),
                new(-0.22f, 0.16f,  0.10f),
                new( 0.23f, 0.20f, -0.08f),
                new( 0.04f, 0.00f,  0.16f)
            };
            for (int i = 0; i < offsets.Length; i++)
            {
                var b = GameObject.CreatePrimitive(PrimitiveType.Sphere);
                Destroy(b.GetComponent<Collider>());
                b.transform.SetParent(holder, false);
                b.transform.localPosition = offsets[i];
                float r = 0.27f - i * 0.015f;
                b.transform.localScale = new Vector3(r * 0.94f, r * 1.08f, r * 0.94f);
                b.GetComponent<Renderer>().sharedMaterial = pearlMat;

                // Thin tether string from balloon base to floor anchor
                Vector3 bot = offsets[i] - new Vector3(0f, r * 0.52f, 0f);
                Vector3 delta = bot - anchor;
                var tether = GameObject.CreatePrimitive(PrimitiveType.Cylinder);
                Destroy(tether.GetComponent<Collider>());
                tether.transform.SetParent(holder, false);
                tether.transform.localPosition = (bot + anchor) * 0.5f;
                tether.transform.localRotation = Quaternion.FromToRotation(Vector3.up, delta.normalized);
                tether.transform.localScale = new Vector3(0.006f, delta.magnitude * 0.5f, 0.006f);
                tether.GetComponent<Renderer>().sharedMaterial = stringMat;
            }
            return holder;
        }

        private void BuildGlassBasketballHoop(Transform parent, Material rimMat, Color accent)
        {
            // Translucent frosted glass backboard with hairline neon border + inner shooter's square
            var canvasGo = new GameObject("BackboardCanvas", typeof(RectTransform), typeof(Canvas));
            canvasGo.transform.SetParent(parent, false);
            canvasGo.GetComponent<Canvas>().renderMode = RenderMode.WorldSpace;
            var rt = canvasGo.GetComponent<RectTransform>();
            rt.sizeDelta = new Vector2(512f, 360f);
            rt.localScale = Vector3.one * (1.24f / 512f);

            Color lineCol = Color.Lerp(accent, Color.white, 0.65f);
            Texture2D boardTex = OpeningCeremonyController.CreateHairlineGlassCard(
                512, 360,
                new Color(0.85f, 0.72f, 0.95f, 0.18f),
                new Color(0.62f, 0.45f, 0.78f, 0.22f),
                new Color(lineCol.r, lineCol.g, lineCol.b, 0.95f), 8f, 4f);
            _ownedTextures.Add(boardTex);
            LuminaUiHelper.AddUiRawImage(canvasGo.transform, "GlassBoard", boardTex, Color.white,
                Vector2.zero, Vector2.one, Vector2.zero, Vector2.zero);

            Texture2D boxTex = OpeningCeremonyController.CreateHairlineGlassCard(
                200, 160, new Color(0, 0, 0, 0), new Color(0, 0, 0, 0),
                new Color(lineCol.r, lineCol.g, lineCol.b, 0.92f), 4f, 4f);
            _ownedTextures.Add(boxTex);
            LuminaUiHelper.AddUiRawImage(canvasGo.transform, "ShooterSquare", boxTex, Color.white,
                new Vector2(0.32f, 0.14f), new Vector2(0.68f, 0.56f), Vector2.zero, Vector2.zero);

            // Smooth neon torus hoop rim
            Mesh rimMesh = OwnMesh(BuildTorusMesh(0.24f, 0.018f, 10, 48));
            var rimGo = new GameObject("HoopRim");
            rimGo.transform.SetParent(parent, false);
            rimGo.transform.localPosition = new Vector3(0f, -0.22f, -0.26f);
            rimGo.transform.localRotation = Quaternion.Euler(90f, 0f, 0f);
            rimGo.AddComponent<MeshFilter>().sharedMesh = rimMesh;
            rimGo.AddComponent<MeshRenderer>().sharedMaterial = rimMat;

            // Delicate white mesh net strands
            var netMat = OwnMat(new Material(_simpleShader) { color = new Color(0.95f, 0.92f, 1f, 0.85f) });
            const int strands = 12;
            for (int i = 0; i < strands; i++)
            {
                float a = (i / (float)strands) * Mathf.PI * 2f;
                Vector3 top = new Vector3(Mathf.Cos(a) * 0.23f, -0.22f, -0.26f + Mathf.Sin(a) * 0.23f);
                Vector3 bot = new Vector3(Mathf.Cos(a + 0.25f) * 0.14f, -0.54f, -0.26f + Mathf.Sin(a + 0.25f) * 0.14f);
                Vector3 d = bot - top;
                var line = GameObject.CreatePrimitive(PrimitiveType.Cylinder);
                Destroy(line.GetComponent<Collider>());
                line.transform.SetParent(parent, false);
                line.transform.localPosition = (top + bot) * 0.5f;
                line.transform.localRotation = Quaternion.FromToRotation(Vector3.up, d.normalized);
                line.transform.localScale = new Vector3(0.007f, d.magnitude * 0.5f, 0.007f);
                line.GetComponent<Renderer>().sharedMaterial = netMat;
            }
        }

        private static Mesh BuildTorusMesh(float majorR, float minorR, int radialSegs, int tubularSegs)
        {
            var verts = new List<Vector3>((radialSegs + 1) * (tubularSegs + 1));
            var tris = new List<int>(radialSegs * tubularSegs * 6);
            for (int j = 0; j <= radialSegs; j++)
            {
                float v = (j / (float)radialSegs) * Mathf.PI * 2f;
                float cosV = Mathf.Cos(v), sinV = Mathf.Sin(v);
                for (int i = 0; i <= tubularSegs; i++)
                {
                    float u = (i / (float)tubularSegs) * Mathf.PI * 2f;
                    float r = majorR + minorR * cosV;
                    verts.Add(new Vector3(r * Mathf.Cos(u), r * Mathf.Sin(u), minorR * sinV));
                }
            }
            int stride = tubularSegs + 1;
            for (int j = 0; j < radialSegs; j++)
            {
                for (int i = 0; i < tubularSegs; i++)
                {
                    int a = j * stride + i, b = (j + 1) * stride + i;
                    tris.Add(a); tris.Add(b); tris.Add(a + 1);
                    tris.Add(a + 1); tris.Add(b); tris.Add(b + 1);
                }
            }
            var mesh = new Mesh { name = "WidgetTorus" };
            mesh.SetVertices(verts);
            mesh.SetTriangles(tris, 0);
            mesh.RecalculateNormals();
            mesh.RecalculateBounds();
            return mesh;
        }

        private static Mesh BuildCrystalSpireMesh()
        {
            const int sides = 6;
            var verts = new List<Vector3>();
            var tris = new List<int>();
            Vector3 tip = new Vector3(0f, 1.0f, 0f);
            Vector3 bot = Vector3.zero;
            for (int i = 0; i < sides; i++)
            {
                float a0 = (i / (float)sides) * Mathf.PI * 2f;
                float a1 = ((i + 1) / (float)sides) * Mathf.PI * 2f;
                Vector3 b0 = new Vector3(Mathf.Cos(a0) * 0.5f, 0f, Mathf.Sin(a0) * 0.5f);
                Vector3 b1 = new Vector3(Mathf.Cos(a1) * 0.5f, 0f, Mathf.Sin(a1) * 0.5f);
                Vector3 m0 = new Vector3(Mathf.Cos(a0) * 0.42f, 0.72f, Mathf.Sin(a0) * 0.42f);
                Vector3 m1 = new Vector3(Mathf.Cos(a1) * 0.42f, 0.72f, Mathf.Sin(a1) * 0.42f);

                // Side quad (flat shaded per face for crisp faceted crystal look!)
                int q = verts.Count;
                verts.Add(b0); verts.Add(b1); verts.Add(m1); verts.Add(m0);
                tris.Add(q); tris.Add(q + 2); tris.Add(q + 1);
                tris.Add(q); tris.Add(q + 3); tris.Add(q + 2);

                // Pyramid cap facet
                int c = verts.Count;
                verts.Add(m0); verts.Add(m1); verts.Add(tip);
                tris.Add(c); tris.Add(c + 2); tris.Add(c + 1);

                // Base cap
                int g = verts.Count;
                verts.Add(bot); verts.Add(b1); verts.Add(b0);
                tris.Add(g); tris.Add(g + 1); tris.Add(g + 2);
            }
            var mesh = new Mesh { name = "CrystalSpire" };
            mesh.SetVertices(verts);
            mesh.SetTriangles(tris, 0);
            mesh.RecalculateNormals();
            mesh.RecalculateBounds();
            return mesh;
        }
    }
}

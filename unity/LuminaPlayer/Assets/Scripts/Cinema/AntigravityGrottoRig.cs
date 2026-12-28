using System;
using System.Collections.Generic;
using UnityEngine;

namespace Lumina.Cinema
{
    /// <summary>
    /// 1:1 Unity 6 port of ar/xr/objects/stage/openings/antigravity/timeline.js + grotto.js:
    /// - Exact Simpson-integrated velocity & travel LUT (0 -> 10 -> 56 m/s -> continuous inertia coast-down to 0 m/s)
    /// - Physically glides the Sunlit Rocky Cavern in from +Z (Unity LH) as the hyperspace wormhole parts
    /// - 12 sculpted ridged-FBM overhead cavern ceiling rocks framing an open skylight (sides wide open)
    /// - Luminous organic skylight aperture pouring cool-white daylight down
    /// - Dual-shell volumetric sunlight shaft (outer + inner) with animated cloud-noise rays
    /// - 14 world-anchored deep violet-indigo horizontal floor mist strata (6DoF VR tilt-stable)
    /// - 22 tumbling faceted iridescent crystal shards with skylight specular glints & rainbow Fresnel
    /// - 120 delicate sunbeam dust motes drifting gently inside the light beam
    /// </summary>
    public sealed class AntigravityGrottoRig : IDisposable
    {
        public const float Duration = 18.0f;
        public const float PeakTime = 4.1f;

        // Web RH SKYLIGHT_POS = (-0.10, 2.92, -0.30) -> Unity LH = (-0.10, 2.92, +0.30)
        private static readonly Vector3 SkylightPosUnity = new Vector3(-0.10f, 2.92f, 0.30f);

        private const int LutSamples = 360;
        private static readonly float[] DistLut;
        public static readonly float TotalTravel;
        public static readonly float PeakTravel;

        static AntigravityGrottoRig()
        {
            DistLut = new float[LutSamples + 1];
            float dt = Duration / LutSamples;
            float acc = 0f;
            for (int i = 1; i <= LutSamples; i++)
            {
                float t0 = (i - 1) * dt;
                float t1 = i * dt;
                float tm = 0.5f * (t0 + t1);
                acc += (dt / 6f) * (VelocityAt(t0) + 4f * VelocityAt(tm) + VelocityAt(t1));
                DistLut[i] = acc;
            }
            TotalTravel = DistLut[LutSamples];
            PeakTravel = TravelAt(PeakTime);
        }

        public static float SmoothStep(float a, float b, float x)
        {
            float u = Mathf.Clamp01((x - a) / Mathf.Max(1e-5f, b - a));
            return u * u * (3f - 2f * u);
        }

        public static float VelocityAt(float t)
        {
            if (t <= 1.40f || t >= 10.60f) return 0f;
            if (t < 2.65f) return 10f * SmoothStep(1.40f, 2.65f, t);
            if (t < PeakTime) return 10f + 46f * SmoothStep(2.65f, PeakTime, t);
            float brake = SmoothStep(PeakTime, 10.60f, t);
            return 56f * Mathf.Pow(1f - brake, 1.35f);
        }

        public static float TravelAt(float t)
        {
            if (t <= 0f) return 0f;
            if (t >= Duration) return TotalTravel;
            float f = (t / Duration) * LutSamples;
            int i = Mathf.Min(LutSamples - 1, Mathf.FloorToInt(f));
            float frac = f - i;
            return DistLut[i] + (DistLut[i + 1] - DistLut[i]) * frac;
        }

        public struct TimelineSample
        {
            public float T;
            public float Clock;
            public float Speed;
            public float SpeedNorm;
            public float Travel;
            public float Remain;
            public float Rush;
            public float NebulaAlpha;
            public float OpenProgress;
            public float PartProgress;
            public float AccentStarsAlpha;
            public float GrottoAlpha;
            public float BeamAlpha;
            public float Focus;
            public float Evaporation;
        }

        public static TimelineSample Sample(float tSec)
        {
            float t = Mathf.Clamp(tSec, 0f, Duration);
            float speed = VelocityAt(t);
            float travel = TravelAt(t);
            float fade = 1f - SmoothStep(15.30f, 16.15f, t);
            return new TimelineSample
            {
                T = t,
                Clock = t,
                Speed = speed,
                SpeedNorm = speed / 56f,
                Travel = travel,
                Remain = TotalTravel - travel,
                Rush = SmoothStep(2.70f, PeakTime, t) * (1f - SmoothStep(PeakTime, 5.20f, t)),
                NebulaAlpha = SmoothStep(1.45f, 3.00f, t) * (1f - SmoothStep(8.60f, 10.60f, t)),
                OpenProgress = SmoothStep(1.55f, 4.70f, t),
                PartProgress = SmoothStep(7.90f, 10.60f, t),
                AccentStarsAlpha = SmoothStep(1.25f, 2.25f, t) * (1f - 0.52f * SmoothStep(9.20f, 11.40f, t)) * fade,
                GrottoAlpha = SmoothStep(8.10f, 10.35f, t) * fade,
                BeamAlpha = SmoothStep(8.75f, 11.15f, t) * fade,
                Focus = SmoothStep(12.15f, 13.55f, t),
                Evaporation = SmoothStep(15.00f, 16.10f, t)
            };
        }

        private readonly GameObject _root;
        private readonly GameObject _skyGlowGo;
        private readonly GameObject _beamGroupGo;
        private readonly GameObject _shardGo;
        private readonly GameObject _moteGo;

        private readonly Material _rockMat;
        private readonly Material _apertureMat;
        private readonly Material _beamOuterMat;
        private readonly Material _beamInnerMat;
        private readonly Material _mistMat;
        private readonly Material _crystalMat;
        private readonly Material _moteMat;
        private readonly List<Mesh> _meshes = new List<Mesh>();

        private static readonly int IdAlpha = Shader.PropertyToID("_Alpha");
        private static readonly int IdBeam = Shader.PropertyToID("_Beam");
        private static readonly int IdGain = Shader.PropertyToID("_Gain");
        private static readonly int IdClock = Shader.PropertyToID("_Clock");
        private static readonly int IdIntensity = Shader.PropertyToID("_Intensity");
        private static readonly int IdSkylightWorld = Shader.PropertyToID("_SkylightWorld");

        public AntigravityGrottoRig(Transform parent, Texture2D cloudNoiseTex)
        {
            _root = new GameObject("AntigravitySunlitGrotto");
            _root.transform.SetParent(parent, false);
            _root.SetActive(false);

            uint rng = 0x3f8c2a91u;
            float NextRng()
            {
                rng = unchecked(rng * 1664525u + 1013904223u);
                return rng / 4294967296f;
            }

            // 1. Overhead Skylight Rock Rim (12 sculpted ridged-FBM ceiling rocks, sides wide open!)
            Shader rockSh = Shader.Find("Lumina/GrottoRock");
            if (rockSh != null)
            {
                Mesh rockMesh = BuildOverheadSkylightRimMesh(NextRng);
                _meshes.Add(rockMesh);
                _rockMat = new Material(rockSh);
                _rockMat.SetTexture("_CloudTex", cloudNoiseTex);
                var rockGo = new GameObject("OverheadSkylightRim");
                rockGo.transform.SetParent(_root.transform, false);
                rockGo.AddComponent<MeshFilter>().sharedMesh = rockMesh;
                rockGo.AddComponent<MeshRenderer>().sharedMaterial = _rockMat;
            }

            // 2. Unobstructed Luminous Organic Skylight Aperture
            Shader apSh = Shader.Find("Lumina/GrottoAperture");
            if (apSh != null)
            {
                Mesh quad = BuildQuadMesh(2.4f, 1.85f);
                _meshes.Add(quad);
                _apertureMat = new Material(apSh);
                _apertureMat.SetTexture("_CloudTex", cloudNoiseTex);
                _skyGlowGo = new GameObject("SkylightAperture");
                _skyGlowGo.transform.SetParent(_root.transform, false);
                // RH (-0.10, 2.96, -0.40) -> Unity LH (-0.10, 2.96, +0.40), tilted toward audience at z=-4.2
                _skyGlowGo.transform.localPosition = new Vector3(SkylightPosUnity.x, SkylightPosUnity.y + 0.04f, SkylightPosUnity.z + 0.10f);
                _skyGlowGo.transform.localRotation = Quaternion.Euler(74f, 0f, -2f);
                _skyGlowGo.AddComponent<MeshFilter>().sharedMesh = quad;
                _skyGlowGo.AddComponent<MeshRenderer>().sharedMaterial = _apertureMat;
            }

            // 3. Dual-Shell Volumetric Cool-White Sunlight Shaft (Outer + Inner)
            Shader beamSh = Shader.Find("Lumina/GrottoSunbeam");
            if (beamSh != null)
            {
                Mesh outerCyl = BuildOpenFrustumMesh(0.68f, 1.95f, 3.65f, 32);
                Mesh innerCyl = BuildOpenFrustumMesh(0.32f, 1.02f, 3.55f, 28);
                _meshes.Add(outerCyl);
                _meshes.Add(innerCyl);

                _beamOuterMat = new Material(beamSh);
                _beamOuterMat.SetTexture("_CloudTex", cloudNoiseTex);
                _beamOuterMat.SetFloat(IdIntensity, 0.28f);

                _beamInnerMat = new Material(beamSh);
                _beamInnerMat.SetTexture("_CloudTex", cloudNoiseTex);
                _beamInnerMat.SetFloat(IdIntensity, 0.50f);

                _beamGroupGo = new GameObject("VolumetricSunbeamShaft");
                _beamGroupGo.transform.SetParent(_root.transform, false);
                // RH pos (-0.05, 1.50, 0.36), rot (0.36, 0, -0.04) -> Unity LH z=-0.36, rotX=-20.6 deg
                _beamGroupGo.transform.localPosition = new Vector3(-0.05f, 1.50f, -0.36f);
                _beamGroupGo.transform.localRotation = Quaternion.Euler(-20.6f, 0f, -2.3f);

                var outerGo = new GameObject("SunbeamOuter");
                outerGo.transform.SetParent(_beamGroupGo.transform, false);
                outerGo.AddComponent<MeshFilter>().sharedMesh = outerCyl;
                outerGo.AddComponent<MeshRenderer>().sharedMaterial = _beamOuterMat;

                var innerGo = new GameObject("SunbeamInner");
                innerGo.transform.SetParent(_beamGroupGo.transform, false);
                innerGo.AddComponent<MeshFilter>().sharedMesh = innerCyl;
                innerGo.AddComponent<MeshRenderer>().sharedMaterial = _beamInnerMat;
            }

            // 4. Moody Deep Violet-Indigo World-Anchored Floor Mist (14 horizontal strata)
            Shader mistSh = Shader.Find("Lumina/GrottoMist");
            if (mistSh != null)
            {
                Mesh mistMesh = BuildFloorMistMesh(14, NextRng);
                _meshes.Add(mistMesh);
                _mistMat = new Material(mistSh);
                _mistMat.SetTexture("_CloudTex", cloudNoiseTex);
                var mistGo = new GameObject("CavernFloorMist");
                mistGo.transform.SetParent(_root.transform, false);
                mistGo.AddComponent<MeshFilter>().sharedMesh = mistMesh;
                mistGo.AddComponent<MeshRenderer>().sharedMaterial = _mistMat;
            }

            // 5. Floating Faceted Iridescent Crystal Shards (22 crystals)
            Shader crySh = Shader.Find("Lumina/GrottoCrystal");
            if (crySh != null)
            {
                Mesh cryMesh = BuildCrystalShardsBatchMesh(22, NextRng);
                _meshes.Add(cryMesh);
                _crystalMat = new Material(crySh);
                _shardGo = new GameObject("IridescentCrystalShards");
                _shardGo.transform.SetParent(_root.transform, false);
                _shardGo.AddComponent<MeshFilter>().sharedMesh = cryMesh;
                _shardGo.AddComponent<MeshRenderer>().sharedMaterial = _crystalMat;
            }

            // 6. Sunbeam Dust Motes (120 gentle rising motes inside the shaft)
            Shader moteSh = Shader.Find("Lumina/AmbientMote");
            if (moteSh != null)
            {
                Mesh moteMesh = BuildSunbeamMotesMesh(120, NextRng);
                _meshes.Add(moteMesh);
                _moteMat = new Material(moteSh);
                _moteMat.SetFloat("_Mode", 0f);
                _moteMat.SetColor("_ColorA", new Color(0.84f, 0.92f, 1.05f, 1f));
                _moteMat.SetColor("_ColorB", new Color(0.72f, 0.85f, 1.05f, 1f));
                _moteMat.SetVector("_Bounds", new Vector4(2.1f, 3.2f, 2.1f, 0f));
                _moteMat.SetVector("_Drift", new Vector4(0.02f, 0.08f, 0.01f, 0.16f));
                _moteGo = new GameObject("SunbeamDustMotes");
                _moteGo.transform.SetParent(_root.transform, false);
                _moteGo.AddComponent<MeshFilter>().sharedMesh = moteMesh;
                _moteGo.AddComponent<MeshRenderer>().sharedMaterial = _moteMat;
            }
        }

        public void Hide()
        {
            if (_root != null && _root.activeSelf) _root.SetActive(false);
        }

        public void Update(in TimelineSample tl, float gain, Vector3 anchorOffset)
        {
            bool show = tl.GrottoAlpha > 0.002f;
            if (_root == null) return;
            if (_root.activeSelf != show) _root.SetActive(show);
            if (!show) return;

            // Web RH approachZ = -min(48, remain * 0.85) -> Unity LH = +min(48, remain * 0.85)
            float approachZUnity = Mathf.Min(48f, tl.Remain * 0.85f);
            _root.transform.position = anchorOffset + new Vector3(0f, 0f, approachZUnity);

            Vector3 skyW = _root.transform.TransformPoint(SkylightPosUnity);
            float ga = tl.GrottoAlpha;
            float ba = tl.BeamAlpha;
            float quiet = 1f - SmoothStep(11.55f, 12.75f, tl.T);

            if (_rockMat != null)
            {
                _rockMat.SetFloat(IdAlpha, ga);
                _rockMat.SetFloat(IdBeam, ba);
                _rockMat.SetFloat(IdGain, gain);
                _rockMat.SetVector(IdSkylightWorld, new Vector4(skyW.x, skyW.y, skyW.z, 0f));
            }

            if (_skyGlowGo != null && _apertureMat != null)
            {
                bool showBeam = ba > 0.002f;
                if (_skyGlowGo.activeSelf != showBeam) _skyGlowGo.SetActive(showBeam);
                _apertureMat.SetFloat(IdBeam, ba);
                _apertureMat.SetFloat(IdClock, tl.Clock);
                _apertureMat.SetFloat(IdGain, gain);
            }

            if (_beamGroupGo != null)
            {
                bool showBeam = ba > 0.002f;
                if (_beamGroupGo.activeSelf != showBeam) _beamGroupGo.SetActive(showBeam);
                if (showBeam)
                {
                    if (_beamOuterMat != null)
                    {
                        _beamOuterMat.SetFloat(IdBeam, ba);
                        _beamOuterMat.SetFloat(IdClock, tl.Clock);
                        _beamOuterMat.SetFloat(IdGain, gain);
                    }
                    if (_beamInnerMat != null)
                    {
                        _beamInnerMat.SetFloat(IdBeam, ba);
                        _beamInnerMat.SetFloat(IdClock, tl.Clock);
                        _beamInnerMat.SetFloat(IdGain, gain);
                    }
                }
            }

            if (_mistMat != null)
            {
                _mistMat.SetFloat(IdAlpha, ga);
                _mistMat.SetFloat(IdClock, tl.Clock);
                _mistMat.SetFloat(IdGain, gain);
            }

            if (_shardGo != null && _crystalMat != null)
            {
                float shardA = ga * SmoothStep(8.9f, 11.1f, tl.T) * quiet;
                bool showShards = shardA > 0.002f;
                if (_shardGo.activeSelf != showShards) _shardGo.SetActive(showShards);
                if (showShards)
                {
                    _crystalMat.SetFloat(IdAlpha, shardA);
                    _crystalMat.SetFloat(IdBeam, ba);
                    _crystalMat.SetFloat(IdClock, tl.Clock);
                    _crystalMat.SetFloat(IdGain, gain);
                    _crystalMat.SetVector(IdSkylightWorld, new Vector4(skyW.x, skyW.y, skyW.z, 0f));
                }
            }

            if (_moteGo != null && _moteMat != null)
            {
                float moteA = ba * 0.65f * quiet;
                bool showMotes = moteA > 0.002f;
                if (_moteGo.activeSelf != showMotes) _moteGo.SetActive(showMotes);
                if (showMotes)
                {
                    _moteMat.SetFloat(IdClock, tl.Clock);
                    _moteMat.SetFloat(IdGain, moteA * gain);
                }
            }
        }

        public void Dispose()
        {
            if (_rockMat != null) UnityEngine.Object.Destroy(_rockMat);
            if (_apertureMat != null) UnityEngine.Object.Destroy(_apertureMat);
            if (_beamOuterMat != null) UnityEngine.Object.Destroy(_beamOuterMat);
            if (_beamInnerMat != null) UnityEngine.Object.Destroy(_beamInnerMat);
            if (_mistMat != null) UnityEngine.Object.Destroy(_mistMat);
            if (_crystalMat != null) UnityEngine.Object.Destroy(_crystalMat);
            if (_moteMat != null) UnityEngine.Object.Destroy(_moteMat);
            for (int i = 0; i < _meshes.Count; i++)
                if (_meshes[i] != null) UnityEngine.Object.Destroy(_meshes[i]);
            _meshes.Clear();
            if (_root != null) UnityEngine.Object.Destroy(_root);
        }

        // ==================== EXACT grotto.js PROCEDURAL GEOMETRY ====================

        private static float Hash3(float x, float y, float z)
        {
            float n = Mathf.Sin(x * 127.1f + y * 311.7f + z * 74.7f) * 43758.5453123f;
            return n - Mathf.Floor(n);
        }

        private static float Noise3(float x, float y, float z)
        {
            float ix = Mathf.Floor(x), iy = Mathf.Floor(y), iz = Mathf.Floor(z);
            float fx = x - ix, fy = y - iy, fz = z - iz;
            fx = fx * fx * (3f - 2f * fx);
            fy = fy * fy * (3f - 2f * fy);
            fz = fz * fz * (3f - 2f * fz);
            float n000 = Hash3(ix, iy, iz), n100 = Hash3(ix + 1, iy, iz);
            float n010 = Hash3(ix, iy + 1, iz), n110 = Hash3(ix + 1, iy + 1, iz);
            float n001 = Hash3(ix, iy, iz + 1), n101 = Hash3(ix + 1, iy, iz + 1);
            float n011 = Hash3(ix, iy + 1, iz + 1), n111 = Hash3(ix + 1, iy + 1, iz + 1);
            float nx00 = n000 + (n100 - n000) * fx;
            float nx10 = n010 + (n110 - n010) * fx;
            float nx01 = n001 + (n101 - n001) * fx;
            float nx11 = n011 + (n111 - n011) * fx;
            float nxy0 = nx00 + (nx10 - nx00) * fy;
            float nxy1 = nx01 + (nx11 - nx01) * fy;
            return nxy0 + (nxy1 - nxy0) * fz;
        }

        private static float Fbm3(float x, float y, float z) =>
            0.52f * Noise3(x, y, z)
          + 0.31f * Noise3(x * 2.17f + 13.7f, y * 2.17f, z * 2.17f)
          + 0.17f * Noise3(x * 4.4f, y * 4.4f + 7.1f, z * 4.4f);

        private static float Ridged3(float x, float y, float z)
        {
            float a = 1f - Mathf.Abs(Noise3(x, y, z) * 2f - 1f);
            float b = 1f - Mathf.Abs(Noise3(x * 2.3f + 5.1f, y * 2.3f, z * 2.3f) * 2f - 1f);
            return a * a * 0.65f + b * b * 0.35f;
        }

        private static Mesh BuildOverheadSkylightRimMesh(Func<float> rng)
        {
            var baseDirs = BuildSubdividedIcosahedronTriangles(subdivisions: 2);
            var verts = new List<Vector3>(12 * baseDirs.Count);
            var tris = new List<int>(12 * baseDirs.Count);

            const int rimRocks = 12;
            for (int i = 0; i < rimRocks; i++)
            {
                float a = (i / (float)rimRocks) * Mathf.PI * 2f + (rng() - 0.5f) * 0.14f;
                float rx = 1.42f + 0.22f * Mathf.Sin(a * 3f) + rng() * 0.18f;
                float rz = 1.05f + 0.16f * Mathf.Cos(a * 2f) + rng() * 0.16f;
                float cx = SkylightPosUnity.x + Mathf.Cos(a) * rx;
                float cy = SkylightPosUnity.y + 0.38f + Mathf.Max(-0.12f, Mathf.Sin(a) * 0.22f) + rng() * 0.24f;
                // Mirror RH z offset into Unity LH
                float cz = SkylightPosUnity.z - Mathf.Sin(a) * rz;

                Vector3 sc = new Vector3(0.62f + rng() * 0.42f, 0.38f + rng() * 0.26f, 0.56f + rng() * 0.36f);
                Quaternion rot = Quaternion.Euler(rng() * 180f, rng() * 180f, rng() * 180f);
                Matrix4x4 m = Matrix4x4.TRS(new Vector3(cx, cy, cz), rot, sc);
                float seed = i * 3.7f + 1.2f;

                int startV = verts.Count;
                for (int k = 0; k < baseDirs.Count; k++)
                {
                    Vector3 d = baseDirs[k];
                    float r = Ridged3(d.x * 1.45f + seed, d.y * 1.45f - seed * 0.7f, d.z * 1.45f + seed * 0.4f);
                    float f = Fbm3(d.x * 2.4f - seed, d.y * 2.4f, d.z * 2.4f + seed);
                    float disp = 0.68f + 0.42f * r + 0.20f * (f - 0.5f);
                    verts.Add(m.MultiplyPoint3x4(d * disp));
                    tris.Add(startV + k);
                }
            }

            var mesh = new Mesh { name = "GrottoOverheadSkylightRim" };
            mesh.SetVertices(verts);
            mesh.SetTriangles(tris, 0);
            mesh.RecalculateNormals();
            mesh.bounds = new Bounds(SkylightPosUnity, Vector3.one * 20f);
            return mesh;
        }

        private static List<Vector3> BuildSubdividedIcosahedronTriangles(int subdivisions)
        {
            float t = (1f + Mathf.Sqrt(5f)) * 0.5f;
            Vector3[] v =
            {
                new Vector3(-1,  t,  0).normalized, new Vector3( 1,  t,  0).normalized,
                new Vector3(-1, -t,  0).normalized, new Vector3( 1, -t,  0).normalized,
                new Vector3( 0, -1,  t).normalized, new Vector3( 0,  1,  t).normalized,
                new Vector3( 0, -1, -t).normalized, new Vector3( 0,  1, -t).normalized,
                new Vector3( t,  0, -1).normalized, new Vector3( t,  0,  1).normalized,
                new Vector3(-t,  0, -1).normalized, new Vector3(-t,  0,  1).normalized
            };
            int[] idx =
            {
                0,11,5, 0,5,1, 0,1,7, 0,7,10, 0,10,11,
                1,5,9, 5,11,4, 11,10,2, 10,7,6, 7,1,8,
                3,9,4, 3,4,2, 3,2,6, 3,6,8, 3,8,9,
                4,9,5, 2,4,11, 6,2,10, 8,6,7, 9,8,1
            };
            var list = new List<Vector3>(idx.Length);
            for (int i = 0; i < idx.Length; i += 3)
            {
                list.Add(v[idx[i]]); list.Add(v[idx[i + 2]]); list.Add(v[idx[i + 1]]);
            }
            for (int s = 0; s < subdivisions; s++)
            {
                var next = new List<Vector3>(list.Count * 4);
                for (int i = 0; i < list.Count; i += 3)
                {
                    Vector3 a = list[i], b = list[i + 1], c = list[i + 2];
                    Vector3 ab = (a + b).normalized, bc = (b + c).normalized, ca = (c + a).normalized;
                    next.Add(a); next.Add(ab); next.Add(ca);
                    next.Add(b); next.Add(bc); next.Add(ab);
                    next.Add(c); next.Add(ca); next.Add(bc);
                    next.Add(ab); next.Add(bc); next.Add(ca);
                }
                list = next;
            }
            return list;
        }

        private static Mesh BuildQuadMesh(float w, float h)
        {
            float hw = w * 0.5f, hh = h * 0.5f;
            var mesh = new Mesh { name = "GrottoApertureQuad" };
            mesh.vertices = new[] { new Vector3(-hw, -hh, 0), new Vector3(hw, -hh, 0), new Vector3(hw, hh, 0), new Vector3(-hw, hh, 0) };
            mesh.uv = new[] { new Vector2(0, 0), new Vector2(1, 0), new Vector2(1, 1), new Vector2(0, 1) };
            mesh.triangles = new[] { 0, 1, 2, 0, 2, 3 };
            mesh.RecalculateNormals();
            return mesh;
        }

        private static Mesh BuildOpenFrustumMesh(float rTop, float rBot, float height, int segs)
        {
            var verts = new Vector3[(segs + 1) * 2];
            var norms = new Vector3[(segs + 1) * 2];
            var uvs = new Vector2[(segs + 1) * 2];
            var tris = new int[segs * 6];
            float halfH = height * 0.5f;
            float slope = (rBot - rTop) / height;

            for (int i = 0; i <= segs; i++)
            {
                float u = i / (float)segs;
                float a = u * Mathf.PI * 2f;
                float cs = Mathf.Cos(a), sn = Mathf.Sin(a);
                Vector3 n = new Vector3(cs, slope, sn).normalized;

                int vBot = i * 2;
                int vTop = i * 2 + 1;
                verts[vBot] = new Vector3(cs * rBot, -halfH, sn * rBot);
                verts[vTop] = new Vector3(cs * rTop,  halfH, sn * rTop);
                norms[vBot] = n;
                norms[vTop] = n;
                uvs[vBot] = new Vector2(u, 0f);
                uvs[vTop] = new Vector2(u, 1f);

                if (i < segs)
                {
                    int t = i * 6;
                    tris[t + 0] = vBot; tris[t + 1] = vTop; tris[t + 2] = vBot + 2;
                    tris[t + 3] = vTop; tris[t + 4] = vTop + 2; tris[t + 5] = vBot + 2;
                }
            }
            var mesh = new Mesh { name = "GrottoSunbeamFrustum" };
            mesh.vertices = verts;
            mesh.normals = norms;
            mesh.uv = uvs;
            mesh.triangles = tris;
            mesh.bounds = new Bounds(Vector3.zero, new Vector3(rBot * 2.5f, height * 1.4f, rBot * 2.5f));
            return mesh;
        }

        private static Mesh BuildFloorMistMesh(int count, Func<float> rng)
        {
            int[] order = { 0, 7, 3, 10, 5, 12, 1, 8, 4, 11, 2, 9, 6, 13 };
            var puffs = new Vector4[count];
            var seeds = new float[count];
            for (int i = 0; i < count; i++)
            {
                float frac = i / (float)(count - 1);
                float spread = (frac - 0.5f) * 5.2f + (rng() - 0.5f) * 0.8f;
                int dst = order[i % order.Length];
                float zRh = -1.2f + rng() * 3.4f;
                puffs[dst] = new Vector4(spread, 0.06f + frac * 0.74f + (rng() - 0.5f) * 0.06f, -zRh, 2.6f + rng() * 1.7f);
                seeds[dst] = rng();
            }

            var verts = new Vector3[count * 4];
            var uv0 = new Vector2[count * 4];
            var uv1 = new List<Vector4>(count * 4);
            var uv2 = new List<Vector2>(count * 4);
            var tris = new int[count * 6];

            for (int i = 0; i < count; i++)
            {
                int b = i * 4;
                verts[b + 0] = new Vector3(-0.5f, -0.5f, 0f);
                verts[b + 1] = new Vector3( 0.5f, -0.5f, 0f);
                verts[b + 2] = new Vector3( 0.5f,  0.5f, 0f);
                verts[b + 3] = new Vector3(-0.5f,  0.5f, 0f);
                uv0[b + 0] = new Vector2(0f, 0f);
                uv0[b + 1] = new Vector2(1f, 0f);
                uv0[b + 2] = new Vector2(1f, 1f);
                uv0[b + 3] = new Vector2(0f, 1f);
                for (int k = 0; k < 4; k++)
                {
                    uv1.Add(puffs[i]);
                    uv2.Add(new Vector2(seeds[i], 0f));
                }
                int t = i * 6;
                tris[t + 0] = b + 0; tris[t + 1] = b + 1; tris[t + 2] = b + 2;
                tris[t + 3] = b + 0; tris[t + 4] = b + 2; tris[t + 5] = b + 3;
            }
            var mesh = new Mesh { name = "GrottoFloorMistStrata" };
            mesh.vertices = verts;
            mesh.uv = uv0;
            mesh.SetUVs(1, uv1);
            mesh.SetUVs(2, uv2);
            mesh.triangles = tris;
            mesh.bounds = new Bounds(new Vector3(0f, 0.5f, 0f), Vector3.one * 20f);
            return mesh;
        }

        private static Mesh BuildCrystalShardsBatchMesh(int count, Func<float> rng)
        {
            // Single faceted elongated octahedron (detail=1 -> 32 triangles -> 96 vertices)
            Vector3[] octV = {
                new(1,0,0), new(-1,0,0), new(0,1,0), new(0,-1,0), new(0,0,1), new(0,0,-1)
            };
            int[] octIdx = {
                0,2,4, 0,4,3, 0,3,5, 0,5,2,
                1,4,2, 1,3,4, 1,5,3, 1,2,5
            };
            var baseTris = new List<Vector3>(96);
            for (int i = 0; i < octIdx.Length; i += 3)
            {
                Vector3 a = octV[octIdx[i]], b = octV[octIdx[i + 1]], c = octV[octIdx[i + 2]];
                Vector3 ab = (a + b).normalized, bc = (b + c).normalized, ca = (c + a).normalized;
                baseTris.Add(a); baseTris.Add(ab); baseTris.Add(ca);
                baseTris.Add(b); baseTris.Add(bc); baseTris.Add(ab);
                baseTris.Add(c); baseTris.Add(ca); baseTris.Add(bc);
                baseTris.Add(ab); baseTris.Add(bc); baseTris.Add(ca);
            }
            for (int i = 0; i < baseTris.Count; i++)
            {
                Vector3 p = baseTris[i];
                float taper = 1f - 0.35f * Mathf.Abs(p.y);
                p.y *= p.y > 0f ? 1.85f : 1.35f;
                p.x *= 0.62f * taper;
                p.z *= 0.48f * taper;
                baseTris[i] = p;
            }
            var baseNorms = new Vector3[baseTris.Count];
            for (int i = 0; i < baseTris.Count; i += 3)
            {
                Vector3 n = Vector3.Cross(baseTris[i + 1] - baseTris[i], baseTris[i + 2] - baseTris[i]).normalized;
                baseNorms[i] = baseNorms[i + 1] = baseNorms[i + 2] = n;
            }

            int vPer = baseTris.Count;
            var verts = new List<Vector3>(count * vPer);
            var norms = new List<Vector3>(count * vPer);
            var uv1 = new List<Vector4>(count * vPer);
            var uv2 = new List<Vector4>(count * vPer);
            var tris = new List<int>(count * vPer);

            for (int i = 0; i < count; i++)
            {
                float ang = (i / (float)count) * Mathf.PI * 2f + (rng() - 0.5f) * 0.3f;
                float rx = 0.86f + rng() * 2.15f;
                float ry = 0.45f + rng() * 1.15f;
                float x = Mathf.Cos(ang) * rx;
                float y = 1.42f + Mathf.Sin(ang) * ry * 0.72f;
                float zRh = 0.35f + rng() * 1.95f;
                if (Mathf.Abs(x) < 0.72f && Mathf.Abs(y - 1.42f) < 0.75f && zRh > 0.65f)
                    x = x < 0f ? -0.92f : 0.92f;
                y = Mathf.Clamp(y, 0.55f, 2.55f);
                float sc = 0.032f + Mathf.Pow(rng(), 1.4f) * 0.054f;

                Vector4 anchor = new Vector4(x, y, -zRh, sc);
                Vector4 spin = new Vector4(
                    rng(),
                    (rng() - 0.5f) * 0.42f,
                    (rng() > 0.5f ? 1f : -1f) * (0.24f + rng() * 0.36f),
                    0.038f + rng() * 0.055f);

                int startV = verts.Count;
                for (int k = 0; k < vPer; k++)
                {
                    verts.Add(baseTris[k]);
                    norms.Add(baseNorms[k]);
                    uv1.Add(anchor);
                    uv2.Add(spin);
                    tris.Add(startV + k);
                }
            }

            var mesh = new Mesh { name = "GrottoIridescentCrystals" };
            mesh.SetVertices(verts);
            mesh.SetNormals(norms);
            mesh.SetUVs(1, uv1);
            mesh.SetUVs(2, uv2);
            mesh.SetTriangles(tris, 0);
            mesh.bounds = new Bounds(new Vector3(0f, 1.5f, -1f), Vector3.one * 12f);
            return mesh;
        }

        private static Mesh BuildSunbeamMotesMesh(int count, Func<float> rng)
        {
            var verts = new Vector3[count * 4];
            var uv0 = new Vector2[count * 4];
            var seeds = new List<Vector4>(count * 4);
            var tris = new int[count * 6];
            Vector2[] corners = { new(-1, -1), new(1, -1), new(1, 1), new(-1, 1) };

            for (int i = 0; i < count; i++)
            {
                float a = rng() * Mathf.PI * 2f;
                float r = Mathf.Sqrt(rng()) * 1.55f;
                Vector3 anchor = new Vector3(Mathf.Cos(a) * r, 0.4f + rng() * 2.6f, -0.55f + Mathf.Sin(a) * r * 0.75f);
                Vector4 seed = new Vector4(rng(), 0.5f + rng() * 0.7f, 0.006f + rng() * 0.011f, rng());
                int b = i * 4;
                for (int c = 0; c < 4; c++)
                {
                    verts[b + c] = anchor;
                    uv0[b + c] = corners[c];
                    seeds.Add(seed);
                }
                int t = i * 6;
                tris[t + 0] = b + 0; tris[t + 1] = b + 1; tris[t + 2] = b + 2;
                tris[t + 3] = b + 0; tris[t + 4] = b + 2; tris[t + 5] = b + 3;
            }
            var mesh = new Mesh { name = "GrottoSunbeamDustMotes" };
            mesh.vertices = verts;
            mesh.uv = uv0;
            mesh.SetUVs(1, seeds);
            mesh.triangles = tris;
            mesh.bounds = new Bounds(new Vector3(0f, 1.5f, -0.5f), Vector3.one * 8f);
            return mesh;
        }
    }
}

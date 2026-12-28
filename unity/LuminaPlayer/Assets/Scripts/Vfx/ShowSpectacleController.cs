using System;
using Lumina.Core;
using Lumina.Rendering;
using UnityEngine;

namespace Lumina.Vfx
{
    /// <summary>
    /// Native URP recreation of LUMINA Premiere spectacle effects:
    /// - Interactive Star Core (golden core + 3 counter-rotating rings + launch flight into actor)
    /// - Volumetric Follow Shaft spotlight cone
    /// - Stage Floor Sigil + interactive radial Wave Ripples
    /// - Orbiting Particle Swarm driven by ShowBlueprint curves.particleDensity & motif
    /// </summary>
    public sealed class ShowSpectacleController : MonoBehaviour
    {
        public Shader followShaftShader;
        public Shader floorSigilShader;
        public Transform stageRoot;
        public GaussianSplatRenderer actorRenderer;

        public GameObject StarCoreObject { get; private set; }
        public bool StarCoreInteractive { get; private set; }
        public double? IgnitedAtSec { get; private set; }
        public float TwilightSkyAlpha { get; private set; }

        private Transform _starCoreRoot;
        private Transform[] _starRings;
        private Material _starMat;

        private GameObject _followShaftGo;
        private Material _followShaftMat;

        private GameObject _floorSigilGo;
        private Material _floorSigilMat;

        private ParticleSystem _swarmPs;
        private ParticleSystem.Particle[] _particles;
        private Vector4[] _particleSeeds;
        private Material _swarmMat;
        private string _activeMotif = "default";

        private Vector3 _rippleOrigin;
        private float _rippleAge = 99f;
        private float _pulseBoost;

        private static readonly int IdHue = Shader.PropertyToID("_Hue");
        private static readonly int IdIntensity = Shader.PropertyToID("_Intensity");
        private static readonly int IdScoreTime = Shader.PropertyToID("_ScoreTime");
        private static readonly int IdClimax = Shader.PropertyToID("_Climax");
        private static readonly int IdOverhead = Shader.PropertyToID("_Overhead");
        private static readonly int IdClock = Shader.PropertyToID("_Clock");
        private static readonly int IdRippleOrigin = Shader.PropertyToID("_RippleOrigin");
        private static readonly int IdRippleAge = Shader.PropertyToID("_RippleAge");

        private void Awake()
        {
            if (followShaftShader == null) followShaftShader = Shader.Find("Lumina/FollowShaft");
            if (floorSigilShader == null) floorSigilShader = Shader.Find("Lumina/FloorSigil");
            BuildVisuals();
        }

        private void OnDestroy()
        {
            if (_starMat != null) Destroy(_starMat);
            if (_followShaftMat != null) Destroy(_followShaftMat);
            if (_floorSigilMat != null) Destroy(_floorSigilMat);
            if (_swarmMat != null) Destroy(_swarmMat);
        }

        public void SetVisible(bool visible)
        {
            if (!visible)
            {
                if (_starCoreRoot != null) _starCoreRoot.gameObject.SetActive(false);
                if (_followShaftGo != null) _followShaftGo.SetActive(false);
                if (_floorSigilGo != null) _floorSigilGo.SetActive(false);
                if (_swarmPs != null) _swarmPs.Clear();
            }
        }

        public void ResetShow(ShowBlueprintModel blueprint)
        {
            IgnitedAtSec = null;
            _rippleAge = 99f;
            _pulseBoost = 0f;
            _activeMotif = blueprint != null && blueprint.Effects.TryGetValue("particle-swarm", out var sw)
                ? (sw.Motif ?? "default")
                : "default";

            Color gold = blueprint != null
                ? new Color(blueprint.Gold.X, blueprint.Gold.Y, blueprint.Gold.Z, 1f)
                : new Color(1f, 0.65f, 0.25f, 1f);
            if (_starMat != null) _starMat.color = gold * 1.25f;
            if (_followShaftMat != null) _followShaftMat.SetColor(IdHue, gold);
            if (_floorSigilMat != null) _floorSigilMat.SetColor(IdHue, gold);
            if (_swarmMat != null) _swarmMat.color = gold;
        }

        public bool TryIgniteStarCore(double showTime)
        {
            if (!StarCoreInteractive || IgnitedAtSec.HasValue) return false;
            IgnitedAtSec = showTime;
            _pulseBoost = 1.0f;
            Vector3 target = actorRenderer != null ? actorRenderer.transform.position : Vector3.zero;
            TriggerWaveRipple(target);
            Debug.Log($"[Lumina.Vfx] Star Core ignited at t={showTime:F2}s");
            return true;
        }

        public void TriggerWaveRipple(Vector3 worldPos)
        {
            _rippleOrigin = worldPos;
            _rippleAge = 0f;
            _pulseBoost = Mathf.Max(_pulseBoost, 0.85f);
        }

        public void UpdateSpectacle(ShowBlueprintModel blueprint, PresentationLine line, CueSample cue, double showTime, float dt, OpeningFrameState opening = default, ActionCouplingState coupling = default)
        {
            _rippleAge += dt;
            _pulseBoost = Mathf.MoveTowards(_pulseBoost, 0f, dt * 1.4f);

            if (opening.InStandby || opening.StageReveal <= 0.01f && !opening.AllowStarCore)
            {
                SetVisible(false);
                TwilightSkyAlpha = 0f;
                StarCoreInteractive = false;
                return;
            }

            Color gold = blueprint != null
                ? new Color(blueprint.Gold.X, blueprint.Gold.Y, blueprint.Gold.Z, 1f)
                : new Color(1f, 0.65f, 0.25f, 1f);
            Color tint = blueprint != null
                ? new Color(blueprint.Tint.X, blueprint.Tint.Y, blueprint.Tint.Z, 1f)
                : Color.white;

            Vector3 actorPos = actorRenderer != null ? actorRenderer.transform.position : Vector3.zero;
            float beatPulse = 0.5f + 0.5f * Mathf.Sin((float)(showTime * (line?.Bpm ?? 120.0) / 60.0 * Math.PI * 2.0));
            float actionPulse = Mathf.Max(
                coupling.TideRingPulse * 0.75f,
                Mathf.Max(coupling.ObservatoryAlignMix * 0.65f,
                    Mathf.Max(coupling.LiftWeight * 0.5f, Mathf.Max(coupling.SleeveWeight * 0.35f, coupling.OpenWeight * 0.55f))));
            float combinedPulse = Mathf.Clamp01(beatPulse * 0.35f + _pulseBoost + actionPulse);

            // 1. Twilight Sky alpha (disabled during prologues & natural reveals)
            TwilightSkyAlpha = opening.AllowTwilightSky
                ? EvaluateEffectOpacity(blueprint, "twilight-sky", showTime, defaultWhenMissing: 0f)
                : 0f;

            // 2. Interactive Star Core (only in statue-awaken short form)
            if (opening.AllowStarCore)
            {
                UpdateStarCore(blueprint, line, showTime, actorPos, gold);
            }
            else
            {
                StarCoreInteractive = false;
                if (_starCoreRoot != null && _starCoreRoot.gameObject.activeSelf)
                    _starCoreRoot.gameObject.SetActive(false);
            }

            // 3. Follow Shaft volumetric spotlight (ONLY when ShowBlueprint enables it or spotlight-reveal / theatre-lights)
            if (_followShaftGo != null && _followShaftMat != null)
            {
                float baseShaft = EvaluateEffectOpacity(blueprint, "follow-shaft", showTime, defaultWhenMissing: 0f) * opening.StageReveal;
                float shaftOp = Mathf.Max(baseShaft, opening.SpotlightBoost);
                bool showShaft = shaftOp > 0.01f;
                if (_followShaftGo.activeSelf != showShaft) _followShaftGo.SetActive(showShaft);
                if (showShaft)
                {
                    _followShaftGo.transform.position = actorPos + new Vector3(0f, 2.65f, 0.15f);
                    if (Camera.main != null)
                    {
                        Vector3 toCam = Camera.main.transform.position - _followShaftGo.transform.position;
                        toCam.y = 0f;
                        if (toCam.sqrMagnitude > 1e-4f)
                            _followShaftGo.transform.rotation = Quaternion.LookRotation(-toCam.normalized, Vector3.up);
                    }
                    _followShaftMat.SetFloat(IdIntensity, shaftOp * (0.6f + 0.25f * combinedPulse));
                    _followShaftMat.SetFloat(IdScoreTime, (float)showTime);
                    _followShaftMat.SetFloat(IdClimax, cue.Act >= 3 ? 1f : 0f);
                    _followShaftMat.SetFloat(IdOverhead, (opening.OverheadShaft || blueprint?.StageId == "neon-arena") ? 1f : 0f);
                }
            }

            // 4. Floor Sigil + Interactive Wave Ripples (ONLY when ShowBlueprint enables floor-sigil or ripple triggered)
            if (_floorSigilGo != null && _floorSigilMat != null)
            {
                float sigilOp = EvaluateEffectOpacity(blueprint, "floor-sigil", showTime, defaultWhenMissing: 0f) * opening.StageReveal;
                bool active = sigilOp > 0.01f || _rippleAge < 1.85f;
                if (_floorSigilGo.activeSelf != active) _floorSigilGo.SetActive(active);
                if (active)
                {
                    _floorSigilGo.transform.position = new Vector3(actorPos.x, actorPos.y + 0.015f, actorPos.z);
                    _floorSigilMat.SetFloat(IdIntensity, sigilOp * (0.85f + 0.25f * combinedPulse));
                    _floorSigilMat.SetFloat(IdClock, (float)showTime);
                    _floorSigilMat.SetVector(IdRippleOrigin, new Vector4(_rippleOrigin.x, _rippleOrigin.y, _rippleOrigin.z, 0f));
                    _floorSigilMat.SetFloat(IdRippleAge, _rippleAge);
                }
            }

            // 5. Orbiting Particle Swarm
            UpdateParticleSwarm(blueprint, showTime, actorPos, gold, combinedPulse * opening.StageReveal);

            // 6. Drive Stage Lighting uniforms on the Gaussian actor
            if (actorRenderer != null)
            {
                actorRenderer.stageClock = (float)showTime;
                actorRenderer.stagePulse = Mathf.Clamp01(combinedPulse + opening.RimBoost * 0.4f);
                actorRenderer.stageTint = tint;
                actorRenderer.stageGold = gold;
                actorRenderer.fxClock = (float)showTime;
            }
        }

        private void UpdateStarCore(ShowBlueprintModel bp, PresentationLine line, double showTime, Vector3 actorPos, Color gold)
        {
            if (_starCoreRoot == null) return;
            ShowEffectEntry core = null;
            bp?.Effects.TryGetValue("star-core", out core);

            bool enabled = core != null && core.Enabled && core.Intensity > 0.01f &&
                           (line == null || (line.IntroDuration <= 0.0 && line.EntryMode == "statue-awaken"));
            if (!enabled || showTime <= core.StartSec)
            {
                StarCoreInteractive = false;
                if (_starCoreRoot.gameObject.activeSelf) _starCoreRoot.gameObject.SetActive(false);
                return;
            }

            bool allowIgnite = bp?.Interactions?.AllowIgnite ?? true;
            double cutoff = core.EndSec;
            double launch = (allowIgnite && IgnitedAtSec.HasValue && IgnitedAtSec.Value >= core.StartSec && IgnitedAtSec.Value <= cutoff)
                ? IgnitedAtSec.Value
                : cutoff;
            double landing = Math.Min(launch + 1.2, (line?.AwakenAtSec ?? 6.0) - 0.15);
            double age = showTime - landing;

            if (age >= 0.45)
            {
                StarCoreInteractive = false;
                if (_starCoreRoot.gameObject.activeSelf) _starCoreRoot.gameObject.SetActive(false);
                return;
            }

            StarCoreInteractive = allowIgnite && showTime < launch;
            if (!_starCoreRoot.gameObject.activeSelf) _starCoreRoot.gameObject.SetActive(true);

            float flightT = Mathf.Clamp01((float)((showTime - launch) / Math.Max(0.05, landing - launch)));
            float smoothFlight = flightT * flightT * (3f - 2f * flightT);

            Vector3 hoverPos = actorPos + new Vector3(0f, 1.15f + Mathf.Sin((float)showTime * 2.4f) * 0.06f, -1.35f);
            Vector3 impactPos = actorPos + new Vector3(0f, 0.95f, 0f);
            Vector3 arcPos = Vector3.Lerp(hoverPos, impactPos, smoothFlight) + Vector3.up * (Mathf.Sin(smoothFlight * Mathf.PI) * 0.35f);
            _starCoreRoot.position = arcPos;

            float scaleFade = age > 0.0 ? Mathf.Clamp01(1f - (float)(age / 0.25)) : 1f;
            _starCoreRoot.localScale = Vector3.one * (scaleFade * (StarCoreInteractive ? (1.0f + 0.08f * Mathf.Sin((float)showTime * 5f)) : 1.0f));

            float t = (float)showTime;
            for (int i = 0; i < _starRings.Length; i++)
            {
                float dir = (i % 2 == 0) ? 1f : -1f;
                _starRings[i].localRotation = Quaternion.Euler(t * 42f * dir + i * 55f, t * 58f * -dir, i * 35f);
            }

            if (age >= 0.0 && age < 0.05 && _rippleAge > 0.3f)
            {
                TriggerWaveRipple(actorPos);
            }

            if (actorRenderer != null)
            {
                actorRenderer.fxPull = StarCoreInteractive ? 0.35f : (flightT > 0f && age < 0f ? flightT : 0f);
            }
        }

        private void UpdateParticleSwarm(ShowBlueprintModel bp, double showTime, Vector3 actorPos, Color gold, float pulse)
        {
            if (_swarmPs == null || _particles == null) return;

            float op = EvaluateEffectOpacity(bp, "particle-swarm", showTime, defaultWhenMissing: 0.7f);
            float densityCurve = bp != null ? ShowBlueprintEvaluator.EvaluateCurve(bp.ParticleDensityCurve, showTime) : 1f;
            float effectiveDensity = Mathf.Clamp01(op * densityCurve);

            int activeCount = Mathf.Clamp(Mathf.RoundToInt(_particles.Length * effectiveDensity), 0, _particles.Length);
            if (activeCount <= 0)
            {
                _swarmPs.Clear();
                return;
            }

            float t = (float)showTime;
            bool isPrism = _activeMotif == "prism";
            bool isTide = _activeMotif == "tide";
            bool isOrbit = _activeMotif == "orbit";

            for (int i = 0; i < activeCount; i++)
            {
                Vector4 seed = _particleSeeds[i];
                float a = 6.2831853f * seed.x + t * (0.25f + 0.30f * seed.z);
                float radius = 1.02f + 1.05f * seed.w;
                float cycle = Mathf.Repeat(seed.y + t * (0.09f + 0.06f * seed.x), 1f);
                float y = cycle * (2.0f + seed.z * 0.75f);
                float x = Mathf.Sin(a) * radius;
                float z = Mathf.Cos(a) * radius;

                if (isPrism) { x *= 1f + 0.38f * cycle; z *= 1f + 0.38f * cycle; }
                else if (isTide) { x += Mathf.Sin(t * 0.65f + seed.z * 6f) * 0.22f; y *= 1.3f; }
                else if (isOrbit) { y = 0.28f + radius * 0.42f + 0.42f * Mathf.Sin(a * 2f + seed.z); }

                float glint = Mathf.SmoothStep(0f, 1f, Mathf.Clamp01(cycle / 0.2f))
                            * (1f - Mathf.SmoothStep(0f, 1f, Mathf.Clamp01((cycle - 0.75f) / 0.25f)));
                Color c = Color.Lerp(gold, Color.white, glint * 0.45f);
                c.a = Mathf.Clamp01(op * glint * (0.75f + 0.35f * pulse));

                _particles[i].position = actorPos + new Vector3(x, y, z);
                _particles[i].startSize = (0.022f + 0.038f * seed.z) * (1f + 0.2f * pulse);
                _particles[i].startColor = c;
                _particles[i].remainingLifetime = 1f;
                _particles[i].startLifetime = 1f;
            }
            _swarmPs.SetParticles(_particles, activeCount);
        }

        private static float EvaluateEffectOpacity(ShowBlueprintModel bp, string type, double t, float defaultWhenMissing)
        {
            if (bp == null || bp.Effects == null || !bp.Effects.TryGetValue(type, out var fx))
                return defaultWhenMissing;
            if (!fx.Enabled || fx.Intensity <= 0f) return 0f;
            double env = MathUtil.Clamp(Math.Min(t - fx.StartSec, fx.EndSec - t) / 0.35, 0.0, 1.0);
            return (float)(env * fx.Intensity);
        }

        private void BuildVisuals()
        {
            Transform parent = stageRoot != null ? stageRoot : transform;
            var unlit = Shader.Find("Lumina/SimpleColor")
                        ?? Shader.Find("Universal Render Pipeline/Unlit")
                        ?? Shader.Find("Sprites/Default");

            // 1. Star Core (interactive collider + golden core + 3 rings)
            var starGo = new GameObject("StarCoreTarget");
            starGo.transform.SetParent(parent, false);
            _starCoreRoot = starGo.transform;
            StarCoreObject = starGo;

            var col = starGo.AddComponent<SphereCollider>();
            col.radius = 0.22f;

            if (unlit != null)
            {
                _starMat = new Material(unlit) { color = new Color(1.0f, 0.82f, 0.35f, 1f) };
                var coreMesh = GameObject.CreatePrimitive(PrimitiveType.Sphere);
                Destroy(coreMesh.GetComponent<Collider>());
                coreMesh.transform.SetParent(_starCoreRoot, false);
                coreMesh.transform.localScale = Vector3.one * 0.09f;
                coreMesh.GetComponent<Renderer>().sharedMaterial = _starMat;

                _starRings = new Transform[3];
                for (int r = 0; r < 3; r++)
                {
                    var ringHolder = new GameObject($"StarRing_{r}").transform;
                    ringHolder.SetParent(_starCoreRoot, false);
                    float rad = 0.085f + r * 0.022f;
                    const int segs = 24;
                    float segLen = 2f * Mathf.PI * rad / segs;
                    for (int i = 0; i < segs; i++)
                    {
                        float a = (i / (float)segs) * Mathf.PI * 2f;
                        var seg = GameObject.CreatePrimitive(PrimitiveType.Cube);
                        Destroy(seg.GetComponent<Collider>());
                        seg.transform.SetParent(ringHolder, false);
                        seg.transform.localPosition = new Vector3(Mathf.Cos(a) * rad, Mathf.Sin(a) * rad, 0f);
                        seg.transform.localRotation = Quaternion.Euler(0f, 0f, a * Mathf.Rad2Deg);
                        seg.transform.localScale = new Vector3(0.0045f, segLen * 1.1f, 0.0045f);
                        seg.GetComponent<Renderer>().sharedMaterial = _starMat;
                    }
                    _starRings[r] = ringHolder;
                }
            }
            starGo.SetActive(false);

            // 2. Follow Shaft Quad
            if (followShaftShader != null)
            {
                _followShaftGo = GameObject.CreatePrimitive(PrimitiveType.Quad);
                _followShaftGo.name = "FollowShaft";
                Destroy(_followShaftGo.GetComponent<Collider>());
                _followShaftGo.transform.SetParent(parent, false);
                _followShaftGo.transform.localScale = new Vector3(4.2f, 5.3f, 1f);
                _followShaftMat = new Material(followShaftShader);
                _followShaftGo.GetComponent<Renderer>().sharedMaterial = _followShaftMat;
                _followShaftGo.SetActive(false);
            }

            // 3. Floor Sigil Quad
            if (floorSigilShader != null)
            {
                _floorSigilGo = GameObject.CreatePrimitive(PrimitiveType.Quad);
                _floorSigilGo.name = "FloorSigil";
                Destroy(_floorSigilGo.GetComponent<Collider>());
                _floorSigilGo.transform.SetParent(parent, false);
                _floorSigilGo.transform.localRotation = Quaternion.Euler(90f, 0f, 0f);
                _floorSigilGo.transform.localScale = new Vector3(5.2f, 5.2f, 1f);
                _floorSigilMat = new Material(floorSigilShader);
                _floorSigilGo.GetComponent<Renderer>().sharedMaterial = _floorSigilMat;
                _floorSigilGo.SetActive(false);
            }

            // 4. Orbiting Particle Swarm (420 motes)
            const int moteCount = 420;
            var psGo = new GameObject("ParticleSwarm");
            psGo.transform.SetParent(parent, false);
            _swarmPs = psGo.AddComponent<ParticleSystem>();
            var main = _swarmPs.main;
            main.playOnAwake = false;
            main.loop = false;
            main.maxParticles = moteCount;
            main.simulationSpace = ParticleSystemSimulationSpace.World;
            var emission = _swarmPs.emission;
            emission.enabled = false;
            var shape = _swarmPs.shape;
            shape.enabled = false;

            var psr = psGo.GetComponent<ParticleSystemRenderer>();
            Shader particleShader = Shader.Find("Lumina/ParticleMote") ?? unlit;
            if (particleShader != null)
            {
                _swarmMat = new Material(particleShader) { color = new Color(1f, 0.72f, 0.28f, 1f) };
                psr.sharedMaterial = _swarmMat;
            }

            _particles = new ParticleSystem.Particle[moteCount];
            _particleSeeds = new Vector4[moteCount];
            var rng = new System.Random(2026);
            for (int i = 0; i < moteCount; i++)
            {
                _particleSeeds[i] = new Vector4(
                    (float)rng.NextDouble(),
                    (float)rng.NextDouble(),
                    (float)rng.NextDouble(),
                    (float)rng.NextDouble());
            }
        }
    }
}

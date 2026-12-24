using System;
using System.Collections.Generic;
using Lumina.Core;
using UnityEngine;

namespace Lumina.Stages
{
    /// <summary>
    /// Builds and animates ShowBlueprint v2 dynamic stage widgets:
    /// halo-ring, top-light-rig, scoreboard, crystal-shards, balloon-cluster, basketball-hoop.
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
            public TextMesh CountdownText;
        }

        private readonly List<WidgetInstance> _instances = new List<WidgetInstance>();
        private Shader _unlitShader;

        public void Clear()
        {
            for (int i = 0; i < _instances.Count; i++)
            {
                if (_instances[i].Root != null) Destroy(_instances[i].Root);
                if (_instances[i].EmissiveMat != null) Destroy(_instances[i].EmissiveMat);
            }
            _instances.Clear();
        }

        private void OnDestroy() => Clear();

        public void Rebuild(Transform parent, IReadOnlyList<ShowWidgetEntry> widgets)
        {
            Clear();
            if (parent == null || widgets == null || widgets.Count == 0) return;

            _unlitShader ??= Shader.Find("Lumina/SimpleColor")
                             ?? Shader.Find("Universal Render Pipeline/Unlit")
                             ?? Shader.Find("Sprites/Default");

            for (int i = 0; i < widgets.Count; i++)
            {
                var spec = widgets[i];
                var inst = CreateWidget(parent, spec);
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
                            w.AnimatedPart.localRotation = Quaternion.Euler(0f, 0f, t * 28f);
                            break;
                        case "crystal-shards":
                            w.AnimatedPart.localRotation = Quaternion.Euler(0f, t * 35f, 0f);
                            w.AnimatedPart.localPosition = new Vector3(0f, Mathf.Sin(t * 2.1f) * 0.08f, 0f);
                            break;
                        case "balloon-cluster":
                            w.AnimatedPart.localPosition = new Vector3(0f, Mathf.Sin(t * 1.6f) * 0.14f, 0f);
                            break;
                        case "top-light-rig":
                            w.AnimatedPart.localRotation = Quaternion.Euler(Mathf.Sin(t * 1.1f) * 14f, 0f, Mathf.Cos(t * 0.8f) * 8f);
                            break;
                    }
                }

                if (w.EmissiveMat != null)
                {
                    float pulse = 0.85f + 0.15f * Mathf.Sin(t * 3.0f);
                    Color c = w.BaseColor * (w.Spec.Intensity * (float)env * pulse);
                    c.a = (float)env;
                    w.EmissiveMat.color = c;
                }

                if (w.CountdownText != null)
                {
                    double endAt = w.Spec.CountdownSec.HasValue
                        ? w.Spec.AppearSec + w.Spec.CountdownSec.Value
                        : totalDuration;
                    int rem = Math.Max(0, (int)Math.Ceiling(endAt - showTime));
                    w.CountdownText.text = $"{rem / 60:00}:{rem % 60:00}";
                }
            }
        }

        private WidgetInstance CreateWidget(Transform parent, ShowWidgetEntry spec)
        {
            var root = new GameObject($"Widget_{spec.Type}_{spec.Id}");
            root.transform.SetParent(parent, false);
            Float3 pos = MathUtil.StageRhToUnityLh(spec.Position);
            root.transform.localPosition = new Vector3(pos.X, pos.Y, pos.Z);
            root.transform.localRotation = Quaternion.Euler(0f, MathUtil.StageYawRhToUnityDegrees(spec.Yaw), 0f);
            root.transform.localScale = Vector3.one * Mathf.Max(0.05f, spec.Scale);

            var baseColor = new Color(spec.Color.X, spec.Color.Y, spec.Color.Z, 1f);
            var mat = new Material(_unlitShader) { color = baseColor };

            var inst = new WidgetInstance
            {
                Spec = spec,
                Root = root,
                EmissiveMat = mat,
                BaseColor = baseColor
            };

            switch (spec.Type)
            {
                case "halo-ring":
                    inst.AnimatedPart = BuildRing(root.transform, mat, radius: 1.0f, segments: 40, tube: 0.035f);
                    break;
                case "top-light-rig":
                    inst.AnimatedPart = BuildTopLightRig(root.transform, mat);
                    break;
                case "scoreboard":
                    inst.CountdownText = BuildScoreboard(root.transform, mat, baseColor);
                    break;
                case "crystal-shards":
                    inst.AnimatedPart = BuildCrystalCluster(root.transform, mat);
                    break;
                case "balloon-cluster":
                    inst.AnimatedPart = BuildBalloonCluster(root.transform, mat);
                    break;
                case "basketball-hoop":
                    BuildBasketballHoop(root.transform, mat);
                    break;
                default:
                    var fallback = GameObject.CreatePrimitive(PrimitiveType.Cube);
                    Destroy(fallback.GetComponent<Collider>());
                    fallback.transform.SetParent(root.transform, false);
                    fallback.transform.localScale = Vector3.one * 0.25f;
                    fallback.GetComponent<Renderer>().sharedMaterial = mat;
                    inst.AnimatedPart = fallback.transform;
                    break;
            }
            return inst;
        }

        private static Transform BuildRing(Transform parent, Material mat, float radius, int segments, float tube)
        {
            var holder = new GameObject("Ring").transform;
            holder.SetParent(parent, false);
            float segLen = 2f * Mathf.PI * radius / segments;
            for (int i = 0; i < segments; i++)
            {
                float a = (i / (float)segments) * Mathf.PI * 2f;
                var seg = GameObject.CreatePrimitive(PrimitiveType.Cube);
                Destroy(seg.GetComponent<Collider>());
                seg.transform.SetParent(holder, false);
                seg.transform.localPosition = new Vector3(Mathf.Cos(a) * radius, Mathf.Sin(a) * radius, 0f);
                seg.transform.localRotation = Quaternion.Euler(0f, 0f, a * Mathf.Rad2Deg);
                seg.transform.localScale = new Vector3(tube, segLen * 1.08f, tube);
                seg.GetComponent<Renderer>().sharedMaterial = mat;
            }
            return holder;
        }

        private static Transform BuildTopLightRig(Transform parent, Material mat)
        {
            var truss = GameObject.CreatePrimitive(PrimitiveType.Cube);
            Destroy(truss.GetComponent<Collider>());
            truss.transform.SetParent(parent, false);
            truss.transform.localScale = new Vector3(3.2f, 0.08f, 0.12f);
            truss.GetComponent<Renderer>().sharedMaterial = mat;

            var lamps = new GameObject("Lamps").transform;
            lamps.SetParent(parent, false);
            for (int i = -2; i <= 2; i++)
            {
                var lamp = GameObject.CreatePrimitive(PrimitiveType.Cylinder);
                Destroy(lamp.GetComponent<Collider>());
                lamp.transform.SetParent(lamps, false);
                lamp.transform.localPosition = new Vector3(i * 0.65f, -0.14f, 0f);
                lamp.transform.localScale = new Vector3(0.14f, 0.12f, 0.14f);
                lamp.GetComponent<Renderer>().sharedMaterial = mat;
            }
            return lamps;
        }

        private static TextMesh BuildScoreboard(Transform parent, Material mat, Color accent)
        {
            var frame = GameObject.CreatePrimitive(PrimitiveType.Cube);
            Destroy(frame.GetComponent<Collider>());
            frame.transform.SetParent(parent, false);
            frame.transform.localScale = new Vector3(1.8f, 0.72f, 0.08f);
            frame.GetComponent<Renderer>().sharedMaterial = mat;

            var textGo = new GameObject("Countdown");
            textGo.transform.SetParent(parent, false);
            textGo.transform.localPosition = new Vector3(0f, 0f, -0.06f);
            var tm = textGo.AddComponent<TextMesh>();
            tm.text = "00:28";
            tm.fontSize = 64;
            tm.characterSize = 0.045f;
            tm.anchor = TextAnchor.MiddleCenter;
            tm.alignment = TextAlignment.Center;
            tm.color = Color.Lerp(accent, Color.white, 0.6f);
            return tm;
        }

        private static Transform BuildCrystalCluster(Transform parent, Material mat)
        {
            var holder = new GameObject("Crystals").transform;
            holder.SetParent(parent, false);
            for (int i = 0; i < 6; i++)
            {
                float a = i * Mathf.PI / 3f;
                var shard = GameObject.CreatePrimitive(PrimitiveType.Cube);
                Destroy(shard.GetComponent<Collider>());
                shard.transform.SetParent(holder, false);
                shard.transform.localPosition = new Vector3(Mathf.Cos(a) * 0.25f, (i % 2) * 0.15f, Mathf.Sin(a) * 0.25f);
                shard.transform.localRotation = Quaternion.Euler(20f * i, a * Mathf.Rad2Deg, 35f);
                shard.transform.localScale = new Vector3(0.11f, 0.42f, 0.11f);
                shard.GetComponent<Renderer>().sharedMaterial = mat;
            }
            return holder;
        }

        private static Transform BuildBalloonCluster(Transform parent, Material mat)
        {
            var holder = new GameObject("Balloons").transform;
            holder.SetParent(parent, false);
            Vector3[] offsets = {
                new Vector3(0f, 0.35f, 0f),
                new Vector3(-0.22f, 0.15f, 0.12f),
                new Vector3(0.24f, 0.20f, -0.10f),
                new Vector3(0.05f, -0.05f, 0.18f)
            };
            for (int i = 0; i < offsets.Length; i++)
            {
                var b = GameObject.CreatePrimitive(PrimitiveType.Sphere);
                Destroy(b.GetComponent<Collider>());
                b.transform.SetParent(holder, false);
                b.transform.localPosition = offsets[i];
                b.transform.localScale = Vector3.one * (0.28f - i * 0.02f);
                b.GetComponent<Renderer>().sharedMaterial = mat;
            }
            return holder;
        }

        private static void BuildBasketballHoop(Transform parent, Material mat)
        {
            var board = GameObject.CreatePrimitive(PrimitiveType.Cube);
            Destroy(board.GetComponent<Collider>());
            board.transform.SetParent(parent, false);
            board.transform.localScale = new Vector3(1.2f, 0.85f, 0.05f);
            board.GetComponent<Renderer>().sharedMaterial = mat;
            var rim = BuildRing(parent, mat, radius: 0.23f, segments: 20, tube: 0.025f);
            rim.localPosition = new Vector3(0f, -0.18f, -0.26f);
            rim.localRotation = Quaternion.Euler(90f, 0f, 0f);
        }
    }
}

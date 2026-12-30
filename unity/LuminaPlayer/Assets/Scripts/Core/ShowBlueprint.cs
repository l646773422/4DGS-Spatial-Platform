using System;
using System.Collections.Generic;
using System.Globalization;
using System.Text.RegularExpressions;
using Newtonsoft.Json.Linq;

namespace Lumina.Core
{
    public sealed class ShowActorSource
    {
        public string Kind = "catalog";   // "catalog" | "local-media"
        public string AssetId = "id01";
        public string MediaId;

        public string SourceId => Kind + ":" + (AssetId ?? MediaId ?? "");
    }

    public sealed class ShowCastEntry
    {
        public string Id = "lead";
        public ShowActorSource Source = new ShowActorSource();
        public List<ShowActorSource> SwapCast = new List<ShowActorSource>();
        public Float3 Position = new Float3(0f, 0f, 0f);
        public float Yaw;
        public float Height = 1.6f;
        public bool FilterIsolatedSplats;
    }

    public sealed class ShowTableEntry
    {
        public string Id = "";
        public Float3 Position = new Float3(0f, 0f, 0f);
        public float Yaw;
        public double AppearSec;
        public double DissolveSec = double.PositiveInfinity;
        public bool Persists;
    }

    public sealed class ShowPropEntry
    {
        public string Id = "";
        public string AssetId = "";
        public string TableId;
        public Float3 Position = new Float3(0f, 0f, 0f);
        public float Yaw;
        public Float3 SlotXZAndYaw = new Float3(0f, 0f, 0f); // x, z, yaw
        public float Scale = 1f;
        public string Behavior = "decor"; // "decor" | "grabbable"
        public double AppearSec;
        public double DissolveSec = double.PositiveInfinity;
        public bool Persists;
        public float DecorFloatAmp;
        public float DecorSpinSpeed;
    }

    public sealed class ShowAudioTrackSpec
    {
        public string Kind = "stage"; // "stage" | "local-media" | "none"
        public string StageId;
        public string MediaId;
    }

    public sealed class ShowAudioConfig
    {
        public ShowAudioTrackSpec MainTrack = new ShowAudioTrackSpec();
        public ShowAudioTrackSpec IntroTrack;
        public ShowAudioTrackSpec TransitionCue;
        public string SourceStageId;
        public float Volume = 0.9f;
        public double OffsetSec;
        public string Fit = "trim"; // "trim" | "loop" | "pad"
    }

    public sealed class ShowWidgetEntry
    {
        public string Id = "";
        public string Type = ""; // scoreboard | halo-ring | basketball-hoop | balloon-cluster | crystal-shards | top-light-rig
        public Float3 Position = new Float3(0f, 0f, 0f);
        public float Yaw;
        public float Scale = 1f;
        public Float3 Color = new Float3(1f, 0.7f, 0.3f);
        public float Intensity = 1f;
        public float Speed = 1f;
        public double? CountdownSec;
        public double AppearSec;
        public double DissolveSec;
    }

    public sealed class ShowEffectEntry
    {
        public string Id = "";
        public string Type = ""; // twilight-sky | star-core | follow-shaft | particle-swarm | floor-sigil | ambient-dust | lotus-relic
        public bool Enabled = true;
        public double StartSec;
        public double EndSec;
        public float Intensity = 1f;
        public float Density = 1f;
        public string Motif = "default"; // default | prism | tide | orbit
        public Float3 Color = new Float3(1f, 0.7f, 0.25f);
        public bool HasCustomColor;
    }

    public sealed class ShowInteractionsConfig
    {
        public bool AllowIgnite = true;
        public bool AllowWaveRipple = true;
        public bool AllowPalmMode = true;
        public bool AllowXrayLens = true;
        public bool AllowPropGrab = true;
        public bool AllowTelekinesis = true;
        public bool AllowSnap = true;
        public bool AllowActorSwap = true;
    }

    public sealed class ShowTimeline
    {
        public double Duration = 28.0;
        public double Bpm = 120.0;
        public double ClipPeriod = 10.0;
        public double AwakenAtSec = 6.0;
        public double PetalAtSec = 12.0;
        public double FreezeAtSec = 16.0;
        public double ReleaseAtSec = 18.0;
        public double DissolveAtSec = 26.2;
        public double OpeningDuration = 10.5;
        public bool Continuous;
    }

    public sealed class ShowCurvePoint
    {
        public string Id;
        public string AtRaw;
        public double Time;
        public float Value;
        public string Interpolation = "linear"; // "linear" | "smooth" | "step"
    }

    public sealed class ShowOpeningPageEntry
    {
        public string Title = "";
        public string Body = "";
        public string ImageId = "";
    }

    public sealed class ShowBlueprintModel
    {
        public int SchemaVersion = 2;
        public string Id = "celestial-pavilion";
        public string Title = "";
        public string StageId = "celestial-pavilion";
        public string EntryMode = "statue-awaken";
        public bool OpeningEnabled;
        public string OpeningVariant = "default";
        public string OpeningStartMode = "interactive"; // "interactive" | "auto"
        public string OpeningSubtitle = "";
        public string ArtistName = "";
        public string ArtistPortraitImageId = "";
        public List<ShowOpeningPageEntry> OpeningPages = new List<ShowOpeningPageEntry>();
        public CameraBreathingConfig CameraBreathing = CameraBreathingConfig.Default;
        public Float3 Tint = new Float3(1f, 1f, 1f);
        public Float3 Gold = new Float3(1f, 0.7f, 0.25f);
        public float LightIntensity = 1f;
        public ShowTimeline Timeline = new ShowTimeline();
        public List<ShowCastEntry> Cast = new List<ShowCastEntry>();
        public List<ShowTableEntry> Tables = new List<ShowTableEntry>();
        public List<ShowPropEntry> Props = new List<ShowPropEntry>();
        public List<ShowWidgetEntry> Widgets = new List<ShowWidgetEntry>();
        public Dictionary<string, ShowEffectEntry> Effects = new Dictionary<string, ShowEffectEntry>(StringComparer.Ordinal);
        public ShowInteractionsConfig Interactions = new ShowInteractionsConfig();
        public ShowAudioConfig Audio = new ShowAudioConfig();
        public List<ShowCurvePoint> ParticleDensityCurve = new List<ShowCurvePoint>();
        public List<ShowCurvePoint> LightIntensityCurve = new List<ShowCurvePoint>();
        public List<ShowActionCue> ActionCues = new List<ShowActionCue>();
    }

    public sealed class PresentationLine
    {
        public double Duration;
        public double Bpm;
        public double ClipPeriod;
        public double AwakenAtSec;
        public double PetalAtSec;
        public double FreezeAtSec;
        public double ReleaseAtSec;
        public double DissolveAtSec;
        public double OpeningDuration;
        public double IntroDuration;
        public double MainOffsetSec;
        public double TransitionSec;
        public string EntryMode;
        public bool Continuous;
    }

    public readonly struct CueSample
    {
        public readonly double ScoreTimeMain;
        public readonly double ActorClipTime;
        public readonly string ActorFx; // null | "gather" | "statue" | "awaken" | "dissolve"
        public readonly double FxProgress;
        public readonly bool Hold;
        public readonly int Act;
        public readonly bool Ended;

        public CueSample(double scoreTimeMain, double actorClipTime, string actorFx, double fxProgress, bool hold, int act, bool ended)
        {
            ScoreTimeMain = scoreTimeMain;
            ActorClipTime = actorClipTime;
            ActorFx = actorFx;
            FxProgress = fxProgress;
            Hold = hold;
            Act = act;
            Ended = ended;
        }
    }

    /// <summary>
    /// Parity port of ar/xr/show-timing.js, ar/xr/show-motion.js, ar/xr/show-blueprint.js,
    /// and ar/xr/premiere/transport.js sampleCue().
    /// </summary>
    public static class ShowBlueprintEvaluator
    {
        public const double PrologueSec = 20.0;
        public const double VariantPrologueSec = 24.0;
        public const double AntigravityPrologueSec = 18.0;

        private static readonly Regex AnchorRegex = new Regex(
            @"^(start|awaken|petal|freeze|release|dissolve|end)([+-]\d+(?:\.\d+)?)?$",
            RegexOptions.Compiled);

        public static bool IsNaturalReveal(string entryMode) =>
            entryMode == "theatre-lights" || entryMode == "first-light";

        public static double PrologueDuration(bool enabled, string variant)
        {
            if (!enabled) return 0.0;
            if (variant == "antigravity") return AntigravityPrologueSec;
            return !string.IsNullOrEmpty(variant) && variant != "default" ? VariantPrologueSec : PrologueSec;
        }

        public static double ResolveAnchor(JToken token, ShowTimeline timeline)
        {
            if (token == null) return 0.0;
            if (token.Type == JTokenType.Float || token.Type == JTokenType.Integer)
                return MathUtil.Clamp(token.Value<double>(), 0.0, timeline.Duration);

            string raw = token.Value<string>() ?? "";
            return ResolveAnchorString(raw, timeline);
        }

        public static double ResolveAnchorString(string value, ShowTimeline timeline)
        {
            if (double.TryParse(value, NumberStyles.Float, CultureInfo.InvariantCulture, out double numeric))
                return MathUtil.Clamp(numeric, 0.0, timeline.Duration);

            var m = AnchorRegex.Match(value ?? "");
            if (!m.Success) throw new FormatException($"Invalid ShowBlueprint time anchor '{value}'.");
            string key = m.Groups[1].Value;
            double offset = m.Groups[2].Success
                ? double.Parse(m.Groups[2].Value, CultureInfo.InvariantCulture)
                : 0.0;
            double b = key switch
            {
                "start" => 0.0,
                "end" => timeline.Duration,
                "awaken" => timeline.AwakenAtSec,
                "petal" => timeline.PetalAtSec,
                "freeze" => timeline.FreezeAtSec,
                "release" => timeline.ReleaseAtSec,
                "dissolve" => timeline.DissolveAtSec,
                _ => throw new FormatException($"Unknown time anchor '{key}'.")
            };
            return MathUtil.Clamp(b + offset, 0.0, timeline.Duration);
        }

        public static PresentationLine BuildPresentationLine(ShowBlueprintModel show)
        {
            var tl = show.Timeline;
            double intro = PrologueDuration(show.OpeningEnabled, show.OpeningVariant);
            double offset = intro > 0.0 ? intro - tl.AwakenAtSec : 0.0;
            double awaken = tl.AwakenAtSec + offset;
            double lead = show.EntryMode == "blackout-drop" ? 1.85 : (intro > 0.0 ? 1.25 : 0.97);

            return new PresentationLine
            {
                Duration = tl.Duration + offset,
                Bpm = tl.Bpm,
                ClipPeriod = tl.ClipPeriod,
                AwakenAtSec = awaken,
                PetalAtSec = tl.PetalAtSec + offset,
                FreezeAtSec = tl.FreezeAtSec + offset,
                ReleaseAtSec = tl.ReleaseAtSec + offset,
                DissolveAtSec = tl.DissolveAtSec + offset,
                OpeningDuration = Math.Max(0.1, tl.OpeningDuration + offset),
                IntroDuration = intro,
                MainOffsetSec = offset,
                TransitionSec = Math.Max(0.0, awaken - lead),
                EntryMode = show.EntryMode ?? "statue-awaken",
                Continuous = tl.Continuous
            };
        }

        public static CueSample SampleCue(PresentationLine line, double time, double? clipLengthOpt = null)
        {
            double clipLength = clipLengthOpt ?? line.ClipPeriod;
            double limit = line.Continuous ? double.PositiveInfinity : line.Duration;
            double t = MathUtil.Clamp(time, 0.0, limit);
            double wake = line.AwakenAtSec;
            double freeze = line.FreezeAtSec;
            double release = line.ReleaseAtSec;

            bool before = t < wake;
            bool hold = !line.Continuous && t >= freeze && t < release;
            double actorClipTime = before ? 0.0 : hold ? (freeze - wake - 0.0001) : (t >= release ? t - release : t - wake);
            if (line.Continuous)
                actorClipTime = before ? 0.0 : (t - wake) % clipLength;
            else if (clipLength > 0.0)
                actorClipTime *= clipLength / line.ClipPeriod;

            bool reveal = IsNaturalReveal(line.EntryMode) ||
                          line.EntryMode == "blackout-drop" ||
                          line.EntryMode == "spotlight-reveal";

            string effect;
            if (!line.Continuous && t >= line.DissolveAtSec) effect = "dissolve";
            else if (reveal) effect = null;
            else if (before) effect = t < wake - 1.5 ? "gather" : "statue";
            else if (t < wake + 0.95) effect = "awaken";
            else effect = null;

            double phase = effect switch
            {
                "gather" => MathUtil.Clamp((t - (wake - 3.7)) / 2.2, 0.0, 1.0),
                "awaken" => (t - wake) / 0.95,
                "dissolve" => MathUtil.Clamp((t - line.DissolveAtSec) / Math.Max(1e-6, line.Duration - line.DissolveAtSec), 0.0, 1.0),
                _ => 1.0
            };

            int act = line.Continuous
                ? (before ? 0 : 1)
                : (before ? 0 : hold ? 2 : t >= release ? 3 : 1);

            return new CueSample(
                scoreTimeMain: t - line.MainOffsetSec,
                actorClipTime: Math.Max(0.0, actorClipTime),
                actorFx: effect,
                fxProgress: phase,
                hold: hold,
                act: act,
                ended: t >= limit);
        }

        public static float EvaluateCurve(IReadOnlyList<ShowCurvePoint> points, double t)
        {
            if (points == null || points.Count == 0) return 1f;
            if (t <= points[0].Time) return points[0].Value;
            for (int i = 1; i < points.Count; i++)
            {
                var a = points[i - 1];
                var b = points[i];
                if (t >= b.Time) continue;
                if (a.Interpolation == "step") return a.Value;
                double k = (t - a.Time) / (b.Time - a.Time);
                double u = a.Interpolation == "smooth" ? k * k * (3.0 - 2.0 * k) : k;
                return (float)(a.Value + (b.Value - a.Value) * u);
            }
            return points[points.Count - 1].Value;
        }

        public static string ResolveStageAudioId(ShowAudioConfig config, string fallbackStageId)
        {
            string raw = null;
            if (config != null)
            {
                if (config.MainTrack != null && !string.IsNullOrWhiteSpace(config.MainTrack.StageId))
                    raw = config.MainTrack.StageId.Trim();
                else if (!string.IsNullOrWhiteSpace(config.SourceStageId))
                    raw = config.SourceStageId.Trim();
            }
            if (string.IsNullOrWhiteSpace(raw))
                raw = string.IsNullOrWhiteSpace(fallbackStageId) ? "" : fallbackStageId.Trim();
            return Stage4StageRegistry.ResolveDefaultAudioSourceStageId(raw);
        }

        public static Float3 LocalToWorldRh(Float3 center, float yawRad, Float3 local)
        {
            float c = MathF.Cos(yawRad);
            float s = MathF.Sin(yawRad);
            return new Float3(
                center.X + c * local.X + s * local.Z,
                center.Y + local.Y,
                center.Z - s * local.X + c * local.Z);
        }

        public static ShowBlueprintModel ParseBlueprintJson(string json)
        {
            var root = JObject.Parse(json);
            var model = new ShowBlueprintModel
            {
                SchemaVersion = root.Value<int?>("schemaVersion") ?? 2,
                Id = root.Value<string>("id") ?? root.Value<string>("stage") ?? "celestial-pavilion",
                Title = root.Value<string>("title") ?? root["programme"]?.Value<string>("title") ?? "",
                EntryMode = root.Value<string>("entryMode") ?? root["programme"]?.Value<string>("entryMode") ?? "statue-awaken"
            };

            if (root["stage"] is JObject stageObj)
                model.StageId = stageObj.Value<string>("id") ?? model.StageId;
            else if (root["stage"]?.Type == JTokenType.String)
                model.StageId = root.Value<string>("stage");

            if (root["opening"] is JObject openingObj)
            {
                model.OpeningEnabled = openingObj.Value<bool?>("enabled") ?? false;
                model.OpeningVariant = openingObj.Value<string>("variant") ?? "default";
                model.OpeningStartMode = openingObj.Value<string>("startMode") ?? "interactive";
                model.OpeningSubtitle = openingObj.Value<string>("subtitle") ?? "";
                if (openingObj["artist"] is JObject artistObj)
                {
                    model.ArtistName = artistObj.Value<string>("name") ?? "";
                    model.ArtistPortraitImageId = artistObj.Value<string>("portraitImageId")
                        ?? artistObj.Value<string>("portrait") ?? "";
                }
                if (openingObj["pages"] is JArray pagesArr)
                {
                    foreach (JToken pt in pagesArr)
                    {
                        if (pt is not JObject po) continue;
                        model.OpeningPages.Add(new ShowOpeningPageEntry
                        {
                            Title = po.Value<string>("title") ?? "",
                            Body = po.Value<string>("body") ?? "",
                            ImageId = po.Value<string>("image") ?? ""
                        });
                    }
                }
            }
            var breathObj = (root["camera"]?["breathing"] ?? root["opening"]?["x-camera-breathing"] ?? root["x-camera-breathing"]) as JObject;
            if (breathObj != null)
            {
                var cfg = CameraBreathingConfig.Default;
                cfg.Enabled = breathObj.Value<bool?>("enabled") ?? cfg.Enabled;
                cfg.AmplitudeMeters = breathObj.Value<float?>("amplitude") ?? breathObj.Value<float?>("amplitudeMeters") ?? cfg.AmplitudeMeters;
                cfg.FrequencyHz = breathObj.Value<float?>("frequencyHz") ?? breathObj.Value<float?>("frequency") ?? cfg.FrequencyHz;
                cfg.FovBreathDeg = breathObj.Value<float?>("fovDeg") ?? breathObj.Value<float?>("fovBreathDeg") ?? cfg.FovBreathDeg;
                cfg.OpeningMultiplier = breathObj.Value<float?>("openingMultiplier") ?? cfg.OpeningMultiplier;
                model.CameraBreathing = CameraBreathingEvaluator.Normalize(cfg);
            }
            if (string.IsNullOrEmpty(model.ArtistName) && root["programme"] is JObject progMeta)
            {
                model.OpeningSubtitle = string.IsNullOrEmpty(model.OpeningSubtitle)
                    ? (progMeta.Value<string>("subtitle") ?? "")
                    : model.OpeningSubtitle;
                model.ArtistName = progMeta.Value<string>("artist") ?? "";
            }

            if (root["atmosphere"] is JObject atm)
            {
                model.Tint = ReadColor3(atm["tint"], model.Tint);
                model.Gold = ReadColor3(atm["gold"], model.Gold);
                model.LightIntensity = atm.Value<float?>("lightIntensity") ?? 1f;
            }
            else if (root["programme"] is JObject prog)
            {
                model.Tint = ReadColor3(prog["tint"], model.Tint);
                model.Gold = ReadColor3(prog["gold"], model.Gold);
            }

            var tlObj = (root["timeline"] ?? root["shortForm"]) as JObject;
            if (tlObj != null)
            {
                model.Timeline = new ShowTimeline
                {
                    Duration = tlObj.Value<double?>("duration") ?? 28.0,
                    Bpm = tlObj.Value<double?>("bpm") ?? 120.0,
                    ClipPeriod = tlObj.Value<double?>("clipPeriod") ?? 10.0,
                    AwakenAtSec = tlObj.Value<double?>("awakenAtSec") ?? 6.0,
                    PetalAtSec = tlObj.Value<double?>("petalAtSec") ?? 12.0,
                    FreezeAtSec = tlObj.Value<double?>("freezeAtSec") ?? 16.0,
                    ReleaseAtSec = tlObj.Value<double?>("releaseAtSec") ?? 18.0,
                    DissolveAtSec = tlObj.Value<double?>("dissolveAtSec") ?? 26.2,
                    OpeningDuration = tlObj.Value<double?>("openingDuration") ?? 10.5,
                    Continuous = tlObj.Value<bool?>("continuous") ?? false
                };
            }

            if (root["cast"] is JArray castArr && castArr.Count > 0)
            {
                foreach (JObject c in castArr)
                {
                    var entry = new ShowCastEntry
                    {
                        Id = c.Value<string>("id") ?? "lead",
                        Position = ReadColor3(c["position"], new Float3(0f, 0f, 0f)),
                        Yaw = c.Value<float?>("yaw") ?? 0f,
                        Height = c.Value<float?>("height") ?? 1.6f,
                        FilterIsolatedSplats = c.Value<bool?>("x-filter-isolated-splats") ?? false
                    };
                    if (c["source"] is JObject src)
                    {
                        entry.Source = new ShowActorSource
                        {
                            Kind = src.Value<string>("kind") ?? "catalog",
                            AssetId = src.Value<string>("assetId"),
                            MediaId = src.Value<string>("mediaId")
                        };
                    }
                    if (c["x-swap-cast"] is JArray swapArr)
                    {
                        foreach (JToken swapTok in swapArr)
                        {
                            if (swapTok is not JObject sObj) continue;
                            string kind = sObj.Value<string>("kind") ?? "catalog";
                            string assetId = sObj.Value<string>("assetId");
                            string mediaId = sObj.Value<string>("mediaId");
                            bool valid = (kind == "local-media" && !string.IsNullOrWhiteSpace(mediaId)) ||
                                         (kind == "catalog" && !string.IsNullOrWhiteSpace(assetId));
                            if (valid)
                            {
                                entry.SwapCast.Add(new ShowActorSource
                                {
                                    Kind = kind,
                                    AssetId = assetId,
                                    MediaId = mediaId
                                });
                            }
                        }
                    }
                    model.Cast.Add(entry);
                }
            }
            else
            {
                model.Cast.Add(new ShowCastEntry());
            }

            var line = BuildPresentationLine(model);
            if (root["tables"] is JArray tablesArr)
            {
                foreach (JObject tb in tablesArr)
                {
                    JToken appearTok = tb["appear"];
                    JToken dissolveTok = tb["dissolve"];
                    string rawDissolve = dissolveTok?.Type == JTokenType.String ? dissolveTok.Value<string>() : null;
                    bool unbounded = dissolveTok == null;
                    bool persists = unbounded || (model.Timeline.Continuous && (rawDissolve == "end" || rawDissolve == "dissolve"));
                    model.Tables.Add(new ShowTableEntry
                    {
                        Id = tb.Value<string>("id") ?? "",
                        Position = ReadColor3(tb["position"], new Float3(0f, 0f, 0f)),
                        Yaw = tb.Value<float?>("yaw") ?? 0f,
                        AppearSec = appearTok != null ? ResolveAnchor(appearTok, model.Timeline) + line.MainOffsetSec : 0.0,
                        DissolveSec = unbounded ? double.PositiveInfinity : ResolveAnchor(dissolveTok, model.Timeline) + line.MainOffsetSec,
                        Persists = persists
                    });
                }
            }
            if (root["props"] is JArray propsArr)
            {
                foreach (JObject pr in propsArr)
                {
                    JToken appearTok = pr["appear"];
                    JToken dissolveTok = pr["dissolve"];
                    string rawDissolve = dissolveTok?.Type == JTokenType.String ? dissolveTok.Value<string>() : null;
                    bool unbounded = dissolveTok == null;
                    bool persists = unbounded || (model.Timeline.Continuous && (rawDissolve == "end" || rawDissolve == "dissolve"));
                    var pe = new ShowPropEntry
                    {
                        Id = pr.Value<string>("id") ?? "",
                        AssetId = pr.Value<string>("assetId") ?? "",
                        TableId = pr.Value<string>("tableId"),
                        Position = ReadColor3(pr["position"], new Float3(0f, 0f, 0f)),
                        Yaw = pr.Value<float?>("yaw") ?? 0f,
                        Scale = pr.Value<float?>("scale") ?? 1f,
                        Behavior = pr.Value<string>("behavior") ?? "decor",
                        AppearSec = appearTok != null ? ResolveAnchor(appearTok, model.Timeline) + line.MainOffsetSec : 0.0,
                        DissolveSec = unbounded ? double.PositiveInfinity : ResolveAnchor(dissolveTok, model.Timeline) + line.MainOffsetSec,
                        Persists = persists
                    };
                    if (pr["slot"] is JObject slot)
                    {
                        pe.SlotXZAndYaw = new Float3(
                            slot.Value<float?>("x") ?? 0f,
                            slot.Value<float?>("z") ?? 0f,
                            slot.Value<float?>("yaw") ?? 0f);
                    }
                    if (pr["decorMotion"] is JObject dm)
                    {
                        pe.DecorFloatAmp = dm.Value<float?>("floatAmp") ?? 0f;
                        pe.DecorSpinSpeed = dm.Value<float?>("spinSpeed") ?? 0f;
                    }
                    model.Props.Add(pe);
                }
            }
            if (root["audio"] is JObject aud)
            {
                model.Audio.Volume = aud.Value<float?>("volume") ?? aud.Value<float?>("gain") ?? 0.9f;
                model.Audio.OffsetSec = aud.Value<double?>("offsetSec") ?? 0.0;
                model.Audio.Fit = aud.Value<string>("fit") ?? "trim";
                string sourceStageId = aud.Value<string>("sourceStageId");
                if (!string.IsNullOrWhiteSpace(sourceStageId))
                    model.Audio.SourceStageId = sourceStageId.Trim();
                string resolvedStageAudioId = !string.IsNullOrWhiteSpace(sourceStageId) ? sourceStageId.Trim() : model.StageId;

                var trackObj = (aud["mainTrack"] ?? aud["source"]) as JObject;
                if (trackObj != null)
                {
                    string explicitStageId = trackObj.Value<string>("stageId");
                    model.Audio.MainTrack = new ShowAudioTrackSpec
                    {
                        Kind = trackObj.Value<string>("kind") ?? "stage",
                        StageId = !string.IsNullOrWhiteSpace(explicitStageId) ? explicitStageId.Trim() : resolvedStageAudioId,
                        MediaId = trackObj.Value<string>("mediaId")
                    };
                }
                else
                {
                    model.Audio.MainTrack = new ShowAudioTrackSpec { Kind = "stage", StageId = resolvedStageAudioId };
                }
                if (aud["introTrack"] is JObject introObj)
                {
                    model.Audio.IntroTrack = new ShowAudioTrackSpec
                    {
                        Kind = introObj.Value<string>("kind") ?? "none",
                        StageId = introObj.Value<string>("stageId"),
                        MediaId = introObj.Value<string>("mediaId")
                    };
                }
                if (aud["transitionCue"] is JObject transObj)
                {
                    model.Audio.TransitionCue = new ShowAudioTrackSpec
                    {
                        Kind = transObj.Value<string>("kind") ?? "procedural",
                        StageId = transObj.Value<string>("stageId"),
                        MediaId = transObj.Value<string>("mediaId")
                    };
                }
            }
            if (root["widgets"] is JArray widgetsArr)
            {
                foreach (JObject w in widgetsArr)
                {
                    model.Widgets.Add(new ShowWidgetEntry
                    {
                        Id = w.Value<string>("id") ?? "",
                        Type = w.Value<string>("type") ?? "",
                        Position = ReadColor3(w["position"], new Float3(0f, 0f, 0f)),
                        Yaw = w.Value<float?>("yaw") ?? 0f,
                        Scale = w.Value<float?>("scale") ?? 1f,
                        Color = ReadColor3(w["color"], model.Gold),
                        Intensity = w.Value<float?>("intensity") ?? 1f,
                        Speed = w.Value<float?>("speed") ?? 1f,
                        CountdownSec = w.Value<double?>("countdown"),
                        AppearSec = ResolveAnchor(w["appear"], model.Timeline) + line.MainOffsetSec,
                        DissolveSec = ResolveAnchor(w["dissolve"], model.Timeline) + line.MainOffsetSec
                    });
                }
            }
            if (root["effects"] is JArray fxArr)
            {
                foreach (JObject f in fxArr)
                {
                    string fType = f.Value<string>("type") ?? "";
                    if (string.IsNullOrEmpty(fType)) continue;
                    bool hasColor = f["color"] is JArray ca && ca.Count >= 3;
                    model.Effects[fType] = new ShowEffectEntry
                    {
                        Id = f.Value<string>("id") ?? fType,
                        Type = fType,
                        Enabled = f.Value<bool?>("enabled") ?? true,
                        StartSec = ResolveAnchor(f["start"], model.Timeline) + line.MainOffsetSec,
                        EndSec = ResolveAnchor(f["end"], model.Timeline) + line.MainOffsetSec,
                        Intensity = f.Value<float?>("intensity") ?? 1f,
                        Density = f.Value<float?>("density") ?? 1f,
                        Motif = f.Value<string>("motif") ?? "default",
                        Color = hasColor ? ReadColor3(f["color"], model.Gold) : model.Gold,
                        HasCustomColor = hasColor
                    };
                }
            }
            else
            {
                // Derived defaults for minimal stage show.json files
                double dur = line.Duration;
                double wake = line.AwakenAtSec;
                bool dawn = IsNaturalReveal(model.EntryMode);
                model.Effects["twilight-sky"] = new ShowEffectEntry { Id = "fx-sky", Type = "twilight-sky", Enabled = !dawn && line.IntroDuration <= 0, StartSec = 0, EndSec = wake + 0.1, Intensity = 1f, Color = model.Gold };
                model.Effects["star-core"] = new ShowEffectEntry { Id = "fx-core", Type = "star-core", Enabled = !dawn && line.IntroDuration <= 0 && model.EntryMode == "statue-awaken", StartSec = 0, EndSec = Math.Max(0.5, wake - 2.55), Intensity = 1f, Color = model.Gold };
                model.Effects["follow-shaft"] = new ShowEffectEntry { Id = "fx-shaft", Type = "follow-shaft", Enabled = true, StartSec = wake, EndSec = line.DissolveAtSec, Intensity = 0.65f, Color = model.Gold };
                model.Effects["particle-swarm"] = new ShowEffectEntry { Id = "fx-swarm", Type = "particle-swarm", Enabled = !dawn, StartSec = wake, EndSec = dur, Intensity = 1f, Density = 1f, Motif = root["programme"]?.Value<string>("motif") ?? "default", Color = model.Gold };
                model.Effects["floor-sigil"] = new ShowEffectEntry { Id = "fx-sigil", Type = "floor-sigil", Enabled = !dawn, StartSec = wake, EndSec = line.DissolveAtSec, Intensity = 0.85f, Color = model.Gold };
            }
            if (root["interactions"] is JObject inter)
            {
                model.Interactions = new ShowInteractionsConfig
                {
                    AllowIgnite = inter.Value<bool?>("allowIgnite") ?? true,
                    AllowWaveRipple = inter.Value<bool?>("allowWaveRipple") ?? true,
                    AllowPalmMode = inter.Value<bool?>("allowPalmMode") ?? true,
                    AllowXrayLens = inter.Value<bool?>("allowXrayLens") ?? true,
                    AllowPropGrab = inter.Value<bool?>("allowPropGrab") ?? true,
                    AllowTelekinesis = inter.Value<bool?>("allowTelekinesis") ?? true,
                    AllowSnap = inter.Value<bool?>("allowSnap") ?? true,
                    AllowActorSwap = inter.Value<bool?>("allowActorSwap") ?? true
                };
            }
            if (root["curves"] is JObject curves)
            {
                ParseCurve(curves["particleDensity"] as JArray, model.Timeline, line.MainOffsetSec, model.ParticleDensityCurve);
                ParseCurve(curves["lightIntensity"] as JArray, model.Timeline, line.MainOffsetSec, model.LightIntensityCurve);
            }
            if (root["actionCues"] is JArray cuesArr && cuesArr.Count > 0)
            {
                foreach (JObject ac in cuesArr)
                {
                    model.ActionCues.Add(new ShowActionCue
                    {
                        Id = ac.Value<string>("id") ?? "",
                        Kind = ac.Value<string>("kind") ?? "lift",
                        Side = ac.Value<string>("side") ?? "both",
                        Take = ac.Value<string>("take") ?? "both",
                        ActorClipTime = ac.Value<double?>("actorClipTime") ?? ac.Value<double?>("at") ?? 0.0,
                        Duration = ac.Value<double?>("duration") ?? 0.8
                    });
                }
            }
            else if (model.Cast.Count > 0 && model.Cast[0].Source.Kind == "catalog" &&
                     (string.IsNullOrEmpty(model.Cast[0].Source.AssetId) || model.Cast[0].Source.AssetId == "id01"))
            {
                model.ActionCues.AddRange(ActionCuesEvaluator.DefaultId01Cues());
            }

            return model;
        }

        private static readonly Regex ContinuousDroppedAnchorRegex = new Regex(
            @"^(freeze|release|dissolve|end)\b",
            RegexOptions.Compiled);

        private static void ParseCurve(JArray arr, ShowTimeline tl, double mainOffset, List<ShowCurvePoint> dest)
        {
            if (arr == null) return;
            foreach (JObject p in arr)
            {
                string atRaw = p["at"]?.ToString() ?? "";
                if (tl.Continuous && ContinuousDroppedAnchorRegex.IsMatch(atRaw))
                    continue;
                double t = ResolveAnchor(p["at"], tl) + mainOffset;
                dest.Add(new ShowCurvePoint
                {
                    Id = p.Value<string>("id") ?? "",
                    AtRaw = atRaw,
                    Time = t,
                    Value = p.Value<float?>("value") ?? 1f,
                    Interpolation = p.Value<string>("interpolation") ?? "linear"
                });
            }
            dest.Sort((a, b) => a.Time.CompareTo(b.Time));
        }

        private static Float3 ReadColor3(JToken tok, Float3 fallback)
        {
            if (tok is JArray a && a.Count >= 3)
                return new Float3(a[0].Value<float>(), a[1].Value<float>(), a[2].Value<float>());
            return fallback;
        }
    }
}

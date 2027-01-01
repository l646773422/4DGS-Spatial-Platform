using System;
using System.Collections.Generic;
using Newtonsoft.Json.Linq;

namespace Lumina.Core
{
    public sealed class AutomationActionRequest
    {
        public string Action = "";
        public string ShowId;
        public string StageId;
        public int? Index;
        public bool? Enabled;
        public bool? AutoStart;
        public string DockId;
        public double? TimeSec;
        public float? Fraction;
        public float? YawDeg;
        public float? PitchDeg;
        public float? Distance;
        public Float3? Position;
        public Float3? LookAt;
        public string LanUrl;
        public string SnapMode;
        public double? AppearSec;
        public double? DissolveSec;
        public string Direction;
        public int? Page;
        public string Preset;
        public float? RenderScale;
        public int? Msaa;
        public string Foveation;
        public bool? WaterReflection;
        public bool? ActorFusion;
        public string FusionMode;
        public string DynamicShadow;
        public bool? StageAtmosphere;
        public bool? ReducedMotion;
        public string OpeningVariant;
        public int? FrameIndex;
        public bool? Pause;
        public float? ScanProgress;
        public int? XrayMode;
        public string GazeMode;
        public string TargetId;
        public bool? EyeTracked;
        public float? PinchClose01;
        public bool? Confirm;
        public string Hand;
        public Float3? Origin;
        public Float3? GazeDirection;
        public float? StartFraction;
        public float? TargetFraction;
        public float? DeltaMeters;
        public int? Steps;
        public string Source;
        public float? Radius;
        public string HoldPhase;
        public float? HoldProgress;
        public string SortMode;
        public string TightCutoff;
    }

    /// <summary>
    /// Pure C# parser for --automation-port CLI arguments, HTTP query parameters,
    /// and POST /action JSON payloads used by LuminaAutomationServer.
    /// </summary>
    public static class AutomationCommandParser
    {
        public const int MinPort = 1024;
        public const int MaxPort = 65535;

        public static bool TryParseAutomationPort(string[] commandLineArgs, out int port)
        {
            port = 0;
            if (commandLineArgs == null) return false;
            for (int i = 0; i < commandLineArgs.Length; i++)
            {
                string arg = commandLineArgs[i] ?? "";
                if (string.Equals(arg, "--automation-port", StringComparison.OrdinalIgnoreCase) ||
                    string.Equals(arg, "-automation-port", StringComparison.OrdinalIgnoreCase))
                {
                    if (i + 1 < commandLineArgs.Length && TryValidatePortString(commandLineArgs[i + 1], out port))
                        return true;
                }
                else if (arg.StartsWith("--automation-port=", StringComparison.OrdinalIgnoreCase))
                {
                    if (TryValidatePortString(arg.Substring("--automation-port=".Length), out port))
                        return true;
                }
            }
            return false;
        }

        public static bool TryValidatePortString(string raw, out int port)
        {
            port = 0;
            if (string.IsNullOrWhiteSpace(raw)) return false;
            if (!int.TryParse(raw.Trim(), out int parsed)) return false;
            if (parsed < MinPort || parsed > MaxPort) return false;
            port = parsed;
            return true;
        }

        public static bool TryParseOnOff(string raw, out bool enabled)
        {
            enabled = false;
            if (string.IsNullOrWhiteSpace(raw)) return false;
            switch (raw.Trim().ToLowerInvariant())
            {
                case "on":
                case "true":
                case "1":
                case "yes":
                case "enable":
                case "enabled":
                    enabled = true;
                    return true;
                case "off":
                case "false":
                case "0":
                case "no":
                case "disable":
                case "disabled":
                    enabled = false;
                    return true;
                default:
                    return false;
            }
        }

        public static Dictionary<string, string> ParseQueryString(string query)
        {
            var result = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
            if (string.IsNullOrWhiteSpace(query)) return result;
            string q = query.StartsWith("?", StringComparison.Ordinal) ? query.Substring(1) : query;
            string[] pairs = q.Split('&');
            for (int i = 0; i < pairs.Length; i++)
            {
                if (string.IsNullOrEmpty(pairs[i])) continue;
                int eq = pairs[i].IndexOf('=');
                if (eq < 0)
                {
                    result[Uri.UnescapeDataString(pairs[i])] = "";
                }
                else
                {
                    string k = Uri.UnescapeDataString(pairs[i].Substring(0, eq));
                    string v = Uri.UnescapeDataString(pairs[i].Substring(eq + 1).Replace('+', ' '));
                    result[k] = v;
                }
            }
            return result;
        }

        public static AutomationActionRequest ParseActionJson(string json)
        {
            if (string.IsNullOrWhiteSpace(json))
                throw new ArgumentException("Action JSON body is empty.");

            var obj = JObject.Parse(json);
            string action = (obj.Value<string>("action") ?? obj.Value<string>("type") ?? "").Trim();
            if (string.IsNullOrEmpty(action))
                throw new ArgumentException("Missing required 'action' field.");

            var req = new AutomationActionRequest
            {
                Action = action.ToLowerInvariant(),
                ShowId = obj.Value<string>("showId") ?? obj.Value<string>("show_id"),
                StageId = obj.Value<string>("stageId") ?? obj.Value<string>("stage_id"),
                Index = obj.Value<int?>("index"),
                Enabled = obj.Value<bool?>("enabled"),
                AutoStart = obj.Value<bool?>("autoStart") ?? obj.Value<bool?>("auto_start"),
                DockId = obj.Value<string>("id") ?? obj.Value<string>("dockId") ?? obj.Value<string>("button"),
                TimeSec = obj.Value<double?>("timeSec") ?? obj.Value<double?>("time"),
                Fraction = obj.Value<float?>("fraction"),
                YawDeg = obj.Value<float?>("yaw") ?? obj.Value<float?>("yawDeg"),
                PitchDeg = obj.Value<float?>("pitch") ?? obj.Value<float?>("pitchDeg"),
                Distance = obj.Value<float?>("distance"),
                LanUrl = obj.Value<string>("url") ?? obj.Value<string>("lanUrl"),
                SnapMode = obj.Value<string>("mode") ?? obj.Value<string>("kind") ?? obj.Value<string>("snapMode"),
                AppearSec = obj.Value<double?>("appearSec") ?? obj.Value<double?>("appear"),
                DissolveSec = obj.Value<double?>("dissolveSec") ?? obj.Value<double?>("dissolve"),
                Direction = obj.Value<string>("direction") ?? obj.Value<string>("dir"),
                Page = obj.Value<int?>("page"),
                Preset = obj.Value<string>("preset"),
                RenderScale = obj.Value<float?>("renderScale"),
                Msaa = obj.Value<int?>("msaa"),
                Foveation = obj.Value<string>("foveation") ?? obj.Value<string>("ffr"),
                WaterReflection = obj.Value<bool?>("waterReflection"),
                ActorFusion = obj.Value<bool?>("actorFusion"),
                FusionMode = obj.Value<string>("fusionMode") ?? obj.Value<string>("fusion_mode"),
                DynamicShadow = obj.Value<string>("dynamicShadow") ?? obj.Value<string>("shadowMode"),
                StageAtmosphere = obj.Value<bool?>("stageAtmosphere") ?? obj.Value<bool?>("atmosphere"),
                ReducedMotion = obj.Value<bool?>("reducedMotion") ?? obj.Value<bool?>("comfort"),
                OpeningVariant = obj.Value<string>("openingVariant") ?? obj.Value<string>("variant"),
                FrameIndex = obj.Value<int?>("frame") ?? obj.Value<int?>("frameIndex"),
                Pause = obj.Value<bool?>("pause"),
                ScanProgress = obj.Value<float?>("scanProgress") ?? obj.Value<float?>("progress"),
                XrayMode = obj.Value<int?>("xrayMode") ?? obj.Value<int?>("lensMode"),
                GazeMode = obj.Value<string>("gazeMode") ?? obj.Value<string>("mode"),
                TargetId = obj.Value<string>("target") ?? obj.Value<string>("targetId"),
                EyeTracked = obj.Value<bool?>("eyeTracked") ?? obj.Value<bool?>("tracked"),
                PinchClose01 = obj.Value<float?>("pinchClose") ?? obj.Value<float?>("pinchClose01"),
                Confirm = obj.Value<bool?>("confirm"),
                Hand = obj.Value<string>("hand"),
                StartFraction = obj.Value<float?>("startFraction") ?? obj.Value<float?>("fromFraction"),
                TargetFraction = obj.Value<float?>("targetFraction") ?? obj.Value<float?>("toFraction"),
                DeltaMeters = obj.Value<float?>("deltaMeters") ?? obj.Value<float?>("handDeltaMeters"),
                Steps = obj.Value<int?>("steps"),
                Source = obj.Value<string>("source"),
                Radius = obj.Value<float?>("radius"),
                HoldPhase = obj.Value<string>("holdPhase") ?? obj.Value<string>("phase"),
                HoldProgress = obj.Value<float?>("holdProgress"),
                SortMode = obj.Value<string>("sortMode") ?? obj.Value<string>("sort_mode") ?? obj.Value<string>("mode"),
                TightCutoff = obj.Value<string>("tightCutoff") ?? obj.Value<string>("tight_cutoff") ?? obj.Value<string>("value") ?? obj.Value<string>("mode")
            };

            if (obj["pos"] is JArray posArr && posArr.Count >= 3)
                req.Position = new Float3(posArr[0].Value<float>(), posArr[1].Value<float>(), posArr[2].Value<float>());
            if (obj["lookAt"] is JArray lookArr && lookArr.Count >= 3)
                req.LookAt = new Float3(lookArr[0].Value<float>(), lookArr[1].Value<float>(), lookArr[2].Value<float>());
            if (obj["origin"] is JArray orgArr && orgArr.Count >= 3)
                req.Origin = new Float3(orgArr[0].Value<float>(), orgArr[1].Value<float>(), orgArr[2].Value<float>());
            if (obj["gazeDir"] is JArray dirArr && dirArr.Count >= 3)
                req.GazeDirection = new Float3(dirArr[0].Value<float>(), dirArr[1].Value<float>(), dirArr[2].Value<float>());
            else if (obj["direction"] is JArray dirArr2 && dirArr2.Count >= 3)
                req.GazeDirection = new Float3(dirArr2[0].Value<float>(), dirArr2[1].Value<float>(), dirArr2[2].Value<float>());

            return req;
        }
    }
}

using System;
using System.Collections.Generic;

namespace Lumina.Core
{
    public sealed class ShowActionCue
    {
        public string Id = "";
        public string Kind = "lift"; // lift | sleeve | low | open
        public string Side = "both"; // left | right | both
        public string Take = "both"; // first | second | both
        public double ActorClipTime;
        public double Duration = 0.8;
    }

    public struct ActionCouplingState
    {
        public float LiftWeight;
        public float SleeveWeight;
        public float LowWeight;
        public float OpenWeight;

        // abyssal-aurora tide coupling (freeze pause + 0.42s post-release ring pulse)
        public double TideFlowTime;
        public float TideRingPulse;

        // cyber-observatory ring lift alignment (0.76s anticipation, 1-beat hold, 0.95s release)
        public float ObservatoryAlignMix;
        public bool ObservatoryHeld;
    }

    /// <summary>
    /// Pure C# parity port of ar/xr/show-motion.js:
    /// evaluates actor-clip-locked actionCues[], abyssal-aurora tideAt(), and cyber-observatory alignmentAt().
    /// </summary>
    public static class ActionCuesEvaluator
    {
        public static List<ShowActionCue> DefaultId01Cues() => new List<ShowActionCue>
        {
            new ShowActionCue { Id = "lift-0",   Kind = "lift",   Side = "left",  ActorClipTime = 0.7, Duration = 0.92 },
            new ShowActionCue { Id = "sleeve-0", Kind = "sleeve", Side = "right", ActorClipTime = 2.3, Duration = 0.25 },
            new ShowActionCue { Id = "low-0",    Kind = "low",    Side = "both",  ActorClipTime = 5.0, Duration = 0.84 },
            new ShowActionCue { Id = "open-0",   Kind = "open",   Side = "both",  ActorClipTime = 6.7, Duration = 1.08 }
        };

        public static ActionCouplingState Evaluate(
            PresentationLine line,
            IReadOnlyList<ShowActionCue> cues,
            double showTime,
            double actorClipTime)
        {
            var st = new ActionCouplingState { TideFlowTime = showTime };
            if (line == null) return st;

            // 1. Evaluate active actor-clip-locked actionCues
            if (cues != null)
            {
                bool inSecondTake = !line.Continuous && showTime >= line.ReleaseAtSec;
                for (int i = 0; i < cues.Count; i++)
                {
                    var c = cues[i];
                    if (c.Take == "first" && inSecondTake) continue;
                    if (c.Take == "second" && !inSecondTake) continue;
                    double age = actorClipTime - c.ActorClipTime;
                    if (age < 0.0 || age >= c.Duration) continue;

                    double p = MathUtil.Clamp(age / Math.Max(0.01, c.Duration), 0.0, 1.0);
                    float w = (float)(1.0 - p * p * (3.0 - 2.0 * p));
                    switch (c.Kind)
                    {
                        case "lift":   if (w > st.LiftWeight) st.LiftWeight = w; break;
                        case "sleeve": if (w > st.SleeveWeight) st.SleeveWeight = w; break;
                        case "low":    if (w > st.LowWeight) st.LowWeight = w; break;
                        case "open":   if (w > st.OpenWeight) st.OpenWeight = w; break;
                    }
                }
            }

            // 2. abyssal-aurora tideAt(): pauses flow during [freeze, release], resumes +0.42s after release
            if (!line.Continuous)
            {
                double postReleaseAge = Math.Max(0.0, showTime - line.ReleaseAtSec);
                st.TideFlowTime = Math.Min(showTime, line.FreezeAtSec) + Math.Max(0.0, postReleaseAge - 0.42);
                if (postReleaseAge >= 0.46 && postReleaseAge <= 1.42)
                {
                    double u = (postReleaseAge - 0.46) / (1.42 - 0.46);
                    st.TideRingPulse = (float)Math.Sin(u * Math.PI);
                }
            }

            // 3. cyber-observatory alignmentAt(): 0.76s anticipation before 'lift' cue, 1-beat hold, 0.95s release
            double beatSec = 60.0 / Math.Max(40.0, line.Bpm);
            if (cues != null)
            {
                for (int i = 0; i < cues.Count; i++)
                {
                    var c = cues[i];
                    if (c.Kind != "lift") continue;
                    double dtLift = actorClipTime - c.ActorClipTime;
                    float mix = 0f;
                    bool held = false;
                    if (dtLift >= -0.76 && dtLift < 0.0)
                    {
                        float u = (float)((dtLift + 0.76) / 0.76);
                        mix = u * u * (3f - 2f * u);
                    }
                    else if (dtLift >= 0.0 && dtLift <= beatSec)
                    {
                        mix = 1f;
                        held = true;
                    }
                    else if (dtLift > beatSec && dtLift <= beatSec + 0.95)
                    {
                        float u = (float)(1.0 - (dtLift - beatSec) / 0.95);
                        mix = u * u * (3f - 2f * u);
                    }
                    if (mix > st.ObservatoryAlignMix)
                    {
                        st.ObservatoryAlignMix = mix;
                        st.ObservatoryHeld = held;
                    }
                }
            }

            return st;
        }
    }
}

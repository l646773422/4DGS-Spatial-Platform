using System;

namespace Lumina.Core
{
    public struct OpeningFrameState
    {
        public bool InStandby;
        public bool PlaqueVisible;
        public float PlaqueOpacity;
        public float PlaqueDissolve;     // 0 -> 1 over 0.75s after ignition

        public float Darkness;           // 0 = clear, 1 = full theater blackout veil
        public float TunnelAlpha;        // Nebula wormhole tunnel opacity
        public float TunnelProgress;     // 0..1 along wormhole flight
        public float TunnelImpactBurst;  // Flash at wormhole arrival
        public float VaultAlpha;         // Prologue vault atmosphere
        public float BookAlpha;          // Floating holographic artist folio card
        public bool CanTurnCard;         // Interactive card flip window (12.6..15.2s)
        public float TitleAlpha;         // Prologue calligraphic title overlay

        public float StageReveal;        // 0..1 stage visibility / built factor
        public float ActorOpacity;       // 0..1 actor global opacity
        public float LightingGain;       // 0..1 multiplier on stage key + ambient + HDR
        public float SpotlightBoost;     // 0..2.1 Follow Shaft boost (spotlight-reveal / theatre-lights)
        public bool OverheadShaft;       // True for theatre-lights / neon-arena
        public float RimBoost;           // Extra rim lighting during entry reveal

        public float JadeSignOpacity;    // 0..1 opening Jade Sign above Star Core (statue-awaken short form)
        public bool AllowStarCore;       // True only in statue-awaken without prologue
        public bool AllowTwilightSky;    // Disabled in natural reveals & prologues
        public bool IsPrologueSkippable; // True while inside 18/20/24s prologue before awaken

        public float CameraXOffsetUnity; // Extra X offset from SEAT during intro breathing
        public float CameraYOffsetUnity; // Extra Y offset from SEAT during intro breathing
        public float CameraZOffsetUnity; // Extra Z offset from SEAT (-4.2) during intro breathing
        public float CameraFovDeltaDeg;  // Delta from BASE_FOV (49 deg) during intro breathing

        public bool HasPrologue;
        public string OpeningVariant;     // "default" (20s) | "antigravity" (18s) | "codex"/"codebuddy" (24s)
        public bool IsAntigravityPrologue;
        public bool IsDefaultPrologue;
        public bool Is24sVariantPrologue;
        public float BookAutoProgress;    // 0..1 auto page-turning progress across prologue folio window
        public float PrologueTimeSec;
        public float PrologueDurationSec;
    }

    /// <summary>
    /// Pure C# parity port of ar/xr/premiere/entrance.js, ar/xr/objects/stage/opening.js,
    /// ar/xr/premiere/sign.js, and all 6 ShowBlueprint v2 entryModes.
    /// </summary>
    public static class OpeningChoreography
    {
        public const double PlaqueDissolveSec = 0.75;
        public const double PlaqueHideSec = 0.82;

        public static OpeningFrameState Evaluate(
            PresentationLine line,
            ShowBlueprintModel bp,
            bool standby,
            double sincePlaqueIgniteSec,
            double showTime)
        {
            var st = new OpeningFrameState
            {
                InStandby = standby,
                StageReveal = 1f,
                ActorOpacity = 1f,
                LightingGain = 1f,
                AllowTwilightSky = true
            };

            if (line == null || bp == null)
            {
                return st;
            }

            string mode = string.IsNullOrWhiteSpace(line.EntryMode) ? "statue-awaken" : line.EntryMode;
            double wake = line.AwakenAtSec;
            double intro = line.IntroDuration;
            double trans = line.TransitionSec;
            bool natural = ShowBlueprintEvaluator.IsNaturalReveal(mode);
            bool hasPrologue = intro > 0.0;
            bool expressWormhole = !hasPrologue && mode == "wormhole-arrive";

            st.AllowStarCore = !hasPrologue && mode == "statue-awaken";
            st.AllowTwilightSky = !hasPrologue && !natural;
            st.IsPrologueSkippable = !standby && hasPrologue && showTime < Math.Max(0.0, wake - 0.5);

            // 1. Interactive Standby Plaque ("等待好戏开幕")
            if (standby)
            {
                st.PlaqueVisible = true;
                st.PlaqueOpacity = 1f;
                st.PlaqueDissolve = 0f;
                st.Darkness = 0.94f;
                st.StageReveal = 0f;
                st.ActorOpacity = 0f;
                st.LightingGain = 0.04f;
                st.AllowStarCore = false;
                return st;
            }

            if (sincePlaqueIgniteSec >= 0.0 && sincePlaqueIgniteSec < PlaqueHideSec)
            {
                st.PlaqueVisible = true;
                st.PlaqueDissolve = (float)MathUtil.Clamp(sincePlaqueIgniteSec / PlaqueDissolveSec, 0.0, 1.0);
                st.PlaqueOpacity = 1f - Smooth(0.0, PlaqueDissolveSec, sincePlaqueIgniteSec);
            }

            // 2. Long Prologue Sequences (default 20s / antigravity 18s / codex 24s)
            if (hasPrologue && showTime < intro)
            {
                string variant = string.IsNullOrWhiteSpace(bp.OpeningVariant) ? "default" : bp.OpeningVariant.Trim().ToLowerInvariant();
                st.HasPrologue = true;
                st.OpeningVariant = variant;
                st.IsAntigravityPrologue = variant == "antigravity";
                st.IsDefaultPrologue = variant == "default";
                st.Is24sVariantPrologue = !st.IsAntigravityPrologue && !st.IsDefaultPrologue;
                st.PrologueTimeSec = (float)showTime;
                st.PrologueDurationSec = (float)intro;
                st.Darkness = 1f - Smooth(intro - 0.95, intro, showTime);

                if (st.IsAntigravityPrologue)
                {
                    // 18s Antigravity prologue: tunnel 1.60..12.60, vault/grotto 10.00..16.15, no book, title 12.15..16.15
                    st.TunnelProgress = (float)MathUtil.Clamp((showTime - 1.60) / (12.60 - 1.60), 0.0, 1.0);
                    st.TunnelAlpha = Smooth(1.20, 2.00, showTime) * (1f - Smooth(11.60, 12.80, showTime));
                    st.VaultAlpha = Smooth(10.00, 11.20, showTime) * (1f - Smooth(15.60, 16.40, showTime));
                    st.BookAlpha = 0f;
                    st.BookAutoProgress = 0f;
                    st.TitleAlpha = Smooth(12.15, 13.05, showTime) * (1f - Smooth(15.55, 16.35, showTime));
                    st.StageReveal = Smooth(17.00, 18.00, showTime);
                    st.ActorOpacity = Smooth(17.20, 18.00, showTime);
                }
                else if (st.Is24sVariantPrologue)
                {
                    // 24s Codex/Codebuddy prologue: tunnel 1.60..12.60, cavern+vault 10.00..22.30, book 11.80..19.80, title 19.00..22.30
                    st.TunnelProgress = (float)MathUtil.Clamp((showTime - 1.60) / (12.60 - 1.60), 0.0, 1.0);
                    st.TunnelAlpha = Smooth(1.20, 2.00, showTime) * (1f - Smooth(11.60, 12.80, showTime));
                    st.VaultAlpha = Smooth(10.00, 13.00, showTime) * (1f - Smooth(21.60, 22.30, showTime));
                    st.BookAlpha = Smooth(11.80, 13.40, showTime) * (1f - Smooth(19.00, 19.80, showTime));
                    st.BookAutoProgress = (float)MathUtil.Clamp((showTime - 13.20) / (18.40 - 13.20), 0.0, 1.0);
                    st.CanTurnCard = showTime >= 12.60 && showTime <= 18.90;
                    st.TitleAlpha = Smooth(19.00, 19.80, showTime) * (1f - Smooth(21.60, 22.30, showTime));
                    st.StageReveal = Smooth(23.00, 24.00, showTime);
                    st.ActorOpacity = Smooth(23.20, 24.00, showTime);
                }
                else
                {
                    // 20s Default wormhole-full: nebula 1.15..5.60, star vault 4.85..18.60, double-sided folio 4.90..16.05, title 15.65..18.55
                    st.TunnelProgress = (float)MathUtil.Clamp((showTime - 1.15) / (5.60 - 1.15), 0.0, 1.0);
                    st.TunnelAlpha = Smooth(1.05, 1.55, showTime) * (1f - Smooth(5.15, 5.85, showTime));
                    st.VaultAlpha = Smooth(4.85, 5.75, showTime) * (1f - Smooth(18.15, 18.60, showTime));
                    st.BookAlpha = Smooth(4.90, 5.65, showTime) * (1f - Smooth(15.55, 16.05, showTime));
                    st.BookAutoProgress = (float)MathUtil.Clamp((showTime - 7.80) / (13.40 - 7.80), 0.0, 1.0);
                    st.CanTurnCard = showTime >= 5.60 && showTime <= 15.40;
                    st.TitleAlpha = Smooth(15.65, 16.05, showTime) * (1f - Smooth(18.15, 18.55, showTime));
                    st.StageReveal = Smooth(19.20, 20.00, showTime);
                    st.ActorOpacity = Smooth(19.35, 20.00, showTime);
                }

                st.LightingGain = Math.Max(0.02f, st.StageReveal);

                // Exact ar/xr/premiere/camera.js intro camera breathing curves
                float settle = Smooth(intro - 1.1, intro - (natural ? 0.2 : 0.0), showTime);
                float mix = 1f - settle;
                if (!st.IsDefaultPrologue)
                {
                    // 18s antigravity & 24s codex/codebuddy: warp tremor + gentle grotto sway + FOV breath
                    float speed = showTime < 4.1
                        ? Smooth(2.4, 4.1, showTime)
                        : (float)Math.Pow(1.0 - Smooth(4.1, 10.6, showTime), 1.35);
                    float tremor = speed * 0.0038f * (1f - Smooth(4.5, 6.4, showTime));
                    float tx = (float)Math.Sin(showTime * 17.3) * tremor;
                    float ty = (float)Math.Cos(showTime * 13.7) * tremor * 0.7f;
                    float sway = Smooth(10.6, 12.6, showTime) * (float)Math.Sin(showTime * 0.35) * 0.06f;
                    st.CameraXOffsetUnity = (tx + sway) * mix;
                    st.CameraYOffsetUnity = ty * mix;
                    st.CameraZOffsetUnity = 0f;
                    st.CameraFovDeltaDeg = ((42f + 4.5f * speed) - 49f) * mix;
                }
                else
                {
                    // 20s default: silky nebula FOV breath + calm arrival drift
                    float warpU = (float)MathUtil.Clamp((showTime - 1.15) / 4.45, 0.0, 1.0);
                    float accel = Smooth(0.22, 0.52, warpU);
                    float decel = 1f - Smooth(0.60, 0.94, warpU);
                    float speed = (float)Math.Pow(Math.Max(0f, accel * decel), 1.2);
                    float arrive = Smooth(1.15, 6.2, showTime);
                    st.CameraXOffsetUnity = 0f;
                    st.CameraYOffsetUnity = (-0.01f + 0.01f * arrive + 0.015f * speed) * mix;
                    st.CameraZOffsetUnity = (-0.22f * (1f - arrive) + 0.06f * speed) * mix;
                    st.CameraFovDeltaDeg = ((39f + 1.0f * arrive + 6.0f * speed) - 49f) * mix;
                }
                return st;
            }

            // 3. Express Wormhole Arrive (entryMode == "wormhole-arrive", no long prologue)
            if (expressWormhole && showTime < wake + 0.65)
            {
                double scale = Math.Max(0.5, wake / 4.5);
                double impactT = 3.62 * scale;
                st.TunnelProgress = (float)MathUtil.Clamp(showTime / Math.Max(0.1, impactT), 0.0, 1.0);
                st.TunnelAlpha = Smooth(0.05, 0.45, showTime) * (1f - Smooth(impactT - 0.15, impactT + 0.45, showTime));
                if (showTime >= impactT)
                {
                    st.TunnelImpactBurst = (float)Math.Exp(-(showTime - impactT) * 5.7);
                }
                st.StageReveal = Smooth(impactT - 0.25, wake, showTime);
                st.ActorOpacity = Smooth(impactT - 0.10, wake, showTime);
                st.LightingGain = Math.Max(0.05f, st.StageReveal + st.TunnelImpactBurst * 0.45f);
                st.Darkness = 1f - st.StageReveal;
                st.CameraFovDeltaDeg = st.TunnelAlpha * 5.5f;
                return st;
            }

            // 4. All 6 entryModes lighting & reveal curves
            switch (mode)
            {
                case "blackout-drop":
                {
                    float dip = Smooth(trans - 0.48, trans, showTime);
                    float snapOn = Smooth(wake - 0.12, wake, showTime);
                    float darkWindow = dip * (1f - snapOn);
                    st.Darkness = darkWindow * 0.96f;
                    st.LightingGain = Math.Max(0.013f, 1f - darkWindow * 0.987f);
                    st.StageReveal = showTime < wake - 0.12 ? 0.18f * (1f - dip) : snapOn;
                    st.ActorOpacity = Smooth(wake - 0.14, wake, showTime);
                    break;
                }
                case "spotlight-reveal":
                {
                    float ramp = Smooth(wake - 2.25, wake, showTime);
                    st.StageReveal = ramp;
                    st.LightingGain = Math.Max(0.06f, ramp);
                    st.ActorOpacity = Smooth(wake - 1.65, wake, showTime);
                    float beamIn = Smooth(wake - 2.25, wake - 1.42, showTime);
                    float beamOut = 1f - Smooth(wake, wake + 0.44, showTime);
                    st.SpotlightBoost = beamIn * beamOut * 2.1f;
                    st.Darkness = (1f - ramp) * 0.72f;
                    break;
                }
                case "theatre-lights":
                {
                    double age = showTime - wake;
                    float spot = Smooth(0.101, 1.10, age);
                    float set = Smooth(0.90, 2.10, age);
                    float full = Smooth(1.80, 3.00, age);
                    float sky = Smooth(2.60, 3.80, age);
                    float power = Math.Max(spot * 0.25f, Math.Max(set * 0.55f, Math.Max(full * 0.85f, sky)));
                    st.StageReveal = power;
                    st.LightingGain = Math.Max(0.03f, 0.92f * power);
                    st.Darkness = (1f - Math.Min(1f, spot + set)) * 0.92f;
                    st.ActorOpacity = age >= 0.0 ? 1f : 0f;
                    st.OverheadShaft = true;
                    st.SpotlightBoost = spot * (1f - 0.88f * full) * 1.9f;
                    st.RimBoost = 1.62f * spot * (1f - 0.7f * full);
                    break;
                }
                case "first-light":
                {
                    double age = showTime - wake;
                    float predawn = 0.16f;
                    float sun = Smooth(-1.2, 2.6, age);
                    float full = Smooth(0.4, 3.4, age);
                    st.StageReveal = predawn + (1f - predawn) * sun;
                    st.LightingGain = predawn + (1f - predawn) * Math.Max(sun * 0.75f, full);
                    st.ActorOpacity = hasPrologue ? Smooth(wake - 0.7, wake, showTime) : 1f;
                    st.RimBoost = (1f - full) * 0.85f;
                    break;
                }
                default: // statue-awaken (or post-prologue)
                {
                    float openRamp = Smooth(0.25, 0.85, showTime);
                    st.StageReveal = hasPrologue ? 1f : Math.Max(0.35f, openRamp);
                    st.LightingGain = hasPrologue ? 1f : (0.45f + 0.55f * Smooth(0.8, wake, showTime));
                    st.ActorOpacity = hasPrologue ? Smooth(wake - 0.7, wake, showTime) : 1f;
                    if (st.AllowStarCore)
                    {
                        float signIn = Smooth(0.08, 0.48, showTime);
                        float signOut = 1f - Smooth(2.25, 2.94, showTime);
                        st.JadeSignOpacity = signIn * signOut;
                    }
                    break;
                }
            }

            return st;
        }

        private static float Smooth(double e0, double e1, double x)
        {
            if (e1 <= e0) return x >= e1 ? 1f : 0f;
            float t = (float)MathUtil.Clamp((x - e0) / (e1 - e0), 0.0, 1.0);
            return t * t * (3f - 2f * t);
        }
    }
}

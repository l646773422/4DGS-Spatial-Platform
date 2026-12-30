using System;

namespace Lumina.Core
{
    public readonly struct PropWindowState
    {
        public readonly float Opacity;
        public readonly bool Visible;
        public readonly float RevealProgress;
        public readonly float DecorOffsetY;
        public readonly float DecorSpinRad;

        public PropWindowState(float opacity, bool visible, float revealProgress, float decorOffsetY = 0f, float decorSpinRad = 0f)
        {
            Opacity = opacity;
            Visible = visible;
            RevealProgress = revealProgress;
            DecorOffsetY = decorOffsetY;
            DecorSpinRad = decorSpinRad;
        }
    }

    /// <summary>
    /// Parity port of ar/xr/show-blueprint.js evaluateBlueprintAtTime() prop/table window evaluation:
    /// - 0.35s linear ramp at AppearSec and DissolveSec
    /// - Continuous-show persistence when dissolve is "end"/"dissolve" or omitted (unbounded)
    /// - Prologue (t &lt; IntroDuration) and Standby gating
    /// - Table-mounted prop opacity clamped by parent table opacity
    /// </summary>
    public static class PropTimelineEvaluator
    {
        public const double EnvelopeFadeSec = 0.35;
        public const float VisibleThreshold = 0.001f;

        public static double ClampShowTime(PresentationLine line, double showTime)
        {
            if (double.IsNaN(showTime)) return 0.0;
            if (line == null) return Math.Max(0.0, showTime);
            double limit = line.Continuous ? double.PositiveInfinity : Math.Max(0.0, line.Duration);
            return MathUtil.Clamp(showTime, 0.0, limit);
        }

        public static float EvaluateEnvelope(double t, double appearSec, double dissolveSec, bool persists)
        {
            if (double.IsNaN(t) || double.IsNaN(appearSec)) return 0f;
            bool unbounded = persists || double.IsPositiveInfinity(dissolveSec);
            if (!unbounded && (double.IsNaN(dissolveSec) || dissolveSec <= appearSec))
                return 0f;

            double fadeIn = (t - appearSec) / EnvelopeFadeSec;
            double fadeOut = unbounded ? double.PositiveInfinity : (dissolveSec - t) / EnvelopeFadeSec;
            return (float)MathUtil.Clamp(Math.Min(fadeIn, fadeOut), 0.0, 1.0);
        }

        public static float EvaluateTableOpacity(
            ShowTableEntry table,
            PresentationLine line,
            double showTime,
            bool inStandby = false)
        {
            if (table == null || inStandby) return 0f;
            double t = ClampShowTime(line, showTime);
            if (line != null && t < line.IntroDuration) return 0f;
            return EvaluateEnvelope(t, table.AppearSec, table.DissolveSec, table.Persists);
        }

        public static PropWindowState EvaluatePropWindow(
            ShowPropEntry prop,
            ShowTableEntry parentTable,
            PresentationLine line,
            double showTime,
            bool inStandby = false)
        {
            if (prop == null || inStandby)
                return new PropWindowState(0f, false, 0f);

            double t = ClampShowTime(line, showTime);
            if (line != null && t < line.IntroDuration)
                return new PropWindowState(0f, false, 0f);

            float opacity = EvaluateEnvelope(t, prop.AppearSec, prop.DissolveSec, prop.Persists);
            if (parentTable != null)
            {
                float tableOpacity = EvaluateEnvelope(t, parentTable.AppearSec, parentTable.DissolveSec, parentTable.Persists);
                opacity = MathF.Min(opacity, tableOpacity);
            }

            bool visible = opacity > VisibleThreshold;
            float reveal = visible ? MathUtil.Clamp(opacity * 1.15f, 0f, 1f) : 0f;

            float offsetY = 0f;
            float spinRad = 0f;
            if (visible && string.Equals(prop.Behavior, "decor", StringComparison.OrdinalIgnoreCase))
            {
                if (prop.DecorFloatAmp > 0f)
                    offsetY = MathF.Sin((float)(t * 2.2)) * prop.DecorFloatAmp;
                if (MathF.Abs(prop.DecorSpinSpeed) > 1e-6f)
                    spinRad = (float)(t * prop.DecorSpinSpeed);
            }

            return new PropWindowState(opacity, visible, reveal, offsetY, spinRad);
        }
    }
}

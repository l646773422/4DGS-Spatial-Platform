using System;

namespace Lumina.Core
{
    public readonly struct OpeningReadinessSnapshot
    {
        public readonly bool StageReady;
        public readonly bool ActorReady;
        public readonly bool MaterialsReady;

        public bool IsFullyReady => StageReady && ActorReady && MaterialsReady;

        public OpeningReadinessSnapshot(bool stageReady, bool actorReady, bool materialsReady)
        {
            StageReady = stageReady;
            ActorReady = actorReady;
            MaterialsReady = materialsReady;
        }
    }

    public readonly struct OpeningReadinessDecision
    {
        public readonly double EffectiveShowTime;
        public readonly bool IsHolding;
        public readonly double HoldElapsedSec;
        public readonly bool TimedOut;

        public OpeningReadinessDecision(
            double effectiveShowTime,
            bool isHolding,
            double holdElapsedSec,
            bool timedOut)
        {
            EffectiveShowTime = effectiveShowTime;
            IsHolding = isHolding;
            HoldElapsedSec = holdElapsedSec;
            TimedOut = timedOut;
        }
    }

    /// <summary>
    /// Pre-reveal 100% readiness gate for OpeningCeremonyController / ShowPlayerController.
    /// Ensures the opening curtain NEVER lifts onto an unfinished stage GLB, unbound SpatialEnv materials,
    /// or unloaded 4DGS actor first frame. Smoothly holds the blackout veil at (introDuration - 0.95s)
    /// until all resources are ready, bounded by MaxHoldSec to prevent infinite stalls.
    /// </summary>
    public sealed class OpeningReadinessGate
    {
        public const double DefaultCurtainLeadSec = 0.95;
        public const double DefaultMaxHoldSec = 8.0;

        public double MaxHoldSec { get; }
        public double CurtainLeadSec { get; }
        public bool IsHolding { get; private set; }
        public double HoldElapsedSec { get; private set; }
        public bool TimedOut { get; private set; }

        public OpeningReadinessGate(double maxHoldSec = DefaultMaxHoldSec, double curtainLeadSec = DefaultCurtainLeadSec)
        {
            MaxHoldSec = Math.Max(0.5, maxHoldSec);
            CurtainLeadSec = Math.Max(0.1, curtainLeadSec);
        }

        public void Reset()
        {
            IsHolding = false;
            HoldElapsedSec = 0.0;
            TimedOut = false;
        }

        public OpeningReadinessDecision Evaluate(
            double requestedShowTime,
            double introDurationSec,
            bool hasPrologue,
            OpeningReadinessSnapshot readiness,
            double dtSec)
        {
            if (!hasPrologue || introDurationSec <= 0.0)
            {
                IsHolding = false;
                HoldElapsedSec = 0.0;
                TimedOut = false;
                return new OpeningReadinessDecision(requestedShowTime, false, 0.0, false);
            }

            double holdPoint = Math.Max(0.0, introDurationSec - CurtainLeadSec);
            if (requestedShowTime < holdPoint)
            {
                IsHolding = false;
                HoldElapsedSec = 0.0;
                TimedOut = false;
                return new OpeningReadinessDecision(requestedShowTime, false, 0.0, false);
            }

            if (readiness.IsFullyReady)
            {
                IsHolding = false;
                TimedOut = false;
                return new OpeningReadinessDecision(requestedShowTime, false, HoldElapsedSec, false);
            }

            if (dtSec > 0.0 && double.IsFinite(dtSec))
            {
                HoldElapsedSec += Math.Min(dtSec, 0.25);
            }

            if (HoldElapsedSec >= MaxHoldSec)
            {
                IsHolding = false;
                TimedOut = true;
                return new OpeningReadinessDecision(requestedShowTime, false, HoldElapsedSec, true);
            }

            IsHolding = true;
            TimedOut = false;
            return new OpeningReadinessDecision(holdPoint, true, HoldElapsedSec, false);
        }
    }
}

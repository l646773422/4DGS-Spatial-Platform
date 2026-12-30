using System;

namespace Lumina.Core
{
    public enum SnapTriggerKind
    {
        None = 0,
        Quick = 1,
        Charged = 2
    }

    public enum SnapActionType
    {
        None = 0,
        IgniteFromStandby = 1,
        ReturnToStandby = 2,
        LiveQuickCue = 3,
        LiveChargedCue = 4,
        BlockedByPermission = 5,
        BlockedByCooldown = 6
    }

    public readonly struct SnapEvaluationResult
    {
        public readonly int Phase; // 0=Idle, 1=Charging, 2=Ready, 3=Released
        public readonly float ChargeProgress;
        public readonly SnapTriggerKind Triggered;
        public readonly Float3 WorldPos;
        public readonly bool Holding;

        public SnapEvaluationResult(int phase, float chargeProgress, SnapTriggerKind triggered, Float3 worldPos, bool holding)
        {
            Phase = phase;
            ChargeProgress = chargeProgress;
            Triggered = triggered;
            WorldPos = worldPos;
            Holding = holding;
        }
    }

    public readonly struct SnapActionDecision
    {
        public readonly SnapActionType Action;
        public readonly SnapTriggerKind Kind;
        public readonly float Strength;
        public readonly bool WarmGold;
        public readonly bool EmitRipple;

        public SnapActionDecision(SnapActionType action, SnapTriggerKind kind, float strength, bool warmGold, bool emitRipple)
        {
            Action = action;
            Kind = kind;
            Strength = strength;
            WarmGold = warmGold;
            EmitRipple = emitRipple;
        }
    }

    /// <summary>
    /// Parity port of ar/xr/premiere/input.js snap() + ar/xr/premiere/scene.js quick/charge snap semantics:
    /// - Quick snap: confirmed thumb-middle contact >= 40ms, released < 260ms without tracking loss.
    /// - Charged snap: continuous hold >= 950ms (progress ramps linearly over [260ms, 950ms]) then released.
    /// - Early release in the [260ms, 950ms) charge window cancels cleanly (never misfires quick snap).
    /// </summary>
    public sealed class SnapGestureEvaluator
    {
        public const double MinContactSec = 0.04;
        public const double QuickMaxSec = 0.26;
        public const double ChargeReadySec = 0.95;
        public const double GraceSec = 0.32;
        public const double CooldownSec = 0.45;
        public const double ReleaseFlashSec = 0.26;
        public const double PostIgniteReturnLockoutSec = 1.20;

        public const float InitialMiddleMaxMeters = 0.024f;
        public const float HoldingMiddleMaxMeters = 0.030f;
        public const float InitialIndexSpreadMinMeters = 0.020f;
        public const float HoldingIndexSpreadMinMeters = 0.018f;
        public const float InitialSpreadMarginMeters = 0.004f;
        public const float HoldingSpreadMarginMeters = 0.002f;
        public const float ReleaseMiddleMinMeters = 0.044f;

        public const float QuickCueStrength = 0.32f;
        public const float ChargedCueStrength = 0.44f;

        private bool _hasSnap;
        private double _sinceSec;
        private double _lastContactSec;
        private bool _interrupted;
        private bool _trackingLost;
        private bool _standbyAtStart;
        private Float3 _lastThumbPos;
        private Float3 _lastWristPos;
        private Float3 _lastMiddlePos;
        private double _cooldownUntilSec = double.NegativeInfinity;
        private double _releaseFlashUntilSec = double.NegativeInfinity;

        public void Reset()
        {
            _hasSnap = false;
            _interrupted = false;
            _trackingLost = false;
        }

        public SnapEvaluationResult Update(
            in HandFrame21 left,
            in HandFrame21 right,
            Float3 viewerPos,
            Float3 viewerForward,
            double nowSec,
            bool inStandby)
        {
            if (nowSec < _releaseFlashUntilSec)
            {
                return new SnapEvaluationResult(3, 1f, SnapTriggerKind.None, _lastThumbPos, false);
            }
            if (nowSec < _cooldownUntilSec)
            {
                return default;
            }

            bool picked = TrySampleHand(left, viewerPos, viewerForward, inStandby, out var sample);
            if (!picked)
            {
                picked = TrySampleHand(right, viewerPos, viewerForward, inStandby, out sample);
            }

            if (!picked)
            {
                if (_hasSnap)
                {
                    if ((nowSec - _lastContactSec) > GraceSec)
                    {
                        _hasSnap = false;
                        return default;
                    }
                    _interrupted = true;
                    _trackingLost = true;
                    return BuildHoldingResult(nowSec);
                }
                return default;
            }

            if (_hasSnap && _standbyAtStart != inStandby)
            {
                _hasSnap = false;
            }

            if (_hasSnap)
            {
                double dt = Math.Min(0.04, Math.Max(0.0, nowSec - _lastContactSec));
                if ((sample.Wrist - _lastWristPos).Length > 0.02 + 2.5 * dt ||
                    (sample.Thumb - _lastThumbPos).Length > 0.04 + 3.0 * dt ||
                    (sample.Middle - _lastMiddlePos).Length > 0.10 + 2.0 * dt)
                {
                    _hasSnap = false;
                }
            }

            if (sample.Contact)
            {
                bool resume = _hasSnap && (!_interrupted || (_lastContactSec - _sinceSec) >= QuickMaxSec);
                if (!resume)
                {
                    _sinceSec = nowSec;
                    _standbyAtStart = inStandby;
                    _trackingLost = false;
                }
                _hasSnap = true;
                _interrupted = false;
                _lastContactSec = nowSec;
                _lastThumbPos = sample.Thumb;
                _lastWristPos = sample.Wrist;
                _lastMiddlePos = sample.Middle;
                return BuildHoldingResult(nowSec);
            }

            if (!_hasSnap) return default;

            bool lost = sample.IndexSpread < HoldingIndexSpreadMinMeters;
            if (lost || sample.MiddleGap < ReleaseMiddleMinMeters)
            {
                if ((nowSec - _lastContactSec) > GraceSec)
                {
                    _hasSnap = false;
                    return default;
                }
                _interrupted = true;
                if (lost) _trackingLost = true;
                return BuildHoldingResult(nowSec);
            }

            double confirmedContactDur = _lastContactSec - _sinceSec;
            double totalDur = nowSec - _sinceSec;
            bool quick = confirmedContactDur >= MinContactSec && totalDur < QuickMaxSec && !_trackingLost;
            double effectiveEnd = _interrupted ? _lastContactSec : nowSec;
            bool ready = !_trackingLost && (effectiveEnd - _sinceSec) >= ChargeReadySec;

            // Single-frame early separation during charge window -> require next-frame confirmation
            if (!ready && confirmedContactDur >= QuickMaxSec && !_interrupted)
            {
                _interrupted = true;
                return BuildHoldingResult(nowSec);
            }

            Float3 releasePos = _lastThumbPos;
            _hasSnap = false;
            _interrupted = false;
            _trackingLost = false;

            if (quick || ready)
            {
                _cooldownUntilSec = nowSec + CooldownSec;
                _releaseFlashUntilSec = nowSec + ReleaseFlashSec;
                return new SnapEvaluationResult(
                    3,
                    ready ? 1f : 0f,
                    quick ? SnapTriggerKind.Quick : SnapTriggerKind.Charged,
                    releasePos,
                    false);
            }

            // Released inside [QuickMaxSec, ChargeReadySec) without completing charge -> clean cancel
            return default;
        }

        public static SnapActionDecision ResolveAction(
            SnapTriggerKind kind,
            bool inStandby,
            bool wantsStandby,
            double sincePlaqueIgnitedSec,
            ShowInteractionsConfig config)
        {
            if (kind == SnapTriggerKind.None)
                return new SnapActionDecision(SnapActionType.None, kind, 0f, false, false);

            bool allowSnap = config == null || config.AllowSnap;
            if (!allowSnap)
                return new SnapActionDecision(SnapActionType.BlockedByPermission, kind, 0f, false, false);

            float strength = kind == SnapTriggerKind.Charged ? ChargedCueStrength : QuickCueStrength;
            bool allowRipple = config == null || config.AllowWaveRipple;

            if (inStandby)
            {
                return new SnapActionDecision(
                    SnapActionType.IgniteFromStandby,
                    kind,
                    strength,
                    warmGold: true,
                    emitRipple: true);
            }

            if (kind == SnapTriggerKind.Charged)
            {
                if (wantsStandby)
                {
                    if (sincePlaqueIgnitedSec >= 0.0 && sincePlaqueIgnitedSec < PostIgniteReturnLockoutSec)
                        return new SnapActionDecision(SnapActionType.BlockedByCooldown, kind, 0f, false, false);

                    return new SnapActionDecision(
                        SnapActionType.ReturnToStandby,
                        kind,
                        strength,
                        warmGold: false,
                        emitRipple: false);
                }

                return new SnapActionDecision(
                    SnapActionType.LiveChargedCue,
                    kind,
                    strength,
                    warmGold: true,
                    emitRipple: allowRipple);
            }

            // Quick snap while performing -> crisp stage cue without abruptly kicking user out to standby
            return new SnapActionDecision(
                SnapActionType.LiveQuickCue,
                kind,
                strength,
                warmGold: true,
                emitRipple: allowRipple);
        }

        private SnapEvaluationResult BuildHoldingResult(double nowSec)
        {
            double dt = Math.Max(0.0, _lastContactSec - _sinceSec);
            if (dt < QuickMaxSec)
            {
                return new SnapEvaluationResult(0, 0f, SnapTriggerKind.None, _lastThumbPos, true);
            }
            float progress = (float)MathUtil.Clamp((dt - QuickMaxSec) / (ChargeReadySec - QuickMaxSec), 0.0, 1.0);
            int phase = dt >= ChargeReadySec ? 2 : 1;
            return new SnapEvaluationResult(phase, progress, SnapTriggerKind.None, _lastThumbPos, true);
        }

        private struct HandSnapSample
        {
            public bool Contact;
            public float MiddleGap;
            public float IndexSpread;
            public Float3 Thumb;
            public Float3 Wrist;
            public Float3 Middle;
        }

        private bool TrySampleHand(
            in HandFrame21 hand,
            Float3 viewerPos,
            Float3 viewerForward,
            bool inStandby,
            out HandSnapSample sample)
        {
            sample = default;
            if (!hand.Tracked || hand.Joints == null || hand.Joints.Length < 21) return false;

            Float3 wrist = hand.Joints[0];
            Float3 delta = wrist - viewerPos;
            float dist = delta.Length;
            if (dist < 0.15f || dist > 0.85f) return false;
            if (delta.Y < (inStandby ? -0.52f : -0.38f)) return false;

            float flatFwdLen = MathF.Sqrt(viewerForward.X * viewerForward.X + viewerForward.Z * viewerForward.Z);
            float ahead = delta.X * viewerForward.X + delta.Z * viewerForward.Z;
            if (ahead < 0.12f * flatFwdLen || ahead <= 0f) return false;

            Float3 knuckle = hand.Joints[9];
            Float3 palmDir = (knuckle - wrist).Normalized();
            if (!inStandby && palmDir.Y < -0.65f) return false;
            if (Float3.Dot(delta.Normalized(), viewerForward) < (inStandby ? 0.25f : 0.45f)) return false;

            Float3 thumb = hand.Joints[4];
            Float3 indexTip = hand.Joints[8];
            Float3 midTip = hand.Joints[12];
            Float3 midDistal = hand.Joints[11];

            float middleGap = DistancePointToSegment(thumb, midDistal, midTip);
            float indexSpread = (thumb - indexTip).Length;

            bool contact = _hasSnap
                ? (middleGap <= HoldingMiddleMaxMeters && indexSpread >= HoldingIndexSpreadMinMeters && indexSpread >= middleGap + HoldingSpreadMarginMeters)
                : (middleGap <= InitialMiddleMaxMeters && indexSpread >= InitialIndexSpreadMinMeters && indexSpread >= middleGap + InitialSpreadMarginMeters);

            sample = new HandSnapSample
            {
                Contact = contact,
                MiddleGap = middleGap,
                IndexSpread = indexSpread,
                Thumb = thumb,
                Wrist = wrist,
                Middle = midTip
            };
            return true;
        }

        private static float DistancePointToSegment(Float3 p, Float3 a, Float3 b)
        {
            Float3 ab = b - a;
            float lenSq = Float3.Dot(ab, ab);
            if (lenSq <= 1e-8f) return (p - a).Length;
            float t = MathUtil.Clamp(Float3.Dot(p - a, ab) / lenSq, 0f, 1f);
            Float3 proj = a + ab * t;
            return (p - proj).Length;
        }
    }
}

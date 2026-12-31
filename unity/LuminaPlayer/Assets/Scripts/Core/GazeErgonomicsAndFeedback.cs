using System;

namespace Lumina.Core
{
    public readonly struct DockCellSpec
    {
        public readonly string Id;
        public readonly float WidthMeters;

        public DockCellSpec(string id, float widthMeters)
        {
            Id = id;
            WidthMeters = widthMeters;
        }
    }

    /// <summary>
    /// Wave 5 Phase 2 ergonomic layout specification for StagePillV2 Dock &amp; UI hit-slop.
    /// Splits the 13 expanded controls into two balanced floating rows (6 + 7) so every single
    /// interactive button guarantees &gt;= 5.8 deg effective angular width at typical VR viewing
    /// distance (0.98m) with clean anti-crosstalk spacing.
    /// </summary>
    public static class DockErgonomicsSpec
    {
        public const float TypicalVrDistanceMeters = 0.98f;
        public const float MinComfortableAngularWidthDeg = 5.8f;
        public const float RowVisualHeightMeters = 0.098f;
        public const float ButtonHitSlopHeightMeters = 0.116f;
        public const float SeekHitSlopHeightMeters = 0.132f;
        public const float Row1OffsetYMeters = 0.120f;
        public const float Row2OffsetYMeters = 0.236f;

        public static readonly DockCellSpec[] Row0 =
        {
            new DockCellSpec("title",   0.206f),
            new DockCellSpec("play",    0.112f),
            new DockCellSpec("seek",    0.265f),
            new DockCellSpec("mute",    0.112f),
            new DockCellSpec("reality", 0.133f),
            new DockCellSpec("more",    0.112f),
            new DockCellSpec("exit",    0.112f)
        };

        // Expanded sub-row 1 (6 wide cells, total 1.032m, each cell 0.172m -> ~10.0 deg visual, ~9.0 deg collider)
        public static readonly DockCellSpec[] Row1 =
        {
            new DockCellSpec("replay",   0.172f),
            new DockCellSpec("venue",    0.172f),
            new DockCellSpec("recenter", 0.172f),
            new DockCellSpec("swap",     0.172f),
            new DockCellSpec("palm",     0.172f),
            new DockCellSpec("lens",     0.172f)
        };

        // Expanded sub-row 2 (7 wide cells, total 1.036m, each cell 0.148m -> ~8.6 deg visual, ~7.8 deg collider)
        public static readonly DockCellSpec[] Row2 =
        {
            new DockCellSpec("comfort", 0.148f),
            new DockCellSpec("refl",    0.148f),
            new DockCellSpec("fusion",  0.148f),
            new DockCellSpec("sandbox", 0.148f),
            new DockCellSpec("quality", 0.148f),
            new DockCellSpec("debug",   0.148f),
            new DockCellSpec("guide",   0.148f)
        };

        public static float ComputeAngularWidthDeg(float widthMeters, float distanceMeters = TypicalVrDistanceMeters)
        {
            if (widthMeters <= 0f || distanceMeters <= 1e-4f) return 0f;
            return 2f * MathF.Atan((widthMeters * 0.5f) / distanceMeters) * (180f / MathF.PI);
        }

        public static float ComputeEffectiveColliderWidth(float cellWidthMeters, int rowIndex)
        {
            // Leave clear anti-crosstalk margin between adjacent cells while staying well above 5.8 deg
            float fillRatio = rowIndex == 0 ? 0.94f : 0.90f;
            return cellWidthMeters * fillRatio;
        }

        public static float ComputeEffectiveColliderHeight(string cellId)
        {
            if (string.Equals(cellId, "seek", StringComparison.OrdinalIgnoreCase))
                return SeekHitSlopHeightMeters;
            return ButtonHitSlopHeightMeters;
        }

        public static float SumRowWidth(DockCellSpec[] row)
        {
            float sum = 0f;
            if (row == null) return 0f;
            for (int i = 0; i < row.Length; i++) sum += row[i].WidthMeters;
            return sum;
        }
    }

    public readonly struct UiFeedbackEmission
    {
        public readonly bool PlayAudio;
        public readonly bool TriggerHaptic;
        public readonly float HapticAmplitude;
        public readonly float HapticDurationSec;

        public UiFeedbackEmission(bool playAudio, bool triggerHaptic, float hapticAmplitude, float hapticDurationSec)
        {
            PlayAudio = playAudio;
            TriggerHaptic = triggerHaptic;
            HapticAmplitude = hapticAmplitude;
            HapticDurationSec = hapticDurationSec;
        }
    }

    /// <summary>
    /// Pure C# cooldown, target-change, and mute gate for spatial UI hover/confirm/scrub feedback.
    /// Zero allocations on hot path; guarantees strict silence when muted and anti-spam cooldown during saccades.
    /// </summary>
    public sealed class UiFeedbackGate
    {
        public const double HoverMinCooldownSec = 0.080;
        public const double ConfirmMinCooldownSec = 0.055;
        public const double ScrubTickMinCooldownSec = 0.045;
        public const float ScrubTickStepFraction = 0.025f;

        public const float HoverHapticAmplitude = 0.10f;
        public const float HoverHapticDurationSec = 0.015f;
        public const float ConfirmHapticAmplitude = 0.25f;
        public const float ConfirmHapticDurationSec = 0.028f;
        public const float ScrubTickHapticAmplitude = 0.06f;
        public const float ScrubTickHapticDurationSec = 0.010f;

        private string _lastHoveredId = "";
        private double _lastHoverFiredSec = -10.0;
        private double _lastConfirmFiredSec = -10.0;
        private double _lastScrubTickSec = -10.0;
        private float _lastScrubTickFrac = -1f;

        public int HoverSoundCount { get; private set; }
        public int ConfirmSoundCount { get; private set; }
        public int ScrubTickSoundCount { get; private set; }
        public int HoverHapticCount { get; private set; }
        public int ConfirmHapticCount { get; private set; }
        public int MutedSuppressedCount { get; private set; }

        public void ResetCounters()
        {
            HoverSoundCount = 0;
            ConfirmSoundCount = 0;
            ScrubTickSoundCount = 0;
            HoverHapticCount = 0;
            ConfirmHapticCount = 0;
            MutedSuppressedCount = 0;
        }

        public void ResetState()
        {
            _lastHoveredId = "";
            _lastHoverFiredSec = -10.0;
            _lastConfirmFiredSec = -10.0;
            _lastScrubTickSec = -10.0;
            _lastScrubTickFrac = -1f;
        }

        /// <summary>
        /// Evaluates hover target transitions. Only emits when entering a NEW non-empty interactive target
        /// and respecting HoverMinCooldownSec (80ms) so fast eye sweeps stay calm and refined.
        /// </summary>
        public UiFeedbackEmission EvaluateHover(string currentHoveredId, double nowSec, bool muted, bool hapticsAvailable)
        {
            string norm = currentHoveredId ?? "";
            if (string.Equals(norm, _lastHoveredId, StringComparison.Ordinal))
            {
                return default;
            }
            _lastHoveredId = norm;

            if (norm.Length == 0)
            {
                return default;
            }

            if ((nowSec - _lastHoverFiredSec) < HoverMinCooldownSec)
            {
                return default;
            }
            _lastHoverFiredSec = nowSec;

            bool playAudio = !muted;
            if (playAudio) HoverSoundCount++;
            else MutedSuppressedCount++;

            bool fireHaptic = hapticsAvailable;
            if (fireHaptic) HoverHapticCount++;

            return new UiFeedbackEmission(playAudio, fireHaptic, HoverHapticAmplitude, HoverHapticDurationSec);
        }

        public UiFeedbackEmission EvaluateConfirm(double nowSec, bool muted, bool hapticsAvailable)
        {
            if ((nowSec - _lastConfirmFiredSec) < ConfirmMinCooldownSec)
            {
                return default;
            }
            _lastConfirmFiredSec = nowSec;

            bool playAudio = !muted;
            if (playAudio) ConfirmSoundCount++;
            else MutedSuppressedCount++;

            bool fireHaptic = hapticsAvailable;
            if (fireHaptic) ConfirmHapticCount++;

            return new UiFeedbackEmission(playAudio, fireHaptic, ConfirmHapticAmplitude, ConfirmHapticDurationSec);
        }

        public UiFeedbackEmission EvaluateScrubStep(float currentFraction, double nowSec, bool muted, bool hapticsAvailable)
        {
            if (_lastScrubTickFrac < 0f)
            {
                _lastScrubTickFrac = currentFraction;
                return default;
            }
            if (MathF.Abs(currentFraction - _lastScrubTickFrac) < ScrubTickStepFraction)
            {
                return default;
            }
            if ((nowSec - _lastScrubTickSec) < ScrubTickMinCooldownSec)
            {
                return default;
            }

            _lastScrubTickFrac = currentFraction;
            _lastScrubTickSec = nowSec;

            bool playAudio = !muted;
            if (playAudio) ScrubTickSoundCount++;
            else MutedSuppressedCount++;

            return new UiFeedbackEmission(playAudio, hapticsAvailable, ScrubTickHapticAmplitude, ScrubTickHapticDurationSec);
        }

        public void ClearScrubAnchor()
        {
            _lastScrubTickFrac = -1f;
        }
    }

    /// <summary>
    /// VisionOS-style Look-Pinch-Scrub state machine for the StageDock timeline seek bar.
    /// Gaze acquires the seek bar; holding pinch/trigger locks scrubbing so the viewer can look back up
    /// at the dancer while dragging horizontally with their hand/controller, releasing to commit.
    /// </summary>
    public sealed class LookPinchScrubStateMachine
    {
        public const float DefaultFullBarHandTravelMeters = 0.42f;
        public const float MaxSeekFraction = 0.995f;

        public bool IsScrubbing { get; private set; }
        public bool HeldByLeftHand { get; private set; }
        public float StartFraction { get; private set; }
        public float CurrentFraction { get; private set; }
        public bool UsedHandDisplacement { get; private set; }

        private Float3 _handStartPos;
        private Float3 _horizontalAxis = new Float3(1f, 0f, 0f);

        public void BeginScrub(float initialFraction, bool heldByLeftHand, bool hasHandPose, Float3 handStartPos, Float3 horizontalAxis)
        {
            IsScrubbing = true;
            HeldByLeftHand = heldByLeftHand;
            StartFraction = MathUtil.Clamp(initialFraction, 0f, MaxSeekFraction);
            CurrentFraction = StartFraction;
            UsedHandDisplacement = hasHandPose;
            _handStartPos = handStartPos;
            _horizontalAxis = OneEuroDirectionFilter.NormalizeOrFallback(horizontalAxis, new Float3(1f, 0f, 0f));
        }

        public float UpdateHandScrub(Float3 handCurrentPos, float fullBarTravelMeters = DefaultFullBarHandTravelMeters)
        {
            if (!IsScrubbing) return CurrentFraction;
            float travel = MathF.Max(0.10f, fullBarTravelMeters);
            float dx = handCurrentPos.X - _handStartPos.X;
            float dy = handCurrentPos.Y - _handStartPos.Y;
            float dz = handCurrentPos.Z - _handStartPos.Z;
            float lateral = dx * _horizontalAxis.X + dy * _horizontalAxis.Y + dz * _horizontalAxis.Z;
            CurrentFraction = MathUtil.Clamp(StartFraction + lateral / travel, 0f, MaxSeekFraction);
            return CurrentFraction;
        }

        public float UpdateDirectFraction(float fraction)
        {
            if (!IsScrubbing) return CurrentFraction;
            CurrentFraction = MathUtil.Clamp(fraction, 0f, MaxSeekFraction);
            return CurrentFraction;
        }

        public float EndScrub()
        {
            float finalFrac = CurrentFraction;
            IsScrubbing = false;
            HeldByLeftHand = false;
            UsedHandDisplacement = false;
            return finalFrac;
        }

        public void Cancel()
        {
            IsScrubbing = false;
            HeldByLeftHand = false;
            UsedHandDisplacement = false;
        }
    }
}

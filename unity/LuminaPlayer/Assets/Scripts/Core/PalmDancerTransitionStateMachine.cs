using System;

namespace Lumina.Core
{
    public enum PalmDancerPhase
    {
        StageIdle = 0,
        EnteringVanish = 1,
        EnteringGap = 2,
        EnteringAppear = 3,
        PalmActive = 4,
        ExitingVanish = 5,
        ExitingGap = 6,
        ExitingAppear = 7
    }

    public struct PalmDancerTransitionOutput
    {
        public PalmDancerPhase Phase;
        public float PhaseProgress;
        public bool IsAtPalm;
        public bool IsVisible;
        public bool IsTransitioning;
        public bool RelocateToPalmNow;
        public bool RestoreToStageNow;
        public ActorPoseSnapshot SavedStagePose;
        public float OpacityMultiplier;
        public int ShaderFxMode;
        public float ShaderFxProgress;
        public float TargetHeightMeters;
        public float PalmVerticalSettleOffsetMeters;
        public bool ShowArrivalHalo;
        public bool ArrivalHaloAtPalm;
        public float ArrivalHaloProgress;
        public bool AcousticPalmMode;
    }

    /// <summary>
    /// Deterministic multi-phase transition state machine for Palm Dancer (掌上舞者):
    ///   Enter: StageIdle -> EnteringVanish (0.36s dissolve on stage) -> EnteringGap (0.10s invisible beat,
    ///          relocate cleanly to palm) -> EnteringAppear (0.40s golden stardust coalesce on palm) -> PalmActive
    ///   Exit:  PalmActive -> ExitingVanish (0.34s dissolve on palm) -> ExitingGap (0.10s invisible beat,
    ///          restore exact saved stage pose) -> ExitingAppear (0.38s coalesce on stage) -> StageIdle
    /// Guarantees the dancer NEVER flies mid-air between stage and hand and NEVER shows double-vision ghosts,
    /// supports smooth mid-transition reversal, and resets cleanly with zero cross-show state leakage.
    /// </summary>
    public sealed class PalmDancerTransitionStateMachine
    {
        public const double EnteringVanishSec = 0.36;
        public const double EnteringGapSec = 0.10;
        public const double EnteringAppearSec = 0.40;
        public const double ExitingVanishSec = 0.34;
        public const double ExitingGapSec = 0.10;
        public const double ExitingAppearSec = 0.38;

        public const int FxModeNone = 0;
        public const int FxModeVanish = 16;
        public const int FxModeAppear = 17;

        public const float DefaultStageHeightMeters = 1.6f;
        public const float DefaultPalmHeightMeters = 0.28f;
        public const float PalmLandingDropMeters = 0.028f;

        private PalmDancerPhase _phase = PalmDancerPhase.StageIdle;
        private double _phaseElapsedSec;
        private bool _hasSavedStagePose;
        private ActorPoseSnapshot _savedStagePose;
        private float _activePalmHeightMeters = DefaultPalmHeightMeters;

        private PalmDancerPhase? _debugHoldPhase;
        private float? _debugHoldProgress;

        public PalmDancerPhase Phase => _phase;
        public float PhaseProgress => ComputePhaseProgress(_phase, _phaseElapsedSec);
        public bool HasSavedStagePose => _hasSavedStagePose;
        public ActorPoseSnapshot SavedStagePose => _savedStagePose;
        public bool IsAtPalm => IsPalmHostedPhase(_phase);
        public bool IsTransitioning => _phase != PalmDancerPhase.StageIdle && _phase != PalmDancerPhase.PalmActive;
        public bool IsPalmModeEngaged =>
            _phase == PalmDancerPhase.EnteringVanish ||
            _phase == PalmDancerPhase.EnteringGap ||
            _phase == PalmDancerPhase.EnteringAppear ||
            _phase == PalmDancerPhase.PalmActive;

        public void SetDebugHold(PalmDancerPhase? phase, float? progress)
        {
            _debugHoldPhase = phase;
            if (phase.HasValue && progress.HasValue && float.IsFinite(progress.Value))
                _debugHoldProgress = MathUtil.Clamp(progress.Value, 0f, 1f);
            else if (phase.HasValue)
                _debugHoldProgress = 0.5f;
            else
                _debugHoldProgress = null;
        }

        public static bool TryParsePhase(string raw, out PalmDancerPhase phase)
        {
            phase = PalmDancerPhase.StageIdle;
            if (string.IsNullOrWhiteSpace(raw)) return false;
            string norm = raw.Trim().ToLowerInvariant().Replace("_", "").Replace("-", "");
            switch (norm)
            {
                case "stageidle":
                case "idle":
                    phase = PalmDancerPhase.StageIdle;
                    return true;
                case "enteringvanish":
                case "vanish":
                case "stagevanish":
                    phase = PalmDancerPhase.EnteringVanish;
                    return true;
                case "enteringgap":
                case "gap":
                    phase = PalmDancerPhase.EnteringGap;
                    return true;
                case "enteringappear":
                case "appear":
                case "palmappear":
                    phase = PalmDancerPhase.EnteringAppear;
                    return true;
                case "palmactive":
                case "palm":
                    phase = PalmDancerPhase.PalmActive;
                    return true;
                case "exitingvanish":
                case "palmvanish":
                    phase = PalmDancerPhase.ExitingVanish;
                    return true;
                case "exitinggap":
                    phase = PalmDancerPhase.ExitingGap;
                    return true;
                case "exitingappear":
                case "stageappear":
                    phase = PalmDancerPhase.ExitingAppear;
                    return true;
                default:
                    return false;
            }
        }

        public PalmDancerTransitionOutput Update(
            bool wantPalm,
            double dtSec,
            in ActorPoseSnapshot currentActorPose,
            float targetPalmHeightMeters = DefaultPalmHeightMeters)
        {
            if (double.IsNaN(dtSec) || double.IsInfinity(dtSec) || dtSec < 0.0) dtSec = 0.0;
            if (targetPalmHeightMeters > 0.03f && float.IsFinite(targetPalmHeightMeters))
                _activePalmHeightMeters = targetPalmHeightMeters;

            bool relocateToPalmNow = false;
            bool restoreToStageNow = false;

            // Handle intent transitions & mid-flight reversal cleanly without teleporting
            if (wantPalm)
            {
                switch (_phase)
                {
                    case PalmDancerPhase.StageIdle:
                        CaptureStagePoseIfUnset(currentActorPose);
                        _phase = PalmDancerPhase.EnteringVanish;
                        _phaseElapsedSec = 0.0;
                        break;

                    case PalmDancerPhase.ExitingVanish:
                    {
                        float p = ComputePhaseProgress(PalmDancerPhase.ExitingVanish, _phaseElapsedSec);
                        _phase = PalmDancerPhase.EnteringAppear;
                        _phaseElapsedSec = (1.0 - p) * EnteringAppearSec;
                        break;
                    }

                    case PalmDancerPhase.ExitingGap:
                    {
                        // Still completely invisible -> cleanly relocate back to palm without visual pop
                        _phase = PalmDancerPhase.EnteringGap;
                        _phaseElapsedSec = 0.0;
                        relocateToPalmNow = true;
                        break;
                    }

                    case PalmDancerPhase.ExitingAppear:
                    {
                        float p = ComputePhaseProgress(PalmDancerPhase.ExitingAppear, _phaseElapsedSec);
                        _phase = PalmDancerPhase.EnteringVanish;
                        _phaseElapsedSec = (1.0 - p) * EnteringVanishSec;
                        break;
                    }
                }
            }
            else
            {
                switch (_phase)
                {
                    case PalmDancerPhase.PalmActive:
                        _phase = PalmDancerPhase.ExitingVanish;
                        _phaseElapsedSec = 0.0;
                        break;

                    case PalmDancerPhase.EnteringVanish:
                    {
                        float p = ComputePhaseProgress(PalmDancerPhase.EnteringVanish, _phaseElapsedSec);
                        _phase = PalmDancerPhase.ExitingAppear;
                        _phaseElapsedSec = (1.0 - p) * ExitingAppearSec;
                        break;
                    }

                    case PalmDancerPhase.EnteringGap:
                    {
                        // Still completely invisible -> restore to stage without visual pop
                        _phase = PalmDancerPhase.ExitingGap;
                        _phaseElapsedSec = 0.0;
                        restoreToStageNow = _hasSavedStagePose;
                        break;
                    }

                    case PalmDancerPhase.EnteringAppear:
                    {
                        float p = ComputePhaseProgress(PalmDancerPhase.EnteringAppear, _phaseElapsedSec);
                        _phase = PalmDancerPhase.ExitingVanish;
                        _phaseElapsedSec = (1.0 - p) * ExitingVanishSec;
                        break;
                    }
                }
            }

            // Advance active timed phase (with optional deterministic debug hold for E2E verification)
            AdvancePhaseTimer(dtSec, ref relocateToPalmNow, ref restoreToStageNow);

            return BuildOutput(relocateToPalmNow, restoreToStageNow, currentActorPose);
        }

        public PalmDancerTransitionOutput Reset(bool restoreSavedStagePose)
        {
            bool shouldRestore = restoreSavedStagePose && _hasSavedStagePose && _phase != PalmDancerPhase.StageIdle;
            ActorPoseSnapshot restored = _savedStagePose;

            _phase = PalmDancerPhase.StageIdle;
            _phaseElapsedSec = 0.0;
            _hasSavedStagePose = false;
            _savedStagePose = default;
            _debugHoldPhase = null;
            _debugHoldProgress = null;

            return new PalmDancerTransitionOutput
            {
                Phase = PalmDancerPhase.StageIdle,
                PhaseProgress = 1f,
                IsAtPalm = false,
                IsVisible = true,
                IsTransitioning = false,
                RelocateToPalmNow = false,
                RestoreToStageNow = shouldRestore,
                SavedStagePose = restored,
                OpacityMultiplier = 1f,
                ShaderFxMode = FxModeNone,
                ShaderFxProgress = 1f,
                TargetHeightMeters = shouldRestore && restored.TargetHeightMeters > 0.05f
                    ? restored.TargetHeightMeters
                    : DefaultStageHeightMeters,
                PalmVerticalSettleOffsetMeters = 0f,
                ShowArrivalHalo = false,
                ArrivalHaloAtPalm = false,
                ArrivalHaloProgress = 0f,
                AcousticPalmMode = false
            };
        }

        private void CaptureStagePoseIfUnset(in ActorPoseSnapshot pose)
        {
            if (!_hasSavedStagePose)
            {
                _savedStagePose = pose;
                if (_savedStagePose.TargetHeightMeters <= 0.05f)
                    _savedStagePose.TargetHeightMeters = DefaultStageHeightMeters;
                _hasSavedStagePose = true;
            }
        }

        private void AdvancePhaseTimer(double dtSec, ref bool relocateToPalmNow, ref bool restoreToStageNow)
        {
            double remaining = dtSec;
            int guard = 0;
            while (guard++ < 4)
            {
                double dur = GetPhaseDuration(_phase);
                if (dur <= 0.0) return;

                double nextElapsed = _phaseElapsedSec + remaining;
                if (_debugHoldPhase.HasValue && _debugHoldPhase.Value == _phase && _debugHoldProgress.HasValue)
                {
                    double holdElapsed = _debugHoldProgress.Value * dur;
                    _phaseElapsedSec = Math.Min(nextElapsed, holdElapsed);
                    return;
                }

                if (nextElapsed < dur)
                {
                    _phaseElapsedSec = nextElapsed;
                    return;
                }

                remaining = nextElapsed - dur;
                _phaseElapsedSec = 0.0;

                switch (_phase)
                {
                    case PalmDancerPhase.EnteringVanish:
                        _phase = PalmDancerPhase.EnteringGap;
                        relocateToPalmNow = true;
                        break;

                    case PalmDancerPhase.EnteringGap:
                        _phase = PalmDancerPhase.EnteringAppear;
                        break;

                    case PalmDancerPhase.EnteringAppear:
                        _phase = PalmDancerPhase.PalmActive;
                        return;

                    case PalmDancerPhase.ExitingVanish:
                        _phase = PalmDancerPhase.ExitingGap;
                        restoreToStageNow = _hasSavedStagePose;
                        break;

                    case PalmDancerPhase.ExitingGap:
                        _phase = PalmDancerPhase.ExitingAppear;
                        break;

                    case PalmDancerPhase.ExitingAppear:
                        _phase = PalmDancerPhase.StageIdle;
                        _hasSavedStagePose = false;
                        _savedStagePose = default;
                        return;

                    default:
                        return;
                }
            }
        }

        private PalmDancerTransitionOutput BuildOutput(
            bool relocateToPalmNow,
            bool restoreToStageNow,
            in ActorPoseSnapshot currentActorPose)
        {
            float p = ComputePhaseProgress(_phase, _phaseElapsedSec);
            float stageHeight = _hasSavedStagePose && _savedStagePose.TargetHeightMeters > 0.05f
                ? _savedStagePose.TargetHeightMeters
                : (currentActorPose.TargetHeightMeters > 0.05f ? currentActorPose.TargetHeightMeters : DefaultStageHeightMeters);

            bool atPalm = IsPalmHostedPhase(_phase);
            bool visible = _phase != PalmDancerPhase.EnteringGap && _phase != PalmDancerPhase.ExitingGap;

            float opacity = 1f;
            int fxMode = FxModeNone;
            float fxProgress = 1f;
            float settleY = 0f;
            bool showHalo = false;
            bool haloAtPalm = false;
            float haloProgress = 0f;

            switch (_phase)
            {
                case PalmDancerPhase.StageIdle:
                    opacity = 1f;
                    fxMode = FxModeNone;
                    fxProgress = 1f;
                    break;

                case PalmDancerPhase.EnteringVanish:
                    opacity = 1f - SmoothStep(0.15f, 1.0f, p);
                    fxMode = FxModeVanish;
                    fxProgress = p;
                    break;

                case PalmDancerPhase.EnteringGap:
                    opacity = 0f;
                    fxMode = FxModeVanish;
                    fxProgress = 1f;
                    showHalo = true;
                    haloAtPalm = true;
                    haloProgress = p * 0.35f;
                    break;

                case PalmDancerPhase.EnteringAppear:
                    opacity = SmoothStep(0.0f, 0.85f, p);
                    fxMode = FxModeAppear;
                    fxProgress = p;
                    settleY = PalmLandingDropMeters * (1f - SmoothStep(0f, 1f, p));
                    showHalo = p < 0.80f;
                    haloAtPalm = true;
                    haloProgress = 0.35f + (p / 0.80f) * 0.65f;
                    break;

                case PalmDancerPhase.PalmActive:
                    opacity = 1f;
                    fxMode = FxModeNone;
                    fxProgress = 1f;
                    break;

                case PalmDancerPhase.ExitingVanish:
                    opacity = 1f - SmoothStep(0.15f, 1.0f, p);
                    fxMode = FxModeVanish;
                    fxProgress = p;
                    break;

                case PalmDancerPhase.ExitingGap:
                    opacity = 0f;
                    fxMode = FxModeVanish;
                    fxProgress = 1f;
                    showHalo = true;
                    haloAtPalm = false;
                    haloProgress = p * 0.35f;
                    break;

                case PalmDancerPhase.ExitingAppear:
                    opacity = SmoothStep(0.0f, 0.85f, p);
                    fxMode = FxModeAppear;
                    fxProgress = p;
                    showHalo = p < 0.80f;
                    haloAtPalm = false;
                    haloProgress = 0.35f + (p / 0.80f) * 0.65f;
                    break;
            }

            return new PalmDancerTransitionOutput
            {
                Phase = _phase,
                PhaseProgress = p,
                IsAtPalm = atPalm,
                IsVisible = visible,
                IsTransitioning = IsTransitioning,
                RelocateToPalmNow = relocateToPalmNow,
                RestoreToStageNow = restoreToStageNow,
                SavedStagePose = _savedStagePose,
                OpacityMultiplier = MathUtil.Clamp(opacity, 0f, 1f),
                ShaderFxMode = fxMode,
                ShaderFxProgress = MathUtil.Clamp(fxProgress, 0f, 1f),
                TargetHeightMeters = atPalm ? _activePalmHeightMeters : stageHeight,
                PalmVerticalSettleOffsetMeters = settleY,
                ShowArrivalHalo = showHalo,
                ArrivalHaloAtPalm = haloAtPalm,
                ArrivalHaloProgress = MathUtil.Clamp(haloProgress, 0f, 1f),
                AcousticPalmMode = atPalm
            };
        }

        public static double GetPhaseDuration(PalmDancerPhase phase) => phase switch
        {
            PalmDancerPhase.EnteringVanish => EnteringVanishSec,
            PalmDancerPhase.EnteringGap => EnteringGapSec,
            PalmDancerPhase.EnteringAppear => EnteringAppearSec,
            PalmDancerPhase.ExitingVanish => ExitingVanishSec,
            PalmDancerPhase.ExitingGap => ExitingGapSec,
            PalmDancerPhase.ExitingAppear => ExitingAppearSec,
            _ => 0.0
        };

        private static bool IsPalmHostedPhase(PalmDancerPhase phase) =>
            phase == PalmDancerPhase.EnteringGap ||
            phase == PalmDancerPhase.EnteringAppear ||
            phase == PalmDancerPhase.PalmActive ||
            phase == PalmDancerPhase.ExitingVanish;

        private static float ComputePhaseProgress(PalmDancerPhase phase, double elapsed)
        {
            double dur = GetPhaseDuration(phase);
            if (dur <= 0.0) return 1f;
            return MathUtil.Clamp((float)(elapsed / dur), 0f, 1f);
        }

        private static float SmoothStep(float edge0, float edge1, float x)
        {
            float t = MathUtil.Clamp((x - edge0) / MathF.Max(1e-5f, edge1 - edge0), 0f, 1f);
            return t * t * (3f - 2f * t);
        }
    }
}

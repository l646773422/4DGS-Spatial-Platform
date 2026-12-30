using System;
using System.Collections.Generic;

namespace Lumina.Core
{
    public enum ActorSwapPhase
    {
        Idle = 0,
        PreHold = 1,
        DualScan = 2,
        PostHold = 3
    }

    public readonly struct ActorSwapStepResult
    {
        public readonly bool EnterDualScan;
        public readonly bool PromoteIncoming;
        public readonly bool CompletedSwap;
        public readonly int SwapGeneration;
        public readonly ShowActorSource NextSource;
        public readonly int ResumedFrameIndex;

        public ActorSwapStepResult(
            bool enterDualScan,
            bool promoteIncoming,
            bool completedSwap,
            int swapGeneration,
            ShowActorSource nextSource,
            int resumedFrameIndex)
        {
            EnterDualScan = enterDualScan;
            PromoteIncoming = promoteIncoming;
            CompletedSwap = completedSwap;
            SwapGeneration = swapGeneration;
            NextSource = nextSource;
            ResumedFrameIndex = resumedFrameIndex;
        }
    }

    /// <summary>
    /// Wave 2 three-phase frame-synced bottom-to-top dual-actor simultaneous scan state machine:
    ///   1. PreHold  (0.30s): Freeze outgoing actor at frame N while async-decoding incoming actor frame N
    ///                        into the secondary transition renderer. Waits seamlessly if decode takes longer.
    ///   2. DualScan (0.88s): Render outgoing (normY >= scanProgress) AND incoming (normY <= scanProgress)
    ///                        simultaneously at the exact same pose & frame N as scanProgress sweeps 0 -> 1.
    ///                        At scanProgress = 0.50: upper half = outgoing actor, lower half = incoming actor.
    ///   3. PostHold (0.30s): Hide/release outgoing, promote incoming to primary frozen at frame N, then resume
    ///                        sequential playback directly from N -> N+1 -> N+2... (never resetting to frame 0).
    /// Guards against rapid consecutive swipes, single-actor stages, and stale async loads via SwapGeneration.
    /// </summary>
    public sealed class ActorSwapStateMachine
    {
        public const double PreHoldSec = 0.30;
        public const double DualScanSec = 0.88;
        public const double PostHoldSec = 0.30;

        private readonly List<ShowActorSource> _roster = new List<ShowActorSource>();
        private double _phaseTimer;
        private int _pendingNextIndex = -1;
        private ShowActorSource _pendingNextSource;
        private bool _incomingReady;
        private float? _debugHoldScanProgress;

        public ActorSwapPhase Phase { get; private set; } = ActorSwapPhase.Idle;
        public float ScanProgress { get; private set; } = 1f;
        public int CurrentIndex { get; private set; }
        public int SwapGeneration { get; private set; }
        public int CompletedSwapCount { get; private set; }
        public int LockedSourceFrame { get; private set; }
        public int LockedTargetFrame { get; private set; }
        public bool IsIncomingReady => _incomingReady;
        public float? DebugHoldScanProgress => _debugHoldScanProgress;

        public bool IsSwapping => Phase != ActorSwapPhase.Idle;
        public bool DualRendererActive => Phase == ActorSwapPhase.DualScan;
        public bool HasSwapRoster => _roster.Count > 1;
        public IReadOnlyList<ShowActorSource> Roster => _roster;

        public ShowActorSource CurrentSource =>
            _roster.Count > 0 && CurrentIndex >= 0 && CurrentIndex < _roster.Count
                ? _roster[CurrentIndex]
                : null;

        public ShowActorSource PendingNextSource => _pendingNextSource;

        public string CurrentActorDisplayName => FormatActorDisplayName(CurrentSource);

        public string NextActorDisplayName
        {
            get
            {
                if (_roster.Count < 2) return "";
                return FormatActorDisplayName(_roster[(CurrentIndex + 1) % _roster.Count]);
            }
        }

        public static string FormatActorDisplayName(ShowActorSource src) =>
            StageActorCasting.FormatDisplayName(src);

        /// <summary>
        /// Maps outgoing swap frame index N onto the incoming actor's frame count safely via non-negative modulo.
        /// When both actors share the same frame count (e.g. 250f gold <-> 250f blue), 143 maps exactly to 143.
        /// </summary>
        public static int ComputeSyncedTargetFrame(int sourceFrameIndex, int targetTotalFrames)
        {
            if (targetTotalFrames <= 0) return 0;
            int idx = sourceFrameIndex % targetTotalFrames;
            return idx < 0 ? idx + targetTotalFrames : idx;
        }

        /// <summary>
        /// Computes clip time (seconds) corresponding to targetFrameIndex with a +0.05 frame epsilon
        /// so Math.Floor(clipTime * fps) deterministically hits targetFrameIndex without float underflow.
        /// </summary>
        public static double ComputeResumeClipTimeSec(int targetFrameIndex, float targetFps)
        {
            double fps = targetFps > 1e-3f ? targetFps : 25.0;
            int frame = Math.Max(0, targetFrameIndex);
            return (frame + 0.05) / fps;
        }

        public void SetDebugHoldScanProgress(float? progress)
        {
            if (progress.HasValue && float.IsFinite(progress.Value) && progress.Value >= 0f && progress.Value <= 1f)
                _debugHoldScanProgress = progress.Value;
            else
                _debugHoldScanProgress = null;
        }

        public void ConfigureRoster(
            IReadOnlyList<ShowActorSource> explicitSwapCast,
            ShowActorSource primarySource,
            IReadOnlyList<ShowActorSource> offlineFallbackActors = null)
        {
            Cancel();
            _roster.Clear();
            CurrentIndex = 0;

            if (explicitSwapCast != null)
            {
                for (int i = 0; i < explicitSwapCast.Count; i++)
                {
                    var s = explicitSwapCast[i];
                    if (IsValidSource(s)) _roster.Add(CloneSource(s));
                }
            }

            if (_roster.Count < 2 && offlineFallbackActors != null && offlineFallbackActors.Count >= 2)
            {
                _roster.Clear();
                for (int i = 0; i < offlineFallbackActors.Count; i++)
                {
                    var s = offlineFallbackActors[i];
                    if (IsValidSource(s)) _roster.Add(CloneSource(s));
                }
            }

            if (_roster.Count < 2)
            {
                _roster.Clear();
                if (IsValidSource(primarySource)) _roster.Add(CloneSource(primarySource));
                return;
            }

            if (primarySource != null)
            {
                for (int i = 0; i < _roster.Count; i++)
                {
                    if (SourcesMatch(_roster[i], primarySource))
                    {
                        CurrentIndex = i;
                        break;
                    }
                }
            }
        }

        public bool CanTrigger(bool inCinemaLobby, bool inStandby, bool allowActorSwap)
        {
            return allowActorSwap && HasSwapRoster && !IsSwapping && !inCinemaLobby && !inStandby;
        }

        public bool TryTriggerSwap(
            int currentFrameIndex,
            bool inCinemaLobby,
            bool inStandby,
            bool allowActorSwap,
            out ShowActorSource nextSource,
            out int swapGeneration)
        {
            nextSource = null;
            swapGeneration = SwapGeneration;
            if (!CanTrigger(inCinemaLobby, inStandby, allowActorSwap))
                return false;

            SwapGeneration++;
            _pendingNextIndex = (CurrentIndex + 1) % _roster.Count;
            _pendingNextSource = _roster[_pendingNextIndex];
            _phaseTimer = 0.0;
            _incomingReady = false;
            LockedSourceFrame = Math.Max(0, currentFrameIndex);
            LockedTargetFrame = LockedSourceFrame;
            Phase = ActorSwapPhase.PreHold;
            ScanProgress = 0f;

            nextSource = _pendingNextSource;
            swapGeneration = SwapGeneration;
            return true;
        }

        public bool NotifyIncomingReady(int swapGeneration, int targetTotalFrames, out int resolvedTargetFrame)
        {
            resolvedTargetFrame = LockedTargetFrame;
            if (swapGeneration != SwapGeneration || Phase != ActorSwapPhase.PreHold)
                return false;

            resolvedTargetFrame = targetTotalFrames > 0
                ? ComputeSyncedTargetFrame(LockedSourceFrame, targetTotalFrames)
                : LockedSourceFrame;
            LockedTargetFrame = resolvedTargetFrame;
            _incomingReady = true;
            return true;
        }

        public bool NotifyLoadFailed(int swapGeneration)
        {
            if (swapGeneration != SwapGeneration || Phase == ActorSwapPhase.Idle)
                return false;
            Phase = ActorSwapPhase.Idle;
            ScanProgress = 1f;
            _phaseTimer = 0.0;
            _pendingNextIndex = -1;
            _pendingNextSource = null;
            _incomingReady = false;
            return true;
        }

        public ActorSwapStepResult Update(double dtSec)
        {
            if (Phase == ActorSwapPhase.Idle)
            {
                ScanProgress = 1f;
                return default;
            }
            if (dtSec < 0.0 || double.IsNaN(dtSec)) dtSec = 0.0;

            switch (Phase)
            {
                case ActorSwapPhase.PreHold:
                    _phaseTimer += dtSec;
                    ScanProgress = 0f;
                    if (_phaseTimer >= PreHoldSec && _incomingReady)
                    {
                        Phase = ActorSwapPhase.DualScan;
                        _phaseTimer = 0.0;
                        ScanProgress = 0f;
                        return new ActorSwapStepResult(
                            enterDualScan: true,
                            promoteIncoming: false,
                            completedSwap: false,
                            swapGeneration: SwapGeneration,
                            nextSource: _pendingNextSource,
                            resumedFrameIndex: LockedTargetFrame);
                    }
                    return default;

                case ActorSwapPhase.DualScan:
                {
                    float nextProgress = (float)(ScanProgress + dtSec / DualScanSec);
                    if (_debugHoldScanProgress.HasValue)
                    {
                        ScanProgress = Math.Min(nextProgress, _debugHoldScanProgress.Value);
                        return default;
                    }

                    if (nextProgress >= 1f)
                    {
                        ScanProgress = 1f;
                        if (_pendingNextIndex >= 0 && _pendingNextIndex < _roster.Count)
                            CurrentIndex = _pendingNextIndex;
                        Phase = ActorSwapPhase.PostHold;
                        _phaseTimer = 0.0;
                        return new ActorSwapStepResult(
                            enterDualScan: false,
                            promoteIncoming: true,
                            completedSwap: false,
                            swapGeneration: SwapGeneration,
                            nextSource: CurrentSource,
                            resumedFrameIndex: LockedTargetFrame);
                    }

                    ScanProgress = nextProgress;
                    return default;
                }

                case ActorSwapPhase.PostHold:
                    _phaseTimer += dtSec;
                    ScanProgress = 1f;
                    if (_phaseTimer >= PostHoldSec)
                    {
                        int resumedFrame = LockedTargetFrame;
                        Phase = ActorSwapPhase.Idle;
                        _phaseTimer = 0.0;
                        _pendingNextIndex = -1;
                        _pendingNextSource = null;
                        _incomingReady = false;
                        CompletedSwapCount++;
                        return new ActorSwapStepResult(
                            enterDualScan: false,
                            promoteIncoming: false,
                            completedSwap: true,
                            swapGeneration: SwapGeneration,
                            nextSource: CurrentSource,
                            resumedFrameIndex: resumedFrame);
                    }
                    return default;

                default:
                    return default;
            }
        }

        public void Cancel()
        {
            SwapGeneration++;
            Phase = ActorSwapPhase.Idle;
            ScanProgress = 1f;
            _phaseTimer = 0.0;
            _pendingNextIndex = -1;
            _pendingNextSource = null;
            _incomingReady = false;
            _debugHoldScanProgress = null;
        }

        private static bool IsValidSource(ShowActorSource s)
        {
            if (s == null) return false;
            if (string.Equals(s.Kind, StageActorCasting.SourceKindBundleGsseq, StringComparison.OrdinalIgnoreCase))
                return !string.IsNullOrWhiteSpace(s.MediaId) || !string.IsNullOrWhiteSpace(s.AssetId);
            if (string.Equals(s.Kind, "local-media", StringComparison.OrdinalIgnoreCase))
                return !string.IsNullOrWhiteSpace(s.MediaId);
            if (string.Equals(s.Kind, "catalog", StringComparison.OrdinalIgnoreCase))
                return !string.IsNullOrWhiteSpace(s.AssetId);
            return false;
        }

        private static ShowActorSource CloneSource(ShowActorSource s) => new ShowActorSource
        {
            Kind = s.Kind,
            AssetId = s.AssetId,
            MediaId = s.MediaId
        };

        private static bool SourcesMatch(ShowActorSource a, ShowActorSource b)
        {
            if (a == null || b == null) return false;
            if (!string.Equals(a.Kind, b.Kind, StringComparison.OrdinalIgnoreCase)) return false;
            if (string.Equals(a.Kind, StageActorCasting.SourceKindBundleGsseq, StringComparison.OrdinalIgnoreCase))
                return string.Equals(StageActorCasting.ResolveCanonicalActorId(a), StageActorCasting.ResolveCanonicalActorId(b), StringComparison.OrdinalIgnoreCase);
            if (string.Equals(a.Kind, "local-media", StringComparison.OrdinalIgnoreCase))
                return string.Equals(a.MediaId, b.MediaId, StringComparison.OrdinalIgnoreCase);
            return string.Equals(a.AssetId, b.AssetId, StringComparison.OrdinalIgnoreCase);
        }
    }
}

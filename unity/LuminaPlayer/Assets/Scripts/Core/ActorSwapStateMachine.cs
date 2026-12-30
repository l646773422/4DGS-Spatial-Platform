using System;
using System.Collections.Generic;

namespace Lumina.Core
{
    public enum ActorSwapPhase
    {
        Idle = 0,
        HoldOut = 1,
        ScanOut = 2,
        Loading = 3,
        ScanIn = 4,
        HoldIn = 5
    }

    public readonly struct ActorSwapStepResult
    {
        public readonly bool ShouldBeginAsyncLoad;
        public readonly int SwapGeneration;
        public readonly ShowActorSource NextSource;
        public readonly bool CompletedSwap;
        public readonly double RestoredClipTime;

        public ActorSwapStepResult(
            bool shouldBeginAsyncLoad,
            int swapGeneration,
            ShowActorSource nextSource,
            bool completedSwap,
            double restoredClipTime)
        {
            ShouldBeginAsyncLoad = shouldBeginAsyncLoad;
            SwapGeneration = swapGeneration;
            NextSource = nextSource;
            CompletedSwap = completedSwap;
            RestoredClipTime = restoredClipTime;
        }
    }

    /// <summary>
    /// Parity port of ar/xr/premiere/scene.js x-swap-cast 5-phase dual-actor scan transition:
    /// HoldOut (280ms) -> ScanOut (550ms, 1->0) -> Loading (0) -> ScanIn (650ms, 0->1) -> HoldIn (340ms) -> Idle.
    /// Guards against rapid consecutive swipes and stale async completions via monotonic SwapGeneration.
    /// </summary>
    public sealed class ActorSwapStateMachine
    {
        public const double HoldOutSec = 0.28;
        public const double ScanOutSec = 0.55;
        public const double ScanInSec = 0.65;
        public const double HoldInSec = 0.34;

        private readonly List<ShowActorSource> _roster = new List<ShowActorSource>();
        private double _phaseTimer;
        private int _pendingNextIndex = -1;
        private ShowActorSource _pendingNextSource;
        private bool _loadDispatched;

        public ActorSwapPhase Phase { get; private set; } = ActorSwapPhase.Idle;
        public float ScanProgress { get; private set; } = 1f;
        public int CurrentIndex { get; private set; }
        public int SwapGeneration { get; private set; }
        public int CompletedSwapCount { get; private set; }
        public double FrozenOutClipTime { get; private set; }

        public bool IsSwapping => Phase != ActorSwapPhase.Idle;
        public bool HasSwapRoster => _roster.Count > 1;
        public IReadOnlyList<ShowActorSource> Roster => _roster;

        public ShowActorSource CurrentSource =>
            _roster.Count > 0 && CurrentIndex >= 0 && CurrentIndex < _roster.Count
                ? _roster[CurrentIndex]
                : null;

        public string CurrentActorDisplayName => FormatActorDisplayName(CurrentSource);

        public string NextActorDisplayName
        {
            get
            {
                if (_roster.Count < 2) return "";
                return FormatActorDisplayName(_roster[(CurrentIndex + 1) % _roster.Count]);
            }
        }

        public static string FormatActorDisplayName(ShowActorSource src)
        {
            if (src == null) return "";
            string id = !string.IsNullOrWhiteSpace(src.MediaId) ? src.MediaId : (src.AssetId ?? "");
            if (id.IndexOf("blue", StringComparison.OrdinalIgnoreCase) >= 0) return "蓝衣";
            if (id.IndexOf("gold", StringComparison.OrdinalIgnoreCase) >= 0) return "金衣";
            if (string.Equals(id, "id01", StringComparison.OrdinalIgnoreCase)) return "主舞 · ID01";
            if (string.Equals(id, "menggu-dance", StringComparison.OrdinalIgnoreCase)) return "蒙古舞 · Menggu";
            return id;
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
            double currentActorClipTime,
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
            _loadDispatched = false;
            FrozenOutClipTime = currentActorClipTime;
            Phase = ActorSwapPhase.HoldOut;
            ScanProgress = 1f;

            nextSource = _pendingNextSource;
            swapGeneration = SwapGeneration;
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
                case ActorSwapPhase.HoldOut:
                    _phaseTimer += dtSec;
                    ScanProgress = 1f;
                    if (_phaseTimer >= HoldOutSec)
                    {
                        Phase = ActorSwapPhase.ScanOut;
                        _phaseTimer = 0.0;
                    }
                    return default;

                case ActorSwapPhase.ScanOut:
                    ScanProgress = (float)Math.Max(0.0, ScanProgress - dtSec / ScanOutSec);
                    if (ScanProgress <= 0f && !_loadDispatched)
                    {
                        ScanProgress = 0f;
                        _loadDispatched = true;
                        Phase = ActorSwapPhase.Loading;
                        return new ActorSwapStepResult(true, SwapGeneration, _pendingNextSource, false, 0.0);
                    }
                    return default;

                case ActorSwapPhase.Loading:
                    ScanProgress = 0f;
                    return default;

                case ActorSwapPhase.ScanIn:
                    ScanProgress = (float)Math.Min(1.0, ScanProgress + dtSec / ScanInSec);
                    if (ScanProgress >= 1f)
                    {
                        ScanProgress = 1f;
                        Phase = ActorSwapPhase.HoldIn;
                        _phaseTimer = 0.0;
                    }
                    return default;

                case ActorSwapPhase.HoldIn:
                    _phaseTimer += dtSec;
                    ScanProgress = 1f;
                    if (_phaseTimer >= HoldInSec)
                    {
                        Phase = ActorSwapPhase.Idle;
                        _pendingNextIndex = -1;
                        _pendingNextSource = null;
                        _loadDispatched = false;
                        CompletedSwapCount++;
                        return new ActorSwapStepResult(false, SwapGeneration, CurrentSource, true, 0.0);
                    }
                    return default;

                default:
                    return default;
            }
        }

        public bool NotifyLoadSucceeded(int swapGeneration)
        {
            if (swapGeneration != SwapGeneration || Phase != ActorSwapPhase.Loading)
                return false;
            if (_pendingNextIndex >= 0 && _pendingNextIndex < _roster.Count)
                CurrentIndex = _pendingNextIndex;
            Phase = ActorSwapPhase.ScanIn;
            ScanProgress = 0f;
            _phaseTimer = 0.0;
            return true;
        }

        public bool NotifyLoadFailed(int swapGeneration)
        {
            if (swapGeneration != SwapGeneration || Phase == ActorSwapPhase.Idle)
                return false;
            Phase = ActorSwapPhase.Idle;
            ScanProgress = 1f;
            _pendingNextIndex = -1;
            _pendingNextSource = null;
            _loadDispatched = false;
            return true;
        }

        public void Cancel()
        {
            SwapGeneration++;
            Phase = ActorSwapPhase.Idle;
            ScanProgress = 1f;
            _phaseTimer = 0.0;
            _pendingNextIndex = -1;
            _pendingNextSource = null;
            _loadDispatched = false;
        }

        private static bool IsValidSource(ShowActorSource s)
        {
            if (s == null) return false;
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
            if (string.Equals(a.Kind, "local-media", StringComparison.OrdinalIgnoreCase))
                return string.Equals(a.MediaId, b.MediaId, StringComparison.OrdinalIgnoreCase);
            return string.Equals(a.AssetId, b.AssetId, StringComparison.OrdinalIgnoreCase);
        }
    }
}

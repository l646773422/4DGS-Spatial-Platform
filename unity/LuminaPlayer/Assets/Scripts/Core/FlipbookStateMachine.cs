using System;

namespace Lumina.Core
{
    /// <summary>
    /// Pure C# state machine for the 3D double-sided Star Folio flipbook used in
    /// 20s default and 24s (codex/codebuddy) opening ceremonies.
    /// Each leaf pivots smoothly from 0 deg (right stack, front visible) to 180 deg (left stack, back visible).
    /// Supports deterministic timeline auto-turning plus interactive user/automation page flipping.
    /// </summary>
    public sealed class FlipbookStateMachine
    {
        public const int DefaultLeafCount = 4;
        public const float DefaultTurnDurationSec = 0.72f;

        private readonly float[] _leafProgress; // 0 = resting right (0 deg), 1 = turned left (180 deg)
        private readonly float[] _leafTarget;

        public int LeafCount { get; }
        public int CurrentPage { get; private set; } // 0..LeafCount (number of turned leaves)
        public int TargetPage { get; private set; }
        public bool ManualOverride { get; private set; }
        public float TurnDurationSec { get; }

        public bool IsFlipping
        {
            get
            {
                for (int i = 0; i < LeafCount; i++)
                {
                    if (MathF.Abs(_leafProgress[i] - _leafTarget[i]) > 1e-3f) return true;
                }
                return false;
            }
        }

        public FlipbookStateMachine(int leafCount = DefaultLeafCount, float turnDurationSec = DefaultTurnDurationSec)
        {
            LeafCount = Math.Max(1, leafCount);
            TurnDurationSec = MathF.Max(0.15f, turnDurationSec);
            _leafProgress = new float[LeafCount];
            _leafTarget = new float[LeafCount];
        }

        public void Reset()
        {
            CurrentPage = 0;
            TargetPage = 0;
            ManualOverride = false;
            for (int i = 0; i < LeafCount; i++)
            {
                _leafProgress[i] = 0f;
                _leafTarget[i] = 0f;
            }
        }

        public bool FlipNext()
        {
            int next = TargetPage < LeafCount ? TargetPage + 1 : 0;
            return SetTargetPage(next, manual: true);
        }

        public bool FlipPrevious()
        {
            int prev = TargetPage > 0 ? TargetPage - 1 : LeafCount;
            return SetTargetPage(prev, manual: true);
        }

        public bool SetTargetPage(int page, bool manual = true)
        {
            int clamped = Math.Max(0, Math.Min(LeafCount, page));
            if (manual) ManualOverride = true;
            if (clamped == TargetPage && (!manual || ManualOverride))
            {
                SyncTargets();
                return false;
            }
            TargetPage = clamped;
            SyncTargets();
            return true;
        }

        /// <summary>
        /// Updates auto-flip progression from the opening timeline (if user has not manually flipped)
        /// and advances all leaf hinge angles smoothly.
        /// </summary>
        public void Update(float dt, float autoNormalizedProgress, bool reducedMotion)
        {
            if (!ManualOverride)
            {
                float norm = MathUtil.Clamp(autoNormalizedProgress, 0f, 1f);
                // Auto-turn through the first (LeafCount - 1) leaves gracefully along the prologue window
                int maxAuto = Math.Max(1, LeafCount - 1);
                int desired = Math.Max(0, Math.Min(maxAuto, (int)MathF.Floor(norm * (maxAuto + 0.001f))));
                if (desired != TargetPage)
                {
                    TargetPage = desired;
                    SyncTargets();
                }
            }

            float step = reducedMotion || dt <= 0f ? 1f : (dt / TurnDurationSec);
            int turnedCount = 0;
            for (int i = 0; i < LeafCount; i++)
            {
                float cur = _leafProgress[i];
                float tgt = _leafTarget[i];
                if (reducedMotion)
                {
                    cur = tgt;
                }
                else if (cur < tgt)
                {
                    cur = MathF.Min(tgt, cur + step);
                }
                else if (cur > tgt)
                {
                    cur = MathF.Max(tgt, cur - step);
                }
                _leafProgress[i] = cur;
                if (cur >= 0.5f) turnedCount++;
            }
            CurrentPage = turnedCount;
        }

        /// <summary>Returns smoothstepped progress in [0, 1] for leaf index i.</summary>
        public float GetLeafSmoothProgress(int index)
        {
            if (index < 0 || index >= LeafCount) return 0f;
            float u = MathUtil.Clamp(_leafProgress[index], 0f, 1f);
            return u * u * (3f - 2f * u);
        }

        /// <summary>Returns physical hinge rotation in degrees [0, 180] for leaf index i.</summary>
        public float GetLeafAngleDeg(int index)
        {
            return GetLeafSmoothProgress(index) * 180f;
        }

        /// <summary>
        /// True when the front face (0..90 deg) should be facing the viewer; false when the back face (90..180 deg) is visible.
        /// </summary>
        public bool IsLeafFrontFacing(int index)
        {
            return GetLeafAngleDeg(index) <= 90f;
        }

        private void SyncTargets()
        {
            for (int i = 0; i < LeafCount; i++)
            {
                _leafTarget[i] = i < TargetPage ? 1f : 0f;
            }
        }
    }
}

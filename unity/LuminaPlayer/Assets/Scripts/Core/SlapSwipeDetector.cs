using System;

namespace Lumina.Core
{
    /// <summary>
    /// Parity port of ar/xr/premiere/input.js detectSlapSwipe():
    /// Detects deliberate open-hand horizontal slap swipe across the viewer's lateral axis
    /// to trigger dual-actor costume/cast swap (x-swap-cast) while suppressing follow-up wave ripples.
    /// </summary>
    public sealed class SlapSwipeDetector
    {
        public const double CooldownSec = 1.40;
        public const double WaveSuppressAfterSec = 0.50;
        public const float StartSpeedMps = 0.65f;
        public const float PeakSpeedMps = 1.35f;
        public const float MinTravelMeters = 0.14f;
        public const double MaxDurationSec = 0.32;
        public const double GapResetSec = 0.12;
        public const double IdleResetSec = 0.09;
        public const float MaxValidSpeedMps = 10.0f;
        public const float MinHeightBelowEyeMeters = 0.55f;
        public const float StartLateralRatio = 1.20f;
        public const float TriggerLateralRatio = 1.35f;
        public const float MinOpenHandExtension = 0.72f;

        private struct HandSwipeTrack
        {
            public bool Active;
            public int Direction; // +1 right, -1 left
            public Float3 StartPos;
            public double StartTime;
            public double LastTime;
            public float PeakLatSpeed;
            public double CooldownUntil;
            public double SuppressWaveUntil;
        }

        private HandSwipeTrack _left;
        private HandSwipeTrack _right;

        public void Reset()
        {
            _left = default;
            _right = default;
        }

        public bool IsWaveSuppressed(bool isRight, double nowSec)
        {
            return isRight ? nowSec < _right.SuppressWaveUntil : nowSec < _left.SuppressWaveUntil;
        }

        public bool EvaluateHand(
            in HandFrame21 hand,
            Float3 viewerPos,
            Float3 viewerRight,
            double nowSec,
            bool allowActorSwap,
            out int swipeDirection,
            out Float3 swipePosition)
        {
            swipeDirection = 0;
            swipePosition = default;
            if (!hand.Tracked || hand.Joints == null || hand.Joints.Length < 21)
            {
                ClearTrack(hand.IsRight);
                return false;
            }

            float ext = HandGestureRecognizer.ComputeGraspExtension(hand.Joints);
            bool isOpen = ext < 0f || ext >= MinOpenHandExtension;
            return EvaluateSample(
                hand.IsRight,
                hand.PalmCenter,
                hand.PalmVelocity,
                isOpen,
                viewerPos,
                viewerRight,
                nowSec,
                allowActorSwap,
                out swipeDirection,
                out swipePosition);
        }

        public bool EvaluateSample(
            bool isRight,
            Float3 position,
            Float3 velocity,
            bool isOpen,
            Float3 viewerPos,
            Float3 viewerRight,
            double nowSec,
            bool allowActorSwap,
            out int swipeDirection,
            out Float3 swipePosition)
        {
            swipeDirection = 0;
            swipePosition = default;
            ref HandSwipeTrack tr = ref (isRight ? ref _right : ref _left);

            if (!allowActorSwap || !isOpen || nowSec < tr.CooldownUntil)
            {
                tr.Active = false;
                return false;
            }

            if (position.Y <= viewerPos.Y - MinHeightBelowEyeMeters)
            {
                tr.Active = false;
                return false;
            }

            float speed = velocity.Length;
            if (float.IsNaN(speed) || !(speed < MaxValidSpeedMps))
            {
                tr.Active = false;
                return false;
            }

            float rLen = MathF.Sqrt(viewerRight.X * viewerRight.X + viewerRight.Z * viewerRight.Z);
            float rx = rLen > 1e-5f ? viewerRight.X / rLen : 1f;
            float rz = rLen > 1e-5f ? viewerRight.Z / rLen : 0f;

            float vLat = velocity.X * rx + velocity.Z * rz;
            float absLat = MathF.Abs(vLat);
            float absVert = MathF.Abs(velocity.Y);

            if (absLat >= StartSpeedMps && absLat > absVert * StartLateralRatio)
            {
                int dir = vLat > 0f ? 1 : -1;
                if (!tr.Active || tr.Direction != dir || (nowSec - tr.LastTime) > GapResetSec)
                {
                    tr.Active = true;
                    tr.Direction = dir;
                    tr.StartPos = position;
                    tr.StartTime = nowSec;
                    tr.LastTime = nowSec;
                    tr.PeakLatSpeed = absLat;
                    return false;
                }

                tr.LastTime = nowSec;
                if (absLat > tr.PeakLatSpeed) tr.PeakLatSpeed = absLat;

                float travel = ((position.X - tr.StartPos.X) * rx + (position.Z - tr.StartPos.Z) * rz) * dir;
                double dur = nowSec - tr.StartTime;
                if (travel >= MinTravelMeters &&
                    tr.PeakLatSpeed >= PeakSpeedMps &&
                    absLat > absVert * TriggerLateralRatio &&
                    dur <= MaxDurationSec)
                {
                    tr.Active = false;
                    tr.CooldownUntil = nowSec + CooldownSec;
                    tr.SuppressWaveUntil = nowSec + WaveSuppressAfterSec;
                    swipeDirection = dir;
                    swipePosition = position;
                    return true;
                }
                return false;
            }

            if (tr.Active && (nowSec - tr.LastTime) > IdleResetSec)
            {
                tr.Active = false;
            }
            return false;
        }

        private void ClearTrack(bool isRight)
        {
            if (isRight) _right.Active = false;
            else _left.Active = false;
        }
    }
}

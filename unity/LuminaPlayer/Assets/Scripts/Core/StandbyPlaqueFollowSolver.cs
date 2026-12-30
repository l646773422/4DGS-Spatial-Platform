using System;

namespace Lumina.Core
{
    public struct StandbyPlaqueFollowConfig
    {
        public float FollowDistanceMeters;
        public float MinDistanceMeters;
        public float MaxDistanceMeters;
        public float YawDeadzoneDeg;
        public float YawReleaseDeg;
        public float PositionDriftThresholdMeters;
        public float EyeHeightOffsetMeters;
        public float MinPlaqueY;
        public float MaxPlaqueY;
        public float HeightDeadzoneMeters;
        public float PositionSmoothSpeed;
        public float YawSmoothSpeed;

        public static StandbyPlaqueFollowConfig Default => new StandbyPlaqueFollowConfig
        {
            FollowDistanceMeters = 2.40f,
            MinDistanceMeters = 1.65f,
            MaxDistanceMeters = 3.25f,
            YawDeadzoneDeg = 22f,
            YawReleaseDeg = 4.5f,
            PositionDriftThresholdMeters = 0.45f,
            EyeHeightOffsetMeters = -0.09f, // 1.55 - 0.09 = 1.46m exact Web PLAQUE_LOCAL.y
            MinPlaqueY = 0.90f,
            MaxPlaqueY = 2.20f,
            HeightDeadzoneMeters = 0.24f,
            PositionSmoothSpeed = 4.5f,
            YawSmoothSpeed = 5.2f
        };
    }

    public readonly struct StandbyPlaquePose
    {
        public readonly Float3 Position;
        public readonly float YawDeg;
        public readonly float YawErrorDeg;
        public readonly float DistanceToHead;
        public readonly bool IsFollowing;
        public readonly bool Initialized;

        public StandbyPlaquePose(Float3 position, float yawDeg, float yawErrorDeg, float distanceToHead, bool isFollowing, bool initialized)
        {
            Position = position;
            YawDeg = yawDeg;
            YawErrorDeg = yawErrorDeg;
            DistanceToHead = distanceToHead;
            IsFollowing = isFollowing;
            Initialized = initialized;
        }
    }

    /// <summary>
    /// Pure C# 6DoF follow solver for the Standby Plaque ("等待启幕").
    /// Maintains a comfortable reading distance in front of the viewer with horizontal yaw deadzone,
    /// distance hysteresis (never crowds face or gets lost behind user), soft eye-height alignment,
    /// and exponential damping for silky motion in both 6DoF VR and Desktop look-around.
    /// </summary>
    public sealed class StandbyPlaqueFollowSolver
    {
        private readonly StandbyPlaqueFollowConfig _cfg;
        private bool _initialized;
        private bool _following;
        private Float3 _plaquePos;
        private float _plaqueYawDeg;
        private Float3 _anchorHeadPos;
        private float _lastYawErrorDeg;
        private float _lastDistance;

        public StandbyPlaquePose CurrentPose => new StandbyPlaquePose(
            _plaquePos, _plaqueYawDeg, _lastYawErrorDeg, _lastDistance, _following, _initialized);

        public StandbyPlaqueFollowSolver(StandbyPlaqueFollowConfig? config = null)
        {
            _cfg = config ?? StandbyPlaqueFollowConfig.Default;
        }

        public void Invalidate()
        {
            _initialized = false;
            _following = false;
            _lastYawErrorDeg = 0f;
            _lastDistance = _cfg.FollowDistanceMeters;
        }

        public StandbyPlaquePose Reset(Float3 headPos, Float3 headForward)
        {
            Float3 flatFwd = NormalizeFlatForward(headForward);
            float headYaw = YawDegFromForward(flatFwd);
            float targetY = MathUtil.Clamp(headPos.Y + _cfg.EyeHeightOffsetMeters, _cfg.MinPlaqueY, _cfg.MaxPlaqueY);

            _plaquePos = new Float3(
                headPos.X + flatFwd.X * _cfg.FollowDistanceMeters,
                targetY,
                headPos.Z + flatFwd.Z * _cfg.FollowDistanceMeters);
            _plaqueYawDeg = headYaw;
            _anchorHeadPos = headPos;
            _lastYawErrorDeg = 0f;
            _lastDistance = _cfg.FollowDistanceMeters;
            _following = false;
            _initialized = true;
            return CurrentPose;
        }

        public StandbyPlaquePose Update(Float3 headPos, Float3 headForward, float dt, bool reducedMotion = false)
        {
            if (!_initialized)
            {
                return Reset(headPos, headForward);
            }

            Float3 flatFwd = NormalizeFlatForward(headForward);
            float headYaw = YawDegFromForward(flatFwd);
            float targetY = MathUtil.Clamp(headPos.Y + _cfg.EyeHeightOffsetMeters, _cfg.MinPlaqueY, _cfg.MaxPlaqueY);

            float dx = _plaquePos.X - headPos.X;
            float dz = _plaquePos.Z - headPos.Z;
            float horizDist = MathF.Sqrt(dx * dx + dz * dz);
            float dirToPlaqueYaw = horizDist > 1e-4f
                ? MathF.Atan2(dx, dz) * (180f / MathF.PI)
                : headYaw;
            float yawErr = WrapAngleDeg(dirToPlaqueYaw - headYaw);
            float absYawErr = MathF.Abs(yawErr);
            float heightErr = MathF.Abs(_plaquePos.Y - targetY);

            float headDriftX = headPos.X - _anchorHeadPos.X;
            float headDriftZ = headPos.Z - _anchorHeadPos.Z;
            float headDrift = MathF.Sqrt(headDriftX * headDriftX + headDriftZ * headDriftZ);

            bool outOfYawDeadzone = absYawErr > _cfg.YawDeadzoneDeg;
            bool outOfDistBounds = horizDist < _cfg.MinDistanceMeters || horizDist > _cfg.MaxDistanceMeters;
            bool outOfHeightBounds = heightErr > _cfg.HeightDeadzoneMeters;
            bool headWalked = headDrift > _cfg.PositionDriftThresholdMeters;

            if (outOfYawDeadzone || outOfDistBounds || outOfHeightBounds || headWalked)
            {
                _following = true;
            }

            if (_following && dt > 0f)
            {
                float safeDt = MathUtil.Clamp(dt, 0f, 0.12f);
                float speedScale = reducedMotion ? 0.65f : 1.0f;
                float posAlpha = 1f - MathF.Exp(-_cfg.PositionSmoothSpeed * speedScale * safeDt);
                float yawAlpha = 1f - MathF.Exp(-_cfg.YawSmoothSpeed * speedScale * safeDt);

                // Arc interpolation around head keeps plaque at comfortable distance (never slices through user's face!)
                float nextBearingYaw = WrapAngleDeg(dirToPlaqueYaw + WrapAngleDeg(headYaw - dirToPlaqueYaw) * posAlpha);
                float nextDist = horizDist + (_cfg.FollowDistanceMeters - horizDist) * posAlpha;
                nextDist = MathUtil.Clamp(nextDist, _cfg.MinDistanceMeters * 0.92f, _cfg.MaxDistanceMeters * 1.15f);
                float rad = nextBearingYaw * (MathF.PI / 180f);
                float nextX = headPos.X + MathF.Sin(rad) * nextDist;
                float nextZ = headPos.Z + MathF.Cos(rad) * nextDist;
                float nextY = _plaquePos.Y + (targetY - _plaquePos.Y) * posAlpha;

                _plaquePos = new Float3(nextX, nextY, nextZ);
                _plaqueYawDeg = WrapAngleDeg(_plaqueYawDeg + WrapAngleDeg(nextBearingYaw - _plaqueYawDeg) * yawAlpha);

                // Recompute post-step error
                dx = _plaquePos.X - headPos.X;
                dz = _plaquePos.Z - headPos.Z;
                horizDist = MathF.Sqrt(dx * dx + dz * dz);
                dirToPlaqueYaw = horizDist > 1e-4f ? MathF.Atan2(dx, dz) * (180f / MathF.PI) : headYaw;
                yawErr = WrapAngleDeg(dirToPlaqueYaw - headYaw);
                absYawErr = MathF.Abs(yawErr);
                heightErr = MathF.Abs(_plaquePos.Y - targetY);

                if (absYawErr <= _cfg.YawReleaseDeg &&
                    MathF.Abs(horizDist - _cfg.FollowDistanceMeters) <= 0.08f &&
                    heightErr <= 0.04f)
                {
                    _following = false;
                    _anchorHeadPos = headPos;
                }
            }

            _lastYawErrorDeg = yawErr;
            _lastDistance = horizDist;
            return CurrentPose;
        }

        public static Float3 NormalizeFlatForward(Float3 forward)
        {
            float len = MathF.Sqrt(forward.X * forward.X + forward.Z * forward.Z);
            if (len < 1e-4f) return new Float3(0f, 0f, 1f);
            return new Float3(forward.X / len, 0f, forward.Z / len);
        }

        public static float YawDegFromForward(Float3 flatForward)
        {
            return MathF.Atan2(flatForward.X, flatForward.Z) * (180f / MathF.PI);
        }

        public static float WrapAngleDeg(float deg)
        {
            while (deg > 180f) deg -= 360f;
            while (deg < -180f) deg += 360f;
            return deg;
        }
    }
}

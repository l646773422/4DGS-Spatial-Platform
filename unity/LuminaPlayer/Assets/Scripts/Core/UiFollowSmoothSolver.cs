using System;

namespace Lumina.Core
{
    public readonly struct UiFollowPose
    {
        public readonly Float3 Position;
        public readonly Float3 Forward;
        public readonly Float3 Up;
        public readonly float Distance;
        public readonly float AngularErrorDeg;

        public UiFollowPose(Float3 position, Float3 forward, Float3 up, float distance, float angularErrorDeg)
        {
            Position = position;
            Forward = forward;
            Up = up;
            Distance = distance;
            AngularErrorDeg = angularErrorDeg;
        }
    }

    /// <summary>
    /// Frame-rate-independent, zero-overshoot spherical exponential follow solver for camera-attached
    /// World-Space UI (StageDock, Skip Prologue button, Desktop MR hint, modal panels).
    /// Always evaluated in LateUpdate AFTER DesktopOrbitCamera / XrOriginRig finalize Camera.main,
    /// eliminating 1-frame lag jitter, near-plane collisions, and reverse bounce during camera sweeps.
    /// </summary>
    public sealed class UiFollowSmoothSolver
    {
        public const float DefaultDesktopStiffness = 16.0f;
        public const float DefaultVrStiffness = 8.5f;
        public const float ReducedMotionStiffnessScale = 0.72f;
        public const float MaxSafeDeltaTime = 0.05f;

        private bool _initialized;
        private Float3 _dir = new Float3(0f, 0f, 1f);
        private Float3 _up = new Float3(0f, 1f, 0f);
        private float _dist = 1.36f;

        public bool Initialized => _initialized;
        public Float3 CurrentDirection => _dir;
        public float CurrentDistance => _dist;

        public void Reset()
        {
            _initialized = false;
        }

        public UiFollowPose Snap(Float3 camPos, Float3 targetDir, float targetDist, Float3 targetUp)
        {
            _dir = NormalizeOrFallback(targetDir, new Float3(0f, 0f, 1f));
            _up = OrthonormalizeUp(targetUp, _dir);
            _dist = MathF.Max(0.25f, targetDist);
            _initialized = true;
            return BuildPose(camPos, _dir);
        }

        public UiFollowPose Step(
            Float3 camPos,
            Float3 targetDir,
            float targetDist,
            Float3 targetUp,
            float dt,
            float stiffness = DefaultDesktopStiffness,
            bool reducedMotion = false)
        {
            Float3 wantDir = NormalizeOrFallback(targetDir, new Float3(0f, 0f, 1f));
            Float3 wantUp = OrthonormalizeUp(targetUp, wantDir);
            float wantDist = MathF.Max(0.25f, targetDist);

            if (!_initialized)
            {
                return Snap(camPos, wantDir, wantDist, wantUp);
            }

            float safeDt = MathUtil.Clamp(dt, 0f, MaxSafeDeltaTime);
            float effK = MathF.Max(0.5f, stiffness) * (reducedMotion ? ReducedMotionStiffnessScale : 1.0f);
            float alpha = safeDt > 0f ? (1f - MathF.Exp(-effK * safeDt)) : 0f;

            if (alpha > 0f)
            {
                _dir = SlerpUnit(_dir, wantDir, alpha);
                Float3 blendedUp = new Float3(
                    _up.X + (wantUp.X - _up.X) * alpha,
                    _up.Y + (wantUp.Y - _up.Y) * alpha,
                    _up.Z + (wantUp.Z - _up.Z) * alpha);
                _up = OrthonormalizeUp(blendedUp, _dir);
                _dist += (wantDist - _dist) * alpha;
            }

            return BuildPose(camPos, wantDir);
        }

        private UiFollowPose BuildPose(Float3 camPos, Float3 wantDir)
        {
            Float3 pos = new Float3(
                camPos.X + _dir.X * _dist,
                camPos.Y + _dir.Y * _dist,
                camPos.Z + _dir.Z * _dist);
            float dot = MathUtil.Clamp(_dir.X * wantDir.X + _dir.Y * wantDir.Y + _dir.Z * wantDir.Z, -1f, 1f);
            float errDeg = MathF.Acos(dot) * (180f / MathF.PI);
            return new UiFollowPose(pos, _dir, _up, _dist, errDeg);
        }

        public static Float3 SlerpUnit(Float3 a, Float3 b, float t)
        {
            float dot = MathUtil.Clamp(a.X * b.X + a.Y * b.Y + a.Z * b.Z, -1f, 1f);
            if (dot > 0.99995f)
            {
                return NormalizeOrFallback(new Float3(
                    a.X + (b.X - a.X) * t,
                    a.Y + (b.Y - a.Y) * t,
                    a.Z + (b.Z - a.Z) * t), b);
            }
            if (dot < -0.9995f)
            {
                // Opposite directions: rotate around an orthogonal axis
                Float3 ortho = MathF.Abs(a.Y) < 0.9f ? new Float3(0f, 1f, 0f) : new Float3(1f, 0f, 0f);
                Float3 axis = NormalizeOrFallback(Cross(a, ortho), new Float3(0f, 1f, 0f));
                float ang = MathF.PI * t;
                float c = MathF.Cos(ang);
                float s = MathF.Sin(ang);
                return NormalizeOrFallback(new Float3(a.X * c + axis.X * s, a.Y * c + axis.Y * s, a.Z * c + axis.Z * s), b);
            }
            float theta = MathF.Acos(dot);
            float invSin = 1f / MathF.Sin(theta);
            float w0 = MathF.Sin((1f - t) * theta) * invSin;
            float w1 = MathF.Sin(t * theta) * invSin;
            return NormalizeOrFallback(new Float3(
                a.X * w0 + b.X * w1,
                a.Y * w0 + b.Y * w1,
                a.Z * w0 + b.Z * w1), b);
        }

        private static Float3 OrthonormalizeUp(Float3 up, Float3 forward)
        {
            Float3 u = NormalizeOrFallback(up, new Float3(0f, 1f, 0f));
            float proj = u.X * forward.X + u.Y * forward.Y + u.Z * forward.Z;
            Float3 perp = new Float3(u.X - forward.X * proj, u.Y - forward.Y * proj, u.Z - forward.Z * proj);
            float lenSq = perp.X * perp.X + perp.Y * perp.Y + perp.Z * perp.Z;
            if (lenSq < 1e-6f)
            {
                Float3 alt = MathF.Abs(forward.Y) < 0.9f ? new Float3(0f, 1f, 0f) : new Float3(1f, 0f, 0f);
                float p2 = alt.X * forward.X + alt.Y * forward.Y + alt.Z * forward.Z;
                perp = new Float3(alt.X - forward.X * p2, alt.Y - forward.Y * p2, alt.Z - forward.Z * p2);
            }
            return NormalizeOrFallback(perp, new Float3(0f, 1f, 0f));
        }

        private static Float3 Cross(Float3 a, Float3 b) => new Float3(
            a.Y * b.Z - a.Z * b.Y,
            a.Z * b.X - a.X * b.Z,
            a.X * b.Y - a.Y * b.X);

        private static Float3 NormalizeOrFallback(Float3 v, Float3 fallback)
        {
            float lenSq = v.X * v.X + v.Y * v.Y + v.Z * v.Z;
            if (lenSq < 1e-10f || !float.IsFinite(lenSq)) return fallback;
            float inv = 1f / MathF.Sqrt(lenSq);
            return new Float3(v.X * inv, v.Y * inv, v.Z * inv);
        }
    }
}

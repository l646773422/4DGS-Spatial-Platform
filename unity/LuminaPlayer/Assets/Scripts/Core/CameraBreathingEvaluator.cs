using System;

namespace Lumina.Core
{
    public struct CameraBreathingConfig
    {
        public bool Enabled;
        public float AmplitudeMeters;   // Desktop gentle vertical/forward breathing amplitude (default 0.018m)
        public float FrequencyHz;       // Desktop breathing cycle frequency (default 0.16 Hz ~ 6.25s breath)
        public float FovBreathDeg;      // Subtle desktop FOV breathing delta (default 0.45 deg)
        public float OpeningMultiplier; // Multiplier applied to opening prologue breathing offsets (default 1.0)

        public static CameraBreathingConfig Default => new CameraBreathingConfig
        {
            Enabled = true,
            AmplitudeMeters = 0.018f,
            FrequencyHz = 0.16f,
            FovBreathDeg = 0.45f,
            OpeningMultiplier = 1.0f
        };
    }

    public readonly struct CameraBreathingSample
    {
        public readonly Float3 PositionOffsetUnity; // STRICTLY zero in VR 6DoF & reducedMotion!
        public readonly float FovDeltaDeg;          // STRICTLY zero in VR 6DoF & reducedMotion!
        public readonly float EnvironmentBreath01;  // Gentle 0..1 ambiance wave safe for VR/Desktop

        public CameraBreathingSample(Float3 posOffset, float fovDeltaDeg, float envBreath01)
        {
            PositionOffsetUnity = posOffset;
            FovDeltaDeg = fovDeltaDeg;
            EnvironmentBreath01 = envBreath01;
        }
    }

    /// <summary>
    /// Consumes ShowBlueprint camera breathing parameters + OpeningFrameState intro breathing curves:
    /// - Desktop: applies smooth blueprint-driven sinusoidal breathing + prologue FOV/position drift
    /// - Comfort Mode (reducedMotion=true): attenuates all camera position/FOV motion to zero
    /// - VR 6DoF Anti-Sickness Iron Rule (isVr=true): NEVER overrides or jitters HMD rigid head pose
    ///   (always returns zero PositionOffsetUnity and zero FovDeltaDeg; exposes only gentle EnvironmentBreath01).
    /// </summary>
    public static class CameraBreathingEvaluator
    {
        public const float MaxSafeAmplitudeMeters = 0.08f;
        public const float MaxSafeFrequencyHz = 1.25f;
        public const float MaxSafeFovBreathDeg = 2.5f;

        public static CameraBreathingConfig Normalize(CameraBreathingConfig cfg)
        {
            cfg.AmplitudeMeters = MathUtil.Clamp(cfg.AmplitudeMeters, 0f, MaxSafeAmplitudeMeters);
            cfg.FrequencyHz = MathUtil.Clamp(cfg.FrequencyHz, 0.02f, MaxSafeFrequencyHz);
            cfg.FovBreathDeg = MathUtil.Clamp(cfg.FovBreathDeg, 0f, MaxSafeFovBreathDeg);
            cfg.OpeningMultiplier = MathUtil.Clamp(cfg.OpeningMultiplier, 0f, 1.5f);
            return cfg;
        }

        public static CameraBreathingSample Evaluate(
            CameraBreathingConfig cfg,
            in OpeningFrameState opening,
            double clockSec,
            bool isVr,
            bool reducedMotion,
            bool inStandby)
        {
            cfg = Normalize(cfg);

            if (!cfg.Enabled || reducedMotion)
            {
                return new CameraBreathingSample(new Float3(0f, 0f, 0f), 0f, 0.5f);
            }

            double omega = 2.0 * Math.PI * cfg.FrequencyHz;
            float envWave = 0.5f + 0.5f * (float)Math.Sin(clockSec * omega);

            // VR 6DoF Anti-Sickness Iron Rule: NEVER apply synthetic camera translation, rotation, or FOV shake to HMD!
            if (isVr)
            {
                return new CameraBreathingSample(new Float3(0f, 0f, 0f), 0f, envWave);
            }

            float openMul = cfg.OpeningMultiplier;
            if (opening.HasPrologue)
            {
                var openPos = new Float3(
                    opening.CameraXOffsetUnity * openMul,
                    opening.CameraYOffsetUnity * openMul,
                    opening.CameraZOffsetUnity * openMul);
                float openFov = opening.CameraFovDeltaDeg * openMul;
                return new CameraBreathingSample(openPos, openFov, envWave);
            }

            if (inStandby)
            {
                // Very calm half-amplitude breath on standby plaque
                float s = (float)Math.Sin(clockSec * omega * 0.75);
                return new CameraBreathingSample(
                    new Float3(0f, s * cfg.AmplitudeMeters * 0.45f, 0f),
                    s * cfg.FovBreathDeg * 0.35f,
                    envWave);
            }

            // Live stage gentle desktop breathing
            float sinPrimary = (float)Math.Sin(clockSec * omega);
            float cosSecondary = (float)Math.Cos(clockSec * omega * 0.5);
            var liveOffset = new Float3(
                cosSecondary * cfg.AmplitudeMeters * 0.35f,
                sinPrimary * cfg.AmplitudeMeters,
                cosSecondary * cfg.AmplitudeMeters * 0.55f);
            float liveFov = sinPrimary * cfg.FovBreathDeg + opening.CameraFovDeltaDeg * openMul;
            return new CameraBreathingSample(liveOffset, liveFov, envWave);
        }
    }
}

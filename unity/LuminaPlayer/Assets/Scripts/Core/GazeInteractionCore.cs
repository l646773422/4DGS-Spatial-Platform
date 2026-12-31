using System;

namespace Lumina.Core
{
    /// <summary>
    /// Authoritative pointer/gaze mode state machine for Wave 5 zero-ray interaction.
    /// No dwell-to-click mode is provided; confirmation is always explicit Pinch / Trigger / A-button.
    /// </summary>
    public enum GazePointerMode
    {
        DesktopMouse = 0,
        EyeGaze = 1,
        HeadGaze = 2,
        LegacyRay = 3
    }

    public static class GazePointerConfig
    {
        public const string LegacyRayPlayerPrefsKey = "Lumina.LegacyRayDebug.v1";
        public const bool DefaultLegacyRayEnabled = false;

        public static bool ResolvePersistedLegacyRay(bool hasKey, int storedValue)
        {
            if (!hasKey) return DefaultLegacyRayEnabled;
            return storedValue != 0;
        }

        public static int EncodePersistedLegacyRay(bool enabled) => enabled ? 1 : 0;

        public static string ToApiString(GazePointerMode mode)
        {
            return mode switch
            {
                GazePointerMode.EyeGaze => "eye",
                GazePointerMode.HeadGaze => "head",
                GazePointerMode.LegacyRay => "legacy_ray",
                _ => "desktop"
            };
        }

        public static bool TryParseMode(string raw, out GazePointerMode mode)
        {
            mode = GazePointerMode.DesktopMouse;
            if (string.IsNullOrWhiteSpace(raw)) return false;
            switch (raw.Trim().ToLowerInvariant())
            {
                case "eye":
                case "eye_gaze":
                case "eyegaze":
                    mode = GazePointerMode.EyeGaze;
                    return true;
                case "head":
                case "head_gaze":
                case "headgaze":
                    mode = GazePointerMode.HeadGaze;
                    return true;
                case "legacy":
                case "legacy_ray":
                case "legacyray":
                case "ray":
                    mode = GazePointerMode.LegacyRay;
                    return true;
                case "desktop":
                case "mouse":
                case "desktop_mouse":
                case "off":
                    mode = GazePointerMode.DesktopMouse;
                    return true;
                default:
                    return false;
            }
        }

        public static string FormatLegacyRayToggleLabel(bool enabled)
        {
            return enabled ? "传统射线 · 开 (调试)" : "传统射线 · 关 (零射线)";
        }

        /// <summary>
        /// Visual reticle rule locked by product spec:
        /// - EyeGaze: 0 reticle dot, 0 ray beam (pure spatial soft highlight on UI).
        /// - HeadGaze: ultra-subtle dot ONLY when hitting an interactive UI/prop; hidden when watching stage.
        /// - LegacyRay: soft translucent beam & hit dot ONLY when manually enabled.
        /// - DesktopMouse: OS cursor only (no XR reticle or beam).
        /// </summary>
        public static bool ShouldShowSubtleReticle(GazePointerMode mode, bool hasInteractiveHit)
        {
            return mode == GazePointerMode.HeadGaze && hasInteractiveHit;
        }
    }

    /// <summary>
    /// Standard 1D One-Euro speed-adaptive low-pass filter (Casiez et al., CHI 2012).
    /// Suppresses low-speed ocular micro-tremor (0.5-1.5 deg) while preserving crisp saccades.
    /// </summary>
    public sealed class OneEuroScalarFilter
    {
        private readonly float _minCutoff;
        private readonly float _beta;
        private readonly float _dCutoff;
        private bool _initialized;
        private float _xPrev;
        private float _dxPrev;

        public OneEuroScalarFilter(float minCutoff = 1.2f, float beta = 3.5f, float dCutoff = 1.0f)
        {
            _minCutoff = MathF.Max(0.01f, minCutoff);
            _beta = MathF.Max(0f, beta);
            _dCutoff = MathF.Max(0.01f, dCutoff);
        }

        public void Reset()
        {
            _initialized = false;
            _xPrev = 0f;
            _dxPrev = 0f;
        }

        public float Filter(float x, float dt)
        {
            if (!_initialized || dt <= 1e-5f || dt > 0.5f)
            {
                _initialized = true;
                _xPrev = x;
                _dxPrev = 0f;
                return x;
            }

            float dx = (x - _xPrev) / dt;
            float aD = ComputeAlpha(_dCutoff, dt);
            float dxHat = aD * dx + (1f - aD) * _dxPrev;

            float cutoff = _minCutoff + _beta * MathF.Abs(dxHat);
            float aX = ComputeAlpha(cutoff, dt);
            float xHat = aX * x + (1f - aX) * _xPrev;

            _xPrev = xHat;
            _dxPrev = dxHat;
            return xHat;
        }

        private static float ComputeAlpha(float cutoffHz, float dt)
        {
            float tau = 1f / (2f * MathF.PI * cutoffHz);
            return 1f / (1f + tau / dt);
        }
    }

    /// <summary>
    /// 3D unit-direction One-Euro filter operating cleanly on normalized gaze vectors.
    /// </summary>
    public sealed class OneEuroDirectionFilter
    {
        private readonly OneEuroScalarFilter _fx;
        private readonly OneEuroScalarFilter _fy;
        private readonly OneEuroScalarFilter _fz;
        private Float3 _lastDir = new Float3(0f, 0f, 1f);
        private bool _hasValue;

        public OneEuroDirectionFilter(float minCutoff = 1.2f, float beta = 3.5f, float dCutoff = 1.0f)
        {
            _fx = new OneEuroScalarFilter(minCutoff, beta, dCutoff);
            _fy = new OneEuroScalarFilter(minCutoff, beta, dCutoff);
            _fz = new OneEuroScalarFilter(minCutoff, beta, dCutoff);
        }

        public void Reset()
        {
            _fx.Reset();
            _fy.Reset();
            _fz.Reset();
            _hasValue = false;
            _lastDir = new Float3(0f, 0f, 1f);
        }

        public Float3 Filter(Float3 rawDir, float dt)
        {
            Float3 norm = NormalizeOrFallback(rawDir, _hasValue ? _lastDir : new Float3(0f, 0f, 1f));
            float x = _fx.Filter(norm.X, dt);
            float y = _fy.Filter(norm.Y, dt);
            float z = _fz.Filter(norm.Z, dt);
            _lastDir = NormalizeOrFallback(new Float3(x, y, z), norm);
            _hasValue = true;
            return _lastDir;
        }

        public static Float3 NormalizeOrFallback(Float3 v, Float3 fallback)
        {
            float sq = v.X * v.X + v.Y * v.Y + v.Z * v.Z;
            if (sq < 1e-10f || float.IsNaN(sq) || float.IsInfinity(sq))
                return fallback;
            float inv = 1f / MathF.Sqrt(sq);
            return new Float3(v.X * inv, v.Y * inv, v.Z * inv);
        }

        public static float AngleDegrees(Float3 a, Float3 b)
        {
            Float3 na = NormalizeOrFallback(a, new Float3(0f, 0f, 1f));
            Float3 nb = NormalizeOrFallback(b, new Float3(0f, 0f, 1f));
            float dot = na.X * nb.X + na.Y * nb.Y + na.Z * nb.Z;
            if (dot > 1f) dot = 1f;
            else if (dot < -1f) dot = -1f;
            return MathF.Acos(dot) * (180f / MathF.PI);
        }
    }

    public readonly struct GazeStabilizerConfig
    {
        public readonly float MinCutoffHz;
        public readonly float Beta;
        public readonly float DerivativeCutoffHz;
        public readonly float BlinkHoldSec;
        public readonly float BlinkJumpRejectDeg;
        public readonly float FallbackTimeoutSec;
        public readonly int RecoveryFramesRequired;
        public readonly float PrePinchApproachThreshold;
        public readonly float PrePinchLockSec;
        public readonly float PrePinchLookbackSec;
        public readonly float TargetEnterDelaySec;
        public readonly float TargetLeaveGraceSec;
        public readonly float TargetHysteresisMarginDeg;

        public GazeStabilizerConfig(
            float minCutoffHz = 1.2f,
            float beta = 3.5f,
            float derivativeCutoffHz = 1.0f,
            float blinkHoldSec = 0.25f,
            float blinkJumpRejectDeg = 18.0f,
            float fallbackTimeoutSec = 0.60f,
            int recoveryFramesRequired = 3,
            float prePinchApproachThreshold = 0.35f,
            float prePinchLockSec = 0.11f,
            float prePinchLookbackSec = 0.10f,
            float targetEnterDelaySec = 0.035f,
            float targetLeaveGraceSec = 0.12f,
            float targetHysteresisMarginDeg = 1.8f)
        {
            MinCutoffHz = minCutoffHz;
            Beta = beta;
            DerivativeCutoffHz = derivativeCutoffHz;
            BlinkHoldSec = blinkHoldSec;
            BlinkJumpRejectDeg = blinkJumpRejectDeg;
            FallbackTimeoutSec = fallbackTimeoutSec;
            RecoveryFramesRequired = Math.Max(1, recoveryFramesRequired);
            PrePinchApproachThreshold = prePinchApproachThreshold;
            PrePinchLockSec = prePinchLockSec;
            PrePinchLookbackSec = prePinchLookbackSec;
            TargetEnterDelaySec = targetEnterDelaySec;
            TargetLeaveGraceSec = targetLeaveGraceSec;
            TargetHysteresisMarginDeg = targetHysteresisMarginDeg;
        }

        public static GazeStabilizerConfig Default => new GazeStabilizerConfig(
            minCutoffHz: 1.2f,
            beta: 3.5f,
            derivativeCutoffHz: 1.0f,
            blinkHoldSec: 0.25f,
            blinkJumpRejectDeg: 18.0f,
            fallbackTimeoutSec: 0.60f,
            recoveryFramesRequired: 3,
            prePinchApproachThreshold: 0.35f,
            prePinchLockSec: 0.11f,
            prePinchLookbackSec: 0.10f,
            targetEnterDelaySec: 0.035f,
            targetLeaveGraceSec: 0.12f,
            targetHysteresisMarginDeg: 1.8f);
    }

    public readonly struct GazeFrameInput
    {
        public readonly bool IsXrOrSimulated;
        public readonly bool LegacyRayEnabled;
        public readonly bool ForceHeadGazeFallback;
        public readonly bool EyeHardwareSupported;
        public readonly bool EyePermissionAuthorized;
        public readonly bool EyeTracked;
        public readonly Float3 RawEyeOrigin;
        public readonly Float3 RawEyeDirection;
        public readonly Float3 HeadOrigin;
        public readonly Float3 HeadDirection;
        public readonly float PinchClose01;
        public readonly bool ConfirmPressed;
        public readonly float DeltaTime;

        public GazeFrameInput(
            bool isXrOrSimulated,
            bool legacyRayEnabled,
            bool eyeHardwareSupported,
            bool eyePermissionAuthorized,
            bool eyeTracked,
            Float3 rawEyeOrigin,
            Float3 rawEyeDirection,
            Float3 headOrigin,
            Float3 headDirection,
            float pinchClose01,
            bool confirmPressed,
            float deltaTime,
            bool forceHeadGazeFallback = false)
        {
            IsXrOrSimulated = isXrOrSimulated;
            LegacyRayEnabled = legacyRayEnabled;
            ForceHeadGazeFallback = forceHeadGazeFallback;
            EyeHardwareSupported = eyeHardwareSupported;
            EyePermissionAuthorized = eyePermissionAuthorized;
            EyeTracked = eyeTracked;
            RawEyeOrigin = rawEyeOrigin;
            RawEyeDirection = rawEyeDirection;
            HeadOrigin = headOrigin;
            HeadDirection = headDirection;
            PinchClose01 = pinchClose01;
            ConfirmPressed = confirmPressed;
            DeltaTime = deltaTime;
        }
    }

    public readonly struct GazeFrameOutput
    {
        public readonly GazePointerMode Mode;
        public readonly bool EyeTrackingActive;
        public readonly bool InBlinkHold;
        public readonly bool PrePinchLocked;
        public readonly Float3 AimOrigin;
        public readonly Float3 AimDirection;

        public GazeFrameOutput(
            GazePointerMode mode,
            bool eyeTrackingActive,
            bool inBlinkHold,
            bool prePinchLocked,
            Float3 aimOrigin,
            Float3 aimDirection)
        {
            Mode = mode;
            EyeTrackingActive = eyeTrackingActive;
            InBlinkHold = inBlinkHold;
            PrePinchLocked = prePinchLocked;
            AimOrigin = aimOrigin;
            AimDirection = aimDirection;
        }
    }

    /// <summary>
    /// Pure C# eye-gaze stabilization, blink hold, pre-pinch focus lock, target hysteresis,
    /// and seamless EyeGaze <-> HeadGaze <-> LegacyRay <-> DesktopMouse mode state machine.
    /// </summary>
    public sealed class GazeStabilizer
    {
        private readonly GazeStabilizerConfig _cfg;
        private readonly OneEuroDirectionFilter _eyeDirFilter;
        private readonly OneEuroDirectionFilter _headDirFilter;

        private bool _hasValidEyeSample;
        private Float3 _lastValidEyeOrigin;
        private Float3 _lastValidEyeDir = new Float3(0f, 0f, 1f);
        private float _eyeLostElapsedSec;
        private int _consecutiveValidEyeFrames;
        private bool _usingHeadFallback;

        // Pre-pinch focus lock (80-120ms lock window + 100ms lookback ring buffer)
        private struct GazeHistorySample
        {
            public double TimeSec;
            public Float3 Origin;
            public Float3 Direction;
            public string TargetId;
        }

        private const int HistoryCapacity = 24;
        private readonly GazeHistorySample[] _history = new GazeHistorySample[HistoryCapacity];
        private int _historyCount;
        private int _historyHead;
        private double _clockSec;

        private bool _prePinchLocked;
        private float _prePinchLockRemainingSec;
        private Float3 _lockedOrigin;
        private Float3 _lockedDirection = new Float3(0f, 0f, 1f);
        private string _lockedTargetId;

        // Target hysteresis state
        private string _stableTargetId;
        private Float3 _stableTargetDir = new Float3(0f, 0f, 1f);
        private float _leaveGraceElapsedSec;
        private string _pendingTargetId;
        private float _pendingTargetElapsedSec;

        public GazePointerMode CurrentMode { get; private set; } = GazePointerMode.DesktopMouse;
        public bool IsPrePinchLocked => _prePinchLocked;
        public string StableHoveredTargetId => _stableTargetId ?? "";

        public GazeStabilizer() : this(GazeStabilizerConfig.Default) { }

        public GazeStabilizer(GazeStabilizerConfig config)
        {
            _cfg = config;
            _eyeDirFilter = new OneEuroDirectionFilter(_cfg.MinCutoffHz, _cfg.Beta, _cfg.DerivativeCutoffHz);
            _headDirFilter = new OneEuroDirectionFilter(2.4f, 0.08f, 1.0f);
        }

        public void Reset()
        {
            _eyeDirFilter.Reset();
            _headDirFilter.Reset();
            _hasValidEyeSample = false;
            _lastValidEyeOrigin = default;
            _lastValidEyeDir = new Float3(0f, 0f, 1f);
            _eyeLostElapsedSec = 0f;
            _consecutiveValidEyeFrames = 0;
            _usingHeadFallback = false;
            _historyCount = 0;
            _historyHead = 0;
            _clockSec = 0.0;
            _prePinchLocked = false;
            _prePinchLockRemainingSec = 0f;
            _lockedTargetId = null;
            _stableTargetId = null;
            _pendingTargetId = null;
            _leaveGraceElapsedSec = 0f;
            _pendingTargetElapsedSec = 0f;
            CurrentMode = GazePointerMode.DesktopMouse;
        }

        public GazeFrameOutput Step(in GazeFrameInput input)
        {
            float dt = input.DeltaTime > 0f && input.DeltaTime < 0.5f ? input.DeltaTime : (1f / 72f);
            _clockSec += dt;

            Float3 headDir = _headDirFilter.Filter(input.HeadDirection, dt);
            Float3 headOrigin = input.HeadOrigin;

            if (!input.IsXrOrSimulated)
            {
                CurrentMode = GazePointerMode.DesktopMouse;
                _prePinchLocked = false;
                _prePinchLockRemainingSec = 0f;
                return new GazeFrameOutput(
                    GazePointerMode.DesktopMouse,
                    eyeTrackingActive: false,
                    inBlinkHold: false,
                    prePinchLocked: false,
                    aimOrigin: headOrigin,
                    aimDirection: headDir);
            }

            bool eyeCapable = !input.ForceHeadGazeFallback && input.EyeHardwareSupported && input.EyePermissionAuthorized;
            bool inBlinkHold = false;

            if (!eyeCapable)
            {
                _usingHeadFallback = true;
                _consecutiveValidEyeFrames = 0;
                _eyeLostElapsedSec = _cfg.FallbackTimeoutSec;
            }
            else if (input.EyeTracked && HasFiniteLength(input.RawEyeDirection))
            {
                Float3 rawNorm = OneEuroDirectionFilter.NormalizeOrFallback(input.RawEyeDirection, _lastValidEyeDir);
                bool bellBlinkSpike = _hasValidEyeSample &&
                                      OneEuroDirectionFilter.AngleDegrees(_lastValidEyeDir, rawNorm) > _cfg.BlinkJumpRejectDeg &&
                                      (rawNorm.Y - _lastValidEyeDir.Y) > 0.22f &&
                                      dt < 0.05f;

                if (bellBlinkSpike && _eyeLostElapsedSec < _cfg.BlinkHoldSec)
                {
                    // Bell's phenomenon upward eye-roll right as eyelids close: freeze in blink hold
                    _eyeLostElapsedSec += dt;
                    inBlinkHold = true;
                }
                else
                {
                    _eyeLostElapsedSec = 0f;
                    _consecutiveValidEyeFrames++;
                    Float3 filteredDir = _eyeDirFilter.Filter(rawNorm, dt);
                    _lastValidEyeOrigin = input.RawEyeOrigin;
                    _lastValidEyeDir = filteredDir;
                    _hasValidEyeSample = true;

                    if (_usingHeadFallback && _consecutiveValidEyeFrames >= _cfg.RecoveryFramesRequired)
                    {
                        _usingHeadFallback = false;
                    }
                }
            }
            else
            {
                _consecutiveValidEyeFrames = 0;
                _eyeLostElapsedSec += dt;

                if (_hasValidEyeSample && !_usingHeadFallback && _eyeLostElapsedSec <= _cfg.BlinkHoldSec)
                {
                    inBlinkHold = true;
                }
                else if (!_hasValidEyeSample || _eyeLostElapsedSec >= _cfg.FallbackTimeoutSec)
                {
                    _usingHeadFallback = true;
                }
            }

            bool eyeActive = eyeCapable && !_usingHeadFallback && _hasValidEyeSample;
            GazePointerMode mode;
            if (input.LegacyRayEnabled)
                mode = GazePointerMode.LegacyRay;
            else if (eyeActive)
                mode = GazePointerMode.EyeGaze;
            else
                mode = GazePointerMode.HeadGaze;

            CurrentMode = mode;

            Float3 liveOrigin = eyeActive ? _lastValidEyeOrigin : headOrigin;
            Float3 liveDir = eyeActive ? _lastValidEyeDir : headDir;

            // Update pre-pinch focus lock (80-120ms lock prevents glance-away misses right before pinch closes)
            if (mode == GazePointerMode.EyeGaze || mode == GazePointerMode.HeadGaze)
            {
                bool approaching = input.PinchClose01 >= _cfg.PrePinchApproachThreshold;
                if (approaching && !_prePinchLocked)
                {
                    EngagePrePinchLock(liveOrigin, liveDir);
                }
                else if (input.ConfirmPressed && !_prePinchLocked)
                {
                    // Instant pinch/trigger without slow approach: look back ~100ms to preserve intent if eyes just flicked
                    EngagePrePinchLockFromHistory(liveOrigin, liveDir);
                }

                if (_prePinchLocked)
                {
                    if (approaching)
                    {
                        // Keep lock alive while pinch is closing (capped to avoid stale locks)
                        _prePinchLockRemainingSec = MathF.Max(_prePinchLockRemainingSec, _cfg.PrePinchLockSec);
                    }
                    else
                    {
                        _prePinchLockRemainingSec -= dt;
                        if (_prePinchLockRemainingSec <= 0f)
                        {
                            _prePinchLocked = false;
                            _prePinchLockRemainingSec = 0f;
                            _lockedTargetId = null;
                        }
                    }
                }
            }
            else
            {
                _prePinchLocked = false;
                _prePinchLockRemainingSec = 0f;
                _lockedTargetId = null;
            }

            Float3 finalOrigin = _prePinchLocked ? _lockedOrigin : liveOrigin;
            Float3 finalDir = _prePinchLocked ? _lockedDirection : liveDir;

            // Record unfiltered/live gaze history for instant-confirm lookback
            if (!_prePinchLocked)
            {
                PushHistory(_clockSec, liveOrigin, liveDir, _stableTargetId);
            }

            return new GazeFrameOutput(
                mode: mode,
                eyeTrackingActive: eyeActive,
                inBlinkHold: inBlinkHold,
                prePinchLocked: _prePinchLocked,
                aimOrigin: finalOrigin,
                aimDirection: finalDir);
        }

        /// <summary>
        /// Applies gentle target hysteresis (anti-sweep entry + 1.8 deg / 120ms leave grace + pre-pinch lock)
        /// on top of the raw collider hit target ID.
        /// </summary>
        public string ResolveStableTarget(string rawTargetId, Float3 currentAimDir, float dt, bool allowInstantDesktop = false)
        {
            if (allowInstantDesktop && CurrentMode == GazePointerMode.DesktopMouse)
            {
                _stableTargetId = string.IsNullOrEmpty(rawTargetId) ? null : rawTargetId;
                _pendingTargetId = null;
                _leaveGraceElapsedSec = 0f;
                _pendingTargetElapsedSec = 0f;
                return _stableTargetId ?? "";
            }

            if (_prePinchLocked && !string.IsNullOrEmpty(_lockedTargetId))
            {
                return _lockedTargetId;
            }

            float stepDt = dt > 0f && dt < 0.5f ? dt : (1f / 72f);
            string normalizedRaw = string.IsNullOrEmpty(rawTargetId) ? null : rawTargetId;

            if (normalizedRaw == _stableTargetId)
            {
                _leaveGraceElapsedSec = 0f;
                _pendingTargetId = null;
                _pendingTargetElapsedSec = 0f;
                if (!string.IsNullOrEmpty(_stableTargetId))
                {
                    _stableTargetDir = OneEuroDirectionFilter.NormalizeOrFallback(currentAimDir, _stableTargetDir);
                }
                return _stableTargetId ?? "";
            }

            // Currently hovering a target: hold during narrow angular border or brief 120ms grace window
            if (!string.IsNullOrEmpty(_stableTargetId))
            {
                float driftDeg = OneEuroDirectionFilter.AngleDegrees(_stableTargetDir, currentAimDir);
                _leaveGraceElapsedSec += stepDt;
                bool withinMargin = driftDeg <= _cfg.TargetHysteresisMarginDeg;
                bool withinGrace = _leaveGraceElapsedSec < _cfg.TargetLeaveGraceSec;
                if (normalizedRaw == null && (withinMargin || withinGrace))
                {
                    return _stableTargetId;
                }
                if (normalizedRaw != null && withinMargin && withinGrace)
                {
                    return _stableTargetId;
                }
            }

            // Entering a new target: require brief anti-sweep delay in EyeGaze mode
            if (normalizedRaw != null)
            {
                if (CurrentMode != GazePointerMode.EyeGaze || _cfg.TargetEnterDelaySec <= 0f)
                {
                    CommitStableTarget(normalizedRaw, currentAimDir);
                    return _stableTargetId ?? "";
                }

                if (_pendingTargetId != normalizedRaw)
                {
                    _pendingTargetId = normalizedRaw;
                    _pendingTargetElapsedSec = stepDt;
                }
                else
                {
                    _pendingTargetElapsedSec += stepDt;
                }

                if (_pendingTargetElapsedSec >= _cfg.TargetEnterDelaySec)
                {
                    CommitStableTarget(normalizedRaw, currentAimDir);
                }
                return _stableTargetId ?? "";
            }

            // Left target after grace window expired
            _stableTargetId = null;
            _pendingTargetId = null;
            _leaveGraceElapsedSec = 0f;
            _pendingTargetElapsedSec = 0f;
            return "";
        }

        private void CommitStableTarget(string targetId, Float3 aimDir)
        {
            _stableTargetId = targetId;
            _stableTargetDir = OneEuroDirectionFilter.NormalizeOrFallback(aimDir, new Float3(0f, 0f, 1f));
            _pendingTargetId = null;
            _pendingTargetElapsedSec = 0f;
            _leaveGraceElapsedSec = 0f;
            UpdateLatestHistoryTarget(targetId);
        }

        private void EngagePrePinchLock(Float3 fallbackOrigin, Float3 fallbackDir)
        {
            // Prefer the gaze sample from ~100ms ago if it had a hovered target, else current
            if (TryFindLookbackSample(_cfg.PrePinchLookbackSec, out GazeHistorySample hist) &&
                !string.IsNullOrEmpty(hist.TargetId))
            {
                _lockedOrigin = hist.Origin;
                _lockedDirection = hist.Direction;
                _lockedTargetId = hist.TargetId;
            }
            else
            {
                _lockedOrigin = fallbackOrigin;
                _lockedDirection = fallbackDir;
                _lockedTargetId = _stableTargetId;
            }
            _prePinchLocked = true;
            _prePinchLockRemainingSec = _cfg.PrePinchLockSec;
        }

        private void EngagePrePinchLockFromHistory(Float3 fallbackOrigin, Float3 fallbackDir)
        {
            if (!string.IsNullOrEmpty(_stableTargetId))
            {
                _lockedOrigin = fallbackOrigin;
                _lockedDirection = fallbackDir;
                _lockedTargetId = _stableTargetId;
            }
            else if (TryFindLookbackSample(_cfg.PrePinchLookbackSec, out GazeHistorySample hist) &&
                     !string.IsNullOrEmpty(hist.TargetId))
            {
                _lockedOrigin = hist.Origin;
                _lockedDirection = hist.Direction;
                _lockedTargetId = hist.TargetId;
            }
            else
            {
                return;
            }
            _prePinchLocked = true;
            _prePinchLockRemainingSec = _cfg.PrePinchLockSec;
        }

        private void PushHistory(double timeSec, Float3 origin, Float3 dir, string targetId)
        {
            _history[_historyHead] = new GazeHistorySample
            {
                TimeSec = timeSec,
                Origin = origin,
                Direction = dir,
                TargetId = targetId
            };
            _historyHead = (_historyHead + 1) % HistoryCapacity;
            if (_historyCount < HistoryCapacity) _historyCount++;
        }

        private void UpdateLatestHistoryTarget(string targetId)
        {
            if (_historyCount <= 0) return;
            int idx = (_historyHead - 1 + HistoryCapacity) % HistoryCapacity;
            var s = _history[idx];
            s.TargetId = targetId;
            _history[idx] = s;
        }

        private bool TryFindLookbackSample(float lookbackSec, out GazeHistorySample best)
        {
            best = default;
            if (_historyCount == 0) return false;
            double minTime = _clockSec - Math.Max(0.08, lookbackSec);
            bool found = false;
            double bestTime = double.MinValue;
            for (int i = 0; i < _historyCount; i++)
            {
                var s = _history[i];
                if (s.TimeSec >= minTime && !string.IsNullOrEmpty(s.TargetId) && s.TimeSec >= bestTime)
                {
                    best = s;
                    bestTime = s.TimeSec;
                    found = true;
                }
            }
            return found;
        }

        private static bool HasFiniteLength(Float3 v)
        {
            float sq = v.X * v.X + v.Y * v.Y + v.Z * v.Z;
            return sq > 1e-8f && !float.IsNaN(sq) && !float.IsInfinity(sq);
        }
    }

    /// <summary>
    /// VisionOS-style Look-Pinch-Move indirect manipulation helper for Lotus Relic & 3DGS Props.
    /// Gaze selects the prop on pinch-down; once held, only the grabbing hand's 3D delta & velocity
    /// drive displacement and throw (eye motion never whips a held prop around).
    /// </summary>
    public static class LookPinchMoveCalculator
    {
        public static Float3 ComputeTargetPosition(
            Float3 objectStartPos,
            Float3 handStartPos,
            Float3 handCurrentPos,
            Float3 eyePos,
            float displacementGain = 1.45f,
            float minEyeDistance = 0.65f,
            float minFloorY = 0.06f)
        {
            float dx = (handCurrentPos.X - handStartPos.X) * displacementGain;
            float dy = (handCurrentPos.Y - handStartPos.Y) * displacementGain;
            float dz = (handCurrentPos.Z - handStartPos.Z) * displacementGain;

            Float3 target = new Float3(
                objectStartPos.X + dx,
                MathF.Max(minFloorY, objectStartPos.Y + dy),
                objectStartPos.Z + dz);

            float ex = target.X - eyePos.X;
            float ey = target.Y - eyePos.Y;
            float ez = target.Z - eyePos.Z;
            float distSq = ex * ex + ey * ey + ez * ez;
            if (distSq > 1e-8f && distSq < minEyeDistance * minEyeDistance)
            {
                float inv = minEyeDistance / MathF.Sqrt(distSq);
                target = new Float3(
                    eyePos.X + ex * inv,
                    MathF.Max(minFloorY, eyePos.Y + ey * inv),
                    eyePos.Z + ez * inv);
            }
            return target;
        }

        public static Float3 ComputeThrowVelocity(
            Float3 handVelocity,
            Float3 headForward,
            float velocityBoost = 1.55f,
            float maxSpeed = 5.5f)
        {
            float rawSpeedSq = handVelocity.X * handVelocity.X + handVelocity.Y * handVelocity.Y + handVelocity.Z * handVelocity.Z;
            Float3 v;
            if (rawSpeedSq < 0.09f)
            {
                // Gentle release with almost no wrist flick: soft forward toss along head heading
                Float3 fwd = OneEuroDirectionFilter.NormalizeOrFallback(headForward, new Float3(0f, 0f, 1f));
                v = new Float3(fwd.X * 1.9f, MathF.Max(0.85f, fwd.Y * 1.2f + 1.1f), fwd.Z * 1.9f);
            }
            else
            {
                v = new Float3(
                    handVelocity.X * velocityBoost,
                    handVelocity.Y * velocityBoost + 0.65f,
                    handVelocity.Z * velocityBoost);
            }

            float speedSq = v.X * v.X + v.Y * v.Y + v.Z * v.Z;
            if (speedSq > maxSpeed * maxSpeed)
            {
                float inv = maxSpeed / MathF.Sqrt(speedSq);
                v = new Float3(v.X * inv, v.Y * inv, v.Z * inv);
            }
            return v;
        }
    }
}

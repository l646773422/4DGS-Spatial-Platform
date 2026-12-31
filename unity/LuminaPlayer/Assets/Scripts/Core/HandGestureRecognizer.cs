using System;

namespace Lumina.Core
{
    public struct HandFrame21
    {
        public bool Tracked;
        public bool IsRight;
        /// <summary>
        /// 21-joint array matching WebXR readHandJoints():
        /// 0:Wrist, 1..4:Thumb, 5..8:Index, 9..12:Middle, 13..16:Ring, 17..20:Little.
        /// </summary>
        public Float3[] Joints;
        public Float3 PalmCenter;
        public Float3 PalmNormal; // Pointing OUT of the palm in Unity LH world space
        public Float3 PalmForward; // Wrist -> MiddleProximal unit vector
        public Float3 PalmVelocity;
    }

    public struct HandGestureResult
    {
        public int OwnerPriority; // 1=Console/Dock, 2=Prop, 3=StarCore, 4=TwoHand, 5=Snap/Wave, 6=Telekinesis

        // Hand Pinch / Ray
        public bool RightPinchDown;
        public bool RightPinchPressed;
        public bool RightPinchReleased;
        public Float3 RightRayOrigin;
        public Float3 RightRayDir;

        // Snap & Charge (ambidextrous)
        public int SnapPhase; // 0=Idle, 1=Charging, 2=Ready, 3=Released
        public float SnapChargeProgress;
        public Float3 SnapWorldPos;
        public bool QuickSnapTriggered;
        public bool ChargedSnapTriggered;

        // Two-Hand X-Ray Lens
        public bool TwoHandLensActive;
        public Float3 LensCenter;
        public Float3 LensNormal;
        public float LensRadius;

        // Two-Hand Joined-Palms Miniature
        public bool JoinedPalmsActive;
        public Float3 PalmAnchorPos;
        public Float3 PalmAnchorNormal;

        // Two-Hand Reality Rip (MR <-> VR)
        public int RipPhase; // 0=Idle, 1=Primed, 2=Pulling, 3=Burst
        public float RipProgress;
        public bool RipTriggered;
        public Float3 RipMidPos;
        public Float3 RipSpan;

        // Right-Hand Cupped-Claw Telekinesis
        public bool TelekinesisLocked;
        public Float3 TelekinesisDeltaXZ;
        public float TelekinesisDeltaYawRad;
        public Float3 TelekinesisPalmPos;

        // Left Palm Menu Button
        public bool PalmMenuVisible;
        public Float3 PalmMenuPos;
        public Float3 PalmMenuNormal;
        public float PalmMenuProximity;
        public bool PalmMenuTriggered;

        // Horizontal Slap Swipe (x-swap-cast)
        public bool SlapSwipeTriggered;
        public int SlapSwipeDirection; // +1 right, -1 left
        public Float3 SlapSwipePos;

        // Wave Ripple
        public bool WaveRippleTriggered;
        public Float3 WaveRipplePos;
    }

    /// <summary>
    /// Pure C# port of WebXR 21-joint gesture recognizers & 6-tier InputOwnershipStack
    /// (ar/xr/objects/hand-interaction.js, menu-gesture.js, reality-gesture.js,
    /// telekinesis-gesture.js, xray-lens.js, performance.js, premiere/input.js).
    /// </summary>
    public sealed class HandGestureRecognizer
    {
        private static readonly int[] FingerBases = { 5, 9, 13, 17 };

        // Pinch state
        private bool _prevRightPinch;
        private bool _rightPinchNeutral = true;

        // Snap & Slap-Swipe evaluators
        private readonly SnapGestureEvaluator _snapEvaluator = new SnapGestureEvaluator();
        private readonly SlapSwipeDetector _slapDetector = new SlapSwipeDetector();

        // Joined palms state
        private double _palmsDwellSec;
        private double _palmsGraceUntilSec;
        private bool _palmsActive;

        // Two-hand X-Ray lens state
        private double _lensGraceUntilSec;
        private double _postLensLockoutUntilSec;
        private bool _lensActive;
        private Float3 _smoothLensCenter;
        private Float3 _smoothLensNormal = new Float3(0f, 0f, -1f);
        private float _smoothLensRadius = 0.12f;

        // Reality rip state
        private int _ripPhase;
        private double _ripDwellSec;
        private double _ripPullStartSec;
        private double _ripCooldownUntilSec;
        private double _ripBurstUntilSec;
        private float _ripPrimeSep;
        private float _ripPrimeY;
        private Float3 _ripPrimeLeft;
        private Float3 _ripPrimeRight;

        // Telekinesis right-hand claw state
        private double _tkDwellSec;
        private double _tkGraceUntilSec;
        private bool _tkLocked;
        private Float3 _tkPrevPalm;
        private Float3 _tkPrevForward;
        private bool _tkHasPrev;

        // Left palm menu state
        private bool _palmPokeLatched;
        private double _palmMenuCooldownUntilSec;

        // Wave ripple state
        private double _waveCooldownUntilSec;

        public void Reset()
        {
            _prevRightPinch = false;
            _rightPinchNeutral = true;
            _snapEvaluator.Reset();
            _slapDetector.Reset();
            _palmsActive = false;
            _palmsDwellSec = 0;
            _lensActive = false;
            _ripPhase = 0;
            _tkLocked = false;
            _tkDwellSec = 0;
            _tkHasPrev = false;
            _palmPokeLatched = false;
        }

        public static float ComputeFingerExtension(Float3[] j, int baseIdx)
        {
            if (j == null || j.Length < 21) return -1f;
            Float3 p0 = j[baseIdx], p1 = j[baseIdx + 1], p2 = j[baseIdx + 2], p3 = j[baseIdx + 3];
            float len = Dist(p1, p0) + Dist(p2, p1) + Dist(p3, p2);
            if (len < 0.025f) return -1f;
            return MathUtil.Clamp(Dist(p3, p0) / len, 0f, 1f);
        }

        public static float ComputeGraspExtension(Float3[] j)
        {
            if (j == null || j.Length < 21) return -1f;
            Span<float> vals = stackalloc float[4];
            int valid = 0;
            for (int i = 0; i < 4; i++)
            {
                float e = ComputeFingerExtension(j, FingerBases[i]);
                if (e >= 0f) vals[valid++] = e;
            }
            if (valid < 3) return -1f;
            // Insertion sort ascending, return 2nd smallest (matches hand-interaction.js graspExtension)
            for (int i = 1; i < valid; i++)
            {
                float key = vals[i];
                int k = i - 1;
                while (k >= 0 && vals[k] > key) { vals[k + 1] = vals[k]; k--; }
                vals[k + 1] = key;
            }
            return vals[1];
        }

        public static float ComputeFingerBendRad(Float3[] j, int baseIdx)
        {
            Float3 d0 = (j[baseIdx + 1] - j[baseIdx]).Normalized();
            Float3 d1 = (j[baseIdx + 2] - j[baseIdx + 1]).Normalized();
            Float3 d2 = (j[baseIdx + 3] - j[baseIdx + 2]).Normalized();
            float pip = MathF.Acos(MathUtil.Clamp(Float3.Dot(d0, d1), -1f, 1f));
            float dip = MathF.Acos(MathUtil.Clamp(Float3.Dot(d1, d2), -1f, 1f));
            return pip + dip;
        }

        public HandGestureResult Update(
            in HandFrame21 left,
            in HandFrame21 right,
            Float3 viewerPos,
            Float3 viewerForward,
            Float3 viewerRight,
            double nowSec,
            float dt,
            bool externalUiOrPropClaimed = false,
            bool inStandby = false,
            bool allowActorSwap = true,
            bool allowTwoHandDuringUiHover = false)
        {
            var res = new HandGestureResult();

            // 0. Right-hand pinch + fallback ray
            if (right.Tracked && right.Joints != null && right.Joints.Length >= 21)
            {
                float spread = Dist(right.Joints[4], right.Joints[8]);
                float midGap = Dist(right.Joints[4], right.Joints[12]);
                if (spread > 0.038f && midGap > 0.031f) _rightPinchNeutral = true;
                bool down = _rightPinchNeutral && spread < 0.024f && midGap > 0.024f;
                if (!down && spread < 0.038f && _prevRightPinch) down = true;
                res.RightPinchDown = down;
                res.RightPinchPressed = down && !_prevRightPinch;
                res.RightPinchReleased = !down && _prevRightPinch;
                if (res.RightPinchReleased) _rightPinchNeutral = false;
                _prevRightPinch = down;

                Float3 pinchMid = (right.Joints[4] + right.Joints[8]) * 0.5f;
                Float3 aimDir = (pinchMid - viewerPos).Normalized();
                res.RightRayOrigin = viewerPos + aimDir * 0.12f;
                res.RightRayDir = aimDir;
            }
            else
            {
                _prevRightPinch = false;
            }

            if (externalUiOrPropClaimed && !allowTwoHandDuringUiHover)
            {
                res.OwnerPriority = 1;
                return res;
            }

            bool bothTracked = left.Tracked && right.Tracked &&
                               left.Joints != null && right.Joints != null &&
                               left.Joints.Length >= 21 && right.Joints.Length >= 21;

            // --- Priority 4A: Two-Hand X-Ray Lens Aperture ---
            // Real PICO optical hand tracking tolerance:
            // - Check both tip-to-tip and tip-to-distal bridges so slight fingertip overlap/curl stays locked.
            // - Entry bridge <= 0.115m, hold hysteresis <= 0.145m, 300ms tracking grace, 550ms post-lockout.
            // - Geometric aperture convergence guard prevents false triggers from flat upright palms (Reality Rip)
            //   or palm-up tray poses (Joined Palms).
            if (bothTracked && !inStandby)
            {
                float thumbBridge = ComputeBridgeDist(left.Joints[4], left.Joints[3], right.Joints[4], right.Joints[3]);
                float indexBridge = ComputeBridgeDist(left.Joints[8], left.Joints[7], right.Joints[8], right.Joints[7]);
                float maxBridge = _lensActive ? 0.145f : 0.115f;

                if (thumbBridge <= maxBridge && indexBridge <= maxBridge)
                {
                    Float3 bottom = (left.Joints[4] + right.Joints[4]) * 0.5f;
                    Float3 top = (left.Joints[8] + right.Joints[8]) * 0.5f;
                    float dV = Dist(top, bottom);
                    float dH = Dist(right.Joints[5], left.Joints[5]);

                    // Guard against upright parallel prayer palms (Reality Rip prime) where knuckles are no wider than tips
                    float bridgeMaxNow = MathF.Max(thumbBridge, indexBridge);
                    bool apertureConverges = _lensActive || bridgeMaxNow <= 0.055f || dH >= bridgeMaxNow + 0.022f;

                    Float3 palmDiff = right.PalmCenter - left.PalmCenter;
                    float palmSep = palmDiff.Length;
                    Float3 toRight = palmSep > 1e-4f ? palmDiff * (1f / palmSep) : viewerRight;
                    bool flatRipPrime = !_lensActive
                        && palmSep < 0.13f
                        && Float3.Dot(left.PalmNormal, toRight) >= 0.55f
                        && Float3.Dot(right.PalmNormal, new Float3(-toRight.X, -toRight.Y, -toRight.Z)) >= 0.55f
                        && left.PalmForward.Y >= 0.55f && right.PalmForward.Y >= 0.55f
                        && ComputeGraspExtension(left.Joints) >= 0.80f
                        && ComputeGraspExtension(right.Joints) >= 0.80f;

                    if (apertureConverges && !flatRipPrime &&
                        dV >= 0.035f && dV <= 0.36f && dH >= 0.042f && dH <= 0.42f)
                    {
                        Float3 center = (top + bottom + left.Joints[5] + right.Joints[5]) * 0.25f;
                        float radius = MathUtil.Clamp(0.5f * (0.55f * dV + 0.45f * dH), 0.045f, 0.185f);
                        Float3 rawN = Float3.Cross((right.Joints[5] - left.Joints[5]).Normalized(), (top - bottom).Normalized());
                        Float3 fallbackN = (viewerPos - center).Normalized();
                        Float3 n = rawN.Length > 1e-4f ? rawN.Normalized() : fallbackN;
                        if (Float3.Dot(n, fallbackN) < 0f) n = new Float3(-n.X, -n.Y, -n.Z);

                        if (!_lensActive)
                        {
                            _smoothLensCenter = center;
                            _smoothLensNormal = n;
                            _smoothLensRadius = radius;
                        }
                        else
                        {
                            _smoothLensCenter = Lerp(_smoothLensCenter, center, 0.42f);
                            _smoothLensNormal = Lerp(_smoothLensNormal, n, 0.45f).Normalized();
                            _smoothLensRadius += (radius - _smoothLensRadius) * 0.38f;
                        }

                        _lensActive = true;
                        _lensGraceUntilSec = nowSec + 0.30;
                        _postLensLockoutUntilSec = nowSec + 0.55;
                    }
                }
            }
            if (_lensActive)
            {
                if (nowSec > _lensGraceUntilSec)
                {
                    _lensActive = false;
                }
                else
                {
                    res.TwoHandLensActive = true;
                    res.LensCenter = _smoothLensCenter;
                    res.LensNormal = _smoothLensNormal;
                    res.LensRadius = _smoothLensRadius;
                    res.OwnerPriority = 4;
                    return res;
                }
            }

            // --- Priority 4B: Two-Hand Joined-Palms Miniature (240ms dwell, 320ms grace, cupped-palm hysteresis) ---
            if (bothTracked && !inStandby)
            {
                float lExt = ComputeGraspExtension(left.Joints);
                float rExt = ComputeGraspExtension(right.Joints);
                float pinkyGap = ComputePinkyEdgeGap(left.Joints, right.Joints);
                float centerDist = Dist(left.PalmCenter, right.PalmCenter);

                float minExt = _palmsActive ? 0.56f : 0.64f;
                float minUpDot = _palmsActive ? 0.30f : 0.42f;
                float maxPinkyGap = _palmsActive ? 0.105f : 0.075f;
                float maxCenterDist = _palmsActive ? 0.27f : 0.23f;

                bool pose = lExt >= minExt && rExt >= minExt
                            && left.PalmNormal.Y >= minUpDot && right.PalmNormal.Y >= minUpDot
                            && pinkyGap <= maxPinkyGap && centerDist < maxCenterDist
                            && left.PalmCenter.Y > viewerPos.Y - 0.72f
                            && right.PalmCenter.Y > viewerPos.Y - 0.72f
                            && MathF.Abs(left.PalmCenter.Y - right.PalmCenter.Y) <= 0.14f;
                if (pose)
                {
                    _palmsDwellSec += dt;
                    _palmsGraceUntilSec = nowSec + 0.32;
                    if (_palmsDwellSec >= 0.24) _palmsActive = true;
                }
                else if (nowSec > _palmsGraceUntilSec)
                {
                    _palmsDwellSec = 0;
                    _palmsActive = false;
                }

                if (_palmsActive)
                {
                    Float3 mid = (left.PalmCenter + right.PalmCenter) * 0.5f;
                    Float3 norm = (left.PalmNormal + right.PalmNormal).Normalized();
                    res.JoinedPalmsActive = true;
                    res.PalmAnchorPos = mid + norm * 0.026f;
                    res.PalmAnchorNormal = norm;
                    res.OwnerPriority = 4;
                    return res;
                }
            }
            else if (nowSec > _palmsGraceUntilSec)
            {
                _palmsActive = false;
                _palmsDwellSec = 0;
            }

            if (externalUiOrPropClaimed)
            {
                res.OwnerPriority = 1;
                return res;
            }

            // --- Priority 4C: Two-Hand Reality Rip (MR <-> VR) ---
            if (nowSec < _ripBurstUntilSec)
            {
                res.RipPhase = 3;
                res.RipProgress = 1f;
                res.RipMidPos = (_ripPrimeLeft + _ripPrimeRight) * 0.5f;
                res.RipSpan = _ripPrimeRight - _ripPrimeLeft;
            }
            else if (bothTracked && !inStandby && nowSec >= _ripCooldownUntilSec && nowSec >= _postLensLockoutUntilSec)
            {
                EvaluateRealityRip(left, right, viewerPos, viewerForward, viewerRight, nowSec, dt, ref res);
                if (res.RipPhase >= 2 || res.RipTriggered)
                {
                    res.OwnerPriority = 4;
                    return res;
                }
            }
            else
            {
                _ripPhase = 0;
                _ripDwellSec = 0;
            }

            // --- Priority 5A: Ambidextrous Finger Snap (Quick vs Charged) ---
            if (nowSec >= _postLensLockoutUntilSec)
            {
                SnapEvaluationResult snapRes = _snapEvaluator.Update(left, right, viewerPos, viewerForward, nowSec, inStandby);
                res.SnapPhase = snapRes.Phase;
                res.SnapChargeProgress = snapRes.ChargeProgress;
                res.SnapWorldPos = snapRes.WorldPos;
                res.QuickSnapTriggered = snapRes.Triggered == SnapTriggerKind.Quick;
                res.ChargedSnapTriggered = snapRes.Triggered == SnapTriggerKind.Charged;
                if (snapRes.Phase > 0 || snapRes.Holding || res.QuickSnapTriggered || res.ChargedSnapTriggered)
                {
                    res.OwnerPriority = 5;
                    return res;
                }
            }

            // --- Priority 5B: Horizontal Open-Hand Slap Swipe (x-swap-cast) ---
            if (!inStandby && nowSec >= _postLensLockoutUntilSec)
            {
                int rDir = 0, lDir = 0;
                Float3 rPos = default, lPos = default;
                bool rightSwiped = !_tkLocked && _slapDetector.EvaluateHand(
                    right, viewerPos, viewerRight, nowSec, allowActorSwap, out rDir, out rPos);
                bool leftSwiped = !rightSwiped && _slapDetector.EvaluateHand(
                    left, viewerPos, viewerRight, nowSec, allowActorSwap, out lDir, out lPos);
                if (rightSwiped || leftSwiped)
                {
                    res.SlapSwipeTriggered = true;
                    res.SlapSwipeDirection = rightSwiped ? rDir : lDir;
                    res.SlapSwipePos = rightSwiped ? rPos : lPos;
                    res.OwnerPriority = 5;
                    return res;
                }
            }

            // --- Priority 5C: Left Palm Menu Button (open palm facing viewer + right index poke <= 0.034m) ---
            if (left.Tracked && left.Joints != null && left.Joints.Length >= 21 && !inStandby)
            {
                EvaluateLeftPalmMenu(left, right, viewerPos, viewerForward, nowSec, ref res);
            }

            // --- Priority 5D: Wave Ripple (speed 2.0..9.0 m/s, cooldown 450ms, suppressed 500ms after slap swipe) ---
            if (!inStandby && nowSec >= _waveCooldownUntilSec)
            {
                float lSpd = left.Tracked && !_slapDetector.IsWaveSuppressed(false, nowSec) ? left.PalmVelocity.Length : 0f;
                float rSpd = right.Tracked && !_slapDetector.IsWaveSuppressed(true, nowSec) ? right.PalmVelocity.Length : 0f;
                bool lWave = lSpd > 2.0f && lSpd < 9.0f;
                bool rWave = rSpd > 2.0f && rSpd < 9.0f;
                if (lWave || rWave)
                {
                    _waveCooldownUntilSec = nowSec + 0.45;
                    res.WaveRippleTriggered = true;
                    res.WaveRipplePos = rWave ? right.PalmCenter : left.PalmCenter;
                    res.OwnerPriority = 5;
                }
            }

            // --- Priority 6: Right-Hand Cupped-Claw Telekinesis (200ms dwell) ---
            if (!inStandby && right.Tracked && right.Joints != null && right.Joints.Length >= 21 && nowSec >= _postLensLockoutUntilSec)
            {
                EvaluateTelekinesis(right, viewerPos, viewerForward, nowSec, dt, ref res);
                if (res.TelekinesisLocked) res.OwnerPriority = 6;
            }
            else
            {
                _tkLocked = false;
                _tkDwellSec = 0;
                _tkHasPrev = false;
            }

            return res;
        }

        private void EvaluateRealityRip(in HandFrame21 left, in HandFrame21 right, Float3 viewerPos,
            Float3 viewerForward, Float3 viewerRight, double nowSec, float dt, ref HandGestureResult res)
        {
            Float3 diff = right.PalmCenter - left.PalmCenter;
            float sep = diff.Length;
            float signedSep = Float3.Dot(diff, viewerRight);
            Float3 mid = (left.PalmCenter + right.PalmCenter) * 0.5f;

            if (_ripPhase == 0)
            {
                float lExt = ComputeGraspExtension(left.Joints);
                float rExt = ComputeGraspExtension(right.Joints);
                bool uprightOpen = lExt >= 0.62f && rExt >= 0.62f
                                   && left.PalmForward.Y >= 0.30f && right.PalmForward.Y >= 0.30f
                                   && MathF.Abs(left.PalmNormal.Y) <= 0.65f && MathF.Abs(right.PalmNormal.Y) <= 0.65f;
                Float3 toRight = sep > 1e-4f ? diff * (1f / sep) : viewerRight;
                bool facingEachOther = Float3.Dot(left.PalmNormal, toRight) >= 0.25f
                                       && Float3.Dot(right.PalmNormal, new Float3(-toRight.X, -toRight.Y, -toRight.Z)) >= 0.25f;
                float midDist = Dist(mid, viewerPos);
                bool inZone = midDist >= 0.18f && midDist <= 0.85f
                              && Float3.Dot((mid - viewerPos).Normalized(), viewerForward) >= 0.42f
                              && sep > 0.03f && sep <= 0.18f && signedSep >= -0.02f
                              && MathF.Abs(right.PalmCenter.Y - left.PalmCenter.Y) <= 0.14f;

                if (uprightOpen && facingEachOther && inZone)
                {
                    _ripDwellSec += dt;
                    if (_ripDwellSec >= 0.13)
                    {
                        _ripPhase = 1;
                        _ripPullStartSec = nowSec;
                        _ripPrimeSep = signedSep;
                        _ripPrimeY = mid.Y;
                        _ripPrimeLeft = left.PalmCenter;
                        _ripPrimeRight = right.PalmCenter;
                    }
                }
                else
                {
                    _ripDwellSec = 0;
                }
            }
            else
            {
                if (nowSec - _ripPullStartSec > 0.90 || MathF.Abs(mid.Y - _ripPrimeY) > 0.28f || signedSep < _ripPrimeSep - 0.06f)
                {
                    _ripPhase = 0;
                    _ripDwellSec = 0;
                    return;
                }
                float gain = signedSep - _ripPrimeSep;
                if (gain > 0.045f) _ripPhase = 2;

                float leftOut = -Float3.Dot(left.PalmCenter - _ripPrimeLeft, viewerRight);
                float rightOut = Float3.Dot(right.PalmCenter - _ripPrimeRight, viewerRight);
                res.RipPhase = _ripPhase;
                res.RipProgress = MathUtil.Clamp(gain / 0.24f, 0f, 1f);
                res.RipMidPos = mid;
                res.RipSpan = diff;

                if (signedSep >= 0.44f && gain >= 0.24f && leftOut >= 0.075f && rightOut >= 0.075f)
                {
                    res.RipTriggered = true;
                    res.RipPhase = 3;
                    res.RipProgress = 1f;
                    _ripPhase = 0;
                    _ripDwellSec = 0;
                    _ripCooldownUntilSec = nowSec + 1.40;
                    _ripBurstUntilSec = nowSec + 0.42;
                }
            }
        }

        private void EvaluateLeftPalmMenu(in HandFrame21 left, in HandFrame21 right, Float3 viewerPos,
            Float3 viewerForward, double nowSec, ref HandGestureResult res)
        {
            float ext = ComputeGraspExtension(left.Joints);
            if (ext < 0.72f || left.PalmForward.Y < 0.40f || MathF.Abs(left.PalmNormal.Y) > 0.64f)
            {
                _palmPokeLatched = false;
                return;
            }
            Float3 toViewer = viewerPos - left.PalmCenter;
            float dist = toViewer.Length;
            if (dist < 0.16f || dist > 0.75f) return;
            Float3 toViewerDir = toViewer * (1f / dist);
            if (Float3.Dot(left.PalmNormal, toViewerDir) < 0.60f) return;
            if (Float3.Dot(new Float3(-toViewerDir.X, -toViewerDir.Y, -toViewerDir.Z), viewerForward) < 0.50f) return;

            Float3 btnPos = left.PalmCenter + left.PalmNormal * 0.024f;
            res.PalmMenuVisible = true;
            res.PalmMenuPos = btnPos;
            res.PalmMenuNormal = left.PalmNormal;

            if (right.Tracked && right.Joints != null && right.Joints.Length >= 21)
            {
                float d = Dist(right.Joints[8], btnPos);
                res.PalmMenuProximity = MathUtil.Clamp((0.115f - d) / (0.115f - 0.034f), 0f, 1f);
                if (d <= 0.034f && !_palmPokeLatched && nowSec >= _palmMenuCooldownUntilSec)
                {
                    _palmPokeLatched = true;
                    _palmMenuCooldownUntilSec = nowSec + 0.45;
                    res.PalmMenuTriggered = true;
                }
                else if (d > 0.052f)
                {
                    _palmPokeLatched = false;
                }
            }
        }

        private void EvaluateTelekinesis(in HandFrame21 right, Float3 viewerPos, Float3 viewerForward,
            double nowSec, float dt, ref HandGestureResult res)
        {
            Float3 delta = right.PalmCenter - viewerPos;
            float dist = delta.Length;
            bool inZone = dist >= (_tkLocked ? 0.14f : 0.18f) && dist <= (_tkLocked ? 0.98f : 0.85f)
                          && Float3.Dot(delta.Normalized(), viewerForward) >= (_tkLocked ? 0.25f : 0.42f)
                          && right.PalmCenter.Y >= viewerPos.Y - 0.56f;
            bool palmUp = right.PalmNormal.Y >= (_tkLocked ? -0.15f : -0.05f);

            float palmLen = Dist(right.Joints[9], right.Joints[0]);
            float thumbMin = MathF.Max(_tkLocked ? 0.020f : 0.026f, (_tkLocked ? 0.24f : 0.30f) * palmLen);
            bool thumbAbducted = Dist(right.Joints[4], right.Joints[8]) >= thumbMin
                                 && Dist(right.Joints[4], right.Joints[12]) >= thumbMin;

            float ext = ComputeGraspExtension(right.Joints);
            int bentCount = 0;
            float bendSum = 0f;
            for (int i = 0; i < 4; i++)
            {
                float b = ComputeFingerBendRad(right.Joints, FingerBases[i]);
                bendSum += b;
                if (b >= 0.30f) bentCount++;
            }
            float avgBend = bendSum * 0.25f;
            bool claw = inZone && palmUp && thumbAbducted
                        && ext >= 0.46f && ext <= 0.97f
                        && avgBend >= (_tkLocked ? 0.34f : 0.42f) && avgBend <= 2.45f
                        && bentCount >= 3;

            if (claw)
            {
                _tkGraceUntilSec = nowSec + 0.18;
                if (!_tkLocked)
                {
                    if (right.PalmVelocity.Length <= 0.45f)
                    {
                        _tkDwellSec += dt;
                        if (_tkDwellSec >= 0.20)
                        {
                            _tkLocked = true;
                            _tkHasPrev = false;
                        }
                    }
                    else
                    {
                        _tkDwellSec = 0;
                    }
                }
            }
            else if (nowSec > _tkGraceUntilSec)
            {
                _tkLocked = false;
                _tkDwellSec = 0;
                _tkHasPrev = false;
            }

            if (_tkLocked)
            {
                res.TelekinesisLocked = true;
                res.TelekinesisPalmPos = right.PalmCenter;
                if (_tkHasPrev && dt > 1e-4f)
                {
                    Float3 move = right.PalmCenter - _tkPrevPalm;
                    float jump = move.Length;
                    if (jump < 0.10f)
                    {
                        float speed = jump / dt;
                        if (speed > 0.015f)
                        {
                            float gain = MathUtil.Clamp(1.25f + dist * 0.65f, 1.5f, 3.2f);
                            res.TelekinesisDeltaXZ = new Float3(move.X * gain, 0f, move.Z * gain);
                        }
                        // Incremental horizontal yaw delta from palmForward rotation
                        float prevAng = MathF.Atan2(_tkPrevForward.X, _tkPrevForward.Z);
                        float currAng = MathF.Atan2(right.PalmForward.X, right.PalmForward.Z);
                        float dYaw = currAng - prevAng;
                        while (dYaw > MathF.PI) dYaw -= MathF.PI * 2f;
                        while (dYaw < -MathF.PI) dYaw += MathF.PI * 2f;
                        if (MathF.Abs(dYaw) < 0.30f && MathF.Abs(dYaw / dt) > 0.045f)
                        {
                            res.TelekinesisDeltaYawRad = dYaw * 1.65f;
                        }
                    }
                }
                _tkPrevPalm = right.PalmCenter;
                _tkPrevForward = right.PalmForward;
                _tkHasPrev = true;
            }
        }

        private static float ComputeBridgeDist(Float3 leftTip, Float3 leftDistal, Float3 rightTip, Float3 rightDistal)
        {
            float dTip = Dist(leftTip, rightTip);
            float dCrossA = Dist(leftTip, rightDistal) + 0.012f;
            float dCrossB = Dist(leftDistal, rightTip) + 0.012f;
            float dDistal = Dist(leftDistal, rightDistal) + 0.018f;
            return MathF.Min(MathF.Min(dTip, dCrossA), MathF.Min(dCrossB, dDistal));
        }

        private static float ComputePinkyEdgeGap(Float3[] leftJoints, Float3[] rightJoints)
        {
            float minGap = Dist(leftJoints[17], rightJoints[17]);
            for (int i = 18; i <= 20; i++)
            {
                float d = Dist(leftJoints[i], rightJoints[i]);
                if (d < minGap) minGap = d;
            }
            return minGap;
        }

        private static float Dist(Float3 a, Float3 b) => (a - b).Length;

        private static Float3 Lerp(Float3 a, Float3 b, float t) =>
            new Float3(a.X + (b.X - a.X) * t, a.Y + (b.Y - a.Y) * t, a.Z + (b.Z - a.Z) * t);
    }
}

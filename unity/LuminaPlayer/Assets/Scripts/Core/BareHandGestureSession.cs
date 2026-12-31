namespace Lumina.Core
{
    public struct ActorPoseSnapshot
    {
        public Float3 Position;
        public Float4 Rotation; // quaternion (x, y, z, w)
        public float TargetHeightMeters;

        public ActorPoseSnapshot(Float3 position, Float4 rotation, float targetHeightMeters)
        {
            Position = position;
            Rotation = rotation;
            TargetHeightMeters = targetHeightMeters;
        }
    }

    public struct BareHandGestureActions
    {
        public HandGestureResult FilteredGestures;

        public bool TriggerWaveRipple;
        public Float3 WaveRipplePos;

        public bool TriggerActorSwap;
        public Float3 SwapSwipePos;

        public bool ApplyTwoHandLens;
        public int LensModeToApply;
        public Float3 LensCenter;
        public Float3 LensNormal;
        public float LensRadius;

        public bool RestoreLensMode;
        public int RestoredLensMode;

        public bool ApplyJoinedPalms;
        public float PalmTargetHeightMeters;
        public Float3 PalmAnchorPos;

        public bool RestoreActorPose;
        public ActorPoseSnapshot RestoredActorPose;

        public bool ApplyTelekinesis;
        public Float3 TelekinesisDeltaXZ;
        public float TelekinesisDeltaYawRad;
    }

    /// <summary>
    /// Tracks stateful bare-hand gesture overrides (Two-Hand X-Ray Lens, Joined-Palms Miniature)
    /// and enforces ShowInteractionsConfig permissions so exiting a gesture or switching shows
    /// always restores lens mode and dancer pose cleanly without cross-show state leakage.
    /// </summary>
    public sealed class BareHandGestureSession
    {
        public const float JoinedPalmsTargetHeightMeters = 0.15f;

        private bool _twoHandLensActive;
        private bool _joinedPalmsActive;
        private bool _hasSavedActorPose;
        private ActorPoseSnapshot _savedActorPose;

        public bool TwoHandLensActive => _twoHandLensActive;
        public bool JoinedPalmsActive => _joinedPalmsActive;
        public bool HasSavedActorPose => _hasSavedActorPose;

        public BareHandGestureActions Evaluate(
            in HandGestureResult raw,
            ShowInteractionsConfig config,
            bool inStandby,
            int controllerXrayMode,
            in ActorPoseSnapshot currentActorPose)
        {
            bool allowXray = config == null || config.AllowXrayLens;
            bool allowPalm = config == null || config.AllowPalmMode;
            bool allowWave = config == null || config.AllowWaveRipple;
            bool allowTelekinesis = config == null || config.AllowTelekinesis;
            bool allowSwap = config == null || config.AllowActorSwap;

            HandGestureResult filtered = raw;
            if (!allowWave || inStandby)
            {
                filtered.WaveRippleTriggered = false;
            }
            if (!allowSwap || inStandby)
            {
                filtered.SlapSwipeTriggered = false;
            }
            if (!allowXray || inStandby)
            {
                filtered.TwoHandLensActive = false;
            }
            if (!allowPalm || inStandby)
            {
                filtered.JoinedPalmsActive = false;
            }
            if (!allowTelekinesis || inStandby)
            {
                filtered.TelekinesisLocked = false;
                filtered.TelekinesisDeltaXZ = default;
                filtered.TelekinesisDeltaYawRad = 0f;
            }

            var actions = new BareHandGestureActions
            {
                FilteredGestures = filtered
            };

            if (filtered.WaveRippleTriggered)
            {
                actions.TriggerWaveRipple = true;
                actions.WaveRipplePos = filtered.WaveRipplePos;
            }
            if (filtered.SlapSwipeTriggered)
            {
                actions.TriggerActorSwap = true;
                actions.SwapSwipePos = filtered.SlapSwipePos;
            }

            // Two-Hand X-Ray Lens: apply while active, restore to controllerXrayMode on exit
            if (filtered.TwoHandLensActive)
            {
                _twoHandLensActive = true;
                actions.ApplyTwoHandLens = true;
                actions.LensModeToApply = 1;
                actions.LensCenter = filtered.LensCenter;
                actions.LensNormal = filtered.LensNormal;
                actions.LensRadius = filtered.LensRadius;
            }
            else if (_twoHandLensActive)
            {
                _twoHandLensActive = false;
                actions.RestoreLensMode = true;
                actions.RestoredLensMode = controllerXrayMode;
            }

            // Joined-Palms Miniature: snapshot dancer pose on entry, restore and clear cache on exit
            if (filtered.JoinedPalmsActive)
            {
                if (!_joinedPalmsActive)
                {
                    _joinedPalmsActive = true;
                    _savedActorPose = currentActorPose;
                    _hasSavedActorPose = true;
                }
                actions.ApplyJoinedPalms = true;
                actions.PalmTargetHeightMeters = JoinedPalmsTargetHeightMeters;
                actions.PalmAnchorPos = filtered.PalmAnchorPos;
            }
            else if (_joinedPalmsActive)
            {
                _joinedPalmsActive = false;
                if (_hasSavedActorPose)
                {
                    actions.RestoreActorPose = true;
                    actions.RestoredActorPose = _savedActorPose;
                }
                _hasSavedActorPose = false;
                _savedActorPose = default;
            }

            if (filtered.TelekinesisLocked)
            {
                actions.ApplyTelekinesis = true;
                actions.TelekinesisDeltaXZ = filtered.TelekinesisDeltaXZ;
                actions.TelekinesisDeltaYawRad = filtered.TelekinesisDeltaYawRad;
            }

            return actions;
        }

        public BareHandGestureActions Reset(int controllerXrayMode, bool restoreSavedActorPose)
        {
            var actions = new BareHandGestureActions();

            if (_twoHandLensActive)
            {
                _twoHandLensActive = false;
                actions.RestoreLensMode = true;
                actions.RestoredLensMode = controllerXrayMode;
            }

            if (_joinedPalmsActive)
            {
                _joinedPalmsActive = false;
                if (restoreSavedActorPose && _hasSavedActorPose)
                {
                    actions.RestoreActorPose = true;
                    actions.RestoredActorPose = _savedActorPose;
                }
            }

            _hasSavedActorPose = false;
            _savedActorPose = default;
            return actions;
        }
    }
}

using System;

namespace Lumina.Core
{
    public readonly struct LobbyVerticalLayout
    {
        public readonly float ReferenceEyeY;
        public readonly float CardY;
        public readonly float PaginationY;
        public readonly float UtilityY;
        public readonly float MarqueeY;
        public readonly float LanBadgeY;

        public LobbyVerticalLayout(float referenceEyeY, float cardY, float utilityY, float marqueeY, float lanBadgeY, float paginationY = 1.055f)
        {
            ReferenceEyeY = referenceEyeY;
            CardY = cardY;
            PaginationY = paginationY;
            UtilityY = utilityY;
            MarqueeY = marqueeY;
            LanBadgeY = lanBadgeY;
        }
    }

    /// <summary>
    /// Eye-height adaptive Cinema Lobby vertical layout and accidental-exit protection state machine.
    /// Prevents seated XR users (e.g. eyeY ~0.81m) from aiming directly into the bottom Exit button.
    /// </summary>
    public static class LobbyLayoutMath
    {
        public const float DefaultDesktopEyeY = 1.55f;
        public const float MinXrEyeY = 0.72f;
        public const float MaxXrEyeY = 2.05f;
        public const float DesktopCardY = 1.52f;
        public const float DesktopUtilityY = 0.80f;

        public static LobbyVerticalLayout ComputeAdaptiveHeights(float eyeY, float cardHeight, bool isXr)
        {
            float safeCardH = MathF.Max(0.45f, cardHeight);
            if (!isXr)
            {
                float cardY = DesktopCardY;
                float utilY = DesktopUtilityY;
                float paginationY = 0.5f * ((cardY - safeCardH * 0.5f) + (utilY + 0.088f));
                float marqueeY = cardY + safeCardH * 0.5f + 0.27f;
                float lanBadgeY = utilY - 0.16f;
                return new LobbyVerticalLayout(DefaultDesktopEyeY, cardY, utilY, marqueeY, lanBadgeY, paginationY);
            }

            float clampedEye = MathUtil.Clamp(eyeY, MinXrEyeY, MaxXrEyeY);
            // Place poster gallery center slightly above eye level (+0.03m) so forward gaze hits posters, not the utility bar.
            float xrCardY = clampedEye + 0.03f;
            // Place bottom utility bar clearly below the lower poster rim and at least 0.44m below eye level.
            float belowCards = xrCardY - safeCardH * 0.5f - 0.22f;
            float belowEye = clampedEye - 0.46f;
            float xrUtilY = MathF.Max(0.32f, MathF.Min(belowCards, belowEye));
            float xrPaginationY = MathF.Max(xrUtilY + 0.135f, 0.5f * ((xrCardY - safeCardH * 0.5f) + (xrUtilY + 0.09f)));
            float xrMarqueeY = xrCardY + safeCardH * 0.5f + 0.26f;
            float xrLanBadgeY = MathF.Max(0.18f, xrUtilY - 0.15f);
            return new LobbyVerticalLayout(clampedEye, xrCardY, xrUtilY, xrMarqueeY, xrLanBadgeY, xrPaginationY);
        }
    }

    /// <summary>
    /// Two-step exit confirmation guard: first click arms confirmation ("再次点击确认退出"),
    /// second click within ConfirmWindowSec confirms exit; expires automatically otherwise.
    /// </summary>
    public sealed class ExitConfirmStateMachine
    {
        public const float DefaultConfirmWindowSec = 4.5f;

        public bool IsArmed { get; private set; }
        public float ArmedAtSec { get; private set; } = -999f;
        public float ConfirmWindowSec { get; }

        public ExitConfirmStateMachine(float confirmWindowSec = DefaultConfirmWindowSec)
        {
            ConfirmWindowSec = MathF.Max(0.5f, confirmWindowSec);
        }

        public bool Update(float nowSec)
        {
            if (IsArmed && (nowSec - ArmedAtSec) > ConfirmWindowSec)
            {
                IsArmed = false;
                return true; // state changed
            }
            return false;
        }

        /// <summary>
        /// Processes an exit button click. Returns true ONLY when the user clicks a second time
        /// within ConfirmWindowSec to confirm exiting the application.
        /// </summary>
        public bool OnExitClicked(float nowSec)
        {
            if (IsArmed && (nowSec - ArmedAtSec) <= ConfirmWindowSec)
            {
                IsArmed = false;
                ArmedAtSec = -999f;
                return true;
            }
            IsArmed = true;
            ArmedAtSec = nowSec;
            return false;
        }

        public void Cancel()
        {
            IsArmed = false;
            ArmedAtSec = -999f;
        }
    }
}

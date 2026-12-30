using System;

namespace Lumina.Core
{
    public readonly struct WindowSizePx : IEquatable<WindowSizePx>
    {
        public readonly int Width;
        public readonly int Height;

        public WindowSizePx(int width, int height)
        {
            Width = width;
            Height = height;
        }

        public bool Equals(WindowSizePx other) => Width == other.Width && Height == other.Height;
        public override bool Equals(object obj) => obj is WindowSizePx other && Equals(other);
        public override int GetHashCode() => (Width * 397) ^ Height;
        public override string ToString() => $"{Width}x{Height}";
    }

    public readonly struct DesktopFullscreenTransition
    {
        public readonly bool TargetFullscreen;
        public readonly int TargetWidth;
        public readonly int TargetHeight;
        public readonly int SavedWindowWidth;
        public readonly int SavedWindowHeight;

        public DesktopFullscreenTransition(
            bool targetFullscreen,
            int targetWidth,
            int targetHeight,
            int savedWindowWidth,
            int savedWindowHeight)
        {
            TargetFullscreen = targetFullscreen;
            TargetWidth = targetWidth;
            TargetHeight = targetHeight;
            SavedWindowWidth = savedWindowWidth;
            SavedWindowHeight = savedWindowHeight;
        }
    }

    /// <summary>
    /// Pure C# PC standalone window sizing & fullscreen toggle policy:
    /// - Strictly honors explicit CLI flags (-screen-width / -screen-height / -screen-fullscreen) so E2E harnesses are untouched.
    /// - Defaults to a comfortable large 16:9 preview window (~82-84% of main display, capped inside work area margins,
    ///   e.g. 1600x900 on 1920x1080) with resize & maximize enabled.
    /// - Cleanly remembers & restores windowed dimensions when toggling FullScreenWindow <-> Windowed via Alt+Enter / F11.
    /// </summary>
    public static class DesktopWindowPolicy
    {
        public const int FallbackWidth = 1600;
        public const int FallbackHeight = 900;
        public const int MinWidth = 960;
        public const int MinHeight = 540;
        public const int MaxDefaultWidth = 2560;
        public const int MaxDefaultHeight = 1440;
        private const int HorizontalMarginPx = 64;
        private const int VerticalMarginPx = 110; // Title bar + taskbar clearance

        public static bool HasExplicitScreenArgs(string[] args)
        {
            if (args == null || args.Length == 0) return false;
            for (int i = 0; i < args.Length; i++)
            {
                string a = args[i];
                if (string.IsNullOrWhiteSpace(a)) continue;
                if (string.Equals(a, "-screen-width", StringComparison.OrdinalIgnoreCase) ||
                    string.Equals(a, "--screen-width", StringComparison.OrdinalIgnoreCase) ||
                    string.Equals(a, "-screen-height", StringComparison.OrdinalIgnoreCase) ||
                    string.Equals(a, "--screen-height", StringComparison.OrdinalIgnoreCase) ||
                    string.Equals(a, "-screen-fullscreen", StringComparison.OrdinalIgnoreCase) ||
                    string.Equals(a, "--screen-fullscreen", StringComparison.OrdinalIgnoreCase))
                {
                    return true;
                }
            }
            return false;
        }

        public static WindowSizePx ComputeDefaultWindowSize(int displayWidth, int displayHeight)
        {
            if (displayWidth < 640 || displayHeight < 480)
                return new WindowSizePx(FallbackWidth, FallbackHeight);

            int workW = Math.Max(MinWidth, displayWidth - HorizontalMarginPx);
            int workH = Math.Max(MinHeight, displayHeight - VerticalMarginPx);

            // Standard 1080p desktop: land cleanly on 1600x900 (~83.3% width, comfortably within work area)
            if (displayWidth >= 1900 && displayWidth <= 2048 && displayHeight >= 1040 && displayHeight <= 1200)
            {
                return new WindowSizePx(1600, 900);
            }

            // General display: ~82% of main display, preserving 16:9 within work-area bounds and max cap
            int maxW = Math.Min(workW, MaxDefaultWidth);
            int maxH = Math.Min(workH, MaxDefaultHeight);

            int w = RoundEven((int)Math.Round(displayWidth * 0.82));
            w = Math.Max(MinWidth, Math.Min(w, maxW));
            int h = RoundEven((int)Math.Round(w * 9.0 / 16.0));

            if (h > maxH)
            {
                h = RoundEven(maxH);
                w = RoundEven((int)Math.Round(h * 16.0 / 9.0));
                if (w > maxW) w = RoundEven(maxW);
            }

            // Never exceed actual display bounds on very small screens
            if (w > displayWidth) w = RoundEven(displayWidth);
            if (h > displayHeight) h = RoundEven(displayHeight);
            return new WindowSizePx(Math.Max(640, w), Math.Max(360, h));
        }

        public static DesktopFullscreenTransition ComputeToggleFullscreen(
            bool currentlyFullscreen,
            int currentWidth,
            int currentHeight,
            int savedWindowWidth,
            int savedWindowHeight,
            int displayWidth,
            int displayHeight)
        {
            int safeDisplayW = displayWidth >= 640 ? displayWidth : FallbackWidth;
            int safeDisplayH = displayHeight >= 480 ? displayHeight : FallbackHeight;

            if (!currentlyFullscreen)
            {
                int rememberedW = currentWidth >= 640 ? currentWidth : (savedWindowWidth >= 640 ? savedWindowWidth : FallbackWidth);
                int rememberedH = currentHeight >= 360 ? currentHeight : (savedWindowHeight >= 360 ? savedWindowHeight : FallbackHeight);
                return new DesktopFullscreenTransition(
                    targetFullscreen: true,
                    targetWidth: safeDisplayW,
                    targetHeight: safeDisplayH,
                    savedWindowWidth: rememberedW,
                    savedWindowHeight: rememberedH);
            }

            WindowSizePx fallback = ComputeDefaultWindowSize(safeDisplayW, safeDisplayH);
            int restoreW = savedWindowWidth >= 640 && savedWindowWidth < safeDisplayW ? savedWindowWidth : fallback.Width;
            int restoreH = savedWindowHeight >= 360 && savedWindowHeight < safeDisplayH ? savedWindowHeight : fallback.Height;
            return new DesktopFullscreenTransition(
                targetFullscreen: false,
                targetWidth: restoreW,
                targetHeight: restoreH,
                savedWindowWidth: restoreW,
                savedWindowHeight: restoreH);
        }

        private static int RoundEven(int value) => value - (value & 1);
    }
}

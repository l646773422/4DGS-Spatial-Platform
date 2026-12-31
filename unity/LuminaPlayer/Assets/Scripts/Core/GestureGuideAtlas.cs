using System;
using System.Collections.Generic;

namespace Lumina.Core
{
    public readonly struct GestureGuideCardSpec
    {
        public readonly int Row;
        public readonly string Key;
        public readonly string Label;
        public readonly string Subtitle;
        public readonly bool StandbyReady;
        public readonly bool Enabled;
        public readonly float PhaseOffset;

        public GestureGuideCardSpec(
            int row,
            string key,
            string label,
            string subtitle,
            bool standbyReady,
            bool enabled,
            float phaseOffset)
        {
            Row = row;
            Key = key;
            Label = label;
            Subtitle = subtitle;
            StandbyReady = standbyReady;
            Enabled = enabled;
            PhaseOffset = phaseOffset;
        }
    }

    public readonly struct AtlasUvRect
    {
        public readonly float X;
        public readonly float Y;
        public readonly float Width;
        public readonly float Height;

        public AtlasUvRect(float x, float y, float width, float height)
        {
            X = x;
            Y = y;
            Width = width;
            Height = height;
        }
    }

    /// <summary>
    /// Parity port of ar/xr/premiere/dock-guide.js + ar/xr/premiere/gesture-sprites.png (3200x1280):
    /// 8 gesture animation rows x 20 frames @ 14 FPS with 0.006 inward UV inset to prevent bilinear bleed.
    /// </summary>
    public static class GestureGuideAtlas
    {
        public const string BundleRelPath = "ar/xr/premiere/gesture-sprites.png";
        public const int RowCount = 8;
        public const int FrameCount = 20;
        public const float PlayFps = 14f;
        public const float UvInset = 0.006f;

        private static readonly (int Row, string Key, string Label, string Subtitle, bool StandbyReady)[] AllDefinitions =
        {
            (0, "snap",   "响指",     "快打音浪 · 蓄力启幕/候场", true),
            (1, "swap",   "横扫换装", "掌心快扫 · 双演员扫描切换", false),
            (2, "move",   "半拳移转", "右手半拳 · 隔空移动旋转", false),
            (3, "lens",   "透视镜",   "双指成环 / X键 · 高斯透视", false),
            (4, "palm",   "掌上舞者", "双掌合捧 / 左握 · 掌心观赏", false),
            (5, "wave",   "挥手音浪", "挥手 / 点击地面 · 涟漪波纹", false),
            (6, "grab",   "抓取道具", "捏合 / 左右扳机 · 抓取抛掷", false),
            (7, "ignite", "点亮星核", "注视星核 / 画册并捏合确认", false)
        };

        // Dock bottom strip display order aligned with ar/xr/premiere/dock-guide.js buildInteractionItems()
        private static readonly int[] DockStripOrderIndices = { 0, 7, 1, 2, 3, 4, 5, 6 };

        public static List<GestureGuideCardSpec> BuildDockStripItems(
            ShowInteractionsConfig config,
            bool canSwapActor,
            bool inStandby)
        {
            var list = new List<GestureGuideCardSpec>(RowCount);
            for (int oi = 0; oi < DockStripOrderIndices.Length; oi++)
            {
                var def = AllDefinitions[DockStripOrderIndices[oi]];
                if (!IsGestureAllowed(def.Key, config, canSwapActor)) continue;
                bool activeNow = !inStandby || def.StandbyReady;
                float phase = (list.Count * 0.17f) % 1f;
                list.Add(new GestureGuideCardSpec(
                    def.Row,
                    def.Key,
                    def.Label,
                    def.Subtitle,
                    def.StandbyReady,
                    activeNow,
                    phase));
            }
            return list;
        }

        public static List<GestureGuideCardSpec> BuildAllEightCards(
            ShowInteractionsConfig config,
            bool canSwapActor,
            bool inStandby)
        {
            var list = new List<GestureGuideCardSpec>(RowCount);
            for (int i = 0; i < AllDefinitions.Length; i++)
            {
                var def = AllDefinitions[i];
                bool allowed = IsGestureAllowed(def.Key, config, canSwapActor);
                bool activeNow = allowed && (!inStandby || def.StandbyReady);
                float phase = (i * 0.17f) % 1f;
                list.Add(new GestureGuideCardSpec(
                    def.Row,
                    def.Key,
                    def.Label,
                    def.Subtitle,
                    def.StandbyReady,
                    activeNow,
                    phase));
            }
            return list;
        }

        public static bool IsGestureAllowed(string key, ShowInteractionsConfig config, bool canSwapActor)
        {
            bool allowSnap = config == null || config.AllowSnap;
            bool allowSwap = (config == null || config.AllowActorSwap) && canSwapActor;
            bool allowMove = config == null || config.AllowTelekinesis;
            bool allowLens = config == null || config.AllowXrayLens;
            bool allowPalm = config == null || config.AllowPalmMode;
            bool allowWave = config == null || config.AllowWaveRipple;
            bool allowGrab = config == null || config.AllowPropGrab;
            bool allowIgnite = config == null || config.AllowIgnite;

            return key switch
            {
                "snap" => allowSnap,
                "swap" => allowSwap,
                "move" => allowMove,
                "lens" => allowLens,
                "palm" => allowPalm,
                "wave" => allowWave,
                "grab" => allowGrab,
                "ignite" => allowIgnite,
                _ => false
            };
        }

        public static int ComputeFrameIndex(double timeSec, float phaseOffset01 = 0f, bool reducedMotion = false)
        {
            if (double.IsNaN(timeSec) || double.IsInfinity(timeSec)) return 0;
            float fps = reducedMotion ? (PlayFps * 0.5f) : PlayFps;
            double raw = timeSec * fps + phaseOffset01 * FrameCount;
            double wrapped = raw % FrameCount;
            if (wrapped < 0.0) wrapped += FrameCount;
            int idx = (int)Math.Floor(wrapped);
            if (idx < 0) return 0;
            return idx >= FrameCount ? FrameCount - 1 : idx;
        }

        public static void ComputeDockStripTileMetrics(
            int itemCount,
            float canvasW,
            float canvasH,
            out float trayX,
            out float trayW,
            out float startX,
            out float tileW,
            out float tileH,
            out float gap,
            out float padY)
        {
            int count = itemCount < 1 ? 1 : (itemCount > RowCount ? RowCount : itemCount);
            float padX = 18f;
            padY = 12f;
            gap = 12f;
            float maxTileW = 246f;
            float availW = Math.Max(64f, canvasW - padX * 2f - gap * (count - 1));
            tileW = Math.Min(maxTileW, availW / count);
            tileH = Math.Max(48f, canvasH - padY * 2f);
            float totalInnerW = tileW * count + gap * (count - 1);
            trayW = Math.Min(canvasW - 4f, totalInnerW + padX * 2f);
            trayX = (canvasW - trayW) * 0.5f;
            startX = (canvasW - totalInnerW) * 0.5f;
        }

        /// <summary>
        /// Computes Unity RawImage.uvRect (origin bottom-left, row 0 at top of PNG)
        /// matching dock-guide.js SPRITE_FRAG inward cell clamping [0.006, 0.994].
        /// </summary>
        public static AtlasUvRect ComputeCellUvRect(int row, int frameIndex)
        {
            int r = row < 0 ? 0 : (row >= RowCount ? RowCount - 1 : row);
            int f = frameIndex % FrameCount;
            if (f < 0) f += FrameCount;

            float uMin = (f + UvInset) / FrameCount;
            float uWidth = (1f - 2f * UvInset) / FrameCount;

            // PNG row 0 sits at top of texture (Unity v in [1 - 1/RowCount, 1]).
            float vMin = (RowCount - 1 - r + UvInset) / RowCount;
            float vHeight = (1f - 2f * UvInset) / RowCount;
            return new AtlasUvRect(uMin, vMin, uWidth, vHeight);
        }
    }
}

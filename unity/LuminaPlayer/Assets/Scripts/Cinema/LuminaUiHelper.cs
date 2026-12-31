using System.Collections.Generic;
using UnityEngine;
using UnityEngine.UI;

namespace Lumina.Cinema
{
    /// <summary>
    /// Shared CJK font and crisp procedural rounded-rect/gradient texture helpers for
    /// 3D Cinema Lobby posters, marquee, utility bar, and World-Space StagePillV2 Dock.
    /// </summary>
    public static class LuminaUiHelper
    {
        private static Font _cjkFont;
        private static readonly Dictionary<string, Texture2D> PosterBgCache = new Dictionary<string, Texture2D>();

        public static Font GetCjkFont()
        {
            if (_cjkFont != null) return _cjkFont;
            try
            {
                string[] preferred =
                {
                    "Microsoft YaHei",
                    "PingFang SC",
                    "Noto Sans CJK SC",
                    "Source Han Sans CN",
                    "Droid Sans Fallback",
                    "SimHei",
                    "Segoe UI",
                    "Roboto",
                    "Arial"
                };
                _cjkFont = Font.CreateDynamicFontFromOSFont(preferred, 36);
            }
            catch
            {
                _cjkFont = null;
            }
            if (_cjkFont == null)
            {
                _cjkFont = Resources.GetBuiltinResource<Font>("LegacyRuntime.ttf");
            }
            return _cjkFont;
        }

        public static (Color Top, Color Mid, Color Accent) GetStagePalette(string stageId)
        {
            switch (stageId)
            {
                case "yangshuo-karst":     return (Hex(0x162F30), Hex(0x366058), Hex(0xE8D298));
                case "xiata-ancient-path": return (Hex(0x1A2E44), Hex(0x3E6455), Hex(0xF0DFB0));
                case "heidu-mountain":     return (Hex(0x1C1C22), Hex(0x424048), Hex(0xE8C89E));
                case "coastal-retreat":    return (Hex(0x182E42), Hex(0x3E6478), Hex(0xF2D4A2));
                case "madagascar-island":  return (Hex(0x351B14), Hex(0x7A4226), Hex(0xF6C276));
                case "seychelles-beach":   return (Hex(0x0D3248), Hex(0x21728A), Hex(0xF5E0A4));
                case "art-gallery":        return (Hex(0x161E2E), Hex(0x324056), Hex(0xD8E2F0));
                case "beachfront-cinema":  return (Hex(0x12192E), Hex(0x323452), Hex(0xEBB98A));
                case "minimalist-black":   return (Hex(0x0C0D12), Hex(0x1E2028), Hex(0xD4D8E2));
                case "basketball-arena":   return (Hex(0x1A2634), Hex(0x3D5248), Hex(0xF6D28B));
                case "sponza-courtyard":   return (Hex(0x2E1D14), Hex(0x6E492D), Hex(0xF4D594));
                case "xiata-valley":       return (Hex(0x12262E), Hex(0x2E503B), Hex(0xE8DFB4));
                case "bistro-plaza":       return (Hex(0x231918), Hex(0x523929), Hex(0xF4C578));
                case "panorama-meadow":    return (Hex(0x241B22), Hex(0x524234), Hex(0xF5B56E));
                case "snow-sunrise-16k":   return (Hex(0x10233D), Hex(0x284566), Hex(0xF2C98E));
                case "snowfield-sunrise":  return (Hex(0x181C33), Hex(0x47324B), Hex(0xF5B878));
                case "steppe-horizon":     return (Hex(0x11272B), Hex(0x2E4B41), Hex(0xE9C88A));
                case "dunhuang-grotto":    return (Hex(0x291613), Hex(0x5C3322), Hex(0xF2C374));
                case "celestial-pavilion": return (Hex(0x0F1C33), Hex(0x243C60), Hex(0xE8CF9A));
                case "prism-nova":         return (Hex(0x181336), Hex(0x3B2764), Hex(0xB9D7FF));
                case "abyssal-aurora":     return (Hex(0x08202A), Hex(0x154552), Hex(0x8CF0DC));
                case "cyber-observatory":  return (Hex(0x0D1A2C), Hex(0x1E3757), Hex(0x8ECBFF));
                case "neon-arena":         return (Hex(0x20102C), Hex(0x4B1D55), Hex(0xFF9FD0));
                default:                   return (Hex(0x122038), Hex(0x283D5C), Hex(0xF4D6A1));
            }
        }

        public static string GetStageDisplayName(string stageId)
        {
            switch (stageId)
            {
                case "yangshuo-karst":     return "阳朔山水";
                case "xiata-ancient-path": return "夏塔古道";
                case "heidu-mountain":     return "黑独山";
                case "coastal-retreat":    return "海岸别墅";
                case "madagascar-island":  return "马达加斯加";
                case "seychelles-beach":   return "塞舌尔海湾";
                case "art-gallery":        return "极光美术馆";
                case "beachfront-cinema":  return "海滨剧场";
                case "minimalist-black":   return "极简暗室";
                case "basketball-arena":   return "鹏城篮球场";
                case "sponza-courtyard":   return "圣殿回廊";
                case "xiata-valley":       return "夏塔雪谷";
                case "bistro-plaza":       return "巴黎街景";
                case "panorama-meadow":    return "暮色草海";
                case "celestial-pavilion": return "天穹水亭";
                case "prism-nova":         return "折光星穹";
                case "abyssal-aurora":     return "极光深渊";
                case "cyber-observatory":  return "赛博观象台";
                case "neon-arena":         return "霓虹竞技场";
                case "dunhuang-grotto":    return "敦煌莫高窟";
                case "snowfield-sunrise":  return "雪原日出";
                case "steppe-horizon":     return "苍茫草原";
                case "snow-sunrise-16k":   return "雪原日出";
                default:                   return "星穹剧场";
            }
        }

        public static Color Hex(int rgb, float alpha = 1f)
        {
            return new Color(
                ((rgb >> 16) & 0xFF) / 255f,
                ((rgb >> 8) & 0xFF) / 255f,
                (rgb & 0xFF) / 255f,
                alpha);
        }

        /// <summary>
        /// Generates a sleek rounded-corner vertical gradient + radial glow poster card backdrop
        /// with a deep velvet bottom scrim and subtle champagne border (ported from cinema-hall.js).
        /// </summary>
        public static Texture2D GetPosterBackdropTexture(string stageId)
        {
            string key = string.IsNullOrEmpty(stageId) ? "default" : stageId;
            if (PosterBgCache.TryGetValue(key, out var cached) && cached != null)
                return cached;

            var (topCol, midCol, accent) = GetStagePalette(key);
            const int w = 192;
            const int h = 256;
            var tex = new Texture2D(w, h, TextureFormat.RGBA32, false);
            tex.wrapMode = TextureWrapMode.Clamp;
            var pixels = new Color32[w * h];
            Color deepBottom = Hex(0x060A14);
            Color borderGold = Hex(0xF4D6A1);

            for (int y = 0; y < h; y++)
            {
                // Unity Texture2D y=0 is bottom, y=h-1 is top
                float fy = 1f - (y / (float)(h - 1)); // 0 at top, 1 at bottom
                Color bg = fy < 0.55f
                    ? Color.Lerp(topCol, midCol, fy / 0.55f)
                    : Color.Lerp(midCol, deepBottom, (fy - 0.55f) / 0.45f);

                for (int x = 0; x < w; x++)
                {
                    float fx = x / (float)(w - 1);

                    // Rounded-rectangle SDF mask
                    float px = (fx - 0.5f) * 1.0f;
                    float py = (fy - 0.5f) * 1.3333f;
                    float qx = Mathf.Abs(px) - (0.486f - 0.045f);
                    float qy = Mathf.Abs(py) - (0.652f - 0.045f);
                    float d = Mathf.Sqrt(Mathf.Max(qx, 0f) * Mathf.Max(qx, 0f) + Mathf.Max(qy, 0f) * Mathf.Max(qy, 0f))
                              + Mathf.Min(Mathf.Max(qx, qy), 0f) - 0.045f;
                    float mask = 1f - SmoothStep(-0.008f, 0.008f, d);

                    // Radial stage accent glow near upper-center (fx=0.5, fy=0.36)
                    float dx = (fx - 0.5f);
                    float dy = (fy - 0.36f) * 1.3333f;
                    float r = Mathf.Sqrt(dx * dx + dy * dy);
                    float glow = Mathf.Exp(-r * r * 7.2f);
                    Color col = bg + accent * (glow * 0.42f);

                    // Top subtle dark veil + bottom velvet scrim for readable title typography
                    if (fy < 0.24f)
                    {
                        float tv = 1f - fy / 0.24f;
                        col = Color.Lerp(col, new Color(0.02f, 0.035f, 0.07f), tv * 0.55f);
                    }
                    if (fy > 0.44f)
                    {
                        float bv = Mathf.Clamp01((fy - 0.44f) / 0.52f);
                        col = Color.Lerp(col, new Color(0.022f, 0.035f, 0.068f), bv * bv * 0.94f);
                    }

                    // Delicate champagne frame stroke along rounded perimeter
                    float border = SmoothStep(-0.018f, -0.009f, d) * (1f - SmoothStep(-0.004f, 0.004f, d));
                    col = Color.Lerp(col, borderGold, border * 0.52f);
                    col.a = mask;

                    pixels[y * w + x] = col;
                }
            }

            tex.SetPixels32(pixels);
            tex.Apply(false, true);
            PosterBgCache[key] = tex;
            return tex;
        }

        public static Texture2D CreateRoundedPillTexture(int w, int h, Color topColor, Color bottomColor, Color borderColor, float radiusFraction = 0.48f)
        {
            var tex = new Texture2D(w, h, TextureFormat.RGBA32, false);
            tex.wrapMode = TextureWrapMode.Clamp;
            var pixels = new Color32[w * h];
            float aspect = w / (float)h;
            float rad = Mathf.Clamp(radiusFraction, 0.05f, 0.49f);
            float halfX = aspect * 0.492f;
            float halfY = 0.484f;

            for (int y = 0; y < h; y++)
            {
                float fy = 1f - (y / (float)(h - 1));
                Color fill = Color.Lerp(topColor, bottomColor, fy);
                for (int x = 0; x < w; x++)
                {
                    float fx = x / (float)(w - 1);
                    float px = (fx - 0.5f) * aspect;
                    float py = (fy - 0.5f);
                    float qx = Mathf.Abs(px) - (halfX - rad);
                    float qy = Mathf.Abs(py) - (halfY - rad);
                    float d = Mathf.Sqrt(Mathf.Max(qx, 0f) * Mathf.Max(qx, 0f) + Mathf.Max(qy, 0f) * Mathf.Max(qy, 0f))
                              + Mathf.Min(Mathf.Max(qx, qy), 0f) - rad;
                    float mask = 1f - SmoothStep(-0.018f, 0.018f, d);
                    float border = SmoothStep(-0.048f, -0.022f, d) * (1f - SmoothStep(-0.008f, 0.010f, d));
                    Color col = Color.Lerp(fill, borderColor, border * borderColor.a);
                    col.a = fill.a * mask;
                    pixels[y * w + x] = col;
                }
            }

            tex.SetPixels32(pixels);
            tex.Apply(false, true);
            return tex;
        }

        public static Text AddUiText(Transform parent, string name, string content, int fontSize, Color color,
            TextAnchor align, Vector2 anchorMin, Vector2 anchorMax, Vector2 offsetMin, Vector2 offsetMax,
            FontStyle style = FontStyle.Normal)
        {
            var go = new GameObject(name, typeof(RectTransform), typeof(Text));
            go.transform.SetParent(parent, false);
            var rt = go.GetComponent<RectTransform>();
            rt.anchorMin = anchorMin;
            rt.anchorMax = anchorMax;
            rt.offsetMin = offsetMin;
            rt.offsetMax = offsetMax;

            var txt = go.GetComponent<Text>();
            txt.font = GetCjkFont();
            txt.text = content ?? "";
            txt.fontSize = fontSize;
            txt.fontStyle = style;
            txt.color = color;
            txt.alignment = align;
            txt.horizontalOverflow = HorizontalWrapMode.Overflow;
            txt.verticalOverflow = VerticalWrapMode.Overflow;
            txt.raycastTarget = false;
            return txt;
        }

        public static RawImage AddUiRawImage(Transform parent, string name, Texture tex, Color color,
            Vector2 anchorMin, Vector2 anchorMax, Vector2 offsetMin, Vector2 offsetMax)
        {
            var go = new GameObject(name, typeof(RectTransform), typeof(RawImage));
            go.transform.SetParent(parent, false);
            var rt = go.GetComponent<RectTransform>();
            rt.anchorMin = anchorMin;
            rt.anchorMax = anchorMax;
            rt.offsetMin = offsetMin;
            rt.offsetMax = offsetMax;

            var img = go.GetComponent<RawImage>();
            img.texture = tex;
            img.color = color;
            img.raycastTarget = false;
            return img;
        }

        private static float SmoothStep(float e0, float e1, float x)
        {
            float t = Mathf.Clamp01((x - e0) / (e1 - e0));
            return t * t * (3f - 2f * t);
        }
    }
}

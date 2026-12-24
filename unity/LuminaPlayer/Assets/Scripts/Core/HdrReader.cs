using System;
using System.Globalization;
using System.IO;
using System.Text;

namespace Lumina.Core
{
    public sealed class HdrImage
    {
        public int Width;
        public int Height;
        /// <summary>Linear RGB float triples (Length = Width * Height * 3), top-to-bottom or bottom-to-top flipped for Unity Texture2D.</summary>
        public float[] Rgb = Array.Empty<float>();
    }

    /// <summary>
    /// Dependency-free Radiance RGBE (.hdr) decoder for stage house.hdr environment maps.
    /// Supports both uncompressed and new-style RLE scanlines.
    /// </summary>
    public static class HdrReader
    {
        public static HdrImage Decode(ReadOnlySpan<byte> data, bool flipY = true)
        {
            if (data.Length < 16)
                throw new InvalidDataException("HDR data too short.");

            int pos = 0;
            bool isRgbe = false;

            string magic = ReadLine(data, ref pos);
            if (!magic.StartsWith("#?RADIANCE", StringComparison.Ordinal) &&
                !magic.StartsWith("#?RGBE", StringComparison.Ordinal))
            {
                throw new InvalidDataException($"Invalid HDR header: '{magic}'");
            }

            while (pos < data.Length)
            {
                string line = ReadLine(data, ref pos);
                if (line.Length == 0) break;
                if (line.StartsWith("FORMAT=32-bit_rle_rgbe", StringComparison.OrdinalIgnoreCase))
                    isRgbe = true;
            }
            if (!isRgbe)
                throw new InvalidDataException("Unsupported HDR format (expected 32-bit_rle_rgbe).");

            string resLine = ReadLine(data, ref pos).Trim();
            string[] parts = resLine.Split((char[])null, StringSplitOptions.RemoveEmptyEntries);
            if (parts.Length != 4)
                throw new InvalidDataException($"Invalid HDR resolution line: '{resLine}'");

            int height = int.Parse(parts[1], CultureInfo.InvariantCulture);
            int width = int.Parse(parts[3], CultureInfo.InvariantCulture);
            if (width <= 0 || height <= 0 || width > 16384 || height > 8192)
                throw new InvalidDataException($"Invalid HDR dimensions: {width}x{height}");

            var rgb = new float[width * height * 3];
            var scanline = new byte[width * 4];

            for (int y = 0; y < height; y++)
            {
                ReadScanline(data, ref pos, width, scanline);
                int dstY = flipY ? (height - 1 - y) : y;
                int rowBase = dstY * width * 3;
                for (int x = 0; x < width; x++)
                {
                    byte r = scanline[x];
                    byte g = scanline[width + x];
                    byte b = scanline[2 * width + x];
                    byte e = scanline[3 * width + x];
                    if (e != 0)
                    {
                        float f = MathF.Pow(2f, e - 136); // ldexp(1, e - 128) / 256
                        rgb[rowBase + x * 3] = (r + 0.5f) * f;
                        rgb[rowBase + x * 3 + 1] = (g + 0.5f) * f;
                        rgb[rowBase + x * 3 + 2] = (b + 0.5f) * f;
                    }
                }
            }

            return new HdrImage { Width = width, Height = height, Rgb = rgb };
        }

        private static string ReadLine(ReadOnlySpan<byte> data, ref int pos)
        {
            int start = pos;
            while (pos < data.Length && data[pos] != '\n') pos++;
            int end = pos;
            if (end > start && data[end - 1] == '\r') end--;
            if (pos < data.Length) pos++;
            return Encoding.ASCII.GetString(data.Slice(start, end - start));
        }

        private static void ReadScanline(ReadOnlySpan<byte> data, ref int pos, int width, byte[] scanline)
        {
            if (pos + 4 > data.Length) throw new InvalidDataException("Truncated HDR scanline.");

            bool newRle = width >= 8 && width <= 32767 &&
                          data[pos] == 2 && data[pos + 1] == 2 && (data[pos + 2] & 0x80) == 0;
            if (!newRle)
            {
                // Uncompressed RGBE tuples
                for (int x = 0; x < width; x++)
                {
                    if (pos + 4 > data.Length) throw new InvalidDataException("Truncated raw HDR pixels.");
                    scanline[x] = data[pos++];
                    scanline[width + x] = data[pos++];
                    scanline[2 * width + x] = data[pos++];
                    scanline[3 * width + x] = data[pos++];
                }
                return;
            }

            int encodedW = (data[pos + 2] << 8) | data[pos + 3];
            if (encodedW != width) throw new InvalidDataException($"HDR RLE width mismatch ({encodedW} != {width}).");
            pos += 4;

            for (int ch = 0; ch < 4; ch++)
            {
                int dstBase = ch * width;
                int x = 0;
                while (x < width)
                {
                    if (pos >= data.Length) throw new InvalidDataException("Truncated HDR RLE stream.");
                    byte code = data[pos++];
                    if (code > 128)
                    {
                        int run = code - 128;
                        if (pos >= data.Length || x + run > width)
                            throw new InvalidDataException("Invalid HDR RLE run.");
                        byte val = data[pos++];
                        for (int k = 0; k < run; k++) scanline[dstBase + x++] = val;
                    }
                    else
                    {
                        int count = code;
                        if (count == 0 || pos + count > data.Length || x + count > width)
                            throw new InvalidDataException("Invalid HDR RLE literal.");
                        for (int k = 0; k < count; k++) scanline[dstBase + x++] = data[pos++];
                    }
                }
            }
        }
    }
}

param(
    [Parameter(Mandatory=$true)][string]$InputHdr,
    [Parameter(Mandatory=$true)][string]$OutDir,
    [int]$FaceSize = 4096,
    [double]$TargetMedian = 0.22,
    [double]$ExposureMul = 1.0
)

$ErrorActionPreference = 'Stop'

$code = @'
using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Text;
using System.Threading.Tasks;

public static unsafe class HdrEquirectToCube {
    const double TWO_PI = Math.PI * 2.0;
    const double INV_TWO_PI = 1.0 / (Math.PI * 2.0);
    const double INV_PI = 1.0 / Math.PI;
    static readonly double[] EXP_LUT = BuildExpLut();

    static double[] BuildExpLut() {
        var lut = new double[256];
        lut[0] = 0.0;
        for (int e = 1; e < 256; e++) {
            lut[e] = Math.Pow(2.0, e - 136);
        }
        return lut;
    }

    sealed class FastByteReader {
        readonly Stream stream;
        readonly byte[] buf;
        int pos;
        int len;

        public FastByteReader(Stream s, int bufSize = 1 << 20) {
            stream = s;
            buf = new byte[bufSize];
        }

        public int ReadByte() {
            if (pos >= len) {
                len = stream.Read(buf, 0, buf.Length);
                pos = 0;
                if (len <= 0) return -1;
            }
            return buf[pos++];
        }

        public byte ReadByteChecked() {
            int b = ReadByte();
            if (b < 0) throw new EndOfStreamException("Unexpected EOF while reading HDR scanline");
            return (byte)b;
        }

        public string ReadAsciiLine() {
            var ms = new MemoryStream(128);
            while (true) {
                int b = ReadByte();
                if (b < 0) break;
                if (b == '\n') break;
                if (b != '\r') ms.WriteByte((byte)b);
            }
            return Encoding.ASCII.GetString(ms.ToArray());
        }
    }

    static void DecodeHdr(string hdrPath, out byte[] rgbe, out int width, out int height) {
        using (var fs = new FileStream(hdrPath, FileMode.Open, FileAccess.Read, FileShare.Read, 1 << 20)) {
            var reader = new FastByteReader(fs);
            string magic = reader.ReadAsciiLine();
            if (!magic.StartsWith("#?RADIANCE") && !magic.StartsWith("#?RGBE")) {
                throw new Exception("Not a valid Radiance HDR file: " + magic);
            }

            string format = "";
            while (true) {
                string line = reader.ReadAsciiLine();
                if (line.Length == 0) break;
                if (line.StartsWith("FORMAT=")) format = line.Substring(7).Trim();
            }
            if (format != "32-bit_rle_rgbe" && format != "32-bit_rgbe") {
                throw new NotSupportedException("Unsupported HDR FORMAT: " + format);
            }

            string resLine = reader.ReadAsciiLine().Trim();
            string[] parts = resLine.Split(new[] { ' ' }, StringSplitOptions.RemoveEmptyEntries);
            if (parts.Length != 4 || parts[0] != "-Y" || parts[2] != "+X") {
                throw new NotSupportedException("Unsupported HDR orientation line: " + resLine);
            }
            height = int.Parse(parts[1], CultureInfo.InvariantCulture);
            width = int.Parse(parts[3], CultureInfo.InvariantCulture);

            rgbe = new byte[(long)width * (long)height * 4L];
            var scan = new byte[width * 4];

            for (int y = 0; y < height; y++) {
                byte b0 = reader.ReadByteChecked();
                byte b1 = reader.ReadByteChecked();
                byte b2 = reader.ReadByteChecked();
                byte b3 = reader.ReadByteChecked();

                long rowBase = (long)y * (long)width * 4L;
                bool isNewRle = (width >= 8 && width <= 32767 && b0 == 2 && b1 == 2 && (b2 & 0x80) == 0 && (((b2 << 8) | b3) == width));

                if (!isNewRle) {
                    rgbe[rowBase] = b0;
                    rgbe[rowBase + 1] = b1;
                    rgbe[rowBase + 2] = b2;
                    rgbe[rowBase + 3] = b3;
                    for (int x = 1; x < width; x++) {
                        long idx = rowBase + (long)x * 4L;
                        rgbe[idx] = reader.ReadByteChecked();
                        rgbe[idx + 1] = reader.ReadByteChecked();
                        rgbe[idx + 2] = reader.ReadByteChecked();
                        rgbe[idx + 3] = reader.ReadByteChecked();
                    }
                    continue;
                }

                for (int ch = 0; ch < 4; ch++) {
                    int chBase = ch * width;
                    int x = 0;
                    while (x < width) {
                        int code = reader.ReadByteChecked();
                        if (code > 128) {
                            int count = code - 128;
                            if (x + count > width) throw new Exception("RLE run overflow in HDR");
                            byte val = reader.ReadByteChecked();
                            for (int i = 0; i < count; i++) {
                                scan[chBase + x + i] = val;
                            }
                            x += count;
                        } else {
                            int count = code;
                            if (count == 0 || x + count > width) throw new Exception("RLE literal overflow in HDR");
                            for (int i = 0; i < count; i++) {
                                scan[chBase + x + i] = reader.ReadByteChecked();
                            }
                            x += count;
                        }
                    }
                }

                for (int x = 0; x < width; x++) {
                    long idx = rowBase + (long)x * 4L;
                    rgbe[idx]     = scan[x];
                    rgbe[idx + 1] = scan[width + x];
                    rgbe[idx + 2] = scan[width * 2 + x];
                    rgbe[idx + 3] = scan[width * 3 + x];
                }
            }
        }
    }

    static double ComputeExposure(byte* src, int w, int h, double targetMedian, double exposureMul) {
        const int rowSamples = 256;
        const int xStep = 32;
        var lums = new List<double>(rowSamples * (w / xStep + 1));

        for (int k = 0; k < rowSamples; k++) {
            double cosTheta = 1.0 - 2.0 * (k + 0.5) / rowSamples;
            double v = Math.Acos(cosTheta) * INV_PI;
            int y = (int)Math.Floor(v * h);
            if (y < 0) y = 0;
            if (y >= h) y = h - 1;
            long rowOff = (long)y * (long)w * 4L;
            for (int x = 0; x < w; x += xStep) {
                byte* p = src + rowOff + (long)x * 4L;
                double sc = EXP_LUT[p[3]];
                if (sc == 0.0) {
                    lums.Add(0.0);
                    continue;
                }
                double r = p[0] * sc;
                double g = p[1] * sc;
                double b = p[2] * sc;
                lums.Add(0.2126 * r + 0.7152 * g + 0.0722 * b);
            }
        }

        lums.Sort();
        int n = lums.Count;
        double p10 = lums[(int)(0.10 * (n - 1))];
        double p25 = lums[(int)(0.25 * (n - 1))];
        double p50 = lums[(int)(0.50 * (n - 1))];
        double p75 = lums[(int)(0.75 * (n - 1))];
        double p90 = lums[(int)(0.90 * (n - 1))];
        double p99 = lums[(int)(0.99 * (n - 1))];

        double denom = Math.Max(p50, 1e-4);
        double exposure = (targetMedian / denom) * exposureMul;
        Console.WriteLine(string.Format(
            CultureInfo.InvariantCulture,
            "[HDR {0}x{1}] lum p10={2:F5} p25={3:F5} p50={4:F5} p75={5:F5} p90={6:F5} p99={7:F5} -> exposure={8:F4}",
            w, h, p10, p25, p50, p75, p90, p99, exposure
        ));
        return exposure;
    }

    static void SampleBilinearHdr(byte* src, int w, int h, double u, double v, out double r, out double g, out double b) {
        double fx = u * w - 0.5;
        double fy = v * h - 0.5;
        int x0 = (int)Math.Floor(fx);
        int y0 = (int)Math.Floor(fy);
        double tx = fx - x0;
        double ty = fy - y0;

        int x0w = ((x0 % w) + w) % w;
        int x1w = (x0w + 1) % w;
        if (y0 < 0) { y0 = 0; ty = 0.0; }
        int y1 = y0 + 1;
        if (y1 >= h) { y1 = h - 1; if (y0 >= h) { y0 = h - 1; ty = 0.0; } }

        long stride = (long)w * 4L;
        byte* p00 = src + (long)y0 * stride + (long)x0w * 4L;
        byte* p10 = src + (long)y0 * stride + (long)x1w * 4L;
        byte* p01 = src + (long)y1 * stride + (long)x0w * 4L;
        byte* p11 = src + (long)y1 * stride + (long)x1w * 4L;

        double w00 = (1.0 - tx) * (1.0 - ty) * EXP_LUT[p00[3]];
        double w10 = tx * (1.0 - ty)         * EXP_LUT[p10[3]];
        double w01 = (1.0 - tx) * ty         * EXP_LUT[p01[3]];
        double w11 = tx * ty                 * EXP_LUT[p11[3]];

        r = p00[0] * w00 + p10[0] * w10 + p01[0] * w01 + p11[0] * w11;
        g = p00[1] * w00 + p10[1] * w10 + p01[1] * w01 + p11[1] * w11;
        b = p00[2] * w00 + p10[2] * w10 + p01[2] * w01 + p11[2] * w11;
    }

    static double LinearToSrgb(double c) {
        if (c <= 0.0) return 0.0;
        if (c >= 1.0) return 1.0;
        return c <= 0.0031308 ? c * 12.92 : 1.055 * Math.Pow(c, 1.0 / 2.4) - 0.055;
    }

    static void AcesFittedAndSrgb(double r, double g, double b, out byte ro, out byte go, out byte bo) {
        double r1 = 0.59719 * r + 0.35458 * g + 0.04823 * b;
        double g1 = 0.07600 * r + 0.90834 * g + 0.01566 * b;
        double b1 = 0.02840 * r + 0.13383 * g + 0.83777 * b;

        r1 = (r1 * (r1 + 0.0245786) - 0.000090537) / (r1 * (0.983729 * r1 + 0.4329510) + 0.238081);
        g1 = (g1 * (g1 + 0.0245786) - 0.000090537) / (g1 * (0.983729 * g1 + 0.4329510) + 0.238081);
        b1 = (b1 * (b1 + 0.0245786) - 0.000090537) / (b1 * (0.983729 * b1 + 0.4329510) + 0.238081);

        double rl =  1.60475 * r1 - 0.53108 * g1 - 0.07367 * b1;
        double gl = -0.10208 * r1 + 1.10813 * g1 - 0.00605 * b1;
        double bl = -0.00327 * r1 - 0.07276 * g1 + 1.07602 * b1;

        int ri = (int)(LinearToSrgb(rl) * 255.0 + 0.5);
        int gi = (int)(LinearToSrgb(gl) * 255.0 + 0.5);
        int bi = (int)(LinearToSrgb(bl) * 255.0 + 0.5);

        ro = (byte)(ri < 0 ? 0 : (ri > 255 ? 255 : ri));
        go = (byte)(gi < 0 ? 0 : (gi > 255 ? 255 : gi));
        bo = (byte)(bi < 0 ? 0 : (bi > 255 ? 255 : bi));
    }

    public static void Convert(string inputHdrPath, string outDir, int faceSize, double targetMedian, double exposureMul) {
        byte[] rgbe;
        int w, h;
        DecodeHdr(inputHdrPath, out rgbe, out w, out h);

        string[] faceNames = { "px", "nx", "py", "ny", "pz", "nz" };
        double[] subOffsets = { -0.25, 0.25 };
        byte[] faceBuf = new byte[(long)faceSize * (long)faceSize * 3L];

        fixed (byte* srcPtr = rgbe) {
            double exposure = ComputeExposure(srcPtr, w, h, targetMedian, exposureMul);
            double scale = 0.25 * exposure;

            for (int faceIdx = 0; faceIdx < 6; faceIdx++) {
                int f = faceIdx;
                byte* fixedSrc = srcPtr;
                Parallel.For(0, faceSize, row => {
                    int rowOffset = row * faceSize * 3;
                    for (int col = 0; col < faceSize; col++) {
                        double rAcc = 0.0, gAcc = 0.0, bAcc = 0.0;
                        for (int sy = 0; sy < 2; sy++) {
                            double vc = 2.0 * ((row + 0.5 + subOffsets[sy]) / faceSize) - 1.0;
                            for (int sx = 0; sx < 2; sx++) {
                                double uc = 2.0 * ((col + 0.5 + subOffsets[sx]) / faceSize) - 1.0;
                                double dx, dy, dz;
                                switch (f) {
                                    case 0: dx =  1.0; dy = -vc; dz = -uc; break; // px
                                    case 1: dx = -1.0; dy = -vc; dz =  uc; break; // nx
                                    case 2: dx =  uc;  dy =  1.0; dz =  vc; break; // py
                                    case 3: dx =  uc;  dy = -1.0; dz = -vc; break; // ny
                                    case 4: dx =  uc;  dy = -vc; dz =  1.0; break; // pz
                                    default: dx = -uc; dy = -vc; dz = -1.0; break; // nz
                                }
                                double invLen = 1.0 / Math.Sqrt(dx * dx + dy * dy + dz * dz);
                                double ny = dy * invLen;
                                if (ny > 1.0) ny = 1.0;
                                else if (ny < -1.0) ny = -1.0;
                                double u = Math.Atan2(dx, -dz) * INV_TWO_PI + 0.5;
                                u = u - Math.Floor(u);
                                double v = Math.Acos(ny) * INV_PI;
                                double r, g, b;
                                SampleBilinearHdr(fixedSrc, w, h, u, v, out r, out g, out b);
                                rAcc += r; gAcc += g; bAcc += b;
                            }
                        }
                        byte ro, go, bo;
                        AcesFittedAndSrgb(rAcc * scale, gAcc * scale, bAcc * scale, out ro, out go, out bo);
                        int outIdx = rowOffset + col * 3;
                        faceBuf[outIdx]     = ro;
                        faceBuf[outIdx + 1] = go;
                        faceBuf[outIdx + 2] = bo;
                    }
                });
                string outPath = Path.Combine(outDir, faceNames[f] + ".rgb");
                File.WriteAllBytes(outPath, faceBuf);
            }
        }
    }
}
'@

$cp = New-Object System.CodeDom.Compiler.CompilerParameters
$cp.CompilerOptions = '/unsafe /optimize'
Add-Type -TypeDefinition $code -CompilerParameters $cp
[HdrEquirectToCube]::Convert($InputHdr, $OutDir, $FaceSize, $TargetMedian, $ExposureMul)

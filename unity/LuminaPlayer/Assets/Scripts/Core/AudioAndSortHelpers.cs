using System;
using System.Buffers.Binary;

namespace Lumina.Core
{
    /// <summary>
    /// Decodes Lumina local-media PCM tracks (48 kHz stereo signed 16-bit little-endian)
    /// into normalized interleaved float samples for Unity AudioClip.SetData().
    /// </summary>
    public static class AudioPcmDecoder
    {
        public const int SampleRate = 48000;
        public const int Channels = 2;

        public static float[] DecodeInt16LeToFloat(ReadOnlySpan<byte> pcmBytes)
        {
            if ((pcmBytes.Length & 1) != 0)
                throw new ArgumentException("PCM int16 byte length must be even.", nameof(pcmBytes));

            int sampleCount = pcmBytes.Length / 2;
            var samples = new float[sampleCount];
            const float invScale = 1f / 32768f;
            for (int i = 0; i < sampleCount; i++)
            {
                short s = BinaryPrimitives.ReadInt16LittleEndian(pcmBytes.Slice(i * 2, 2));
                samples[i] = s * invScale;
            }
            return samples;
        }
    }

    /// <summary>
    /// Exact CPU reference mirror of GaussianPreprocess.compute depth-key encoding
    /// and GaussianRadixSort.compute 4-pass 8-bit GPU radix sort for unit verification.
    /// </summary>
    public static class RadixSortReference
    {
        public static uint EncodeBackToFrontDepthKey(float positiveViewDepth)
        {
            float clamped = MathF.Max(positiveViewDepth, 0.0001f);
            return ~(uint)BitConverter.SingleToInt32Bits(clamped);
        }

        public static void Sort4Pass8Bit(uint[] keys, uint[] values, int activeCount)
        {
            if (activeCount <= 1) return;
            const int blockSize = 256;
            const int radix = 256;
            int numBlocks = (activeCount + blockSize - 1) / blockSize;

            var keysAlt = new uint[activeCount];
            var valuesAlt = new uint[activeCount];
            var blockHist = new uint[radix * numBlocks];
            var digitTotals = new uint[radix];
            var digitOffsets = new uint[radix];

            for (int pass = 0; pass < 4; pass++)
            {
                bool even = (pass & 1) == 0;
                uint[] kIn = even ? keys : keysAlt;
                uint[] vIn = even ? values : valuesAlt;
                uint[] kOut = even ? keysAlt : keys;
                uint[] vOut = even ? valuesAlt : values;
                int shift = pass * 8;

                // 1. Per-block histograms
                Array.Clear(blockHist, 0, blockHist.Length);
                for (int b = 0; b < numBlocks; b++)
                {
                    int start = b * blockSize;
                    int end = Math.Min(activeCount, start + blockSize);
                    for (int i = start; i < end; i++)
                    {
                        uint digit = (kIn[i] >> shift) & 255u;
                        blockHist[digit * numBlocks + b]++;
                    }
                }

                // 2. Exclusive prefix sum across blocks per digit
                for (int d = 0; d < radix; d++)
                {
                    uint running = 0;
                    int baseOff = d * numBlocks;
                    for (int b = 0; b < numBlocks; b++)
                    {
                        uint c = blockHist[baseOff + b];
                        blockHist[baseOff + b] = running;
                        running += c;
                    }
                    digitTotals[d] = running;
                }

                // 3. Exclusive prefix sum across digits
                uint globalSum = 0;
                for (int d = 0; d < radix; d++)
                {
                    digitOffsets[d] = globalSum;
                    globalSum += digitTotals[d];
                }

                // 4. Stable scatter
                for (int b = 0; b < numBlocks; b++)
                {
                    int start = b * blockSize;
                    int end = Math.Min(activeCount, start + blockSize);
                    int len = end - start;
                    var blockDigits = new uint[len];
                    for (int t = 0; t < len; t++)
                        blockDigits[t] = (kIn[start + t] >> shift) & 255u;

                    for (int t = 0; t < len; t++)
                    {
                        uint d = blockDigits[t];
                        uint localRank = 0;
                        for (int j = 0; j < t; j++)
                            if (blockDigits[j] == d) localRank++;
                        uint dst = digitOffsets[d] + blockHist[d * numBlocks + b] + localRank;
                        kOut[dst] = kIn[start + t];
                        vOut[dst] = vIn[start + t];
                    }
                }
            }
        }
    }
}

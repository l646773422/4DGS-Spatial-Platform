using System;
using System.Collections.Generic;
using System.IO;
using Concentus.Structs;

namespace Lumina.Core
{
    public sealed class DecodedPcmAudio
    {
        public int SampleRate = 48000;
        public int Channels = 2;
        public float[] Samples = Array.Empty<float>(); // Interleaved float [-1, 1]
        public double DurationSec => SampleRate > 0 && Channels > 0 ? (double)Samples.Length / (SampleRate * Channels) : 0.0;
    }

    /// <summary>
    /// Zero-native-dependency Ogg (RFC 3533) + Opus (RFC 7845) pure C# decoder backed by Concentus,
    /// plus Web Premiere procedural SFX & 3-track programme synthesis (glassChime, snap, consolePress, shield, prelude).
    /// Runs identically on Windows D3D11, .NET 8 headless tests, and PICO ARM64 IL2CPP.
    /// </summary>
    public static class OggOpusDecoder
    {
        public const int SampleRate = 48000;

        public static bool IsOggOpus(ReadOnlySpan<byte> data)
        {
            if (data.Length < 40) return false;
            if (data[0] != 'O' || data[1] != 'g' || data[2] != 'g' || data[3] != 'S') return false;
            int scan = Math.Min(data.Length - 8, 96);
            for (int i = 24; i < scan; i++)
            {
                if (data[i] == 'O' && data[i + 1] == 'p' && data[i + 2] == 'u' && data[i + 3] == 's' &&
                    data[i + 4] == 'H' && data[i + 5] == 'e' && data[i + 6] == 'a' && data[i + 7] == 'd')
                    return true;
            }
            return false;
        }

        public static DecodedPcmAudio Decode(byte[] oggBytes)
        {
            if (oggBytes == null || oggBytes.Length < 40)
                throw new InvalidDataException("Empty or truncated Ogg Opus buffer.");

            var packets = ExtractOggPackets(oggBytes);
            if (packets.Count < 3)
                throw new InvalidDataException("Ogg Opus stream missing header/audio packets.");

            byte[] head = packets[0];
            if (head.Length < 19 ||
                head[0] != 'O' || head[1] != 'p' || head[2] != 'u' || head[3] != 's' ||
                head[4] != 'H' || head[5] != 'e' || head[6] != 'a' || head[7] != 'd')
                throw new InvalidDataException("First Ogg packet is not OpusHead.");

            int channels = head[9];
            if (channels < 1 || channels > 2) channels = 2;
            int preSkip = head[10] | (head[11] << 8);
            short outputGainQ8 = (short)(head[16] | (head[17] << 8));
            float gain = outputGainQ8 != 0 ? MathF.Pow(10f, outputGainQ8 / (20f * 256f)) : 1f;

            var decoder = OpusDecoder.Create(SampleRate, channels);
            // Max Opus frame at 48 kHz is 120 ms = 5760 samples per channel
            var frameBuf = new short[5760 * channels];
            var outFloats = new List<float>(SampleRate * channels * 10);

            int skipRemaining = preSkip;
            for (int p = 2; p < packets.Count; p++)
            {
                byte[] pkt = packets[p];
                if (pkt == null || pkt.Length == 0) continue;
                int decodedFrames = decoder.Decode(pkt, 0, pkt.Length, frameBuf, 0, 5760, false);
                if (decodedFrames <= 0) continue;

                int startFrame = 0;
                if (skipRemaining > 0)
                {
                    int drop = Math.Min(skipRemaining, decodedFrames);
                    startFrame = drop;
                    skipRemaining -= drop;
                }

                float scale = gain / 32768f;
                for (int f = startFrame; f < decodedFrames; f++)
                {
                    int baseIdx = f * channels;
                    for (int ch = 0; ch < channels; ch++)
                    {
                        float s = frameBuf[baseIdx + ch] * scale;
                        if (s > 1f) s = 1f;
                        else if (s < -1f) s = -1f;
                        outFloats.Add(s);
                    }
                }
            }

            return new DecodedPcmAudio
            {
                SampleRate = SampleRate,
                Channels = channels,
                Samples = outFloats.ToArray()
            };
        }

        private static List<byte[]> ExtractOggPackets(byte[] data)
        {
            var packets = new List<byte[]>(256);
            using var current = new MemoryStream(1024);
            int pos = 0;
            int len = data.Length;

            while (pos + 27 <= len)
            {
                if (data[pos] != 'O' || data[pos + 1] != 'g' || data[pos + 2] != 'g' || data[pos + 3] != 'S')
                {
                    pos++;
                    continue;
                }
                int segCount = data[pos + 26];
                int segTableStart = pos + 27;
                int bodyPos = segTableStart + segCount;
                if (bodyPos > len) break;

                for (int s = 0; s < segCount; s++)
                {
                    int lace = data[segTableStart + s];
                    if (bodyPos + lace > len)
                    {
                        bodyPos = len;
                        break;
                    }
                    if (lace > 0) current.Write(data, bodyPos, lace);
                    bodyPos += lace;
                    if (lace < 255)
                    {
                        packets.Add(current.ToArray());
                        current.SetLength(0);
                    }
                }

                pos = bodyPos;
            }
            if (current.Length > 0) packets.Add(current.ToArray());
            return packets;
        }

        /// <summary>
        /// Synthesizes Web Premiere's procedural 1046.5 Hz inharmonic glass chime (0.89 s, stereo 48 kHz).
        /// </summary>
        public static DecodedPcmAudio SynthesizeGlassChime()
        {
            const float dur = 0.89f;
            int frames = (int)(SampleRate * dur);
            var samples = new float[frames * 2];
            float[] freqs = { 1046.5f, 2098.0f, 3158.0f, 4420.0f };
            float[] amps = { 0.42f, 0.24f, 0.14f, 0.08f };
            float[] decays = { 4.2f, 6.8f, 9.5f, 13.0f };

            for (int i = 0; i < frames; i++)
            {
                float t = i / (float)SampleRate;
                float env = MathF.Min(1f, t / 0.004f);
                float v = 0f;
                for (int k = 0; k < freqs.Length; k++)
                    v += MathF.Sin(2f * MathF.PI * freqs[k] * t) * amps[k] * MathF.Exp(-t * decays[k]);
                v *= env * 0.72f;
                samples[i * 2] = v;
                samples[i * 2 + 1] = v * 0.96f;
            }
            return new DecodedPcmAudio { SampleRate = SampleRate, Channels = 2, Samples = samples };
        }

        /// <summary>
        /// Synthesizes Web Premiere's 3-stage Snap SFX: 0ms tactile click + 50ms vacuum gap + sub-drop & warm triad.
        /// </summary>
        public static DecodedPcmAudio SynthesizeSnapImpact(bool warmGold = true)
        {
            const float dur = 0.65f;
            int frames = (int)(SampleRate * dur);
            var samples = new float[frames * 2];
            float[] chord = warmGold ? new[] { 523.25f, 659.25f, 783.99f } : new[] { 440f, 554.37f, 659.25f };
            var rng = new Random(1337);

            for (int i = 0; i < frames; i++)
            {
                float t = i / (float)SampleRate;
                float v = 0f;
                // Stage 1: crisp fingertip click (0..18ms)
                if (t < 0.018f)
                {
                    float n = (float)(rng.NextDouble() * 2.0 - 1.0);
                    v += (n * 0.5f + MathF.Sin(2f * MathF.PI * 2400f * t) * 0.5f) * MathF.Exp(-t * 220f) * 0.65f;
                }
                // Stage 2: 50ms vacuum -> sub-drop + warm triad bloom
                if (t >= 0.050f)
                {
                    float tb = t - 0.050f;
                    float attack = MathF.Min(1f, tb / 0.008f);
                    float subFreq = 135f * MathF.Exp(-tb * 4.5f) + 42f;
                    v += MathF.Sin(2f * MathF.PI * subFreq * tb) * MathF.Exp(-tb * 6.5f) * 0.48f * attack;
                    for (int k = 0; k < chord.Length; k++)
                        v += MathF.Sin(2f * MathF.PI * chord[k] * tb) * MathF.Exp(-tb * 5.2f) * 0.14f * attack;
                }
                v = MathUtil.Clamp(v, -0.95f, 0.95f);
                samples[i * 2] = v;
                samples[i * 2 + 1] = v;
            }
            return new DecodedPcmAudio { SampleRate = SampleRate, Channels = 2, Samples = samples };
        }

        /// <summary>
        /// Synthesizes Web Premiere's Reality Console press: click + 140->52Hz thump + 2-note chime ([C5,G5] VR / [E5,A4] MR).
        /// </summary>
        public static DecodedPcmAudio SynthesizeConsolePress(bool enteringVr)
        {
            const float dur = 0.48f;
            int frames = (int)(SampleRate * dur);
            var samples = new float[frames * 2];
            float f1 = enteringVr ? 523.25f : 659.25f; // C5 / E5
            float f2 = enteringVr ? 783.99f : 440.00f; // G5 / A4

            for (int i = 0; i < frames; i++)
            {
                float t = i / (float)SampleRate;
                float thumpF = 52f + 88f * MathF.Exp(-t * 18f);
                float v = MathF.Sin(2f * MathF.PI * thumpF * t) * MathF.Exp(-t * 14f) * 0.45f;
                v += MathF.Sin(2f * MathF.PI * 1900f * t) * MathF.Exp(-t * 180f) * 0.30f;
                v += MathF.Sin(2f * MathF.PI * f1 * t) * MathF.Exp(-t * 8.5f) * 0.22f;
                if (t >= 0.085f)
                {
                    float t2 = t - 0.085f;
                    v += MathF.Sin(2f * MathF.PI * f2 * t2) * MathF.Exp(-t2 * 7.5f) * 0.24f;
                }
                v = MathUtil.Clamp(v, -0.95f, 0.95f);
                samples[i * 2] = v;
                samples[i * 2 + 1] = v;
            }
            return new DecodedPcmAudio { SampleRate = SampleRate, Channels = 2, Samples = samples };
        }

        /// <summary>
        /// Synthesizes a shimmering harmonic shield deflection bell for Lotus Relic impact.
        /// </summary>
        public static DecodedPcmAudio SynthesizeShieldBell()
        {
            const float dur = 0.55f;
            int frames = (int)(SampleRate * dur);
            var samples = new float[frames * 2];
            float[] freqs = { 784f, 1568f, 2349f };
            for (int i = 0; i < frames; i++)
            {
                float t = i / (float)SampleRate;
                float env = MathF.Min(1f, t / 0.005f) * MathF.Exp(-t * 6.5f);
                float v = (MathF.Sin(2f * MathF.PI * freqs[0] * t) * 0.45f +
                           MathF.Sin(2f * MathF.PI * freqs[1] * t) * 0.30f +
                           MathF.Sin(2f * MathF.PI * freqs[2] * t) * 0.18f) * env * 0.7f;
                samples[i * 2] = v;
                samples[i * 2 + 1] = v;
            }
            return new DecodedPcmAudio { SampleRate = SampleRate, Channels = 2, Samples = samples };
        }

        /// <summary>
        /// Wave 5 Phase 2: ultra-light 20ms warm glass/wood hover tap for gaze/head UI focus changes.
        /// Pre-baked once at startup (zero runtime allocations).
        /// </summary>
        public static DecodedPcmAudio SynthesizeUiHoverTick()
        {
            const float dur = 0.024f;
            int frames = (int)(SampleRate * dur);
            var samples = new float[frames * 2];
            for (int i = 0; i < frames; i++)
            {
                float t = i / (float)SampleRate;
                float env = MathF.Min(1f, t / 0.002f) * MathF.Exp(-t * 170f);
                float v = (MathF.Sin(2f * MathF.PI * 1244.5f * t) * 0.65f +
                           MathF.Sin(2f * MathF.PI * 2489.0f * t) * 0.25f) * env * 0.32f;
                samples[i * 2] = v;
                samples[i * 2 + 1] = v;
            }
            return new DecodedPcmAudio { SampleRate = SampleRate, Channels = 2, Samples = samples };
        }

        /// <summary>
        /// Wave 5 Phase 2: gentle crisp 48ms tactile click + soft chime for pinch/trigger/A confirm.
        /// </summary>
        public static DecodedPcmAudio SynthesizeUiConfirmClick()
        {
            const float dur = 0.055f;
            int frames = (int)(SampleRate * dur);
            var samples = new float[frames * 2];
            for (int i = 0; i < frames; i++)
            {
                float t = i / (float)SampleRate;
                float transient = MathF.Sin(2f * MathF.PI * 2200f * t) * MathF.Exp(-t * 320f) * 0.28f;
                float env = MathF.Min(1f, t / 0.0025f) * MathF.Exp(-t * 78f);
                float tone = (MathF.Sin(2f * MathF.PI * 987.77f * t) * 0.52f +
                              MathF.Sin(2f * MathF.PI * 1479.98f * t) * 0.34f) * env * 0.48f;
                float v = MathUtil.Clamp(transient + tone, -0.85f, 0.85f);
                samples[i * 2] = v;
                samples[i * 2 + 1] = v;
            }
            return new DecodedPcmAudio { SampleRate = SampleRate, Channels = 2, Samples = samples };
        }

        /// <summary>
        /// Wave 5 Phase 2: whisper-quiet 14ms detent tick emitted during Look-Pinch-Scrub timeline drag.
        /// </summary>
        public static DecodedPcmAudio SynthesizeUiScrubTick()
        {
            const float dur = 0.015f;
            int frames = (int)(SampleRate * dur);
            var samples = new float[frames * 2];
            for (int i = 0; i < frames; i++)
            {
                float t = i / (float)SampleRate;
                float env = MathF.Min(1f, t / 0.0012f) * MathF.Exp(-t * 260f);
                float v = MathF.Sin(2f * MathF.PI * 1760f * t) * env * 0.22f;
                samples[i * 2] = v;
                samples[i * 2 + 1] = v;
            }
            return new DecodedPcmAudio { SampleRate = SampleRate, Channels = 2, Samples = samples };
        }
    }
}

using System;
using System.Buffers.Binary;
using System.Collections.Generic;
using System.IO;
using System.Text;
using Newtonsoft.Json.Linq;

namespace Lumina.Core
{
    public readonly struct GsseqFrameEntry
    {
        public readonly int Index;
        public readonly int SourceFrame;
        public readonly long Offset;
        public readonly int ByteLength;
        public readonly int? Points;
        public readonly int? Anchors;

        public GsseqFrameEntry(int index, int sourceFrame, long offset, int byteLength, int? points, int? anchors)
        {
            Index = index;
            SourceFrame = sourceFrame;
            Offset = offset;
            ByteLength = byteLength;
            Points = points;
            Anchors = anchors;
        }
    }

    public sealed class GsseqManifest
    {
        public int Version;
        public string Codec;
        public string Name;
        public float Fps;
        public long TotalBytes;
        public GsseqFrameEntry[] Frames = Array.Empty<GsseqFrameEntry>();
        public ActorCalibration ActorCalibration;
    }

    public static class GsseqContainer
    {
        public const uint Magic = 0x51455347u; // "GSEQ" little-endian
        public const uint MaxHeaderBytes = 16u * 1048576u;

        public static GsseqManifest ParseHeader(ReadOnlySpan<byte> prefixWithHeader, long totalFileSize, string fallbackName = "sequence")
        {
            if (prefixWithHeader.Length < 12)
                throw new InvalidDataException("GSSEQ buffer too short.");

            uint magic = BinaryPrimitives.ReadUInt32LittleEndian(prefixWithHeader.Slice(0, 4));
            if (magic != Magic)
                throw new InvalidDataException($"Invalid GSSEQ magic: 0x{magic:X8}");

            uint headerLen = BinaryPrimitives.ReadUInt32LittleEndian(prefixWithHeader.Slice(4, 4));
            if (headerLen < 4 || headerLen > MaxHeaderBytes || 8L + headerLen > totalFileSize)
                throw new InvalidDataException($"Invalid GSSEQ header length: {headerLen}");

            if (prefixWithHeader.Length < 8 + (int)headerLen)
                throw new InvalidDataException("GSSEQ header slice incomplete.");

            string json = Encoding.UTF8.GetString(prefixWithHeader.Slice(8, (int)headerLen));
            var root = JObject.Parse(json);

            int version = root.Value<int?>("version") ?? 0;
            string codec = root.Value<string>("codec") ?? "";
            bool supported =
                (version == 1 && codec == "ply") ||
                (version == 2 && codec == "sog-quantized") ||
                (version == 3 && codec == "i3dv-anchor") ||
                (version == 4 && codec == "chunk-4dv");
            if (!supported)
                throw new InvalidDataException($"Unsupported GSSEQ version/codec: v{version} / '{codec}'.");

            string compression = root.Value<string>("compression") ?? "none";
            if (compression != "none")
                throw new InvalidDataException($"Unsupported GSSEQ compression: {compression}");

            var framesArr = root["frames"] as JArray;
            if (framesArr == null || framesArr.Count == 0)
                throw new InvalidDataException("GSSEQ header has no frames.");

            long dataStart = 8L + headerLen;
            var frames = new GsseqFrameEntry[framesArr.Count];
            for (int i = 0; i < framesArr.Count; i++)
            {
                var f = framesArr[i] as JObject ?? throw new InvalidDataException($"GSSEQ frame {i} is not an object.");
                long offset = f.Value<long?>("offset") ?? -1;
                int byteLength = f.Value<int?>("byteLength") ?? -1;
                if (offset < dataStart || byteLength <= 32 || offset + byteLength > totalFileSize)
                    throw new InvalidDataException($"GSSEQ frame {i} bounds out of range (offset={offset}, len={byteLength}, total={totalFileSize}).");

                int sourceFrame = f.Value<int?>("sourceFrame") ?? i;
                int? points = f.Value<int?>("points");
                int? anchors = f.Value<int?>("anchors");
                frames[i] = new GsseqFrameEntry(i, sourceFrame, offset, byteLength, points, anchors);
            }

            float fps = root.Value<float?>("fps") ?? 25f;
            if (!float.IsFinite(fps) || fps <= 0f) fps = 25f;
            string name = root.Value<string>("name");
            if (string.IsNullOrWhiteSpace(name)) name = fallbackName;

            ActorCalibration cal = null;
            if (root["actorCalibration"] is JObject calObj)
            {
                cal = ParseCalibrationObject(calObj);
            }

            return new GsseqManifest
            {
                Version = version,
                Codec = codec,
                Name = name.Trim(),
                Fps = fps,
                TotalBytes = totalFileSize,
                Frames = frames,
                ActorCalibration = cal
            };
        }

        public static GsseqManifest ParseFromStream(Stream stream, string fallbackName = "sequence", long baseOffset = 0, long? logicalLength = null)
        {
            if (stream == null || !stream.CanRead || !stream.CanSeek)
                throw new ArgumentException("Seekable readable stream required.", nameof(stream));
            if (baseOffset < 0 || baseOffset >= stream.Length)
                throw new ArgumentOutOfRangeException(nameof(baseOffset));

            long maxAvail = stream.Length - baseOffset;
            long totalSize = logicalLength.HasValue ? Math.Min(logicalLength.Value, maxAvail) : maxAvail;
            if (totalSize < 16) throw new InvalidDataException("GSSEQ stream too small.");

            stream.Position = baseOffset;
            byte[] prefix = new byte[8];
            ReadExact(stream, prefix, 0, 8);
            uint magic = BinaryPrimitives.ReadUInt32LittleEndian(prefix.AsSpan(0, 4));
            if (magic != Magic) throw new InvalidDataException("Invalid GSSEQ magic.");
            uint headerLen = BinaryPrimitives.ReadUInt32LittleEndian(prefix.AsSpan(4, 4));
            if (headerLen < 4 || headerLen > MaxHeaderBytes || 8L + headerLen > totalSize)
                throw new InvalidDataException("Invalid GSSEQ header length.");

            byte[] headerBuf = new byte[8 + headerLen];
            Buffer.BlockCopy(prefix, 0, headerBuf, 0, 8);
            ReadExact(stream, headerBuf, 8, (int)headerLen);
            return ParseHeader(headerBuf, totalSize, fallbackName);
        }

        public static DecodedGaussianFrame DecodeFrame(string codec, ReadOnlySpan<byte> payload, bool computeCalibration = false, bool filterIsolated = false, bool usePool = false)
        {
            return codec switch
            {
                "ply" => PlyDecoder.Decode(payload, computeCalibration),
                "sog-quantized" => Sog2Decoder.Decode(payload, computeCalibration, filterIsolated, usePool),
                "chunk-4dv" => Chunk4dvDecoder.Decode(payload, computeCalibration, usePool),
                _ => throw new NotSupportedException($"GSSEQ codec '{codec}' is not yet decoded on CPU/Compute.")
            };
        }

        public static ActorCalibration ParseCalibrationObject(JObject obj)
        {
            static Float3 ReadVec3(JToken tok, Float3 fallback)
            {
                if (tok is JArray arr && arr.Count == 3)
                    return new Float3(arr[0].Value<float>(), arr[1].Value<float>(), arr[2].Value<float>());
                return fallback;
            }

            return new ActorCalibration
            {
                SourceRight = ReadVec3(obj["sourceRight"], new Float3(1f, 0f, 0f)),
                SourceUp = ReadVec3(obj["sourceUp"], new Float3(0f, 1f, 0f)),
                SourceFront = ReadVec3(obj["sourceFront"], new Float3(0f, 0f, 1f)),
                Pivot = ReadVec3(obj["pivot"], new Float3(0f, 0f, 0f)),
                ReferenceHeight = obj.Value<float?>("referenceHeight") ?? 1.6f
            };
        }

        private static void ReadExact(Stream s, byte[] buffer, int offset, int count)
        {
            int readTotal = 0;
            while (readTotal < count)
            {
                int r = s.Read(buffer, offset + readTotal, count - readTotal);
                if (r <= 0) throw new EndOfStreamException("Unexpected end of GSSEQ stream.");
                readTotal += r;
            }
        }
    }
}

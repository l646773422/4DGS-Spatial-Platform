using System;
using System.Buffers;
using System.Buffers.Binary;
using System.IO;
using System.IO.Compression;
using System.Text;
using System.Threading;
using System.Threading.Tasks;

namespace Lumina.Core
{
    /// <summary>
    /// Zero-heap-spike APK/ZIP entry resolver and streaming extractor for multi-hundred-MB .gsseq assets on Android/PICO.
    /// Strategy:
    ///   1. Fast path (0 bytes copied, 0 MiB heap): When an APK entry is STORED uncompressed (default for Unity 6
    ///      StreamingAssets via unityStreamingAssets noCompress), resolves the exact raw file byte offset & length
    ///      inside the APK so SequenceStreamer reads individual frames directly via seekable FileStream!
    ///   2. Fallback path (<= 1 MiB fixed pooled buffer): If an entry is DEFLATED/compressed, streams it out to
    ///      persistentDataPath using a reusable 1 MiB ArrayPool buffer with atomic .tmp -> rename, never loading
    ///      the full .gsseq payload into the managed heap.
    /// </summary>
    public static class GsseqApkSliceResolver
    {
        private const uint EocdSignature = 0x06054b50u;
        private const uint Zip64LocatorSignature = 0x07064b50u;
        private const uint Zip64EocdSignature = 0x06064b50u;
        private const uint CentralDirSignature = 0x02014b50u;
        private const uint LocalHeaderSignature = 0x04034b50u;
        private const ushort MethodStored = 0;

        public const int DefaultStreamBufferBytes = 1024 * 1024; // 1 MiB fixed streaming chunk

        public static bool TryResolveStoredEntrySlice(
            Stream zipStream,
            string entryPath,
            out long dataOffset,
            out long dataLength)
        {
            dataOffset = 0;
            dataLength = 0;
            if (zipStream == null || !zipStream.CanRead || !zipStream.CanSeek || string.IsNullOrWhiteSpace(entryPath))
                return false;

            string target = NormalizeZipEntryName(entryPath);
            int targetByteLen = Encoding.UTF8.GetByteCount(target);
            long fileLen = zipStream.Length;
            if (fileLen < 22) return false;

            int tailLen = (int)Math.Min(fileLen, 65557L);
            long tailStart = fileLen - tailLen;
            byte[] tail = ArrayPool<byte>.Shared.Rent(tailLen);
            try
            {
                zipStream.Position = tailStart;
                ReadExact(zipStream, tail, 0, tailLen);

                int eocdPos = -1;
                for (int i = tailLen - 22; i >= 0; i--)
                {
                    if (BinaryPrimitives.ReadUInt32LittleEndian(tail.AsSpan(i, 4)) == EocdSignature)
                    {
                        ushort commentLen = BinaryPrimitives.ReadUInt16LittleEndian(tail.AsSpan(i + 20, 2));
                        if (i + 22 + commentLen == tailLen)
                        {
                            eocdPos = i;
                            break;
                        }
                    }
                }
                if (eocdPos < 0) return false;

                long entryCount = BinaryPrimitives.ReadUInt16LittleEndian(tail.AsSpan(eocdPos + 10, 2));
                long cdSize = BinaryPrimitives.ReadUInt32LittleEndian(tail.AsSpan(eocdPos + 12, 4));
                long cdOffset = BinaryPrimitives.ReadUInt32LittleEndian(tail.AsSpan(eocdPos + 16, 4));

                // Handle ZIP64 EOCD if present
                if (eocdPos >= 20 &&
                    BinaryPrimitives.ReadUInt32LittleEndian(tail.AsSpan(eocdPos - 20, 4)) == Zip64LocatorSignature)
                {
                    long zip64EocdOffset = (long)BinaryPrimitives.ReadUInt64LittleEndian(tail.AsSpan(eocdPos - 12, 8));
                    if (zip64EocdOffset >= 0 && zip64EocdOffset + 56 <= fileLen)
                    {
                        byte[] z64 = new byte[56];
                        zipStream.Position = zip64EocdOffset;
                        ReadExact(zipStream, z64, 0, 56);
                        if (BinaryPrimitives.ReadUInt32LittleEndian(z64.AsSpan(0, 4)) == Zip64EocdSignature)
                        {
                            entryCount = (long)BinaryPrimitives.ReadUInt64LittleEndian(z64.AsSpan(32, 8));
                            cdSize = (long)BinaryPrimitives.ReadUInt64LittleEndian(z64.AsSpan(40, 8));
                            cdOffset = (long)BinaryPrimitives.ReadUInt64LittleEndian(z64.AsSpan(48, 8));
                        }
                    }
                }

                if (cdOffset < 0 || cdSize <= 0 || cdOffset + cdSize > fileLen) return false;

                long cur = cdOffset;
                long cdEnd = cdOffset + cdSize;
                byte[] hdr = new byte[46];
                for (long idx = 0; idx < entryCount && cur + 46 <= cdEnd; idx++)
                {
                    zipStream.Position = cur;
                    ReadExact(zipStream, hdr, 0, 46);
                    if (BinaryPrimitives.ReadUInt32LittleEndian(hdr.AsSpan(0, 4)) != CentralDirSignature)
                        return false;

                    ushort method = BinaryPrimitives.ReadUInt16LittleEndian(hdr.AsSpan(10, 2));
                    long compSize = BinaryPrimitives.ReadUInt32LittleEndian(hdr.AsSpan(20, 4));
                    long uncompSize = BinaryPrimitives.ReadUInt32LittleEndian(hdr.AsSpan(24, 4));
                    ushort nameLen = BinaryPrimitives.ReadUInt16LittleEndian(hdr.AsSpan(28, 2));
                    ushort extraLen = BinaryPrimitives.ReadUInt16LittleEndian(hdr.AsSpan(30, 2));
                    ushort commentLen = BinaryPrimitives.ReadUInt16LittleEndian(hdr.AsSpan(32, 2));
                    long localHeaderOff = BinaryPrimitives.ReadUInt32LittleEndian(hdr.AsSpan(42, 4));

                    long nextCur = cur + 46 + nameLen + extraLen + commentLen;
                    if (nameLen == targetByteLen)
                    {
                        byte[] nameBytes = new byte[nameLen];
                        ReadExact(zipStream, nameBytes, 0, nameLen);
                        string name = NormalizeZipEntryName(Encoding.UTF8.GetString(nameBytes));
                        if (string.Equals(name, target, StringComparison.OrdinalIgnoreCase))
                        {
                            if (method != MethodStored) return false;

                            if (extraLen > 0 && (uncompSize == 0xFFFFFFFFL || compSize == 0xFFFFFFFFL || localHeaderOff == 0xFFFFFFFFL))
                            {
                                byte[] extra = new byte[extraLen];
                                ReadExact(zipStream, extra, 0, extraLen);
                                ParseZip64Extra(extra, ref uncompSize, ref compSize, ref localHeaderOff);
                            }

                            if (localHeaderOff < 0 || localHeaderOff + 30 > fileLen) return false;
                            byte[] lh = new byte[30];
                            zipStream.Position = localHeaderOff;
                            ReadExact(zipStream, lh, 0, 30);
                            if (BinaryPrimitives.ReadUInt32LittleEndian(lh.AsSpan(0, 4)) != LocalHeaderSignature)
                                return false;

                            ushort lNameLen = BinaryPrimitives.ReadUInt16LittleEndian(lh.AsSpan(26, 2));
                            ushort lExtraLen = BinaryPrimitives.ReadUInt16LittleEndian(lh.AsSpan(28, 2));
                            long payloadStart = localHeaderOff + 30L + lNameLen + lExtraLen;
                            if (payloadStart + uncompSize > fileLen || uncompSize <= 0)
                                return false;

                            dataOffset = payloadStart;
                            dataLength = uncompSize;
                            return true;
                        }
                    }

                    cur = nextCur;
                }
            }
            finally
            {
                ArrayPool<byte>.Shared.Return(tail);
            }

            return false;
        }

        public static bool TryResolveStoredEntrySlice(string zipFilePath, string entryPath, out long dataOffset, out long dataLength)
        {
            dataOffset = 0;
            dataLength = 0;
            if (string.IsNullOrWhiteSpace(zipFilePath) || !File.Exists(zipFilePath)) return false;
            using var fs = new FileStream(zipFilePath, FileMode.Open, FileAccess.Read, FileShare.Read);
            return TryResolveStoredEntrySlice(fs, entryPath, out dataOffset, out dataLength);
        }

        public static async Task<bool> ExtractEntryStreamingAsync(
            string zipFilePath,
            string entryPath,
            string destinationPath,
            int bufferBytes = DefaultStreamBufferBytes,
            CancellationToken ct = default)
        {
            if (string.IsNullOrWhiteSpace(zipFilePath) || !File.Exists(zipFilePath)) return false;
            string target = NormalizeZipEntryName(entryPath);
            int bufSize = Math.Max(65536, Math.Min(bufferBytes, 4 * 1024 * 1024));

            return await Task.Run(() =>
            {
                using var fs = new FileStream(zipFilePath, FileMode.Open, FileAccess.Read, FileShare.Read);
                using var archive = new ZipArchive(fs, ZipArchiveMode.Read, leaveOpen: false);
                ZipArchiveEntry entry = null;
                for (int i = 0; i < archive.Entries.Count; i++)
                {
                    if (string.Equals(NormalizeZipEntryName(archive.Entries[i].FullName), target, StringComparison.OrdinalIgnoreCase))
                    {
                        entry = archive.Entries[i];
                        break;
                    }
                }
                if (entry == null) return false;

                string dir = Path.GetDirectoryName(destinationPath);
                if (!string.IsNullOrEmpty(dir)) Directory.CreateDirectory(dir);
                string tmp = destinationPath + ".tmp";
                byte[] buffer = ArrayPool<byte>.Shared.Rent(bufSize);
                try
                {
                    using (Stream src = entry.Open())
                    using (var dst = new FileStream(tmp, FileMode.Create, FileAccess.Write, FileShare.None, bufSize))
                    {
                        int read;
                        while ((read = src.Read(buffer, 0, bufSize)) > 0)
                        {
                            ct.ThrowIfCancellationRequested();
                            dst.Write(buffer, 0, read);
                        }
                        dst.Flush(flushToDisk: false);
                    }
                    if (File.Exists(destinationPath)) File.Delete(destinationPath);
                    File.Move(tmp, destinationPath);
                    return true;
                }
                catch
                {
                    try { if (File.Exists(tmp)) File.Delete(tmp); } catch { }
                    throw;
                }
                finally
                {
                    ArrayPool<byte>.Shared.Return(buffer);
                }
            }, ct);
        }

        /// <summary>
        /// Extracts the underlying Android APK file path from Unity's jar:file:///.../base.apk!/assets URI.
        /// Used as a secondary fallback when Application.dataPath differs or split APKs are present.
        /// </summary>
        public static bool TryExtractApkPathFromStreamingAssetsUri(string streamingAssetsPath, out string apkPath)
        {
            apkPath = null;
            if (string.IsNullOrWhiteSpace(streamingAssetsPath)) return false;
            string s = streamingAssetsPath.Trim();
            const string prefix = "jar:file://";
            if (!s.StartsWith(prefix, StringComparison.OrdinalIgnoreCase)) return false;
            int bang = s.IndexOf("!/", prefix.Length, StringComparison.Ordinal);
            if (bang <= prefix.Length) return false;
            string rawPath = s.Substring(prefix.Length, bang - prefix.Length);
            if (string.IsNullOrWhiteSpace(rawPath)) return false;
            apkPath = Uri.UnescapeDataString(rawPath);
            return !string.IsNullOrWhiteSpace(apkPath);
        }

        private static string NormalizeZipEntryName(string name)
        {
            return (name ?? "").Replace('\\', '/').TrimStart('/');
        }

        private static void ParseZip64Extra(byte[] extra, ref long uncompSize, ref long compSize, ref long localHeaderOff)
        {
            int pos = 0;
            while (pos + 4 <= extra.Length)
            {
                ushort tag = BinaryPrimitives.ReadUInt16LittleEndian(extra.AsSpan(pos, 2));
                ushort size = BinaryPrimitives.ReadUInt16LittleEndian(extra.AsSpan(pos + 2, 2));
                pos += 4;
                if (pos + size > extra.Length) break;
                if (tag == 0x0001)
                {
                    int p = pos;
                    if (uncompSize == 0xFFFFFFFFL && p + 8 <= pos + size)
                    {
                        uncompSize = (long)BinaryPrimitives.ReadUInt64LittleEndian(extra.AsSpan(p, 8));
                        p += 8;
                    }
                    if (compSize == 0xFFFFFFFFL && p + 8 <= pos + size)
                    {
                        compSize = (long)BinaryPrimitives.ReadUInt64LittleEndian(extra.AsSpan(p, 8));
                        p += 8;
                    }
                    if (localHeaderOff == 0xFFFFFFFFL && p + 8 <= pos + size)
                    {
                        localHeaderOff = (long)BinaryPrimitives.ReadUInt64LittleEndian(extra.AsSpan(p, 8));
                    }
                    break;
                }
                pos += size;
            }
        }

        private static void ReadExact(Stream s, byte[] buf, int offset, int count)
        {
            int total = 0;
            while (total < count)
            {
                int r = s.Read(buf, offset + total, count - total);
                if (r <= 0) throw new EndOfStreamException("Unexpected EOF while reading ZIP/APK stream.");
                total += r;
            }
        }
    }
}

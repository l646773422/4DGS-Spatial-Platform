using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.IO;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using Lumina.Core;
using UnityEngine;
using UnityEngine.Networking;

namespace Lumina.Playback
{
    public readonly struct GsseqLocalSource
    {
        public readonly string FilePath;
        public readonly long BaseOffset;
        public readonly long Length;
        public readonly string Strategy;

        public bool IsValid => !string.IsNullOrEmpty(FilePath) && Length > 16;

        public GsseqLocalSource(string filePath, long baseOffset, long length, string strategy)
        {
            FilePath = filePath;
            BaseOffset = baseOffset;
            Length = length;
            Strategy = strategy ?? "";
        }
    }

    /// <summary>
    /// Unified cross-platform offline + optional LAN asset store for PC Standalone, Unity Editor, and Android/PICO.
    /// Priority order:
    ///   1. StreamingAssets/LuminaBundle (direct File IO on PC/Editor; zero-heap APK STORED slice or 1 MiB streaming
    ///      persistentDataPath cache on Android jar:file:// — NEVER loads large .gsseq files into managed byte[])
    ///   2. Local repo root dev fallback (ar/... or dist/...) on PC/Editor when running inside repo
    ///   3. Optional LAN server (ONLY when LanClient.IsReachable is true; zero blocking when offline)
    /// </summary>
    public sealed class LuminaAssetStore
    {
        public LuminaBundleManifest Manifest { get; private set; }
        public bool HasOfflineBundle => Manifest != null && Manifest.Shows.Count > 0;
        public string LocalRepoRoot { get; }
        public string BundleRootUri { get; }
        public string AndroidCacheRoot { get; private set; }
        public bool UsesJarStreamingAssets { get; }
        public string LastGsseqResolveFailureReason { get; private set; } = "";

        private readonly ConcurrentDictionary<string, Task<string>> _extractInFlight =
            new ConcurrentDictionary<string, Task<string>>(StringComparer.OrdinalIgnoreCase);

        public LuminaAssetStore(string localRepoRoot)
        {
            LocalRepoRoot = localRepoRoot;
            string sa = Application.streamingAssetsPath ?? "";
            UsesJarStreamingAssets = sa.IndexOf("://", StringComparison.Ordinal) >= 0;
            BundleRootUri = UsesJarStreamingAssets
                ? $"{sa.TrimEnd('/')}/{LuminaBundleManifest.BundleFolderName}"
                : Path.Combine(sa, LuminaBundleManifest.BundleFolderName);
        }

        public async Task<bool> InitializeAsync(CancellationToken ct = default)
        {
            try
            {
                string manifestJson = null;
                if (UsesJarStreamingAssets)
                {
                    byte[] bytes = await ReadStreamingAssetViaWebRequestAsync(
                        $"{BundleRootUri}/{LuminaBundleManifest.ManifestFileName}", ct);
                    if (bytes != null && bytes.Length > 2)
                        manifestJson = Encoding.UTF8.GetString(bytes);
                }
                else
                {
                    string manifestPath = Path.Combine(BundleRootUri, LuminaBundleManifest.ManifestFileName);
                    if (File.Exists(manifestPath))
                        manifestJson = await Task.Run(() => File.ReadAllText(manifestPath, Encoding.UTF8), ct);
                }

                if (string.IsNullOrWhiteSpace(manifestJson))
                {
                    Manifest = null;
                    return false;
                }

                Manifest = LuminaBundleManifest.ParseJson(manifestJson);
                if (UsesJarStreamingAssets)
                {
                    string hashTag = string.IsNullOrWhiteSpace(Manifest.ManifestHash)
                        ? "v1"
                        : Manifest.ManifestHash.Substring(0, Math.Min(16, Manifest.ManifestHash.Length));
                    string cacheParent = Path.Combine(Application.persistentDataPath, LuminaBundleManifest.BundleFolderName);
                    AndroidCacheRoot = Path.Combine(cacheParent, hashTag);
                    Directory.CreateDirectory(AndroidCacheRoot);
                    PruneStaleAndroidCacheFolders(cacheParent, hashTag);
                }

                Debug.Log($"[Lumina.Bundle] Loaded offline LuminaBundle manifest ({Manifest.Shows.Count} shows, {Manifest.Files.Count} files, {Manifest.TotalBytes / (1024f * 1024f):F1} MiB, jar={UsesJarStreamingAssets})");
                return true;
            }
            catch (OperationCanceledException)
            {
                return false;
            }
            catch (Exception ex)
            {
                Debug.LogWarning($"[Lumina.Bundle] Offline bundle manifest unavailable: {ex.Message}");
                Manifest = null;
                return false;
            }
        }

        public List<RemoteShowSummary> BuildBundledShowList()
        {
            var list = new List<RemoteShowSummary>();
            if (Manifest == null) return list;
            for (int i = 0; i < Manifest.Shows.Count; i++)
            {
                var s = Manifest.Shows[i];
                list.Add(new RemoteShowSummary
                {
                    Id = s.Id,
                    Title = s.Title,
                    StageId = s.StageId,
                    IsDefault = s.IsDefault
                });
            }
            return list;
        }

        public async Task<byte[]> ReadBytesAsync(string relPath, LuminaLanClient lanClient, CancellationToken ct = default)
        {
            string norm = LuminaBundleManifest.NormalizeRelPath(relPath);
            if (string.IsNullOrEmpty(norm)) return null;

            // 1. Offline StreamingAssets/LuminaBundle (O(1) manifest check -> zero wasted IO on absent files)
            if (Manifest != null && Manifest.TryGetFile(norm, out var entry))
            {
                byte[] bundled = await ReadFromBundleAsync(norm, entry, ct);
                if (bundled != null) return bundled;
            }

            // 2. Local repo root dev fallback (PC / Editor inside repo)
            if (!string.IsNullOrEmpty(LocalRepoRoot))
            {
                string diskPath = Path.Combine(LocalRepoRoot, norm.Replace('/', Path.DirectorySeparatorChar));
                if (File.Exists(diskPath))
                {
                    return await Task.Run(() => File.ReadAllBytes(diskPath), ct);
                }
            }

            // 3. Optional LAN server (ONLY if circuit breaker indicates LAN is reachable)
            if (lanClient != null && lanClient.IsReachable)
            {
                try
                {
                    return await lanClient.GetBytesAsync("/" + norm, ct);
                }
                catch (OperationCanceledException)
                {
                    throw;
                }
                catch
                {
                    return null;
                }
            }

            return null;
        }

        public async Task<string> ReadStringAsync(string relPath, LuminaLanClient lanClient, CancellationToken ct = default)
        {
            byte[] bytes = await ReadBytesAsync(relPath, lanClient, ct);
            if (bytes == null || bytes.Length == 0) return null;
            // Strip UTF-8 BOM if present
            int offset = (bytes.Length >= 3 && bytes[0] == 0xEF && bytes[1] == 0xBB && bytes[2] == 0xBF) ? 3 : 0;
            return Encoding.UTF8.GetString(bytes, offset, bytes.Length - offset);
        }

        public bool TryResolveLocalDiskPath(string relPath, out string fullPath)
        {
            fullPath = null;
            string norm;
            try { norm = LuminaBundleManifest.NormalizeRelPath(relPath); }
            catch { return false; }

            if (Manifest != null && Manifest.TryGetFile(norm, out var entry))
            {
                if (!UsesJarStreamingAssets)
                {
                    string p = Path.Combine(BundleRootUri, norm.Replace('/', Path.DirectorySeparatorChar));
                    if (File.Exists(p))
                    {
                        fullPath = p;
                        return true;
                    }
                }
                else if (!string.IsNullOrEmpty(AndroidCacheRoot))
                {
                    string cached = Path.Combine(AndroidCacheRoot, norm.Replace('/', Path.DirectorySeparatorChar));
                    if (File.Exists(cached) && (entry.Bytes <= 0 || new FileInfo(cached).Length == entry.Bytes))
                    {
                        fullPath = cached;
                        return true;
                    }
                }
            }

            if (!string.IsNullOrEmpty(LocalRepoRoot))
            {
                string p = Path.Combine(LocalRepoRoot, norm.Replace('/', Path.DirectorySeparatorChar));
                if (File.Exists(p))
                {
                    fullPath = p;
                    return true;
                }
            }

            return false;
        }

        private async Task<byte[]> ReadFromBundleAsync(string normPath, LuminaBundleFileEntry entry, CancellationToken ct)
        {
            if (!UsesJarStreamingAssets)
            {
                string diskPath = Path.Combine(BundleRootUri, normPath.Replace('/', Path.DirectorySeparatorChar));
                if (!File.Exists(diskPath)) return null;
                return await Task.Run(() => File.ReadAllBytes(diskPath), ct);
            }

            // Android APK jar:file:// -> extract once into persistentDataPath/LuminaBundle/<hash>/ and read locally thereafter
            if (!string.IsNullOrEmpty(AndroidCacheRoot))
            {
                string cachedPath = Path.Combine(AndroidCacheRoot, normPath.Replace('/', Path.DirectorySeparatorChar));
                if (File.Exists(cachedPath) && (entry.Bytes <= 0 || new FileInfo(cachedPath).Length == entry.Bytes))
                {
                    return await Task.Run(() => File.ReadAllBytes(cachedPath), ct);
                }

                string extractedPath = await EnsureAndroidCachedFileAsync(normPath, cachedPath, entry, ct);
                if (!string.IsNullOrEmpty(extractedPath) && File.Exists(extractedPath))
                {
                    return await Task.Run(() => File.ReadAllBytes(extractedPath), ct);
                }
            }

            string uri = $"{BundleRootUri}/{normPath}";
            return await ReadStreamingAssetViaWebRequestAsync(uri, ct);
        }

        /// <summary>
        /// Resolves a large .gsseq asset as a seekable local FileStream source (file path + optional byte offset slice)
        /// WITHOUT ever allocating the entire file on the managed heap (anti-OOM for 1.1 GB+ .gsseq on Android/PICO).
        /// </summary>
        public async Task<GsseqLocalSource> ResolveGsseqSourceAsync(string relPath, string distFileName, CancellationToken ct = default)
        {
            LastGsseqResolveFailureReason = "";
            string norm = LuminaBundleManifest.NormalizeRelPath(relPath);
            LuminaBundleFileEntry entry = null;
            bool inManifest = !string.IsNullOrEmpty(norm) && Manifest != null && Manifest.TryGetFile(norm, out entry);
            if (inManifest)
            {
                if (!UsesJarStreamingAssets)
                {
                    string diskPath = Path.Combine(BundleRootUri, norm.Replace('/', Path.DirectorySeparatorChar));
                    if (File.Exists(diskPath))
                    {
                        long len = new FileInfo(diskPath).Length;
                        return new GsseqLocalSource(diskPath, 0L, len, "streaming-assets-disk");
                    }
                    LastGsseqResolveFailureReason = $"bundle-disk-missing:{norm}";
                }
                else
                {
                    // Android APK fast path 1: existing persistentDataPath cache hit (0 bytes copied)
                    if (!string.IsNullOrEmpty(AndroidCacheRoot))
                    {
                        string cachedPath = Path.Combine(AndroidCacheRoot, norm.Replace('/', Path.DirectorySeparatorChar));
                        if (File.Exists(cachedPath) && (entry.Bytes <= 0 || new FileInfo(cachedPath).Length == entry.Bytes))
                        {
                            return new GsseqLocalSource(cachedPath, 0L, new FileInfo(cachedPath).Length, "android-persistent-cache");
                        }
                    }

                    // Android APK fast path 2: direct zero-copy FileStream slice on uncompressed (STORED) APK entry.
                    // Check both Application.dataPath and the APK path embedded in jar:file://.../base.apk!/assets.
                    string apkEntry = $"assets/{LuminaBundleManifest.BundleFolderName}/{norm}";
                    string apkPath = ResolveAndroidApkPath();
                    if (!string.IsNullOrEmpty(apkPath) && File.Exists(apkPath))
                    {
                        var slice = await Task.Run(() =>
                            GsseqApkSliceResolver.TryResolveStoredEntrySlice(apkPath, apkEntry, out long off, out long len)
                                ? (ok: true, off, len)
                                : (ok: false, off: 0L, len: 0L), ct);
                        if (slice.ok && slice.len > 16)
                        {
                            Debug.Log($"[Lumina.Bundle] Android zero-copy APK STORED slice: {norm} (offset={slice.off}, {slice.len / (1024f * 1024f):F1} MiB)");
                            return new GsseqLocalSource(apkPath, slice.off, slice.len, "android-apk-stored-slice");
                        }

                        // Android fallback 3: streaming 1 MiB fixed-buffer extraction from APK ZipArchive -> persistentDataPath
                        if (!string.IsNullOrEmpty(AndroidCacheRoot))
                        {
                            string cachedPath = Path.Combine(AndroidCacheRoot, norm.Replace('/', Path.DirectorySeparatorChar));
                            string extracted = await EnsureAndroidStreamedFileAsync(norm, apkPath, apkEntry, cachedPath, entry, ct);
                            if (!string.IsNullOrEmpty(extracted) && File.Exists(extracted))
                            {
                                return new GsseqLocalSource(extracted, 0L, new FileInfo(extracted).Length, "android-zip-stream-cache");
                            }
                        }
                    }

                    // Android fallback 4: native DownloadHandlerFile streaming directly to disk (0 managed heap byte[])
                    if (!string.IsNullOrEmpty(AndroidCacheRoot))
                    {
                        string cachedPath = Path.Combine(AndroidCacheRoot, norm.Replace('/', Path.DirectorySeparatorChar));
                        string downloaded = await StreamStreamingAssetToDiskViaDownloadHandlerAsync($"{BundleRootUri}/{norm}", cachedPath, entry, ct);
                        if (!string.IsNullOrEmpty(downloaded) && File.Exists(downloaded))
                        {
                            return new GsseqLocalSource(downloaded, 0L, new FileInfo(downloaded).Length, "android-download-handler-file");
                        }
                    }

                    LastGsseqResolveFailureReason = string.IsNullOrEmpty(apkPath)
                        ? "android-apk-path-unavailable"
                        : $"android-apk-entry-unreadable:{apkEntry}";
                }
            }
            else
            {
                LastGsseqResolveFailureReason = Manifest == null
                    ? "missing-offline-bundle-manifest"
                    : $"gsseq-missing-in-bundle-manifest:{norm}";
            }

            // Dev/Editor PC fallback: local repo root or main dist/ directory
            if (!string.IsNullOrEmpty(LocalRepoRoot))
            {
                if (!string.IsNullOrEmpty(norm))
                {
                    string p1 = Path.Combine(LocalRepoRoot, norm.Replace('/', Path.DirectorySeparatorChar));
                    if (File.Exists(p1))
                    {
                        LastGsseqResolveFailureReason = "";
                        return new GsseqLocalSource(p1, 0L, new FileInfo(p1).Length, "local-repo-rel");
                    }
                }
                if (!string.IsNullOrWhiteSpace(distFileName))
                {
                    string p2 = Path.Combine(LocalRepoRoot, "dist", distFileName);
                    if (File.Exists(p2))
                    {
                        LastGsseqResolveFailureReason = "";
                        return new GsseqLocalSource(p2, 0L, new FileInfo(p2).Length, "local-repo-dist");
                    }
                }
            }

            return default;
        }

        private static string ResolveAndroidApkPath()
        {
            string dataPath = Application.dataPath;
            if (!string.IsNullOrEmpty(dataPath) && File.Exists(dataPath))
                return dataPath;
            if (GsseqApkSliceResolver.TryExtractApkPathFromStreamingAssetsUri(Application.streamingAssetsPath, out string uriApk) &&
                File.Exists(uriApk))
                return uriApk;
            return dataPath;
        }

        private Task<string> EnsureAndroidStreamedFileAsync(
            string normPath,
            string apkPath,
            string apkEntry,
            string cachedPath,
            LuminaBundleFileEntry entry,
            CancellationToken ct)
        {
            return _extractInFlight.GetOrAdd(normPath, key => ExtractAndroidStreamedOneAsync(key, apkPath, apkEntry, cachedPath, ct));
        }

        private async Task<string> ExtractAndroidStreamedOneAsync(
            string normPath,
            string apkPath,
            string apkEntry,
            string cachedPath,
            CancellationToken ct)
        {
            try
            {
                bool ok = await GsseqApkSliceResolver.ExtractEntryStreamingAsync(
                    apkPath, apkEntry, cachedPath, GsseqApkSliceResolver.DefaultStreamBufferBytes, ct);
                return ok ? cachedPath : null;
            }
            finally
            {
                _extractInFlight.TryRemove(normPath, out _);
            }
        }

        private async Task<string> StreamStreamingAssetToDiskViaDownloadHandlerAsync(
            string uri,
            string cachedPath,
            LuminaBundleFileEntry entry,
            CancellationToken ct)
        {
            string dir = Path.GetDirectoryName(cachedPath);
            if (!string.IsNullOrEmpty(dir)) Directory.CreateDirectory(dir);
            string tmp = cachedPath + ".tmp";

            using var req = new UnityWebRequest(uri, UnityWebRequest.kHttpVerbGET);
            req.downloadHandler = new DownloadHandlerFile(tmp) { removeFileOnAbort = true };
            var op = req.SendWebRequest();
            while (!op.isDone)
            {
                if (ct.IsCancellationRequested)
                {
                    req.Abort();
                    ct.ThrowIfCancellationRequested();
                }
                await Task.Yield();
            }
            if (req.result != UnityWebRequest.Result.Success || !File.Exists(tmp))
            {
                Debug.LogWarning($"[Lumina.Bundle] DownloadHandlerFile failed ({uri}): {req.error}");
                try { if (File.Exists(tmp)) File.Delete(tmp); } catch { }
                return null;
            }
            if (File.Exists(cachedPath)) File.Delete(cachedPath);
            File.Move(tmp, cachedPath);
            return cachedPath;
        }

        private static void PruneStaleAndroidCacheFolders(string cacheParent, string keepHashTag)
        {
            try
            {
                if (!Directory.Exists(cacheParent)) return;
                foreach (string dir in Directory.GetDirectories(cacheParent))
                {
                    string name = Path.GetFileName(dir);
                    if (!string.Equals(name, keepHashTag, StringComparison.OrdinalIgnoreCase))
                    {
                        try { Directory.Delete(dir, recursive: true); } catch { }
                    }
                }
            }
            catch { }
        }

        private Task<string> EnsureAndroidCachedFileAsync(string normPath, string cachedPath, LuminaBundleFileEntry entry, CancellationToken ct)
        {
            return _extractInFlight.GetOrAdd(normPath, _ => ExtractOneAndroidFileAsync(normPath, cachedPath, entry, ct));
        }

        private async Task<string> ExtractOneAndroidFileAsync(string normPath, string cachedPath, LuminaBundleFileEntry entry, CancellationToken ct)
        {
            try
            {
                string uri = $"{BundleRootUri}/{normPath}";
                byte[] bytes = await ReadStreamingAssetViaWebRequestAsync(uri, ct);
                if (bytes == null || bytes.Length == 0) return null;

                await Task.Run(() =>
                {
                    string dir = Path.GetDirectoryName(cachedPath);
                    if (!string.IsNullOrEmpty(dir)) Directory.CreateDirectory(dir);
                    string tmp = cachedPath + ".tmp";
                    File.WriteAllBytes(tmp, bytes);
                    if (File.Exists(cachedPath)) File.Delete(cachedPath);
                    File.Move(tmp, cachedPath);
                }, ct);
                return cachedPath;
            }
            finally
            {
                _extractInFlight.TryRemove(normPath, out _);
            }
        }

        private static async Task<byte[]> ReadStreamingAssetViaWebRequestAsync(string uri, CancellationToken ct)
        {
            using var req = UnityWebRequest.Get(uri);
            var op = req.SendWebRequest();
            while (!op.isDone)
            {
                if (ct.IsCancellationRequested)
                {
                    req.Abort();
                    ct.ThrowIfCancellationRequested();
                }
                await Task.Yield();
            }
            if (req.result != UnityWebRequest.Result.Success)
            {
                Debug.LogWarning($"[Lumina.Bundle] StreamingAsset read failed ({uri}): {req.error}");
                return null;
            }
            return req.downloadHandler?.data;
        }
    }
}

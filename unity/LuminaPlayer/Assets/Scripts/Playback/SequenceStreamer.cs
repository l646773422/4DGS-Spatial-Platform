using System;
using System.Buffers;
using System.Collections.Concurrent;
using System.IO;
using System.Threading;
using System.Threading.Tasks;
using Lumina.Core;

namespace Lumina.Playback
{
    /// <summary>
    /// High-throughput asynchronous frame prefetcher for .gsseq v1 (PLY), v2 (SOG2), and v4 (4DV1).
    /// Uses a generous sliding prefetch window (28 frames for Wi-Fi LAN), bounded concurrency,
    /// ArrayPool-backed zero-GC reads, and best-available frame selection so decoded frames
    /// never get dropped or evicted before display even over variable Wi-Fi.
    /// </summary>
    public sealed class SequenceStreamer : IDisposable
    {
        public GsseqManifest Manifest { get; }
        public ActorCalibration Calibration { get; private set; }

        private readonly string _localFilePath;
        private readonly long _baseOffset;
        private readonly LuminaLanClient _lanClient;
        private readonly string _remoteUrl;
        private readonly int _prefetchAhead;
        private readonly bool _filterIsolated;
        private readonly ConcurrentDictionary<int, DecodedGaussianFrame> _cache = new ConcurrentDictionary<int, DecodedGaussianFrame>();
        private readonly ConcurrentDictionary<int, byte> _inFlight = new ConcurrentDictionary<int, byte>();
        private readonly SemaphoreSlim _concurrencyGate = new SemaphoreSlim(6, 6);
        private readonly CancellationTokenSource _cts = new CancellationTokenSource();
        private readonly object _fileLock = new object();
        private FileStream _stream;
        private int _loggedErrors;
        private volatile int _latestRequestedFrame;

        public int CachedFrameCount => _cache.Count;
        public int InFlightCount => _inFlight.Count;

        public SequenceStreamer(GsseqManifest manifest, string localFilePath, int prefetchAhead = 16, bool filterIsolated = false, long baseOffset = 0)
        {
            Manifest = manifest ?? throw new ArgumentNullException(nameof(manifest));
            _localFilePath = localFilePath;
            _baseOffset = Math.Max(0L, baseOffset);
            _prefetchAhead = Math.Max(4, prefetchAhead);
            _filterIsolated = filterIsolated;
            Calibration = manifest.ActorCalibration;
            _stream = new FileStream(_localFilePath, FileMode.Open, FileAccess.Read, FileShare.Read);
        }

        public static int RecommendPrefetchAhead(GsseqManifest manifest, bool isMobile, bool isRemote = false)
        {
            if (isRemote) return isMobile ? 10 : 20;
            if (manifest != null && string.Equals(manifest.Codec, "sog-quantized", StringComparison.OrdinalIgnoreCase))
                return isMobile ? 4 : 8;
            return isMobile ? 10 : 16;
        }

        public SequenceStreamer(GsseqManifest manifest, LuminaLanClient lanClient, string remoteUrl, int prefetchAhead = 28, bool filterIsolated = false)
        {
            Manifest = manifest ?? throw new ArgumentNullException(nameof(manifest));
            _lanClient = lanClient ?? throw new ArgumentNullException(nameof(lanClient));
            _remoteUrl = remoteUrl;
            _prefetchAhead = Math.Max(6, prefetchAhead);
            _filterIsolated = filterIsolated;
            Calibration = manifest.ActorCalibration;
        }

        public bool TryGetFrame(int frameIndex, out DecodedGaussianFrame frame)
        {
            int count = Manifest.Frames.Length;
            int idx = ((frameIndex % count) + count) % count;

            SchedulePrefetch(idx);
            PruneCache(idx);

            return _cache.TryGetValue(idx, out frame);
        }

        /// <summary>
        /// Always keeps prefetching ahead of targetFrame and returns the closest newly ready frame
        /// (exact targetFrame first, otherwise up to 10 frames behind targetFrame that are newer than
        /// lastUploadedFrame, or 1 frame ahead) so Wi-Fi/CPU jitter never freezes the dancer on frame 0.
        /// </summary>
        public bool TryGetBestAvailableFrame(int targetFrame, int lastUploadedFrame, out int actualFrame, out DecodedGaussianFrame frame)
        {
            int count = Manifest.Frames.Length;
            int idx = ((targetFrame % count) + count) % count;

            SchedulePrefetch(idx);
            PruneCache(idx);

            if (_cache.TryGetValue(idx, out frame))
            {
                actualFrame = idx;
                return true;
            }

            // Look backward up to 10 frames for the most recent ready frame that we haven't already shown
            int maxBack = Math.Min(10, count - 1);
            for (int back = 1; back <= maxBack; back++)
            {
                int cand = (idx - back + count) % count;
                if (cand == lastUploadedFrame) break;
                if (_cache.TryGetValue(cand, out frame))
                {
                    actualFrame = cand;
                    return true;
                }
            }

            // Check 1-2 frames ahead if available
            for (int fwd = 1; fwd <= 2 && fwd < count; fwd++)
            {
                int cand = (idx + fwd) % count;
                if (cand == lastUploadedFrame) continue;
                if (_cache.TryGetValue(cand, out frame))
                {
                    actualFrame = cand;
                    return true;
                }
            }

            actualFrame = lastUploadedFrame;
            frame = null;
            return false;
        }

        public async Task<DecodedGaussianFrame> LoadFrameImmediateAsync(int frameIndex, CancellationToken ct = default)
        {
            int count = Manifest.Frames.Length;
            int idx = ((frameIndex % count) + count) % count;

            using var linkedCts = ct.CanBeCanceled
                ? CancellationTokenSource.CreateLinkedTokenSource(_cts.Token, ct)
                : null;
            CancellationToken effectiveCt = linkedCts != null ? linkedCts.Token : _cts.Token;

            // Always derive canonical floor-grounded Calibration from frame 0 when the container has no explicit calibration,
            // even when jumping directly to frame 143 during a frame-synced actor swap.
            if (Calibration == null && idx != 0)
            {
                DecodedGaussianFrame f0 = await DecodeFrameInternalAsync(0, effectiveCt, forceCalibration: true);
                if (f0.Calibration != null) Calibration = f0.Calibration;
                f0.Dispose();
            }

            if (_cache.TryGetValue(idx, out var cached)) return cached;

            DecodedGaussianFrame decoded = await DecodeFrameInternalAsync(idx, effectiveCt, forceCalibration: Calibration == null);
            _cache[idx] = decoded;
            if (Calibration == null && decoded.Calibration != null)
                Calibration = decoded.Calibration;
            SchedulePrefetch(idx);
            return decoded;
        }

        public async Task PrebufferAsync(int startFrame, int countToBuffer, CancellationToken ct)
        {
            int total = Manifest.Frames.Length;
            int targetCount = Math.Min(countToBuffer, total);
            SchedulePrefetch(startFrame);
            var sw = System.Diagnostics.Stopwatch.StartNew();
            while (!ct.IsCancellationRequested && sw.ElapsedMilliseconds < 2200)
            {
                int ready = 0;
                for (int i = 0; i < targetCount; i++)
                {
                    if (_cache.ContainsKey((startFrame + i) % total)) ready++;
                }
                if (ready >= targetCount) break;
                await Task.Delay(25, ct);
            }
        }

        public void SchedulePrefetch(int currentIdx)
        {
            int total = Manifest.Frames.Length;
            int start = ((currentIdx % total) + total) % total;
            _latestRequestedFrame = start;
            int window = Math.Min(_prefetchAhead, total);
            for (int offset = 0; offset < window; offset++)
            {
                int target = (start + offset) % total;
                if (_cache.ContainsKey(target)) continue;
                if (!_inFlight.TryAdd(target, 0)) continue;

                _ = Task.Run(async () =>
                {
                    bool entered = false;
                    try
                    {
                        await _concurrencyGate.WaitAsync(_cts.Token);
                        entered = true;
                        if (_cts.IsCancellationRequested || _cache.ContainsKey(target)) return;

                        // Drop stale queued frames that already fell far behind playback while waiting for Wi-Fi
                        int latest = _latestRequestedFrame;
                        int aheadDist = (target - latest + total) % total;
                        if (aheadDist > _prefetchAhead + 2 && aheadDist < total - 4) return;

                        DecodedGaussianFrame decoded = await DecodeFrameInternalAsync(target, _cts.Token);
                        if (!_cts.IsCancellationRequested)
                        {
                            _cache[target] = decoded;
                            if (Calibration == null && decoded.Calibration != null)
                                Calibration = decoded.Calibration;
                        }
                        else
                        {
                            decoded.Dispose();
                        }
                    }
                    catch (OperationCanceledException) { }
                    catch (Exception ex)
                    {
                        int n = Interlocked.Increment(ref _loggedErrors);
#if UNITY_5_3_OR_NEWER
                        if (n <= 5)
                            UnityEngine.Debug.LogWarning($"[Lumina.GSSEQ] Frame {target} fetch/decode error #{n}: {ex.Message}");
#else
                        _ = ex;
#endif
                    }
                    finally
                    {
                        if (entered) _concurrencyGate.Release();
                        _inFlight.TryRemove(target, out _);
                    }
                }, _cts.Token);
            }
        }

        private void PruneCache(int currentIdx)
        {
            int total = Manifest.Frames.Length;
            int maxCached = _prefetchAhead + 10;
            if (_cache.Count <= maxCached) return;

            foreach (int key in _cache.Keys)
            {
                int dist = (key - currentIdx + total) % total;
                // Keep [-8 .. +prefetchAhead+2] safe from eviction while capping mobile RAM cleanly
                if (dist > _prefetchAhead + 2 && dist < total - 8)
                {
                    if (_cache.TryRemove(key, out var evicted))
                        evicted.Dispose();
                }
            }
        }

        private async Task<DecodedGaussianFrame> DecodeFrameInternalAsync(int frameIdx, CancellationToken ct, bool forceCalibration = false)
        {
            GsseqFrameEntry entry = Manifest.Frames[frameIdx];
            bool needCal = forceCalibration || (Calibration == null && frameIdx == 0);

            if (_stream != null)
            {
                byte[] rented = ArrayPool<byte>.Shared.Rent(entry.ByteLength);
                try
                {
                    lock (_fileLock)
                    {
                        _stream.Position = _baseOffset + entry.Offset;
                        int read = 0;
                        while (read < entry.ByteLength)
                        {
                            int r = _stream.Read(rented, read, entry.ByteLength - read);
                            if (r <= 0) throw new EndOfStreamException("GSSEQ local frame read truncated.");
                            read += r;
                        }
                    }
                    return GsseqContainer.DecodeFrame(Manifest.Codec, new ReadOnlySpan<byte>(rented, 0, entry.ByteLength), needCal, _filterIsolated, usePool: true);
                }
                finally
                {
                    ArrayPool<byte>.Shared.Return(rented);
                }
            }
            else
            {
                var (data, _) = await _lanClient.GetRangeAsync(_remoteUrl, entry.Offset, entry.Offset + entry.ByteLength - 1, ct);
                return GsseqContainer.DecodeFrame(Manifest.Codec, data, needCal, _filterIsolated, usePool: true);
            }
        }

        public void Dispose()
        {
            _cts.Cancel();
            _cts.Dispose();
            lock (_fileLock)
            {
                _stream?.Dispose();
                _stream = null;
            }
            foreach (var kv in _cache) kv.Value.Dispose();
            _cache.Clear();
            _inFlight.Clear();
            _concurrencyGate.Dispose();
        }
    }
}

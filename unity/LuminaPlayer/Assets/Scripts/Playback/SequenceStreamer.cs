using System;
using System.Collections.Concurrent;
using System.IO;
using System.Threading;
using System.Threading.Tasks;
using Lumina.Core;

namespace Lumina.Playback
{
    /// <summary>
    /// Asynchronous frame prefetcher for .gsseq v1 (PLY), v2 (SOG2), and v4 (4DV1).
    /// Supports both local FileStream (zero-latency offline PICO playback) and HTTP Range streaming.
    /// </summary>
    public sealed class SequenceStreamer : IDisposable
    {
        public GsseqManifest Manifest { get; }
        public ActorCalibration Calibration { get; private set; }

        private readonly string _localFilePath;
        private readonly LuminaLanClient _lanClient;
        private readonly string _remoteUrl;
        private readonly int _prefetchAhead;
        private readonly bool _filterIsolated;
        private readonly ConcurrentDictionary<int, DecodedGaussianFrame> _cache = new ConcurrentDictionary<int, DecodedGaussianFrame>();
        private readonly ConcurrentDictionary<int, byte> _inFlight = new ConcurrentDictionary<int, byte>();
        private readonly CancellationTokenSource _cts = new CancellationTokenSource();
        private readonly object _fileLock = new object();
        private FileStream _stream;

        public SequenceStreamer(GsseqManifest manifest, string localFilePath, int prefetchAhead = 5, bool filterIsolated = false)
        {
            Manifest = manifest ?? throw new ArgumentNullException(nameof(manifest));
            _localFilePath = localFilePath;
            _prefetchAhead = Math.Max(1, prefetchAhead);
            _filterIsolated = filterIsolated;
            Calibration = manifest.ActorCalibration;
            _stream = new FileStream(_localFilePath, FileMode.Open, FileAccess.Read, FileShare.Read);
        }

        public SequenceStreamer(GsseqManifest manifest, LuminaLanClient lanClient, string remoteUrl, int prefetchAhead = 4, bool filterIsolated = false)
        {
            Manifest = manifest ?? throw new ArgumentNullException(nameof(manifest));
            _lanClient = lanClient ?? throw new ArgumentNullException(nameof(lanClient));
            _remoteUrl = remoteUrl;
            _prefetchAhead = Math.Max(1, prefetchAhead);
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

        public async Task<DecodedGaussianFrame> LoadFrameImmediateAsync(int frameIndex)
        {
            int count = Manifest.Frames.Length;
            int idx = ((frameIndex % count) + count) % count;
            if (_cache.TryGetValue(idx, out var cached)) return cached;

            DecodedGaussianFrame decoded = await DecodeFrameInternalAsync(idx, _cts.Token);
            _cache[idx] = decoded;
            if (Calibration == null && decoded.Calibration != null)
                Calibration = decoded.Calibration;
            SchedulePrefetch(idx);
            return decoded;
        }

        private void SchedulePrefetch(int currentIdx)
        {
            int total = Manifest.Frames.Length;
            int window = Math.Min(_prefetchAhead, total);
            for (int offset = 0; offset < window; offset++)
            {
                int target = (currentIdx + offset) % total;
                if (_cache.ContainsKey(target)) continue;
                if (!_inFlight.TryAdd(target, 0)) continue;

                _ = Task.Run(async () =>
                {
                    try
                    {
                        DecodedGaussianFrame decoded = await DecodeFrameInternalAsync(target, _cts.Token);
                        if (!_cts.IsCancellationRequested)
                        {
                            _cache[target] = decoded;
                            if (Calibration == null && decoded.Calibration != null)
                                Calibration = decoded.Calibration;
                        }
                    }
                    catch
                    {
                        // Swallow transient fetch errors so playback keeps advancing
                    }
                    finally
                    {
                        _inFlight.TryRemove(target, out _);
                    }
                }, _cts.Token);
            }
        }

        private void PruneCache(int currentIdx)
        {
            int total = Manifest.Frames.Length;
            int maxCached = _prefetchAhead + 3;
            if (_cache.Count <= maxCached) return;

            foreach (int key in _cache.Keys)
            {
                int dist = (key - currentIdx + total) % total;
                if (dist > _prefetchAhead + 1 && dist < total - 1)
                {
                    if (_cache.TryRemove(key, out var evicted))
                        evicted.Dispose();
                }
            }
        }

        private async Task<DecodedGaussianFrame> DecodeFrameInternalAsync(int frameIdx, CancellationToken ct)
        {
            GsseqFrameEntry entry = Manifest.Frames[frameIdx];
            byte[] payload;
            if (_stream != null)
            {
                payload = new byte[entry.ByteLength];
                lock (_fileLock)
                {
                    _stream.Position = entry.Offset;
                    int read = 0;
                    while (read < entry.ByteLength)
                    {
                        int r = _stream.Read(payload, read, entry.ByteLength - read);
                        if (r <= 0) throw new EndOfStreamException("GSSEQ local frame read truncated.");
                        read += r;
                    }
                }
            }
            else
            {
                var (data, _) = await _lanClient.GetRangeAsync(_remoteUrl, entry.Offset, entry.Offset + entry.ByteLength - 1, ct);
                payload = data;
            }

            bool needCal = Calibration == null && frameIdx == 0;
            return GsseqContainer.DecodeFrame(Manifest.Codec, payload, needCal, _filterIsolated, usePool: true);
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
        }
    }
}

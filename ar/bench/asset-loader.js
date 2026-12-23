// Benchmark asset loader: /bench-assets/ manifest, Range-sliced per-frame Blobs for .gsseq, FTC & static PLY.

import { readPly } from '../objects/ply.js';
import { inspectGsseqFile } from '../ply-sequence-source.js';

const GSEQ_MAGIC = 0x51455347; // 'GSEQ' LE

export async function loadBenchManifest() {
  const resp = await fetch('/bench-assets/manifest.json', { cache: 'no-store' });
  if (!resp.ok) throw new Error(`Failed to load /bench-assets/manifest.json (${resp.status})`);
  return resp.json();
}

export async function clearBrowserAssetCaches() {
  const cleared = { cacheStorage: 0, indexedDB: false };
  if (typeof caches !== 'undefined') {
    const keys = await caches.keys();
    for (const k of keys) {
      await caches.delete(k);
      cleared.cacheStorage++;
    }
  }
  if (typeof indexedDB !== 'undefined') {
    for (const dbName of ['luca4d-asset-cache', '4dgs-asset-cache', 'ar-asset-cache']) {
      try {
        await new Promise(resolve => {
          const req = indexedDB.deleteDatabase(dbName);
          req.onsuccess = req.onerror = req.onblocked = () => resolve();
        });
        cleared.indexedDB = true;
      } catch {}
    }
  }
  return cleared;
}

export async function fetchBenchBytes(url, { cold = false, range = null } = {}) {
  const targetUrl = cold ? `${url}${url.includes('?') ? '&' : '?'}cold=1&nonce=${Date.now()}-${Math.random().toString(36).slice(2, 7)}` : url;
  const headers = {};
  if (range) headers.Range = `bytes=${range[0]}-${range[1]}`;
  const t0 = performance.now();
  const resp = await fetch(targetUrl, { cache: cold ? 'no-store' : 'default', headers });
  if (range && resp.status !== 206) {
    throw new Error(`Expected HTTP 206 Partial Content for ${url} Range ${headers.Range}, got ${resp.status}`);
  }
  if (!range && !resp.ok) {
    throw new Error(`HTTP ${resp.status} fetching ${url}`);
  }
  const buffer = await resp.arrayBuffer();
  const fetchMs = performance.now() - t0;
  return {
    buffer,
    bytes: buffer.byteLength,
    status: resp.status,
    etag: resp.headers.get('ETag'),
    contentRange: resp.headers.get('Content-Range'),
    fetchMs,
  };
}

export async function loadFtcBenchSource(assetEntry, { cold = false } = {}) {
  if (!assetEntry?.exists) {
    throw new Error(`FTC asset missing: ${assetEntry?.id || 'unknown'}`);
  }
  const t0 = performance.now();
  const cfgResp = await fetchBenchBytes(assetEntry.configUrl, { cold });
  const config = JSON.parse(new TextDecoder().decode(cfgResp.buffer));
  const modelResp = await fetchBenchBytes(assetEntry.url, { cold });
  const totalFetchMs = performance.now() - t0;
  return {
    content: {
      id: assetEntry.id,
      name: assetEntry.id,
      configUrl: assetEntry.configUrl,
      modelUrl: assetEntry.url,
    },
    config,
    buffer: modelResp.buffer,
    fetchMs: totalFetchMs,
    bytes: modelResp.bytes,
    etag: modelResp.etag,
  };
}

export async function loadGsseqRangeSequence(assetEntry, { maxFrames = null, controlledMaxSlots = null, cold = false } = {}) {
  if (!assetEntry?.exists) {
    throw new Error(`GSSEQ asset missing: ${assetEntry?.id || 'unknown'}`);
  }
  const t0 = performance.now();
  const prefix = await fetchBenchBytes(assetEntry.url, { cold, range: [0, 7] });
  const dv = new DataView(prefix.buffer);
  if (dv.getUint32(0, true) !== GSEQ_MAGIC) {
    throw new Error(`${assetEntry.id} is not a valid GSEQ container`);
  }
  const headerLen = dv.getUint32(4, true);
  const headerResp = await fetchBenchBytes(assetEntry.url, { cold, range: [8, 8 + headerLen - 1] });
  const header = JSON.parse(new TextDecoder().decode(headerResp.buffer));
  const totalFramesAvailable = header.frames?.length || 0;
  if (!totalFramesAvailable) throw new Error(`${assetEntry.id} has empty frames array`);

  const count = Math.max(1, Math.min(totalFramesAvailable, maxFrames ?? totalFramesAvailable));
  const selectedHeaders = header.frames.slice(0, count);
  const frames = [];
  let payloadBytes = 0;

  // Fetch each selected frame independently via HTTP 206 Range and wrap as its own offset=0 Blob.
  for (let i = 0; i < selectedHeaders.length; i++) {
    const entry = selectedHeaders[i];
    const sliceResp = await fetchBenchBytes(assetEntry.url, {
      cold,
      range: [entry.offset, entry.offset + entry.byteLength - 1],
    });
    payloadBytes += sliceResp.bytes;
    const blob = new Blob([sliceResp.buffer], { type: 'application/octet-stream' });
    frames.push({
      index: i,
      sourceFrame: Number.isFinite(entry.sourceFrame) ? entry.sourceFrame : i,
      codec: header.codec,
      file: blob,
      offset: 0,
      byteLength: blob.size,
      anchors: Number.isSafeInteger(entry.anchors) ? entry.anchors : null,
      points: Number.isSafeInteger(entry.points) ? entry.points : null,
      name: `frame ${entry.sourceFrame ?? i}`,
    });
  }

  const networkSliceMs = performance.now() - t0;
  const sourceFrames = frames.map(f => f.sourceFrame);
  const frameStep = frames.length > 1
    ? Math.max(1, frames[1].sourceFrame - frames[0].sourceFrame)
    : 1;
  const fps = Number.isFinite(header.fps) && header.fps > 0 ? header.fps : 25;

  const localSequence = {
    kind: 'gsseq-range-blobs',
    version: header.version,
    codec: header.codec,
    compression: header.compression || 'none',
    name: header.name || assetEntry.id,
    fps,
    ...(Number.isSafeInteger(controlledMaxSlots) && controlledMaxSlots >= 1 ? { maxSlots: controlledMaxSlots } : {}),
    totalBytes: payloadBytes,
    minSourceFrame: Math.min(...sourceFrames),
    maxSourceFrame: Math.max(...sourceFrames),
    frameStep,
    frames,
  };

  return {
    content: {
      id: assetEntry.id,
      name: assetEntry.id,
      localSequence,
    },
    localSequence,
    networkSliceMs,
    headerBytes: 8 + headerLen,
    payloadBytes,
    totalFramesAvailable,
    selectedFrames: count,
    controlledMaxSlots: controlledMaxSlots ?? null,
    etag: prefix.etag,
  };
}

export async function verifyGsseqContainerHeader(assetEntry) {
  if (!assetEntry?.exists) return { checked: false, reason: 'missing' };
  // Construct a tiny 1-frame valid .gsseq container preserving original header+first frame to verify inspectGsseqFile().
  const prefix = await fetchBenchBytes(assetEntry.url, { cold: false, range: [0, 7] });
  const dv = new DataView(prefix.buffer);
  const headerLen = dv.getUint32(4, true);
  const headerResp = await fetchBenchBytes(assetEntry.url, { cold: false, range: [8, 8 + headerLen - 1] });
  const header = JSON.parse(new TextDecoder().decode(headerResp.buffer));
  const f0 = header.frames[0];
  const frameResp = await fetchBenchBytes(assetEntry.url, { cold: false, range: [f0.offset, f0.offset + f0.byteLength - 1] });
  const trimmedHeader = { ...header, frameCount: 1, frames: [{ ...f0 }] };
  let headerJson = JSON.stringify(trimmedHeader);
  const encoder = new TextEncoder();
  let headerBytes = encoder.encode(headerJson);
  if (headerBytes.byteLength > headerLen) {
    throw new Error('Trimmed header unexpectedly larger than original header');
  }
  const padded = new Uint8Array(headerLen);
  padded.fill(0x20); // space padding preserves original absolute offset and alignment!
  padded.set(headerBytes, 0);
  const prePadLen = f0.offset - (8 + headerLen);
  const prePad = new Uint8Array(Math.max(0, prePadLen));
  const file = new File([prefix.buffer, padded, prePad, frameResp.buffer], `${assetEntry.id}-verify.gsseq`, { type: 'application/octet-stream' });
  const inspected = await inspectGsseqFile(file);
  return {
    checked: true,
    version: inspected.version,
    codec: inspected.codec,
    fps: inspected.fps,
    frame0Bytes: inspected.frames[0].byteLength,
  };
}

let _objectsCatalogPromise = null;
async function getObjectsCatalogMap() {
  if (!_objectsCatalogPromise) {
    _objectsCatalogPromise = fetch('/ar/content/objects/catalog.json', { cache: 'no-store' })
      .then(r => (r.ok ? r.json() : { items: [] }))
      .then(cat => new Map((cat.items || []).map(item => [item.id, item])))
      .catch(() => new Map());
  }
  return _objectsCatalogPromise;
}

export async function loadStaticPlyAsset(assetEntry, { cold = false, cloneIndex = 0, plyFast = true, alignFixture = false, pruneFloaters = false } = {}) {
  if (!assetEntry?.exists) {
    throw new Error(`PLY asset missing: ${assetEntry?.id || 'unknown'}`);
  }
  const catalogMap = await getObjectsCatalogMap();
  const catalogId = assetEntry.id.replace(/^static-/, '').replace(/-/g, '_');
  // The optional human was removed from the public catalog. Its Y-down basis
  // and foot pivot are part of the benchmark, independent of installed demos.
  const meta = assetEntry.calibration ?? catalogMap.get(catalogId);
  const resp = await fetchBenchBytes(assetEntry.url, { cold });
  // Shipped PLYs have unaligned headers. For the reader-only comparison
  // align both arms with a comment, preserving every payload byte.
  let buffer = resp.buffer;
  const header = new TextDecoder('latin1').decode(buffer.slice(0, 8192));
  const end = /end_header\r?\n/.exec(header);
  if (!end) throw new Error('Missing PLY header');
  const offset = end.index + end[0].length;
  if (alignFixture && offset % 4) {
    const comment = new TextEncoder().encode('comment' + ' '.repeat(4 - offset % 4) + '\n');
    const bytes = new Uint8Array(buffer.byteLength + comment.length);
    bytes.set(new Uint8Array(buffer, 0, end.index));
    bytes.set(comment, end.index);
    bytes.set(new Uint8Array(buffer, end.index), end.index + comment.length);
    buffer = bytes.buffer;
  }
  const parseT0 = performance.now();
  const gaussians = readPly(buffer, plyFast, pruneFloaters);
  const parseMs = performance.now() - parseT0;
  return {
    asset: {
      id: cloneIndex > 0 ? `${assetEntry.id}#${cloneIndex}` : assetEntry.id,
      name: meta?.name || assetEntry.id,
      gaussians,
      scale: meta?.scale ?? 1,
      pivot: meta?.pivot ?? [0, 0, 0],
      sourceRight: meta?.sourceRight ?? [1, 0, 0],
      sourceUp: meta?.sourceUp ?? [0, 1, 0],
      sourceFront: meta?.sourceFront ?? [0, 0, 1],
      bounds: { height: meta?.size ?? 1.7 },
    },
    fetchMs: resp.fetchMs,
    parseMs,
    plyReader: plyFast && (alignFixture || offset % 4 === 0) ? 'Float32Array' : 'DataView',
    bytes: resp.bytes,
    points: gaussians.count,
    shCoeffs: gaussians.shCoeffs ?? 15,
    etag: resp.etag,
  };
}

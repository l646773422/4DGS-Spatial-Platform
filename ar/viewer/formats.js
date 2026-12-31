import {extractFrameNumber, inspectGsseqFile, inspectLocalPlySequence} from '../ply-sequence-source.js';
import {inspectLocalFtc} from '../generated/ftc-core.js';

const GSEQ_MAGIC = 0x51455347; // 'GSEQ'
const SOG2_MAGIC = 0x32474F53; // 'SOG2'
const SPZ_MAGIC = 0x5053474e;  // 'NGSP'
const SH_DC = 0.28209479177387814;
const SH_BAND_COEFFS = [0, 3, 8, 15];
const VALID_REST_COUNTS = [0, 9, 24, 45];
const PLY_TYPE_SIZES = {
  char: 1, int8: 1, uchar: 1, uint8: 1,
  short: 2, int16: 2, ushort: 2, uint16: 2,
  int: 4, int32: 4, uint: 4, uint32: 4, float: 4, float32: 4,
  double: 8, float64: 8,
};
const collator = new Intl.Collator('en', {numeric: true, sensitivity: 'base'});
const textDecoder = new TextDecoder('utf-8');
const textEncoder = new TextEncoder();

const logit = a => (a <= 0 ? -40 : a >= 1 ? 40 : -Math.log(1 / a - 1));
const lerp = (a, b, t) => a + (b - a) * t;
const normZipPath = p => String(p || '').replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, '');

function computeFrameStep(frames) {
  const diffs = [];
  for (let i = 1; i < frames.length; i++) {
    const diff = frames[i].sourceFrame - frames[i - 1].sourceFrame;
    if (Number.isFinite(diff) && diff > 0) diffs.push(diff);
  }
  if (!diffs.length) return 1;
  diffs.sort((a, b) => a - b);
  return diffs[Math.floor(diffs.length / 2)];
}

function sortFileEntries(files) {
  const entries = files.map(file => {
    const rel = file.webkitRelativePath || file.name;
    return {file, rel, extracted: extractFrameNumber(rel)};
  });
  entries.sort((a, b) => {
    const aHas = Number.isFinite(a.extracted);
    const bHas = Number.isFinite(b.extracted);
    if (aHas && bHas && a.extracted !== b.extracted) return a.extracted - b.extracted;
    if (aHas !== bHas) return aHas ? -1 : 1;
    return collator.compare(a.rel, b.rel);
  });
  return entries;
}

function deriveSequenceName(entries, extRegex) {
  const firstRel = entries[0]?.rel || '';
  const segments = firstRel.replace(/\\/g, '/').split('/').filter(Boolean);
  if (segments.length >= 2) return segments[0];
  return (entries[0]?.file?.name || 'local-3dgs').replace(extRegex, '');
}

function createTranscodedReader(decodeAt, onDispose = null) {
  const reader = {
    transcoded: true,
    epoch: new AbortController(),
    abort() {
      this.epoch.abort();
      this.epoch = new AbortController();
    },
    frame(index) {
      return decodeAt(index, this.epoch.signal);
    },
    dispose() {
      this.epoch.abort();
      onDispose?.();
    },
  };
  return reader;
}

function buildAlignedPlyHeader(count, shRestCount = 0, antialiased = false) {
  const props = ['x', 'y', 'z', 'f_dc_0', 'f_dc_1', 'f_dc_2'];
  for (let i = 0; i < shRestCount; i++) props.push('f_rest_' + i);
  props.push('opacity', 'scale_0', 'scale_1', 'scale_2', 'rot_0', 'rot_1', 'rot_2', 'rot_3');
  const prefix = ['ply', 'format binary_little_endian 1.0'];
  if (antialiased) prefix.push('comment antialiased 1');
  const suffix = ['element vertex ' + count, ...props.map(p => 'property float ' + p), 'end_header'];
  for (let k = 0; k < 4; k++) {
    const bytes = textEncoder.encode([...prefix, 'comment align ' + '0'.repeat(k), ...suffix].join('\n') + '\n');
    if (bytes.byteLength % 4 === 0) return bytes;
  }
  throw new Error('PLY 头部对齐失败');
}

function allocAlignedPly(count, shRestCount = 0, antialiased = false) {
  const header = buildAlignedPlyHeader(count, shRestCount, antialiased);
  const numProps = 14 + shRestCount;
  const buffer = new ArrayBuffer(header.byteLength + count * numProps * 4);
  new Uint8Array(buffer, 0, header.byteLength).set(header);
  const floats = new Float32Array(buffer, header.byteLength, count * numProps);
  return {buffer, floats, numProps};
}

async function decompressBytes(bytes, format, signal) {
  signal?.throwIfAborted();
  if (typeof DecompressionStream !== 'function') {
    throw new Error('当前浏览器不支持原生 DecompressionStream 解压。');
  }
  const ds = new DecompressionStream(format);
  const writer = ds.writable.getWriter();
  const reader = ds.readable.getReader();
  const writeDone = writer.write(bytes).then(() => writer.close());
  writeDone.catch(() => {});
  const chunks = [];
  let total = 0;
  try {
    for (;;) {
      const {done, value} = await reader.read();
      signal?.throwIfAborted();
      if (done) break;
      chunks.push(value);
      total += value.byteLength;
    }
    await writeDone;
  } catch (err) {
    try { await reader.cancel(); } catch {}
    try { await writer.abort(); } catch {}
    throw err;
  } finally {
    reader.releaseLock();
    writer.releaseLock();
  }
  const out = new Uint8Array(total);
  let off = 0;
  for (const chunk of chunks) {
    out.set(chunk, off);
    off += chunk.byteLength;
  }
  return out;
}

async function readGzipPrefix(file, neededBytes, signal) {
  signal?.throwIfAborted();
  if (typeof DecompressionStream !== 'function') {
    throw new Error('当前浏览器不支持原生 DecompressionStream 解压。');
  }
  const ds = new DecompressionStream('gzip');
  let reader;
  if (typeof file.stream === 'function') {
    reader = file.stream().pipeThrough(ds).getReader();
  } else {
    const raw = new Uint8Array(await file.slice(0, Math.min(file.size, 65536)).arrayBuffer());
    const writer = ds.writable.getWriter();
    writer.write(raw).then(() => writer.close()).catch(() => {});
    reader = ds.readable.getReader();
  }
  const out = new Uint8Array(neededBytes);
  let filled = 0;
  try {
    while (filled < neededBytes) {
      const {done, value} = await reader.read();
      signal?.throwIfAborted();
      if (done) break;
      const take = Math.min(value.byteLength, neededBytes - filled);
      out.set(value.subarray(0, take), filled);
      filled += take;
    }
  } finally {
    try { await reader.cancel(); } catch {}
    reader.releaseLock();
  }
  if (filled < neededBytes) throw new Error('.spz 文件头被截断。');
  return out;
}

// ---------------------------------------------------------------------------
// ZIP reader (STORE method 0 & DEFLATE method 8 via DecompressionStream)
// ---------------------------------------------------------------------------

function findZipEocd(tailView, fileSize) {
  const len = tailView.byteLength;
  for (let i = len - 22; i >= 0; i--) {
    if (tailView.getUint32(i, true) !== 0x06054b50) continue;
    const commentLen = tailView.getUint16(i + 20, true);
    if (i + 22 + commentLen !== len) continue;
    const cdCount = tailView.getUint16(i + 10, true);
    const cdSize = tailView.getUint32(i + 12, true);
    const cdOffset = tailView.getUint32(i + 16, true);
    if (cdOffset + cdSize <= fileSize) return {cdCount, cdSize, cdOffset};
  }
  throw new Error('无效的 .sog ZIP 容器（缺少 EOCD 目录尾）。');
}

function parseZipCentralDirectory(cdBytes, cdCount, fileSize) {
  const view = new DataView(cdBytes.buffer, cdBytes.byteOffset, cdBytes.byteLength);
  const entries = new Map();
  let ptr = 0;
  for (let i = 0; i < cdCount; i++) {
    if (ptr + 46 > view.byteLength || view.getUint32(ptr, true) !== 0x02014b50) {
      throw new Error('无效的 .sog ZIP 中央目录头。');
    }
    const method = view.getUint16(ptr + 10, true);
    const compSize = view.getUint32(ptr + 20, true);
    const nameLen = view.getUint16(ptr + 28, true);
    const extraLen = view.getUint16(ptr + 30, true);
    const commentLen = view.getUint16(ptr + 32, true);
    const localOffset = view.getUint32(ptr + 42, true);
    if (ptr + 46 + nameLen > view.byteLength || localOffset + 30 > fileSize) {
      throw new Error('.sog ZIP 目录项越界。');
    }
    const rawName = textDecoder.decode(new Uint8Array(cdBytes.buffer, cdBytes.byteOffset + ptr + 46, nameLen));
    const name = normZipPath(rawName);
    ptr += 46 + nameLen + extraLen + commentLen;
    entries.set(name, {name, method, compSize, localOffset});
  }
  return entries;
}

function lookupEntry(map, targetName) {
  const norm = normZipPath(targetName);
  if (map.has(norm)) return map.get(norm);
  const suffix = '/' + norm;
  for (const [key, val] of map) {
    if (key.endsWith(suffix)) return val;
  }
  return null;
}

async function readZipEntryFromFile(file, entry, signal) {
  signal?.throwIfAborted();
  const lfhBuf = await file.slice(entry.localOffset, entry.localOffset + 30).arrayBuffer();
  signal?.throwIfAborted();
  if (lfhBuf.byteLength < 30) throw new Error(`.sog ZIP 本地文件头截断: ${entry.name}`);
  const lfh = new DataView(lfhBuf);
  if (lfh.getUint32(0, true) !== 0x04034b50) throw new Error(`.sog ZIP 本地文件头无效: ${entry.name}`);
  const lNameLen = lfh.getUint16(26, true);
  const lExtraLen = lfh.getUint16(28, true);
  const dataStart = entry.localOffset + 30 + lNameLen + lExtraLen;
  if (dataStart + entry.compSize > file.size) throw new Error(`.sog ZIP 文件数据越界: ${entry.name}`);
  const raw = new Uint8Array(await file.slice(dataStart, dataStart + entry.compSize).arrayBuffer());
  signal?.throwIfAborted();
  if (entry.method === 0) return raw;
  if (entry.method === 8) return decompressBytes(raw, 'deflate-raw', signal);
  throw new Error(`不支持的 .sog ZIP 压缩方式 (${entry.method}): ${entry.name}`);
}

async function readZipEntryFromBuffer(buffer, entry, signal) {
  signal?.throwIfAborted();
  const view = new DataView(buffer);
  if (entry.localOffset + 30 > buffer.byteLength || view.getUint32(entry.localOffset, true) !== 0x04034b50) {
    throw new Error(`.sog ZIP 本地文件头无效: ${entry.name}`);
  }
  const lNameLen = view.getUint16(entry.localOffset + 26, true);
  const lExtraLen = view.getUint16(entry.localOffset + 28, true);
  const dataStart = entry.localOffset + 30 + lNameLen + lExtraLen;
  if (dataStart + entry.compSize > buffer.byteLength) {
    throw new Error(`.sog ZIP 文件数据越界: ${entry.name}`);
  }
  const raw = new Uint8Array(buffer, dataStart, entry.compSize);
  if (entry.method === 0) return raw;
  if (entry.method === 8) return decompressBytes(raw, 'deflate-raw', signal);
  throw new Error(`不支持的 .sog ZIP 压缩方式 (${entry.method}): ${entry.name}`);
}

async function readSogZipMeta(file, signal) {
  if (!file || file.size < 22) throw new Error('无效的 .sog 文件（体积过小）。');
  signal?.throwIfAborted();
  const tailSize = Math.min(file.size, 65557);
  const tailBuf = await file.slice(file.size - tailSize, file.size).arrayBuffer();
  signal?.throwIfAborted();
  const {cdCount, cdSize, cdOffset} = findZipEocd(new DataView(tailBuf), file.size);
  const cdBuf = await file.slice(cdOffset, cdOffset + cdSize).arrayBuffer();
  signal?.throwIfAborted();
  const entries = parseZipCentralDirectory(new Uint8Array(cdBuf), cdCount, file.size);
  const metaEntry = lookupEntry(entries, 'meta.json');
  if (!metaEntry) throw new Error('.sog 文件缺少 meta.json。');
  const metaBytes = await readZipEntryFromFile(file, metaEntry, signal);
  return parseSogMeta(metaBytes);
}

// ---------------------------------------------------------------------------
// PlayCanvas SOG v1 / v2 / v3 decoder
// ---------------------------------------------------------------------------

function parseSogMeta(bytes) {
  let meta;
  try {
    meta = JSON.parse(textDecoder.decode(bytes));
  } catch {
    throw new Error('.sog 的 meta.json JSON 解析失败。');
  }
  const version = meta?.version ?? (Array.isArray(meta?.scales?.codebook) ? 2 : 1);
  const count = (meta?.count ?? meta?.means?.shape?.[0]) | 0;
  if (!(version >= 1 && version <= 3) || !(count > 0)) {
    throw new Error(`不支持的 .sog 版本 (${version}) 或点数无效 (${count})。`);
  }
  if (!Array.isArray(meta.means?.files) || meta.means.files.length < 2 ||
      !Array.isArray(meta.quats?.files) || meta.quats.files.length < 1 ||
      !Array.isArray(meta.scales?.files) || meta.scales.files.length < 1 ||
      !Array.isArray(meta.sh0?.files) || meta.sh0.files.length < 1) {
    throw new Error('.sog 的 meta.json 缺少必要的纹理文件声明。');
  }
  if ((meta.shN?.bands ?? 0) > 0 && (!Array.isArray(meta.shN?.files) || meta.shN.files.length < 2)) {
    throw new Error('.sog 的 meta.json 缺少高阶球谐纹理声明。');
  }
  return {...meta, version, count};
}

function collectSogTextureNames(meta) {
  const names = new Set();
  const add = list => {
    if (Array.isArray(list)) for (const n of list) if (typeof n === 'string' && n) names.add(n);
  };
  add(meta.means?.files);
  add(meta.quats?.files);
  add(meta.scales?.files);
  add(meta.sh0?.files);
  if ((meta.shN?.bands ?? 0) > 0) add(meta.shN?.files);
  return [...names];
}

let sharedWebpCanvas = null;
let sharedWebpGl = null;

function ensureWebpGl() {
  if (sharedWebpGl && !sharedWebpGl.isContextLost()) return sharedWebpGl;
  sharedWebpCanvas = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(4, 4) : document.createElement('canvas');
  sharedWebpCanvas.width = 4;
  sharedWebpCanvas.height = 4;
  sharedWebpGl = sharedWebpCanvas.getContext('webgl2', {alpha: true, antialias: false});
  if (!sharedWebpGl && typeof document !== 'undefined') {
    sharedWebpCanvas = document.createElement('canvas');
    sharedWebpCanvas.width = 4;
    sharedWebpCanvas.height = 4;
    sharedWebpGl = sharedWebpCanvas.getContext('webgl2', {alpha: true, antialias: false});
  }
  if (!sharedWebpGl) throw new Error('WebGL2 不可用，无法解码 .sog WebP 纹理。');
  return sharedWebpGl;
}

function createWebpDecoder() {
  return {
    async decode(bytes, signal) {
      signal?.throwIfAborted();
      const blob = new Blob([bytes], {type: 'image/webp'});
      const bmp = await createImageBitmap(blob, {premultiplyAlpha: 'none', colorSpaceConversion: 'none'});
      try {
        signal?.throwIfAborted();
        const w = bmp.width;
        const h = bmp.height;
        const ctx = ensureWebpGl();
        const tex = ctx.createTexture();
        const fbo = ctx.createFramebuffer();
        try {
          ctx.bindTexture(ctx.TEXTURE_2D, tex);
          ctx.pixelStorei(ctx.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
          ctx.pixelStorei(ctx.UNPACK_COLORSPACE_CONVERSION_WEBGL, ctx.NONE);
          ctx.pixelStorei(ctx.UNPACK_FLIP_Y_WEBGL, false);
          ctx.pixelStorei(ctx.UNPACK_ALIGNMENT, 1);
          ctx.texImage2D(ctx.TEXTURE_2D, 0, ctx.RGBA, ctx.RGBA, ctx.UNSIGNED_BYTE, bmp);
          ctx.bindFramebuffer(ctx.FRAMEBUFFER, fbo);
          ctx.framebufferTexture2D(ctx.FRAMEBUFFER, ctx.COLOR_ATTACHMENT0, ctx.TEXTURE_2D, tex, 0);
          const status = ctx.checkFramebufferStatus(ctx.FRAMEBUFFER);
          if (status !== ctx.FRAMEBUFFER_COMPLETE) {
            throw new Error(`解码 WebP 纹理失败：FBO 不完整 (${status})`);
          }
          const data = new Uint8Array(w * h * 4);
          ctx.readPixels(0, 0, w, h, ctx.RGBA, ctx.UNSIGNED_BYTE, data);
          const err = ctx.getError();
          if (err !== ctx.NO_ERROR) throw new Error(`解码 WebP 纹理失败：WebGL 错误 0x${err.toString(16)}`);
          return {data, width: w, height: h};
        } finally {
          ctx.bindFramebuffer(ctx.FRAMEBUFFER, null);
          ctx.bindTexture(ctx.TEXTURE_2D, null);
          ctx.deleteFramebuffer(fbo);
          ctx.deleteTexture(tex);
        }
      } finally {
        bmp.close();
      }
    },
    dispose() {},
  };
}

function patchCodebook(cb) {
  if (!Array.isArray(cb)) return cb;
  if (cb[0] !== null) return cb;
  const copy = cb.slice();
  copy[0] = copy[1] + (copy[1] - copy[255]) / 255;
  return copy;
}

function buildSog2Buffer(meta, textures) {
  const version = meta.version;
  const isV3 = version === 3;
  const quatEncoding = isV3 ? 0 : 1;
  const sCb = patchCodebook(meta.scales?.codebook);
  const cCb = patchCodebook(meta.sh0?.codebook);
  const nCb = patchCodebook(meta.shN?.codebook);

  const count = meta.count | 0;
  const shBands = meta.shN?.bands ?? 0;
  const shCoeffs = SH_BAND_COEFFS[shBands];
  if (!(count > 0) || shCoeffs === undefined) {
    throw new Error(`无效的 SOG 点数 (${count}) 或球谐阶数 (${shBands})。`);
  }
  const hasShN = shBands > 0;
  const shNCount = hasShN ? (meta.shN?.count | 0) : 0;
  if (hasShN && !(shNCount > 0)) {
    throw new Error(`无效的 SOG shN.count (${shNCount})。`);
  }
  if (quatEncoding === 1 && shNCount > 65535) {
    throw new Error('不支持 shNCount > 65535 的 SOG v2 文件。');
  }
  const shStride = hasShN ? Math.ceil((shCoeffs * 3) / 4) : 0;
  const flags = ((hasShN && shNCount > 65535 && quatEncoding === 0) ? 1 : 0) |
    ((meta.antialias || meta.antialiased) ? 2 : 0);

  const meansBytes = count * 8;
  const attrBytes = count * 4;
  const shBytes = hasShN ? shNCount * shStride * 4 : 0;
  const buf = new ArrayBuffer(48 + 4096 + meansBytes + attrBytes * 3 + shBytes);
  const view = new DataView(buf);
  view.setUint32(0, SOG2_MAGIC, true);
  view.setUint32(4, count, true);
  view.setUint32(8, shNCount, true);
  view.setUint8(12, shBands);
  view.setUint8(13, quatEncoding);
  view.setUint8(14, flags);
  view.setUint8(15, 0);
  view.setFloat32(16, meta.means.mins[0], true);
  view.setFloat32(20, meta.means.mins[1], true);
  view.setFloat32(24, meta.means.mins[2], true);
  view.setFloat32(28, meta.means.maxs[0], true);
  view.setFloat32(32, meta.means.maxs[1], true);
  view.setFloat32(36, meta.means.maxs[2], true);
  view.setUint32(40, 0, true);
  view.setUint32(44, 0, true);

  const lut = new Float32Array(buf, 48, 256 * 4);
  for (let i = 0; i < 256; i++) {
    const o = i * 4;
    lut[o] = Math.exp(sCb[i]);
    lut[o + 1] = 0.5 + SH_DC * cCb[i];
    lut[o + 2] = hasShN ? nCb[i] : 0;
    lut[o + 3] = isV3 ? Math.min(1, (i / 204) * (i / 204)) : (i / 255);
  }

  let off = 48 + 4096;
  const meansLabel = new Uint16Array(buf, off, count * 4); off += meansBytes;
  const quatMeta = new Uint8Array(buf, off, attrBytes); off += attrBytes;
  const scale = new Uint8Array(buf, off, attrBytes); off += attrBytes;
  const sh0 = new Uint8Array(buf, off, attrBytes); off += attrBytes;
  const shNCentroids = hasShN ? new Uint8Array(buf, off, shBytes) : null;

  const ml = textures[meta.means.files[0]].data;
  const mu = textures[meta.means.files[1]].data;
  const qx = textures[meta.quats.files[0]].data;
  const sx = textures[meta.scales.files[0]].data;
  const sh0d = textures[meta.sh0.files[0]].data;
  const shC = hasShN ? textures[meta.shN.files[0]].data : null;
  const shCW = hasShN ? textures[meta.shN.files[0]].width : 0;
  const shL = hasShN ? textures[meta.shN.files[1]].data : null;

  for (let i = 0; i < count; i++) {
    const p = i * 4;
    const label = hasShN ? (shL[p] + (shL[p + 1] << 8) + (isV3 ? (shL[p + 2] << 16) : 0)) : 0;
    if (hasShN && label >= shNCount) {
      throw new Error(`SOG shN 码本索引越界 (${label} >= ${shNCount})。`);
    }
    meansLabel[p]     = (mu[p]     << 8) | ml[p];
    meansLabel[p + 1] = (mu[p + 1] << 8) | ml[p + 1];
    meansLabel[p + 2] = (mu[p + 2] << 8) | ml[p + 2];
    meansLabel[p + 3] = label & 0xFFFF;

    quatMeta[p]     = qx[p];
    quatMeta[p + 1] = qx[p + 1];
    quatMeta[p + 2] = qx[p + 2];
    quatMeta[p + 3] = quatEncoding === 0 ? ((flags & 1) ? ((label >>> 16) & 0xFF) : 0) : qx[p + 3];

    scale[p]     = sx[p];
    scale[p + 1] = sx[p + 1];
    scale[p + 2] = sx[p + 2];
    scale[p + 3] = 0;

    sh0[p]     = sh0d[p];
    sh0[p + 1] = sh0d[p + 1];
    sh0[p + 2] = sh0d[p + 2];
    sh0[p + 3] = sh0d[p + 3];
  }

  if (hasShN) {
    const rowBytes = shStride * 4;
    for (let c = 0; c < shNCount; c++) {
      const M = (c % 64) * shCoeffs;
      const L = Math.floor(c / 64);
      const cRowBase = L * shCW * 4;
      const dstBase = c * rowBytes;
      for (let k = 0; k < shCoeffs; k++) {
        const src = cRowBase + (M + k) * 4;
        const dst = dstBase + k * 3;
        shNCentroids[dst]     = shC[src];
        shNCentroids[dst + 1] = shC[src + 1];
        shNCentroids[dst + 2] = shC[src + 2];
      }
    }
  }

  return buf;
}

function buildSogV1PlyBuffer(meta, textures) {
  const count = meta.count | 0;
  const bands = meta.shN?.bands ?? 0;
  const shCoeffs = SH_BAND_COEFFS[bands] ?? 0;
  const shRestCount = shCoeffs * 3;
  const {buffer, floats, numProps} = allocAlignedPly(count, shRestCount, Boolean(meta.antialias || meta.antialiased));

  const ml = textures[meta.means.files[0]].data;
  const mu = textures[meta.means.files[1]].data;
  const qx = textures[meta.quats.files[0]].data;
  const sx = textures[meta.scales.files[0]].data;
  const sh0d = textures[meta.sh0.files[0]].data;
  const hasShN = shCoeffs > 0;
  const shC = hasShN ? textures[meta.shN.files[0]].data : null;
  const shCW = hasShN ? textures[meta.shN.files[0]].width : 0;
  const shL = hasShN ? textures[meta.shN.files[1]].data : null;

  const [min0, min1, min2] = meta.means.mins;
  const [max0, max1, max2] = meta.means.maxs;
  const sMin = meta.scales.mins, sMax = meta.scales.maxs;
  const cMin = meta.sh0.mins, cMax = meta.sh0.maxs;
  const nMin = Array.isArray(meta.shN?.mins) ? meta.shN.mins[0] : meta.shN?.mins;
  const nMax = Array.isArray(meta.shN?.maxs) ? meta.shN.maxs[0] : meta.shN?.maxs;
  const SQRT2 = Math.SQRT2;
  const opaOffset = 6 + shRestCount;

  for (let i = 0; i < count; i++) {
    const p = i * 4;
    const row = i * numProps;

    const tx = ((mu[p] << 8) + ml[p]) / 65535;
    const ty = ((mu[p + 1] << 8) + ml[p + 1]) / 65535;
    const tz = ((mu[p + 2] << 8) + ml[p + 2]) / 65535;
    const vx = lerp(min0, max0, tx);
    const vy = lerp(min1, max1, ty);
    const vz = lerp(min2, max2, tz);
    floats[row]     = Math.sign(vx) * (Math.exp(Math.abs(vx)) - 1);
    floats[row + 1] = Math.sign(vy) * (Math.exp(Math.abs(vy)) - 1);
    floats[row + 2] = Math.sign(vz) * (Math.exp(Math.abs(vz)) - 1);

    floats[row + 3] = lerp(cMin[0], cMax[0], sh0d[p] / 255);
    floats[row + 4] = lerp(cMin[1], cMax[1], sh0d[p + 1] / 255);
    floats[row + 5] = lerp(cMin[2], cMax[2], sh0d[p + 2] / 255);
    const d = lerp(cMin[3], cMax[3], sh0d[p + 3] / 255);
    floats[row + opaOffset] = logit(1 / (1 + Math.exp(-d)));

    if (hasShN) {
      const label = shL[p] + (shL[p + 1] << 8);
      const M = (label % 64) * shCoeffs;
      const L = Math.floor(label / 64);
      const cRowBase = L * shCW * 4;
      for (let ch = 0; ch < 3; ch++) {
        for (let k = 0; k < shCoeffs; k++) {
          const byteVal = shC[cRowBase + (M + k) * 4 + ch];
          floats[row + 6 + ch * shCoeffs + k] = lerp(nMin, nMax, byteVal / 255);
        }
      }
    }

    floats[row + opaOffset + 1] = lerp(sMin[0], sMax[0], sx[p] / 255);
    floats[row + opaOffset + 2] = lerp(sMin[1], sMax[1], sx[p + 1] / 255);
    floats[row + opaOffset + 3] = lerp(sMin[2], sMax[2], sx[p + 2] / 255);

    const q0 = (qx[p] / 255 - 0.5) * SQRT2;
    const q1 = (qx[p + 1] / 255 - 0.5) * SQRT2;
    const q2 = (qx[p + 2] / 255 - 0.5) * SQRT2;
    const q3 = Math.sqrt(Math.max(0, 1 - (q0 * q0 + q1 * q1 + q2 * q2)));
    let rw, rx, ry, rz;
    switch (qx[p + 3] - 252) {
      case 0: rx = q0; ry = q1; rz = q2; rw = q3; break;
      case 1: rx = q3; ry = q1; rz = q2; rw = q0; break;
      case 2: rx = q1; ry = q3; rz = q2; rw = q0; break;
      default: rx = q1; ry = q2; rz = q3; rw = q0; break;
    }
    floats[row + opaOffset + 4] = rw;
    floats[row + opaOffset + 5] = rx;
    floats[row + opaOffset + 6] = ry;
    floats[row + opaOffset + 7] = rz;
  }

  return buffer;
}

async function decodeSogZipFrame(file, webpDecoder, expectedV1, signal) {
  signal?.throwIfAborted();
  const buffer = await file.arrayBuffer();
  signal?.throwIfAborted();
  if (buffer.byteLength < 22) throw new Error('无效的 .sog 文件（体积过小）。');
  const tailSize = Math.min(buffer.byteLength, 65557);
  const tailView = new DataView(buffer, buffer.byteLength - tailSize, tailSize);
  const {cdCount, cdSize, cdOffset} = findZipEocd(tailView, buffer.byteLength);
  const entries = parseZipCentralDirectory(new Uint8Array(buffer, cdOffset, cdSize), cdCount, buffer.byteLength);
  const metaEntry = lookupEntry(entries, 'meta.json');
  if (!metaEntry) throw new Error('.sog 文件缺少 meta.json。');
  const meta = parseSogMeta(await readZipEntryFromBuffer(buffer, metaEntry, signal));
  const isV1 = meta.version === 1;
  if (isV1 !== expectedV1) {
    throw new Error(`同一序列中混用了不兼容的 SOG 版本（v${meta.version}）。`);
  }
  const names = collectSogTextureNames(meta);
  const decoded = await Promise.all(names.map(async name => {
    const entry = lookupEntry(entries, name);
    if (!entry) throw new Error(`.sog 文件缺少纹理: ${name}`);
    const webpBytes = await readZipEntryFromBuffer(buffer, entry, signal);
    return [name, await webpDecoder.decode(webpBytes, signal)];
  }));
  const textures = Object.fromEntries(decoded);
  return isV1 ? buildSogV1PlyBuffer(meta, textures) : buildSog2Buffer(meta, textures);
}

async function openSogZipSequence(files, {fps, signal}) {
  const entries = sortFileEntries(files);
  const firstMeta = await readSogZipMeta(entries[0].file, signal);
  const isV1 = firstMeta.version === 1;
  const codec = isV1 ? 'ply' : 'sog-quantized';
  const version = isV1 ? 1 : 2;
  const webpDecoder = createWebpDecoder();

  let totalBytes = 0;
  const frames = entries.map((entry, index) => {
    totalBytes += entry.file.size;
    return {
      index,
      sourceFrame: Number.isFinite(entry.extracted) ? entry.extracted : index,
      codec,
      file: entry.file,
      offset: 0,
      byteLength: entry.file.size,
      points: index === 0 ? firstMeta.count : null,
      name: entry.rel,
    };
  });

  const reader = createTranscodedReader(
    (index, sig) => decodeSogZipFrame(frames[index].file, webpDecoder, isV1, sig),
    () => webpDecoder.dispose(),
  );
  const sourceFrames = frames.map(f => f.sourceFrame);
  return {
    kind: 'sog-files',
    version,
    codec,
    formatLabel: `SOG v${firstMeta.version} · ${codec}`,
    name: deriveSequenceName(entries, /\.sog$/i),
    fps,
    totalBytes,
    minSourceFrame: Math.min(...sourceFrames),
    maxSourceFrame: Math.max(...sourceFrames),
    frameStep: computeFrameStep(frames),
    frames,
    reader,
    async countFrame(frame, sig) {
      const meta = await readSogZipMeta(frame.file, sig);
      return meta.count;
    },
  };
}

async function openSogUnpackedFolder(files, {fps, signal}) {
  const metaFile = files.find(f => /(?:^|\/)meta\.json$/i.test(normZipPath(f.webkitRelativePath || f.name)));
  if (!metaFile) throw new Error('未找到 unpacked SOG 的 meta.json。');
  const metaPath = normZipPath(metaFile.webkitRelativePath || metaFile.name);
  const baseDir = metaPath.includes('/') ? metaPath.slice(0, metaPath.lastIndexOf('/') + 1) : '';
  const meta = parseSogMeta(new Uint8Array(await metaFile.arrayBuffer()));
  signal?.throwIfAborted();

  const fileMap = new Map();
  for (const f of files) {
    const p = normZipPath(f.webkitRelativePath || f.name);
    const rel = baseDir && p.startsWith(baseDir) ? p.slice(baseDir.length) : p;
    fileMap.set(rel, f);
  }
  const names = collectSogTextureNames(meta);
  let totalBytes = metaFile.size;
  const resolved = new Map();
  for (const name of names) {
    const f = lookupEntry(fileMap, name);
    if (!f) throw new Error(`解包 SOG 文件夹缺少纹理文件: ${name}`);
    resolved.set(name, f);
    totalBytes += f.size;
  }

  const isV1 = meta.version === 1;
  const codec = isV1 ? 'ply' : 'sog-quantized';
  const version = isV1 ? 1 : 2;
  const webpDecoder = createWebpDecoder();
  const folderName = metaPath.includes('/') ? metaPath.split('/')[0] : 'sog-unpacked';
  const frames = [{
    index: 0,
    sourceFrame: 0,
    codec,
    file: metaFile,
    offset: 0,
    byteLength: totalBytes,
    points: meta.count,
    name: metaPath,
  }];

  const reader = createTranscodedReader(async (_index, sig) => {
    const decoded = await Promise.all(names.map(async name => {
      const bytes = new Uint8Array(await resolved.get(name).arrayBuffer());
      sig?.throwIfAborted();
      return [name, await webpDecoder.decode(bytes, sig)];
    }));
    const textures = Object.fromEntries(decoded);
    return isV1 ? buildSogV1PlyBuffer(meta, textures) : buildSog2Buffer(meta, textures);
  }, () => webpDecoder.dispose());

  return {
    kind: 'sog-unpacked',
    version,
    codec,
    formatLabel: `SOG v${meta.version} · ${codec}`,
    name: folderName,
    fps,
    totalBytes,
    minSourceFrame: 0,
    maxSourceFrame: 0,
    frameStep: 1,
    frames,
    reader,
    async countFrame() { return meta.count; },
  };
}

// ---------------------------------------------------------------------------
// PlayCanvas / SuperSplat .compressed.ply decoder
// ---------------------------------------------------------------------------

function parseGenericPlyHeader(buffer) {
  const bytes = new Uint8Array(buffer, 0, Math.min(buffer.byteLength, 16384));
  let scan = '';
  for (let i = 0; i < bytes.length; i++) scan += String.fromCharCode(bytes[i]);
  const end = /^end_header\r?\n/m.exec(scan);
  if (!end || !/^ply\r?\n/.test(scan) || !/^format binary_little_endian 1\.0\r?$/m.test(scan.slice(0, end.index))) {
    return null;
  }
  const header = scan.slice(0, end.index);
  const elements = [];
  let current = null;
  for (const rawLine of header.split(/\r?\n/)) {
    const line = rawLine.trim();
    const elMatch = /^element\s+(\S+)\s+(\d+)$/.exec(line);
    if (elMatch) {
      current = {name: elMatch[1], count: Number(elMatch[2]), props: [], stride: 0, byName: new Map()};
      elements.push(current);
      continue;
    }
    const propMatch = /^property\s+(\S+)\s+(\S+)$/.exec(line);
    if (propMatch && current) {
      const size = PLY_TYPE_SIZES[propMatch[1]];
      if (!size) return null;
      const prop = {name: propMatch[2], type: propMatch[1], size, offset: current.stride};
      current.props.push(prop);
      current.byName.set(prop.name, prop);
      current.stride += size;
    }
  }
  const byElement = new Map(elements.map(e => [e.name, e]));
  return {
    start: end.index + end[0].length,
    elements,
    byElement,
    antialiased: /^comment\s+antialias(?:ed)?(?:\s+(?:1|true))?\s*$/im.test(header),
  };
}

function isCompressedPlyHeader(parsed) {
  if (!parsed) return false;
  const chunk = parsed.byElement.get('chunk');
  const vertex = parsed.byElement.get('vertex');
  if (!chunk || !vertex) return false;
  return ['packed_position', 'packed_rotation', 'packed_scale', 'packed_color']
    .every(k => vertex.byName.has(k));
}

function decodeCompressedPlyBuffer(buffer) {
  const parsed = parseGenericPlyHeader(buffer);
  if (!isCompressedPlyHeader(parsed)) {
    throw new Error('无效的 .compressed.ply 文件头。');
  }
  const chunkEl = parsed.byElement.get('chunk');
  const vertexEl = parsed.byElement.get('vertex');
  const shEl = parsed.byElement.get('sh');
  const count = vertexEl.count;
  if (!(count > 0)) throw new Error('.compressed.ply 顶点数无效。');
  if (chunkEl.count < Math.ceil(count / 256)) {
    throw new Error('.compressed.ply chunk 数量不足。');
  }

  let cursor = parsed.start;
  let chunkOffset = -1, vertexOffset = -1, shOffset = -1;
  for (const el of parsed.elements) {
    if (el.name === 'chunk') chunkOffset = cursor;
    else if (el.name === 'vertex') vertexOffset = cursor;
    else if (el.name === 'sh') shOffset = cursor;
    cursor += el.count * el.stride;
  }
  if (cursor > buffer.byteLength) {
    throw new Error('.compressed.ply 数据被截断。');
  }

  const reqChunk = name => {
    const p = chunkEl.byName.get(name);
    if (!p) throw new Error(`.compressed.ply 缺少 chunk 属性 ${name}`);
    return p.offset;
  };
  const cMinX = reqChunk('min_x'), cMinY = reqChunk('min_y'), cMinZ = reqChunk('min_z');
  const cMaxX = reqChunk('max_x'), cMaxY = reqChunk('max_y'), cMaxZ = reqChunk('max_z');
  const cMinSx = reqChunk('min_scale_x'), cMinSy = reqChunk('min_scale_y'), cMinSz = reqChunk('min_scale_z');
  const cMaxSx = reqChunk('max_scale_x'), cMaxSy = reqChunk('max_scale_y'), cMaxSz = reqChunk('max_scale_z');
  const hasColorBounds = ['min_r', 'min_g', 'min_b', 'max_r', 'max_g', 'max_b'].every(k => chunkEl.byName.has(k));
  const cMinR = hasColorBounds ? chunkEl.byName.get('min_r').offset : -1;
  const cMinG = hasColorBounds ? chunkEl.byName.get('min_g').offset : -1;
  const cMinB = hasColorBounds ? chunkEl.byName.get('min_b').offset : -1;
  const cMaxR = hasColorBounds ? chunkEl.byName.get('max_r').offset : -1;
  const cMaxG = hasColorBounds ? chunkEl.byName.get('max_g').offset : -1;
  const cMaxB = hasColorBounds ? chunkEl.byName.get('max_b').offset : -1;

  const vPosOff = vertexEl.byName.get('packed_position').offset;
  const vRotOff = vertexEl.byName.get('packed_rotation').offset;
  const vScaleOff = vertexEl.byName.get('packed_scale').offset;
  const vColOff = vertexEl.byName.get('packed_color').offset;

  let shRestProps = [];
  if (shEl && shEl.count > 0) {
    if (shEl.count !== count) throw new Error('.compressed.ply sh 元素数量与顶点数不匹配。');
    for (const p of shEl.props) {
      const m = /^f_rest_(\d+)$/.exec(p.name);
      if (m) shRestProps.push({idx: Number(m[1]), offset: p.offset});
    }
    shRestProps.sort((a, b) => a.idx - b.idx);
    if (!VALID_REST_COUNTS.includes(shRestProps.length)) {
      throw new Error(`.compressed.ply 球谐系数数量不受支持 (${shRestProps.length})。`);
    }
  }
  const shRestCount = shRestProps.length;
  const {buffer: outBuf, floats, numProps} = allocAlignedPly(count, shRestCount, parsed.antialiased);
  const view = new DataView(buffer);
  const u8 = new Uint8Array(buffer);
  const opaOffset = 6 + shRestCount;
  const invSH = 1 / SH_DC;
  const SQRT2 = Math.SQRT2;

  for (let i = 0; i < count; i++) {
    const cBase = chunkOffset + (i >>> 8) * chunkEl.stride;
    const vBase = vertexOffset + i * vertexEl.stride;
    const row = i * numProps;

    const pPos = view.getUint32(vBase + vPosOff, true);
    floats[row]     = lerp(view.getFloat32(cBase + cMinX, true), view.getFloat32(cBase + cMaxX, true), ((pPos >>> 21) & 2047) / 2047);
    floats[row + 1] = lerp(view.getFloat32(cBase + cMinY, true), view.getFloat32(cBase + cMaxY, true), ((pPos >>> 11) & 1023) / 1023);
    floats[row + 2] = lerp(view.getFloat32(cBase + cMinZ, true), view.getFloat32(cBase + cMaxZ, true), (pPos & 2047) / 2047);

    const pCol = view.getUint32(vBase + vColOff, true);
    const cr = ((pCol >>> 24) & 255) / 255;
    const cg = ((pCol >>> 16) & 255) / 255;
    const cb = ((pCol >>> 8) & 255) / 255;
    const ca = (pCol & 255) / 255;
    const r = hasColorBounds ? lerp(view.getFloat32(cBase + cMinR, true), view.getFloat32(cBase + cMaxR, true), cr) : cr;
    const g = hasColorBounds ? lerp(view.getFloat32(cBase + cMinG, true), view.getFloat32(cBase + cMaxG, true), cg) : cg;
    const b = hasColorBounds ? lerp(view.getFloat32(cBase + cMinB, true), view.getFloat32(cBase + cMaxB, true), cb) : cb;
    floats[row + 3] = (r - 0.5) * invSH;
    floats[row + 4] = (g - 0.5) * invSH;
    floats[row + 5] = (b - 0.5) * invSH;

    if (shRestCount > 0) {
      const shBase = shOffset + i * shEl.stride;
      for (let k = 0; k < shRestCount; k++) {
        floats[row + 6 + k] = (u8[shBase + shRestProps[k].offset] / 255 - 0.5) * 8;
      }
    }

    floats[row + opaOffset] = logit(ca);

    const pScale = view.getUint32(vBase + vScaleOff, true);
    floats[row + opaOffset + 1] = lerp(view.getFloat32(cBase + cMinSx, true), view.getFloat32(cBase + cMaxSx, true), ((pScale >>> 21) & 2047) / 2047);
    floats[row + opaOffset + 2] = lerp(view.getFloat32(cBase + cMinSy, true), view.getFloat32(cBase + cMaxSy, true), ((pScale >>> 11) & 1023) / 1023);
    floats[row + opaOffset + 3] = lerp(view.getFloat32(cBase + cMinSz, true), view.getFloat32(cBase + cMaxSz, true), (pScale & 2047) / 2047);

    const pRot = view.getUint32(vBase + vRotOff, true);
    const largest = (pRot >>> 30) & 3;
    const a = (((pRot >>> 20) & 1023) / 1023 - 0.5) * SQRT2;
    const bRot = (((pRot >>> 10) & 1023) / 1023 - 0.5) * SQRT2;
    const c = ((pRot & 1023) / 1023 - 0.5) * SQRT2;
    const d = Math.sqrt(Math.max(0, 1 - (a * a + bRot * bRot + c * c)));
    let rw, rx, ry, rz;
    if (largest === 0) { rw = d; rx = a; ry = bRot; rz = c; }
    else if (largest === 1) { rw = a; rx = d; ry = bRot; rz = c; }
    else if (largest === 2) { rw = a; rx = bRot; ry = d; rz = c; }
    else { rw = a; rx = bRot; ry = c; rz = d; }
    floats[row + opaOffset + 4] = rw;
    floats[row + opaOffset + 5] = rx;
    floats[row + opaOffset + 6] = ry;
    floats[row + opaOffset + 7] = rz;
  }

  return outBuf;
}

async function openCompressedPlySequence(entries, firstParsed, {fps}) {
  let totalBytes = 0;
  const frames = entries.map((entry, index) => {
    totalBytes += entry.file.size;
    return {
      index,
      sourceFrame: Number.isFinite(entry.extracted) ? entry.extracted : index,
      codec: 'ply',
      file: entry.file,
      offset: 0,
      byteLength: entry.file.size,
      points: index === 0 ? firstParsed.byElement.get('vertex').count : null,
      name: entry.rel,
    };
  });

  const reader = createTranscodedReader(async (index, sig) => {
    sig?.throwIfAborted();
    const buf = await frames[index].file.arrayBuffer();
    sig?.throwIfAborted();
    return decodeCompressedPlyBuffer(buf);
  });

  const sourceFrames = frames.map(f => f.sourceFrame);
  return {
    kind: 'compressed-ply-files',
    version: 1,
    codec: 'ply',
    formatLabel: 'Compressed PLY · ply',
    name: deriveSequenceName(entries, /(?:\.compressed)?\.ply$/i),
    fps,
    totalBytes,
    minSourceFrame: Math.min(...sourceFrames),
    maxSourceFrame: Math.max(...sourceFrames),
    frameStep: computeFrameStep(frames),
    frames,
    reader,
    async countFrame(frame, sig) {
      sig?.throwIfAborted();
      const head = await frame.file.slice(0, Math.min(frame.file.size, 16384)).arrayBuffer();
      sig?.throwIfAborted();
      const parsed = parseGenericPlyHeader(head);
      const count = parsed?.byElement.get('vertex')?.count;
      if (!(count > 0)) throw new Error('无法读取 .compressed.ply 顶点数。');
      return count;
    },
  };
}

// ---------------------------------------------------------------------------
// Niantic / Khronos SPZ v1 / v2 / v3 decoder
// ---------------------------------------------------------------------------

function float16ToFloat32(h) {
  const sign = (h & 0x8000) ? -1 : 1;
  const exp = (h >>> 10) & 0x1f;
  const mant = h & 0x3ff;
  if (exp === 0) return sign * Math.pow(2, -14) * (mant / 1024);
  if (exp === 31) return mant ? NaN : sign * Infinity;
  return sign * Math.pow(2, exp - 15) * (1 + mant / 1024);
}

function parseSpzHeader(bytes) {
  if (!bytes || bytes.byteLength < 16) throw new Error('.spz 文件头过短。');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(0, true) !== SPZ_MAGIC) throw new Error('无效的 .spz 魔数（期望 NGSP）。');
  const version = view.getUint32(4, true);
  const numPoints = view.getUint32(8, true);
  const shDegree = view.getUint8(12);
  const fractionalBits = view.getUint8(13);
  const flags = view.getUint8(14);
  const shDim = SH_BAND_COEFFS[shDegree];
  if (version < 1 || version > 3 || !(numPoints > 0) || shDim === undefined) {
    throw new Error(`不支持的 .spz 参数 (v${version}, points=${numPoints}, sh=${shDegree})。`);
  }
  return {version, numPoints, shDegree, shDim, fractionalBits, flags, antialiased: (flags & 1) !== 0};
}

async function readSpzHeader(file, signal) {
  if (!file || file.size < 16) throw new Error('无效的 .spz 文件（体积过小）。');
  signal?.throwIfAborted();
  const prefix = new Uint8Array(await file.slice(0, 16).arrayBuffer());
  signal?.throwIfAborted();
  if (prefix[0] === 0x1f && prefix[1] === 0x8b) {
    return parseSpzHeader(await readGzipPrefix(file, 16, signal));
  }
  const view = new DataView(prefix.buffer, prefix.byteOffset, prefix.byteLength);
  if (view.getUint32(0, true) === SPZ_MAGIC) {
    return parseSpzHeader(prefix);
  }
  throw new Error('无效的 .spz 文件（既不是 gzip 也不是 NGSP 头）。');
}

async function decodeSpzFile(file, signal) {
  signal?.throwIfAborted();
  const raw = new Uint8Array(await file.arrayBuffer());
  signal?.throwIfAborted();
  let bytes;
  if (raw.byteLength >= 2 && raw[0] === 0x1f && raw[1] === 0x8b) {
    bytes = await decompressBytes(raw, 'gzip', signal);
  } else if (raw.byteLength >= 16 && new DataView(raw.buffer, raw.byteOffset, 4).getUint32(0, true) === SPZ_MAGIC) {
    bytes = raw;
  } else {
    throw new Error('无效的 .spz 文件（既不是 gzip 也不是 NGSP 头）。');
  }
  const hdr = parseSpzHeader(bytes);
  const {version, numPoints, shDim, fractionalBits, antialiased} = hdr;
  const posBytes = version === 1 ? numPoints * 6 : numPoints * 9;
  const alphaBytes = numPoints;
  const colorBytes = numPoints * 3;
  const scaleBytes = numPoints * 3;
  const rotBytes = version >= 3 ? numPoints * 4 : numPoints * 3;
  const shBytes = numPoints * shDim * 3;
  const expected = 16 + posBytes + alphaBytes + colorBytes + scaleBytes + rotBytes + shBytes;
  if (bytes.byteLength < expected) {
    throw new Error(`.spz 解压后数据被截断 (${bytes.byteLength} < ${expected})。`);
  }

  const posOff = 16;
  const alphaOff = posOff + posBytes;
  const colorOff = alphaOff + alphaBytes;
  const scaleOff = colorOff + colorBytes;
  const rotOff = scaleOff + scaleBytes;
  const shOff = rotOff + rotBytes;

  const shRestCount = shDim * 3;
  const {buffer: outBuf, floats, numProps} = allocAlignedPly(numPoints, shRestCount, antialiased);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const opaOffset = 6 + shRestCount;
  const invPosScale = Math.pow(2, -fractionalBits);
  const invColorScale = 1 / 0.15;
  const SQRT1_2 = Math.SQRT1_2;
  const q = new Float32Array(4);

  for (let i = 0; i < numPoints; i++) {
    const row = i * numProps;

    if (version === 1) {
      const o = posOff + i * 6;
      floats[row]     = float16ToFloat32(view.getUint16(o, true));
      floats[row + 1] = float16ToFloat32(view.getUint16(o + 2, true));
      floats[row + 2] = float16ToFloat32(view.getUint16(o + 4, true));
    } else {
      const o = posOff + i * 9;
      for (let axis = 0; axis < 3; axis++) {
        const b = o + axis * 3;
        let v = bytes[b] | (bytes[b + 1] << 8) | (bytes[b + 2] << 16);
        if (v & 0x800000) v -= 0x1000000;
        floats[row + axis] = v * invPosScale;
      }
    }

    const c3 = colorOff + i * 3;
    floats[row + 3] = (bytes[c3] / 255 - 0.5) * invColorScale;
    floats[row + 4] = (bytes[c3 + 1] / 255 - 0.5) * invColorScale;
    floats[row + 5] = (bytes[c3 + 2] / 255 - 0.5) * invColorScale;

    if (shDim > 0) {
      const srcBase = shOff + i * shRestCount;
      for (let k = 0; k < shDim; k++) {
        const s = srcBase + k * 3;
        floats[row + 6 + k]               = (bytes[s] - 128) / 128;
        floats[row + 6 + shDim + k]       = (bytes[s + 1] - 128) / 128;
        floats[row + 6 + 2 * shDim + k]   = (bytes[s + 2] - 128) / 128;
      }
    }

    floats[row + opaOffset] = logit(bytes[alphaOff + i] / 255);

    const s3 = scaleOff + i * 3;
    floats[row + opaOffset + 1] = bytes[s3] / 16 - 10;
    floats[row + opaOffset + 2] = bytes[s3 + 1] / 16 - 10;
    floats[row + opaOffset + 3] = bytes[s3 + 2] / 16 - 10;

    if (version >= 3) {
      let comp = view.getUint32(rotOff + i * 4, true);
      const iLargest = comp >>> 30;
      let sumSq = 0;
      for (let k = 3; k >= 0; k--) {
        if (k !== iLargest) {
          const mag = comp & 511;
          const neg = (comp >>> 9) & 1;
          comp >>>= 10;
          const val = (neg ? -1 : 1) * SQRT1_2 * (mag / 511);
          q[k] = val;
          sumSq += val * val;
        }
      }
      q[iLargest] = Math.sqrt(Math.max(0, 1 - sumSq));
      floats[row + opaOffset + 4] = q[3];
      floats[row + opaOffset + 5] = q[0];
      floats[row + opaOffset + 6] = q[1];
      floats[row + opaOffset + 7] = q[2];
    } else {
      const r3 = rotOff + i * 3;
      const rx = bytes[r3] / 127.5 - 1;
      const ry = bytes[r3 + 1] / 127.5 - 1;
      const rz = bytes[r3 + 2] / 127.5 - 1;
      const rw = Math.sqrt(Math.max(0, 1 - (rx * rx + ry * ry + rz * rz)));
      floats[row + opaOffset + 4] = rw;
      floats[row + opaOffset + 5] = rx;
      floats[row + opaOffset + 6] = ry;
      floats[row + opaOffset + 7] = rz;
    }
  }

  return outBuf;
}

async function openSpzSequence(files, {fps, signal}) {
  const entries = sortFileEntries(files);
  const firstHdr = await readSpzHeader(entries[0].file, signal);

  let totalBytes = 0;
  const frames = entries.map((entry, index) => {
    totalBytes += entry.file.size;
    return {
      index,
      sourceFrame: Number.isFinite(entry.extracted) ? entry.extracted : index,
      codec: 'ply',
      file: entry.file,
      offset: 0,
      byteLength: entry.file.size,
      points: index === 0 ? firstHdr.numPoints : null,
      name: entry.rel,
    };
  });

  const reader = createTranscodedReader((index, sig) => decodeSpzFile(frames[index].file, sig));
  const sourceFrames = frames.map(f => f.sourceFrame);
  return {
    kind: 'spz-files',
    version: 1,
    codec: 'ply',
    formatLabel: `SPZ v${firstHdr.version} · ply`,
    name: deriveSequenceName(entries, /\.spz$/i),
    fps,
    totalBytes,
    minSourceFrame: Math.min(...sourceFrames),
    maxSourceFrame: Math.max(...sourceFrames),
    frameStep: computeFrameStep(frames),
    frames,
    reader,
    async countFrame(frame, sig) {
      return (await readSpzHeader(frame.file, sig)).numPoints;
    },
  };
}

// ---------------------------------------------------------------------------
// antimatter15 .splat (32 bytes / splat) decoder
// ---------------------------------------------------------------------------

function decodeSplatBuffer(buffer) {
  if (buffer.byteLength < 32 || buffer.byteLength % 32 !== 0) {
    throw new Error('无效的 .splat 文件：文件大小必须是 32 字节的正整数倍。');
  }
  const count = buffer.byteLength / 32;
  const {buffer: outBuf, floats, numProps} = allocAlignedPly(count, 0, false);
  const view = new DataView(buffer);
  const u8 = new Uint8Array(buffer);
  const invSH = 1 / SH_DC;

  for (let i = 0; i < count; i++) {
    const off = i * 32;
    const row = i * numProps;
    floats[row]     = view.getFloat32(off, true);
    floats[row + 1] = view.getFloat32(off + 4, true);
    floats[row + 2] = view.getFloat32(off + 8, true);

    floats[row + 3] = (u8[off + 24] / 255 - 0.5) * invSH;
    floats[row + 4] = (u8[off + 25] / 255 - 0.5) * invSH;
    floats[row + 5] = (u8[off + 26] / 255 - 0.5) * invSH;
    floats[row + 6] = logit(u8[off + 27] / 255);

    floats[row + 7] = Math.log(Math.max(1e-7, view.getFloat32(off + 12, true)));
    floats[row + 8] = Math.log(Math.max(1e-7, view.getFloat32(off + 16, true)));
    floats[row + 9] = Math.log(Math.max(1e-7, view.getFloat32(off + 20, true)));

    floats[row + 10] = (u8[off + 28] - 128) / 128;
    floats[row + 11] = (u8[off + 29] - 128) / 128;
    floats[row + 12] = (u8[off + 30] - 128) / 128;
    floats[row + 13] = (u8[off + 31] - 128) / 128;
  }

  return outBuf;
}

async function openSplatSequence(files, {fps}) {
  const entries = sortFileEntries(files);
  let totalBytes = 0;
  const frames = entries.map((entry, index) => {
    const size = entry.file.size;
    if (size < 32 || size % 32 !== 0) {
      throw new Error(`无效的 .splat 文件（${entry.file.name}）：文件大小必须是 32 字节的正整数倍。`);
    }
    totalBytes += size;
    return {
      index,
      sourceFrame: Number.isFinite(entry.extracted) ? entry.extracted : index,
      codec: 'ply',
      file: entry.file,
      offset: 0,
      byteLength: size,
      points: size / 32,
      name: entry.rel,
    };
  });

  const reader = createTranscodedReader(async (index, sig) => {
    sig?.throwIfAborted();
    const buf = await frames[index].file.arrayBuffer();
    sig?.throwIfAborted();
    return decodeSplatBuffer(buf);
  });

  const sourceFrames = frames.map(f => f.sourceFrame);
  return {
    kind: 'splat-files',
    version: 1,
    codec: 'ply',
    formatLabel: 'SPLAT · ply',
    name: deriveSequenceName(entries, /\.splat$/i),
    fps,
    totalBytes,
    minSourceFrame: Math.min(...sourceFrames),
    maxSourceFrame: Math.max(...sourceFrames),
    frameStep: computeFrameStep(frames),
    frames,
    reader,
  };
}

// ---------------------------------------------------------------------------
// Declarative Format Registry & Boundary Entrypoint
// ---------------------------------------------------------------------------

async function hasGsseqMagic(file, signal) {
  if (!file || file.size < 16) return false;
  signal?.throwIfAborted();
  const head = await file.slice(0, 4).arrayBuffer();
  signal?.throwIfAborted();
  return head.byteLength === 4 && new DataView(head).getUint32(0, true) === GSEQ_MAGIC;
}

async function openPlyFiles(matched, ctx) {
  const entries = sortFileEntries(matched);
  ctx.signal?.throwIfAborted();
  const head = await entries[0].file.slice(0, Math.min(entries[0].file.size, 16384)).arrayBuffer();
  ctx.signal?.throwIfAborted();
  const parsed = parseGenericPlyHeader(head);
  if (isCompressedPlyHeader(parsed)) {
    return openCompressedPlySequence(entries, parsed, ctx);
  }
  return inspectLocalPlySequence(ctx.allFiles, {fps: ctx.fps});
}

async function openFtcFile(matched, ctx) {
  const file = matched[0];
  ctx.signal?.throwIfAborted();
  const meta = await inspectLocalFtc(file);
  ctx.signal?.throwIfAborted();
  const fps = 30;
  const duration = meta.sequence.duration;
  const frameCount = Math.max(1, Math.round(duration * fps));
  const avgPts = Math.round(meta.totalPoints / Math.max(1, meta.sequence.segments.length));
  const avgBytes = Math.round(file.size / frameCount);
  const frames = Array.from({length: frameCount}, (_, index) => ({
    index,
    sourceFrame: index,
    codec: 'ftc1',
    file,
    offset: 0,
    byteLength: avgBytes,
    points: avgPts,
    name: `t=${(index / fps).toFixed(2)}s`,
  }));
  return {
    kind: 'ftc-file',
    version: 1,
    codec: 'ftc1',
    formatLabel: `FTC1 · ${meta.sequence.segments.length} 段 4D`,
    name: (file.name || 'model.ftc').replace(/\.ftc$/i, ''),
    file,
    ftcMetadata: meta,
    duration,
    fps,
    totalBytes: file.size,
    minSourceFrame: 0,
    maxSourceFrame: frameCount - 1,
    frameStep: 1,
    frames,
  };
}

const FORMAT_REGISTRY = [
  {
    id: 'ftc',
    select: files => files.filter(f => /\.ftc$/i.test(f.name || '')),
    open: openFtcFile,
  },
  {
    id: 'ply',
    select: files => files.filter(f => /\.ply$/i.test(f.name || '')),
    open: openPlyFiles,
  },
  {
    id: 'sog',
    select: files => files.filter(f => /\.sog$/i.test(f.name || '')),
    open: openSogZipSequence,
  },
  {
    id: 'spz',
    select: files => files.filter(f => /\.spz$/i.test(f.name || '')),
    open: openSpzSequence,
  },
  {
    id: 'splat',
    select: files => files.filter(f => /\.splat$/i.test(f.name || '')),
    open: openSplatSequence,
  },
  {
    id: 'i3dv',
    select: files => files.filter(f => f.size > 32 && /\.i3dv$/i.test(f.name || '')),
    open: (_matched, ctx) => inspectLocalPlySequence(ctx.allFiles, {fps: ctx.fps}),
  },
  {
    id: 'gsseq',
    select: files => files.filter(f => /\.(gsseq|gseq)$/i.test(f.name || '')),
    open: (matched, ctx) => inspectGsseqFile(matched[0], {signal: ctx.signal}),
  },
  {
    id: 'sog-unpacked',
    select: files => {
      const hasMeta = files.some(f => /(?:^|\/)meta\.json$/i.test(normZipPath(f.webkitRelativePath || f.name)));
      const hasWebp = files.some(f => /\.webp$/i.test(f.name || ''));
      return hasMeta && hasWebp ? files : [];
    },
    open: openSogUnpackedFolder,
  },
];

export async function openViewerFiles(fileList, {fps = 25, signal} = {}) {
  const allFiles = Array.from(fileList || []).filter(Boolean);
  if (!allFiles.length) throw new Error('未选择任何文件。');
  const validFps = Number.isFinite(fps) && fps > 0 ? fps : 25;

  if (allFiles.length === 1) {
    const single = allFiles[0];
    if (/\.(gsseq|gseq)$/i.test(single.name || '') || await hasGsseqMagic(single, signal)) {
      return inspectGsseqFile(single, {signal});
    }
  }

  const ctx = {allFiles, fps: validFps, signal};
  for (const format of FORMAT_REGISTRY) {
    const matched = format.select(allFiles);
    if (matched.length) return format.open(matched, ctx);
  }

  for (const file of allFiles) {
    if (await hasGsseqMagic(file, signal)) return inspectGsseqFile(file, {signal});
  }

  throw new Error('未找到可播放的 .gsseq、.ply、.sog、.spz、.splat 或 .i3dv 文件。');
}

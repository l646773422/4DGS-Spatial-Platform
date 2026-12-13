#!/usr/bin/env node
'use strict';

/**
 * Pack a folder of PlayCanvas SOG v2/v3 (.sog) frames directly into a single
 * random-access .gsseq v2 container (codec: "sog-quantized", compression: "none"),
 * bypassing intermediate .ply files and runtime WebP decoding.
 */

const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { parseZipEntries } = require('./sog-to-ply.cjs');

const MAGIC = Buffer.from('GSEQ', 'ascii');
const SH_BAND_COEFFS = [0, 3, 8, 15];
const FRAME_PATTERN = /frame[_-]?(\d+)/gi;
const NATURAL_SPLIT = /(\d+)/;

const PLAYWRIGHT_PATH = process.env.PLAYWRIGHT_MODULE || 'D:/Projects/i3DV/4D-Editing-Results/dist/object-deps/playwright/package';
const CHROME_PATH = process.env.CHROME_EXECUTABLE || 'C:/Program Files/Google/Chrome/Application/chrome.exe';

function requirePlaywright() {
  try {
    return require(PLAYWRIGHT_PATH);
  } catch {
    return require('playwright');
  }
}

function naturalKey(text) {
  return text.split(NATURAL_SPLIT).map(part => (/^\d+$/.test(part) ? Number(part) : part.toLowerCase()));
}

function compareNatural(a, b) {
  const ka = naturalKey(a);
  const kb = naturalKey(b);
  const len = Math.min(ka.length, kb.length);
  for (let i = 0; i < len; i++) {
    if (ka[i] === kb[i]) continue;
    if (typeof ka[i] === 'number' && typeof kb[i] === 'number') return ka[i] - kb[i];
    return String(ka[i]).localeCompare(String(kb[i]));
  }
  return ka.length - kb.length;
}

function extractFrameNumber(relPath) {
  const norm = relPath.replace(/\\/g, '/');
  let match;
  let lastFrame = null;
  FRAME_PATTERN.lastIndex = 0;
  while ((match = FRAME_PATTERN.exec(norm)) !== null) {
    lastFrame = Number(match[1]);
  }
  if (Number.isSafeInteger(lastFrame)) return lastFrame;
  const stem = path.posix.basename(norm, path.posix.extname(norm));
  const stemNums = stem.match(/\d+/g);
  if (stemNums?.length) return Number(stemNums.at(-1));
  return null;
}

function align8(value) {
  const rem = value % 8;
  return rem === 0 ? value : value + (8 - rem);
}

function buildSog2FrameSize(count, shNCount, shBands) {
  const shCoeffs = SH_BAND_COEFFS[shBands];
  if (shCoeffs === undefined) {
    throw new Error(`Unsupported SH bands ${shBands} (expected 0..3)`);
  }
  const shStride = shCoeffs > 0 ? Math.ceil((shCoeffs * 3) / 4) : 0;
  return 48 + 4096 + count * 20 + (shCoeffs > 0 ? shNCount * shStride * 4 : 0);
}

const DECODER_HTML = `<!doctype html>
<html><body><script>
const glCanvas = document.createElement('canvas');
glCanvas.width = 4;
glCanvas.height = 4;
const gl = glCanvas.getContext('webgl2', { alpha: true, antialias: false });
if (!gl) throw new Error('WebGL2 unavailable in headless Chrome');
const fbo = gl.createFramebuffer();
const tex = gl.createTexture();

async function decodeWebpRGBA(bytes) {
  const blob = new Blob([bytes], { type: 'image/webp' });
  const bmp = await createImageBitmap(blob, { premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
  const w = bmp.width, h = bmp.height;
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
  gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, bmp);
  bmp.close();
  gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
  const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
  if (status !== gl.FRAMEBUFFER_COMPLETE) {
    throw new Error('FBO incomplete while reading WebP: ' + status);
  }
  const out = new Uint8Array(w * h * 4);
  gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, out);
  const err = gl.getError();
  if (err !== gl.NO_ERROR) throw new Error('WebGL error reading WebP: ' + err);
  return { data: out, width: w, height: h };
}

function patchCodebook(cb) {
  if (Array.isArray(cb) && cb[0] === null) {
    cb[0] = cb[1] + (cb[1] - cb[255]) / 255;
  }
}

function buildSog2Buffer(meta, textures) {
  const version = meta.version;
  if (!(version >= 2)) {
    throw new Error('Unsupported SOG version ' + version + ' (only v2/v3 supported)');
  }
  const isV3 = version === 3;
  const quatEncoding = isV3 ? 0 : 1;
  patchCodebook(meta.scales?.codebook);
  patchCodebook(meta.sh0?.codebook);
  patchCodebook(meta.shN?.codebook);

  const count = meta.count | 0;
  const shBands = meta.shN?.bands ?? 0;
  const shCoeffs = ([0, 3, 8, 15])[shBands];
  if (!(count > 0) || shCoeffs === undefined) {
    throw new Error('Invalid SOG count=' + count + ' or bands=' + shBands);
  }
  const hasShN = shBands > 0;
  const shNCount = hasShN ? (meta.shN?.count | 0) : 0;
  if (hasShN && !(shNCount > 0)) {
    throw new Error('Invalid SOG shN.count=' + shNCount);
  }
  if (quatEncoding === 1 && shNCount > 65535) {
    throw new Error('SOG v2 with shNCount > 65535 is not supported');
  }
  const shStride = hasShN ? Math.ceil((shCoeffs * 3) / 4) : 0;
  const flags = ((hasShN && shNCount > 65535 && quatEncoding === 0) ? 1 : 0) | ((meta.antialias || meta.antialiased) ? 2 : 0);

  const meansBytes = count * 8;
  const attrBytes = count * 4;
  const shBytes = hasShN ? shNCount * shStride * 4 : 0;
  const totalBytes = 48 + 4096 + meansBytes + attrBytes * 3 + shBytes;

  const buf = new ArrayBuffer(totalBytes);
  const view = new DataView(buf);
  view.setUint32(0, 0x32474F53, true); // 'SOG2'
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

  const SH_DC = 0.28209479177387814;
  const sCb = meta.scales.codebook;
  const cCb = meta.sh0.codebook;
  const nCb = meta.shN?.codebook;
  const lut = new Float32Array(buf, 48, 256 * 4);
  for (let i = 0; i < 256; i++) {
    const o = i * 4;
    lut[o] = Math.exp(sCb[i]);
    lut[o + 1] = 0.5 + SH_DC * cCb[i];
    lut[o + 2] = hasShN ? nCb[i] : 0;
    lut[o + 3] = isV3 ? Math.min(1, (i / 204) * (i / 204)) : (i / 255);
  }

  let off = 48 + 4096;
  const meansLabel = new Uint16Array(buf, off, count * 4);
  off += meansBytes;
  const quatMeta = new Uint8Array(buf, off, attrBytes);
  off += attrBytes;
  const scale = new Uint8Array(buf, off, attrBytes);
  off += attrBytes;
  const sh0 = new Uint8Array(buf, off, attrBytes);
  off += attrBytes;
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
      throw new Error('SOG shN label out of bounds: ' + label + ' >= ' + shNCount);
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

window.convertSog2Frame = async function(index) {
  const res = await fetch('/frame?i=' + index);
  if (!res.ok) throw new Error('Failed to fetch frame bundle ' + index + ': ' + res.status);
  const raw = await res.arrayBuffer();
  const hdrLen = new DataView(raw, 0, 4).getUint32(0, true);
  const hdrJson = JSON.parse(new TextDecoder().decode(new Uint8Array(raw, 4, hdrLen)));
  const payloadBase = 4 + hdrLen;
  const meta = hdrJson.meta;

  const decodedEntries = await Promise.all(
    Object.entries(hdrJson.files).map(async ([name, span]) => {
      const bytes = new Uint8Array(raw, payloadBase + span[0], span[1]);
      return [name, await decodeWebpRGBA(bytes)];
    })
  );
  const textures = Object.fromEntries(decodedEntries);
  const sog2Buf = buildSog2Buffer(meta, textures);

  const post = await fetch('/save?i=' + index, {
    method: 'POST',
    headers: { 'Content-Type': 'application/octet-stream' },
    body: sog2Buf,
  });
  if (!post.ok) throw new Error('Failed to save frame ' + index + ': ' + post.status);
  return {
    count: meta.count,
    byteLength: sog2Buf.byteLength,
    bands: meta.shN?.bands ?? 0,
  };
};
</script></body></html>`;

function buildAlignedHeader(seqName, fps, frameMeta) {
  const makePayload = frames => {
    const json = JSON.stringify({
      version: 2,
      codec: 'sog-quantized',
      compression: 'none',
      name: seqName,
      fps,
      frameCount: frames.length,
      frames,
    });
    const raw = Buffer.from(json, 'utf8');
    const totalHdr = align8(8 + raw.length) - 8;
    if (totalHdr === raw.length) return raw;
    return Buffer.concat([raw, Buffer.alloc(totalHdr - raw.length, 0x20)]);
  };

  let headerLen = makePayload(frameMeta).length;
  for (let pass = 0; pass < 4; pass++) {
    let cursor = align8(8 + headerLen);
    for (const item of frameMeta) {
      item.offset = cursor;
      cursor = align8(cursor + item.byteLength);
    }
    const nextLen = makePayload(frameMeta).length;
    if (nextLen <= headerLen) break;
    headerLen = nextLen;
  }

  let cursor = align8(8 + headerLen);
  for (const item of frameMeta) {
    item.offset = cursor;
    cursor = align8(cursor + item.byteLength);
  }
  const finalBuf = makePayload(frameMeta);
  if (finalBuf.length !== headerLen) {
    // Re-run once if header shrunk/grew cleanly to exact length.
    cursor = align8(8 + finalBuf.length);
    for (const item of frameMeta) {
      item.offset = cursor;
      cursor = align8(cursor + item.byteLength);
    }
    const reencoded = makePayload(frameMeta);
    if (reencoded.length < finalBuf.length) {
      return Buffer.concat([reencoded, Buffer.alloc(finalBuf.length - reencoded.length, 0x20)]);
    }
    return reencoded;
  }
  return finalBuf;
}

async function packSogDirectory(inputDir, outputPath, { fps = 25, name = null, concurrency = 4, minFrame = null, maxFrame = null } = {}) {
  const entries = fs.readdirSync(inputDir, { withFileTypes: true });
  let discovered = [];
  entries.forEach((entry, idx) => {
    if (!entry.isFile() || !entry.name.toLowerCase().endsWith('.sog')) return;
    const fullPath = path.join(inputDir, entry.name);
    const extracted = extractFrameNumber(entry.name);
    discovered.push({
      sourceFrame: Number.isSafeInteger(extracted) ? extracted : idx,
      name: entry.name,
      filePath: fullPath,
    });
  });

  discovered.sort((a, b) => a.sourceFrame - b.sourceFrame || compareNatural(a.name, b.name));
  if (Number.isFinite(minFrame)) {
    discovered = discovered.filter(item => item.sourceFrame >= minFrame);
  }
  if (Number.isFinite(maxFrame)) {
    discovered = discovered.filter(item => item.sourceFrame <= maxFrame);
  }
  if (!discovered.length) {
    throw new Error(`No .sog files matched in ${inputDir}`);
  }

  const seqName = (name && name.trim()) || path.basename(path.resolve(inputDir));
  const frameMeta = [];
  for (const item of discovered) {
    const zipEntries = parseZipEntries(fs.readFileSync(item.filePath));
    const metaBuf = zipEntries.get('meta.json');
    if (!metaBuf) throw new Error(`Missing meta.json in ${item.filePath}`);
    const meta = JSON.parse(metaBuf.toString('utf8'));
    if (!(meta.version >= 2)) {
      throw new Error(`Unsupported SOG version ${meta.version} in ${item.filePath} (expected >= 2)`);
    }
    const shBands = meta.shN?.bands ?? 0;
    const shNCount = shBands > 0 ? (meta.shN?.count | 0) : 0;
    if (meta.version !== 3 && shNCount > 65535) {
      throw new Error(`SOG v2 shNCount=${shNCount} > 65535 not supported in ${item.filePath}`);
    }
    const byteLength = buildSog2FrameSize(meta.count | 0, shNCount, shBands);
    frameMeta.push({
      sourceFrame: item.sourceFrame,
      offset: 0,
      byteLength,
      points: meta.count | 0,
    });
  }

  const headerBytes = buildAlignedHeader(seqName, fps, frameMeta);
  const outResolved = path.resolve(outputPath);
  fs.mkdirSync(path.dirname(outResolved), { recursive: true });
  const tmpPath = outResolved + '.tmp';
  let fd = fs.openSync(tmpPath, 'w+');

  const lenBuf = Buffer.allocUnsafe(4);
  lenBuf.writeUInt32LE(headerBytes.length, 0);
  fs.writeSync(fd, MAGIC, 0, 4, 0);
  fs.writeSync(fd, lenBuf, 0, 4, 4);
  fs.writeSync(fd, headerBytes, 0, headerBytes.length, 8);
  const padAfterHeader = frameMeta[0].offset - (8 + headerBytes.length);
  if (padAfterHeader > 0) {
    fs.writeSync(fd, Buffer.alloc(padAfterHeader), 0, padAfterHeader, 8 + headerBytes.length);
  }

  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    if (req.method === 'GET' && url.pathname === '/') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(DECODER_HTML);
      return;
    }
    if (req.method === 'GET' && url.pathname === '/frame') {
      const i = Number(url.searchParams.get('i'));
      const item = discovered[i];
      if (!Number.isInteger(i) || !item) {
        res.writeHead(404).end('Invalid frame index');
        return;
      }
      const map = parseZipEntries(fs.readFileSync(item.filePath));
      const meta = JSON.parse(map.get('meta.json').toString('utf8'));
      const fileNames = [
        ...(meta.means?.files ?? []),
        ...(meta.quats?.files ?? []),
        ...(meta.scales?.files ?? []),
        ...(meta.sh0?.files ?? []),
        ...(meta.shN?.files ?? []),
      ];
      const files = {};
      const chunks = [];
      let cursor = 0;
      for (const fname of fileNames) {
        const buf = map.get(fname);
        if (!buf) throw new Error(`Missing ${fname} inside ${item.filePath}`);
        files[fname] = [cursor, buf.length];
        chunks.push(buf);
        cursor += buf.length;
      }
      const hdrBytes = Buffer.from(JSON.stringify({ meta, files }), 'utf8');
      const hdrLenBuf = Buffer.allocUnsafe(4);
      hdrLenBuf.writeUInt32LE(hdrBytes.length, 0);
      res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
      res.end(Buffer.concat([hdrLenBuf, hdrBytes, ...chunks]));
      return;
    }
    if (req.method === 'POST' && url.pathname === '/save') {
      const i = Number(url.searchParams.get('i'));
      const metaEntry = frameMeta[i];
      if (!Number.isInteger(i) || !metaEntry) {
        res.writeHead(404).end('Invalid frame index');
        return;
      }
      const chunks = [];
      req.on('data', chunk => chunks.push(chunk));
      req.on('end', () => {
        try {
          const frameBuf = Buffer.concat(chunks);
          if (frameBuf.length !== metaEntry.byteLength) {
            throw new Error(`Frame ${i} size mismatch: got ${frameBuf.length}, expected ${metaEntry.byteLength}`);
          }
          let written = 0;
          while (written < frameBuf.length) {
            written += fs.writeSync(fd, frameBuf, written, frameBuf.length - written, metaEntry.offset + written);
          }
          if (i < frameMeta.length - 1) {
            const padLen = frameMeta[i + 1].offset - (metaEntry.offset + metaEntry.byteLength);
            if (padLen > 0) {
              fs.writeSync(fd, Buffer.alloc(padLen), 0, padLen, metaEntry.offset + metaEntry.byteLength);
            }
          }
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end('{"ok":true}');
        } catch (err) {
          res.writeHead(500).end(err.message);
        }
      });
      return;
    }
    res.writeHead(404).end('Not found');
  });

  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const origin = `http://127.0.0.1:${port}/`;

  const { chromium } = requirePlaywright();
  const browser = await chromium.launch({
    headless: true,
    executablePath: fs.existsSync(CHROME_PATH) ? CHROME_PATH : undefined,
    args: ['--enable-webgl', '--ignore-gpu-blocklist'],
  });

  try {
    const workerCount = Math.max(1, Math.min(concurrency, discovered.length));
    const pages = await Promise.all(
      Array.from({ length: workerCount }, async () => {
        const page = await browser.newPage();
        await page.goto(origin);
        return page;
      })
    );

    let nextIdx = 0;
    let completed = 0;
    let totalPoints = 0;
    const t0 = Date.now();

    await Promise.all(
      pages.map(async page => {
        while (true) {
          const i = nextIdx++;
          if (i >= discovered.length) break;
          const info = await page.evaluate(idx => window.convertSog2Frame(idx), i);
          totalPoints += info.count;
          completed++;
          if (completed % 10 === 0 || completed === discovered.length) {
            const elapsed = ((Date.now() - t0) / 1000).toFixed(1);
            console.log(`[${completed}/${discovered.length}] ${discovered[i].name} -> ${info.count} splats (${(info.byteLength / 1048576).toFixed(2)} MiB) [${elapsed}s]`);
          }
        }
      })
    );

    fs.closeSync(fd);
    fd = null;
    fs.renameSync(tmpPath, outResolved);

    const summary = {
      version: 2,
      codec: 'sog-quantized',
      compression: 'none',
      name: seqName,
      fps,
      frameCount: frameMeta.length,
      sourceFrames: frameMeta.map(m => m.sourceFrame),
      totalPoints,
      output: outResolved,
      totalBytes: fs.statSync(outResolved).size,
    };
    console.log(JSON.stringify(summary, null, 2));
    return summary;
  } finally {
    if (fd !== null) {
      try { fs.closeSync(fd); } catch {}
    }
    if (fs.existsSync(tmpPath)) {
      try { fs.unlinkSync(tmpPath); } catch {}
    }
    await browser.close();
    server.close();
  }
}

function main() {
  const args = process.argv.slice(2);
  let inputDir = null;
  let outputPath = null;
  let fps = 25;
  let name = null;
  let concurrency = 4;
  let minFrame = null;
  let maxFrame = null;

  for (let i = 0; i < args.length; i++) {
    if (args[i] === '-o' || args[i] === '--output') outputPath = args[++i];
    else if (args[i] === '--fps') fps = Number(args[++i]);
    else if (args[i] === '--name') name = args[++i];
    else if (args[i] === '--concurrency') concurrency = Number(args[++i]);
    else if (args[i] === '--min-frame') minFrame = Number(args[++i]);
    else if (args[i] === '--max-frame') maxFrame = Number(args[++i]);
    else if (!inputDir) inputDir = args[i];
  }

  if (!inputDir || !(fps > 0) || !(concurrency >= 1)) {
    console.error('Usage: node tools/pack-sog-gsseq-v2.cjs <sog_dir> [-o <out.gsseq>] [--fps 25] [--name <name>] [--concurrency 4] [--min-frame N] [--max-frame N]');
    process.exit(2);
  }
  const resolvedIn = path.resolve(inputDir);
  const resolvedOut = path.resolve(outputPath || resolvedIn + '_v2.gsseq');
  packSogDirectory(resolvedIn, resolvedOut, {
    fps,
    name,
    concurrency: Math.floor(concurrency),
    minFrame: Number.isFinite(minFrame) ? minFrame : null,
    maxFrame: Number.isFinite(maxFrame) ? maxFrame : null,
  }).catch(err => {
    console.error(err);
    process.exit(1);
  });
}

if (require.main === module) main();
module.exports = { packSogDirectory, buildSog2FrameSize };

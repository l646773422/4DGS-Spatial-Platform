#!/usr/bin/env node
'use strict';

/**
 * Decode PlayCanvas SOG v1/v2/v3 (.sog ZIP + lossless WebP) frames into
 * native binary little-endian 3DGS .ply files (using Chrome WebGL2 for
 * bit-exact unpremultiplied WebP pixel extraction).
 */

const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const zlib = require('node:zlib');

const PLAYWRIGHT_PATH = process.env.PLAYWRIGHT_MODULE || 'D:/Projects/i3DV/4D-Editing-Results/dist/object-deps/playwright/package';
const CHROME_PATH = process.env.CHROME_EXECUTABLE || 'C:/Program Files/Google/Chrome/Application/chrome.exe';

function requirePlaywright() {
  try {
    return require(PLAYWRIGHT_PATH);
  } catch {
    return require('playwright');
  }
}

function parseZipEntries(buffer) {
  // Locate End of Central Directory (signature 0x06054b50) from the tail.
  let eocd = -1;
  const minPos = Math.max(0, buffer.length - 65557);
  for (let i = buffer.length - 22; i >= minPos; i--) {
    if (buffer.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('Invalid ZIP / SOG container (missing EOCD)');

  const cdCount = buffer.readUInt16LE(eocd + 10);
  const cdOffset = buffer.readUInt32LE(eocd + 16);
  const entries = new Map();
  let ptr = cdOffset;

  for (let i = 0; i < cdCount; i++) {
    if (buffer.readUInt32LE(ptr) !== 0x02014b50) {
      throw new Error(`Invalid ZIP central directory header at ${ptr}`);
    }
    const method = buffer.readUInt16LE(ptr + 10);
    const compSize = buffer.readUInt32LE(ptr + 20);
    const nameLen = buffer.readUInt16LE(ptr + 28);
    const extraLen = buffer.readUInt16LE(ptr + 30);
    const commentLen = buffer.readUInt16LE(ptr + 32);
    const localOffset = buffer.readUInt32LE(ptr + 42);
    const name = buffer.toString('utf8', ptr + 46, ptr + 46 + nameLen);
    ptr += 46 + nameLen + extraLen + commentLen;

    if (buffer.readUInt32LE(localOffset) !== 0x04034b50) {
      throw new Error(`Invalid ZIP local file header for ${name}`);
    }
    const lNameLen = buffer.readUInt16LE(localOffset + 26);
    const lExtraLen = buffer.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + lNameLen + lExtraLen;
    const rawSlice = buffer.subarray(dataStart, dataStart + compSize);

    let data;
    if (method === 0) data = rawSlice;
    else if (method === 8) data = zlib.inflateRawSync(rawSlice);
    else throw new Error(`Unsupported ZIP compression method ${method} for ${name}`);
    entries.set(name, data);
  }
  return entries;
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

function buildAlignedPlyHeader(count, shRestCount) {
  const props = [
    'x', 'y', 'z',
    'f_dc_0', 'f_dc_1', 'f_dc_2',
  ];
  for (let i = 0; i < shRestCount; i++) props.push('f_rest_' + i);
  props.push('opacity', 'scale_0', 'scale_1', 'scale_2', 'rot_0', 'rot_1', 'rot_2', 'rot_3');

  const lines = [
    'ply',
    'format binary_little_endian 1.0',
    'comment converted from SOG by tools/converters/sog-to-ply.cjs',
    'element vertex ' + count,
    ...props.map(p => 'property float ' + p),
    'end_header',
  ];
  const base = lines.join('\\n') + '\\n';
  const rem = base.length % 4;
  if (rem !== 0) {
    const pad = 4 - rem;
    lines.splice(2, 0, 'comment align ' + 'x'.repeat((pad + 3) % 4));
  }
  // Compute exact 4-byte aligned header iteratively via single pad comment.
  const withoutPad = lines.filter(l => !l.startsWith('comment align '));
  const prefix = withoutPad.slice(0, 2);
  const suffix = withoutPad.slice(2);
  for (let k = 0; k < 4; k++) {
    const candidate = [...prefix, 'comment align ' + '0'.repeat(k), ...suffix].join('\\n') + '\\n';
    if ((new TextEncoder().encode(candidate)).length % 4 === 0) {
      return new TextEncoder().encode(candidate);
    }
  }
  throw new Error('Failed to 4-byte align PLY header');
}

function buildPlyBuffer(meta, textures) {
  const version = meta.version;
  const isV3 = version === 3;
  const isV2Plus = version >= 2;
  patchCodebook(meta.scales?.codebook);
  patchCodebook(meta.sh0?.codebook);
  patchCodebook(meta.shN?.codebook);

  const count = meta.count | 0;
  const bands = meta.shN?.bands ?? 0;
  const shCoeffCount = ({ 1: 3, 2: 8, 3: 15, 4: 24 })[bands] ?? 0;
  const P = bands > 3 ? 24 : 15;
  const shRestCount = bands > 0 ? (bands > 3 ? 72 : 45) : 0;

  const numProps = 14 + shRestCount;
  const headerBytes = buildAlignedPlyHeader(count, shRestCount);
  const outBuf = new ArrayBuffer(headerBytes.byteLength + count * numProps * 4);
  new Uint8Array(outBuf, 0, headerBytes.byteLength).set(headerBytes);
  const floats = new Float32Array(outBuf, headerBytes.byteLength, count * numProps);

  const ml = textures[meta.means.files[0]].data;
  const mu = textures[meta.means.files[1]].data;
  const qx = textures[meta.quats.files[0]].data;
  const sx = textures[meta.scales.files[0]].data;
  const sh0d = textures[meta.sh0.files[0]].data;
  const hasShN = bands > 0 && shRestCount > 0;
  const shC = hasShN ? textures[meta.shN.files[0]].data : null;
  const shCW = hasShN ? textures[meta.shN.files[0]].width : 0;
  const shL = hasShN ? textures[meta.shN.files[1]].data : null;

  const min0 = meta.means.mins[0], min1 = meta.means.mins[1], min2 = meta.means.mins[2];
  const max0 = meta.means.maxs[0], max1 = meta.means.maxs[1], max2 = meta.means.maxs[2];
  const sCb = meta.scales?.codebook, sMin = meta.scales?.mins, sMax = meta.scales?.maxs;
  const cCb = meta.sh0?.codebook, cMin = meta.sh0?.mins, cMax = meta.sh0?.maxs;
  const nCb = meta.shN?.codebook, nMin = meta.shN?.mins, nMax = meta.shN?.maxs;
  const SQRT2 = Math.SQRT2;
  const HALF_PI = Math.PI * 0.5;
  const restOffset = 6;
  const opaOffset = 6 + shRestCount;

  for (let i = 0; i < count; i++) {
    const p = i * 4;
    const row = i * numProps;

    const tx = ((mu[p] << 8) + ml[p]) / 65535;
    const ty = ((mu[p + 1] << 8) + ml[p + 1]) / 65535;
    const tz = ((mu[p + 2] << 8) + ml[p + 2]) / 65535;
    const vx = min0 * (1 - tx) + max0 * tx;
    const vy = min1 * (1 - ty) + max1 * ty;
    const vz = min2 * (1 - tz) + max2 * tz;
    floats[row]     = Math.sign(vx) * (Math.exp(Math.abs(vx)) - 1);
    floats[row + 1] = Math.sign(vy) * (Math.exp(Math.abs(vy)) - 1);
    floats[row + 2] = Math.sign(vz) * (Math.exp(Math.abs(vz)) - 1);

    let alpha;
    if (isV2Plus) {
      floats[row + 3] = cCb[sh0d[p]];
      floats[row + 4] = cCb[sh0d[p + 1]];
      floats[row + 5] = cCb[sh0d[p + 2]];
      if (isV3) {
        const aNorm = sh0d[p + 3] / 204;
        alpha = aNorm * aNorm;
      } else {
        alpha = sh0d[p + 3] / 255;
      }
    } else {
      const k0 = sh0d[p] / 255, k1 = sh0d[p + 1] / 255, k2 = sh0d[p + 2] / 255, k3 = sh0d[p + 3] / 255;
      floats[row + 3] = cMin[0] * (1 - k0) + cMax[0] * k0;
      floats[row + 4] = cMin[1] * (1 - k1) + cMax[1] * k1;
      floats[row + 5] = cMin[2] * (1 - k2) + cMax[2] * k2;
      const d = cMin[3] * (1 - k3) + cMax[3] * k3;
      alpha = 1 / (1 + Math.exp(-d));
    }

    if (hasShN) {
      const label = shL[p] + (shL[p + 1] << 8) + (isV3 ? (shL[p + 2] << 16) : 0);
      const M = (label % 64) * shCoeffCount;
      const L = Math.floor(label / 64);
      const cRowBase = L * shCW * 4;
      for (let D = 0; D < 3; D++) {
        for (let N = 0; N < shCoeffCount; N++) {
          const byteVal = shC[(M + N) * 4 + D + cRowBase];
          floats[row + restOffset + D * P + N] = isV2Plus
            ? nCb[byteVal]
            : (nMin * (1 - byteVal / 255) + nMax * (byteVal / 255));
        }
      }
    }

    floats[row + opaOffset] = alpha <= 0 ? -40 : alpha >= 1 ? 40 : -Math.log(1 / alpha - 1);

    if (isV2Plus) {
      floats[row + opaOffset + 1] = sCb[sx[p]];
      floats[row + opaOffset + 2] = sCb[sx[p + 1]];
      floats[row + opaOffset + 3] = sCb[sx[p + 2]];
    } else {
      const s0 = sx[p] / 255, s1 = sx[p + 1] / 255, s2 = sx[p + 2] / 255;
      floats[row + opaOffset + 1] = sMin[0] * (1 - s0) + sMax[0] * s0;
      floats[row + opaOffset + 2] = sMin[1] * (1 - s1) + sMax[1] * s1;
      floats[row + opaOffset + 3] = sMin[2] * (1 - s2) + sMax[2] * s2;
    }

    if (isV3) {
      const ix = (qx[p] - 128) / 127;
      const iy = (qx[p + 1] - 128) / 127;
      const iz = (qx[p + 2] - 128) / 127;
      const D = Math.sqrt(ix * ix + iy * iy + iz * iz);
      const N = D * HALF_PI;
      const k = D > 1e-12 ? Math.sin(N) / D : HALF_PI;
      floats[row + opaOffset + 4] = Math.cos(N);
      floats[row + opaOffset + 5] = ix * k;
      floats[row + opaOffset + 6] = iy * k;
      floats[row + opaOffset + 7] = iz * k;
    } else {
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
  }

  return outBuf;
}

window.convertSogFrame = async function(index) {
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
  const plyBuf = buildPlyBuffer(meta, textures);

  const post = await fetch('/save?i=' + index, {
    method: 'POST',
    headers: { 'Content-Type': 'application/octet-stream' },
    body: plyBuf,
  });
  if (!post.ok) throw new Error('Failed to save frame ' + index + ': ' + post.status);
  return {
    count: meta.count,
    plyBytes: plyBuf.byteLength,
    bands: meta.shN?.bands ?? 0,
  };
};
</script></body></html>`;

async function convertDirectory(inputDir, outputDir) {
  const entries = fs.readdirSync(inputDir, { withFileTypes: true });
  const sogFiles = entries
    .filter(e => e.isFile() && e.name.toLowerCase().endsWith('.sog'))
    .map(e => path.join(inputDir, e.name))
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }));

  if (!sogFiles.length) {
    throw new Error(`No .sog files found in ${inputDir}`);
  }
  fs.mkdirSync(outputDir, { recursive: true });

  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    if (req.method === 'GET' && url.pathname === '/') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(DECODER_HTML);
      return;
    }
    if (req.method === 'GET' && url.pathname === '/frame') {
      const i = Number(url.searchParams.get('i'));
      const filePath = sogFiles[i];
      if (!Number.isInteger(i) || !filePath) {
        res.writeHead(404).end('Invalid frame index');
        return;
      }
      const zipBuf = fs.readFileSync(filePath);
      const map = parseZipEntries(zipBuf);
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
      for (const name of fileNames) {
        const buf = map.get(name);
        if (!buf) throw new Error(`Missing ${name} inside ${filePath}`);
        files[name] = [cursor, buf.length];
        chunks.push(buf);
        cursor += buf.length;
      }
      const hdrBytes = Buffer.from(JSON.stringify({ meta, files }), 'utf8');
      const lenBuf = Buffer.allocUnsafe(4);
      lenBuf.writeUInt32LE(hdrBytes.length, 0);
      res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
      res.end(Buffer.concat([lenBuf, hdrBytes, ...chunks]));
      return;
    }
    if (req.method === 'POST' && url.pathname === '/save') {
      const i = Number(url.searchParams.get('i'));
      const filePath = sogFiles[i];
      if (!Number.isInteger(i) || !filePath) {
        res.writeHead(404).end('Invalid frame index');
        return;
      }
      const base = path.basename(filePath, path.extname(filePath)) + '.ply';
      const outPath = path.join(outputDir, base);
      const tmpPath = outPath + '.tmp';
      const chunks = [];
      req.on('data', chunk => chunks.push(chunk));
      req.on('end', () => {
        fs.writeFileSync(tmpPath, Buffer.concat(chunks));
        fs.renameSync(tmpPath, outPath);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end('{"ok":true}');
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
    const page = await browser.newPage();
    await page.goto(origin);
    let totalBytes = 0;
    let totalPoints = 0;
    const t0 = Date.now();
    for (let i = 0; i < sogFiles.length; i++) {
      const info = await page.evaluate(idx => window.convertSogFrame(idx), i);
      totalBytes += info.plyBytes;
      totalPoints += info.count;
      if ((i + 1) % 10 === 0 || i === sogFiles.length - 1) {
        const elapsed = ((Date.now() - t0) / 1000).toFixed(1);
        console.log(`[${i + 1}/${sogFiles.length}] ${path.basename(sogFiles[i])} -> ${info.count} splats (${(info.plyBytes / 1048576).toFixed(1)} MiB) [${elapsed}s]`);
      }
    }
    console.log(JSON.stringify({
      frames: sogFiles.length,
      totalPoints,
      totalPlyBytes: totalBytes,
      outputDir: path.resolve(outputDir),
    }, null, 2));
  } finally {
    await browser.close();
    server.close();
  }
}

function main() {
  const args = process.argv.slice(2);
  let inputDir = null;
  let outputDir = null;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '-o' || args[i] === '--output') {
      outputDir = args[++i];
    } else if (!inputDir) {
      inputDir = args[i];
    }
  }
  if (!inputDir) {
    console.error('Usage: node tools/converters/sog-to-ply.cjs <sog_dir> [-o <ply_out_dir>]');
    process.exit(2);
  }
  const resolvedIn = path.resolve(inputDir);
  const resolvedOut = path.resolve(outputDir || path.join(path.dirname(resolvedIn), path.basename(resolvedIn) + '_ply'));
  convertDirectory(resolvedIn, resolvedOut).catch(err => {
    console.error(err);
    process.exit(1);
  });
}

if (require.main === module) main();
module.exports = { parseZipEntries, convertDirectory };

// Minimal zero-dependency PNG (8-bit RGBA/RGB) decoder/encoder & RGBA comparison helpers for Node.
'use strict';

const zlib = require('node:zlib');

const PNG_SIG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function paeth(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

function decodePng(buffer) {
  const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
  if (buf.length < 24 || !buf.subarray(0, 8).equals(PNG_SIG)) {
    throw new Error('Invalid PNG signature');
  }
  let width = 0, height = 0, bitDepth = 0, colorType = 0;
  const idats = [];
  let off = 8;
  while (off + 8 <= buf.length) {
    const len = buf.readUInt32BE(off);
    const type = buf.toString('ascii', off + 4, off + 8);
    const data = buf.subarray(off + 8, off + 8 + len);
    off += 12 + len;
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
    } else if (type === 'IDAT') {
      idats.push(data);
    } else if (type === 'IEND') {
      break;
    }
  }
  if (bitDepth !== 8 || (colorType !== 6 && colorType !== 2)) {
    throw new Error(`Unsupported PNG format: bitDepth=${bitDepth} colorType=${colorType}`);
  }
  const bpp = colorType === 6 ? 4 : 3;
  const raw = zlib.inflateSync(Buffer.concat(idats));
  const stride = width * bpp;
  const recon = new Uint8Array(height * stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const srcRow = y * (stride + 1) + 1;
    const dstRow = y * stride;
    for (let x = 0; x < stride; x++) {
      const xVal = raw[srcRow + x];
      const a = x >= bpp ? recon[dstRow + x - bpp] : 0;
      const b = y > 0 ? recon[dstRow - stride + x] : 0;
      const c = (x >= bpp && y > 0) ? recon[dstRow - stride + x - bpp] : 0;
      let val;
      if (filter === 0) val = xVal;
      else if (filter === 1) val = (xVal + a) & 0xff;
      else if (filter === 2) val = (xVal + b) & 0xff;
      else if (filter === 3) val = (xVal + ((a + b) >> 1)) & 0xff;
      else if (filter === 4) val = (xVal + paeth(a, b, c)) & 0xff;
      else throw new Error(`Unsupported PNG filter ${filter}`);
      recon[dstRow + x] = val;
    }
  }
  if (bpp === 4) return { width, height, data: recon };
  const rgba = new Uint8Array(width * height * 4);
  for (let i = 0, j = 0; i < recon.length; i += 3, j += 4) {
    rgba[j] = recon[i];
    rgba[j + 1] = recon[i + 1];
    rgba[j + 2] = recon[i + 2];
    rgba[j + 3] = 255;
  }
  return { width, height, data: rgba };
}

function makeChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function encodePng(rgba, width, height) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const stride = width * 4;
  const raw = Buffer.alloc(height * (stride + 1));
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0;
    Buffer.from(rgba.buffer, rgba.byteOffset + y * stride, stride).copy(raw, y * (stride + 1) + 1);
  }
  const compressed = zlib.deflateSync(raw, { level: 6 });
  return Buffer.concat([
    PNG_SIG,
    makeChunk('IHDR', ihdr),
    makeChunk('IDAT', compressed),
    makeChunk('IEND', Buffer.alloc(0)),
  ]);
}

function compareRgba(base, cand, width, height, { tileSize = 16, highErrThreshold = 8 } = {}) {
  const totalPixels = width * height;
  let fullSqErr = 0, fullAbsErr = 0, alphaAbsErr = 0, rawDiff = 0;
  let fgPixels = 0, fgSqErr = 0, fgAbsErr = 0;
  let unionMask = 0, intersectMask = 0, maskMismatch = 0, highErrPixels = 0;
  const tilesX = Math.ceil(width / tileSize);
  const tilesY = Math.ceil(height / tileSize);
  const tileAbs = new Float64Array(tilesX * tilesY);
  const tileCnt = new Uint32Array(tilesX * tilesY);

  for (let y = 0; y < height; y++) {
    const ty = Math.floor(y / tileSize);
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      const ba = base[i + 3], ca = cand[i + 3];
      if (base[i] !== cand[i] || base[i + 1] !== cand[i + 1] || base[i + 2] !== cand[i + 2] || ba !== ca) {
        rawDiff++;
      }
      // Compare alpha-weighted (premultiplied) RGB so straight-alpha PNG noise on
      // near-transparent pixels (e.g. [255,255,255,1] vs [0,0,0,0]) reflects true
      // composited visual difference (1/255) rather than 255/255.
      const baf = ba / 255, caf = ca / 255;
      const dr = Math.abs(base[i] * baf - cand[i] * caf);
      const dg = Math.abs(base[i + 1] * baf - cand[i + 1] * caf);
      const db = Math.abs(base[i + 2] * baf - cand[i + 2] * caf);
      const da = Math.abs(ba - ca);
      const sq3 = dr * dr + dg * dg + db * db;
      const abs3 = dr + dg + db;
      fullSqErr += sq3;
      fullAbsErr += abs3;
      alphaAbsErr += da;
      const baseOn = ba > 0;
      const candOn = ca > 0;
      if (baseOn || candOn) {
        fgPixels++;
        fgSqErr += sq3;
        fgAbsErr += abs3;
      }
      // Visible silhouette mask uses alpha >= 4 (~1.5% opacity) so pruning invisible
      // 1/255 ghost pixels is not misclassified as a silhouette hole.
      const baseVis = ba >= 4;
      const candVis = ca >= 4;
      if (baseVis || candVis) {
        unionMask++;
        if (baseVis && candVis) intersectMask++;
        else maskMismatch++;
      }
      if (Math.max(dr, dg, db, da) > highErrThreshold) highErrPixels++;
      const ti = ty * tilesX + Math.floor(x / tileSize);
      tileAbs[ti] += (abs3 + da) * 0.25;
      tileCnt[ti]++;
    }
  }
  let worstTileMae = 0;
  for (let t = 0; t < tileAbs.length; t++) {
    if (tileCnt[t] > 0) {
      const mae = tileAbs[t] / (tileCnt[t] * 255);
      if (mae > worstTileMae) worstTileMae = mae;
    }
  }
  // 8x8 foreground premultiplied luminance SSIM (Wang et al. 2004).
  const C1 = 6.5025, C2 = 58.5225;
  let ssimSum = 0, ssimBlocks = 0;
  for (let by = 0; by < height; by += 8) {
    const yEnd = Math.min(height, by + 8);
    for (let bx = 0; bx < width; bx += 8) {
      const xEnd = Math.min(width, bx + 8);
      let n = 0, fgInBlock = 0, sx = 0, sy = 0, sxx = 0, syy = 0, sxy = 0;
      for (let y = by; y < yEnd; y++) {
        for (let x = bx; x < xEnd; x++) {
          const i = (y * width + x) * 4;
          const baf = base[i + 3] / 255, caf = cand[i + 3] / 255;
          if (base[i + 3] > 0 || cand[i + 3] > 0) fgInBlock++;
          const lx = (0.299 * base[i] + 0.587 * base[i + 1] + 0.114 * base[i + 2]) * baf;
          const ly = (0.299 * cand[i] + 0.587 * cand[i + 1] + 0.114 * cand[i + 2]) * caf;
          sx += lx; sy += ly; sxx += lx * lx; syy += ly * ly; sxy += lx * ly;
          n++;
        }
      }
      if (!fgInBlock || n === 0) continue;
      const mx = sx / n, my = sy / n;
      const vx = Math.max(0, sxx / n - mx * mx);
      const vy = Math.max(0, syy / n - my * my);
      const cov = sxy / n - mx * my;
      const num = (2 * mx * my + C1) * (2 * cov + C2);
      const den = (mx * mx + my * my + C1) * (vx + vy + C2);
      ssimSum += den > 0 ? num / den : 1;
      ssimBlocks++;
    }
  }
  const fgSsim = ssimBlocks > 0 ? +(ssimSum / ssimBlocks).toFixed(5) : 1;
  const fullMse = totalPixels > 0 ? fullSqErr / (totalPixels * 3) : 0;
  const fgMse = fgPixels > 0 ? fgSqErr / (fgPixels * 3) : 0;
  const toPsnr = mse => (mse === 0 ? null : +(10 * Math.log10((255 * 255) / mse)).toFixed(3));
  return {
    exact: rawDiff === 0,
    psnrDb: toPsnr(fullMse),
    mae: +(totalPixels > 0 ? fullAbsErr / (totalPixels * 3 * 255) : 0).toFixed(6),
    fgExact: rawDiff === 0,
    fgPsnrDb: fgPixels > 0 ? toPsnr(fgMse) : null,
    fgSsim,
    fgMae: +(fgPixels > 0 ? fgAbsErr / (fgPixels * 3 * 255) : 0).toFixed(6),
    fgPixels,
    alphaMae: +(totalPixels > 0 ? alphaAbsErr / (totalPixels * 255) : 0).toFixed(6),
    coverageIoU: +(unionMask > 0 ? intersectMask / unionMask : 1).toFixed(5),
    maskMismatchRatio: +(totalPixels > 0 ? maskMismatch / totalPixels : 0).toFixed(6),
    highErrPixelRatio: +(totalPixels > 0 ? highErrPixels / totalPixels : 0).toFixed(6),
    worstTileMae: +worstTileMae.toFixed(6),
  };
}

function buildDiffRgba(base, cand, gain = 4) {
  const out = new Uint8Array(base.length);
  for (let i = 0; i < base.length; i += 4) {
    const baf = base[i + 3] / 255, caf = cand[i + 3] / 255;
    const dr = Math.abs(base[i] * baf - cand[i] * caf);
    const dg = Math.abs(base[i + 1] * baf - cand[i + 1] * caf);
    const db = Math.abs(base[i + 2] * baf - cand[i + 2] * caf);
    const da = Math.abs(base[i + 3] - cand[i + 3]);
    out[i] = Math.min(255, Math.round(dr * gain));
    out[i + 1] = Math.min(255, Math.round(dg * gain));
    out[i + 2] = Math.min(255, Math.round(db * gain + da * Math.max(1, gain >> 1)));
    out[i + 3] = 255;
  }
  return out;
}

module.exports = { decodePng, encodePng, compareRgba, buildDiffRgba };

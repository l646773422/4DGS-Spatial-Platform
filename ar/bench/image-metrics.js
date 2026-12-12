// Raw RGBA pixel statistics & foreground-masked image quality metrics.

export function computeRgbaStats(rgba, width, height) {
  const totalPixels = width * height;
  let nonTransparent = 0;
  let alphaSum = 0;
  let lumaSum = 0;
  let minX = width, minY = height, maxX = -1, maxY = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      const a = rgba[i + 3];
      if (a > 0) {
        nonTransparent++;
        alphaSum += a;
        lumaSum += 0.299 * rgba[i] + 0.587 * rgba[i + 1] + 0.114 * rgba[i + 2];
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  return {
    width,
    height,
    totalPixels,
    nonTransparentPixels: nonTransparent,
    coverage: totalPixels > 0 ? nonTransparent / totalPixels : 0,
    meanAlphaForeground: nonTransparent > 0 ? alphaSum / (nonTransparent * 255) : 0,
    meanLumaForeground: nonTransparent > 0 ? lumaSum / (nonTransparent * 255) : 0,
    bbox: nonTransparent > 0 ? { minX, minY, maxX, maxY } : null,
  };
}

export function compareRgbaBuffers(baseRgba, candRgba, width, height, { tileSize = 16, highErrThreshold = 8 } = {}) {
  if (baseRgba.length !== candRgba.length || baseRgba.length !== width * height * 4) {
    throw new Error('RGBA buffer size mismatch');
  }
  const totalPixels = width * height;
  let fullSqErr = 0;
  let fullAbsErr = 0;
  let alphaAbsErr = 0;
  let fgPixels = 0;
  let fgSqErr = 0;
  let fgAbsErr = 0;
  let unionMask = 0;
  let intersectMask = 0;
  let maskMismatch = 0;
  let highErrPixels = 0;

  const tilesX = Math.ceil(width / tileSize);
  const tilesY = Math.ceil(height / tileSize);
  const tileAbs = new Float64Array(tilesX * tilesY);
  const tileCnt = new Uint32Array(tilesX * tilesY);

  for (let y = 0; y < height; y++) {
    const ty = Math.floor(y / tileSize);
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      const dr = Math.abs(baseRgba[i] - candRgba[i]);
      const dg = Math.abs(baseRgba[i + 1] - candRgba[i + 1]);
      const db = Math.abs(baseRgba[i + 2] - candRgba[i + 2]);
      const da = Math.abs(baseRgba[i + 3] - candRgba[i + 3]);
      const sq3 = dr * dr + dg * dg + db * db;
      const abs3 = dr + dg + db;
      fullSqErr += sq3;
      fullAbsErr += abs3;
      alphaAbsErr += da;

      const baseOn = baseRgba[i + 3] > 0;
      const candOn = candRgba[i + 3] > 0;
      if (baseOn || candOn) {
        fgPixels++;
        unionMask++;
        fgSqErr += sq3;
        fgAbsErr += abs3;
        if (baseOn && candOn) intersectMask++;
        else maskMismatch++;
      }
      if (Math.max(dr, dg, db, da) > highErrThreshold) {
        highErrPixels++;
      }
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

  const fullMse = totalPixels > 0 ? fullSqErr / (totalPixels * 3) : 0;
  const fgMse = fgPixels > 0 ? fgSqErr / (fgPixels * 3) : 0;
  const fullExact = fullSqErr === 0 && alphaAbsErr === 0;
  const fgExact = fgSqErr === 0 && alphaAbsErr === 0;
  const toPsnr = mse => (mse === 0 ? null : 10 * Math.log10((255 * 255) / mse));

  return {
    exact: fullExact,
    psnrDb: toPsnr(fullMse),
    mae: totalPixels > 0 ? fullAbsErr / (totalPixels * 3 * 255) : 0,
    fgExact,
    fgPsnrDb: fgPixels > 0 ? toPsnr(fgMse) : null,
    fgMae: fgPixels > 0 ? fgAbsErr / (fgPixels * 3 * 255) : 0,
    fgPixels,
    alphaMae: totalPixels > 0 ? alphaAbsErr / (totalPixels * 255) : 0,
    coverageIoU: unionMask > 0 ? intersectMask / unionMask : 1,
    maskMismatchRatio: totalPixels > 0 ? maskMismatch / totalPixels : 0,
    highErrPixelRatio: totalPixels > 0 ? highErrPixels / totalPixels : 0,
    worstTileMae,
  };
}

export function buildDiffRgba(baseRgba, candRgba, gain = 4) {
  const out = new Uint8Array(baseRgba.length);
  for (let i = 0; i < baseRgba.length; i += 4) {
    const dr = Math.abs(baseRgba[i] - candRgba[i]);
    const dg = Math.abs(baseRgba[i + 1] - candRgba[i + 1]);
    const db = Math.abs(baseRgba[i + 2] - candRgba[i + 2]);
    const da = Math.abs(baseRgba[i + 3] - candRgba[i + 3]);
    out[i] = Math.min(255, dr * gain);
    out[i + 1] = Math.min(255, dg * gain);
    out[i + 2] = Math.min(255, db * gain + da * Math.max(1, gain >> 1));
    out[i + 3] = 255;
  }
  return out;
}

export async function sha256Hex(bytes) {
  if (globalThis.crypto?.subtle) {
    const digest = await crypto.subtle.digest('SHA-256', bytes);
    return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
  }
  // Fallback FNV-1a 64-bit hex for non-secure HTTP contexts where crypto.subtle is unavailable.
  let h1 = 0x811c9dc5;
  let h2 = 0x811c9dc5;
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const step = Math.max(1, Math.floor(view.length / 65536));
  for (let i = 0; i < view.length; i += step) {
    h1 ^= view[i];
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= view[view.length - 1 - i];
    h2 = Math.imul(h2, 0x01000193);
  }
  return `fnv-${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0).toString(16).padStart(8, '0')}`;
}

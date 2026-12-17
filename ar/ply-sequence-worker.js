"use strict";

const TEX_WIDTH = 1024;
const SH_DC = 0.28209479177387814;
const VALID_REST_COUNTS = [0, 9, 24, 45];
const SOG2_MAGIC = 0x32474F53;
const CHUNK4DV_MAGIC = 0x31564434; // '4DV1' little-endian
const CHUNK4DV_FLOATS = 20;
const CHUNK4DV_ROW_CHUNKS = 256;
const SH_BAND_COEFFS = [0, 3, 8, 15];
const HAS_F16 = typeof Float16Array !== 'undefined';
const PLY_TYPES = {
  float: [4, 'f32'],
  float32: [4, 'f32'],
  double: [8, 'f64'],
  float64: [8, 'f64'],
  uchar: [1, 'u8'],
  uint8: [1, 'u8'],
  char: [1, 'i8'],
  int8: [1, 'i8'],
  ushort: [2, 'u16'],
  uint16: [2, 'u16'],
  short: [2, 'i16'],
  int16: [2, 'i16'],
  uint: [4, 'u32'],
  uint32: [4, 'u32'],
  int: [4, 'i32'],
  int32: [4, 'i32'],
};

const slots = new Map();
const sortScratch = {};
let decodeScratch = {};

function parsePlyHeader(buffer) {
  const bytes = new Uint8Array(buffer, 0, Math.min(buffer.byteLength, 16384));
  let scan = '';
  for (let i = 0; i < bytes.length; i++) scan += String.fromCharCode(bytes[i]);
  const end = /end_header\r?\n/.exec(scan);
  if (!end || !scan.startsWith('ply') || !scan.includes('format binary_little_endian 1.0')) {
    throw new Error('只支持小端二进制高斯 PLY');
  }
  const header = scan.slice(0, end.index);
  const vertex = /^element vertex (\d+)\r?$/m.exec(header);
  if (!vertex) throw new Error('PLY 缺少顶点定义');
  const count = Number(vertex[1]);
  if (!Number.isSafeInteger(count) || count <= 0) throw new Error('PLY 顶点数无效');

  const vertexSection = header.slice(vertex.index + vertex[0].length).split(/\r?\n(?=element )/)[0];
  const lines = vertexSection.match(/^property [^\r\n]+/gm) || [];
  const props = [];
  let stride = 0;
  let allFloat32 = true;
  for (const line of lines) {
    const match = /^property\s+(\S+)\s+(\S+)\s*$/.exec(line.trim());
    if (!match) throw new Error(`PLY 属性无法解析: ${line}`);
    const typeInfo = PLY_TYPES[match[1]];
    if (!typeInfo) throw new Error(`PLY 属性类型不受支持: ${match[1]}`);
    const [size, kind] = typeInfo;
    if (kind !== 'f32') allFloat32 = false;
    props.push({ name: match[2], kind, offset: stride, index: props.length });
    stride += size;
  }

  const start = end.index + end[0].length;
  if (!stride || start + stride * count > buffer.byteLength) {
    throw new Error('PLY 顶点格式或数据长度不正确');
  }

  const byName = new Map(props.map(p => [p.name, p]));
  const need = names => names.map(name => {
    const prop = byName.get(name);
    if (!prop) throw new Error(`PLY 缺少必要字段 ${name}`);
    return prop;
  });

  const restProps = [];
  for (const p of props) {
    const m = /^f_rest_(\d+)$/.exec(p.name);
    if (m) restProps.push({ restIdx: Number(m[1]), prop: p });
  }
  restProps.sort((a, b) => a.restIdx - b.restIdx);
  const rest = restProps.length;
  if (!VALID_REST_COUNTS.includes(rest)) {
    throw new Error(`PLY 球谐阶数不受支持 (f_rest=${rest})`);
  }
  for (let i = 0; i < rest; i++) {
    if (restProps[i].restIdx !== i) throw new Error(`PLY 缺少 f_rest_${i}`);
  }

  return {
    count,
    start,
    stride,
    numProps: props.length,
    allFloat32,
    byName,
    xyz: need(['x', 'y', 'z']),
    rot: need(['rot_0', 'rot_1', 'rot_2', 'rot_3']),
    scale: need(['scale_0', 'scale_1', 'scale_2']),
    dc: need(['f_dc_0', 'f_dc_1', 'f_dc_2']),
    opacity: need(['opacity'])[0],
    shProps: restProps.map(r => r.prop),
    shCoeffs: rest / 3,
    shStride: rest > 0 ? Math.ceil(rest / 4) : 1,
    antialiased: /^comment\s+antialias(?:ed)?(?:\s+(?:1|true))?\s*$/im.test(header),
  };
}

function readProp(data, row, prop) {
  const off = row + prop.offset;
  switch (prop.kind) {
    case 'f32': return data.getFloat32(off, true);
    case 'f64': return data.getFloat64(off, true);
    case 'u8': return data.getUint8(off);
    case 'i8': return data.getInt8(off);
    case 'u16': return data.getUint16(off, true);
    case 'i16': return data.getInt16(off, true);
    case 'u32': return data.getUint32(off, true);
    case 'i32': return data.getInt32(off, true);
    default: return 0;
  }
}

function sortDepths(ids, positions, count, cameraBack, scratch = {}) {
  if (count <= 0) return new Uint32Array(0);
  const nbx = -(cameraBack?.[0] ?? 0);
  const nby = -(cameraBack?.[1] ?? 0);
  const nbz = -(cameraBack?.[2] ?? 1);

  if (!scratch.depths || scratch.depths.length < count) {
    scratch.depths = new Float32Array(count);
    scratch.buckets = new Uint16Array(count);
  }
  const hist = scratch.hist || (scratch.hist = new Uint32Array(4096));
  const depths = scratch.depths;
  const buckets = scratch.buckets;

  let minD = Infinity;
  let maxD = -Infinity;
  for (let j = 0, p3 = 0; j < count; j++, p3 += 3) {
    const d = nbx * positions[p3] + nby * positions[p3 + 1] + nbz * positions[p3 + 2];
    depths[j] = d;
    if (d < minD) minD = d;
    if (d > maxD) maxD = d;
  }

  const range = maxD - minD;
  if (!(range > 1e-6)) return ids.slice(0, count);

  const scale = 4095 / range;
  hist.fill(0);
  for (let j = 0; j < count; j++) {
    let b = ((depths[j] - minD) * scale) | 0;
    if (b < 0) b = 0;
    else if (b > 4095) b = 4095;
    buckets[j] = b;
    hist[b]++;
  }

  let sum = 0;
  for (let b = 4095; b >= 0; b--) {
    const n = hist[b];
    hist[b] = sum;
    sum += n;
  }

  const order = new Uint32Array(count);
  for (let j = 0; j < count; j++) {
    order[hist[buckets[j]]++] = ids[j];
  }
  return order;
}

function collectCalibration(count, fillPoint) {
  const xs = [];
  const ys = [];
  const zs = [];
  const pt = [0, 0, 0];
  const stride = Math.max(1, Math.ceil(count / 8192));
  for (let i = 0; i < count; i += stride) {
    const alpha = fillPoint(i, pt);
    if (alpha < 0.15) continue;
    xs.push(pt[0]);
    ys.push(pt[1]);
    zs.push(pt[2]);
  }
  if (!xs.length) {
    for (let i = 0; i < count; i += stride) {
      const alpha = fillPoint(i, pt);
      if (alpha < 1 / 255) continue;
      xs.push(pt[0]);
      ys.push(pt[1]);
      zs.push(pt[2]);
    }
  }
  if (!xs.length) {
    return {
      sourceRight: [1, 0, 0],
      sourceUp: [0, 1, 0],
      sourceFront: [0, 0, 1],
      pivot: [0, 0, 0],
      referenceHeight: 1.6,
    };
  }
  xs.sort((a, b) => a - b);
  ys.sort((a, b) => a - b);
  zs.sort((a, b) => a - b);
  const q = (arr, pct) => arr[Math.floor((arr.length - 1) * pct)];
  const p50x = q(xs, 0.5);
  const p005y = q(ys, 0.005);
  const p50y = q(ys, 0.5);
  const p995y = q(ys, 0.995);
  const p50z = q(zs, 0.5);
  const span = Math.max(q(xs, 0.995) - q(xs, 0.005), p995y - p005y, q(zs, 0.995) - q(zs, 0.005));
  const referenceHeight = Math.max(0.05, p995y - p005y, span * 0.25);
  const yDown = p50y < 0 && Math.abs(p005y) > Math.abs(p995y) * 1.5;
  if (yDown) {
    return {
      sourceRight: [1, 0, 0],
      sourceUp: [0, -1, 0],
      sourceFront: [0, 0, -1],
      pivot: [p50x, p995y, p50z],
      referenceHeight,
    };
  }
  return {
    sourceRight: [1, 0, 0],
    sourceUp: [0, 1, 0],
    sourceFront: [0, 0, 1],
    pivot: [p50x, p005y, p50z],
    referenceHeight,
  };
}

function calibrateFrame(count, posOpa) {
  return collectCalibration(count, (i, pt) => {
    const p4 = i * 4;
    pt[0] = posOpa[p4];
    pt[1] = posOpa[p4 + 1];
    pt[2] = posOpa[p4 + 2];
    return posOpa[p4 + 3];
  });
}

function sampleAshPoints(count, fillPoint) {
  const size = Math.min(count, 3072);
  const samples = new Float32Array(size * 10);
  for (let i = 0; i < size; i++) {
    const idx = Math.floor(((i + 0.5) * count) / size);
    const j = i * 10;
    fillPoint(idx, samples, j);
    samples[j + 9] = 1;
  }
  return samples;
}

function sampleAshGeometry(count, posOpa) {
  return sampleAshPoints(count, (idx, samples, j) => {
    const k = idx * 4;
    samples[j] = posOpa[k];
    samples[j + 1] = posOpa[k + 1];
    samples[j + 2] = posOpa[k + 2];
    samples[j + 6] = posOpa[k + 3];
  });
}

function parsePlyFrame(buffer, cameraBack = [0, 0, 1], needCalibration = false, forceFloat32 = false) {
  const t0 = performance.now();
  const meta = parsePlyHeader(buffer);
  const { count, start, stride, numProps, allFloat32, shCoeffs, shStride } = meta;
  const rows = Math.max(1, Math.ceil(count / TEX_WIDTH));
  const texels = rows * TEX_WIDTH;
  const AttrArray = HAS_F16 && !forceFloat32 ? Float16Array : Float32Array;
  const posOpa = new Float32Array(texels * 4);
  const quat = new AttrArray(texels * 4);
  const scaleSigma = new AttrArray(texels * 4);
  const colorCenter = new AttrArray(texels * 4);
  const shRows = shCoeffs > 0 ? Math.max(1, Math.ceil((count * shStride) / TEX_WIDTH)) : 1;
  const shData = shCoeffs > 0 ? new AttrArray(shRows * TEX_WIDTH * 4) : new AttrArray(4);

  let visibleIds = new Uint32Array(count);
  let sortPositions = new Float32Array(count * 3);
  let visibleCount = 0;
  const minAlpha = 1 / 255;
  const shFloatsPerGaussian = shStride * 4;

  if (allFloat32) {
    let floats;
    if (start % 4 === 0) {
      floats = new Float32Array(buffer, start, count * numProps);
    } else {
      const aligned = buffer.slice(start, start + count * stride);
      floats = new Float32Array(aligned);
    }
    const [ix, iy, iz] = meta.xyz.map(p => p.index);
    const [ir0, ir1, ir2, ir3] = meta.rot.map(p => p.index);
    const [is0, is1, is2] = meta.scale.map(p => p.index);
    const [ic0, ic1, ic2] = meta.dc.map(p => p.index);
    const iopa = meta.opacity.index;
    const shIdx = Int32Array.from(meta.shProps, p => p.index);
    const shContiguous = shCoeffs > 0 && shIdx.every((v, k) => v === shIdx[0] + k);
    const shStart = shCoeffs > 0 ? shIdx[0] : 0;

    for (let i = 0; i < count; i++) {
      const row = i * numProps;
      const p4 = i * 4;
      const x = floats[row + ix];
      const y = floats[row + iy];
      const z = floats[row + iz];
      const q0 = floats[row + ir0];
      const q1 = floats[row + ir1];
      const q2 = floats[row + ir2];
      const q3 = floats[row + ir3];
      const sx = Math.exp(floats[row + is0]);
      const sy = Math.exp(floats[row + is1]);
      const sz = Math.exp(floats[row + is2]);
      const r = 0.5 + SH_DC * floats[row + ic0];
      const g = 0.5 + SH_DC * floats[row + ic1];
      const b = 0.5 + SH_DC * floats[row + ic2];
      const alpha = 1 / (1 + Math.exp(-floats[row + iopa]));
      const len = Math.sqrt(q0 * q0 + q1 * q1 + q2 * q2 + q3 * q3);

      if (!len || !Number.isFinite(x + y + z + sx + sy + sz + r + g + b + alpha)) {
        posOpa[p4 + 3] = 0;
        quat[p4] = 1;
        continue;
      }

      const invLen = 1 / len;
      posOpa[p4] = x;
      posOpa[p4 + 1] = y;
      posOpa[p4 + 2] = z;
      posOpa[p4 + 3] = alpha;

      quat[p4] = q0 * invLen;
      quat[p4 + 1] = q1 * invLen;
      quat[p4 + 2] = q2 * invLen;
      quat[p4 + 3] = q3 * invLen;

      scaleSigma[p4] = sx;
      scaleSigma[p4 + 1] = sy;
      scaleSigma[p4 + 2] = sz;

      colorCenter[p4] = r;
      colorCenter[p4 + 1] = g;
      colorCenter[p4 + 2] = b;

      if (shCoeffs > 0) {
        const shBase = i * shFloatsPerGaussian;
        if (shContiguous) {
          const rBase = row + shStart;
          const gBase = rBase + shCoeffs;
          const bBase = gBase + shCoeffs;
          for (let k = 0; k < shCoeffs; k++) {
            const dst = shBase + k * 3;
            shData[dst] = floats[rBase + k];
            shData[dst + 1] = floats[gBase + k];
            shData[dst + 2] = floats[bBase + k];
          }
        } else {
          let shOk = true;
          for (let k = 0; k < shCoeffs; k++) {
            const v0 = floats[row + shIdx[k]];
            const v1 = floats[row + shIdx[shCoeffs + k]];
            const v2 = floats[row + shIdx[shCoeffs * 2 + k]];
            if (!Number.isFinite(v0) || !Number.isFinite(v1) || !Number.isFinite(v2)) {
              shOk = false;
              break;
            }
            const dst = shBase + k * 3;
            shData[dst] = v0;
            shData[dst + 1] = v1;
            shData[dst + 2] = v2;
          }
          if (!shOk) {
            posOpa[p4 + 3] = 0;
            continue;
          }
        }
      }

      if (alpha >= minAlpha) {
        visibleIds[visibleCount] = i;
        const p3 = visibleCount * 3;
        sortPositions[p3] = x;
        sortPositions[p3 + 1] = y;
        sortPositions[p3 + 2] = z;
        visibleCount++;
      }
    }
  } else {
    const data = new DataView(buffer);
    const [px, py, pz] = meta.xyz;
    const [pr0, pr1, pr2, pr3] = meta.rot;
    const [ps0, ps1, ps2] = meta.scale;
    const [pc0, pc1, pc2] = meta.dc;
    const popa = meta.opacity;
    const shProps = meta.shProps;

    for (let i = 0; i < count; i++) {
      const row = start + i * stride;
      const p4 = i * 4;
      const x = readProp(data, row, px);
      const y = readProp(data, row, py);
      const z = readProp(data, row, pz);
      const q0 = readProp(data, row, pr0);
      const q1 = readProp(data, row, pr1);
      const q2 = readProp(data, row, pr2);
      const q3 = readProp(data, row, pr3);
      const sx = Math.exp(readProp(data, row, ps0));
      const sy = Math.exp(readProp(data, row, ps1));
      const sz = Math.exp(readProp(data, row, ps2));
      const r = 0.5 + SH_DC * readProp(data, row, pc0);
      const g = 0.5 + SH_DC * readProp(data, row, pc1);
      const b = 0.5 + SH_DC * readProp(data, row, pc2);
      const alpha = 1 / (1 + Math.exp(-readProp(data, row, popa)));
      const len = Math.hypot(q0, q1, q2, q3);

      if (
        !len || !Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z) ||
        !Number.isFinite(sx) || !Number.isFinite(sy) || !Number.isFinite(sz) ||
        !Number.isFinite(r) || !Number.isFinite(g) || !Number.isFinite(b) ||
        !Number.isFinite(alpha)
      ) {
        posOpa[p4 + 3] = 0;
        quat[p4] = 1;
        continue;
      }

      const invLen = 1 / len;
      posOpa[p4] = x;
      posOpa[p4 + 1] = y;
      posOpa[p4 + 2] = z;
      posOpa[p4 + 3] = alpha;

      quat[p4] = q0 * invLen;
      quat[p4 + 1] = q1 * invLen;
      quat[p4 + 2] = q2 * invLen;
      quat[p4 + 3] = q3 * invLen;

      scaleSigma[p4] = sx;
      scaleSigma[p4 + 1] = sy;
      scaleSigma[p4 + 2] = sz;

      colorCenter[p4] = r;
      colorCenter[p4 + 1] = g;
      colorCenter[p4 + 2] = b;

      if (shCoeffs > 0) {
        const shBase = i * shFloatsPerGaussian;
        let shOk = true;
        for (let k = 0; k < shCoeffs; k++) {
          const v0 = readProp(data, row, shProps[k]);
          const v1 = readProp(data, row, shProps[shCoeffs + k]);
          const v2 = readProp(data, row, shProps[shCoeffs * 2 + k]);
          if (!Number.isFinite(v0) || !Number.isFinite(v1) || !Number.isFinite(v2)) {
            shOk = false;
            break;
          }
          const dst = shBase + k * 3;
          shData[dst] = v0;
          shData[dst + 1] = v1;
          shData[dst + 2] = v2;
        }
        if (!shOk) {
          posOpa[p4 + 3] = 0;
          continue;
        }
      }

      if (alpha >= minAlpha) {
        visibleIds[visibleCount] = i;
        const p3 = visibleCount * 3;
        sortPositions[p3] = x;
        sortPositions[p3 + 1] = y;
        sortPositions[p3 + 2] = z;
        visibleCount++;
      }
    }
  }

  if (visibleCount < count) {
    visibleIds = visibleIds.slice(0, visibleCount);
    sortPositions = sortPositions.slice(0, visibleCount * 3);
  }

  const t1 = performance.now();
  const order = sortDepths(visibleIds, sortPositions, visibleCount, cameraBack, decodeScratch);
  const t2 = performance.now();

  return {
    count,
    visibleCount,
    rows,
    shCoeffs,
    shStride,
    shRows,
    antialiased: meta.antialiased,
    halfFloat: HAS_F16 && !forceFloat32,
    posOpa,
    quat,
    scaleSigma,
    colorCenter,
    shData,
    sortPositions,
    visibleIds,
    order,
    sampledGeometry: sampleAshGeometry(count, posOpa),
    calibration: needCalibration ? calibrateFrame(count, posOpa) : null,
    decodeMs: +(t1 - t0).toFixed(2),
    sortMs: +(t2 - t1).toFixed(2),
  };
}

function decodeSogAxis(q16, minVal, span) {
  const v = minVal + (q16 / 65535) * span;
  return v >= 0 ? Math.exp(v) - 1 : 1 - Math.exp(-v);
}

// Opt-in for cropped solo captures. The top four bits address a 16³ grid
// with a one-cell border. Retain the entire neighbourhood of each dense
// cell, including faint cloth, shoe tips and samples across cell seams.
const CELL_ROW = 18, CELL_LAYER = CELL_ROW * CELL_ROW;
function sogCell(labels, i) {
  return 1 + (labels[i] >>> 12) + CELL_ROW * (1 + (labels[i + 1] >>> 12))
    + CELL_LAYER * (1 + (labels[i + 2] >>> 12));
}

function occupiedSogCells(count, labels, sh0, lut) {
  const sizes = new Uint32Array(CELL_LAYER * CELL_ROW);
  const solid = new Uint8Array(sizes.length), keep = new Uint8Array(sizes.length);
  let visible = 0;
  for (let i = 0; i < count * 4; i += 4) {
    const alpha = lut[sh0[i + 3] * 4 + 3];
    if (!(alpha >= 1 / 255)) continue;
    const cell = sogCell(labels, i);
    sizes[cell]++;
    visible++;
    if (alpha < .15 || solid[cell] >= 12 || ++solid[cell] < 12) continue;
    for (let z = -CELL_LAYER; z <= CELL_LAYER; z += CELL_LAYER) {
      for (let y = -CELL_ROW; y <= CELL_ROW; y += CELL_ROW) {
        const k = cell + z + y;
        keep[k - 1] = keep[k] = keep[k + 1] = 1;
      }
    }
  }
  let rejected = 0;
  for (let i = 0; i < sizes.length; i++) if (!keep[i]) rejected += sizes[i];
  // A sparse or multi-part capture must never lose a large region.
  return rejected > 0 && rejected <= visible * .005 ? keep : null;
}

function parseSogQuantizedFrame(buffer, cameraBack = [0, 0, 1], needCalibration = false, filterIsolated = false) {
  const t0 = performance.now();
  if (!buffer || buffer.byteLength < 48 + 4096) {
    throw new Error('SOG2 帧数据长度无效');
  }
  const view = new DataView(buffer);
  if (view.getUint32(0, true) !== SOG2_MAGIC) {
    throw new Error('无效的 SOG2 量化帧头');
  }
  const count = view.getUint32(4, true);
  const shNCount = view.getUint32(8, true);
  const shBands = view.getUint8(12);
  const quatEncoding = view.getUint8(13);
  const flags = view.getUint8(14);
  const shCoeffs = SH_BAND_COEFFS[shBands];
  if (!Number.isSafeInteger(count) || count <= 0 || shCoeffs === undefined || (quatEncoding !== 0 && quatEncoding !== 1)) {
    throw new Error('SOG2 帧头字段无效');
  }
  const hasShN = shCoeffs > 0 && shNCount > 0;
  if (shCoeffs > 0 && !(shNCount > 0)) {
    throw new Error('SOG2 缺少高阶球谐码本数量');
  }
  const rawShStride = shCoeffs > 0 ? Math.ceil((shCoeffs * 3) / 4) : 0;
  const expectedBytes = 48 + 4096 + count * 20 + (hasShN ? shNCount * rawShStride * 4 : 0);
  if (expectedBytes > buffer.byteLength) {
    throw new Error(`SOG2 帧数据被截断 (${buffer.byteLength} < ${expectedBytes})`);
  }

  const meansMin = new Float32Array([
    view.getFloat32(16, true),
    view.getFloat32(20, true),
    view.getFloat32(24, true),
  ]);
  const meansMax = new Float32Array([
    view.getFloat32(28, true),
    view.getFloat32(32, true),
    view.getFloat32(36, true),
  ]);
  const lut = new Float32Array(buffer.slice(48, 48 + 4096));

  const rows = Math.max(1, Math.ceil(count / TEX_WIDTH));
  const texels = rows * TEX_WIDTH;
  let off = 48 + 4096;

  const meansLabel = new Uint16Array(texels * 4);
  meansLabel.set(new Uint16Array(buffer, off, count * 4));
  off += count * 8;

  const quatMeta = new Uint8Array(texels * 4);
  quatMeta.set(new Uint8Array(buffer, off, count * 4));
  off += count * 4;

  const scale = new Uint8Array(texels * 4);
  scale.set(new Uint8Array(buffer, off, count * 4));
  off += count * 4;

  const sh0 = new Uint8Array(texels * 4);
  sh0.set(new Uint8Array(buffer, off, count * 4));
  off += count * 4;

  const shStride = hasShN ? rawShStride : 1;
  const shRows = hasShN ? Math.max(1, Math.ceil((shNCount * shStride) / TEX_WIDTH)) : 1;
  const shNCentroids = hasShN ? new Uint8Array(shRows * TEX_WIDTH * 4) : new Uint8Array(4);
  if (hasShN) {
    shNCentroids.set(new Uint8Array(buffer, off, shNCount * rawShStride * 4));
  }

  let visibleIds = new Uint32Array(count);
  let sortPositions = new Float32Array(count * 3);
  let visibleCount = 0;
  const minAlpha = 1 / 255;
  const min0 = meansMin[0], min1 = meansMin[1], min2 = meansMin[2];
  const span0 = meansMax[0] - min0, span1 = meansMax[1] - min1, span2 = meansMax[2] - min2;
  const inv65535 = 1 / 65535;
  const occupied = filterIsolated ? occupiedSogCells(count, meansLabel, sh0, lut) : null;

  for (let i = 0; i < count; i++) {
    const p4 = i * 4;
    const alpha = lut[sh0[p4 + 3] * 4 + 3];
    if (!(alpha >= minAlpha)) continue;

    if (occupied && !occupied[sogCell(meansLabel, p4)]) continue;
    const vx = min0 + meansLabel[p4] * inv65535 * span0;
    const vy = min1 + meansLabel[p4 + 1] * inv65535 * span1;
    const vz = min2 + meansLabel[p4 + 2] * inv65535 * span2;
    const x = vx >= 0 ? Math.exp(vx) - 1 : 1 - Math.exp(-vx);
    const y = vy >= 0 ? Math.exp(vy) - 1 : 1 - Math.exp(-vy);
    const z = vz >= 0 ? Math.exp(vz) - 1 : 1 - Math.exp(-vz);
    if (!Number.isFinite(x + y + z)) continue;

    visibleIds[visibleCount] = i;
    const p3 = visibleCount * 3;
    sortPositions[p3] = x;
    sortPositions[p3 + 1] = y;
    sortPositions[p3 + 2] = z;
    visibleCount++;
  }

  if (visibleCount < count) {
    visibleIds = visibleIds.slice(0, visibleCount);
    sortPositions = sortPositions.slice(0, visibleCount * 3);
  }

  const calibration = needCalibration
    ? collectCalibration(count, (idx, pt) => {
        const p4 = idx * 4;
        pt[0] = decodeSogAxis(meansLabel[p4], min0, span0);
        pt[1] = decodeSogAxis(meansLabel[p4 + 1], min1, span1);
        pt[2] = decodeSogAxis(meansLabel[p4 + 2], min2, span2);
        return lut[sh0[p4 + 3] * 4 + 3];
      })
    : null;

  const sampledGeometry = sampleAshPoints(count, (idx, samples, j) => {
    const p4 = idx * 4;
    samples[j] = decodeSogAxis(meansLabel[p4], min0, span0);
    samples[j + 1] = decodeSogAxis(meansLabel[p4 + 1], min1, span1);
    samples[j + 2] = decodeSogAxis(meansLabel[p4 + 2], min2, span2);
    samples[j + 6] = occupied && !occupied[sogCell(meansLabel, p4)] ? 0 : lut[sh0[p4 + 3] * 4 + 3];
  });

  const t1 = performance.now();
  const order = sortDepths(visibleIds, sortPositions, visibleCount, cameraBack, decodeScratch);
  const t2 = performance.now();

  return {
    quantized: true,
    count,
    visibleCount,
    rows,
    shCoeffs,
    shStride,
    shRows,
    shNCount,
    quatEncoding,
    flags,
    antialiased: (flags & 2) !== 0,
    meansMin,
    meansMax,
    lut,
    meansLabel,
    quatMeta,
    scale,
    sh0,
    shNCentroids,
    sortPositions,
    visibleIds,
    order,
    sampledGeometry,
    calibration,
    decodeMs: +(t1 - t0).toFixed(2),
    sortMs: +(t2 - t1).toFixed(2),
  };
}

function parseChunk4dvFrame(buffer, cameraBack = [0, 0, 1], needCalibration = false) {
  const t0 = performance.now();
  if (!buffer || buffer.byteLength < 32) {
    throw new Error('4DV1 帧数据长度无效');
  }
  const view = new DataView(buffer);
  if (view.getUint32(0, true) !== CHUNK4DV_MAGIC) {
    throw new Error('无效的 4DV1 帧头');
  }
  const count = view.getUint32(4, true);
  const chunkCount = view.getUint32(8, true);
  const shBands = view.getUint8(12);
  const flags = view.getUint8(13);
  const chunkFloats = view.getUint8(14);
  const shCoeffs = SH_BAND_COEFFS[shBands];
  const expectedChunks = Math.ceil(count / 256);
  if (
    !Number.isSafeInteger(count) || count <= 0 ||
    chunkCount !== expectedChunks ||
    chunkFloats !== CHUNK4DV_FLOATS ||
    shCoeffs === undefined
  ) {
    throw new Error('4DV1 帧头字段无效');
  }

  const shDim = shCoeffs * 3;
  const chunksBytes = chunkCount * CHUNK4DV_FLOATS * 4;
  const packedBytes = count * 16;
  const rawShBytes = count * shDim;
  const expectedBytes = 32 + chunksBytes + packedBytes + rawShBytes;
  if (expectedBytes > buffer.byteLength) {
    throw new Error(`4DV1 帧数据被截断 (${buffer.byteLength} < ${expectedBytes})`);
  }

  const chunkRows = Math.max(1, Math.ceil(chunkCount / CHUNK4DV_ROW_CHUNKS));
  const chunks = new Float32Array(chunkRows * CHUNK4DV_ROW_CHUNKS * CHUNK4DV_FLOATS);
  let off = 32;
  chunks.set(new Float32Array(buffer, off, chunkCount * CHUNK4DV_FLOATS));
  off += chunksBytes;

  const rows = Math.max(1, Math.ceil(count / TEX_WIDTH));
  const packed = new Uint32Array(rows * TEX_WIDTH * 4);
  packed.set(new Uint32Array(buffer, off, count * 4));
  off += packedBytes;

  const hasSh = shCoeffs > 0;
  const shStride = hasSh ? Math.ceil(shDim / 4) : 1;
  const shRows = hasSh ? Math.max(1, Math.ceil((count * shStride) / TEX_WIDTH)) : 1;
  const shData = hasSh ? new Uint8Array(shRows * TEX_WIDTH * 4) : new Uint8Array(4);
  if (hasSh) {
    const rawSh = new Uint8Array(buffer, off, rawShBytes);
    const dstRowBytes = shStride * 4;
    for (let i = 0; i < count; i++) {
      const s = i * shDim;
      const d = i * dstRowBytes;
      for (let k = 0; k < shDim; k++) shData[d + k] = rawSh[s + k];
    }
  }

  let visibleIds = new Uint32Array(count);
  let sortPositions = new Float32Array(count * 3);
  let visibleCount = 0;
  const minAlpha = 1 / 255;
  const inv2047 = 1 / 2047;
  const inv1023 = 1 / 1023;
  const inv255 = 1 / 255;

  for (let i = 0; i < count; i++) {
    const p4 = i * 4;
    const alpha = (packed[p4 + 3] & 255) * inv255;
    if (!(alpha >= minAlpha)) continue;

    const c = (i >>> 8) * CHUNK4DV_FLOATS;
    const posWord = packed[p4];
    const x = chunks[c] + (chunks[c + 3] - chunks[c]) * ((posWord >>> 21) * inv2047);
    const y = chunks[c + 1] + (chunks[c + 4] - chunks[c + 1]) * (((posWord >>> 11) & 1023) * inv1023);
    const z = chunks[c + 2] + (chunks[c + 5] - chunks[c + 2]) * ((posWord & 2047) * inv2047);
    if (!Number.isFinite(x + y + z)) continue;

    visibleIds[visibleCount] = i;
    const p3 = visibleCount * 3;
    sortPositions[p3] = x;
    sortPositions[p3 + 1] = y;
    sortPositions[p3 + 2] = z;
    visibleCount++;
  }

  if (visibleCount < count) {
    visibleIds = visibleIds.slice(0, visibleCount);
    sortPositions = sortPositions.slice(0, visibleCount * 3);
  }

  const fillPoint = (idx, out, offset = 0) => {
    const c = (idx >>> 8) * CHUNK4DV_FLOATS;
    const p4 = idx * 4;
    const posWord = packed[p4];
    out[offset] = chunks[c] + (chunks[c + 3] - chunks[c]) * ((posWord >>> 21) * inv2047);
    out[offset + 1] = chunks[c + 1] + (chunks[c + 4] - chunks[c + 1]) * (((posWord >>> 11) & 1023) * inv1023);
    out[offset + 2] = chunks[c + 2] + (chunks[c + 5] - chunks[c + 2]) * ((posWord & 2047) * inv2047);
    return (packed[p4 + 3] & 255) * inv255;
  };

  const calibration = needCalibration
    ? collectCalibration(count, (idx, pt) => fillPoint(idx, pt, 0))
    : null;

  const sampledGeometry = sampleAshPoints(count, (idx, samples, j) => {
    samples[j + 6] = fillPoint(idx, samples, j);
  });

  const t1 = performance.now();
  const order = sortDepths(visibleIds, sortPositions, visibleCount, cameraBack, decodeScratch);
  const t2 = performance.now();

  return {
    chunk4dv: true,
    count,
    visibleCount,
    rows,
    chunkCount,
    chunkRows,
    shCoeffs,
    shStride,
    shRows,
    flags,
    antialiased: (flags & 2) !== 0,
    chunks,
    packed,
    shData,
    sortPositions,
    visibleIds,
    order,
    sampledGeometry,
    calibration,
    decodeMs: +(t1 - t0).toFixed(2),
    sortMs: +(t2 - t1).toFixed(2),
  };
}

if (typeof self !== 'undefined' && typeof self.postMessage === 'function') {
  self.onmessage = async ({ data }) => {
    try {
      if (data.type === 'decode') {
        const { requestId, frameIndex, file, offset, byteLength, codec, cameraBack, needCalibration } = data;
        const buffer = data.payload ?? await file.slice(offset, offset + byteLength).arrayBuffer();
        if (!(buffer instanceof ArrayBuffer) || buffer.byteLength !== byteLength) {
          throw new Error('Invalid frame extent');
        }
        if (codec === 'chunk-4dv') {
          const result = parseChunk4dvFrame(buffer, cameraBack, needCalibration);
          self.postMessage(
            { type: 'decoded', requestId, frameIndex, ...result },
            [
              result.chunks.buffer,
              result.packed.buffer,
              result.shData.buffer,
              result.sortPositions.buffer,
              result.visibleIds.buffer,
              result.order.buffer,
              result.sampledGeometry.buffer,
            ]
          );
          return;
        }
        if (codec === 'sog-quantized') {
          const result = parseSogQuantizedFrame(buffer, cameraBack, needCalibration, data.filterIsolated);
          self.postMessage(
            { type: 'decoded', requestId, frameIndex, ...result },
            [
              result.meansMin.buffer,
              result.meansMax.buffer,
              result.lut.buffer,
              result.meansLabel.buffer,
              result.quatMeta.buffer,
              result.scale.buffer,
              result.sh0.buffer,
              result.shNCentroids.buffer,
              result.sortPositions.buffer,
              result.visibleIds.buffer,
              result.order.buffer,
              result.sampledGeometry.buffer,
            ]
          );
          return;
        }
        const result = parsePlyFrame(buffer, cameraBack, needCalibration, data.forceFloat32);
        const quatBuf = result.quat.buffer;
        const scaleBuf = result.scaleSigma.buffer;
        const colorBuf = result.colorCenter.buffer;
        const shBuf = result.shData.buffer;
        const message = result.halfFloat ? {
          ...result,
          quat: new Uint16Array(quatBuf),
          scaleSigma: new Uint16Array(scaleBuf),
          colorCenter: new Uint16Array(colorBuf),
          shData: new Uint16Array(shBuf),
        } : result;
        self.postMessage(
          { type: 'decoded', requestId, frameIndex, ...message },
          [
            result.posOpa.buffer,
            quatBuf,
            scaleBuf,
            colorBuf,
            shBuf,
            result.sortPositions.buffer,
            result.visibleIds.buffer,
            result.order.buffer,
            result.sampledGeometry.buffer,
          ]
        );
      } else if (data.type === 'register') {
        slots.set(data.slotId, {
          frameIndex: data.frameIndex,
          visibleIds: data.visibleIds,
          sortPositions: data.sortPositions,
        });
      } else if (data.type === 'release') {
        slots.delete(data.slotId);
      } else if (data.type === 'sort') {
        const slot = slots.get(data.slotId);
        if (!slot || slot.frameIndex !== data.frameIndex) {
          self.postMessage({ type: 'sort-skipped', requestId: data.requestId, slotId: data.slotId, frameIndex: data.frameIndex });
          return;
        }
        const t0 = performance.now();
        const order = sortDepths(slot.visibleIds, slot.sortPositions, slot.visibleIds.length, data.cameraBack, sortScratch);
        self.postMessage(
          {
            type: 'sorted',
            requestId: data.requestId,
            slotId: data.slotId,
            frameIndex: data.frameIndex,
            order,
            ms: +(performance.now() - t0).toFixed(2),
          },
          [order.buffer]
        );
      } else if (data.type === 'clear') {
        slots.clear();
      }
    } catch (error) {
      self.postMessage({
        type: 'error',
        errorName: error?.name,
        requestId: data?.requestId,
        frameIndex: data?.frameIndex,
        message: error?.message || String(error),
      });
    }
  };
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { parsePlyHeader, parsePlyFrame, parseSogQuantizedFrame, parseChunk4dvFrame, sortDepths, calibrateFrame, sampleAshGeometry };
}

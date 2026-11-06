const modules = {};
modules["decompress"] = (() => {
// Browser decode for FTZ1 (gzip+shuffle) and FTC1 (chunk-quant+gzip).
// No WASM / CUDA. Output is always FTP2 for parseModel().

const FTZ = [70, 84, 90, 49]; // FTZ1
const FTC = [70, 84, 67, 49]; // FTC1
const FTP = [70, 84, 80, 50]; // FTP2
const CHUNK = 256;
const SH_C0 = 0.28209479177387814;
const FTP_FIELDS = [
  'means', 'scales', 'quats', 'opacities', 'sh_0', 'sh_n',
  'times', 'durations', 'velocity_model', 'marginal_gates',
];

function isCompressed(buffer) {
  const bytes = new Uint8Array(buffer);
  return FTZ.every((v, i) => bytes[i] === v) || FTC.every((v, i) => bytes[i] === v);
}

function magicIs(buffer, magic) {
  const bytes = new Uint8Array(buffer);
  return magic.every((v, i) => bytes[i] === v);
}

function halfToFloat(bits) {
  const sign = bits & 0x8000 ? -1 : 1;
  const exponent = (bits >>> 10) & 31, fraction = bits & 1023;
  if (exponent === 31) return fraction ? NaN : sign * Infinity;
  return sign * (exponent ? (1 + fraction / 1024) * 2 ** (exponent - 15) : fraction * 2 ** -24);
}

async function gunzip(bytes, expectedSize) {
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
  if (expectedSize == null) {
    return new Uint8Array(await new Response(stream).arrayBuffer());
  }
  const reader = stream.getReader();
  const result = new Uint8Array(expectedSize);
  let offset = 0;
  try {
    while (true) {
      const {value, done} = await reader.read();
      if (done) break;
      if (offset + value.length > expectedSize) throw new Error('gzip output exceeds declared size');
      result.set(value, offset);
      offset += value.length;
    }
  } catch (error) {
    await reader.cancel().catch(() => {});
    throw new Error(`gzip data is invalid: ${error.message}`);
  } finally {
    reader.releaseLock();
  }
  if (offset !== expectedSize) throw new Error('Truncated gzip block');
  return result;
}

function unshuffle(raw, width) {
  const n = raw.length / width;
  const out = new Uint8Array(raw.length);
  for (let lane = 0; lane < width; lane++) {
    for (let i = 0; i < n; i++) out[i * width + lane] = raw[lane * n + i];
  }
  return out;
}

function unpackCodes(data, bits, n) {
  const c = bits.length;
  const codes = new Uint32Array(n * c);
  let bitPos = 0;
  for (let i = 0; i < n; i++) {
    for (let ch = 0; ch < c; ch++) {
      let v = 0;
      const width = bits[ch];
      for (let b = 0; b < width; b++) {
        if (data[bitPos >> 3] & (1 << (bitPos & 7))) v |= 1 << b;
        bitPos++;
      }
      codes[i * c + ch] = v;
    }
  }
  return codes;
}

function chunkDequant(payload, bits, n, channels) {
  const nChunks = Math.ceil(n / CHUNK);
  const metaBytes = nChunks * channels * 2 * 2;
  const meta = new Uint16Array(payload.buffer, payload.byteOffset, metaBytes / 2);
  const codes = unpackCodes(payload.subarray(metaBytes), bits, n);
  const out = new Float32Array(n * channels);
  for (let i = 0; i < n; i++) {
    const chunk = (i / CHUNK) | 0;
    for (let ch = 0; ch < channels; ch++) {
      const base = (chunk * channels + ch) * 2;
      const lo = halfToFloat(meta[base]);
      const hi = halfToFloat(meta[base + 1]);
      const levels = (1 << bits[ch]) - 1;
      out[i * channels + ch] = lo + (hi - lo) * (codes[i * channels + ch] / levels);
    }
  }
  return out;
}

function unpackQuats(payload, n, codeBits = 10) {
  const others = [[1, 2, 3], [0, 2, 3], [0, 1, 3], [0, 1, 2]];
  const levels = (1 << codeBits) - 1;
  const view = new DataView(payload.buffer, payload.byteOffset, n * 4);
  const out = new Float32Array(n * 4);
  for (let i = 0; i < n; i++) {
    const v = view.getUint32(i * 4, true);
    const largest = v & 3;
    const c0 = (v >>> 2) & levels;
    const c1 = (v >>> (2 + codeBits)) & levels;
    const c2 = (v >>> (2 + 2 * codeBits)) & levels;
    const s0 = (c0 / levels - 0.5) * Math.SQRT2;
    const s1 = (c1 / levels - 0.5) * Math.SQRT2;
    const s2 = (c2 / levels - 0.5) * Math.SQRT2;
    const o = others[largest];
    out[i * 4 + o[0]] = s0;
    out[i * 4 + o[1]] = s1;
    out[i * 4 + o[2]] = s2;
    out[i * 4 + largest] = Math.sqrt(Math.max(0, 1 - (s0 * s0 + s1 * s1 + s2 * s2)));
  }
  return out;
}

function logit(p) {
  return Math.log(p) - Math.log1p(-p);
}

function asFlat(arr, n, channels) {
  if (arr.length === n * channels) return arr;
  if (arr.length === n && channels === 1) return arr;
  throw new Error(`Bad field length ${arr.length}, expected ${n * channels}`);
}

function ftcToFtp2(arrays, header) {
  const n = header.count | 0;
  const deg = header.shDegree | 0;
  const bands = (deg + 1) * (deg + 1) - 1;
  const means = asFlat(arrays.means, n, 3);
  const scales = asFlat(arrays.scales, n, 3);
  const quats = asFlat(arrays.quats, n, 4);
  const opacities = asFlat(arrays.opacities, n, 1);
  const sh0 = asFlat(arrays.sh_0, n, 3);
  let shn = arrays.sh_n;
  if (!shn) shn = new Float32Array(n * bands * 3);
  else shn = asFlat(shn, n, Math.max(bands, 0) * 3 || shn.length / n);
  // Pad / trim to declared SH degree
  if (shn.length !== n * bands * 3) {
    const fixed = new Float32Array(n * bands * 3);
    fixed.set(shn.subarray(0, Math.min(shn.length, fixed.length)));
    shn = fixed;
  }
  const times = asFlat(arrays.times, n, 1);
  const durations = asFlat(arrays.durations, n, 1);
  const velocity = asFlat(arrays.velocity_model, n, 3);
  const gates = asFlat(arrays.marginal_gates, n, 1);

  const fields = {
    means, scales, quats, opacities,
    sh_0: sh0, sh_n: shn, times, durations,
    velocity_model: velocity, marginal_gates: gates,
  };
  const model = {
    version: 1,
    count: n,
    shDegree: deg,
    maxDuration: header.maxDurationInf ? null : header.maxDuration,
    fields: FTP_FIELDS.map(name => ({name, length: fields[name].length})),
  };
  const encoded = new TextEncoder().encode(JSON.stringify(model));
  const metaLen = Math.ceil(encoded.length / 4) * 4;
  let payload = 0;
  for (const name of FTP_FIELDS) payload += fields[name].length * 4;
  const out = new ArrayBuffer(8 + metaLen + payload);
  const bytes = new Uint8Array(out);
  bytes.set(FTP);
  new DataView(out).setUint32(4, metaLen, true);
  bytes.fill(32, 8, 8 + metaLen);
  bytes.set(encoded, 8);
  let offset = 8 + metaLen;
  for (const name of FTP_FIELDS) {
    bytes.set(new Uint8Array(fields[name].buffer, fields[name].byteOffset, fields[name].byteLength), offset);
    offset += fields[name].byteLength;
  }
  return out;
}

async function decompressFTC(buffer, onProgress = () => {}) {
  const view = new DataView(buffer);
  const hlen = view.getUint32(4, true);
  if (!hlen || hlen % 4 || hlen > 1048576 || hlen > buffer.byteLength - 8) {
    throw new Error('Invalid FTC1 header size');
  }
  const header = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 8, hlen)));
  if (header.version !== 1 || header.codec !== 'ftc1-chunk-gzip') {
    throw new Error('Unsupported FTC1');
  }
  const n = header.count;
  let offset = 8 + hlen;
  const arrays = {};
  const blocks = header.blocks;
  for (let bi = 0; bi < blocks.length; bi++) {
    const block = blocks[bi];
    onProgress({completed: bi, total: blocks.length, field: block.name});
    const comp = new Uint8Array(buffer, offset, block.compressedBytes);
    offset += block.compressedBytes;
    const raw = await gunzip(comp, block.rawBytes);
    if (block.kind === 'chunk') {
      const vals = chunkDequant(raw, block.bits, n, block.channels);
      if (block.space === 'sigmoid') {
        const out = new Float32Array(n);
        for (let i = 0; i < n; i++) {
          const p = Math.min(1 - 1e-6, Math.max(1e-6, vals[i]));
          out[i] = logit(p);
        }
        arrays.opacities = out;
      } else if (block.space === 'rgb') {
        const out = new Float32Array(n * 3);
        for (let i = 0; i < n * 3; i++) out[i] = (vals[i] - 0.5) / SH_C0;
        arrays.sh_0 = out;
      } else if (block.space === 'gate') {
        const out = new Float32Array(n);
        for (let i = 0; i < n; i++) {
          const p = Math.min(1 - 1e-7, Math.max(1e-7, vals[i]));
          out[i] = logit(p) / 20;
        }
        arrays.marginal_gates = out;
      } else {
        arrays[block.name] = vals;
      }
    } else if (block.kind === 'quat') {
      arrays.quats = unpackQuats(raw, n, block.codeBits != null ? block.codeBits : 10);
    } else if (block.kind === 'f16') {
      const un = unshuffle(raw, 2);
      const u16 = new Uint16Array(un.buffer, un.byteOffset, un.byteLength / 2);
      const out = new Float32Array(u16.length);
      for (let i = 0; i < u16.length; i++) out[i] = halfToFloat(u16[i]);
      arrays.sh_n = out;
    } else {
      throw new Error(block.kind);
    }
  }
  onProgress({completed: blocks.length, total: blocks.length, field: 'done'});
  return ftcToFtp2(arrays, header);
}

async function decompressFTZ(buffer, onProgress = () => {}) {
  if (buffer.byteLength < 8) throw new Error('Truncated FTZ header');
  const size = new DataView(buffer).getUint32(4, true);
  if (!size || size % 4 || size > 1048576 || size > buffer.byteLength - 8) throw new Error('Invalid FTZ header size');
  const header = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 8, size)));
  const {model, blocks, decodedBytes} = header;
  if (header.version !== 1 || header.codec !== 'gzip-byte-shuffle' || !Number.isSafeInteger(decodedBytes) ||
      decodedBytes <= 0 || decodedBytes > 2 * 1024 ** 3 || !Array.isArray(blocks) ||
      !Array.isArray(model?.fields) || blocks.length !== model.fields.length || blocks.length !== 10) {
    throw new Error('Unsupported FTZ metadata');
  }
  let modelJSON = JSON.stringify(model);
  let encoded = new TextEncoder().encode(modelJSON);
  const metadata = new Uint8Array(Math.ceil(encoded.length / 4) * 4);
  metadata.fill(32); metadata.set(encoded);
  let expectedPayload = 0, compressedBytes = 0;
  const names = new Set();
  for (let i = 0; i < blocks.length; i++) {
    const block = blocks[i], field = model.fields[i];
    const width = block.dtype === 'float32' ? 4 : block.dtype === 'float16' ? 2 : 0;
    if (!width || !Number.isSafeInteger(field.length) || field.length < 0 ||
        block.name !== field.name || names.has(field.name) ||
        block.rawBytes !== field.length * width || !Number.isSafeInteger(block.compressedBytes) || block.compressedBytes < 20) {
      throw new Error('Invalid FTZ block metadata');
    }
    names.add(field.name);
    expectedPayload += field.length * 4;
    compressedBytes += block.compressedBytes;
  }
  if (expectedPayload > decodedBytes || decodedBytes - expectedPayload > 1048584 ||
      compressedBytes !== buffer.byteLength - 8 - size) throw new Error('Invalid or truncated FTZ payload');
  const result = new ArrayBuffer(8 + metadata.length + expectedPayload);
  const bytes = new Uint8Array(result);
  bytes.set(FTP);
  new DataView(result).setUint32(4, metadata.length, true);
  bytes.set(metadata, 8);
  let inputOffset = 8 + size, outputOffset = 8 + metadata.length;
  for (let i = 0; i < blocks.length; i++) {
    const block = blocks[i], count = model.fields[i].length;
    const shuffled = await gunzip(new Uint8Array(buffer, inputOffset, block.compressedBytes), block.rawBytes);
    if (block.dtype === 'float32') {
      for (let lane = 0; lane < 4; lane++) {
        const sourceOffset = lane * count;
        for (let j = 0; j < count; j++) bytes[outputOffset + j * 4 + lane] = shuffled[sourceOffset + j];
      }
    } else {
      const floats = new Float32Array(result, outputOffset, count);
      for (let j = 0; j < count; j++) floats[j] = halfToFloat(shuffled[j] | (shuffled[count + j] << 8));
    }
    inputOffset += block.compressedBytes;
    outputOffset += count * 4;
    onProgress({completed: i + 1, total: blocks.length, field: block.name});
  }
  return result;
}

async function decompressModel(buffer, onProgress = () => {}) {
  if (magicIs(buffer, FTC)) {
    if (typeof DecompressionStream === 'undefined') {
      throw new Error('This browser lacks native gzip decompression. Update the browser.');
    }
    return decompressFTC(buffer, onProgress);
  }
  if (magicIs(buffer, FTZ)) {
    if (typeof DecompressionStream === 'undefined') {
      throw new Error('This browser lacks native gzip decompression. Update the browser or use the uncompressed --pt input.');
    }
    return decompressFTZ(buffer, onProgress);
  }
  return buffer; // already FTP2
}

// FTC1 sequence extension: first clip uses the normal FTC blocks; subsequent
// complete FTC1 clips are appended. Offsets are relative to the first payload.
function inspectFtcSequence(buffer) {
  if (buffer.byteLength < 8) return null;
  const view = new DataView(buffer);
  if (view.getUint32(0, true) !== 0x31435446) return null;
  const size = view.getUint32(4, true);
  if (!size || size % 4 || size > 1048576 || size > buffer.byteLength - 8) throw new Error('Invalid FTC header');
  const header = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 8, size)));
  if (!header.sequence) return null;
  const sequence = header.sequence;
  if (sequence.version !== 1 || !Array.isArray(sequence.segments) || sequence.segments.length < 2 || sequence.segments.length > 64) throw new Error('Invalid FTC sequence');
  const base = 8 + size;
  const firstLength = header.blocks.reduce((sum, block) => sum + block.compressedBytes, 0);
  let nextByte = 0, nextTime = 0;
  const segments = sequence.segments.map((part, index) => {
    const {offset, length, start, duration} = part;
    if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(length) || offset !== nextByte || length <= 0 || length > buffer.byteLength - base - offset ||
        !Number.isFinite(start) || !Number.isFinite(duration) || duration <= 0 || Math.abs(start - nextTime) > 1e-6) throw new Error('Invalid FTC segment bounds');
    if (index === 0 ? length !== firstLength : (length < 8 || view.getUint32(base + offset, true) !== 0x31435446)) throw new Error('Invalid FTC segment payload');
    nextByte += length; nextTime = start + duration;
    return {start, duration, byteStart:index === 0 ? 0 : base + offset, byteEnd:base + offset + length};
  });
  if (base + nextByte !== buffer.byteLength || Math.abs(nextTime - sequence.duration) > 1e-6 || !Number.isFinite(sequence.duration)) throw new Error('Truncated FTC sequence');
  return {segments, duration:nextTime};
}

return {isCompressed,decompressModel,inspectFtcSequence};
})();
modules["frustum"] = (() => {
// Conservative bounds for the FT vertex shader's projected Gaussian quad.
// No temporal-opacity culling: an order must survive playback, seeks and loops.
function makeFTFrustum(camera) {
  const { right, up, back, eye, viewportWidth: w, viewportHeight: h, fov } = camera;
  if (!right || !up || !back || !eye || !(w > 0 && h > 0 && fov > 0 && fov < 179)) return null;
  const ty = Math.tan(fov * Math.PI / 360), tx = ty * w / h;
  const focal = h / (2 * ty);
  // Shader adds .3 pixel covariance. Four pixels contain its entire quad.
  const px = tx + 4 / focal, py = ty + 4 / focal;
  const planes = [];
  for (const [axis, slope, support] of [[right, px, Math.hypot(1, 1.3*tx)], [up, py, Math.hypot(1, 1.3*ty)]]) {
    for (const sign of [-1, 1]) {
      const normal = axis.map((v,k) => sign*v - back[k]*slope);
      planes.push([...normal, -normal.reduce((s,v,k) => s + v*eye[k], 0), support]);
    }
  }
  const normal = back.map(v => -v);
  // Shader rejects a Gaussian by center depth, independent of its size.
  planes.push([...normal, -normal.reduce((s,v,k) => s + v*eye[k], 0) - camera.near, 0]);
  return planes;
}

function buildFTSpatialIndex(points, radii, scale, timeRange, blockSize = 128) {
  if (!radii || radii.length !== points.length/10 || !timeRange || timeRange.length !== 2
      || !timeRange.every(Number.isFinite) || timeRange[1] < timeRange[0]) return null;
  const count = radii.length, blocks = Math.ceil(count/blockSize);
  // Bounds contain center trajectories over the FULL segment, not just the
  // requested sort time. Separate maximum radius handles screen-space support.
  const bounds = new Float64Array(blocks*7);
  const maxScale = Math.max(...scale.map(Math.abs));
  for (let block=0; block<blocks; block++) {
    const lo=[Infinity,Infinity,Infinity], hi=[-Infinity,-Infinity,-Infinity];
    let radius=0;
    for (let i=block*blockSize; i<Math.min(count,(block+1)*blockSize); i++) {
      const d=i*10;
      for (let k=0;k<3;k++) {
        const a=(points[d+k]+points[d+3+k]*(timeRange[0]-points[d+6]))*scale[k];
        const b=(points[d+k]+points[d+3+k]*(timeRange[1]-points[d+6]))*scale[k];
        lo[k]=Math.min(lo[k],a,b); hi[k]=Math.max(hi[k],a,b);
      }
      radius=Math.max(radius,radii[i]*maxScale);
    }
    bounds.set([...lo,...hi,radius],block*7);
  }
  return { bounds, blockSize, blocks, radii, maxScale, timeRange:[...timeRange], scale:[...scale] };
}

function ftBlockVisible(index, block, planes) {
  const o=block*7, b=index.bounds;
  for (let p=0;p<planes.length;p++) {
    const plane=planes[p], nx=plane[0],ny=plane[1],nz=plane[2],c=plane[3],support=plane[4];
    const distance=nx*b[o+(nx>=0?3:0)]+ny*b[o+(ny>=0?4:1)]+nz*b[o+(nz>=0?5:2)]+c;
    if (distance+b[o+6]*support < -1e-5) return false;
  }
  return true;
}

function ftPointVisible(points, i, index, planes) {
  const d=i*10, s=index.scale, t=index.timeRange;
  const a=t[0]-points[d+6], b=t[1]-points[d+6];
  const ax=(points[d]+points[d+3]*a)*s[0], bx=(points[d]+points[d+3]*b)*s[0];
  const ay=(points[d+1]+points[d+4]*a)*s[1], by=(points[d+1]+points[d+4]*b)*s[1];
  const az=(points[d+2]+points[d+5]*a)*s[2], bz=(points[d+2]+points[d+5]*b)*s[2];
  const radius=index.radii[i]*index.maxScale;
  for (let p=0;p<planes.length;p++) {
    const plane=planes[p], nx=plane[0],ny=plane[1],nz=plane[2],c=plane[3],support=plane[4];
    const distance=Math.max(nx*ax+ny*ay+nz*az,nx*bx+ny*by+nz*bz)+c;
    if (distance+radius*support < -1e-5) return false;
  }
  return true;
}

return {makeFTFrustum,buildFTSpatialIndex,ftBlockVisible,ftPointVisible};
})();
modules["decoder"] = (() => {
const { makeFTFrustum, ftBlockVisible } = modules["frustum"];
// FTP2 carries raw float32 FreeTimeGS++ parameters extracted from .pt.
function parseModel(buffer) {
  return new Uint8Array(buffer, 0, Math.min(4, buffer.byteLength)).join(',') === '70,84,80,50'
    ? parseFTPlus(buffer) : parsePLY(buffer);
}

const sigmoid = x => x >= 0 ? 1 / (1 + Math.exp(-x)) : Math.exp(x) / (1 + Math.exp(x));

function temporalWeight(dt, sigma, gate) {
  const pulse = sigma > 0 ? Math.exp(-.5 * (dt / sigma) ** 2) : (dt === 0 ? 1 : 0);
  return gate + (1 - gate) * pulse;
}

function parseFTPlus(buffer) {
  if (buffer.byteLength < 8) throw new Error('Truncated FTP2 header');
  const view = new DataView(buffer);
  const headerSize = view.getUint32(4, true);
  if (headerSize % 4 || headerSize > buffer.byteLength - 8) throw new Error('Invalid FTP2 header size');
  const header = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 8, headerSize)));
  const { count, shDegree, maxDuration } = header;
  if (header.version !== 1 || !Number.isSafeInteger(count) || count <= 0 ||
      ![0, 1, 2, 3].includes(shDegree) || !(maxDuration === null || Number.isFinite(maxDuration) && maxDuration > 0)) {
    throw new Error('Unsupported FTP2 metadata');
  }
  const bands = (shDegree + 1) ** 2 - 1;
  const sizes = {means: 3, scales: 3, quats: 4, opacities: 1, sh_0: 3,
    sh_n: bands * 3, times: 1, durations: 1, velocity_model: 3, marginal_gates: 1};
  const raw = {};
  let offset = 8 + headerSize;
  if (!Array.isArray(header.fields) || header.fields.length !== Object.keys(sizes).length) throw new Error('Invalid FTP2 fields');
  for (const {name, length} of header.fields) {
    if (!Object.hasOwn(sizes, name) || Object.hasOwn(raw, name) || length !== count * sizes[name] || offset + length * 4 > buffer.byteLength) {
      throw new Error(`Invalid or truncated FTP2 field: ${name}`);
    }
    raw[name] = new Float32Array(buffer, offset, length);
    offset += length * 4;
  }
  if (offset !== buffer.byteLength) throw new Error('Unexpected trailing FTP2 data');
  const texHeight = Math.ceil(count / 1024);
  const tex = () => new Float32Array(1024 * texHeight * 4);
  const posOpa = tex(), velGate = tex(), quat = tex(), scaleSigma = tex(), colorCenter = tex();
  // Coefficient-major RGB, packed consecutively in RGBA texels per Gaussian.
  const shStride = Math.ceil(bands * 3 / 4);
  const shData = bands ? new Float32Array(1024 * Math.ceil(count * shStride / 1024) * 4) : null;
  const points = new Float32Array(count * 10);
  const radii = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    const p = i * 3, o = i * 4, d = i * 10;
    const alpha = sigmoid(raw.opacities[i]);
    const gate = sigmoid(20 * raw.marginal_gates[i]);
    const sigma = maxDuration === null ? Math.exp(raw.durations[i]) : maxDuration / 6 * sigmoid(raw.durations[i]);
    const center = raw.times[i];
    for (let k = 0; k < 3; k++) {
      posOpa[o+k] = points[d+k] = raw.means[p+k];
      velGate[o+k] = points[d+3+k] = raw.velocity_model[p+k];
      // Constant per-model work belongs in loading, not four times per splat/frame.
      scaleSigma[o+k] = Math.exp(raw.scales[p+k]);
      // Keep unclamped DC until higher-order SH has been added.
      colorCenter[o+k] = .5 + .28209479177387814 * raw.sh_0[p+k];
    }
    const qLength = Math.max(1e-6, Math.hypot(...raw.quats.subarray(o, o+4)));
    for (let k=0;k<4;k++) quat[o+k] = raw.quats[o+k] / qLength;
    posOpa[o+3] = points[d+8] = alpha;
    velGate[o+3] = points[d+9] = gate;
    scaleSigma[o+3] = points[d+7] = sigma;
    colorCenter[o+3] = points[d+6] = center;
    // The shader draws a square enclosing the opacity-dependent ellipse.
    // Its largest possible screen-axis support is 2*sqrt(log(255*alpha))*sigma.
    radii[i] = 2*Math.sqrt(Math.max(0,Math.log(255*alpha)))
      * Math.exp(Math.max(raw.scales[p],raw.scales[p+1],raw.scales[p+2])) * 1.000001;
    if (shData) shData.set(raw.sh_n.subarray(i*bands*3, (i+1)*bands*3), i*shStride*4);
  }
  return {mode: 'ftgs', count, points, radii, posOpa, velGate, quat, scaleSigma,
    colorCenter, shData, shSize: bands * 3, texHeight};
}

function sortFTDepth(points, camera, time, scale = [1, 1, 1], visibilityWindow = 0, spatialIndex = null, stats = {}) {
  const n = points.length / 10;
  // Fail open if playback ever leaves the indexed interval or scale changes.
  if (spatialIndex && (time<spatialIndex.timeRange[0] || time>spatialIndex.timeRange[1]
      || scale.some((v,k)=>v!==spatialIndex.scale[k]))) spatialIndex=null;
  const planes=spatialIndex ? makeFTFrustum(camera) : null;
  stats.blocksRejected=0; stats.pointsRejected=0; stats.pointsTested=0;
  const depths = new Float32Array(n), ids = new Uint32Array(n);
  let count = 0, near = Infinity, far = -Infinity;
  for (let i = 0; i < n; i++) {
    if (planes && i % spatialIndex.blockSize === 0 && !ftBlockVisible(spatialIndex, Math.floor(i/spatialIndex.blockSize), planes)) {
      const skip=Math.min(spatialIndex.blockSize,n-i);
      stats.blocksRejected++; stats.pointsRejected+=skip;
      i+=skip-1;
      continue;
    }
    const d = i * 10, dt = time - points[d+6];
    // FT windows can last only milliseconds. Async orders may outlive that
    // window, a seek, or a loop wrap: keep all potentially visible FT points
    // and let the shader evaluate opacity at the actual display time.
    if (points[d+8] < 1 / 255) continue;
    // Boundary blocks stay intact. Per-point plane tests cost more than the
    // small additional reduction on multi-million-point models.
    let depth = 0;
    for (let k = 0; k < 3; k++) depth += camera.back[k] * (camera.eye[k] - (points[d+k] + points[d+3+k] * dt) * scale[k]);
    const moving = points[d+3] !== 0 || points[d+4] !== 0 || points[d+5] !== 0;
    if (!Number.isFinite(depth) || (depth <= camera.near && !moving)) continue;
    ids[count] = i;
    depths[count++] = depth;
    near = Math.min(near, depth);
    far = Math.max(far, depth);
  }
  const histogram = new Uint32Array(65536), bucket = new Uint16Array(count), order = new Uint32Array(count);
  const factor = 65535 / Math.max(1e-6, far - near);
  for (let i = 0; i < count; i++) {
    const b = Math.min(65535, Math.max(0, Math.floor((depths[i] - near) * factor)));
    bucket[i] = b;
    histogram[b]++;
  }
  let sum = 0;
  for (let b = 65535; b >= 0; b--) {
    const size = histogram[b];
    histogram[b] = sum;
    sum += size;
  }
  for (let i = 0; i < count; i++) order[histogram[bucket[i]]++] = ids[i];
  return order;
}

// Independent decoder for the published compressed dynamic PLY layout.
function parsePLY(buffer) {
  const bytes = new Uint8Array(buffer);
  const marker = new TextEncoder().encode('end_header\n');
  let offset = -1;
  outer: for (let i = 0; i < Math.min(bytes.length, 65536) - marker.length + 1; i++) {
    for (let j = 0; j < marker.length; j++) if (bytes[i + j] !== marker[j]) continue outer;
    offset = i + marker.length;
    break;
  }
  if (offset < 0) throw new Error('Missing PLY header');
  const header = new TextDecoder().decode(bytes.subarray(0, offset));
  if (!header.startsWith('ply\n') || !header.includes('format binary_little_endian 1.0')) throw new Error('Unsupported PLY encoding');
  const elements = [];
  for (const line of header.split('\n')) {
    const p = line.trim().split(/\s+/);
    if (p[0] === 'element') elements.push({ name: p[1], count: Number(p[2]), props: [] });
    else if (p[0] === 'property') elements.at(-1).props.push({ type: p[1], name: p[2] });
  }
  const chunk = elements[0];
  const vertex = elements[1];
  const sh = elements[2];
  const names = ['packed_position', 'packed_rotation', 'packed_scale', 'packed_color', 'packed_motion', 'packed_time'];
  if (
    chunk?.name !== 'chunk' ||
    chunk.props.length !== 28 ||
    chunk.props.some(p => p.type !== 'float') ||
    vertex?.name !== 'vertex' ||
    vertex.props.length !== 6 ||
    vertex.props.some((p, i) => p.type !== 'uint' || p.name !== names[i])
  ) throw new Error('Unsupported compressed dynamic PLY layout');
  const shSize = sh?.props.length || 0;
  if (
    sh &&
    (sh.name !== 'sh' ||
      sh.count !== vertex.count ||
      ![9, 24, 45].includes(shSize) ||
      sh.props.some(p => p.type !== 'uchar'))
  ) throw new Error('Unsupported SH layout');
  const expected = offset + chunk.count * 112 + vertex.count * 24 + vertex.count * shSize;
  if (expected !== buffer.byteLength) throw new Error(`Truncated PLY: expected ${expected} bytes, received ${buffer.byteLength}`);
  const view = new DataView(buffer);
  const chunks = new Float32Array(chunk.count * 28);
  for (let i = 0; i < chunks.length; i++) chunks[i] = view.getFloat32(offset + i * 4, true);
  offset += chunks.byteLength;
  const count = vertex.count;
  const packed = new Uint32Array(count * 4);
  const dynamic = new Uint32Array(count * 2);
  // xyz, motion xyz, time center, time sigma, alpha; retained by sorting worker.
  const points = new Float32Array(count * 9);
  for (let i = 0; i < count; i++) {
    const c = (i >>> 8) * 28;
    const v = offset + i * 24;
    const d = i * 9;
    for (let j = 0; j < 4; j++) packed[i * 4 + j] = view.getUint32(v + j * 4, true);
    const pos = packed[i * 4];
    const motion = view.getUint32(v + 16, true);
    const time = view.getUint32(v + 20, true);
    dynamic[i * 2] = motion;
    dynamic[i * 2 + 1] = time;
    const fractions = [(pos >>> 21) / 2047, ((pos >>> 11) & 1023) / 1023, (pos & 2047) / 2047];
    const mf = [(motion >>> 21) / 2047, ((motion >>> 11) & 1023) / 1023, (motion & 2047) / 2047];
    for (let k = 0; k < 3; k++) {
      points[d + k] = chunks[c + k] + (chunks[c + 3 + k] - chunks[c + k]) * fractions[k];
      points[d + 3 + k] = chunks[c + 18 + k] + (chunks[c + 21 + k] - chunks[c + 18 + k]) * mf[k];
    }
    // packed_time: high 11 bits = log sigma, middle 10 bits = time center.
    points[d + 6] = chunks[c + 26] + (chunks[c + 27] - chunks[c + 26]) * ((time >>> 11) & 1023) / 1023;
    points[d + 7] = Math.exp(chunks[c + 24] + (chunks[c + 25] - chunks[c + 24]) * (time >>> 21) / 2047);
    points[d + 8] = (packed[i * 4 + 3] & 255) / 255;
  }
  let shData = null;
  if (shSize) {
    const stride = Math.ceil(shSize / 16) * 16;
    shData = new Uint8Array(count * stride);
    const source = new Uint8Array(buffer, offset + count * 24, count * shSize);
    for (let i = 0; i < count; i++) shData.set(source.subarray(i * shSize, (i + 1) * shSize), i * stride);
  }
  return { count, chunks, packed, dynamic, points, shData, shSize };
}

function sortDepth(points, camera, time, scale = [1, 1, 1], visibilityWindow = 0) {
  const n = points.length / 9;
  const depths = new Float32Array(n);
  const ids = new Uint32Array(n);
  let count = 0;
  let near = Infinity;
  let far = -Infinity;
  for (let i = 0; i < n; i++) {
    const d = i * 9;
    const center = points[d + 6];
    const dt = time - center;
    const sigma = points[d + 7];
    // The GPU renders at a newer time than this asynchronous sort. Retain
    // anything visible in that interval; the shader applies exact lifetime.
    const visibilityDt = Math.max(0, Math.abs(dt) - visibilityWindow);
    const temporal = center <= -10 ? 1 : Math.exp(-.5 * (visibilityDt / sigma) ** 2);
    const opacity = points[d + 8] * temporal;
    if (temporal < .05 || opacity < 1 / 255) continue;
    const moving = center > -5 ? dt : 0;
    let depth = 0;
    for (let k = 0; k < 3; k++) depth += camera.back[k] * (camera.eye[k] - (points[d + k] + points[d + 3 + k] * moving) * scale[k]);
    if (!Number.isFinite(depth) || depth < camera.near) continue;
    depths[count] = depth;
    ids[count] = i;
    count++;
    near = Math.min(near, depth);
    far = Math.max(far, depth);
  }
  const bins = 65536;
  const histogram = new Uint32Array(bins);
  const bucket = new Uint16Array(count);
  const result = new Uint32Array(count);
  const factor = (bins - 1) / Math.max(1e-6, far - near);
  for (let i = 0; i < count; i++) {
    const b = Math.min(bins - 1, Math.max(0, Math.floor((depths[i] - near) * factor)));
    bucket[i] = b;
    histogram[b]++;
  }
  let sum = 0;
  for (let b = bins - 1; b >= 0; b--) {
    const size = histogram[b];
    histogram[b] = sum;
    sum += size;
  }
  for (let i = 0; i < count; i++) result[histogram[bucket[i]]++] = ids[i];
  return result;
}

return {parseModel,sigmoid,temporalWeight,parseFTPlus,sortFTDepth,parsePLY,sortDepth};
})();
// Inserted into worker.js by tools/embed-worker.py. Rendering and visibility
// evaluation stay on the GPU; only the transparent draw order crosses threads.
modules["frame-sort"] = (() => {
// Exact float32 radix order, including negative world-space depths. Three
// 11-bit passes need 2,048 histogram slots instead of 65,536; scratch is reused.
function sortPositiveDepths(ids, depths, count=ids.length, scratch={}) {
  if (!scratch.a || scratch.a.length<count) {
    scratch.a=new Uint32Array(count); scratch.b=new Uint32Array(count);
  }
  const hist=scratch.hist ||= new Uint32Array(2048);
  const bits=new Uint32Array(depths.buffer,depths.byteOffset,count);
  let a=scratch.a,b=scratch.b;
  for(let i=0;i<count;i++)a[i]=i;
  const key=i=>{const v=bits[i];return v&0x80000000?v:(~v^0x80000000)>>>0;};
  for(const shift of [0,11,22]) {
    hist.fill(0);
    for(let i=0;i<count;i++)hist[(key(a[i])>>>shift)&2047]++;
    let sum=0;
    for(let i=0;i<2048;i++){const n=hist[i];hist[i]=sum;sum+=n;}
    for(let i=0;i<count;i++){const id=a[i];b[hist[(key(id)>>>shift)&2047]++]=id;}
    [a,b]=[b,a];
  }
  const order=new Uint32Array(count),z=new Float32Array(count);
  for(let i=0;i<count;i++){order[i]=ids[a[i]];z[i]=depths[a[i]];}
  return {ids:order,depths:z};
}

class FTFrameSorter {
  constructor(points,camera,scale,index,timeRange,visibilityWindow=0) {
    this.points=points;this.scale=scale;this.timeRange=timeRange;
    this.window=Math.max(0,visibilityWindow);
    const n=points.length/10,statics=[],moving=[],low=[],high=[];
    for(let id=0;id<n;id++) {
      const d=id*10,alpha=points[d+8];
      if(alpha<1/255)continue;
      if(points[d+3]===0&&points[d+4]===0&&points[d+5]===0)statics.push(id);
      else {
        const gate=points[d+9],threshold=(1/255/alpha-gate)/(1-gate);
        const half=gate*alpha>=1/255?Infinity:points[d+7]*Math.sqrt(Math.max(0,-2*Math.log(threshold)));
        moving.push(id);
        low.push(points[d+6]-half-this.window-1e-6);
        high.push(points[d+6]+half+this.window+1e-6);
      }
    }
    this.staticIds=Uint32Array.from(statics);this.ids=Uint32Array.from(moving);
    this.low=Float64Array.from(low);this.high=Float64Array.from(high);
    this.origin=new Float64Array(moving.length);this.rate=new Float64Array(moving.length);
    this.workIds=new Uint32Array(moving.length);this.workZ=new Float32Array(moving.length);
    this.staticZ=new Float32Array(statics.length);this.scratch={};this.staticScratch={};
    this.stats={blocksRejected:0,pointsRejected:0,cameraBuilds:0};
    this.makeTimeBins();this.updateCamera(camera);
  }

  updateCamera(camera) {
    // Translation adds the same constant to every depth. Pan, dolly, roll,
    // resize and quality changes therefore do not rebuild depth projections.
    const back=camera.back;
    if(this.back&&back.every((v,k)=>v===this.back[k]))return;
    this.back=[...back];this.stats.cameraBuilds++;
    const p=this.points,s=this.scale;
    for(let j=0;j<this.staticIds.length;j++) {
      const d=this.staticIds[j]*10;
      this.staticZ[j]=-(back[0]*p[d]*s[0]+back[1]*p[d+1]*s[1]+back[2]*p[d+2]*s[2]);
    }
    this.fixed=sortPositiveDepths(this.staticIds,this.staticZ,this.staticIds.length,this.staticScratch);
    for(let j=0;j<this.ids.length;j++) {
      const d=this.ids[j]*10,t=p[d+6];
      let origin=0,rate=0;
      for(let k=0;k<3;k++) {
        origin-=back[k]*(p[d+k]-p[d+3+k]*t)*s[k];
        rate-=back[k]*p[d+3+k]*s[k];
      }
      this.origin[j]=origin;this.rate[j]=rate;
    }
  }

  makeTimeBins() {
    const t=this.timeRange;
    if(!t||!t.every(Number.isFinite)||!(t[1]>t[0]))return;
    const count=Math.min(256,Math.max(1,Math.ceil((t[1]-t[0])*100)));
    const factor=count/(t[1]-t[0]),counts=new Uint32Array(count),persistent=[];
    const interval=i=>[Math.max(0,Math.floor((this.low[i]-t[0])*factor)),Math.min(count-1,Math.floor((this.high[i]-t[0])*factor))];
    let total=0;
    for(let i=0;i<this.ids.length;i++) {
      const [a,b]=interval(i);if(b<a)continue;
      if(b-a+1>count/2){persistent.push(i);continue;}
      total+=b-a+1;if(total>4_000_000)return;
      for(let j=a;j<=b;j++)counts[j]++;
    }
    const offsets=new Uint32Array(count+1);
    for(let j=0;j<count;j++)offsets[j+1]=offsets[j]+counts[j];
    const cursor=offsets.slice(),ids=new Uint32Array(total);
    for(let i=0;i<this.ids.length;i++) {
      const [a,b]=interval(i);if(b<a||b-a+1>count/2)continue;
      for(let j=a;j<=b;j++)ids[cursor[j]++]=i;
    }
    this.bins={offsets,ids,factor,count,persistent:Uint32Array.from(persistent)};
  }

  sort(time,full=false) {
    const started=performance.now();let candidates=null;
    if(!full&&this.bins&&time>=this.timeRange[0]&&time<=this.timeRange[1]) {
      const b=Math.min(this.bins.count-1,Math.floor((time-this.timeRange[0])*this.bins.factor));
      candidates=this.bins.ids.subarray(this.bins.offsets[b],this.bins.offsets[b+1]);
    }
    const persistent=candidates?this.bins.persistent:null;
    const total=candidates?candidates.length+persistent.length:this.ids.length;
    let count=0;
    for(let j=0;j<total;j++) {
      const i=candidates?(j<persistent.length?persistent[j]:candidates[j-persistent.length]):j;
      if(!full&&(time<this.low[i]||time>this.high[i]))continue;
      const id=this.ids[i],d=id*10,p=this.points;
      if(!full) {
        // Keep points that can become visible before the next asynchronous
        // order arrives; the shader evaluates the exact current-time opacity.
        const dt=Math.max(0,Math.abs(time-p[d+6])-this.window),sigma=p[d+7],gate=p[d+9];
        const pulse=sigma>0?Math.exp(-.5*(dt/sigma)**2):(dt===0?1:0);
        if(p[d+8]*(gate+(1-gate)*pulse)<1/255)continue;
      }
      const z=this.origin[i]+this.rate[i]*time;
      if(!Number.isFinite(z))continue;
      this.workIds[count]=id;this.workZ[count++]=z;
    }
    const scanned=performance.now();
    const moving=sortPositiveDepths(this.workIds,this.workZ,count,this.scratch),fixed=this.fixed;
    const sorted=performance.now(),order=new Uint32Array(fixed.ids.length+count);
    let a=0,b=0,o=0;
    while(a<fixed.ids.length&&b<count)order[o++]=fixed.depths[a]>=moving.depths[b]?fixed.ids[a++]:moving.ids[b++];
    order.set(fixed.ids.subarray(a),o);o+=fixed.ids.length-a;order.set(moving.ids.subarray(b),o);
    Object.assign(this.stats,{staticCached:fixed.ids.length,dynamicCandidates:total,dynamicVisible:count,
      dynamicScanMs:scanned-started,dynamicSortMs:sorted-scanned,mergeMs:performance.now()-sorted});
    return order;
  }
}
return {sortPositiveDepths,FTFrameSorter};
})();

modules["worker"] = (() => {
const { decompressModel } = modules["decompress"];
const { parseModel, sortDepth } = modules["decoder"];
const { buildFTSpatialIndex } = modules["frustum"];
const { FTFrameSorter } = modules["frame-sort"];
let model = null;
let generation = 0;
onmessage = async ({ data: m }) => {
  try {
    if (m.type === 'load') {
      generation = m.generation;
      model = null;
      const buffer = await decompressModel(m.buffer, progress => {
        if (generation === m.generation) postMessage({type: 'decompressing', generation, ...progress});
      });
      // A newer segment/seek can supersede this load while gzip is running.
      if (generation !== m.generation) return;
      model = parseModel(buffer);
      if (model.mode === 'ftgs') {
        const { count, posOpa, velGate, quat, scaleSigma, colorCenter, shData, shSize, texHeight } = model;
        const arrays = [posOpa.buffer, velGate.buffer, quat.buffer, scaleSigma.buffer, colorCenter.buffer];
        if (shData) arrays.push(shData.buffer);
        postMessage({
          type: 'loaded',
          mode: 'ftgs',
          generation,
          count,
          posOpa,
          velGate,
          quat,
          scaleSigma,
          colorCenter,
          shData,
          shSize,
          texHeight,
        }, arrays);
        model.posOpa = model.velGate = model.quat = model.scaleSigma = model.colorCenter = model.shData = null;
      } else {
        const { count, chunks, packed, dynamic, shData, shSize } = model;
        const arrays = [chunks.buffer, packed.buffer, dynamic.buffer];
        if (shData) arrays.push(shData.buffer);
        postMessage({ type: 'loaded', mode: 'ply', generation, count, chunks, packed, dynamic, shData, shSize }, arrays);
        model.chunks = model.packed = model.dynamic = model.shData = null;
      }
    } else if (m.type === 'sort' && model && m.generation === generation) {
      const begin = performance.now();
      let stats={};
      let order;
      if(model.mode==='ftgs') {
        const key=JSON.stringify([m.scale,m.timeRange,m.visibilityWindow||0]);
        if(model.frameSortKey!==key) {
          model.frameSorter=new FTFrameSorter(model.points,m.camera,m.scale,null,m.timeRange,m.visibilityWindow||0);
          model.frameSortKey=key;
        }
        model.frameSorter.updateCamera(m.camera);
        order=model.frameSorter.sort(m.time,!!m.full);
        stats=model.frameSorter.stats;
      } else order=sortDepth(model.points,m.camera,m.time,m.scale,m.visibilityWindow||0);
      postMessage({ type: 'sorted', generation, order, camera:m.camera, stats, time: m.time, ms: performance.now() - begin, serial: m.serial }, [order.buffer]);
    }
  } catch (error) {
    postMessage({ type: 'error', generation: m.generation, message: error.message });
  }
};

return {};
})();

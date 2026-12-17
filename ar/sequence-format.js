const VALID_REST_COUNTS = [0, 9, 24, 45];
const SOG2_MAGIC = 0x32474F53;
const CHUNK4DV_MAGIC = 0x31564434; // '4DV1' little-endian
const CHUNK4DV_FLOATS = 20;
export const SH_BAND_COEFFS = [0, 3, 8, 15];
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
const I3V1_MAGIC = 0x31563349; // 'I3V1'
const I3A1_MAGIC = 0x31413349; // 'I3A1'
const FLAG_HAS_SORT_DELTAS = 1;
const FEATURE_COUNT = 50;
const SLOT_COUNT = 10;
const ANCHOR_SIZE = 59;
const I3A1_HEADER_BYTES = 32;
export const ANCHOR_WEIGHT_BYTES = 16 * 340 * 16;
const NETWORKS = [[50, 30], [50, 70], [53, 30], [53, 10]];
const NETWORK_FLOATS = NETWORKS.reduce((n, [inputs, outputs]) =>
  n + FEATURE_COUNT * (inputs + 1 + outputs) + outputs, 0);

// The probe reads only a prefix. The decoder passes the whole frame.
export function parsePlyHeader(buffer, byteLength = buffer.byteLength) {
  const bytes = new Uint8Array(buffer, 0, Math.min(buffer.byteLength, 16384));
  let scan = '';
  for (let i = 0; i < bytes.length; i++) scan += String.fromCharCode(bytes[i]);
  const end = /^end_header\r?\n/m.exec(scan);
  if (!end || !/^ply\r?\n/.test(scan) || !/^format binary_little_endian 1\.0\r?$/m.test(scan.slice(0, end.index))) {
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
  if (!stride || start + stride * count > byteLength) {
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

export function parseSogHeader(buffer, byteLength = buffer.byteLength) {
  if (!buffer || buffer.byteLength < 48) {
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
  if (expectedBytes > byteLength) {
    throw new Error(`SOG2 帧数据被截断 (${byteLength} < ${expectedBytes})`);
  }
  return { count, shNCount, shCoeffs, quatEncoding, flags, hasShN, rawShStride };
}

export function parseChunkHeader(buffer, byteLength = buffer.byteLength) {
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
  if (expectedBytes > byteLength) {
    throw new Error(`4DV1 帧数据被截断 (${byteLength} < ${expectedBytes})`);
  }
  return { count, chunkCount, flags, shCoeffs, shDim, chunksBytes, packedBytes, rawShBytes };
}

export function parseI3a1Header(buffer, byteLength = buffer.byteLength) {
  if (buffer.byteLength < I3A1_HEADER_BYTES) throw new Error('I3A1 帧数据过短');
  const view = new DataView(buffer);
  const magic = view.getUint32(0, true);
  if (magic !== I3A1_MAGIC) throw new Error('无效的 I3A1 魔数');
  const anchorCount = view.getUint32(4, true);
  const expectedSurviving = view.getUint32(8, true);
  const featCount = view.getUint32(12, true);
  const slotCount = view.getUint32(16, true);
  const flags = view.getUint32(20, true);
  const maxDelta = view.getFloat32(24, true);
  if (!anchorCount || featCount !== FEATURE_COUNT || slotCount !== SLOT_COUNT) {
    throw new Error(`不支持的 I3A1 帧参数: anchors=${anchorCount}, features=${featCount}, slots=${slotCount}`);
  }

  const posBytes = anchorCount * 12;
  const featBytes = anchorCount * 128;
  const cropBytes = anchorCount * SLOT_COUNT * 4;
  const weightsBytes = ANCHOR_WEIGHT_BYTES;
  const hasSortDeltas = Boolean((flags & FLAG_HAS_SORT_DELTAS) && maxDelta > 0);
  if (hasSortDeltas && expectedSurviving > anchorCount * SLOT_COUNT) throw new Error('I3A1 排序点数越界');
  const sortDeltaBytes = hasSortDeltas ? expectedSurviving * 4 : 0;
  const totalExpected = I3A1_HEADER_BYTES + posBytes + featBytes + cropBytes + weightsBytes + sortDeltaBytes;
  if (byteLength < totalExpected) {
    throw new Error(`I3A1 帧长度不足: ${byteLength} < ${totalExpected}`);
  }
  return { anchorCount, expectedSurviving, maxDelta, posBytes, featBytes, cropBytes, weightsBytes, hasSortDeltas };
}

export function parseI3v1Header(buffer, byteLength = buffer.byteLength) {
  if (buffer.byteLength < 16) throw new Error('i3DV 文件过短');
  const view = new DataView(buffer);
  if (view.getUint32(0, true) !== I3V1_MAGIC) throw new Error('无效的 I3V1 魔数');
  const anchorCount = view.getUint32(4, true);
  const featCount = view.getUint32(8, true);
  const slotCount = view.getUint32(12, true);
  if (!anchorCount || featCount !== FEATURE_COUNT || slotCount !== SLOT_COUNT) {
    throw new Error(`不支持的 i3DV 参数: anchors=${anchorCount}, features=${featCount}, slots=${slotCount}`);
  }
  const expected = 16 + 4 * (anchorCount * (ANCHOR_SIZE + SLOT_COUNT * 4) + NETWORK_FLOATS);
  if (byteLength < expected) throw new Error(`i3DV 文件长度不足: ${byteLength} < ${expected}`);
  return { anchorCount };
}

export function parseFrameHeader(codec, buffer, byteLength) {
  if (codec === 'ply') return parsePlyHeader(buffer, byteLength);
  if (codec === 'sog-quantized') return parseSogHeader(buffer, byteLength);
  if (codec === 'chunk-4dv') return parseChunkHeader(buffer, byteLength);
  if (codec !== 'i3dv-anchor') throw new Error('不支持的序列编码格式');
  if (buffer.byteLength < 16) throw new Error('Anchor 帧数据过短');
  return new DataView(buffer).getUint32(0, true) === I3V1_MAGIC
    ? parseI3v1Header(buffer, byteLength) : parseI3a1Header(buffer, byteLength);
}

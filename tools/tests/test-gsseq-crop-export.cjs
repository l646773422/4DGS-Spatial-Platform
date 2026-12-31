'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const { cropGsseqFile, CropError } = require('../converters/crop-gsseq.cjs');
const v4 = require('../converters/pack-gs4d-gsseq-v4.cjs');
const worker = require('../../ar/ply-sequence-worker.js');

const ROOT = path.resolve(__dirname, '../..');

function makeNodeFile(filePath) {
  const stat = fs.statSync(filePath);
  return {
    name: path.basename(filePath),
    size: stat.size,
    slice(start = 0, end = stat.size) {
      const s = Math.max(0, start), e = Math.min(stat.size, end);
      return {
        size: Math.max(0, e - s),
        async arrayBuffer() {
          const len = Math.max(0, e - s);
          const buf = Buffer.allocUnsafe(len);
          const fd = fs.openSync(filePath, 'r');
          try { fs.readSync(fd, buf, 0, len, s); } finally { fs.closeSync(fd); }
          return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
        },
      };
    },
  };
}

function packGsseqContainer({ version, codec, fps = 25, name = 'synth', frames, frameBuffers }) {
  const hdrBase = { version, codec, compression: 'none', name, fps, frameCount: frames.length, frames: [] };
  const reservedDataStart = Math.ceil((8 + frames.length * 160 + 2048) / 8) * 8;
  const reservedHeaderLen = reservedDataStart - 8;
  let cursor = reservedDataStart;
  const parts = [];
  for (let i = 0; i < frameBuffers.length; i++) {
    const buf = frameBuffers[i];
    hdrBase.frames.push({
      sourceFrame: frames[i].sourceFrame,
      offset: cursor,
      byteLength: buf.length,
      points: frames[i].points,
    });
    const next = Math.ceil((cursor + buf.length) / 8) * 8;
    parts.push(buf);
    if (next > cursor + buf.length) parts.push(Buffer.alloc(next - cursor - buf.length));
    cursor = next;
  }
  const jsonBuf = Buffer.from(JSON.stringify(hdrBase), 'utf8');
  assert.ok(jsonBuf.length <= reservedHeaderLen);
  const hdrBuf = Buffer.alloc(reservedHeaderLen, 0x20);
  jsonBuf.copy(hdrBuf, 0);
  const prefix = Buffer.alloc(8);
  prefix.write('GSEQ', 0, 'ascii');
  prefix.writeUInt32LE(reservedHeaderLen, 4);
  return Buffer.concat([prefix, hdrBuf, ...parts]);
}

function buildPlyFrame(n, { lowAlphaCount = 0, floaterCount = 0, shBands = 0, antialiased = false } = {}) {
  const shCoeffs = [0, 3, 8, 15][shBands];
  const rest = shCoeffs * 3;
  const fields = ['x', 'y', 'z', 'f_dc_0', 'f_dc_1', 'f_dc_2'];
  for (let k = 0; k < rest; k++) fields.push(`f_rest_${k}`);
  fields.push('opacity', 'scale_0', 'scale_1', 'scale_2', 'rot_0', 'rot_1', 'rot_2', 'rot_3');
  const lines = ['ply', 'format binary_little_endian 1.0'];
  if (antialiased) lines.push('comment antialiased 1');
  lines.push(`element vertex ${n}`, ...fields.map(f => `property float ${f}`), 'end_header', '');
  const hdr = Buffer.from(lines.join('\n'), 'ascii');
  const stride = fields.length * 4;
  const data = Buffer.alloc(n * stride);
  const opaIdx = 6 + rest;
  for (let i = 0; i < n; i++) {
    const base = i * stride;
    const t = i / Math.max(1, n - 1);
    const x = -0.5 + t;
    const y = ((i * 29) % 100) / 100;
    const z = ((i * 47) % 100) / 100 - 0.5;
    let opa = 3.0; // sigmoid ~= 0.953
    let logS = Math.log(0.005 + 0.015 * t);
    if (i < lowAlphaCount) {
      opa = -3.0; // sigmoid ~= 0.0474
      logS = Math.log(0.01);
    } else if (i < lowAlphaCount + floaterCount) {
      opa = -1.2; // sigmoid ~= 0.231 < 0.35
      logS = Math.log(0.22); // > 0.14 * 1.0m coreSpan
    }
    const vals = new Float32Array(fields.length);
    vals[0] = x; vals[1] = y; vals[2] = z;
    vals[3] = 0.5; vals[4] = 0.2; vals[5] = -0.3;
    for (let k = 0; k < rest; k++) vals[6 + k] = ((i + k) % 17 - 8) * 0.02;
    vals[opaIdx] = opa;
    vals[opaIdx + 1] = logS; vals[opaIdx + 2] = logS; vals[opaIdx + 3] = logS;
    vals[opaIdx + 4] = 1; vals[opaIdx + 5] = 0; vals[opaIdx + 6] = 0; vals[opaIdx + 7] = 0;
    Buffer.from(vals.buffer).copy(data, base);
  }
  return Buffer.concat([hdr, data]);
}

function buildSog2Frame({ count, lowAlphaCount = 0, shBands = 3, quatEncoding = 1, shNCount = 12, isolatedCount = 0 }) {
  const shCoeffs = [0, 3, 8, 15][shBands];
  const rawShStride = shCoeffs > 0 ? Math.ceil((shCoeffs * 3) / 4) : 0;
  const hasShN = shCoeffs > 0 && shNCount > 0;
  const totalBytes = 48 + 4096 + count * 20 + (hasShN ? shNCount * rawShStride * 4 : 0);
  const buf = Buffer.alloc(totalBytes);
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  view.setUint32(0, 0x32474F53, true);
  view.setUint32(4, count, true);
  view.setUint32(8, hasShN ? shNCount : 0, true);
  view.setUint8(12, shBands);
  view.setUint8(13, quatEncoding);
  view.setUint8(14, 2); // antialiased
  const mins = [-1.5, -1.5, -1.5];
  const maxs = [1.5, 1.5, 1.5];
  for (let k = 0; k < 3; k++) {
    view.setFloat32(16 + k * 4, mins[k], true);
    view.setFloat32(28 + k * 4, maxs[k], true);
  }
  const lut = new Float32Array(buf.buffer, buf.byteOffset + 48, 256 * 4);
  for (let i = 0; i < 256; i++) {
    lut[i * 4 + 0] = 0.004 + (i / 255) * 0.03;
    lut[i * 4 + 1] = i / 255;
    lut[i * 4 + 2] = (i - 128) / 255;
    lut[i * 4 + 3] = i / 255;
  }
  let off = 48 + 4096;
  const meansLabel = new Uint16Array(buf.buffer, buf.byteOffset + off, count * 4); off += count * 8;
  const quatMeta = new Uint8Array(buf.buffer, buf.byteOffset + off, count * 4); off += count * 4;
  const scale = new Uint8Array(buf.buffer, buf.byteOffset + off, count * 4); off += count * 4;
  const sh0 = new Uint8Array(buf.buffer, buf.byteOffset + off, count * 4); off += count * 4;

  const encAxis = (v, k) => {
    const lv = Math.sign(v) * Math.log1p(Math.abs(v));
    const t = (lv - mins[k]) / (maxs[k] - mins[k]);
    return Math.max(0, Math.min(65535, Math.round(t * 65535)));
  };
  for (let i = 0; i < count; i++) {
    const p4 = i * 4;
    const isIso = i < isolatedCount;
    const x = isIso ? 2.8 : -0.2 + ((i % 20) / 20) * 0.4;
    const y = isIso ? 2.8 : ((i * 7) % 20) / 20 * 0.4;
    const z = isIso ? 2.8 : -0.2 + (((i * 13) % 20) / 20) * 0.4;
    meansLabel[p4] = encAxis(x, 0);
    meansLabel[p4 + 1] = encAxis(y, 1);
    meansLabel[p4 + 2] = encAxis(z, 2);
    // Use only high centroid indices on kept points to exercise SHN compaction + remapping.
    const label = hasShN ? (i < lowAlphaCount ? (i % 3) : (3 + (i % Math.max(1, shNCount - 3)))) : 0;
    meansLabel[p4 + 3] = label;
    quatMeta[p4] = 128; quatMeta[p4 + 1] = 128; quatMeta[p4 + 2] = 128;
    quatMeta[p4 + 3] = quatEncoding === 1 ? 252 : 0;
    const sIdx = Math.min(255, Math.floor((i / Math.max(1, count - 1)) * 255));
    scale[p4] = sIdx; scale[p4 + 1] = sIdx; scale[p4 + 2] = sIdx; scale[p4 + 3] = 0;
    sh0[p4] = 180; sh0[p4 + 1] = 120; sh0[p4 + 2] = 80;
    sh0[p4 + 3] = i < lowAlphaCount ? 10 : 230; // 10/255 ~= 0.0392 vs 230/255 ~= 0.902
  }
  if (hasShN) {
    const shC = new Uint8Array(buf.buffer, buf.byteOffset + off, shNCount * rawShStride * 4);
    for (let c = 0; c < shNCount; c++) {
      for (let k = 0; k < shCoeffs * 3; k++) {
        shC[c * rawShStride * 4 + k] = (40 + c * 13 + k) & 255;
      }
    }
  }
  return buf;
}

function build4dv1Frame(count, { lowAlphaCount = 0, shBands = 1, antialiased = true } = {}) {
  const srcIdx = Uint32Array.from({ length: count }, (_, i) => i);
  const pos = new Float32Array(count * 3);
  const logScale = new Float32Array(count * 3);
  const quat = new Float32Array(count * 4);
  const rgb = new Float32Array(count * 3);
  const alpha = new Float32Array(count);
  const shN = shBands > 0 ? new Float32Array(count * 45) : null;
  for (let i = 0; i < count; i++) {
    const t = i / Math.max(1, count - 1);
    pos[i * 3] = -0.5 + t;
    pos[i * 3 + 1] = ((i * 19) % 100) / 100;
    pos[i * 3 + 2] = ((i * 31) % 100) / 100 - 0.5;
    const ls = Math.log(0.005 + 0.015 * t);
    logScale[i * 3] = ls; logScale[i * 3 + 1] = ls; logScale[i * 3 + 2] = ls;
    quat[i * 4] = 1;
    rgb[i * 3] = 0.8; rgb[i * 3 + 1] = 0.4; rgb[i * 3 + 2] = 0.2;
    alpha[i] = i < lowAlphaCount ? 10 / 255 : 230 / 255;
    if (shN) {
      for (let d = 0; d < 45; d++) shN[i * 45 + d] = Math.sin((i + 1) * 0.11 + d * 0.2) * 0.25;
    }
  }
  const order = v4.mortonOrder(pos, count, {});
  const buf = v4.packFrameTo4dv1({ count, srcIdx, pos, logScale, quat, rgb, alpha }, order, shN, shBands);
  if (antialiased) buf[13] |= 2;
  return buf;
}

function computeBBoxFromDecoded(codec, dec) {
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (let i = 0; i < dec.visibleCount; i++) {
    const x = dec.sortPositions[i * 3], y = dec.sortPositions[i * 3 + 1], z = dec.sortPositions[i * 3 + 2];
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (y < minY) minY = y; if (y > maxY) maxY = y;
    if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
  }
  return { minX, maxX, minY, maxY, minZ, maxZ };
}

(async () => {
  const { inspectGsseqFile } = await import(pathToFileURL(path.join(ROOT, 'ar', 'ply-sequence-source.js')).href);
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gsseq-crop-test-'));

  try {
    // -------------------------------------------------------------------------
    // 1. v1 PLY multi-frame: budget Top-K, alpha threshold, frame range, SH1+antialiased preservation
    // -------------------------------------------------------------------------
    const v1In = path.join(tmpDir, 'seq_v1.gsseq');
    const v1Frames = [
      buildPlyFrame(400, { lowAlphaCount: 100, floaterCount: 20, shBands: 1, antialiased: true }),
      buildPlyFrame(150, { lowAlphaCount: 30, floaterCount: 0, shBands: 1, antialiased: true }),
      buildPlyFrame(320, { lowAlphaCount: 80, floaterCount: 10, shBands: 1, antialiased: true }),
    ];
    fs.writeFileSync(v1In, packGsseqContainer({
      version: 1, codec: 'ply', fps: 25, name: 'v1_demo',
      frames: [
        { sourceFrame: 10, points: 400 },
        { sourceFrame: 12, points: 150 },
        { sourceFrame: 14, points: 320 },
      ],
      frameBuffers: v1Frames,
    }));

    const v1BudgetOut = path.join(tmpDir, 'seq_v1_budget.gsseq');
    const s1 = cropGsseqFile(v1In, v1BudgetOut, { mode: 'budget', maxPoints: 200 });
    assert.equal(s1.version, 1);
    assert.equal(s1.codec, 'ply');
    assert.equal(s1.frameCount, 3);
    assert.equal(s1.sourceTotalPoints, 870);
    assert.equal(s1.croppedTotalPoints, 550); // 200 + 150 (untouched!) + 200
    assert.equal(s1.sourceFirstFramePoints, 400);
    assert.equal(s1.croppedFirstFramePoints, 200);
    assert.equal(s1.prunedFrames, 2);
    assert.ok(s1.sha256 && s1.sha256.length === 64);

    // Full read-back decode via inspectGsseqFile + worker.parsePlyFrame
    const f1 = makeNodeFile(v1BudgetOut);
    const parsed1 = await inspectGsseqFile(f1);
    assert.equal(parsed1.version, 1);
    assert.equal(parsed1.codec, 'ply');
    assert.deepEqual(parsed1.frames.map(f => f.points), [200, 150, 200]);
    assert.deepEqual(parsed1.frames.map(f => f.sourceFrame), [10, 12, 14]);
    const dec1 = worker.parsePlyFrame(await f1.slice(parsed1.frames[0].offset, parsed1.frames[0].offset + parsed1.frames[0].byteLength).arrayBuffer());
    assert.equal(dec1.count, 200);
    assert.equal(dec1.visibleCount, 200);
    assert.equal(dec1.shCoeffs, 3);
    assert.equal(dec1.antialiased, true);
    const bb1 = computeBBoxFromDecoded('ply', dec1);
    assert.ok(bb1.minX >= -0.51 && bb1.maxX <= 0.51 && bb1.maxX > bb1.minX);

    // v1 Alpha mode + frameRange (frames 2..3)
    const v1AlphaOut = path.join(tmpDir, 'seq_v1_alpha.gsseq');
    const s1a = cropGsseqFile(v1In, v1AlphaOut, { mode: 'alpha', minAlpha: 0.1, startFrame: 2, endFrame: 3 });
    assert.equal(s1a.frameCount, 2);
    assert.equal(s1a.sourceFirstFramePoints, 150);
    assert.equal(s1a.croppedFirstFramePoints, 120); // 150 - 30 lowAlpha
    assert.equal(s1a.croppedTotalPoints, 120 + 240); // 320 - 80 lowAlpha
    const f1a = makeNodeFile(v1AlphaOut);
    const parsed1a = await inspectGsseqFile(f1a);
    assert.deepEqual(parsed1a.frames.map(f => f.sourceFrame), [12, 14]);
    const dec1a = worker.parsePlyFrame(await f1a.slice(parsed1a.frames[0].offset, parsed1a.frames[0].offset + parsed1a.frames[0].byteLength).arrayBuffer());
    assert.equal(dec1a.count, 120);
    for (let i = 0; i < dec1a.count; i++) {
      assert.ok(dec1a.posOpa[i * 4 + 3] >= 0.1, 'Every kept point must satisfy alpha >= 0.1');
    }

    // -------------------------------------------------------------------------
    // 2. v2 SOG2 (both quatEncoding=1 and quatEncoding=0, SH3 codebook compaction, filterIsolated)
    // -------------------------------------------------------------------------
    for (const quatEncoding of [1, 0]) {
      const v2In = path.join(tmpDir, `seq_v2_q${quatEncoding}.gsseq`);
      const sogFrames = [
        buildSog2Frame({ count: 500, lowAlphaCount: 120, shBands: 3, quatEncoding, shNCount: 12, isolatedCount: 1 }),
        buildSog2Frame({ count: 220, lowAlphaCount: 40, shBands: 3, quatEncoding, shNCount: 12, isolatedCount: 0 }),
      ];
      fs.writeFileSync(v2In, packGsseqContainer({
        version: 2, codec: 'sog-quantized', fps: 30, name: `v2_q${quatEncoding}`,
        frames: [
          { sourceFrame: 100, points: 500 },
          { sourceFrame: 102, points: 220 },
        ],
        frameBuffers: sogFrames,
      }));

      const v2Out = path.join(tmpDir, `seq_v2_q${quatEncoding}_alpha.gsseq`);
      const s2 = cropGsseqFile(v2In, v2Out, { mode: 'alpha', minAlpha: 0.1, filterIsolated: true });
      assert.equal(s2.version, 2);
      assert.equal(s2.codec, 'sog-quantized');
      assert.equal(s2.croppedFirstFramePoints, 380); // 500 - 120 (isolated point at index 0 also had lowAlpha)
      assert.equal(s2.croppedTotalPoints, 380 + 180);

      const f2 = makeNodeFile(v2Out);
      const parsed2 = await inspectGsseqFile(f2);
      assert.equal(parsed2.version, 2);
      const dec2 = worker.parseSogQuantizedFrame(
        await f2.slice(parsed2.frames[0].offset, parsed2.frames[0].offset + parsed2.frames[0].byteLength).arrayBuffer()
      );
      assert.equal(dec2.count, 380);
      assert.equal(dec2.visibleCount, 380);
      assert.equal(dec2.shCoeffs, 15);
      assert.equal(dec2.quatEncoding, quatEncoding);
      assert.equal(dec2.antialiased, true);
      // SH codebook should be compacted from 12 down to 9 (labels 0,1,2 were only on low-alpha points!)
      assert.equal(dec2.shNCount, 9);
      for (let i = 0; i < dec2.count; i++) {
        const a = dec2.lut[dec2.sh0[i * 4 + 3] * 4 + 3];
        assert.ok(a >= 0.1);
      }

      // Budget mode on v2
      const v2BudOut = path.join(tmpDir, `seq_v2_q${quatEncoding}_budget.gsseq`);
      const s2b = cropGsseqFile(v2In, v2BudOut, { mode: 'budget', maxPoints: 250 });
      assert.equal(s2b.croppedFirstFramePoints, 250);
      assert.equal(s2b.croppedTotalPoints, 250 + 220); // frame 2 (220 <= 250) untouched
      const f2b = makeNodeFile(v2BudOut);
      const parsed2b = await inspectGsseqFile(f2b);
      assert.deepEqual(parsed2b.frames.map(f => f.points), [250, 220]);
    }

    // -------------------------------------------------------------------------
    // 3. v4 4DV1 with SH0, SH1, SH3 (verifies SH1 stride-45 fix & exact round-trip)
    // -------------------------------------------------------------------------
    for (const shBands of [0, 1, 3]) {
      const v4In = path.join(tmpDir, `seq_v4_sh${shBands}.gsseq`);
      const f4Bufs = [
        build4dv1Frame(600, { lowAlphaCount: 150, shBands, antialiased: true }),
        build4dv1Frame(300, { lowAlphaCount: 50, shBands, antialiased: true }),
      ];
      fs.writeFileSync(v4In, packGsseqContainer({
        version: 4, codec: 'chunk-4dv', fps: 25, name: `v4_sh${shBands}`,
        frames: [
          { sourceFrame: 0, points: 600 },
          { sourceFrame: 1, points: 300 },
        ],
        frameBuffers: f4Bufs,
      }));
      const v4Out = path.join(tmpDir, `seq_v4_sh${shBands}_cropped.gsseq`);
      const s4 = cropGsseqFile(v4In, v4Out, { mode: 'budget', maxPoints: 350 });
      assert.equal(s4.version, 4);
      assert.equal(s4.codec, 'chunk-4dv');
      assert.equal(s4.croppedFirstFramePoints, 350);
      assert.equal(s4.croppedTotalPoints, 350 + 300);

      const f4 = makeNodeFile(v4Out);
      const parsed4 = await inspectGsseqFile(f4);
      const dec4 = worker.parseChunk4dvFrame(
        await f4.slice(parsed4.frames[0].offset, parsed4.frames[0].offset + parsed4.frames[0].byteLength).arrayBuffer()
      );
      assert.equal(dec4.count, 350);
      assert.equal(dec4.visibleCount, 350);
      assert.equal(dec4.shCoeffs, [0, 3, 8, 15][shBands]);
      assert.equal(dec4.antialiased, true);
    }

    // -------------------------------------------------------------------------
    // 3b. v4 4DV1 & v1 PLY unified 3D connected-component isolated-outlier filter
    // -------------------------------------------------------------------------
    {
      const bodyN = 1200;
      const outlierN = 18;
      const totalN = bodyN + outlierN;
      const srcIdx = Uint32Array.from({ length: totalN }, (_, i) => i);
      const pos = new Float32Array(totalN * 3);
      const logScale = new Float32Array(totalN * 3);
      const quat = new Float32Array(totalN * 4);
      const rgb = new Float32Array(totalN * 3);
      const alpha = new Float32Array(totalN);
      for (let i = 0; i < bodyN; i++) {
        const ix = i % 10, iy = Math.floor(i / 10) % 24, iz = Math.floor(i / 240);
        pos[i * 3] = -0.15 + ix * 0.03;
        pos[i * 3 + 1] = -1.6 + iy * 0.065;
        pos[i * 3 + 2] = -0.10 + iz * 0.04;
        logScale[i * 3] = logScale[i * 3 + 1] = logScale[i * 3 + 2] = Math.log(0.012);
        quat[i * 4] = 1;
        rgb[i * 3] = 0.7; rgb[i * 3 + 1] = 0.5; rgb[i * 3 + 2] = 0.4;
        alpha[i] = 0.85;
      }
      // 6 peripheral floor blobs (3 points each) ~0.75m away from the body
      const blobOffsets = [[-0.8, 0.2], [-0.7, -0.35], [0.75, 0.4], [0.65, -0.45], [0.5, 0.6], [-0.55, -0.65]];
      for (let b = 0; b < 6; b++) {
        for (let k = 0; k < 3; k++) {
          const i = bodyN + b * 3 + k;
          pos[i * 3] = blobOffsets[b][0] + k * 0.01;
          pos[i * 3 + 1] = -0.06;
          pos[i * 3 + 2] = blobOffsets[b][1] + k * 0.01;
          logScale[i * 3] = logScale[i * 3 + 1] = logScale[i * 3 + 2] = Math.log(0.025);
          quat[i * 4] = 1;
          rgb[i * 3] = 0.5; rgb[i * 3 + 1] = 0.5; rgb[i * 3 + 2] = 0.5;
          alpha[i] = 0.55; // high alpha so alpha thresholding alone would miss them
        }
      }
      const order = v4.mortonOrder(pos, totalN, {});
      const v4IsoFrame = v4.packFrameTo4dv1({ count: totalN, srcIdx, pos, logScale, quat, rgb, alpha }, order, null, 0);
      const v4IsoIn = path.join(tmpDir, 'seq_v4_iso.gsseq');
      fs.writeFileSync(v4IsoIn, packGsseqContainer({
        version: 4, codec: 'chunk-4dv', fps: 25, name: 'v4_iso',
        frames: [{ sourceFrame: 172, points: totalN }],
        frameBuffers: [v4IsoFrame],
      }));

      // Live viewer worker filterIsolated=true on v4 strips all 18 floor outliers
      const decIsoOff = worker.parseChunk4dvFrame(v4IsoFrame.buffer.slice(v4IsoFrame.byteOffset, v4IsoFrame.byteOffset + v4IsoFrame.byteLength), [0, 0, 1], false, false, false);
      const decIsoOn = worker.parseChunk4dvFrame(v4IsoFrame.buffer.slice(v4IsoFrame.byteOffset, v4IsoFrame.byteOffset + v4IsoFrame.byteLength), [0, 0, 1], false, false, true);
      assert.equal(decIsoOff.visibleCount, totalN);
      assert.equal(decIsoOn.visibleCount, bodyN, 'Live worker filterIsolated=true must strip all 6 peripheral floor blobs on v4');

      // CLI crop (budget=0 + filterIsolated=true) strips all 18 floor outliers while preserving 100% of body
      const v4IsoOut = path.join(tmpDir, 'seq_v4_iso_clean.gsseq');
      const sIso = cropGsseqFile(v4IsoIn, v4IsoOut, { mode: 'budget', maxPoints: 0, filterIsolated: true });
      assert.equal(sIso.filterIsolated, true);
      assert.equal(sIso.croppedFirstFramePoints, bodyN);

      // CLI merge (CPU) with filterIsolated=true strips outliers and merges cleanly
      const v4IsoMergeOut = path.join(tmpDir, 'seq_v4_iso_merge.gsseq');
      const sIsoM = cropGsseqFile(v4IsoIn, v4IsoMergeOut, { mode: 'merge', maxPoints: 400, filterIsolated: true });
      assert.equal(sIsoM.filterIsolated, true);
      assert.ok(sIsoM.croppedFirstFramePoints <= 400 && sIsoM.croppedFirstFramePoints > 0);
      const fIsoM = makeNodeFile(v4IsoMergeOut);
      const pIsoM = await inspectGsseqFile(fIsoM);
      const decIsoM = worker.parseChunk4dvFrame(await fIsoM.slice(pIsoM.frames[0].offset, pIsoM.frames[0].offset + pIsoM.frames[0].byteLength).arrayBuffer());
      for (let i = 0; i < decIsoM.visibleCount; i++) {
        const x = decIsoM.sortPositions[i * 3], z = decIsoM.sortPositions[i * 3 + 2];
        assert.ok(Math.hypot(x, z) < 0.35, `Peripheral outlier leaked into merged v4 output at (${x}, ${z})`);
      }
    }

    // -------------------------------------------------------------------------
    // 4. Safety guards: empty crop, source self-overwrite, target exists, overwrite=true
    // -------------------------------------------------------------------------
    const emptyOut = path.join(tmpDir, 'should_not_exist.gsseq');
    assert.throws(
      () => cropGsseqFile(v1In, emptyOut, { mode: 'alpha', minAlpha: 0.999 }),
      err => err instanceof CropError && err.code === 'EMPTY_CROP'
    );
    assert.equal(fs.existsSync(emptyOut), false, 'Empty crop must not leave output file');
    assert.equal(fs.readdirSync(tmpDir).some(n => n.endsWith('.tmp')), false, 'No temp file left behind');

    // Source self-overwrite forbidden even with overwrite: true
    assert.throws(
      () => cropGsseqFile(v1In, v1In, { mode: 'budget', maxPoints: 100, overwrite: true }),
      err => err instanceof CropError && err.code === 'SAME_PATH'
    );

    // Existing target refused by default (overwrite: false)
    assert.throws(
      () => cropGsseqFile(v1In, v1BudgetOut, { mode: 'budget', maxPoints: 180 }),
      err => err instanceof CropError && err.code === 'TARGET_EXISTS'
    );

    // Explicit overwrite: true atomically replaces existing output
    const sOverwrite = cropGsseqFile(v1In, v1BudgetOut, { mode: 'budget', maxPoints: 180, overwrite: true });
    assert.equal(sOverwrite.croppedFirstFramePoints, 180);
    assert.equal(fs.readdirSync(tmpDir).some(n => n.endsWith('.tmp')), false);

    // Unsupported v3 i3dv-anchor rejected cleanly
    const v3In = path.join(tmpDir, 'seq_v3.gsseq');
    const dummyAnchor = Buffer.alloc(64);
    dummyAnchor.write('I3A1', 0, 'ascii');
    fs.writeFileSync(v3In, packGsseqContainer({
      version: 3, codec: 'i3dv-anchor', fps: 25, name: 'v3_anchor',
      frames: [{ sourceFrame: 0, points: 100 }],
      frameBuffers: [dummyAnchor],
    }));
    assert.throws(
      () => cropGsseqFile(v3In, path.join(tmpDir, 'v3_out.gsseq'), { mode: 'budget', maxPoints: 50 }),
      err => err instanceof CropError && err.code === 'UNSUPPORTED_CODEC'
    );

    console.log('PASS: test-gsseq-crop-export.cjs (v1 PLY, v2 SOG2 q0/q1 + SH3 compaction + filterIsolated, v4 4DV1 SH0/1/3, empty/overwrite/codec guards)');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
})().catch(err => {
  console.error(err);
  process.exitCode = 1;
});

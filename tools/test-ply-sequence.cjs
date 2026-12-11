const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const worker = require('../ar/ply-sequence-worker.js');

const ROOT = path.resolve(__dirname, '..');
const SEQ_DIR = path.join(ROOT, 'dist', 'latin_250_259');
const GSSEQ_PATH = path.join(ROOT, 'dist', 'latin_250_259.gsseq');

function makeNodeFile(filePath, relPath = null) {
  const stat = fs.statSync(filePath);
  const name = path.basename(filePath);
  return {
    name,
    webkitRelativePath: relPath || name,
    size: stat.size,
    slice(start = 0, end = stat.size) {
      const clampedStart = Math.max(0, start);
      const clampedEnd = Math.min(stat.size, end);
      return {
        size: Math.max(0, clampedEnd - clampedStart),
        async arrayBuffer() {
          const len = Math.max(0, clampedEnd - clampedStart);
          const buf = Buffer.allocUnsafe(len);
          const fd = fs.openSync(filePath, 'r');
          try {
            fs.readSync(fd, buf, 0, len, clampedStart);
          } finally {
            fs.closeSync(fd);
          }
          return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
        },
      };
    },
  };
}

function buildSyntheticSh0Ply(points, includeNan = true) {
  const props = [
    'x', 'y', 'z',
    'f_dc_0', 'f_dc_1', 'f_dc_2',
    'opacity',
    'scale_0', 'scale_1', 'scale_2',
    'rot_0', 'rot_1', 'rot_2', 'rot_3',
  ];
  const totalCount = points.length + (includeNan ? 1 : 0);
  const headerLines = [
    'ply',
    'format binary_little_endian 1.0',
    `element vertex ${totalCount}`,
    ...props.map(p => `property float ${p}`),
    'end_header\n',
  ];
  const headerBuf = Buffer.from(headerLines.join('\n'), 'ascii');
  const dataBuf = Buffer.alloc(totalCount * props.length * 4);
  for (let i = 0; i < points.length; i++) {
    const [x, y, z] = points[i];
    const base = i * props.length * 4;
    dataBuf.writeFloatLE(x, base + 0);
    dataBuf.writeFloatLE(y, base + 4);
    dataBuf.writeFloatLE(z, base + 8);
    dataBuf.writeFloatLE(0.5, base + 12);
    dataBuf.writeFloatLE(-0.2, base + 16);
    dataBuf.writeFloatLE(0.1, base + 20);
    dataBuf.writeFloatLE(2.0, base + 24);
    dataBuf.writeFloatLE(-4.0, base + 28);
    dataBuf.writeFloatLE(-4.0, base + 32);
    dataBuf.writeFloatLE(-4.0, base + 36);
    dataBuf.writeFloatLE(1.0, base + 40);
    dataBuf.writeFloatLE(0.0, base + 44);
    dataBuf.writeFloatLE(0.0, base + 48);
    dataBuf.writeFloatLE(0.0, base + 52);
  }
  if (includeNan) {
    const base = points.length * props.length * 4;
    dataBuf.writeFloatLE(Number.NaN, base);
    dataBuf.writeFloatLE(1.0, base + 40);
  }
  const combined = Buffer.concat([headerBuf, dataBuf]);
  return combined.buffer.slice(combined.byteOffset, combined.byteOffset + combined.byteLength);
}

(async () => {
  const {
    extractFrameNumber,
    inspectLocalPlySequence,
    describeSequence,
  } = await import(pathToFileURL(path.join(ROOT, 'ar', 'ply-sequence-source.js')).href);

  // 1. Frame extraction & numeric ordering (skipped & unpadded frames)
  assert.equal(extractFrameNumber('latin_250_259/frame000750/point_cloud.ply'), 750);
  assert.equal(extractFrameNumber('frame000768\\point_cloud.ply'), 768);
  assert.equal(extractFrameNumber('000752.ply'), 752);
  assert.equal(extractFrameNumber('frame_98.ply') < extractFrameNumber('frame_100.ply'), true);

  // 2. Folder sequence inspection (with non-PLY files mixed in)
  const dirFiles = [];
  for (const entry of fs.readdirSync(SEQ_DIR, { withFileTypes: true })) {
    if (entry.isFile()) {
      dirFiles.push(makeNodeFile(path.join(SEQ_DIR, entry.name), `latin_250_259/${entry.name}`));
    } else if (entry.isDirectory()) {
      const subDir = path.join(SEQ_DIR, entry.name);
      for (const f of fs.readdirSync(subDir)) {
        dirFiles.push(makeNodeFile(path.join(subDir, f), `latin_250_259/${entry.name}/${f}`));
      }
    }
  }
  // Reverse file input order to prove sorting doesn't depend on OS enumeration order.
  const folderSeq = await inspectLocalPlySequence([...dirFiles].reverse(), { fps: 25 });
  assert.equal(folderSeq.kind, 'ply-files');
  assert.equal(folderSeq.name, 'latin_250_259');
  assert.equal(folderSeq.fps, 25);
  assert.equal(folderSeq.frames.length, 10);
  assert.deepEqual(
    folderSeq.frames.map(f => f.sourceFrame),
    [750, 752, 754, 756, 758, 760, 762, 764, 766, 768]
  );
  assert.equal(folderSeq.frameStep, 2);
  assert.ok(describeSequence(folderSeq).includes('750–768，步长 2'));

  // 3. Packed .gsseq container inspection (reads header only)
  const gsseqFile = makeNodeFile(GSSEQ_PATH);
  const gsseq = await inspectLocalPlySequence([gsseqFile], { fps: 30 });
  assert.equal(gsseq.kind, 'gsseq');
  assert.equal(gsseq.name, 'latin_250_259');
  assert.equal(gsseq.fps, 25);
  assert.equal(gsseq.frames.length, 10);
  assert.deepEqual(
    gsseq.frames.map(f => f.sourceFrame),
    [750, 752, 754, 756, 758, 760, 762, 764, 766, 768]
  );
  assert.equal(gsseq.frameStep, 2);

  // 4. Worker PLY decoding + Y-down calibration + radix sort on real SH3 frame 750
  const frame0Meta = gsseq.frames[0];
  const frame0Buf = await gsseqFile.slice(frame0Meta.offset, frame0Meta.offset + frame0Meta.byteLength).arrayBuffer();
  const back = [0.2, -0.1, 0.9746794];
  const decodedReal = worker.parsePlyFrame(frame0Buf, back, true);
  assert.equal(decodedReal.count, 103399);
  assert.equal(decodedReal.shCoeffs, 15);
  assert.equal(decodedReal.shStride, 12);
  assert.ok(decodedReal.visibleCount > 90000);
  assert.deepEqual(decodedReal.calibration.sourceUp, [0, -1, 0]);
  assert.deepEqual(decodedReal.calibration.sourceRight, [1, 0, 0]);
  assert.deepEqual(decodedReal.calibration.sourceFront, [0, 0, -1]);
  assert.ok(decodedReal.calibration.referenceHeight >= 1.4 && decodedReal.calibration.referenceHeight <= 1.9);
  assert.ok(Math.abs(decodedReal.calibration.pivot[1]) < 0.08);
  assert.equal(decodedReal.sampledGeometry.length, 3072 * 10);

  // Check back-to-front descending depth order (within 1/4095 bucket quantization width)
  let prevDepth = Infinity;
  for (let i = 0; i < decodedReal.order.length; i += 37) {
    const id = decodedReal.order[i];
    const p4 = id * 4;
    const d = -(back[0] * decodedReal.posOpa[p4] + back[1] * decodedReal.posOpa[p4 + 1] + back[2] * decodedReal.posOpa[p4 + 2]);
    assert.ok(d <= prevDepth + 0.002, `Expected descending depth at ${i}: ${d} > ${prevDepth}`);
    prevDepth = d;
  }

  // 5. Synthetic SH0 PLY (0 f_rest fields, unaligned header check + NaN tolerance)
  const sh0Buf = buildSyntheticSh0Ply([
    [0, 0, 1],
    [0, 1.5, -2],
    [0.2, 0.8, 0.5],
  ], true);
  const decodedSh0 = worker.parsePlyFrame(sh0Buf, [0, 0, 1], true);
  assert.equal(decodedSh0.count, 4);
  assert.equal(decodedSh0.visibleCount, 3);
  assert.equal(decodedSh0.shCoeffs, 0);
  assert.equal(decodedSh0.shStride, 1);
  assert.equal(decodedSh0.shData.length, 4);
  assert.deepEqual(decodedSh0.calibration.sourceUp, [0, 1, 0]);
  assert.deepEqual(Array.from(decodedSh0.order), [1, 2, 0]); // Z = -2 (furthest), 0.5, 1 (nearest)

  console.log('PASS: test-ply-sequence.cjs (frame extraction, folder/gsseq inspection, SH3/SH0 PLY parse, calibration, radix sort)');
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});

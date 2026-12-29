const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const worker = require('../../ar/ply-sequence-worker.js');

const ROOT = path.resolve(__dirname, '../..');
function findDistAsset(name) {
  const dirs = [process.env.GSSEQ_DIST, path.join(ROOT, 'dist')];
  try {
    const common = execFileSync('git', ['rev-parse', '--git-common-dir'], {
      cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    dirs.push(path.resolve(ROOT, common, '../dist'));
  } catch {}
  return dirs.filter(Boolean).map(dir => path.join(dir, name)).find(p => fs.existsSync(p)) || path.join(ROOT, 'dist', name);
}
const SEQ_DIR = findDistAsset('latin_250_259');
const GSSEQ_PATH = findDistAsset('latin_250_259.gsseq');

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

function buildSyntheticSog2Frame({ points, shBands = 0, quatEncoding = 0, shNCount = 0 }) {
  const shCoeffs = [0, 3, 8, 15][shBands];
  const shStride = shCoeffs > 0 ? Math.ceil((shCoeffs * 3) / 4) : 0;
  const count = points.length;
  const totalBytes = 48 + 4096 + count * 20 + shNCount * shStride * 4;
  const buf = new ArrayBuffer(totalBytes);
  const view = new DataView(buf);
  view.setUint32(0, 0x32474F53, true);
  view.setUint32(4, count, true);
  view.setUint32(8, shNCount, true);
  view.setUint8(12, shBands);
  view.setUint8(13, quatEncoding);
  view.setUint8(14, 0);
  view.setUint8(15, 0);

  const encAxis = v => Math.sign(v) * Math.log(1 + Math.abs(v));
  const mins = [-2, -2, -2];
  const maxs = [2, 2, 2];
  for (let k = 0; k < 3; k++) {
    view.setFloat32(16 + k * 4, mins[k], true);
    view.setFloat32(28 + k * 4, maxs[k], true);
  }

  const lut = new Float32Array(buf, 48, 256 * 4);
  for (let i = 0; i < 256; i++) {
    lut[i * 4 + 0] = 0.02 + (i / 255) * 0.2;
    lut[i * 4 + 1] = i / 255;
    lut[i * 4 + 2] = (i - 128) / 255;
    lut[i * 4 + 3] = i === 0 ? 0 : Math.min(1, i / 200);
  }

  let off = 48 + 4096;
  const meansLabel = new Uint16Array(buf, off, count * 4); off += count * 8;
  const quatMeta = new Uint8Array(buf, off, count * 4); off += count * 4;
  const scale = new Uint8Array(buf, off, count * 4); off += count * 4;
  const sh0 = new Uint8Array(buf, off, count * 4); off += count * 4;

  for (let i = 0; i < count; i++) {
    const [x, y, z, visible = true] = points[i];
    const p4 = i * 4;
    for (let k = 0; k < 3; k++) {
      const val = [x, y, z][k];
      const t = (encAxis(val) - mins[k]) / (maxs[k] - mins[k]);
      meansLabel[p4 + k] = Math.max(0, Math.min(65535, Math.round(t * 65535)));
    }
    meansLabel[p4 + 3] = shNCount > 0 ? (i % shNCount) : 0;
    quatMeta[p4] = 128; quatMeta[p4 + 1] = 128; quatMeta[p4 + 2] = 128;
    quatMeta[p4 + 3] = quatEncoding === 1 ? 252 : 0;
    scale[p4] = 20; scale[p4 + 1] = 20; scale[p4 + 2] = 20;
    sh0[p4] = 128; sh0[p4 + 1] = 128; sh0[p4 + 2] = 128;
    sh0[p4 + 3] = visible ? 200 : 0;
  }

  if (shCoeffs > 0 && shNCount > 0) {
    const shC = new Uint8Array(buf, off, shNCount * shStride * 4);
    shC.fill(140);
  }
  return buf;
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
  if (fs.existsSync(SEQ_DIR)) {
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
  } else {
    dirFiles.push({ name: 'meta.json', webkitRelativePath: 'latin_250_259/meta.json', size: 128 });
    for (let f = 750; f <= 768; f += 2) {
      dirFiles.push({
        name: 'point_cloud.ply',
        webkitRelativePath: `latin_250_259/frame000${f}/point_cloud.ply`,
        size: 1024,
      });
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

  // 6. Synthetic SOG2 quantized frames (v3 axis-angle & v2 smallest-three)
  for (const [quatEncoding, shBands, shNCount] of [[0, 3, 8], [1, 0, 0]]) {
    const sog2Buf = buildSyntheticSog2Frame({
      points: [
        [0, 0, 1, true],
        [0, 1.5, -2, true],
        [0.2, 0.8, 0.5, true],
        [0.1, -0.5, 0.0, false],
      ],
      shBands,
      quatEncoding,
      shNCount,
    });
    const decodedSog = worker.parseSogQuantizedFrame(sog2Buf, [0, 0, 1], true);
    assert.equal(decodedSog.quantized, true);
    assert.equal(decodedSog.count, 4);
    assert.equal(decodedSog.visibleCount, 3);
    assert.equal(decodedSog.quatEncoding, quatEncoding);
    assert.equal(decodedSog.shCoeffs, shBands === 3 ? 15 : 0);
    assert.equal(decodedSog.shStride, shBands === 3 ? 12 : 1);
    assert.equal(decodedSog.sampledGeometry.length, 4 * 10);
    assert.deepEqual(decodedSog.calibration.sourceUp, [0, 1, 0]);
    assert.deepEqual(Array.from(decodedSog.order), [1, 2, 0]);
  }

  // 7. Real 50-frame .gsseq v2 vs v1 numerical parity check
  const v2FiftyPath = path.join(ROOT, 'dist', 'Latin_SOG_690_50_v2.gsseq');
  const v1FiftyPath = path.join(ROOT, 'dist', 'Latin_SOG_690_50.gsseq');
  if (fs.existsSync(v2FiftyPath) && fs.existsSync(v1FiftyPath)) {
    const v2File = makeNodeFile(v2FiftyPath);
    const v1File = makeNodeFile(v1FiftyPath);
    const seq2 = await inspectLocalPlySequence([v2File]);
    const seq1 = await inspectLocalPlySequence([v1File]);
    assert.equal(seq2.version, 2);
    assert.equal(seq2.codec, 'sog-quantized');
    assert.equal(seq2.compression, 'none');
    assert.equal(seq2.frames.length, 50);
    assert.equal(seq2.minSourceFrame, 640);
    assert.equal(seq2.maxSourceFrame, 738);
    assert.equal(seq2.frameStep, 2);
    assert.equal(seq2.fps, 25);

    const b2 = await v2File.slice(seq2.frames[0].offset, seq2.frames[0].offset + seq2.frames[0].byteLength).arrayBuffer();
    const b1 = await v1File.slice(seq1.frames[0].offset, seq1.frames[0].offset + seq1.frames[0].byteLength).arrayBuffer();
    const d2 = worker.parseSogQuantizedFrame(b2, back, true);
    const d1 = worker.parsePlyFrame(b1, back, true);
    assert.equal(d2.count, d1.count);
    assert.equal(d2.visibleCount, d1.visibleCount);
    assert.equal(d2.shCoeffs, 15);
    assert.equal(d2.shStride, 12);

    const decAxis = (q, minVal, maxVal) => {
      const v = minVal + (q / 65535) * (maxVal - minVal);
      return v >= 0 ? Math.exp(v) - 1 : 1 - Math.exp(-v);
    };
    const stride = Math.max(1, Math.floor(d2.count / 2000));
    let maxPosDiff = 0;
    let maxOpaDiff = 0;
    let maxScaleDiff = 0;
    let maxColorDiff = 0;
    for (let i = 0; i < d2.count; i += stride) {
      const p4 = i * 4;
      for (let k = 0; k < 3; k++) {
        const px2 = decAxis(d2.meansLabel[p4 + k], d2.meansMin[k], d2.meansMax[k]);
        maxPosDiff = Math.max(maxPosDiff, Math.abs(px2 - d1.posOpa[p4 + k]));
        const sc2 = d2.lut[d2.scale[p4 + k] * 4 + 0];
        maxScaleDiff = Math.max(maxScaleDiff, Math.abs(sc2 - d1.scaleSigma[p4 + k]) / Math.max(1, Math.abs(d1.scaleSigma[p4 + k])));
        const cc2 = d2.lut[d2.sh0[p4 + k] * 4 + 1];
        maxColorDiff = Math.max(maxColorDiff, Math.abs(cc2 - d1.colorCenter[p4 + k]) / Math.max(1, Math.abs(d1.colorCenter[p4 + k])));
      }
      const a2 = d2.lut[d2.sh0[p4 + 3] * 4 + 3];
      maxOpaDiff = Math.max(maxOpaDiff, Math.abs(a2 - d1.posOpa[p4 + 3]));
    }
    assert.ok(maxPosDiff < 1e-4, `maxPosDiff=${maxPosDiff}`);
    assert.ok(maxOpaDiff < 1e-4, `maxOpaDiff=${maxOpaDiff}`);
    assert.ok(maxScaleDiff < 2e-3, `maxScaleDiff=${maxScaleDiff}`);
    assert.ok(maxColorDiff < 2e-3, `maxColorDiff=${maxColorDiff}`);
    for (let k = 0; k < 3; k++) {
      assert.ok(Math.abs(d2.calibration.pivot[k] - d1.calibration.pivot[k]) < 1e-4);
    }
    assert.ok(Math.abs(d2.calibration.referenceHeight - d1.calibration.referenceHeight) < 1e-4);
    console.log(`PASS [.gsseq v2 vs v1 parity]: pos=${maxPosDiff.toExponential(2)}, opa=${maxOpaDiff.toExponential(2)}, scale=${maxScaleDiff.toExponential(2)}, col=${maxColorDiff.toExponential(2)}`);
  }

  // 8. Spot-check 250-frame .gsseq v2 if present
  const v2TwoFiftyPath = path.join(ROOT, 'dist', 'Latin_SOG_690_250_v2.gsseq');
  if (fs.existsSync(v2TwoFiftyPath)) {
    const f250 = makeNodeFile(v2TwoFiftyPath);
    const seq250 = await inspectLocalPlySequence([f250]);
    assert.equal(seq250.version, 2);
    assert.equal(seq250.codec, 'sog-quantized');
    assert.equal(seq250.frames.length, 250);
    assert.equal(seq250.minSourceFrame, 440);
    assert.equal(seq250.maxSourceFrame, 938);
    assert.equal(seq250.frameStep, 2);
    assert.equal(seq250.fps, 25);
    for (const [idx, expCount] of [[0, 119407], [125, 98361], [249, 81996]]) {
      const m = seq250.frames[idx];
      const buf = await f250.slice(m.offset, m.offset + m.byteLength).arrayBuffer();
      const dec = worker.parseSogQuantizedFrame(buf, back, idx === 0);
      assert.equal(dec.count, expCount);
      assert.equal(dec.shCoeffs, 15);
    }
    console.log('PASS [250-frame .gsseq v2 spot check]: frames 0, 125, 249 verified');
  }

  // 9. Telekinesis continuous rotation sort scheduling, freshness switch-hold gate, and anti-deadlock
  {
    const {
      PlySequenceController,
      SWITCH_MIN_DOT,
      SWITCH_HOLD_MAX_MS,
    } = await import(pathToFileURL(path.join(ROOT, 'ar', 'ply-sequence-player.js')).href);
    const { translated } = await import(pathToFileURL(path.join(ROOT, 'ar', 'spatial', 'math.js')).href);

    const view = new Float32Array(translated(0, -1.6, 0));
    const anchor = { x: 0, y: 0, z: -2.0 };
    const seqMeta = {
      fps: 25,
      frames: Array.from({ length: 30 }, (_, index) => ({ index, sourceFrame: 440 + index * 2 })),
    };

    const makeMockController = ({ slotCount = 14, frameCount = 30 } = {}) => {
      const seq = { fps: 25, frames: seqMeta.frames.slice(0, frameCount) };
      const renderer = {
        drawnFrames: 0,
        sortHz: 30,
        gpuBytes: 0,
        activeResource: null,
        useResident(res) {
          this.activeResource = res;
        },
        uploadOrderImmediate(res, order) {
          res.active = order.length;
        },
        releaseResidents() {},
      };
      const actor = {
        config: {
          sourceRight: [1, 0, 0],
          sourceUp: [0, 1, 0],
          sourceFront: [0, 0, 1],
          pivot: [0, 0, 0],
          referenceHeight: 1.6,
        },
        renderer,
        camera: { back: [0, 0, 1], eye: [0, 1.6, 0] },
        metrics: { ready: true, loading: false },
        time: 0,
        playbackPosition: 0,
        playbackRate: 1,
        playing: true,
        last: null,
        sortHz: 30,
        runtimeError(err) {
          throw err;
        },
      };
      const ctrl = new PlySequenceController(actor, seq);
      ctrl.slots = Array.from({ length: slotCount }, (_, slotId) => ({
        slotId,
        frameIndex: slotId < frameCount ? slotId : -1,
        lastUsed: 0,
        sortedBack: [0, 0, 1],
        uploading: false,
        uploadGen: 1,
        resource: { active: 100, shCoeffs: 0, sampledGeometry: null },
      }));
      ctrl.activateSlot(ctrl.slots[0]);
      ctrl.pumpPrefetch = currentIdx => {
        ctrl.targetFrameHint = currentIdx;
      };
      ctrl.stepUploads = () => {};
      return { actor, ctrl, seq };
    };

    // Case A: Continuous 4.5 rad/s telekinesis spin over 85 XR frames at 72 Hz (~1.18 s, >300 deg)
    {
      const { actor, ctrl, seq } = makeMockController({ slotCount: 14, frameCount: 30 });
      let sortCount = 0;
      ctrl.sortSlot = slot => {
        const frameIndex = slot.frameIndex;
        sortCount++;
        return new Promise(resolve => {
          setTimeout(() => {
            resolve({ type: 'sorted', slotId: slot.slotId, frameIndex, order: new Uint32Array(100), ms: 4.5 });
          }, 4);
        });
      };
      ctrl.stepUploads = (currentIdx, dir) => {
        const N = seq.frames.length;
        for (let step = 0; step < ctrl.slots.length; step++) {
          const want = ((currentIdx + step * dir) % N + N) % N;
          if (ctrl.findSlotForFrame(want)) continue;
          const evict = ctrl.pickEvictSlot(currentIdx, dir);
          if (!evict) break;
          evict.frameIndex = want;
          evict.sortedBack = [0, 0, 1]; // Worst-case stale lookahead from yaw=0
          evict.uploadGen++;
          ctrl.pendingSortResults.delete(evict.slotId);
        }
      };

      let simNow = 1000;
      const dtMs = 1000 / 72;
      const visitedFrames = new Set();
      let minActiveDot = Infinity;

      for (let f = 0; f < 85; f++) {
        const yaw = (f * dtMs / 1000) * 4.5;
        ctrl.prepareFrame(view, anchor, 1.6, yaw, simNow, null, 'upright');
        const active = ctrl.activeSlot;
        assert.ok(active && active.frameIndex >= 0, `Frame ${f}: activeSlot must exist`);
        const activeDot = ctrl.dotBack(actor.camera.back, active.sortedBack);
        minActiveDot = Math.min(minActiveDot, activeDot);
        assert.ok(activeDot >= SWITCH_MIN_DOT, `Frame ${f}: activeSlot dot=${activeDot.toFixed(3)} dropped below ${SWITCH_MIN_DOT}`);
        visitedFrames.add(active.frameIndex);
        simNow += dtMs;
        await new Promise(resolve => setTimeout(resolve, 20));
      }
      ctrl.dispose();
      assert.ok(sortCount > 0, `Expected background sorts during spin, got ${sortCount}`);
      assert.ok(visitedFrames.size >= 20, `Expected playback >= 20 distinct frames without stalling, visited ${visitedFrames.size}`);
      console.log(`PASS [Case A telekinesis 4.5rad/s spin]: frames=${visitedFrames.size}, sorts=${sortCount}, minDot=${minActiveDot.toFixed(3)}`);
    }

    // Case B: Instant 180 deg flip holds inverted candidate slot until Priority 2 sorts it
    {
      const { actor, ctrl } = makeMockController({ slotCount: 2, frameCount: 2 });
      ctrl.slots[0].sortedBack = [0, 0, -1]; // Fresh at yaw = PI
      ctrl.slots[1].sortedBack = [0, 0, 1];  // Inverted at yaw = PI (dot = -1)
      const deferredSorts = [];
      ctrl.sortSlot = (slot, cameraBack) => new Promise(resolve => {
        deferredSorts.push({ slotId: slot.slotId, frameIndex: slot.frameIndex, cameraBack, resolve });
      });

      ctrl.prepareFrame(view, anchor, 1.6, Math.PI, 1000, null, 'upright');
      assert.equal(ctrl.activeSlot, ctrl.slots[0]);

      // Advance 45 ms (> 1 frame at 25 fps) so candidateIdx = 1
      ctrl.prepareFrame(view, anchor, 1.6, Math.PI, 1045, null, 'upright');
      assert.equal(ctrl.activeSlot, ctrl.slots[0], 'Inverted slot[1] must be held instead of flashing backwards');
      assert.equal(ctrl.pendingSwitchIdx, 1, 'Held frame index must be tracked for Priority 2 sort');
      const slot1Sort = deferredSorts.find(s => s.slotId === 1);
      assert.ok(slot1Sort, 'Priority 2 must dispatch sort for held slot[1]');

      slot1Sort.resolve({ type: 'sorted', slotId: 1, frameIndex: 1, order: new Uint32Array(100), ms: 3.0 });
      await Promise.resolve();
      await Promise.resolve();

      ctrl.prepareFrame(view, anchor, 1.6, Math.PI, 1059, null, 'upright');
      assert.equal(ctrl.activeSlot, ctrl.slots[1], 'Should switch to slot[1] once sorted');
      assert.ok(ctrl.dotBack(actor.camera.back, ctrl.activeSlot.sortedBack) >= 0.99);
      assert.equal(ctrl.pendingSwitchIdx, -1, 'Hold state must clear on activation');
      ctrl.dispose();
      console.log('PASS [Case B 180 deg flip hold gate]');
    }

    // Case C: Anti-deadlock bound releases switch hold after SWITCH_HOLD_MAX_MS even if sort never finishes
    {
      const { ctrl } = makeMockController({ slotCount: 4, frameCount: 4 });
      ctrl.slots[0].sortedBack = [0, 0, -1];
      for (let i = 1; i < 4; i++) ctrl.slots[i].sortedBack = [0, 0, 1];
      ctrl.sortSlot = () => new Promise(() => {}); // Never resolves

      ctrl.prepareFrame(view, anchor, 1.6, Math.PI, 1000, null, 'upright');
      ctrl.prepareFrame(view, anchor, 1.6, Math.PI, 1020, null, 'upright');
      ctrl.prepareFrame(view, anchor, 1.6, Math.PI, 1045, null, 'upright');
      assert.equal(ctrl.activeSlot, ctrl.slots[0], 'Hold starts at 1045ms');
      ctrl.prepareFrame(view, anchor, 1.6, Math.PI, 1070, null, 'upright');
      ctrl.prepareFrame(view, anchor, 1.6, Math.PI, 1100, null, 'upright');
      ctrl.prepareFrame(view, anchor, 1.6, Math.PI, 1135, null, 'upright');
      assert.equal(ctrl.activeSlot, ctrl.slots[0], `Still holds before ${SWITCH_HOLD_MAX_MS}ms`);
      ctrl.prepareFrame(view, anchor, 1.6, Math.PI, 1170, null, 'upright');
      assert.equal(ctrl.activeSlot, ctrl.slots[1], 'Anti-deadlock timeout must release hold cleanly');
      assert.equal(ctrl.pendingSwitchIdx, -1);
      ctrl.dispose();
      console.log('PASS [Case C anti-deadlock timeout]');
    }
  }

  console.log('PASS: test-ply-sequence.cjs (frame extraction, folder/gsseq v1+v2 inspection, SH3/SH0 PLY+SOG2 parse, calibration, radix sort, telekinesis rotation scheduling)');
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});

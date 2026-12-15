// Measure v3 source-space bounds and one foot reference frame with the real
// decoder. The performer team must provide the metric height, not an inferred
// top percentile (raised hands and hair can distort that number).
const fs = require('node:fs');
const {parseAnchorFrame} = require('../../ar/anchor-sequence-worker.js');

const [source, ...args] = process.argv.slice(2);
const options = Object.fromEntries(args.map(arg => arg.replace(/^--/, '').split('=')));
const fail = message => { throw Error(message); };
const index = Number(options['grounding-frame']), height = Number(options.height);
if (!source || !Number.isSafeInteger(index) || index < 0 || !Number.isFinite(height) || height <= 0 ||
    !['Linear', 'sRGB'].includes(options.transfer) || !Number.isFinite(+options['exposure-ev']) ||
    !Number.isFinite(+options['audio-offset']) || !options.out) {
  fail('Usage: node tools/stages/measure-actor.cjs FILE --grounding-frame=INDEX --height=M --transfer=sRGB --exposure-ev=0 --audio-offset=0 --out=SPEC.json');
}
const fd = fs.openSync(source, 'r');
function read(offset, size) {
  const data = Buffer.allocUnsafeSlow(size);
  if (fs.readSync(fd, data, 0, size, offset) !== size) fail('Truncated recording');
  return data;
}
try {
  const prefix = read(0, 8), length = prefix.readUInt32LE(4);
  if (prefix.toString('ascii', 0, 4) !== 'GSEQ' || length < 4 || length > 16 * 1048576) fail('Expected a GSEQ header');
  const header = JSON.parse(read(8, length));
  const {frames, version, codec, fps, maxSlots = 10} = header;
  if (version !== 3 || codec !== 'i3dv-anchor' || !frames[index] || !(fps > 0)) fail('Expected v3 with a valid clip frame index and FPS');
  const bounds = Array.from({length: 3}, () => [Infinity, -Infinity]);
  const bytes = fs.fstatSync(fd).size;
  let pivot, sourceRight, sourceUp, sourceFront;
  let peakAnchors = 0, peakSplats = 0, slotBytes = 0, end = length + 8;
  for (const [i, frame] of frames.entries()) {
    const {offset, byteLength} = frame;
    if (![offset, byteLength].every(Number.isSafeInteger) || offset < end || byteLength <= 32 ||
        offset + byteLength > bytes) fail('Invalid frame span at ' + i);
    end = offset + byteLength;
    const decoded = parseAnchorFrame(read(offset, byteLength).buffer, [0, 0, -1], i === index);
    if (i === index) ({pivot, sourceRight, sourceUp, sourceFront} = decoded.calibration);
    peakAnchors = Math.max(peakAnchors, decoded.anchorCount);
    peakSplats = Math.max(peakSplats, decoded.survivingSplats);
    // Allow for the same 15% row margin as AnchorSequenceController.
    const cap = rows => Math.ceil(rows * 1.15);
    slotBytes = Math.max(slotBytes, 16384*cap(decoded.posRows) + 8192*cap(decoded.featRows) +
      4096*cap(decoded.splatRows) + 16*340*16);
    for (let j = 0; j < decoded.sortPositions.length; j++) {
      const range = bounds[j%3], v = decoded.sortPositions[j];
      if (!Number.isFinite(v)) fail('Non-finite splat position at ' + i);
      range[0] = Math.min(range[0], v);
      range[1] = Math.max(range[1], v);
    }
  }
  const actorContract = {schemaVersion: 1, units: 'm', up: 'Y', transfer: options.transfer,
    exposureEV: +options['exposure-ev'], audioOffset: +options['audio-offset'], fps, loop: [0, frames.length / fps],
    version, codec, peakAnchors, peakSplats, slots: Math.min(frames.length, maxSlots), slotBytes};
  const spec = {referenceHeight: height, sourceRight, sourceUp, sourceFront, pivot, groundingTime: index / fps,
    bounds, actorContract};
  fs.writeFileSync(options.out, JSON.stringify(spec, null, 2) + '\n', {flag: 'wx'});
  console.log(JSON.stringify({sourceFrame: frames[index].sourceFrame, ...spec}, null, 2));
} finally {
  fs.closeSync(fd);
}

// Cross-check the browser reader against the offline stamper without a GPU.
const fs = require('node:fs'), assert = require('node:assert/strict'), path = require('node:path');
const {execFileSync} = require('node:child_process');
const root = path.resolve(__dirname, '../..');
const spec = require('../../docs/stage-upgrade/evidence/release/v3-example.json');
const tmpRoot = path.join(root, 'test-results');
fs.mkdirSync(tmpRoot, {recursive: true});
const folder = fs.mkdtempSync(path.join(tmpRoot, 'actor-contract-'));
const run = (...args) => JSON.parse(execFileSync(process.env.PYTHON || 'python', ['tools/stages/actor_contract.py', ...args],
  {cwd: root, encoding: 'utf8'}));

async function test() {
  const {inspectGsseqFile} = await import('../../ar/ply-sequence-source.js');
  const {validateActorConfig} = await import('../../ar/content.js');
  const contact = {time: .08, left: {position: spec.pivot, confidence: 1}};
  const specFile = path.join(folder, 'spec.json');
  const geometry = [.1, 0, .2, 0, 0, 0, 1, 0, .2, 1];
  fs.writeFileSync(specFile, JSON.stringify({...spec, footContacts: [contact], sampledGeometry: geometry}));
  const file = path.join(folder, 'stamped.gsseq');
  const source = 'dist/I3DV_Anchor_690_v3.gsseq';
  const original = run('inspect', source);
  const receipt = run('embed', source, '--spec', specFile, '--output', file);
  assert.deepEqual(receipt, run('inspect', file));
  const stamped = await fs.openAsBlob(file);
  const result = await inspectGsseqFile(stamped);
  const legacy = await inspectGsseqFile(await fs.openAsBlob(path.resolve(root, source)));
  assert.equal(legacy.actorCalibration, undefined);
  const calibration = result.actorCalibration;
  assert.deepEqual(calibration.actorContract, spec.actorContract);
  assert.deepEqual(calibration.footContacts, [contact]);
  assert.deepEqual(calibration.sampledGeometry, geometry);
  assert.equal(calibration.groundingTime, .08);
  assert.equal(calibration.referenceHeight, 1.73);
  for (const [i, frame] of result.frames.entries()) {
    const data = async f => new Uint8Array(await f.file.slice(f.offset, f.offset+f.byteLength).arrayBuffer());
    assert.deepEqual(await data(frame), await data(legacy.frames[i]));
  }
  for (const patch of [{groundingTime: -1}, {sourceFront: spec.sourceRight}, {bounds: []},
    {footContacts: [contact, contact]}, {sampledGeometry: geometry.slice(1)},
    {actorContract: {...spec.actorContract, units: 'cm'}}]) {
    assert.throws(() => validateActorConfig({...calibration, ...patch}));
  }
  // Equal-length corruptions preserve offsets and test the browser's
  // metadata checks independently of the offline file digest.
  const headerEnd = result.frames[0].offset;
  const raw = Buffer.from(await stamped.slice(8,headerEnd).arrayBuffer()).toString();
  for (const [before, after] of [['"peakSplats":374106','"peakSplats":374105'], ['"groundingTime":0.08','"groundingTime":0.48']]) {
    assert.ok(raw.includes(before));
    const mutated = new Blob([stamped.slice(0,8),raw.replace(before,after),stamped.slice(headerEnd)]);
    await assert.rejects(inspectGsseqFile(mutated), /标定/);
  }
  console.log(JSON.stringify({result: 'PASS', original, receipt, identicalFrames: result.frames.length}, null, 2));
}
test().catch(error => {console.error(error); process.exitCode=1;}).finally(() => {
  // Only the freshly created test fixture directory may be removed.
  if (path.dirname(folder) === tmpRoot && path.basename(folder).startsWith('actor-contract-')) {
    fs.rmSync(folder, {recursive:true,force:true,maxRetries:3});
  }
});

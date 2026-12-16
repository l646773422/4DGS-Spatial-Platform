const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { inspectSession } = require('../bench/bench-xr.cjs');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xr-clear-'));
const save = (name,data) => fs.writeFileSync(path.join(dir,name), JSON.stringify(data));
try {
  fs.mkdirSync(path.join(dir,'runs'));
  function sample(quality, renderScale, actorScale) {
    const meta = { kind:'webxr', tag:'fixture', device:'pico', userAgent:'PicoBrowser/5.0',
      startedAt:'2026-12-16T00:00:00Z', quality, layer:{renderScale} };
    save('session.json',meta);
    const name = 'runs/frames-0001.json';
    save('summary.json',{ ...meta, runId:path.basename(dir), files:[name], frames:2,
      playback:{intervals:1}, turning:{intervals:0} });
    save(name, { columns:['frame','visibility','tracking','phase','actors','views','actorScale'],
      rows:[[1,'visible',true,'visible',1,2,1],[2,'visible',true,'visible',1,2,actorScale]] });
    assert.deepEqual(inspectSession(dir).issues, [], 'Diagnostics support every profile');
    const result = inspectSession(dir,false,true);
    assert.equal(result.quality,quality);
    assert.equal(result.renderScale,renderScale);
    return result.issues;
  }
  assert.deepEqual(sample('1',1,1),[]);
  assert.deepEqual(inspectSession(dir,true,true).issues,['no-turns']);
  assert.deepEqual(sample('native',1,1),['not-clear']);
  assert.deepEqual(sample('balanced',.625,.8),['not-clear','layer-scale','actor-scale']);
  assert.deepEqual(sample('1',.75,1),['layer-scale']);
  assert.deepEqual(sample('1',1,.8),['actor-scale']);
  assert.deepEqual(sample('1',1,null),['actor-scale']);
  console.log('PASS XR quality, layer scale, actor scale and independent turn checks');
} finally {
  fs.rmSync(dir,{ recursive:true,force:true });
}

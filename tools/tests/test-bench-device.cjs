// Negative controls for the on-device gate. All synthetic archives stay in an
// isolated temporary directory, never mixed with measurements on the server.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { encodePng } = require('../build/png-codec.cjs');
const { analyze, batchProblems } = require('../bench/bench-device.cjs');

async function test() {
  const experiments = pathToFileURL(path.resolve(__dirname, '../../ar/bench/experiments.js'));
  const { trials } = await import(experiments.href);
  const all = trials({ feature: 'all', batch:'coverage' });
  const groups = new Map(all.map(t=>[t.trial.feature,[t]]));
  assert.deepEqual(batchProblems(groups),[]);
  groups.delete('shHalfFtc');
  assert.deepEqual(batchProblems(groups),['incomplete-plan']);
  for (let i = 0; i < all.length; i += 2) {
    const a = all[i], b = all[i+1];
    const changes = Object.keys(a.features).filter(key=>a.features[key] !== b.features[key]);
    assert.deepEqual(changes,[a.trial.feature === 'shHalfFtc' ? 'shHalf' : a.trial.feature]);
    assert.deepEqual([a.features[changes[0]],b.features[changes[0]]],[false,true]);
  }
  assert.deepEqual(all.filter(t=>t.features.shHalf===false).map(t=>t.pipelines[0]), ['static','ftc']);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'bench-test-'));
  try {
    const plans = trials({ feature: 'reuse', batch: 'synthetic', pairs: 5 });
    assert.equal(plans.map(x=>x.trial.side).join(''), 'ABBAABBAAB');
    assert.deepEqual(plans[0].scenarioFilter, ['canary-anchor','core-stereo']);
    const runs = plans.map(({ trial, features }, i) => {
      const runId = 'fixture-' + i;
      const d = path.join(dir,runId);
      fs.mkdirSync(path.join(d,'runs'),{recursive:true});
      fs.mkdirSync(path.join(d,'golden'),{recursive:true});
      fs.writeFileSync(path.join(d,'golden/test.png'), encodePng(Buffer.alloc(4*4*4,255),4,4));
      const workloadGuard = { framesMeasured: 120, drawnFrames: 120, meanSubmittedPoints: 10000 };
      const key = { pipeline: 'static', scenarioId: 'core-stereo' };
      const warmup = {converged:true,warmupMs:2001,warmupFrames:130};
      const canary = scenarioId => ({ ...key, scenarioId, warmup, mode:'B', wallDurationSec:.5,
        workloadGuard:{...workloadGuard, framesMeasured:45, drawnFrames:45},
        metrics:{cpuFrameMs:{p50:1}}, checkpoints:[] });
      const report = {
        runId, trial, features, device:'pico', createdAt: new Date(1000*i).toISOString(),
        environment: { userAgent:'PicoBrowser/test', gpu:{ renderer:'test', hardwareConfirmed:true }, visibilityState:'visible' },
        options:{ durationScale:1 }, coldStarts:[{assetId:'fixture',etag:'same'}], glErrors:[],
        results:[canary('canary-start'), { ...key, workloadGuard, warmup, mode:'A',wallDurationSec:5,
          metrics:{cpuFrameMs:{p50:features.reuse?2:4},frameIntervalMs:{p95:14},reuseSortRightEyeRate:features.reuse?1:0},
          checkpoints:[{id:'test',settled:true,pngPath:'golden/test.png',stats:{nonTransparentPixels:16}}] },canary('canary-end')],
      };
      const streams = report.results.map(({pipeline,scenarioId,workloadGuard,wallDurationSec}) => {
        const length = workloadGuard.framesMeasured;
        return {pipeline,scenarioId,streams:{frameSamples:Array.from({length},(_,i)=>({tMs:i*wallDurationSec*1000/length})),pipelineEvents:[]}};
      });
      fs.writeFileSync(path.join(d,'summary.json'),JSON.stringify(report));
      fs.writeFileSync(path.join(d,'runs/run-1.json'),JSON.stringify({runId,createdAt:report.createdAt,streams}));
      return report;
    });
    const verdict = list => analyze('reuse',list,dir).verdict;
    assert.equal(verdict(runs),'DEVICE_WIN');
    const drift = structuredClone(runs);
    drift[0].results.at(-1).metrics.cpuFrameMs.p50 = 1.3;
    assert.equal(verdict(drift),'UNVERIFIED');
    assert.equal(verdict(runs.map(r=>({...r, results:r.results.slice(1,2)}))),'UNVERIFIED');
    assert.equal(verdict(runs.slice(1)),'INVALID');
    assert.equal(verdict(runs.slice(0,2).map(r=>({...r,trial:{...r.trial,pairs:1}}))),'SCREEN_ONLY');
    for (const change of [
      r=>r.device='desktop', r=>r.environment.gpu.isSoftware=true, r=>r.glErrors.push(1280),
      r=>r.trial.pageId='another', r=>r.features.poseBuffers=false, r=>r.coldStarts[0].etag='different',
      r=>r.results[1].checkpoints=[], r=>r.results[0].skipped='missing',
      r=>r.results[1].wallDurationSec=8.2,
      r=>r.results[0].interrupted=true, r=>r.results[1].metrics.reuseSortRightEyeRate=1,
      r=>r.results[0].workloadGuard.meanSubmittedPoints=0,
      r=>r.createdAt=runs[9].createdAt, r=>r.options.injectFault='low-sort-hz',
    ]) {
      const broken=structuredClone(runs);
      change(broken[0]);
      assert.equal(verdict(broken),'INVALID',String(change));
    }
    console.log('PASS device gate, five alternating pairs, short run, and invalid controls');
  } finally {
    fs.rmSync(dir,{recursive:true,force:true});
  }
}
test().catch(error=>{console.error(error);process.exitCode=1});

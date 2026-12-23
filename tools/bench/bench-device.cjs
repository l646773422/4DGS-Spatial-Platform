#!/usr/bin/env node
// Analyze one batch of on-device browser trials. No remote access or changes to archives.
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { isDeepStrictEqual: same } = require('node:util');
const { compareBenchArchives, bootstrapDiffCI } = require('./bench-compare.cjs');
const root = path.resolve(__dirname, '../../test-results/bench');
const read = f => JSON.parse(fs.readFileSync(f, 'utf8'));
const metrics = {
  radix: 'sortWorkerMs', visibility: 'sortWorkerMs', scatter: 'sortWorkerMs',
  plyFast: 'parseMs', shHalf: 'allocatedBytes', shHalfFtc: 'allocatedBytes', plyHalf: 'allocatedBytes',
  mip: 'frameIntervalMs', floatAccum: 'frameIntervalMs', appearance: 'frameIntervalMs',
  handCache: 'cpuFrameMs', reuse: 'cpuFrameMs', poseUpload: 'cpuFrameMs', poseBuffers: 'cpuFrameMs',
  nearClamp: 'frameIntervalMs', pruneFloaters: 'sortWorkerMs',
};

// A requested mode is not proof of an actual A/B. Drivers may fall back
// to direct rendering, and a PLY header can disable the typed-array path.
function activePath(run, result) {
  const { feature, side } = run.trial;
  const on = side === 'B';
  switch (feature) {
    case 'reuse': return result.metrics?.reuseSortRightEyeRate === (on ? 1 : 0);
    case 'mip': case 'floatAccum': case 'shHalf': return result.effective?.[feature] === on;
    case 'plyHalf': return result.memoryLedger?.poolTopology?.halfFloat === on;
    case 'shHalfFtc': return result.pipeline === 'ftc' && run.coldStarts[0]?.shHalf === on;
    case 'plyFast': return run.coldStarts[0]?.plyReader === (on ? 'Float32Array' : 'DataView');
    case 'appearance': return result.effective?.appearanceUpdates > 0;
    case 'handCache': return result.withHand === true;
    default: return Object.hasOwn(metrics,feature);
  }
}

function loadBatch(batch) {
  const groups = new Map();
  for (const dir of fs.readdirSync(root, { withFileTypes: true })) {
    if (!dir.isDirectory()) continue;
    const file = path.join(root, dir.name, 'summary.json');
    if (!fs.existsSync(file)) continue;
    const report = read(file);
    if (report.kind !== 'kernel' || report.trial?.batch !== batch) continue;
    if (report.runId !== dir.name) throw Error('Mismatched archive ' + dir.name);
    const key = report.trial.feature;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(report);
  }
  if (!groups.size) throw Error('No completed trials in ' + batch);
  return groups;
}

function problems(run, first, root) {
  const issues = [];
  const e = run.environment, f = first.environment;
  if (run.device !== 'pico' || !/PicoBrowser/i.test(e.userAgent) ||
      !e.gpu.hardwareConfirmed || e.gpu.isSoftware || e.gpu.renderer !== f.gpu.renderer ||
      e.userAgent !== f.userAgent || e.visibilityState !== 'visible') issues.push('device');
  if (!same(run.options, first.options) || run.options.injectFault ||
      !same(run.coldStarts.map(s => [s.assetId, s.etag, s.selectedFrames]),
        first.coldStarts.map(s => [s.assetId, s.etag, s.selectedFrames]))) issues.push('workload');
  const { side, feature, pairs } = run.trial;
  if (run.trial.pageId !== first.trial.pageId || (pairs === 5 && !run.trial.pageId)) issues.push('mixed-session');
  if (run.trial.feature !== first.trial.feature || run.trial.batch !== first.trial.batch ||
      !Number.isInteger(run.trial.pair) || !Number.isFinite(Date.parse(run.createdAt))) issues.push('trial');
  if (!['A', 'B'].includes(side) || pairs !== first.trial.pairs ||
      !same(run.features, { ...first.features, [feature === 'shHalfFtc' ? 'shHalf' : feature]: side === 'B' })) issues.push('switches');
  if (run.glErrors.length || !run.results.length || run.results.some(r =>
    r.skipped || r.interrupted || !r.warmup?.converged || !r.workloadGuard?.framesMeasured ||
    !(r.workloadGuard.meanSubmittedPoints > 0) ||
    r.workloadGuard.drawnFrames !== r.workloadGuard.framesMeasured ||
    (!r.scenarioId.startsWith('canary-') && !r.checkpoints?.length) || r.checkpoints?.some(c => !c.settled || !c.pngPath ||
      !/^golden\/[\w.-]+\.png$/.test(c.pngPath) || !fs.existsSync(path.join(root,run.runId,c.pngPath)) ||
      c.hardFailures?.length || !c.stats?.nonTransparentPixels))) issues.push('draw/checkpoint');
  const raw = path.join(root, run.runId, 'runs/run-1.json');
  if (!fs.existsSync(raw)) issues.push('missing-stream');
  else {
    const { runId, createdAt, streams } = read(raw);
    if (runId !== run.runId || createdAt !== run.createdAt) issues.push('stream-identity');
    if (!run.results.every(r => streams.some(s => s.scenarioId === r.scenarioId && s.pipeline === r.pipeline &&
      s.streams.frameSamples.length === r.workloadGuard?.framesMeasured &&
      !s.streams.pipelineEvents.some(e => e.kind === 'visibility-warning')))) issues.push('stream/visibility');
    // A headset can go to sleep between the last recorded rAF and the
    // loop's deadline check. That final stall is absent from the histogram.
    for (const r of run.results) {
      const frames = streams.find(s => s.scenarioId === r.scenarioId && s.pipeline === r.pipeline)?.streams.frameSamples;
      if (!frames?.length) { issues.push('empty-sample'); continue; }
      const shortHand = r.withHand && !run.options.scenarioFilter?.includes('canary-anchor');
      const expected = r.mode === 'A' ? (shortHand ? 2500 : 5000) * run.options.durationScale : r.wallDurationSec * 1000;
      const wall = r.wallDurationSec * 1000;
      const last = frames.at(-1).tMs;
      if (![wall,expected,last,frames[0].tMs].every(Number.isFinite) ||
          last < expected * .9 || wall > expected * 1.1 || wall - last > 250 ||
          frames[0].tMs > 250 || frames.some(f => f.frameIntervalMs > 250)) issues.push('interrupted-sample');
    }
  }
  return issues;
}

function driftCheck(run) {
  const start = run.results[0], end = run.results.at(-1);
  if (start?.scenarioId !== 'canary-start' || end?.scenarioId !== 'canary-end')
    return { run:run.runId, error:'missing-canary' };
  if ([start,end].some(c => c.workloadGuard?.framesMeasured !== 45) ||
      run.results.some(r => !(r.warmup?.warmupMs >= 2000 && r.warmup?.warmupFrames >= 30)))
    return { run:run.runId, error:'short-warmup-or-canary' };
  const key = run.environment.gpu.timerQuerySupported ? 'gpuRenderPassMs' : 'cpuFrameMs';
  const [a,b] = [start,end].map(r => r.metrics?.[key]?.p50);
  if (!(a > 0 && b > 0)) return {run:run.runId, error:'missing-canary-timing'};
  const drift = (b - a) / a * 100;
  return { run:run.runId, key, startMs:a, endMs:b, pct:+drift.toFixed(2),
    error:Math.abs(drift) > 12 ? 'canary-drift' : null };
}

function analyze(feature, runs, archiveRoot = root) {
  const first = runs[0], metric = metrics[feature] || 'cpuFrameMs';
  const scenario = feature === 'handCache' ? 'core-stereo-with-hand' :
    feature === 'plyFast' ? 'micro-render-pass' : 'core-stereo';
  const get = r => r.results.find(x => x.scenarioId === scenario);
  const issues = new Set(), alerts = new Set(), quality = [], pairs = [];
  for (const run of runs) for (const err of problems(run, first, archiveRoot)) issues.add(err);
  const count = first.trial.pairs;
  const canaries = count === 5 ? runs.map(driftCheck) : [];
  const pending = [...new Set(canaries.map(c => c.error).filter(Boolean))];
  if (count === 5 && !first.coldStarts[0]?.etag) issues.add('missing-asset-id');
  if (![1,5].includes(count) || runs.length !== count*2) issues.add('incomplete-batch');
  // createdAt is recorded on the headset. Directory timestamps are only precise to a second.
  const ordered = runs.slice().sort((a,b) => a.createdAt.localeCompare(b.createdAt));
  for (let i = 1; i <= Math.min(count, 5); i++) {
    const [a,b] = ['A','B'].map(side => runs.find(r => r.trial.side === side && r.trial.pair === i));
    if (!a || !b || !get(a) || !get(b)) { issues.add('missing-pair'); continue; }
    if (![a,b].every(run => activePath(run,get(run)))) issues.add('inactive-path');
    if (feature === 'appearance' && get(a).effective?.appearanceUpdates <= get(b).effective?.appearanceUpdates)
      issues.add('no-appearance-throttling');
    if (ordered[(i-1)*2] !== (i%2 ? a : b) || ordered[i*2-1] !== (i%2 ? b : a)) issues.add('order');
    const values = [a,b].map(run => {
      const r = get(run);
      return {
        run: run.runId, cpuFrameMs: r.metrics?.cpuFrameMs?.p50, frameIntervalMs: r.metrics?.frameIntervalMs?.p50,
        p95Ms: r.metrics?.frameIntervalMs?.p95, sortWorkerMs: r.metrics?.sortWorkerMs?.p50,
        allocatedBytes: r.memoryLedger?.totalAllocatedBytes, parseMs: run.coldStarts[0]?.parseMs,
        rightEyeReuse: r.metrics?.reuseSortRightEyeRate, measured: r.workloadGuard?.framesMeasured,
        points: r.workloadGuard?.meanSubmittedPoints, effective: r.effective,
      };
    });
    pairs.push(values);
    if (values.some(s => !Number.isFinite(s[metric]))) issues.add('missing-metric');
    if (issues.size) continue;
    const cmp = compareBenchArchives(path.join(archiveRoot,a.runId), path.join(archiveRoot,b.runId));
    for (const failure of [...cmp.envIssues, ...cmp.overallHardFailures, ...cmp.overallWorkloadFailures]) issues.add(failure);
    for (const alert of cmp.overallQualityAlerts) alerts.add(alert);
    const images = cmp.scenarios.flatMap(s => s.visualComparisons);
    if (!same(a.results.map(r=>r.scenarioId), b.results.map(r=>r.scenarioId)) ||
        images.length !== a.results.flatMap(r=>r.checkpoints).length ||
        images.length !== b.results.flatMap(r=>r.checkpoints).length) issues.add('missing-comparison');
    quality.push(...images.map(c => ({ exact: c.exact, fgPsnrDb: c.fgPsnrDb, fgMae: c.fgMae, maskMismatchRatio: c.maskMismatchRatio })));
  }
  const series = key => pairs.length && pairs.every(p => p.every(v => Number.isFinite(v[key])))
    ? bootstrapDiffCI(pairs.map(p=>p[0][key]), pairs.map(p=>p[1][key]), { paired:true }) : null;
  const stats = series(metric);
  const significant = (s,key) => s && !s.ciCrossesZero && Math.abs(s.pctDelta) >= 3 &&
    (!key.endsWith('Ms') || Math.abs(s.absDelta) >= .1) &&
    Math.sign(s.absDelta) === Math.sign(s.absCI95[0]);
  const regressions = ['p95Ms','cpuFrameMs','sortWorkerMs','allocatedBytes'].filter(k => {
    const s = series(k);
    return s?.absDelta > 0 && significant(s,k);
  });
  let verdict = 'INCONCLUSIVE';
  if (issues.size) verdict = 'INVALID';
  else if (alerts.size) verdict = 'QUALITY_REVIEW';
  else if (pairs.length < 5 || first.options.durationScale !== 1) verdict = 'SCREEN_ONLY';
  else if (regressions.length || (significant(stats,metric) && stats.absDelta > 0)) verdict = 'REGRESS';
  else if (pending.length) verdict = 'UNVERIFIED';
  else if (significant(stats,metric)) verdict = 'DEVICE_WIN';
  return { feature, scenario, metric, verdict, stats, issues: [...issues], qualityAlerts: [...alerts],
    regressions, pending, canaries, quality, pairs };
}

// Stopping "all" immediately after a complete feature must not turn a
// partial batch into a successful gate. Older single-feature archives
// are still useful when there is no explicit plan.
function batchProblems(groups) {
  const runs = [...groups.values()].flat();
  const plan = runs[0].trial.plan;
  if (!plan) return [];
  if (runs.some(r => !same(r.trial.plan,plan) || r.trial.pageId !== runs[0].trial.pageId))
    return ['mixed-plan'];
  return same([...groups.keys()].sort(),[...plan].sort()) ? [] : ['incomplete-plan'];
}

function main() {
  const batch = process.argv[2];
  if (!/^[\w-]{1,64}$/.test(batch || '')) throw Error('Usage: node tools/bench/bench-device.cjs BATCH [--require-win]');
  const groups = loadBatch(batch);
  const issues = batchProblems(groups);
  const results = [...groups].map(([key,runs]) => analyze(key,runs));
  const out = path.join(root, 'device-' + batch);
  fs.mkdirSync(out,{recursive:true});
  fs.writeFileSync(path.join(out,'compare-summary.json'), JSON.stringify({batch, issues, results}, null, 2));
  if (issues.length) console.error('Batch:',issues.join(', '));
  console.table(results.map(({feature, metric, verdict, stats, issues, regressions, pending}) => ({
    feature, metric, off:stats?.baseMedian, on:stats?.candMedian, pct:stats?.pctDelta, verdict,
    issues:[...issues,...regressions,...pending].join(', ')
  })));
  if (process.argv.includes('--require-win') && (issues.length || results.some(r=>r.verdict !== 'DEVICE_WIN'))) process.exitCode = 1;
}
if (require.main === module) main();
module.exports = { analyze, loadBatch, batchProblems };

#!/usr/bin/env node
// Read-only review of real sessions, including unfinished uploads. Report
// callback timing separately from headset refresh and compositor delivery.
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '../../test-results/bench');
const read = p => JSON.parse(fs.readFileSync(p, 'utf8'));

function inspectSession(dir, requireTurns = false, requireClear = false) {
  const runId = path.basename(dir);
  const meta = read(path.join(dir, 'session.json'));
  const summary = path.join(dir, 'summary.json');
  const info = { runId, tag: meta.tag, device: meta.device, mode: meta.sessionMode, fixture: meta.fixture,
    build: meta.build, quality: meta.quality, renderScale: meta.layer?.renderScale,
    foveation: meta.layer?.fixedFoveation?.actual ?? null,
    modelQuality: meta.modelQuality, features: meta.features };
  if (!fs.existsSync(summary)) return { ...info, issues: ['incomplete-upload'] };
  const s = read(summary);
  const issues = new Set(), scales = new Set(), paths = new Set(), content = new Set();
  if (s.kind !== 'webxr' || s.runId !== runId || s.startedAt !== meta.startedAt || s.tag !== meta.tag)
    issues.add('identity');
  if (s.device !== 'pico' || !/PicoBrowser/i.test(s.userAgent)) issues.add('not-pico');
  if (s.errors || s.invalidTimestamps || s.incompleteStereo) issues.add('xr-errors');
  if (!s.playback?.intervals) issues.add('no-playback');
  if (requireTurns && !s.turning?.intervals) issues.add('no-turns');
  let count = 0, lastFrame = 0, showing = 0;
  for (const [i, name] of s.files.entries()) {
    if (name !== 'runs/frames-' + String(i+1).padStart(4,'0') + '.json' || !fs.existsSync(path.join(dir,name))) {
      issues.add('missing-chunk');
      continue;
    }
    const { columns, rows } = read(path.join(dir,name));
    const col = Object.fromEntries(columns.map((k,j) => [k,j]));
    for (const r of rows) {
      count++;
      if (r.length !== columns.length || !(r[col.frame] > lastFrame)) issues.add('malformed-stream');
      lastFrame = r[col.frame];
      if (r[col.visibility] !== 'visible' || !r[col.tracking] || r[col.phase] !== 'visible' || !r[col.actors]) continue;
      showing++;
      if (r[col.views] !== 2) issues.add('missing-eye');
      if (r[col.intervalMs] > 250) issues.add('long-stall');
      scales.add(r[col.actorScale]);
      paths.add(r[col.float] === true ? 'float' : r[col.float] === false ? 'direct' : 'unknown');
      content.add(r[col.contentId]);
    }
  }
  if (!count || count !== s.frames || showing < s.playback?.intervals) issues.add('frame-count');
  if (requireClear) {
    if (info.quality !== '1' || s.quality !== '1') issues.add('not-clear');
    if (info.renderScale !== 1 || s.layer?.renderScale !== 1) issues.add('layer-scale');
    if (scales.size !== 1 || !scales.has(1)) issues.add('actor-scale');
  }
  if (s.fixture && (content.size !== 1 || !content.has('id01'))) issues.add('fixture');
  return { ...info, frames:count, playback:s.playback, turning:s.turning, refreshHz:s.refreshHz,
    paths:[...paths], scales:[...scales], content:[...content], framebuffer:s.framebuffer, issues:[...issues] };
}

function main() {
  const prefix = process.argv[2];
  if (!prefix || prefix.startsWith('--')) throw Error('Usage: node tools/bench/bench-xr.cjs TAG_PREFIX [--json] [--require-turns] [--require-clear]');
  const requireTurns = process.argv.includes('--require-turns');
  const requireClear = process.argv.includes('--require-clear');
  const rows = [];
  for (const d of fs.readdirSync(root, {withFileTypes:true})) {
    if (!d.isDirectory()) continue;
    const dir = path.join(root,d.name), session = path.join(dir,'session.json');
    if (!fs.existsSync(session)) continue;
    const meta = read(session);
    if (meta.kind === 'webxr' && typeof meta.tag === 'string' && meta.tag.startsWith(prefix))
      rows.push(inspectSession(dir,requireTurns,requireClear));
  }
  if (!rows.length) throw Error('No XR sessions for ' + prefix);
  if (process.argv.includes('--json')) console.log(JSON.stringify(rows,null,2));
  else console.table(rows.map(r => ({ tag:r.tag, fixture:r.fixture, quality:r.quality, renderScale:r.renderScale, foveation:r.foveation, Hz:r.refreshHz,
    path:r.paths?.join('/'), scale:r.scales?.join('/'), callbackHz:r.playback?.meanHz,
    p95Ms:r.playback?.p95Ms, over20ms:r.playback?.over20Ms, turns:r.turning?.intervals,
    turnP95Ms:r.turning?.p95Ms, issues:r.issues.join(', ') })));
  if (rows.some(r => r.issues.length)) process.exitCode = 1;
}
if (require.main === module) main();
module.exports = { inspectSession };

#!/usr/bin/env node
// Quality-Perf Regression Gate & Pareto Matrix reporter.
// Summarizes one or more compare-summary.json artifacts into a strict Quality-Perf
// table (GPU/CPU/Sort deltas alongside worst fgPSNR, fgSSIM, tile MAE, mask diff,
// and pruned point %) and exits non-zero if any gate fails.
'use strict';

const fs = require('node:fs');
const path = require('node:path');

function loadCompare(target) {
  const full = path.resolve(target);
  const file = fs.statSync(full).isDirectory() ? path.join(full, 'compare-summary.json') : full;
  return { file, data: JSON.parse(fs.readFileSync(file, 'utf8')) };
}

function summarizeCompare(label, cmp) {
  const rows = [];
  for (const s of cmp.scenarios || []) {
    let worstPsnr = Infinity;
    let worstSsim = 1;
    let worstTileMae = 0;
    let maxMaskDiff = 0;
    let anyExact = true;
    for (const v of s.visualComparisons || []) {
      if (!v.exact) anyExact = false;
      if (v.fgPsnrDb != null && v.fgPsnrDb < worstPsnr) worstPsnr = v.fgPsnrDb;
      if (Number.isFinite(v.fgSsim) && v.fgSsim < worstSsim) worstSsim = v.fgSsim;
      if (Number.isFinite(v.worstTileMae) && v.worstTileMae > worstTileMae) worstTileMae = v.worstTileMae;
      if (Number.isFinite(v.maskMismatchRatio) && v.maskMismatchRatio > maxMaskDiff) maxMaskDiff = v.maskMismatchRatio;
    }
    rows.push({
      label,
      pipeline: s.pipeline,
      scenarioId: s.scenarioId,
      verdict: s.verdict,
      gpuDeltaPct: s.metricStats?.gpuRenderPassMs?.pctDelta ?? null,
      gpuBaseMs: s.metricStats?.gpuRenderPassMs?.baseMedian ?? null,
      gpuCandMs: s.metricStats?.gpuRenderPassMs?.candMedian ?? null,
      cpuDeltaPct: s.metricStats?.cpuFrameMs?.pctDelta ?? null,
      sortDeltaPct: s.metricStats?.sortWorkerMs?.pctDelta ?? null,
      pointsDeltaPct: s.pointsDeltaPct ?? null,
      exact: anyExact && (s.visualComparisons?.length || 0) > 0,
      worstPsnrDb: Number.isFinite(worstPsnr) ? worstPsnr : null,
      worstSsim: (s.visualComparisons?.length || 0) > 0 ? worstSsim : null,
      worstTileMae255: +(worstTileMae * 255).toFixed(2),
      maxMaskDiffPct: +(maxMaskDiff * 100).toFixed(3),
      alerts: [...(s.hardFailures || []), ...(s.workloadIssues || []), ...(s.qualityAlerts || [])],
    });
  }
  const failed = cmp.overallVerdict === 'REGRESS' || cmp.overallVerdict === 'INVALID' || (cmp.overallQualityAlerts?.length || 0) > 0;
  return { label, verdict: cmp.overallVerdict, failed, thresholds: cmp.qualityThresholds || null, rows };
}

function formatMatrixMarkdown(summaries) {
  const lines = [
    '# Quality-Performance Regression Matrix',
    '',
    '| Experiment | Pipeline | Scenario | Verdict | GPU p50 Δ | CPU p50 Δ | Sort p50 Δ | Points Δ | Worst fgPSNR | Worst fgSSIM | Worst Tile MAE | Max Mask Diff |',
    '| --- | --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |',
  ];
  const pct = v => (v == null ? '-' : `${v > 0 ? '+' : ''}${v.toFixed(1)}%`);
  for (const s of summaries) {
    for (const r of s.rows) {
      const psnr = r.exact ? 'exact' : (r.worstPsnrDb == null ? '-' : `${r.worstPsnrDb.toFixed(2)} dB`);
      const ssim = r.exact ? '1.0000' : (r.worstSsim == null ? '-' : r.worstSsim.toFixed(4));
      lines.push(
        `| ${r.label} | ${r.pipeline} | ${r.scenarioId} | **${r.verdict}** | ${pct(r.gpuDeltaPct)} | ${pct(r.cpuDeltaPct)} | ${pct(r.sortDeltaPct)} | ${pct(r.pointsDeltaPct)} | ${psnr} | ${ssim} | ${r.worstTileMae255}/255 | ${r.maxMaskDiffPct}% |`
      );
    }
  }
  const allAlerts = summaries.flatMap(s => s.rows.flatMap(r => r.alerts.map(a => `${r.label} ${r.pipeline}/${r.scenarioId}: ${a}`)));
  if (allAlerts.length) {
    lines.push('', '## Gate Alerts', ...allAlerts.map(a => `- ${a}`));
  }
  return lines.join('\n') + '\n';
}

function main() {
  const args = process.argv.slice(2);
  let outPath = null;
  let strict = true;
  const targets = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--out') outPath = args[++i];
    else if (args[i] === '--no-fail') strict = false;
    else targets.push(args[i]);
  }
  if (!targets.length) {
    console.error('Usage: node tools/bench/bench-quality-gate.cjs <label=compareDir|compareDir>... [--out matrix.md] [--no-fail]');
    process.exit(2);
  }
  const summaries = targets.map(spec => {
    const eq = spec.indexOf('=');
    const label = eq > 0 ? spec.slice(0, eq) : path.basename(spec);
    const target = eq > 0 ? spec.slice(eq + 1) : spec;
    const { data } = loadCompare(target);
    return summarizeCompare(label, data);
  });
  const md = formatMatrixMarkdown(summaries);
  console.log(md);
  if (outPath) {
    fs.mkdirSync(path.dirname(path.resolve(outPath)), { recursive: true });
    fs.writeFileSync(outPath, md, 'utf8');
    fs.writeFileSync(outPath.replace(/\.md$/i, '.json'), JSON.stringify(summaries, null, 2), 'utf8');
  }
  if (strict && summaries.some(s => s.failed)) {
    process.exit(1);
  }
}

if (require.main === module) main();

module.exports = { summarizeCompare, formatMatrixMarkdown };

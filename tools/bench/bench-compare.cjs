#!/usr/bin/env node
// Statistical A/B benchmark comparator with 5-category verdicts (WIN/REGRESS/TRADEOFF/INCONCLUSIVE/INVALID),
// block/run bootstrap 95% CI, A/A noise floor calibration, workload consistency guard, and golden-frame RGBA diff.
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { decodePng, encodePng, compareRgba, buildDiffRgba } = require('../build/png-codec.cjs');

function median(values) {
  const clean = values.filter(v => Number.isFinite(v)).sort((a, b) => a - b);
  if (!clean.length) return null;
  const m = Math.floor(clean.length / 2);
  return clean.length % 2 ? clean[m] : (clean[m - 1] + clean[m]) / 2;
}

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function bootstrapDiffCI(baseVals, candVals, { paired = false, iterations = 2000, seed = 1337 } = {}) {
  const b = baseVals.filter(Number.isFinite);
  const c = candVals.filter(Number.isFinite);
  if (!b.length || !c.length) return null;
  const rng = mulberry32(seed);
  const diffs = [];
  const pctDiffs = [];
  if (paired && b.length === c.length) {
    const n = b.length;
    for (let it = 0; it < iterations; it++) {
      let sb = 0, sc = 0;
      for (let i = 0; i < n; i++) {
        const idx = Math.floor(rng() * n);
        sb += b[idx];
        sc += c[idx];
      }
      const mb = sb / n, mc = sc / n;
      diffs.push(mc - mb);
      pctDiffs.push(mb !== 0 ? ((mc - mb) / Math.abs(mb)) * 100 : 0);
    }
  } else {
    for (let it = 0; it < iterations; it++) {
      const sb = [];
      const sc = [];
      for (let i = 0; i < b.length; i++) sb.push(b[Math.floor(rng() * b.length)]);
      for (let i = 0; i < c.length; i++) sc.push(c[Math.floor(rng() * c.length)]);
      const mb = median(sb), mc = median(sc);
      diffs.push(mc - mb);
      pctDiffs.push(mb !== 0 ? ((mc - mb) / Math.abs(mb)) * 100 : 0);
    }
  }
  diffs.sort((x, y) => x - y);
  pctDiffs.sort((x, y) => x - y);
  const lo = Math.floor(iterations * 0.025);
  const hi = Math.min(iterations - 1, Math.floor(iterations * 0.975));
  const baseMed = median(b);
  const candMed = median(c);
  const absDelta = candMed - baseMed;
  const pctDelta = baseMed !== 0 ? (absDelta / Math.abs(baseMed)) * 100 : 0;
  return {
    nBase: b.length,
    nCand: c.length,
    baseMedian: +baseMed.toFixed(4),
    candMedian: +candMed.toFixed(4),
    absDelta: +absDelta.toFixed(4),
    pctDelta: +pctDelta.toFixed(2),
    absCI95: [+diffs[lo].toFixed(4), +diffs[hi].toFixed(4)],
    pctCI95: [+pctDiffs[lo].toFixed(2), +pctDiffs[hi].toFixed(2)],
    ciCrossesZero: diffs[lo] <= 0 && diffs[hi] >= 0,
  };
}

function loadArchive(dir) {
  const summaryPath = path.join(dir, 'summary.json');
  if (!fs.existsSync(summaryPath)) {
    throw new Error(`Missing summary.json in ${dir}`);
  }
  const summary = JSON.parse(fs.readFileSync(summaryPath, 'utf8'));
  const runsDir = path.join(dir, 'runs');
  const runs = [];
  if (fs.existsSync(runsDir)) {
    const files = fs.readdirSync(runsDir).filter(f => f.endsWith('.json')).sort();
    for (const f of files) {
      runs.push(JSON.parse(fs.readFileSync(path.join(runsDir, f), 'utf8')));
    }
  }
  return { dir, summary, runs };
}

function extractRunMetricSeries(archive, pipeline, scenarioId, extractor) {
  if (archive.runs.length) {
    const vals = [];
    for (const run of archive.runs) {
      const r = (run.results || []).find(x => x.pipeline === pipeline && x.scenarioId === scenarioId && !x.skipped);
      if (r) {
        const v = extractor(r);
        if (Number.isFinite(v)) vals.push(v);
      }
    }
    if (vals.length) return vals;
  }
  const r = (archive.summary.results || []).find(x => x.pipeline === pipeline && x.scenarioId === scenarioId && !x.skipped);
  const v = r ? extractor(r) : null;
  return Number.isFinite(v) ? [v] : [];
}

function getMetricExtractor(metricKey) {
  switch (metricKey) {
    case 'gpuRenderPassMs': return r => r.metrics?.gpuRenderPassMs?.p50;
    case 'cpuFrameMs': return r => r.metrics?.cpuFrameMs?.p50;
    case 'cpuFrameP95Ms': return r => r.metrics?.cpuFrameMs?.p95;
    case 'frameIntervalMs': return r => r.metrics?.frameIntervalMs?.p50;
    case 'sortWorkerMs': return r => r.metrics?.sortWorkerMs?.p50;
    case 'sortAngleDeg': return r => r.metrics?.sortAngleDeg?.p95;
    case 'orderAgeMs': return r => r.metrics?.orderAgeMs?.p95;
    case 'allocatedBytes': return r => r.memoryLedger?.totalAllocatedBytes;
    default: return r => r.metrics?.[metricKey]?.p50;
  }
}

function compareBenchArchives(baselineDir, candidateDir, options = {}) {
  const {
    primaryMetrics = ['gpuRenderPassMs', 'cpuFrameMs'],
    minPct = 3.0,
    minAbsMs = 0.10,
    aaNoiseMap = null,
    lossy = false,
    allowPointDrop = false,
    minFgPsnrDb = 40.0,
    minFgSsim = 0.985,
    maxFgMae = 1.5 / 255,
    maxWorstTileMae = 0.035,
    maxHighErrRatio = 0.005,
    maxMaskMismatch = 0.005,
    minRunsForVerdict = 5,
    paired = false,
    outDir = null,
  } = options;

  const base = loadArchive(baselineDir);
  const cand = loadArchive(candidateDir);

  const envIssues = [];
  const baseGpu = base.summary.environment?.gpu?.renderer;
  const candGpu = cand.summary.environment?.gpu?.renderer;
  if (baseGpu !== candGpu) {
    envIssues.push(`GPU mismatch: baseline="${baseGpu}" vs candidate="${candGpu}"`);
  }
  if (base.summary.environment?.gpu?.isSoftware || cand.summary.environment?.gpu?.isSoftware) {
    envIssues.push('Software GPU detected (Tier C)');
  }
  if (base.summary.canaryDrift?.drifted || cand.summary.canaryDrift?.drifted) {
    envIssues.push('Canary thermal drift exceeded threshold during run');
  }
  if ([base,cand].some(a => [a.summary,...a.runs].some(r => r.results?.some(x => x.interrupted)))) {
    envIssues.push('Sampling was interrupted');
  }

  const sameDevice = baseGpu && candGpu && baseGpu === candGpu;
  const scenarioPairs = [];
  const diffDir = outDir ? path.join(outDir, 'diffs') : null;
  if (diffDir) fs.mkdirSync(diffDir, { recursive: true });

  let overallHardFailures = [];
  let overallWorkloadFailures = [];
  let overallQualityAlerts = [];

  for (const br of base.summary.results || []) {
    if (br.skipped || br.scenarioId.startsWith('canary-')) continue;
    const cr = (cand.summary.results || []).find(x => x.pipeline === br.pipeline && x.scenarioId === br.scenarioId && !x.skipped);
    if (!cr) continue;

    const scenarioHardFails = [];
    const scenarioWorkloadIssues = [];
    const scenarioQualityAlerts = [];

    // 1. Hard correctness checks on checkpoints (never waived even under --lossy).
    for (const cp of cr.checkpoints || []) {
      if (!cp.settled) scenarioHardFails.push(`${cp.id}:unsettled`);
      for (const f of cp.hardFailures || []) scenarioHardFails.push(`${cp.id}:${f}`);
    }

    // 2. Workload consistency guard (prevents fake wins via fewer animated frames / unready repeats / low sort).
    const bw = br.workloadGuard || {};
    const cw = cr.workloadGuard || {};
    let pointsDeltaPct = null;
    if (Number.isFinite(bw.meanSubmittedPoints) && Number.isFinite(cw.meanSubmittedPoints) && bw.meanSubmittedPoints > 0) {
      const ptRatio = cw.meanSubmittedPoints / bw.meanSubmittedPoints;
      pointsDeltaPct = +((ptRatio - 1) * 100).toFixed(2);
      if (!allowPointDrop && ptRatio < 0.90) {
        scenarioWorkloadIssues.push(`submitted-points-dropped (${bw.meanSubmittedPoints.toFixed(0)} -> ${cw.meanSubmittedPoints.toFixed(0)})`);
      }
    }
    if (br.mode === 'A' && br.pipeline !== 'static') {
      if (Number.isFinite(bw.playbackAdvanceRatio) && Number.isFinite(cw.playbackAdvanceRatio)) {
        if (cw.playbackAdvanceRatio < bw.playbackAdvanceRatio - 0.15) {
          scenarioWorkloadIssues.push(`playback-advance-regressed (${bw.playbackAdvanceRatio} -> ${cw.playbackAdvanceRatio})`);
        }
      }
      if (Number.isFinite(bw.unreadyRepeatRatio) && Number.isFinite(cw.unreadyRepeatRatio)) {
        if (cw.unreadyRepeatRatio > bw.unreadyRepeatRatio + 0.10) {
          scenarioWorkloadIssues.push(`unready-repeat-surge (${(bw.unreadyRepeatRatio * 100).toFixed(1)}% -> ${(cw.unreadyRepeatRatio * 100).toFixed(1)}%)`);
        }
      }
      const bAngle = br.metrics?.sortAngleDeg?.p95;
      const cAngle = cr.metrics?.sortAngleDeg?.p95;
      if (Number.isFinite(bAngle) && Number.isFinite(cAngle) && cAngle > bAngle + 5.0) {
        scenarioWorkloadIssues.push(`sort-staleness-angle-regressed (${bAngle.toFixed(2)}deg -> ${cAngle.toFixed(2)}deg)`);
      }
      const bAge = br.metrics?.orderAgeMs?.p95;
      const cAge = cr.metrics?.orderAgeMs?.p95;
      if (Number.isFinite(bAge) && Number.isFinite(cAge) && cAge > Math.max(bAge * 1.5, bAge + 80)) {
        scenarioWorkloadIssues.push(`order-age-regressed (${bAge.toFixed(1)}ms -> ${cAge.toFixed(1)}ms)`);
      }
    }

    // 3. Same-device golden-frame RGBA visual comparison.
    const visualComparisons = [];
    if (sameDevice) {
      for (const bcp of br.checkpoints || []) {
        const ccp = (cr.checkpoints || []).find(x => x.id === bcp.id);
        if (!bcp.pngPath || !ccp?.pngPath) continue;
        const bPngPath = path.join(baselineDir, bcp.pngPath);
        const cPngPath = path.join(candidateDir, ccp.pngPath);
        if (!fs.existsSync(bPngPath) || !fs.existsSync(cPngPath)) continue;
        const bImg = decodePng(fs.readFileSync(bPngPath));
        const cImg = decodePng(fs.readFileSync(cPngPath));
        if (bImg.width !== cImg.width || bImg.height !== cImg.height) {
          scenarioHardFails.push(`${bcp.id}:dimension-mismatch`);
          continue;
        }
        const cmp = compareRgba(bImg.data, cImg.data, bImg.width, bImg.height);
        const qualityAlert = !bcp.expectEmpty && !cmp.exact && (
          (cmp.fgPsnrDb !== null && cmp.fgPsnrDb < minFgPsnrDb) ||
          (Number.isFinite(cmp.fgSsim) && cmp.fgSsim < minFgSsim) ||
          cmp.fgMae > maxFgMae ||
          cmp.worstTileMae > maxWorstTileMae ||
          cmp.highErrPixelRatio > maxHighErrRatio ||
          cmp.maskMismatchRatio > maxMaskMismatch
        );
        let diffPngRel = null;
        if (diffDir && (qualityAlert || !cmp.exact)) {
          const diffRgba = buildDiffRgba(bImg.data, cImg.data, 4);
          const diffName = `${br.pipeline}-${br.scenarioId}-${bcp.id}-diff.png`;
          fs.writeFileSync(path.join(diffDir, diffName), encodePng(diffRgba, bImg.width, bImg.height));
          diffPngRel = `diffs/${diffName}`;
        }
        if (qualityAlert) {
          scenarioQualityAlerts.push(`${bcp.id}:fgPsnr=${cmp.fgPsnrDb ?? 'exact'}dB,fgSsim=${cmp.fgSsim ?? 1},fgMae=${(cmp.fgMae * 255).toFixed(2)}/255,tileMae=${(cmp.worstTileMae * 255).toFixed(1)}/255,maskDiff=${(cmp.maskMismatchRatio * 100).toFixed(3)}%`);
        }
        visualComparisons.push({ checkpoint: bcp.id, ...cmp, qualityAlert, diffPngRel });
      }
    }

    // 4. Statistical comparisons on primary + guardrail metrics.
    const metricStats = {};
    const metricKeys = [...new Set([...primaryMetrics, 'gpuRenderPassMs', 'cpuFrameMs', 'sortWorkerMs', 'sortAngleDeg', 'orderAgeMs', 'allocatedBytes'])];
    for (const key of metricKeys) {
      const bSeries = extractRunMetricSeries(base, br.pipeline, br.scenarioId, getMetricExtractor(key));
      const cSeries = extractRunMetricSeries(cand, br.pipeline, br.scenarioId, getMetricExtractor(key));
      if (!bSeries.length || !cSeries.length) {
        metricStats[key] = null;
        continue;
      }
      const ci = bootstrapDiffCI(bSeries, cSeries, { paired });
      const aaNoise = aaNoiseMap?.[`${br.pipeline}:${br.scenarioId}:${key}`] ?? 0;
      const effectiveMinPct = Math.max(minPct, aaNoise * 2.0);
      const isTimeMetric = key.endsWith('Ms');
      const meetsMinAbs = !isTimeMetric || Math.abs(ci.absDelta) >= minAbsMs;
      const meetsMinPct = Math.abs(ci.pctDelta) >= effectiveMinPct;
      const enoughRuns = Math.min(ci.nBase, ci.nCand) >= minRunsForVerdict;
      let status = 'NOISE';
      if (!enoughRuns) {
        status = 'UNDERPOWERED';
      } else if (!ci.ciCrossesZero && meetsMinPct && meetsMinAbs) {
        status = ci.absDelta < 0 ? 'IMPROVED' : 'REGRESSED';
      }
      metricStats[key] = { ...ci, effectiveMinPct: +effectiveMinPct.toFixed(2), enoughRuns, status };
    }

    // Determine scenario verdict (WIN / REGRESS / TRADEOFF / INCONCLUSIVE / INVALID).
    let verdict = 'INCONCLUSIVE';
    if (envIssues.length) {
      verdict = 'INVALID';
    } else if (scenarioHardFails.length) {
      verdict = 'REGRESS';
    } else if (scenarioWorkloadIssues.length) {
      verdict = 'REGRESS';
    } else if (scenarioQualityAlerts.length && !lossy) {
      verdict = 'REGRESS';
    } else {
      const primStatuses = primaryMetrics.map(k => metricStats[k]?.status).filter(Boolean);
      const hasPrimaryWin = primStatuses.includes('IMPROVED');
      const hasPrimaryRegress = primStatuses.includes('REGRESSED');
      const hasSecondaryRegress = ['sortWorkerMs', 'sortAngleDeg', 'orderAgeMs', 'allocatedBytes']
        .some(k => metricStats[k]?.status === 'REGRESSED');

      if (hasPrimaryRegress) verdict = 'REGRESS';
      else if (hasPrimaryWin && (hasSecondaryRegress || (lossy && scenarioQualityAlerts.length))) verdict = 'TRADEOFF';
      else if (hasPrimaryWin) verdict = 'WIN';
      else verdict = 'INCONCLUSIVE';
    }

    overallHardFailures.push(...scenarioHardFails.map(x => `${br.pipeline}/${br.scenarioId}:${x}`));
    overallWorkloadFailures.push(...scenarioWorkloadIssues.map(x => `${br.pipeline}/${br.scenarioId}:${x}`));
    overallQualityAlerts.push(...scenarioQualityAlerts.map(x => `${br.pipeline}/${br.scenarioId}:${x}`));

    scenarioPairs.push({
      pipeline: br.pipeline,
      scenarioId: br.scenarioId,
      mode: br.mode,
      verdict,
      pointsDeltaPct,
      metricStats,
      visualComparisons,
      hardFailures: scenarioHardFails,
      workloadIssues: scenarioWorkloadIssues,
      qualityAlerts: scenarioQualityAlerts,
    });
  }

  // Roll up overall verdict.
  const verdicts = new Set(scenarioPairs.map(s => s.verdict));
  let overallVerdict = 'INCONCLUSIVE';
  if (envIssues.length || verdicts.has('INVALID') || !scenarioPairs.length) overallVerdict = 'INVALID';
  else if (verdicts.has('REGRESS')) overallVerdict = 'REGRESS';
  else if (verdicts.has('TRADEOFF')) overallVerdict = 'TRADEOFF';
  else if (verdicts.has('WIN')) overallVerdict = 'WIN';

  const result = {
    schemaVersion: 2,
    createdAt: new Date().toISOString(),
    baselineDir,
    candidateDir,
    primaryMetrics,
    lossy,
    allowPointDrop,
    qualityThresholds: { minFgPsnrDb, minFgSsim, maxFgMae, maxWorstTileMae, maxHighErrRatio, maxMaskMismatch },
    minRunsForVerdict,
    paired,
    envIssues,
    overallVerdict,
    acceptance: 'REQUIRES_DEVICE_BENCH',
    overallHardFailures,
    overallWorkloadFailures,
    overallQualityAlerts,
    scenarios: scenarioPairs,
  };

  if (outDir) {
    fs.mkdirSync(outDir, { recursive: true });
    fs.writeFileSync(path.join(outDir, 'compare-summary.json'), JSON.stringify(result, null, 2));
    fs.writeFileSync(path.join(outDir, 'compare-report.md'), formatMarkdownReport(result));
    fs.writeFileSync(path.join(outDir, 'compare-report.html'), formatHtmlReport(result));
  }
  return result;
}

function fmtDelta(stat, unit = 'ms') {
  if (!stat) return 'n/a';
  const sign = stat.pctDelta > 0 ? '+' : '';
  return `${stat.baseMedian.toFixed(2)} -> ${stat.candMedian.toFixed(2)}${unit} (${sign}${stat.pctDelta.toFixed(1)}%, ${stat.status})`;
}

function formatMarkdownReport(cmp) {
  const lines = [
    `# Benchmark A/B Comparison Report`,
    'This diagnostic comparison cannot approve a performance change. A separate on-device Bench is required.',
    ``,
    `- **Overall Verdict**: \`${cmp.overallVerdict}\``,
    `- **Baseline**: \`${cmp.baselineDir}\``,
    `- **Candidate**: \`${cmp.candidateDir}\``,
    `- **Primary Metrics**: \`${cmp.primaryMetrics.join(', ')}\` | **Lossy Mode**: \`${cmp.lossy}\` | **Min Runs**: \`${cmp.minRunsForVerdict}\``,
  ];
  if (cmp.envIssues.length) lines.push(`- **Environment Issues**: ${cmp.envIssues.join('; ')}`);
  if (cmp.overallHardFailures.length) lines.push(`- **Hard Failures**: ${cmp.overallHardFailures.join('; ')}`);
  if (cmp.overallWorkloadFailures.length) lines.push(`- **Workload Guard Alerts**: ${cmp.overallWorkloadFailures.join('; ')}`);
  if (cmp.overallQualityAlerts.length) lines.push(`- **Visual Quality Alerts**: ${cmp.overallQualityAlerts.join('; ')}`);
  lines.push('', '| Pipeline | Scenario | Verdict | GPU p50 | CPU p50 | Sort p50 | Angle p95 | Visual Guard |', '| --- | --- | --- | --- | --- | --- | --- | --- |');
  for (const s of cmp.scenarios) {
    const vis = s.visualComparisons.length
      ? s.visualComparisons.map(v => `${v.checkpoint}:${v.exact ? 'exact' : `${v.fgPsnrDb ?? 'n/a'}dB/s${(v.fgSsim ?? 1).toFixed(3)}`}${v.qualityAlert ? '!' : ''}`).join(', ')
      : '-';
    lines.push(`| ${s.pipeline} | ${s.scenarioId} | **${s.verdict}** | ${fmtDelta(s.metricStats.gpuRenderPassMs)} | ${fmtDelta(s.metricStats.cpuFrameMs)} | ${fmtDelta(s.metricStats.sortWorkerMs)} | ${fmtDelta(s.metricStats.sortAngleDeg, '°')} | ${vis} |`);
  }
  return lines.join('\n') + '\n';
}

function formatHtmlReport(cmp) {
  const rows = cmp.scenarios.map(s => {
    const cls = s.verdict === 'WIN' ? 'win' : (s.verdict === 'REGRESS' || s.verdict === 'INVALID' ? 'reg' : (s.verdict === 'TRADEOFF' ? 'warn' : 'neu'));
    const notes = [...s.hardFailures, ...s.workloadIssues, ...s.qualityAlerts].join('<br/>') || '-';
    return `<tr>
      <td>${s.pipeline}</td><td>${s.scenarioId}</td><td class="${cls}">${s.verdict}</td>
      <td>${fmtDelta(s.metricStats.gpuRenderPassMs)}</td>
      <td>${fmtDelta(s.metricStats.cpuFrameMs)}</td>
      <td>${fmtDelta(s.metricStats.sortWorkerMs)}</td>
      <td>${fmtDelta(s.metricStats.sortAngleDeg, '°')}</td>
      <td>${notes}</td>
    </tr>`;
  }).join('');
  return `<!doctype html><html><head><meta charset="utf-8"><title>Benchmark Compare (${cmp.overallVerdict})</title>
  <style>body{font-family:system-ui,sans-serif;background:#10141c;color:#e8edf5;padding:20px}
  table{width:100%;border-collapse:collapse;font-size:13px}th,td{border:1px solid #2b3548;padding:6px 8px;text-align:left}
  th{background:#182030}.win{color:#4ade80;font-weight:700}.reg{color:#f87171;font-weight:700}.warn{color:#facc15;font-weight:700}.neu{color:#94a3b8}</style>
  </head><body><h1>Verdict: ${cmp.overallVerdict}</h1>
  <p>A separate on-device Bench is required for acceptance.</p>
  <p>Baseline: <code>${cmp.baselineDir}</code><br/>Candidate: <code>${cmp.candidateDir}</code></p>
  <table><thead><tr><th>Pipeline</th><th>Scenario</th><th>Verdict</th><th>GPU p50</th><th>CPU p50</th><th>Sort p50</th><th>Angle p95</th><th>Alerts</th></tr></thead>
  <tbody>${rows}</tbody></table></body></html>`;
}

if (require.main === module) {
  const args = process.argv.slice(2);
  const pos = [];
  const opts = { primaryMetrics: ['gpuRenderPassMs', 'cpuFrameMs'], lossy: false, allowPointDrop: false, minRunsForVerdict: 5, paired: false };
  let failOnRegress = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--primary') opts.primaryMetrics = args[++i].split(',').filter(Boolean);
    else if (a === '--lossy') opts.lossy = true;
    else if (a === '--allow-point-drop') opts.allowPointDrop = true;
    else if (a === '--paired') opts.paired = true;
    else if (a === '--min-runs') opts.minRunsForVerdict = Number(args[++i]) || 5;
    else if (a === '--min-pct') opts.minPct = Number(args[++i]) || 3;
    else if (a === '--min-psnr') opts.minFgPsnrDb = Number(args[++i]);
    else if (a === '--min-ssim') opts.minFgSsim = Number(args[++i]);
    else if (a === '--max-tile-mae') opts.maxWorstTileMae = Number(args[++i]);
    else if (a === '--fail-on-regress') failOnRegress = true;
    else if (a === '--out') opts.outDir = args[++i];
    else pos.push(a);
  }
  if (pos.length < 2) {
    console.error('Usage: node tools/bench/bench-compare.cjs <baselineDir> <candidateDir> [--primary gpuRenderPassMs,cpuFrameMs] [--lossy] [--allow-point-drop] [--paired] [--min-runs 5] [--min-psnr 40] [--min-ssim 0.985] [--fail-on-regress] [--out <dir>]');
    process.exit(2);
  }
  const res = compareBenchArchives(pos[0], pos[1], opts);
  console.log(formatMarkdownReport(res));
  if (failOnRegress && (res.overallVerdict === 'REGRESS' || res.overallVerdict === 'INVALID' || res.overallQualityAlerts.length > 0)) {
    process.exit(1);
  }
}

module.exports = { compareBenchArchives, formatMarkdownReport, bootstrapDiffCI };

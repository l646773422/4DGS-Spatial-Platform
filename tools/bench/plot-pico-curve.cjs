#!/usr/bin/env node
'use strict';

/**
 * Aggregate PICO Gaussian stress-sweep reports from test-results/ar-reports/
 * into a terminal summary table (with 72 / 45 / 36 Hz ceilings and ascend/descend
 * thermal spread) and a standalone offline SVG HTML report.
 */

const fs = require('node:fs');
const path = require('node:path');

const SERIES_META = {
  'empty|SH0': { label: '空场景 · SH0', color: '#38bdf8' },
  'empty|SH3': { label: '空场景 · SH3', color: '#818cf8' },
  'steppe-horizon|SH0': { label: '长风舞台 · SH0', color: '#34d399' },
  'steppe-horizon|SH3': { label: '长风舞台 · SH3', color: '#f59e0b' },
};

function mean(arr) {
  const valid = arr.filter(Number.isFinite);
  return valid.length ? valid.reduce((a, b) => a + b, 0) / valid.length : null;
}

function round(v, digits = 2) {
  if (!Number.isFinite(v)) return null;
  const m = 10 ** digits;
  return Math.round(v * m) / m;
}

function loadStressRuns(reportDir) {
  if (!fs.existsSync(reportDir)) return [];
  const files = fs.readdirSync(reportDir)
    .filter(f => f.endsWith('.json'))
    .map(f => ({ name: f, full: path.join(reportDir, f), mtime: fs.statSync(path.join(reportDir, f)).mtimeMs }))
    .sort((a, b) => a.mtime - b.mtime);

  const byRun = new Map();
  for (const f of files) {
    let data;
    try {
      const txt = fs.readFileSync(f.full, 'utf8');
      if (!txt.includes('"stressSweep"')) continue;
      data = JSON.parse(txt);
    } catch {
      continue;
    }
    const sweep = data.context?.stressSweep;
    if (!sweep || !Array.isArray(sweep.steps) || !sweep.steps.length) continue;
    const runId = data.runId || f.name;
    const prev = byRun.get(runId);
    if (!prev || sweep.completedSteps >= prev.sweep.completedSteps) {
      byRun.set(runId, {
        runId,
        file: f.name,
        mtime: f.mtime,
        labGroup: data.context?.labGroup || null,
        refreshHz: data.context?.measurement?.refreshHz || sweep.steps.find(s => s.refreshHz)?.refreshHz || null,
        framebuffer: data.context?.framebuffer || null,
        renderScale: data.context?.renderScale ?? null,
        errors: data.errors?.length || 0,
        stopReason: data.stopReason || null,
        sweep,
      });
    }
  }
  return [...byRun.values()].sort((a, b) => a.mtime - b.mtime);
}

function summarizeSeries(runs) {
  const latestByKey = new Map();
  for (const r of runs) {
    const key = `${r.sweep.sceneKind}|${r.sweep.shLabel}`;
    latestByKey.set(key, r);
  }

  const series = [];
  for (const [key, run] of latestByKey) {
    const meta = SERIES_META[key] || { label: key.replace('|', ' · '), color: '#f472b6' };
    const measured = run.sweep.steps.filter(s => s.measured && s.frames > 0);
    const byPoints = new Map();
    for (const s of measured) {
      if (!byPoints.has(s.targetPoints)) byPoints.set(s.targetPoints, { ascend: null, descend: null });
      byPoints.get(s.targetPoints)[s.phase] = s;
    }

    const points = [...byPoints.keys()].sort((a, b) => a - b).map(pts => {
      const pair = byPoints.get(pts);
      const both = [pair.ascend, pair.descend].filter(Boolean);
      const ascHz = pair.ascend?.meanHz ?? null;
      const descHz = pair.descend?.meanHz ?? null;
      const meanHz = round(mean(both.map(x => x.meanHz)), 1);
      const p50Ms = round(mean(both.map(x => x.p50Ms)), 2);
      const p95Ms = round(Math.max(...both.map(x => x.p95Ms).filter(Number.isFinite)), 2);
      const sortMedMs = round(mean(both.map(x => x.sortMedMs)), 2);
      const peakTrackedMiB = round(Math.max(...both.map(x => x.peakTrackedMiB).filter(Number.isFinite)), 1);
      const thermalLock = both.some(x => x.thermalLock);
      const holdFrames = both.reduce((sum, x) => sum + (x.holdFramesDelta || 0), 0);
      const errors = both.reduce((sum, x) => sum + (x.errorsDelta || 0), 0);
      const mismatched = both.some(x => x.timedOut || (pts > 0 && x.actualPointsMed !== pts));
      return {
        points: pts,
        ascHz,
        descHz,
        meanHz,
        p50Ms,
        p95Ms,
        sortMedMs,
        peakTrackedMiB,
        thermalLock,
        holdFrames,
        errors,
        mismatched,
      };
    });

    const ceiling = (maxP95Ms, minHz) => {
      let best = 0;
      for (const p of points) {
        if (!p.mismatched && p.p95Ms != null && p.p95Ms <= maxP95Ms && p.meanHz >= minHz) {
          best = p.points;
        }
      }
      return best;
    };

    series.push({
      key,
      label: meta.label,
      color: meta.color,
      runId: run.runId,
      file: run.file,
      completedSteps: run.sweep.completedSteps,
      totalSteps: run.sweep.totalSteps,
      done: run.sweep.done,
      refreshHz: run.refreshHz,
      framebuffer: run.framebuffer,
      renderScale: run.renderScale,
      errors: run.errors,
      ceilings: {
        hz72: ceiling(14.5, 68),
        hz45: ceiling(23.0, 43),
        hz36: ceiling(28.5, 34),
      },
      points,
    });
  }
  return series;
}

function svgChart({ title, yLabel, series, getY, yMax, refs = [] }) {
  const W = 720, H = 310, padL = 62, padR = 24, padT = 36, padB = 46;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;
  const maxX = Math.max(500000, ...series.flatMap(s => s.points.map(p => p.points)));
  const xPos = x => padL + (x / maxX) * plotW;
  const yPos = y => padT + plotH - (Math.min(yMax, Math.max(0, y)) / yMax) * plotH;

  const gridLines = [];
  for (let i = 0; i <= 5; i++) {
    const val = (yMax * i) / 5;
    const y = yPos(val);
    gridLines.push(`<line x1="${padL}" y1="${y}" x2="${W - padR}" y2="${y}" stroke="#1e293b" stroke-width="1"/>`);
    gridLines.push(`<text x="${padL - 8}" y="${y + 4}" text-anchor="end" fill="#94a3b8" font-size="11">${Math.round(val)}</text>`);
  }
  for (let x = 0; x <= maxX; x += 100000) {
    const xp = xPos(x);
    gridLines.push(`<line x1="${xp}" y1="${padT}" x2="${xp}" y2="${H - padB}" stroke="#1e293b" stroke-width="1"/>`);
    gridLines.push(`<text x="${xp}" y="${H - padB + 18}" text-anchor="middle" fill="#94a3b8" font-size="11">${x === 0 ? '0' : (x / 1000) + 'k'}</text>`);
  }

  const refLines = refs.map(r => {
    const y = yPos(r.y);
    return `<line x1="${padL}" y1="${y}" x2="${W - padR}" y2="${y}" stroke="${r.color}" stroke-dasharray="5 4" stroke-width="1.2"/>` +
      `<text x="${W - padR - 4}" y="${y - 4}" text-anchor="end" fill="${r.color}" font-size="10">${r.label}</text>`;
  });

  const paths = [];
  for (const s of series) {
    const valid = s.points.filter(p => Number.isFinite(getY(p)));
    if (!valid.length) continue;
    const d = valid.map((p, idx) => `${idx === 0 ? 'M' : 'L'}${xPos(p.points).toFixed(1)},${yPos(getY(p)).toFixed(1)}`).join(' ');
    paths.push(`<path d="${d}" fill="none" stroke="${s.color}" stroke-width="2.4"/>`);
    for (const p of valid) {
      const cx = xPos(p.points).toFixed(1);
      const cy = yPos(getY(p)).toFixed(1);
      paths.push(`<circle cx="${cx}" cy="${cy}" r="3.6" fill="${s.color}" stroke="#0b1120" stroke-width="1.2"><title>${s.label} @ ${p.points.toLocaleString()} pts: ${getY(p)}</title></circle>`);
    }
  }

  return `<svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" style="background:#0f172a;border-radius:10px;border:1px solid #1e293b;max-width:100%;height:auto">
    <text x="${padL}" y="22" fill="#e2e8f0" font-size="14" font-weight="600">${title}</text>
    <text x="16" y="${padT + plotH / 2}" fill="#94a3b8" font-size="11" transform="rotate(-90 16 ${padT + plotH / 2})" text-anchor="middle">${yLabel}</text>
    <text x="${padL + plotW / 2}" y="${H - 8}" fill="#94a3b8" font-size="11" text-anchor="middle">高斯点数（Gaussians）</text>
    ${gridLines.join('\n')}
    ${refLines.join('\n')}
    ${paths.join('\n')}
  </svg>`;
}

function renderHtml(series) {
  const legend = series.map(s =>
    `<span style="display:inline-flex;align-items:center;gap:6px;margin-right:16px"><i style="width:12px;height:12px;border-radius:3px;background:${s.color};display:inline-block"></i>${s.label}（${s.runId.slice(0, 8)}）</span>`
  ).join('');

  const cFps = svgChart({
    title: '高斯点数 vs 稳态帧率（Hz，越高越好）',
    yLabel: 'Mean Hz',
    series,
    getY: p => p.meanHz,
    yMax: 90,
    refs: [
      { y: 72, label: '72 Hz 目标线', color: '#22c55e' },
      { y: 45, label: '45 Hz 警戒线', color: '#eab308' },
      { y: 36, label: '36 Hz 半刷线', color: '#ef4444' },
    ],
  });
  const cP95 = svgChart({
    title: '高斯点数 vs P95 帧间隔（ms，越低越好）',
    yLabel: 'P95 ms',
    series,
    getY: p => p.p95Ms,
    yMax: 60,
    refs: [
      { y: 13.89, label: '13.89 ms (72 Hz)', color: '#22c55e' },
      { y: 22.22, label: '22.22 ms (45 Hz)', color: '#eab308' },
      { y: 27.78, label: '27.78 ms (36 Hz)', color: '#ef4444' },
    ],
  });
  const cSort = svgChart({
    title: '高斯点数 vs 排序 Worker 中位耗时（ms）',
    yLabel: 'Sort p50 ms',
    series,
    getY: p => p.sortMedMs ?? 0,
    yMax: 20,
    refs: [{ y: 13.89, label: '13.89 ms 帧预算', color: '#eab308' }],
  });

  const rows = series.flatMap(s => s.points.map(p =>
    `<tr><td>${s.label}</td><td>${p.points.toLocaleString()}</td><td>${p.meanHz ?? '-'}</td>` +
    `<td>${p.ascHz ?? '-'} / ${p.descHz ?? '-'}</td><td>${p.p50Ms ?? '-'}</td><td>${p.p95Ms ?? '-'}</td>` +
    `<td>${p.sortMedMs ?? '-'}</td><td>${p.peakTrackedMiB ?? '-'}</td><td>${p.thermalLock ? '是' : '否'}</td><td>${p.errors}</td></tr>`
  )).join('\n');

  const ceilingCards = series.map(s =>
    `<div style="background:#0f172a;border:1px solid #1e293b;border-radius:10px;padding:12px 16px;min-width:210px">` +
    `<div style="color:${s.color};font-weight:700;margin-bottom:6px">${s.label}</div>` +
    `<div>72 Hz 上限：<b>${s.ceilings.hz72.toLocaleString()}</b> 点</div>` +
    `<div>45 Hz 上限：<b>${s.ceilings.hz45.toLocaleString()}</b> 点</div>` +
    `<div>36 Hz 上限：<b>${s.ceilings.hz36.toLocaleString()}</b> 点</div></div>`
  ).join('');

  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>PICO 高斯性能曲线</title>
<style>body{margin:0;padding:24px;background:#020617;color:#e2e8f0;font-family:system-ui,-apple-system,sans-serif}
h1{margin:0 0 8px;font-size:22px}.sub{color:#94a3b8;margin:0 0 16px;font-size:13px}
.charts{display:grid;grid-template-columns:repeat(auto-fit,minmax(540px,1fr));gap:16px;margin:18px 0}
.cards{display:flex;flex-wrap:wrap;gap:12px;margin:14px 0}
table{width:100%;border-collapse:collapse;font-size:13px;background:#0f172a;border-radius:10px;overflow:hidden}
th,td{padding:8px 10px;border-bottom:1px solid #1e293b;text-align:right}th:first-child,td:first-child{text-align:left}
th{background:#1e293b;color:#cbd5e1}</style></head><body>
<h1>PICO 3DGS 高斯点数性能曲线</h1>
<p class="sub">往返扫频（升序 + 降序均值） · 生成时间 ${new Date().toLocaleString('zh-CN', { hour12: false })}</p>
<div style="margin-bottom:12px">${legend}</div>
<div class="cards">${ceilingCards}</div>
<div class="charts">${cFps}${cP95}${cSort}</div>
<table><thead><tr><th>组合</th><th>点数</th><th>均值 Hz</th><th>升/降 Hz</th><th>P50 ms</th><th>P95 ms</th><th>Sort ms</th><th>显存 MiB</th><th>温控</th><th>报错</th></tr></thead>
<tbody>${rows}</tbody></table></body></html>`;
}

function formatMarkdown(series) {
  const lines = [];
  for (const s of series) {
    lines.push(`\n### ${s.label}（Run ${s.runId.slice(0, 8)}，${s.completedSteps}/${s.totalSteps} 步）`);
    lines.push(`上限：72 Hz ≤ ${s.ceilings.hz72.toLocaleString()} 点 | 45 Hz ≤ ${s.ceilings.hz45.toLocaleString()} 点 | 36 Hz ≤ ${s.ceilings.hz36.toLocaleString()} 点`);
    lines.push('| 点数 | 均值 Hz | 升序/降序 Hz | P50 ms | P95 ms | Sort ms | 显存 MiB | 温控 | 报错 |');
    lines.push('|---:|---:|---:|---:|---:|---:|---:|:---:|---:|');
    for (const p of s.points) {
      lines.push(`| ${p.points.toLocaleString()} | ${p.meanHz ?? '-'} | ${p.ascHz ?? '-'}/${p.descHz ?? '-'} | ${p.p50Ms ?? '-'} | ${p.p95Ms ?? '-'} | ${p.sortMedMs ?? '-'} | ${p.peakTrackedMiB ?? '-'} | ${p.thermalLock ? '是' : '否'} | ${p.errors} |`);
    }
  }
  return lines.join('\n');
}

function main() {
  const args = process.argv.slice(2);
  let reportDir = path.resolve(__dirname, '../../test-results/ar-reports');
  let outHtml = path.resolve(__dirname, '../../test-results/bench/pico-gaussian-curve.html');
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--reports') reportDir = path.resolve(args[++i]);
    else if (args[i] === '-o' || args[i] === '--out') outHtml = path.resolve(args[++i]);
  }
  const runs = loadStressRuns(reportDir);
  if (!runs.length) {
    console.log('未在 ' + reportDir + ' 中找到 stressSweep 上报数据。请先在 PICO 打开 /ar/xr/lab.html 跑完 S1–S4 压测组。');
    process.exit(0);
  }
  const series = summarizeSeries(runs);
  console.log(formatMarkdown(series));
  fs.mkdirSync(path.dirname(outHtml), { recursive: true });
  fs.writeFileSync(outHtml, renderHtml(series), 'utf8');
  console.log('\nHTML 性能曲线已生成：' + outHtml);
}

if (require.main === module) main();
module.exports = { loadStressRuns, summarizeSeries, renderHtml, formatMarkdown };

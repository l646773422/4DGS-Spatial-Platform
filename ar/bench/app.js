import { KernelBenchHarness, probeEnvironment, uploadBenchReportToServer } from './harness.js';
import { features, overrides, profile, queryProfile } from './features.js';
import { experiments, switchFor, trials } from './experiments.js';

const $ = id => document.getElementById(id);
const params = new URLSearchParams(location.search);
const pipes = [...$('pipelines').querySelectorAll('input')];
const list = name => params.get(name)?.split(',').map(s => s.trim()).filter(Boolean);
const tag = () => $('tag').value.trim() || 'manual';
const autorun = params.get('autorun') === '1';
let lastReport, busy = false;
let queue = [], batchSize = 0, stopAfter = false, warnings = 0;

$('tag').value = params.get('tag') || (autorun ? 'autorun' : '');
$('tier').value = params.get('tier') || (autorun ? 'standard' : 'smoke');
$('autoReport').checked = params.get('report') !== '0';
const selection = list('pipelines');
if (selection || autorun) {
  for (const p of pipes) p.checked = selection ? selection.includes(p.value) : !['gsseq-v3','gsseq-v4'].includes(p.value);
}
const labels = new Map();
const initial = queryProfile(params);
if (['near', 'far'].includes(params.get('fixture'))) $('fixture').value = params.get('fixture');
for (const [key, name, note] of features) {
  const label = document.createElement('label');
  const text = document.createElement('span');
  const hint = document.createElement('small');
  const select = document.createElement('select');
  text.textContent = name;
  hint.textContent = note;
  text.append(hint);
  select.id = 'opt-' + key;
  if (key === 'mip') select.add(new Option('自动', 'auto'));
  select.add(new Option('开', 'on'));
  select.add(new Option('关', 'off'));
  select.value = initial[key] == null ? 'auto' : initial[key] ? 'on' : 'off';
  label.append(text, select);
  $('switches').append(label);
}
for (const [key, pipeline] of Object.entries(experiments)) {
  const name = features.find(([id]) => id === switchFor(key))[1] + ' · ' + pipeline;
  $('feature').add(new Option(name, key));
  labels.set(key, name);
}
const settings = () => profile(Object.fromEntries(features.map(([k]) => [k, $('opt-' + k).value])));
function updateLink() {
  const changed = overrides(settings());
  $('changeCount').textContent = Object.keys(changed).length ? '已调整 ' + Object.keys(changed).length + ' 项' : '沿用播放默认值';
  const fixture = $('fixture').value;
  $('xrBench').href = '../xr/?' + new URLSearchParams({ bench: '1', tag: tag(), ...changed, ...(fixture ? { fixture } : {}) });
}
$('fixture').onchange = updateLink;
$('switches').onchange = updateLink;
$('defaults').onclick = () => {
  for (const [key] of features) $('opt-' + key).selectedIndex = 0;
  updateLink();
};
$('tag').addEventListener('input', updateLink);
updateLink();

function status(text, failed = false) {
  $('status').textContent = text;
  $('status').parentElement.toggleAttribute('data-error', failed);
}
function appendLog(msg) {
  const box = $('logBox');
  box.textContent += '[' + new Date().toLocaleTimeString() + '] ' + msg + '\n';
  box.scrollTop = box.scrollHeight;
}
function setBusy(value) {
  busy = value;
  for (const id of ['runBtn', 'controls', 'retry', 'tag', 'switches', 'defaults', 'plan', 'compareBtn', 'fixture']) $(id).disabled = value;
  $('xrBench').inert = value;
  $('runBtn').textContent = value ? '测试处理中…' : '开始内核测试';
}
function renderTable(report) {
  const table = document.createElement('table');
  const row = (values, type = 'td') => {
    const tr = table.insertRow();
    for (const text of values) {
      const cell = document.createElement(type);
      cell.textContent = text;
      tr.append(cell);
    }
  };
  row(['管线', '场景', 'CPU P50 / P95 (ms)', 'GPU P50 / P95 (ms)', '排序 P50 (ms)', '角度 P95', '采样帧'], 'th');
  const timing = m => m?.p50 == null ? '—' : m.p50.toFixed(2) + ' / ' + m.p95.toFixed(2);
  for (const r of report.results) {
    const m = r.metrics;
    if (r.skipped) row([r.pipeline, r.scenarioId, '跳过 · ' + r.skipped]);
    else row([r.pipeline, r.scenarioId, timing(m.cpuFrameMs), timing(m.gpuRenderPassMs),
      m.sortWorkerMs?.p50?.toFixed(2) ?? '—', m.sortAngleDeg?.p95 == null ? '—' : m.sortAngleDeg.p95.toFixed(2) + '°',
      r.workloadGuard?.framesMeasured ?? 0]);
  }
  $('tableBox').replaceChildren(table);
}

function outcome(report) {
  const count = report.results.filter(r => !r.skipped).length;
  const errors = report.glErrors.length;
  const interrupted = report.results.some(r => r.interrupted) ? '采样中断，请保持头显唤醒并重测。' : '';
  const failed = report.results.flatMap(r => r.checkpoints || []).filter(cp => !cp.settled || cp.hardFailures?.length);
  const warning = failed.length ? `画质检查失败 ${failed.length} 项。` : '';
  return `完成 ${count} 项，跳过 ${report.results.length - count} 项，GL 错误 ${errors} 项。` + warning + interrupted;
}
function hasWarnings(report) {
  return !!report.glErrors.length || !report.results.length || report.results.some(r =>
    r.skipped || r.interrupted || r.checkpoints.some(c => !c.settled || c.hardFailures?.length));
}
async function save(report) {
  status('测试结束，正在保存逐帧数据和检查点…');
  try {
    const saved = await uploadBenchReportToServer(report, { tag: report.tag });
    report.serverUpload = saved;
    $('retry').hidden = true;
    status(outcome(report) + '已保存到 ' + saved.dir, hasWarnings(report));
    appendLog('已保存到 ' + saved.dir);
  } catch (error) {
    $('retry').hidden = false;
    throw new Error('报告尚未保存完整，请保留此页并重新保存。' + error.message);
  }
}

function init() {
  const harness = new KernelBenchHarness($('glCanvas'), { onLog: msg => {
    appendLog(msg);
    status('运行中 · ' + msg);
  } });
  const env = probeEnvironment(harness.gl);
  $('envMeta').textContent = [env.gpu.renderer, env.gpu.timerQuerySupported ? '支持 GPU 计时' : '当前设备不提供 GPU 耗时'].join(' · ');
  status('准备就绪。测试时请保持页面在前台。');
  setBusy(false);

  async function executeRun(opts, batch = false) {
    if (busy) throw new Error('已有测试正在进行');
    if (opts.pipelines?.length === 0) throw new Error('请至少选择一条管线');
    setBusy(true);
    if (!batch) {
      $('logBox').textContent = '';
      $('progress').hidden = true;
      queue = [];
    }
    $('tableBox').replaceChildren();
    $('retry').hidden = true;
    lastReport = null;
    try {
      harness.glErrors.length = 0;
      status('正在加载基准资源…');
      const report = await harness.runSuite({ features: settings(), ...opts });
      report.tag = opts.tag || 'manual';
      lastReport = report;
      renderTable(report);
      if (batch && hasWarnings(report)) warnings++;
      if (opts.autoReport) await save(report);
      else status(outcome(report) + '本次未上传。', hasWarnings(report));
      return report;
    } finally {
      setBusy(false);
    }
  }
  async function continueBatch() {
    $('progress').hidden = false;
    $('stopAfter').disabled = false;
    while (queue.length && !stopAfter) {
      const job = queue.shift();
      const { feature, side, batch } = job.trial;
      const label = `${batch} · ${batchSize - queue.length} / ${batchSize} · ${labels.get(feature)} · ${side === 'A' ? '关' : '开'}`;
      $('progress').firstElementChild.textContent = label;
      appendLog(label);
      await executeRun(job, true);
    }
    const done = batchSize - queue.length;
    queue = [];
    $('stopAfter').disabled = true;
    $('progress').firstElementChild.textContent =
      `${stopAfter ? '已停止' : '回溯结束'} · 已保存 ${done} 次，${warnings} 次有跳过、中断或错误。批次 ${lastReport.trial.batch}`;
  }
  $('compareBtn').onclick = () => {
    const batch = 'ab-' + Date.now().toString(36);
    queue = trials({ batch, feature: $('feature').value, pairs: Number($('pairs').value), tag: tag() });
    batchSize = queue.length;
    stopAfter = false;
    warnings = 0;
    $('logBox').textContent = '';
    continueBatch().catch(onError);
  };
  $('stopAfter').onclick = () => { stopAfter = true; $('stopAfter').disabled = true; };
  function onError(error) {
    if (!$('progress').hidden && $('retry').hidden) {
      queue = [];
      $('stopAfter').disabled = true;
      $('progress').firstElementChild.textContent += ' · 回溯中断，已保存的数据仍可查看';
    }
    status(error.message, true);
    appendLog(error.message);
  }
  function runSelection() {
    executeRun({
      tier: $('tier').value, pipelines: pipes.filter(p => p.checked).map(p => p.value),
      tag: tag(), autoReport: $('autoReport').checked, scenarioFilter: list('scenarios'),
      durationScale: Number(params.get('durationScale')) || 1, seed: Number(params.get('seed')) || 42,
      cold: params.get('cold') === '1', gsseqRegime: params.get('regime') || 'streaming',
      injectFault: params.get('inject') || null, captureCheckpoints: params.get('checkpoints') !== '0',
    }).catch(onError);
  }
  $('runBtn').onclick = runSelection;
  $('retry').onclick = () => {
    setBusy(true);
    save(lastReport).finally(() => setBusy(false)).then(() => {
      if (lastReport.trial) return continueBatch();
    }).catch(onError);
  };
  window.__kernelBench = {
    probeEnv: () => probeEnvironment(harness.gl), run: executeRun, getLastResult: () => lastReport,
  };
  if (autorun) runSelection();
}
try { init(); } catch (error) { status('无法初始化内核测试。' + error.message, true); }

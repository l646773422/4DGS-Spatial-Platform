// Shared by the offscreen harness and opt-in immersive sessions. Only mark a
// run complete (summary.json) after the server acknowledges every data file.
export function deviceName() {
  const ua = navigator.userAgent;
  if (/PicoBrowser/i.test(ua)) return 'pico';
  if (/Quest|Oculus/i.test(ua)) return 'quest';
  return /Android|iPhone|iPad|iPod|Mobile/i.test(ua) ? 'mobile' : 'desktop';
}

async function post(url, body, type = 'application/json') {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 45000);
  try {
    const response = await fetch(url, {
      method: 'POST', headers: { 'Content-Type': type }, body, signal: controller.signal,
    });
    if (!response.ok) throw new Error('HTTP ' + response.status);
    return await response.json();
  } finally {
    clearTimeout(timer);
  }
}

export async function openBenchRun(device, tag) {
  const run = await post('/ar/bench/report/init', JSON.stringify({ device, tag }));
  if (!run.runId || !run.dir) throw new Error('服务器没有返回测试编号');
  return run;
}

export async function saveBenchFile(run, path, data) {
  const url = '/ar/bench/report/' + encodeURIComponent(run.runId) + '/file?path=' + encodeURIComponent(path);
  const ack = data instanceof Uint8Array
    ? await post(url, data, 'image/png')
    : await post(url, JSON.stringify(data));
  if (!ack.saved || ack.runId !== run.runId || ack.path !== path) throw new Error('服务器未确认保存 ' + path);
}

// A retry can overwrite the same numbered files atomically, even if the
// server wrote a file but the browser lost its acknowledgement.
const uploads = new WeakMap();
export async function uploadBenchReportToServer(report, { device = deviceName(), tag = 'run' } = {}) {
  const run = uploads.get(report) ?? await openBenchRun(device, tag);
  uploads.set(report, run);
  const results = [], raw = [];
  for (const { streams, checkpoints, ...result } of report.results) {
    const images = [];
    for (const { pngDataUrl, ...meta } of checkpoints || []) {
      if (pngDataUrl) {
        meta.pngPath = `golden/${result.pipeline}-${result.scenarioId}-${meta.id}.png`;
        await saveBenchFile(run, meta.pngPath, Uint8Array.from(atob(pngDataUrl.split(',')[1]), c => c.charCodeAt(0)));
      }
      images.push(meta);
    }
    results.push({ ...result, checkpoints: images });
    if (streams) raw.push({ pipeline: result.pipeline, scenarioId: result.scenarioId, streams });
  }
  await saveBenchFile(run, 'runs/run-1.json', { runId: run.runId, createdAt: report.createdAt, streams: raw });
  await saveBenchFile(run, 'summary.json', { ...report, results, kind: 'kernel', tag, device, runId: run.runId });
  uploads.delete(report);
  return run;
}

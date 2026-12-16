const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs/promises');
const path = require('node:path');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');

async function main() {
  assert.ok(process.env.MAP_CAMERA_FIXTURE, 'Set MAP_CAMERA_FIXTURE to a case1 Y4M camera fixture');
  const fixture = path.resolve(process.env.MAP_CAMERA_FIXTURE);
  await fs.access(fixture);
  const root = path.resolve(__dirname, '../..');
  const server = spawn(process.env.PYTHON || 'python', ['-B', '-u', '-c',
    "import serve; s=serve.ThreadingHTTPServer(('127.0.0.1',0),serve.Handler); print(s.server_address[1],flush=True); s.serve_forever()"],
  { cwd: root, windowsHide: true, stdio: ['ignore', 'pipe', 'inherit'] });
  let browser;
  try {
    const port = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Test server startup timed out')), 10000);
      server.once('error', reject);
      server.once('exit', code => reject(new Error(`Test server exited ${code}`)));
      server.stdout.once('data', value => { clearTimeout(timer); resolve(Number(value.toString().trim())); });
    });
    assert.ok(port > 0);
    const origin = `http://127.0.0.1:${port}`;
    browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME_EXECUTABLE,
      args: ['--no-sandbox', '--no-proxy-server', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream',
        `--use-file-for-fake-video-capture=${fixture}`] });
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, acceptDownloads: true });
    const requests = [];
    const errors = [];
    page.on('request', request => { if (/^https?:/.test(request.url())) requests.push(request); });
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(origin + '/ar/relocalize/');
    await page.getByText('case1 地图已准备好', { exact: true }).waitFor();
    await page.locator('#start').click();
    await page.waitForFunction(() => mapRelocalization.report()?.firstVisibleMs != null, null, { timeout: 25000 });
    const read = () => page.evaluate(() => mapRelocalization.report());
    const report = await read();
    assert.ok(report.firstMapPoseMs >= report.firstCameraMs);
    assert.ok(report.firstVisibleMs >= report.firstMapPoseMs);
    const firstMatch = report.attempts.findIndex(attempt => attempt.reason === null && attempt.inliers >= 16);
    assert.ok(firstMatch > 0, 'First unmapped frames must be rejected before an in-map pose appears');
    assert.ok(report.attempts.slice(0, firstMatch).every(attempt => attempt.reason));
    assert.equal(await page.locator('#status').textContent(), '已定位 · 方块固定在桌面');
    assert.equal(await page.locator('#run-result').textContent(), '本轮已显示过桌面方块');
    const painted = await page.locator('#view').evaluate(canvas => {
      const pixels = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
      for (let i = 0; i < pixels.length; i += 4) {
        if (pixels[i] === 214 && pixels[i + 1] === 255 && pixels[i + 2] === 154) return true;
      }
      return false;
    });
    assert.ok(painted, 'The cube must paint into the actual camera canvas');
    await page.waitForFunction(() => !document.querySelector('#status').textContent.includes('方块固定'), null, { timeout: 18000 });
    assert.equal(await page.locator('#run-result').textContent(), '本轮已显示过桌面方块');
    await page.evaluate(() => { window.testCameraTracks = document.querySelector('video').srcObject.getTracks(); });
    await page.locator('#stop').click();
    assert.ok(await page.evaluate(() => testCameraTracks.every(track => track.readyState === 'ended')));
    assert.equal(await page.locator('#status').textContent(), '相机已停止');
    assert.equal(await page.locator('#run-result').textContent(), '本轮已显示过桌面方块');
    const download = page.waitForEvent('download');
    await page.locator('#save').click();
    assert.equal((await download).suggestedFilename(), '4dgs-case1-live.json');
    const alias = await page.request.get(origin + '/4dgs/relocalize/');
    assert.equal(alias.status(), 200);
    assert.equal(await page.locator('header a').getAttribute('href'), '../?experience=ar&content=cube');
    assert.deepEqual(errors, []);
    assert.ok(requests.every(request => request.method() === 'GET' && request.url().startsWith(origin + '/')));
    assert.ok(requests.every(request => !request.url().includes('/vendor/xr/')));
    const finalReport = await read();
    const output = path.join(root, 'test-results', 'case1-live-camera-replay.json');
    await fs.mkdir(path.dirname(output), { recursive: true });
    await fs.writeFile(output, JSON.stringify({ ...finalReport, input: 'recorded frames through Chromium camera' }, null, 2));
    console.log(JSON.stringify({ firstCameraMs: report.firstCameraMs, firstMapPoseMs: report.firstMapPoseMs,
      firstVisibleMs: report.firstVisibleMs, firstMatch: report.attempts[firstMatch], videoSize: report.videoSize, output }));
  } finally {
    await browser?.close();
    server.kill();
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });

// Browser entry, real LAN report endpoints, and opt-in immersive sampling.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { run } = require('../stages/studio-test.cjs');
const { mockXR } = require('./test-xr-check-ui.cjs');
const { inspectSession } = require('../bench/bench-xr.cjs');

run('bench-manual', async ({ page, origin, root, file, requests }) => {
  const read = name => JSON.parse(fs.readFileSync(name, 'utf8'));
  const dir = id => {
    assert.match(id, /^[\w-]+$/);
    return path.join(root, 'test-results', 'bench', id);
  };
  await page.goto(origin + '/ar/home/');
  await page.click('.utility-links a[href="../bench/"]');
  await page.waitForSelector('#runBtn:enabled');
  assert.equal(await page.isChecked('#autoReport'), true);
  assert.equal(await page.inputValue('#tier'), 'smoke');
  assert.ok(!requests.some(url => url.includes('/bench-assets/')), 'Assets must load on demand');
  await page.click('#tuning summary');
  await page.selectOption('#opt-mip', 'on');
  await page.selectOption('#opt-cadence', 'off');
  assert.match(await page.getAttribute('#xrBench','href'), /mip=on.*cadence=off/);
  await page.click('#defaults');
  assert.doesNotMatch(await page.getAttribute('#xrBench','href'), /mip|cadence/);
  for (const width of [390, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await page.screenshot({ path: file('entry-' + width + '.png'), fullPage: true });
  }

  await page.goto(origin + '/ar/bench/?scenarios=micro-render-pass&durationScale=0.1&radix=off&visibility=off&shHalf=off&adaptive=off&mip=on');
  let rejected, offline = false;
  await page.route('**/ar/bench/report/**', route => {
    const url = new URL(route.request().url());
    if (offline) return route.fulfill({ status: 200, json: { saved: false } });
    if (!rejected && url.searchParams.get('path')?.startsWith('golden/')) {
      rejected = dir(url.pathname.split('/').at(-2));
      return route.fulfill({ status: 200, json: { saved: false } });
    }
    return route.continue();
  });
  const tag = '自动验收-手动入口';
  await page.fill('#tag', tag);
  await page.click('#runBtn:enabled');
  await page.waitForSelector('#runBtn:enabled', { timeout: 60000 });
  assert.ok(rejected, await page.innerText('#status'));
  assert.ok(!fs.existsSync(path.join(rejected, 'summary.json')));
  assert.match(await page.innerText('#status'), /尚未保存完整/);
  await page.fill('#tag', '自动验收-转头');
  await page.click('#retry');
  await page.waitForFunction(() => window.__kernelBench.getLastResult()?.serverUpload);
  const kernel = dir(await page.evaluate(() => __kernelBench.getLastResult().serverUpload.runId));
  assert.equal(kernel, rejected, 'Retry writes to the original run');
  const result = read(path.join(kernel, 'summary.json'));
  assert.equal(result.kind, 'kernel');
  assert.equal(result.features.radix, false);
  assert.equal(result.features.visibility, false);
  assert.equal(result.results[0].effective.mip, true);
  assert.equal(result.coldStarts[0].shHalf, false);
  assert.equal(result.tag, tag);
  assert.equal(read(path.join(kernel, 'runs/run-1.json')).streams.length, 1);
  const cp = result.results[0].checkpoints[0];
  assert.equal(cp.settled, true);
  assert.deepEqual(cp.hardFailures, []);
  assert.ok(fs.statSync(path.join(kernel, cp.pngPath)).size > 1000);
  assert.ok(!cp.pngDataUrl);

  await page.click('#compare summary');
  await page.selectOption('#feature', 'handCache');
  await page.click('#compareBtn');
  await page.waitForFunction(() => document.querySelector('#progress').textContent.includes('回溯结束'),
    null, { timeout: 90000 });
  const pair = await page.evaluate(() => {
    const r = __kernelBench.getLastResult();
    return [r.trial, r.features, r.results.find(s => s.withHand)?.metrics.reuseSortRightEyeRate];
  });
  assert.equal(pair[0].side, 'B');
  assert.equal(pair[1].radix, true, 'An isolated A/B should ignore manual overrides');
  assert.equal(pair[2], 1);
  await page.selectOption('#feature', 'shHalfFtc');
  await page.selectOption('#pairs', '5');
  await page.click('#compareBtn');
  await page.click('#stopAfter');
  await page.waitForFunction(() => document.querySelector('#progress').textContent.includes('已停止'),
    null, { timeout: 60000 });
  const stopped = await page.evaluate(() => __kernelBench.getLastResult().serverUpload.runId);
  const formal = read(path.join(dir(stopped),'summary.json'));
  assert.equal(formal.features.shHalf, false);
  assert.equal(formal.trial.pairs, 5);
  assert.equal(formal.trial.side, 'A');
  assert.deepEqual(formal.results.map(r=>r.scenarioId), ['canary-start','core-stereo','canary-end']);
  assert.ok(formal.results.every(r=>r.warmup.warmupMs >= 2000 && r.warmup.warmupFrames >= 30));

  await page.addInitScript(mockXR);
  await page.addInitScript(() => {
    const pose = [1,0,0,0,0,1,0,0,0,0,1,0,0,0,-2.5,1];
    localStorage.setItem('4dgs-xr-vr-scene', JSON.stringify({
      version: 1, effects: { entrance: 'gather', exit: 'ash' }, tables: [], objects: [], consoles: [],
      motions: [{ asset: 'id01', pose, height: 1.6, yaw: 0, onFloor: true }],
    }));
  });
  await page.route('**/ar/report', r => r.fulfill({ status: 201, json: { saved: true, id: 'mock' } }));
  await page.click('#xrBench');
  await page.waitForSelector('#start-vr:enabled');
  const first = page.waitForResponse(r => new URL(r.url()).searchParams.get('path') === 'runs/frames-0001.json',
    { timeout: 60000 });
  await page.click('#start-vr');
  await page.waitForFunction(() => window.xrAssets.host.renderer?.motionFrames?.[0]?.actor.renderer.drawnFrames > 8);
  await page.evaluate(() => {
    let n = 0;
    window.turn = setInterval(() => fakeXR.viewerYaw = .4 * Math.sin(++n / 4), 35);
  });
  const xr = dir((await (await first).json()).runId);
  assert.ok(fs.existsSync(path.join(xr, 'session.json')));
  assert.ok(!fs.existsSync(path.join(xr, 'summary.json')));
  assert.deepEqual(inspectSession(xr).issues, ['incomplete-upload']);
  offline = true;
  const frames = await page.evaluate(() => xrAssets.host.state.current.frames);
  await page.waitForFunction(n => xrAssets.host.state.current.frames > n + 5, frames);
  await page.evaluate(() => { clearInterval(window.turn); return xrAssets.host.stop(); });
  await page.waitForSelector('#benchResults button');
  assert.ok(!fs.existsSync(path.join(xr, 'summary.json')));
  offline = false;
  await page.click('#benchResults button');
  await page.waitForFunction(() => document.querySelector('#benchResults').textContent.includes('报告已保存到'));
  assert.ok(await page.locator('#benchResults').evaluate(el => el.getBoundingClientRect().top >= 0));
  const summary = read(path.join(xr, 'summary.json'));
  assert.equal(summary.kind, 'webxr');
  assert.equal(summary.features.adaptive, false);
  assert.equal(summary.features.radix, false);
  assert.equal(summary.features.mip, true);
  assert.equal(summary.tag, '自动验收-转头');
  assert.equal(summary.errors, 0);
  assert.equal(summary.incompleteStereo, 0);
  assert.ok(summary.files.length >= 2);
  assert.ok(summary.playback.intervals > 0 && summary.turning.intervals > 0);
  const rows = summary.files.flatMap(name => {
    const chunk = read(path.join(xr, name));
    assert.ok(!chunk.columns.some(key => /pose|matrix|joint|fileName/i.test(key)));
    assert.ok(chunk.rows.every(row => row.length === chunk.columns.length));
    return chunk.rows;
  });
  assert.equal(rows.length, summary.frames);
  const reviewed = inspectSession(xr, true);
  assert.equal(reviewed.frames, summary.frames);
  assert.equal(reviewed.turning.intervals, summary.turning.intervals);
  assert.ok(reviewed.issues.includes('not-pico'), 'Mock XR cannot provide device acceptance');
  assert.ok(!reviewed.issues.includes('no-turns'));
  assert.ok(!reviewed.issues.includes('frame-count'));
  await page.screenshot({ path: file('saved.png') });
  await page.click('.header-actions .back-link');
  await page.selectOption('#fixture', 'near');
  await page.click('#tuning summary');
  await page.click('#defaults');
  await page.click('#xrBench');
  await page.click('#start-ar:enabled');
  await page.waitForFunction(() => window.xrAssets.host.renderer?.motionFrames?.[0]?.actor.renderer.drawnFrames > 12);
  const fixture = await page.evaluate(() => ({
    planes: fakeXR.requests.at(-1).optional.includes('plane-detection'),
    frame: xrAssets.host.renderer.motionFrames[0].position,
    saved: JSON.parse(localStorage.getItem('4dgs-xr-vr-scene')).motions[0].pose[14],
  }));
  assert.ok(!fixture.planes);
  assert.ok(Math.abs(fixture.frame[2] + 1.1) < .01);
  assert.equal(fixture.saved, -2.5);
  await page.evaluate(() => xrAssets.host.stop());
  await page.waitForFunction(() => document.querySelector('#benchResults').textContent.includes('报告已保存到'));
  const start = requests.length;
  await page.goto(origin + '/ar/xr/');
  await page.waitForSelector('#start-vr:enabled');
  assert.ok(!requests.slice(start).some(u => u.includes('/bench/')), 'Ordinary XR loads no bench modules');
  console.log('PASS manual bench', result.runId, summary.runId, summary.frames, 'XR frames');
}).catch(error => { console.error(error); process.exitCode = 1; });

const assert = require('node:assert/strict');
const { mkdirSync, writeFileSync } = require('node:fs');
const path = require('node:path');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const { mockXR } = require('./test-xr-check-ui.cjs');
const { openDiagnostics } = require('./ar-test-helpers.cjs');

const origin = process.env.TEST_ORIGIN || 'http://localhost:8765';
const output = path.resolve(__dirname, '../../test-results/viewer-quality-effects');
mkdirSync(output, { recursive: true });

async function waitForModel(page, model) {
  await page.waitForFunction(model => {
    const { state, quality } = offlinePlayer;
    return state.error || (state.ready && quality.model === model);
  }, model, { timeout: 90000 });
  assert.equal(await page.evaluate(() => offlinePlayer.state.error), null);
}

async function captureDraw(page, matches, action) {
  await page.evaluate(matches => {
    const renderer = offlinePlayer.renderer;
    const draw = renderer.draw;
    window.samplePending = new Promise(resolve => {
      renderer.draw = function (...args) {
        draw.apply(this, args);
        const { shape, effect, progress, trailSeconds } = args[4];
        if (shape !== matches.shape || effect !== matches.effect ||
            progress < (matches.progress ?? 0) || Boolean(trailSeconds) !== Boolean(matches.trail)) return;
        renderer.draw = draw;
        resolve(this.canvas.toDataURL());
      };
    });
  }, matches);
  await action();
  const dataUrl = await page.evaluate(() => Promise.race([
    window.samplePending,
    new Promise((_, reject) => setTimeout(() => reject(new Error('No matching draw')), 7000)),
  ]));
  return Buffer.from(dataUrl.split(',')[1], 'base64');
}

async function testWeb(page) {
  const mediaRequests = [];
  page.on('request', request => {
    if (request.url().endsWith('/model.ftc')) mediaRequests.push(request.url());
  });
  await page.goto(origin + '/?quality=high&modelQuality=high');
  await waitForModel(page, 'high');
  await page.evaluate(() => {
    offlinePlayer.setPlaying(false);
    offlinePlayer.seek(1.25);
    window.originalSequence = offlinePlayer.resident;
  });
  const inspect = () => page.evaluate(() => ({
    time: offlinePlayer.state.time,
    playing: offlinePlayer.state.playing,
    width: offlinePlayer.camera().viewportWidth,
    eye: offlinePlayer.camera().eye,
    counts: offlinePlayer.resident.entries.map(entry => entry.live.count),
    sh: offlinePlayer.resident.entries.map(entry => entry.live.shCoeffs),
    sortHz: offlinePlayer.quality.sortHz,
  }));
  const high = await inspect();
  await page.selectOption('#quality', 'fast');
  const reducedResolution = await inspect();
  assert.ok(reducedResolution.width < high.width);
  assert.deepEqual({ ...reducedResolution, width: high.width }, high);
  assert.equal(await page.evaluate(() => window.originalSequence === offlinePlayer.resident), true);
  const models = { high };
  for (const model of ['low', 'medium', 'high']) {
    await page.selectOption('#modelQuality', model);
    await waitForModel(page, model);
    models[model] = await inspect();
    assert.equal(models[model].width, reducedResolution.width);
    assert.equal(models[model].time, high.time);
    assert.equal(models[model].playing, false);
    assert.deepEqual(models[model].eye, high.eye);
  }
  assert.ok(models.low.counts.every((count, index) => count < models.medium.counts[index] &&
    models.medium.counts[index] < models.high.counts[index]));
  assert.ok(models.low.sh.every(count => count === 0));
  assert.ok(models.medium.sh.every((count, index) => count === Math.min(3, models.high.sh[index])));
  assert.ok(models.high.sh.some(count => count > 0));
  assert.equal(mediaRequests.length, 1);

  await page.evaluate(() => {
    const renderer = offlinePlayer.renderer;
    const prepare = renderer.prepareResident;
    renderer.prepareResident = () => {
      renderer.prepareResident = prepare;
      throw new Error('Simulated GPU upload failure');
    };
  });
  await page.selectOption('#modelQuality', 'low');
  await waitForModel(page, 'high');
  assert.equal(await page.locator('#modelQuality').inputValue(), 'high');
  assert.equal(await page.locator('#status').textContent(), '切换失败，已恢复模型画质');
  assert.deepEqual(await inspect(), models.high);
  assert.equal(mediaRequests.length, 1);

  await page.locator('#effects summary').click();
  await page.waitForFunction(() => document.querySelector('#perf').textContent.startsWith('Paused'));
  await page.screenshot({ path: path.join(output, 'controls.png') });
  const baseline = await captureDraw(page, { shape: 0, effect: 0 },
    () => page.evaluate(() => offlinePlayer.seek(1.25)));
  const changed = [];
  const presets = await page.locator('#splatEffect option').evaluateAll(options => options.map(option => option.value));
  for (const [effect, name] of presets.entries()) {
    if (name === 'normal') continue;
    const frame = await captureDraw(page, { shape: 0, effect, progress: .4 },
      () => page.selectOption('#splatEffect', name));
    assert.notDeepEqual(frame, baseline, name + ' should change the rendered frame');
    changed.push(name);
    if (name === 'waves') writeFileSync(path.join(output, 'waves.png'), frame);
  }
  await page.selectOption('#splatEffect', 'normal');
  for (const [index, name] of ['ring', 'polygon'].entries()) {
    const frame = await captureDraw(page, { shape: index + 1, effect: 0 },
      () => page.selectOption('#splatShape', name));
    assert.notDeepEqual(frame, baseline, name + ' should change the rendered frame');
    writeFileSync(path.join(output, name + '.png'), frame);
  }
  await page.selectOption('#splatShape', 'gaussian');
  await page.check('#splatTrail');
  await captureDraw(page, { shape: 0, effect: 0, trail: true }, () => page.locator('#play').click());
  await captureDraw(page, { shape: 0, effect: 0 }, () => page.locator('#play').click());

  await page.selectOption('#quality', 'auto');
  const autoWidth = await page.evaluate(() => {
    const schedule = window.requestAnimationFrame.bind(window);
    window.requestAnimationFrame = callback => setTimeout(() => schedule(callback), 45);
    offlinePlayer.setPlaying(true);
    return offlinePlayer.camera().viewportWidth;
  });
  await page.waitForFunction(width => offlinePlayer.quality.scale < 1 &&
    document.querySelector('#canvas').width < width, autoWidth, { timeout: 12000 });

  return { models: Object.fromEntries(Object.entries(models).map(([name, { counts, sh }]) => [name, { counts, sh }])),
    effects: changed, resolution: [reducedResolution.width, high.width] };
}

async function testAR(page) {
  await page.goto(origin + '/ar/?experience=ar&content=id01');
  await page.click('#preview');
  await page.waitForFunction(() => arPrototype.state.actor?.ready, null, { timeout: 90000 });
  const full = await page.evaluate(() => arPrototype.actor.resident.entries[0].live.count);
  await openDiagnostics(page);
  await page.selectOption('#modelQuality', 'low');
  await page.waitForFunction(() => {
    const actor = arPrototype.state.actor;
    return actor?.ready && actor.modelQuality === 'low';
  }, null, { timeout: 90000 });
  const reduced = await page.evaluate(() => arPrototype.actor.resident.entries[0].live.count);
  assert.ok(reduced < full);
}

async function testXR(page) {
  await page.addInitScript(mockXR);
  await page.goto(origin + '/ar/xr/player.html');
  await page.waitForFunction(() => !document.getElementById('start').disabled);
  await page.selectOption('#modelQuality', 'low');
  await page.selectOption('#quality', '0.5');
  await page.click('#start');
  await page.waitForFunction(() => xrPlayer.state.asset.ready, null, { timeout: 90000 });
  assert.equal(await page.evaluate(() => xrPlayer.state.asset.modelQuality), 'low');
  assert.equal(await page.evaluate(() => xrPlayer.host.options.renderScale), .5);
  assert.equal(await page.locator('#modelQuality').isDisabled(), true);
}

(async () => {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME_EXECUTABLE });
  try {
    const errors = [];
    async function run(test) {
      const page = await browser.newPage({ viewport: { width: 640, height: 720 }, deviceScaleFactor: 2 });
      page.on('pageerror', error => errors.push(error.message));
      try { return await test(page); } finally { await page.close(); }
    }
    const web = await run(testWeb);
    await run(testAR);
    await run(testXR);
    assert.deepEqual(errors, []);
    console.log(JSON.stringify({ result: 'PASS', web, ar: 'preview', xr: 'mock session' }, null, 2));
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });

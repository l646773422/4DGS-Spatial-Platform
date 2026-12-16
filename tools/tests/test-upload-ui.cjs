// PLAYWRIGHT_MODULE and CHROME_EXECUTABLE can point to an existing local install.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {chromium} = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const {tapSurface} = require('./ar-test-helpers.cjs');
const origin = process.env.TEST_ORIGIN || 'http://127.0.0.1:8765';
const asset = process.argv[2];
if (!asset) throw new Error('Usage: node tools/test-upload-ui.cjs /path/to/model.ftc');
const output = path.resolve(__dirname, '../../test-results/uploads');
fs.mkdirSync(output, {recursive: true});

(async () => {
  const browser = await chromium.launch({headless: true, executablePath: process.env.CHROME_EXECUTABLE});
  const errors = [];
  try {
    const page = await browser.newPage({viewport: {width: 1280, height: 900}});
    page.setDefaultTimeout(180000);
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(origin + '/ar/upload/');
    assert.equal(await page.evaluate(async()=>{const response=await fetch('../api/uploads');return (await response.json()).enabled;}),true,'Start serve.py with --enable-uploads for the optional upload UI regression');
    await page.waitForFunction(() => document.querySelector('#submit').textContent === '上传并共享');
    await page.locator('#file').setInputFiles({name: 'fake.ftc', mimeType: 'application/octet-stream', buffer: Buffer.from('not a real FTC file')});
    await page.click('#submit');
    await page.locator('#error').filter({hasText: '文件不是 FTC1'}).waitFor();
    await page.locator('#file').setInputFiles(asset);
    const responsePromise = page.waitForResponse(response => response.url().endsWith('/api/uploads') && response.request().method() === 'POST', {timeout: 180000});
    await page.click('#submit');
    const response = await responsePromise;
    assert.ok([200, 201].includes(response.status()), `HTTP ${response.status()}`);
    await page.locator('#result').waitFor();
    assert.equal(await page.locator('#resultTitle').textContent(), path.basename(asset, '.ftc'));
    const shareUrl = await page.locator('#shareUrl').inputValue();
    const item = await page.evaluate(async share => {
      const catalog = await (await fetch('../content/catalog.json')).json();
      return catalog.items.find(item => item.id === new URL(share).searchParams.get('content'));
    }, shareUrl);
    const result = {item};
    assert.equal(new URL(shareUrl).searchParams.get('content'), result.item.id);
    await page.screenshot({path: path.join(output, 'uploaded-desktop.png'), fullPage: true});
    await page.setViewportSize({width: 390, height: 844});
    await page.screenshot({path: path.join(output, 'uploaded-mobile.png'), fullPage: true});
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);

    // A separate browser context has no uploader cookies, local storage or cache.
    const viewer = await browser.newContext({viewport: {width: 1280, height: 1000}});
    const other = await viewer.newPage();
    other.setDefaultTimeout(180000);
    other.on('pageerror', error => errors.push(error.message));
    await other.goto(shareUrl);
    await other.waitForFunction(() => window.arPrototype?.catalog);
    assert.equal(await other.locator('#content').inputValue(), result.item.id);
    await other.click('#preview');
    await other.waitForFunction(() => arPrototype.state.actor?.ready || arPrototype.state.actor?.error, null, {timeout: 180000});
    const metrics = await other.evaluate(() => structuredClone(arPrototype.state.actor));
    assert.equal(metrics.error, null);
    assert.equal(metrics.duration, result.item.duration);
    assert.equal(await other.evaluate(() => arPrototype.actor.resident.entries.length), result.item.segmentCount);
    await tapSurface(other,'floor');await other.click('#place');
    await other.waitForFunction(() => arPrototype.state.actor.drawnFrames > 5 && arPrototype.state.actor.points > 0);
    const config = await other.evaluate(() => arPrototype.actor.config);
    const {validateActorConfig} = await import('../../ar/content.js');
    validateActorConfig(config);
    await other.screenshot({path: path.join(output, 'shared-preview.png')});
    await other.evaluate(() => { const last=arPrototype.actor.sequence.segments.at(-1);arPrototype.actor.playing = false; arPrototype.actor.seek(last.start+last.duration*.5); });
    await other.waitForFunction(() => arPrototype.state.actor.segment === arPrototype.actor.sequence.segments.length-1);
    await other.screenshot({path: path.join(output, 'shared-preview-last-segment.png')});
    await viewer.close();

    // Re-uploading from the UI is idempotent and retains the same share URL.
    await page.click('#submit');
    await page.locator('#status').filter({hasText: '这份文件已在内容库中'}).waitFor();
    assert.equal(await page.locator('#shareUrl').inputValue(), shareUrl);
    assert.deepEqual(errors, []);
    console.log(JSON.stringify({result: 'PASS',shareUrl, metrics, sourceUp: config.sourceUp, screenshots: output}, null, 2));
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });

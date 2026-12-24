'use strict';
const assert = require('node:assert/strict');
const {spawn, execFileSync} = require('node:child_process');
const {createHash} = require('node:crypto');
const {once} = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {createInterface} = require('node:readline');
const {chromium} = require(process.env.PLAYWRIGHT_MODULE || 'playwright');

const root = path.resolve(__dirname, '../..');
const out = path.join(os.tmpdir(), 'gsseq-viewer');
fs.mkdirSync(out, {recursive:true});
const file = name => path.join(out, name);

// A moving helix, stored as little-endian SH0 splats with unequal frame sizes.
function ply(n, phase, lowAlphaHalf = false) {
 const fields = 'x y z f_dc_0 f_dc_1 f_dc_2 opacity scale_0 scale_1 scale_2 rot_0 rot_1 rot_2 rot_3';
 const header = ['ply', 'format binary_little_endian 1.0', 'element vertex ' + n,
  ...fields.split(' ').map(k => 'property float ' + k), 'end_header', ''].join('\n');
 const data = Buffer.alloc(n * 14 * 4);
 let pos = 0;
 for (let i = 0; i < n; i++) {
  const t = i / n, a = t * 15 + phase;
  // When lowAlphaHalf is set, upper half has sigmoid(-2.2) ~= 0.100 so 0.12 filter cuts 50% visibly.
  const opa = lowAlphaHalf && i >= n / 2 ? -2.2 : 4;
  for (const v of [.4 * Math.cos(a), t * 1.6, .4 * Math.sin(a), 1, .5, -.8, opa, -3, -3, -3, 1, 0, 0, 0]) {
   data.writeFloatLE(v, pos);
   pos += 4;
  }
 }
 return Buffer.concat([Buffer.from(header), data]);
}

function fixture() {
 const counts = [500, 980, 710, 600, 640];
 const parts = counts.map(ply);
 const prefix = Buffer.alloc(1024, 32);
 prefix.write('GSEQ');
 prefix.writeUInt32LE(prefix.length - 8, 4);
 let offset = prefix.length;
 const frames = parts.map((p, i) => {
  const frame = {offset, byteLength:p.length, points:counts[i], sourceFrame:10 + 2 * i};
  offset += p.length;
  return frame;
 });
 prefix.write(JSON.stringify({version:1, codec:'ply', fps:25, frames}), 8);
 return Buffer.concat([prefix, ...parts]);
}

function header(name) {
 const fd = fs.openSync(name, 'r');
 try {
  const prefix = Buffer.alloc(8);
  fs.readSync(fd, prefix);
  assert.equal(prefix.toString('ascii', 0, 4), 'GSEQ');
  const data = Buffer.alloc(prefix.readUInt32LE(4));
  fs.readSync(fd, data);
  return JSON.parse(data.toString());
 } finally { fs.closeSync(fd); }
}

function findAsset(name) {
 const dirs = [process.env.GSSEQ_DIST, path.join(root, 'dist')];
 try {
  const common = execFileSync('git', ['rev-parse', '--git-common-dir'], {
   cwd:root, encoding:'utf8', stdio:['ignore', 'pipe', 'ignore'],
  }).trim();
  dirs.push(path.resolve(root, common, '../dist'));
 } catch { /* A packaged checkout need not have Git metadata. */ }
 return dirs.filter(Boolean).map(dir => path.join(dir, name)).find(p => fs.existsSync(p));
}

async function test(browser, {origin, wifi, static:standalone, library}) {
 const data = fixture(), tiny = file('tiny.gsseq');
 fs.writeFileSync(tiny, data);
 const indexed = path.join(library, 'local-media/sequences/mini');
 fs.mkdirSync(indexed, {recursive:true});
 fs.writeFileSync(path.join(indexed, 'actor.gsseq'), data);
 fs.writeFileSync(path.join(indexed, 'manifest.json'), JSON.stringify({
  version:1, codec:'ply', bytes:data.length, sha256:createHash('sha256').update(data).digest('hex'),
 }));

 const page = await browser.newPage({viewport:{width:1440, height:900}});
 const errors = [], ranges = [];
 page.on('pageerror', e => errors.push(e.message));
 page.on('console', m => {
  if (m.type() === 'error' || /GL_INVALID|WebGL: INVALID|CONTEXT_LOST/.test(m.text())) errors.push(m.text());
 });
 page.on('request', req => {
  const url = new URL(req.url());
  if (![origin, wifi, standalone].includes(url.origin) || req.method() !== 'GET') errors.push(req.url());
 });
 page.on('response', res => {
  if (res.url().endsWith('.gsseq')) ranges.push(res.status());
  if (res.status() >= 400 && res.url() !== standalone + '/api/local-media') errors.push(res.url());
 });
 // Count live GPU allocations across reloads, including both accumulation paths.
 await page.addInitScript(() => {
  const proto = WebGL2RenderingContext.prototype;
  window.live = {};
  for (const type of ['Buffer','Texture','VertexArray','Framebuffer','Renderbuffer','Program']) {
   const objects = new Set();
   for (const op of ['create', 'delete']) {
    const key = op + type, original = proto[key];
    proto[key] = function(...args) {
     const result = original.apply(this, args);
     if (op === 'create') objects.add(result);
     else objects.delete(args[0]);
     window.live[type] = objects.size;
     return result;
    };
   }
  }
 });
 const text = id => page.locator('#' + id).textContent();
 const value = async id => Number((await text(id)).replaceAll(',', ''));
 const wait = (id, expected) => page.waitForFunction(([id, v]) => {
  const notice = document.getElementById('notice');
  if (notice && !notice.hidden && !notice.textContent.startsWith('正在')) throw Error(notice.textContent);
  return document.getElementById(id)?.textContent === String(v);
 }, [id, expected]);
 const ready = async (i = 1) => {
  await wait('index', i);
  await page.waitForFunction(() => ['Float','Direct','Direct（回退）'].includes(document.getElementById('actual').textContent));
  await wait('error', '0x0000');
 };
 const shot = name => page.screenshot({path:file(name + '.png'), fullPage:true});
 const check = async () => {
  assert.deepEqual(errors, []);
  assert.equal(await page.evaluate(() => document.querySelector('#view').getContext('webgl2').getError()), 0);
  await wait('error', '0x0000');
 };
 async function pixels() {
  await page.uncheck('#grid');
  const result = await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => {
   const c = document.querySelector('#view'), gl = c.getContext('webgl2');
   const buf = new Uint8Array(c.width * c.height * 4);
   gl.readPixels(0, 0, c.width, c.height, gl.RGBA, gl.UNSIGNED_BYTE, buf);
   let changed = 0, moment = 0;
   for (let i = 0; i < buf.length; i += 4) {
    if (Math.abs(buf[i] - buf[0]) + Math.abs(buf[i+1] - buf[1]) + Math.abs(buf[i+2] - buf[2]) > 60) {
     changed++;
     moment += i;
    }
   }
   resolve({changed, moment, color:[...buf.slice(0, 3)]});
  })));
  assert.ok(result.changed > 1000, JSON.stringify(result));
  return result;
 }

 async function verify(name) {
  const h = header(name), n = h.frames.length;
  await page.setInputFiles('#file', name);
  await ready();
  assert.equal(await text('codec'), 'v' + h.version + ' · ' + h.codec);
  assert.equal(await value('total'), n);
  const sorted = h.frames.map(f => f.points).sort((a,b) => a-b);
  const stats = {min:sorted[0], max:sorted.at(-1), median:(sorted[n>>1] + sorted[(n-1)>>1]) / 2,
   p95:sorted[Math.ceil(n * .95)-1], over:sorted.filter(p => p > 150000).length};
  for (const [id, v] of Object.entries(stats)) assert.equal(await value(id), v, id);
  assert.ok(Math.abs(await value('mean') - sorted.reduce((a,b) => a+b) / n) <= .051);
  assert.equal((await page.getAttribute('#curve', 'd')).split('L').length, n);
  assert.equal(await value('points'), h.frames[0].points);
  assert.ok(await value('visible') > 0);
  await shot('v' + h.version + '-front');
  const first = await pixels();
  assert.deepEqual(first.color, [11,17,23]);
  console.log(path.basename(name), n, stats, first.changed, 'foreground pixels');
  if (h.version === 2) {
   assert.equal(n, 250);
   assert.equal(h.codec, 'sog-quantized');
   assert.equal(await page.isVisible('#filter'), true);
  }
  const box = await page.locator('#view').boundingBox();
  await page.mouse.move(box.x + 300, box.y + 230);
  await page.mouse.down();
  await page.mouse.move(box.x + 425, box.y + 250, {steps:8});
  await page.mouse.up();
  assert.notEqual((await pixels()).moment, first.moment);
  await page.click('[data-color="#e6ebf0"]');
  await page.selectOption('#path', 'direct');
  await wait('actual', 'Direct');
  assert.deepEqual((await pixels()).color, [230,235,240]);
  await page.click('#next');
  await wait('index', 2);
  await page.keyboard.press('ArrowLeft');
  await wait('index', 1);
  await page.click('#peak');
  await wait('index', 1 + h.frames.findIndex(f => f.points === stats.max));
  assert.equal(await value('points'), stats.max);
  await shot('v' + h.version + '-peak');
  await page.click('[data-view="reset"]');
  await page.click('[data-color="#0b1117"]');
  await page.selectOption('#path', 'float');
  await wait('actual', 'Float');
  await page.locator('#chart').click({position:{x:0, y:20}});
  await wait('index', 1);
  await page.locator('#timeline').press('End');
  await wait('index', n);
  assert.equal(await value('source'), h.frames.at(-1).sourceFrame);
  await page.selectOption('#rate', '15');
  await page.uncheck('#loop');
  await page.click('#play');
  await page.waitForSelector('#play[aria-label="暂停"]');
  await page.waitForFunction(n => Number(document.getElementById('index').textContent) < n, n);
  await page.keyboard.press('Space');
  await page.waitForSelector('#play[aria-label="播放"]');
  if (h.version === 2) {
   await page.selectOption('#rate', '0');
   await page.locator('#timeline').press('Home');
   await wait('index', 1);
   await page.click('#play');
   await page.waitForFunction(n => {
    const index = Number(document.getElementById('index').textContent);
    return index === n && document.getElementById('play').getAttribute('aria-label') === '播放';
   }, n, {timeout:90000});
   await shot('v2-end');
   await page.selectOption('#rate', '15');
  }
  await page.check('#loop');
  if (h.version === 2) {
   await page.locator('#timeline').evaluate(slider => {
    for (const index of [200, 60, 3, 175, 110]) {
     slider.value = index;
     slider.dispatchEvent(new Event('input'));
    }
   });
   await wait('index', 111);
   await page.click('#peak');
   await wait('index', 10);
   // Verify budget visual-contribution pruning on real 272k peak frame -> 120,000 pts + custom 95,000 pts
   await page.click('#budgetPresets button[data-budget="120000"]');
   await wait('alphaValue', '≤ 12 万');
   await wait('alphaKept', '120,000');
   await page.waitForFunction(() => /^\d+\.\d{2} dB$/.test(document.getElementById('metricPsnr')?.textContent || ''));
   const budPsnr = parseFloat(await text('metricPsnr'));
   const budSsim = parseFloat(await text('metricSsim'));
   assert.ok(budPsnr > 35 && budPsnr < 70, 'budget PSNR out of range: ' + budPsnr);
   assert.ok(budSsim > 0.95 && budSsim < 1, 'budget SSIM out of range: ' + budSsim);
   await page.fill('#budgetInput', '95000');
   await wait('alphaKept', '95,000');
   await page.click('#budgetPresets button[data-budget="0"]');
   await wait('alphaValue', '不限');
   await page.check('#filter');
   await page.waitForSelector('#filter:enabled');
   await wait('index', 10);
   await pixels();
  }
  await page.check('#grid');
  await check();
 }

 try {
  await page.goto(origin + '/ar/home/');
  await page.click('.utility-bar a[href="../viewer/"]');
  await page.waitForURL(origin + '/ar/viewer/');
  await page.waitForSelector('#media:visible');
  await shot('empty');
  await verify(tiny);
  const real = findAsset('LatinSolo_Cropped_v2.gsseq');
  if (real) await verify(real);
  else console.log('No LatinSolo_Cropped_v2.gsseq, synthetic v1 only');
  for (const name of (process.env.GSSEQ_EXTRA || '').split(path.delimiter).filter(Boolean)) {
   const h = header(name);
   await page.setInputFiles('#file', name);
   await ready();
   assert.equal(await text('codec'), 'v' + h.version + ' · ' + h.codec);
   if (h.version === 3) assert.ok(await value('anchors') > 0);
   await pixels();
   await shot('v' + h.version + '-extra');
   console.log(path.basename(name), await text('sh'), await text('anchors'));
   await check();
  }
  await page.setInputFiles('#file', {name:'frame007.ply', mimeType:'application/octet-stream', buffer:ply(812, 1, true)});
  await ready();
  await wait('max', '812');
  await wait('source', 7);
  assert.equal(await value('alphaKept'), 812);
  const fullAlphaPx = await pixels();
  await page.click('#filterModeAlpha');
  await page.fill('#alphaInput', '0.35');
  await wait('alphaValue', '≥ 0.350');
  await wait('alphaKept', '406');
  await page.click('#alphaPresets button[data-alpha="0.12"]');
  await wait('alphaValue', '≥ 0.120');
  await wait('alphaKept', '406');
  await page.waitForFunction(() => /^\d+\.\d{2} dB$/.test(document.getElementById('metricPsnr')?.textContent || ''));
  const cutPsnr = parseFloat(await text('metricPsnr'));
  const cutSsim = parseFloat(await text('metricSsim'));
  assert.ok(cutPsnr > 5 && cutPsnr < 60, 'unexpected PSNR: ' + cutPsnr);
  assert.ok(cutSsim > 0 && cutSsim < 1, 'unexpected SSIM: ' + cutSsim);
  const cutAlphaPx = await pixels();
  assert.notEqual(cutAlphaPx.moment, fullAlphaPx.moment);
  await page.locator('#alphaCompare').dispatchEvent('pointerdown');
  await wait('alphaKept', '812');
  await page.locator('#alphaCompare').dispatchEvent('pointerup');
  await wait('alphaKept', '406');
  await page.click('#alphaPresets button[data-alpha="0"]');
  await wait('alphaValue', '关 (≥ 0.000)');
  await wait('alphaKept', '812');
  await wait('metricPsnr', '∞ dB');
  await wait('metricSsim', '1.0000');
  // Test split-screen compare mode: left=0 (812 pts), right=alpha 0.12 (406 pts), drag divider, both Float & Direct.
  await page.click('#splitToggle');
  await page.waitForSelector('#splitOverlay:visible');
  await wait('leftAlphaKept', '812');
  await page.click('#rightModePills button[data-mode="alpha"]');
  await page.click('#rightAlphaPresets button[data-alpha="0.12"]');
  await wait('rightAlphaKept', '406');
  const splitHalfPx = await pixels();
  assert.notEqual(splitHalfPx.moment, fullAlphaPx.moment);
  assert.notEqual(splitHalfPx.moment, cutAlphaPx.moment);
  const divBox = await page.locator('#splitDivider').boundingBox();
  await page.mouse.move(divBox.x + divBox.width / 2, divBox.y + divBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(divBox.x + divBox.width / 2 + 160, divBox.y + divBox.height / 2, {steps:6});
  await page.mouse.up();
  const splitMovedPx = await pixels();
  assert.notEqual(splitMovedPx.moment, splitHalfPx.moment);
  await page.selectOption('#path', 'direct');
  await wait('actual', 'Direct');
  await pixels();
  await page.selectOption('#path', 'float');
  await wait('actual', 'Float');
  await page.click('#splitToggle');
  await page.waitForSelector('#splitOverlay', {state:'hidden'});
  await page.check('#grid');
  const folder = file('loose');
  fs.mkdirSync(folder, {recursive:true});
  fs.writeFileSync(path.join(folder, 'frame011.ply'), ply(911, 0));
  fs.writeFileSync(path.join(folder, 'frame002.ply'), ply(800, 1));
  await page.setInputFiles('#directory', folder);
  await wait('total', 2);
  await wait('max', '911');
  await wait('source', 2);
  await page.selectOption('#media', 'mini');
  await ready();
  await wait('max', '980');
  await page.click('#close');
  await page.waitForSelector('#drop:visible');
  await check();
  const live = await page.evaluate(() => window.live);
  for (const [type, count] of Object.entries(live)) assert.equal(count, type === 'Program' ? 1 : 0, type);
  // Chrome reports worker termination asynchronously over CDP.
  await Promise.all(page.workers().map(worker => worker.waitForEvent('close', {timeout:5000})));
  assert.equal(page.workers().length, 0);
  assert.ok(ranges.length >= 5 && ranges.every(status => status === 206));
  await page.goto(wifi + '/ar/viewer/?media=mini');
  await ready();
  assert.equal(await text('name'), 'mini');
  await check();
  await page.goto(standalone + '/4dgs/viewer/');
  await page.setViewportSize({width:390, height:844});
  await page.evaluate(bytes => {
   const dt = new DataTransfer();
   dt.items.add(new File([new Uint8Array(bytes)], 'drop.gsseq'));
   window.dispatchEvent(new DragEvent('drop', {dataTransfer:dt}));
  }, [...data]);
  await ready();
  await pixels();
  await page.waitForFunction(() => document.getElementById('timing').textContent.includes('fps'));
  await shot('mobile');
  assert.equal(await page.isVisible('#media'), false);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await check();
  console.log('PASS GSSEQ viewer, range requests:', ranges.length, 'after unload:', live);
 } catch (error) {
  await shot('failure').catch(() => {});
  console.error(errors, await text('notice').catch(() => ''));
  throw error;
 }
}

async function main() {
 const server = spawn(process.env.PYTHON || 'python', ['-u', 'tools/tests/show-editor-server.py'],
  {cwd:root, windowsHide:true, stdio:['pipe','pipe','inherit']});
 const stopped = once(server, 'exit');
 let browser;
 try {
  const [line] = await Promise.race([once(createInterface({input:server.stdout}), 'line'),
   stopped.then(() => { throw Error('Server startup failed'); })]);
  browser = await chromium.launch({headless:true, executablePath:process.env.CHROME_EXECUTABLE});
  await test(browser, JSON.parse(line));
 } finally {
  await browser?.close();
  server.stdin.end();
  await stopped;
 }
}
main().catch(error => { console.error(error); process.exitCode = 1; });

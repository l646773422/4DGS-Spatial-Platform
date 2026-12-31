'use strict';

const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { createHash } = require('node:crypto');
const { once } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createInterface } = require('node:readline');

const PLAYWRIGHT_PATH = process.env.PLAYWRIGHT_MODULE || 'D:/Projects/i3DV/4D-Editing-Results/dist/object-deps/playwright/package';
const CHROME_PATH = process.env.CHROME_EXECUTABLE || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const { chromium } = (() => {
  try { return require(PLAYWRIGHT_PATH); } catch { return require('playwright'); }
})();

const root = path.resolve(__dirname, '../..');

function ply(n, phase, lowAlphaHalf = false) {
  const fields = 'x y z f_dc_0 f_dc_1 f_dc_2 opacity scale_0 scale_1 scale_2 rot_0 rot_1 rot_2 rot_3';
  const header = ['ply', 'format binary_little_endian 1.0', 'element vertex ' + n,
    ...fields.split(' ').map(k => 'property float ' + k), 'end_header', ''].join('\n');
  const data = Buffer.alloc(n * 14 * 4);
  let pos = 0;
  for (let i = 0; i < n; i++) {
    const t = i / n, a = t * 15 + phase;
    const opa = lowAlphaHalf && i >= n / 2 ? -2.2 : 4;
    const ls = Math.log(0.006 + 0.014 * t);
    for (const v of [0.4 * Math.cos(a), t * 1.6, 0.4 * Math.sin(a), 1, 0.5, -0.8, opa, ls, ls, ls, 1, 0, 0, 0]) {
      data.writeFloatLE(v, pos);
      pos += 4;
    }
  }
  return Buffer.concat([Buffer.from(header), data]);
}

function buildFixtureGsseq() {
  const counts = [600, 900, 500];
  const parts = counts.map((n, i) => ply(n, i * 0.5, true));
  const prefix = Buffer.alloc(2048, 32);
  prefix.write('GSEQ');
  prefix.writeUInt32LE(prefix.length - 8, 4);
  let offset = prefix.length;
  const frames = parts.map((p, i) => {
    const frame = { offset, byteLength: p.length, points: counts[i], sourceFrame: 20 + i * 2 };
    offset += p.length;
    return frame;
  });
  prefix.write(JSON.stringify({ version: 1, codec: 'ply', fps: 25, frames }), 8);
  return Buffer.concat([prefix, ...parts]);
}

async function run() {
  const server = spawn(process.env.PYTHON || 'python', ['-u', 'tools/tests/show-editor-server.py'], {
    cwd: root,
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'inherit'],
  });
  const stopped = once(server, 'exit');
  let browser;
  const tmpLocal = fs.mkdtempSync(path.join(os.tmpdir(), 'gsseq-crop-ui-'));

  try {
    const [line] = await Promise.race([
      once(createInterface({ input: server.stdout }), 'line'),
      stopped.then(() => { throw Error('Server startup failed'); }),
    ]);
    const { origin, wifi, library } = JSON.parse(line);
    const data = buildFixtureGsseq();
    const indexed = path.join(library, 'local-media/sequences/helix-demo');
    fs.mkdirSync(indexed, { recursive: true });
    fs.writeFileSync(path.join(indexed, 'actor.gsseq'), data);
    fs.writeFileSync(path.join(indexed, 'manifest.json'), JSON.stringify({
      version: 1, codec: 'ply', bytes: data.length, sha256: createHash('sha256').update(data).digest('hex'),
    }));

    const localFile = path.join(tmpLocal, 'local_helix.gsseq');
    fs.writeFileSync(localFile, data);

    browser = await chromium.launch({
      headless: true,
      executablePath: fs.existsSync(CHROME_PATH) ? CHROME_PATH : undefined,
    });
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    const pageErrors = [];
    page.on('pageerror', e => pageErrors.push(e.message));

    const text = id => page.locator('#' + id).textContent();
    const value = async id => Number((await text(id)).replaceAll(',', ''));
    const waitReady = async (idx = 1) => {
      await page.waitForFunction(i => document.getElementById('index')?.textContent === String(i), idx);
      await page.waitForFunction(() => ['Float', 'Direct', 'Direct（回退）'].includes(document.getElementById('actual')?.textContent || ''));
      await page.waitForFunction(() => document.getElementById('error')?.textContent === '0x0000');
    };

    // 1. Load local-media sequence, set budget=400, export to local-media, then one-click preview
    await page.goto(origin + '/ar/viewer/?media=helix-demo');
    await waitReady(1);
    assert.equal(await value('points'), 600);
    assert.equal(await page.locator('#filterRow').isVisible(), true, 'Isolated speck filter toggle must be visible for v1/v2/v4');
    await page.fill('#budgetInput', '400');
    await page.locator('#budgetInput').dispatchEvent('change');
    await page.waitForFunction(() => document.getElementById('alphaKept')?.textContent === '400');

    // Verify default export target is pure-Web 'browser', while serve.py makes 'local-media' available
    assert.equal(await page.locator('#exportTarget').inputValue(), 'browser');
    await page.selectOption('#exportTarget', 'local-media');
    assert.equal(await page.locator('#exportTarget').inputValue(), 'local-media');
    const autoName = await page.locator('#exportName').inputValue();
    assert.ok(autoName.includes('helix-demo') && autoName.includes('max400'), 'Unexpected autoName: ' + autoName);

    // Click export and wait for success
    await page.click('#exportBtn');
    await page.waitForFunction(() => document.getElementById('exportStatus')?.classList.contains('ok'));
    const detail1 = await text('exportStatusDetail');
    assert.ok(detail1.includes('2,000 → 1,200'), detail1);
    assert.ok(detail1.includes('600 → 400'), detail1);
    const outMediaPath = path.join(library, 'local-media/sequences', autoName, 'actor.gsseq');
    assert.equal(fs.existsSync(outMediaPath), true, 'Cropped local-media actor.gsseq must exist on disk');

    // Test conflict 409 guard when clicking export again without overwrite
    await page.click('#exportBtn');
    await page.waitForFunction(() => document.getElementById('exportStatus')?.classList.contains('err'));
    assert.ok((await text('exportStatusText')).includes('已存在'));
    assert.equal(await page.locator('#exportUseSuggestedBtn').isVisible(), true);

    // One-click apply suggested name & export again
    await page.click('#exportUseSuggestedBtn');
    const suggestedName = await page.locator('#exportName').inputValue();
    assert.notEqual(suggestedName, autoName);
    await page.click('#exportBtn');
    await page.waitForFunction(() => document.getElementById('exportStatus')?.classList.contains('ok'));

    // One-click preview the newly exported sequence and verify exact cropped point count
    await page.click('#exportPreviewBtn');
    await page.waitForFunction(expected => document.getElementById('name')?.textContent === expected, suggestedName);
    await waitReady(1);
    assert.equal(await text('name'), suggestedName);
    assert.equal(await value('points'), 400);
    await page.waitForFunction(() => document.getElementById('max')?.textContent === '400');
    assert.equal(await value('max'), 400);
    assert.equal(await text('alphaValue'), '不限');

    // 2. Test empty crop (alpha=0.999) readable Chinese error message (via local-media target)
    await page.selectOption('#exportTarget', 'local-media');
    await page.click('#filterModeAlpha');
    await page.fill('#alphaInput', '0.999');
    await page.locator('#alphaInput').dispatchEvent('change');
    await page.fill('#exportName', 'should-fail-empty');
    await page.click('#exportBtn');
    await page.waitForFunction(() => document.getElementById('exportStatus')?.classList.contains('err'));
    assert.ok((await text('exportStatusText')).includes('0 个点'));

    // 3. Open local file via #file input, switch to Alpha 0.12 + frame range 1..2, export to dist/cropped/, one-click preview
    await page.setInputFiles('#file', localFile);
    await waitReady(1);
    assert.equal(await value('points'), 600);
    assert.equal(await page.locator('#exportTarget').inputValue(), 'browser');
    await page.selectOption('#exportTarget', 'dist');
    assert.equal(await page.locator('#exportTarget').inputValue(), 'dist');
    await page.click('#filterModeAlpha');
    await page.click('#alphaPresets button[data-alpha="0.12"]');
    await page.waitForFunction(() => document.getElementById('alphaKept')?.textContent === '300');
    await page.fill('#exportStartFrame', '1');
    await page.fill('#exportEndFrame', '2');
    await page.locator('#exportEndFrame').dispatchEvent('change');
    await page.fill('#exportName', 'local_helix_alpha.gsseq');
    await page.click('#exportBtn');
    await page.waitForFunction(() => document.getElementById('exportStatus')?.classList.contains('ok'));
    const distOut = path.join(library, 'dist/cropped/local_helix_alpha.gsseq');
    assert.equal(fs.existsSync(distOut), true, 'Exported dist/cropped file must exist');
    const detail2 = await text('exportStatusDetail');
    assert.ok(detail2.includes('1,500 → 750'), detail2);
    assert.ok(detail2.includes('2 帧'), detail2);

    // One-click preview from dist/cropped/ via /api/viewer/exported/<id>
    await page.click('#exportPreviewBtn');
    await page.waitForFunction(() => document.getElementById('name')?.textContent === 'local_helix_alpha.gsseq');
    await waitReady(1);
    assert.equal(await value('total'), 2);
    assert.equal(await value('points'), 300);
    await page.waitForFunction(() => document.getElementById('max')?.textContent === '450');
    assert.equal(await value('max'), 450);

    // 4. Read-only / unsupported host (TheatreHandler wifi) defaults to browser save; picking server target shows clear Chinese guidance
    await page.goto(wifi + '/ar/viewer/?media=helix-demo');
    await waitReady(1);
    assert.equal(await page.locator('#exportTarget').inputValue(), 'browser');
    await page.selectOption('#exportTarget', 'local-media');
    await page.fill('#budgetInput', '400');
    await page.locator('#budgetInput').dispatchEvent('change');
    await page.click('#exportBtn');
    await page.waitForFunction(() => document.getElementById('exportStatus')?.classList.contains('err'));
    const errText = await text('exportStatusText');
    assert.ok(errText.includes('浏览器本地保存') || errText.includes('serve.py') || errText.includes('未提供') || errText.includes('失败'), errText);

    assert.deepEqual(pageErrors, []);
    console.log('PASS: test-gsseq-crop-viewer.cjs (local-media export, conflict guard, empty guard, local upload -> dist export, one-click preview, read-only host error)');
  } finally {
    await browser?.close();
    server.stdin.end();
    await stopped;
    fs.rmSync(tmpLocal, { recursive: true, force: true });
  }
}

run().catch(err => {
  console.error(err);
  process.exitCode = 1;
});

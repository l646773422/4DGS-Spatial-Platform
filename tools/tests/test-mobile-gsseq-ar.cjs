'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { mockSurfaces, tapSurface } = require('./ar-test-helpers.cjs');

const ROOT = path.resolve(__dirname, '../..');
const { tryLoadPlaywright } = require('./resolve-playwright.cjs');
const CHROME_PATH = process.env.CHROME_EXECUTABLE || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const OUT_DIR = path.join(ROOT, 'test-results', 'mobile-gsseq-ar');

const V1_PATH = path.join(ROOT, 'dist', 'latin_250_259.gsseq');
const V2_PATH = path.join(ROOT, 'dist', 'Latin_SOG_690_50_v2.gsseq');
const V3_PATH = path.join(ROOT, 'dist', 'I3DV_Anchor_690_v3.gsseq');

const IPHONE_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';
const ANDROID_UA = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36';

function requirePlaywright() {
  const pw = tryLoadPlaywright();
  if (!pw.ok) {
    console.log(`SKIP: test-mobile-gsseq-ar.cjs (${pw.reason})`);
    process.exit(0);
  }
  return pw.playwright;
}

async function startServer() {
  const proc = spawn(
    process.env.PYTHON || 'python',
    ['-u', '-c', "import serve; s=serve.ThreadingHTTPServer(('127.0.0.1',0),serve.Handler); print(s.server_address[1],flush=True); s.serve_forever()"],
    { cwd: ROOT, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }
  );
  const port = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Server startup timeout')), 10000);
    proc.once('error', reject);
    proc.stdout.once('data', data => {
      clearTimeout(timer);
      resolve(Number(data.toString().trim()));
    });
    proc.once('exit', code => reject(new Error(`Server exited ${code}`)));
  });
  return { proc, origin: `http://127.0.0.1:${port}` };
}

(async () => {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const { proc, origin } = await startServer();
  const { chromium } = requirePlaywright();
  const browser = await chromium.launch({
    headless: true,
    executablePath: fs.existsSync(CHROME_PATH) ? CHROME_PATH : undefined,
    args: ['--enable-webgl', '--ignore-gpu-blocklist'],
  });
  const errors = [];
  const requests = [];

  try {
    // -------------------------------------------------------------------------
    // 1. iPhone Mobile AR flow: UI layout, file input accept, v1 -> v2 -> v3 in-AR switching
    // -------------------------------------------------------------------------
    const context = await browser.newContext({
      viewport: { width: 402, height: 684 },
      isMobile: true,
      hasTouch: true,
      deviceScaleFactor: 2,
      userAgent: IPHONE_UA,
    });
    const page = await context.newPage();
    page.setDefaultTimeout(60000);
    page.on('pageerror', e => errors.push(`iphone: ${e.message}`));
    page.on('request', r => requests.push(r.url()));
    await page.addInitScript(mockSurfaces);
    // Keep engine warmup mocked (mockSurfaces defines window.XR8)
    await page.goto(`${origin}/ar/?experience=ar`);
    await page.waitForFunction(() => window.arPrototype?.catalog);

    // Verify file picker attributes for mobile compatibility (no restrictive accept on #localSeqFileInput)
    const pickerCheck = await page.evaluate(() => ({
      accept: document.getElementById('localSeqFileInput').getAttribute('accept'),
      multiple: document.getElementById('localSeqFileInput').multiple,
      dirHiddenOnIos: document.getElementById('openLocalSeqDir').hidden,
      filesBtnVisible: !document.getElementById('openLocalSeqFiles').hidden,
    }));
    assert.equal(pickerCheck.accept, null, 'Mobile file input must omit restrictive accept attribute so iOS/Android do not grey out .gsseq');
    assert.equal(pickerCheck.multiple, true);
    assert.equal(pickerCheck.dirHiddenOnIos, true, 'Folder picker button should be hidden on iOS where webkitdirectory is unsupported');
    assert.equal(pickerCheck.filesBtnVisible, true);

    // Verify zero horizontal overflow across mobile viewports on welcome screen
    for (const vp of [{ width: 320, height: 568 }, { width: 402, height: 684 }, { width: 430, height: 800 }, { width: 844, height: 390 }]) {
      await page.setViewportSize(vp);
      const ov = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth);
      assert.equal(ov, false, `Welcome screen must not overflow horizontally at ${vp.width}x${vp.height}`);
    }
    await page.setViewportSize({ width: 402, height: 684 });

    // --- 1a. Load .gsseq v1 before starting AR ---
    assert.ok(fs.existsSync(V1_PATH), `Missing fixture ${V1_PATH}`);
    await page.setInputFiles('#localSeqFileInput', V1_PATH);
    await page.waitForFunction(() => document.getElementById('localFileStatus').textContent.includes('gsseq v1 PLY'));
    await page.screenshot({ path: path.join(OUT_DIR, '01-welcome-v1-selected.png') });

    await page.click('#start');
    await page.waitForFunction(() => arPrototype.actor?.metrics.ready || arPrototype.actor?.metrics.error);
    assert.equal(await page.evaluate(() => arPrototype.actor.metrics.error), null);

    // Check mobile safeguards on v1
    const v1Mobile = await page.evaluate(() => {
      const seq = arPrototype.actor.plySequence;
      return {
        decodeWorkers: seq.decodeWorkers.length,
        maxDecodedQueue: seq.maxDecodedQueue,
        poolSize: seq.slots.length,
        gpuTextureMiB: arPrototype.actor.metrics.gpuTextureMiB,
        glErr: document.getElementById('camera').getContext('webgl2').getError(),
      };
    });
    assert.equal(v1Mobile.decodeWorkers, 1, 'Mobile phone must use 1 decode worker');
    assert.equal(v1Mobile.maxDecodedQueue, 1, 'Mobile phone must cap decodedQueue to 1');
    assert.ok(v1Mobile.poolSize >= 2 && v1Mobile.poolSize <= 6, `Mobile v1 poolSize=${v1Mobile.poolSize}`);
    assert.equal(v1Mobile.glErr, 0);

    // Tap surface -> verify preview prewarming before confirmation
    await page.waitForFunction(() => arPrototype.state.renderReady);
    await tapSurface(page, 'table');
    await page.waitForFunction(() => arPrototype.actor?.plySequence?.hasRealCamera === true);

    // Place & verify advancing frames
    await page.click('#place');
    await page.waitForFunction(() => arPrototype.actor.metrics.drawnFrames > 4);
    const v1Frames = new Set();
    for (let i = 0; i < 20; i++) {
      v1Frames.add(await page.evaluate(() => arPrototype.actor.metrics.sourceFrame));
      if (v1Frames.size >= 3) break;
      await page.waitForTimeout(80);
    }
    assert.ok(v1Frames.size >= 3, `Expected advancing v1 frames in mobile AR, got ${[...v1Frames]}`);

    // Test FPS control & direction editor & ground fit
    await page.click('#appearance summary');
    assert.equal(await page.locator('#localSeqFpsRow').isVisible(), true);
    await page.selectOption('#localSeqFps', '15');
    assert.equal(await page.evaluate(() => arPrototype.actor.plySequence.fps), 15);
    assert.ok((await page.locator('#localFileStatus').textContent()).includes('15 fps'));
    await page.click('#modelDirection summary');
    await page.waitForFunction(() => document.querySelector('#appearance .popover').dataset.direction === 'true');
    assert.equal(await page.evaluate(() => getComputedStyle(document.getElementById('localSeqFpsRow')).display === 'none'), true);
    await page.click('#pitchQuarter');
    assert.equal(await page.evaluate(() => arPrototype.state.pitch), 90);
    await page.click('#resetDirection');
    await page.click('#modelDirection summary');
    await page.click('#fitGround');
    await page.click('#groundUp');
    assert.equal(await page.evaluate(() => arPrototype.state.groundOffset), 0.01);
    await page.click('#groundFitDone');
    await page.click('#closeAppearance');
    await page.screenshot({ path: path.join(OUT_DIR, '02-ar-v1-placed.png') });
    console.log('PASS [Mobile AR v1 PLY]:', JSON.stringify({ ...v1Mobile, seenFrames: [...v1Frames] }));

    // --- 1b. Switch in-AR to .gsseq v2 (SOG quantized) ---
    if (fs.existsSync(V2_PATH)) {
      await page.setInputFiles('#localSeqFileInput', V2_PATH);
      await page.waitForFunction(() => document.getElementById('localFileStatus').textContent.includes('gsseq v2 SOG'));
      await page.waitForFunction(() => arPrototype.actor?.metrics.ready || arPrototype.actor?.metrics.error);
      assert.equal(await page.evaluate(() => arPrototype.actor.metrics.error), null);

      await page.click('#place');
      await page.waitForFunction(() => arPrototype.actor.metrics.drawnFrames > 4);
      const v2Frames = new Set();
      for (let i = 0; i < 20; i++) {
        v2Frames.add(await page.evaluate(() => arPrototype.actor.metrics.sourceFrame));
        if (v2Frames.size >= 4) break;
        await page.waitForTimeout(80);
      }
      const v2Mobile = await page.evaluate(() => {
        const seq = arPrototype.actor.plySequence;
        return {
          quantized: Boolean(seq.activeSlot?.resource?.quantized),
          decodeWorkers: seq.decodeWorkers.length,
          maxDecodedQueue: seq.maxDecodedQueue,
          poolSize: seq.slots.length,
          gpuTextureMiB: arPrototype.actor.metrics.gpuTextureMiB,
          glErr: document.getElementById('camera').getContext('webgl2').getError(),
        };
      });
      assert.equal(v2Mobile.quantized, true);
      assert.equal(v2Mobile.decodeWorkers, 1);
      assert.equal(v2Mobile.maxDecodedQueue, 1);
      assert.ok(v2Mobile.poolSize >= 2 && v2Mobile.poolSize <= 8, `Mobile v2 poolSize=${v2Mobile.poolSize}`);
      assert.ok(v2Mobile.gpuTextureMiB <= 95, `Mobile v2 VRAM should stay bounded, got ${v2Mobile.gpuTextureMiB} MiB`);
      assert.equal(v2Mobile.glErr, 0);
      assert.ok(v2Frames.size >= 4, `Expected advancing v2 frames, got ${[...v2Frames]}`);
      await page.screenshot({ path: path.join(OUT_DIR, '03-ar-v2-sog.png') });
      console.log('PASS [Mobile AR v2 SOG]:', JSON.stringify({ ...v2Mobile, seenFrames: [...v2Frames] }));
    }

    // --- 1c. Switch in-AR to .gsseq v3 (i3DV Anchor GPU MLP) ---
    if (fs.existsSync(V3_PATH)) {
      await page.setInputFiles('#localSeqFileInput', V3_PATH);
      await page.waitForFunction(() => document.getElementById('localFileStatus').textContent.includes('gsseq v3 Anchor GPU MLP'));
      await page.waitForFunction(() => arPrototype.actor?.metrics.ready || arPrototype.actor?.metrics.error);
      assert.equal(await page.evaluate(() => arPrototype.actor.metrics.error), null);

      await page.click('#place');
      await page.waitForFunction(() => arPrototype.actor.metrics.drawnFrames > 4);
      const v3Frames = new Set();
      for (let i = 0; i < 20; i++) {
        v3Frames.add(await page.evaluate(() => arPrototype.actor.metrics.sourceFrame));
        if (v3Frames.size >= 3) break;
        await page.waitForTimeout(80);
      }
      const v3Mobile = await page.evaluate(() => {
        const seq = arPrototype.actor.plySequence;
        const gl = document.getElementById('camera').getContext('webgl2');
        const vp = Array.from(gl.getParameter(gl.VIEWPORT));
        return {
          decodeWorkers: seq.decodeWorkers.length,
          maxDecodedQueue: seq.maxDecodedQueue,
          poolSize: seq.slots.length,
          appearanceHz: arPrototype.actor.metrics.appearanceHz,
          mlpExpands: arPrototype.actor.metrics.mlpExpands,
          gpuTextureMiB: arPrototype.actor.metrics.gpuTextureMiB,
          glErr: gl.getError(),
          viewportMatchesCanvas: vp[0] === 0 && vp[1] === 0 && vp[2] === gl.drawingBufferWidth && vp[3] === gl.drawingBufferHeight,
          vp,
          drawingBuffer: [gl.drawingBufferWidth, gl.drawingBufferHeight],
        };
      });
      assert.equal(v3Mobile.decodeWorkers, 1);
      assert.equal(v3Mobile.maxDecodedQueue, 1);
      assert.ok(v3Mobile.poolSize >= 2 && v3Mobile.poolSize <= 5, `Mobile v3 poolSize=${v3Mobile.poolSize}`);
      assert.ok(v3Mobile.appearanceHz <= 20, `Mobile v3 appearanceHz=${v3Mobile.appearanceHz}`);
      assert.ok(v3Mobile.mlpExpands >= 2, `Expected GPU MLP expansions, got ${v3Mobile.mlpExpands}`);
      assert.ok(v3Mobile.gpuTextureMiB <= 95, `Mobile v3 VRAM should stay bounded, got ${v3Mobile.gpuTextureMiB} MiB`);
      assert.equal(v3Mobile.viewportMatchesCanvas, true, `Viewport leaked after Anchor MLP compute: ${JSON.stringify(v3Mobile)}`);
      assert.equal(v3Mobile.glErr, 0);
      assert.ok(v3Frames.size >= 3, `Expected advancing v3 frames, got ${[...v3Frames]}`);
      await page.screenshot({ path: path.join(OUT_DIR, '04-ar-v3-anchor.png') });
      console.log('PASS [Mobile AR v3 Anchor GPU MLP]:', JSON.stringify({ ...v3Mobile, seenFrames: [...v3Frames] }));

      // Invalid file must preserve current ready scene
      const activeId = await page.evaluate(() => arPrototype.state.content);
      await page.setInputFiles('#localSeqFileInput', {
        name: 'corrupt.gsseq',
        mimeType: 'application/octet-stream',
        buffer: Buffer.from('not-a-valid-gsseq-file-payload'),
      });
      await page.waitForFunction(() => document.getElementById('localFileStatus').textContent.includes('无法打开'));
      assert.equal(await page.evaluate(() => arPrototype.state.content), activeId);
      assert.equal(await page.evaluate(() => arPrototype.actor.metrics.ready), true);
    }

    await context.close();

    // -------------------------------------------------------------------------
    // 2. Android Mobile Phone check: EXT_color_buffer_half_float fallback / no-float graceful error
    // -------------------------------------------------------------------------
    if (fs.existsSync(V3_PATH)) {
      const ctx2 = await browser.newContext({
        viewport: { width: 412, height: 915 },
        isMobile: true,
        hasTouch: true,
        userAgent: ANDROID_UA,
      });
      const page2 = await ctx2.newPage();
      page2.setDefaultTimeout(60000);
      page2.on('pageerror', e => errors.push(`android-fallback: ${e.message}`));
      await page2.addInitScript(mockSurfaces);
      await page2.addInitScript(() => {
        const origGetExt = WebGL2RenderingContext.prototype.getExtension;
        WebGL2RenderingContext.prototype.getExtension = function (name) {
          if (name === 'EXT_color_buffer_float') return null;
          return origGetExt.call(this, name);
        };
      });
      await page2.goto(`${origin}/ar/?experience=ar`);
      await page2.waitForFunction(() => window.arPrototype?.catalog);
      await page2.setInputFiles('#localSeqFileInput', V3_PATH);
      await page2.waitForFunction(() => document.getElementById('localFileStatus').textContent.includes('gsseq v3'));
      await page2.click('#start');
      await page2.waitForFunction(() => arPrototype.actor?.metrics.ready || arPrototype.actor?.metrics.error);
      const fb = await page2.evaluate(() => {
        const gl = document.getElementById('camera').getContext('webgl2');
        const hasHalf = Boolean(gl.getExtension('EXT_color_buffer_half_float'));
        const eng = arPrototype.actor.renderer?.anchorEngine;
        return {
          hasHalf,
          ready: arPrototype.actor.metrics.ready,
          error: arPrototype.actor.metrics.error,
          recoveries: arPrototype.actor.metrics.recoveries,
          posInternalFormat: eng?.posInternalFormat,
          rgba16f: gl.RGBA16F,
          glErr: gl.getError(),
        };
      });
      if (fb.hasHalf) {
        assert.equal(fb.ready, true);
        assert.equal(fb.error, null);
        assert.equal(fb.posInternalFormat, fb.rgba16f, 'Should fall back to RGBA16F posTex when only EXT_color_buffer_half_float exists');
        assert.equal(fb.glErr, 0);
        console.log('PASS [Mobile EXT_color_buffer_half_float fallback]: rendered with RGBA16F posTex');
      } else {
        assert.ok(fb.error && fb.error.includes('EXT_color_buffer_float'));
        assert.equal(fb.recoveries, 0, 'Permanent GPU capability failure must not waste a retry');
        console.log('PASS [Mobile no-float-FBO graceful error]: failed immediately with 0 retries');
      }
      await ctx2.close();
    }

    assert.deepEqual(errors, []);
    assert.ok(requests.every(u => !u.includes('.gsseq') && !u.includes('.ply') && !u.includes('.i3dv')), 'Local sequence files must never be requested over network');
    console.log('PASS: test-mobile-gsseq-ar.cjs');
  } finally {
    await browser.close();
    proc.kill();
  }
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});

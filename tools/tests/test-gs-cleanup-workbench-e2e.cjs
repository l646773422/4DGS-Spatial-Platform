'use strict';

/**
 * Pure-Static (python -m http.server, ZERO serve.py) Real Chrome WebGL2 E2E Test
 * & Visual Screenshot Verification for 3DGS / 4DGS Cleanup Workbench (Phase 1).
 *
 * Tests against real repository assets:
 *   1. Real 550-frame 4DV1 .gsseq (LatinSolo_550f_SH0_PCG_crop_v4.gsseq)
 *   2. Real static .ply (ar/content/objects/shiba/Shiba.ply)
 *   3. Real dynamic 4D .ftc (ar/content/id01/model.ftc)
 *
 * Produces 4 visual inspection screenshots under:
 *   D:/Projects/i3DV/4D-Editing-Results/test-results/gs-cleanup-workbench-p1/
 */

const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const path = require('node:path');

const PLAYWRIGHT_PATH = process.env.PLAYWRIGHT_MODULE || 'D:/Projects/i3DV/4D-Editing-Results/dist/object-deps/playwright/package';
const CHROME_PATH = process.env.CHROME_EXECUTABLE || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const { chromium } = (() => {
  try { return require(PLAYWRIGHT_PATH); } catch { return require('playwright'); }
})();

const root = path.resolve(__dirname, '../..');
const OUT_DIR = 'D:/Projects/i3DV/4D-Editing-Results/test-results/gs-cleanup-workbench-p1';
const LATINSOLO_PATH = 'D:/Projects/i3DV/4D-Editing-Results/dist/LatinSolo_550f_SH0_PCG_crop_v4.gsseq';
const REAL_PLY_PATH = path.join(root, 'ar/content/objects/shiba/Shiba.ply');
const REAL_FTC_PATH = path.join(root, 'ar/content/id01/model.ftc');

function findFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const port = srv.address().port;
      srv.close(() => resolve(port));
    });
    srv.on('error', reject);
  });
}

function waitHttpReady(url, timeoutMs = 15000) {
  const start = Date.now();
  return new Promise((resolve, reject) => {
    const tick = () => {
      const req = http.get(url, res => {
        res.resume();
        if (res.statusCode === 200) return resolve();
        if (Date.now() - start > timeoutMs) return reject(new Error('HTTP ready timeout: ' + res.statusCode));
        setTimeout(tick, 150);
      });
      req.on('error', () => {
        if (Date.now() - start > timeoutMs) return reject(new Error('python -m http.server failed to start'));
        setTimeout(tick, 150);
      });
    };
    tick();
  });
}

async function startPythonStaticServer() {
  const port = await findFreePort();
  const proc = spawn('python', ['-m', 'http.server', String(port), '--bind', '127.0.0.1'], {
    cwd: root,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const origin = `http://127.0.0.1:${port}`;
  await waitHttpReady(origin + '/ar/viewer/index.html');
  return {
    origin,
    stop() {
      try { proc.kill('SIGTERM'); } catch {}
    },
  };
}

async function waitFrames(page, count = 4) {
  await page.evaluate(n => new Promise(resolve => {
    let left = n;
    const step = () => { if (--left <= 0) resolve(); else requestAnimationFrame(step); };
    requestAnimationFrame(step);
  }), count);
}

async function run() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const srv = await startPythonStaticServer();
  let browser;
  const reportData = {};

  try {
    browser = await chromium.launch({
      headless: false,
      executablePath: fs.existsSync(CHROME_PATH) ? CHROME_PATH : undefined,
      args: ['--headless=new', '--disable-gpu-sandbox'],
    });
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    const errors = [];
    page.on('pageerror', e => errors.push('pageerror: ' + e.message));
    page.on('console', m => {
      if (m.type() === 'error' && !m.text().includes('404')) {
        errors.push('console: ' + m.text());
      }
    });

    // Real OPFS-backed showSaveFilePicker so pure-Web streaming FSA disk write is exercised natively
    await page.addInitScript(() => {
      window.__cleanSaved = [];
      window.showSaveFilePicker = async (opts = {}) => {
        const dir = await navigator.storage.getDirectory();
        const name = opts.suggestedName || ('cleaned_' + Date.now() + '.gsseq');
        const handle = await dir.getFileHandle(name, { create: true });
        window.__cleanSaved.push({ name, handle });
        return handle;
      };
    });

    await page.goto(srv.origin + '/ar/viewer/');

    // =========================================================================
    // Part A: 400k-point GPU uSplatState Zero-Rebuild Upload Benchmark + Leak Check
    // =========================================================================
    const gpuBench = await page.evaluate(async () => {
      const { ARGaussianRenderer } = await import('/ar/gaussian-renderer.js');
      const testCanvas = document.createElement('canvas');
      testCanvas.width = 64; testCanvas.height = 64;
      const gl = testCanvas.getContext('webgl2');
      const renderer = new ARGaussianRenderer(gl);
      const N = 400000;
      const state = new Uint8Array(N);
      // Warmup allocation
      renderer.setSplatState(state, N);
      const ledgerAlloc = renderer.getMemoryLedger(false);
      // Measure zero-rebuild texSubImage2D full refresh + partial dirty-row refresh
      const fullTimes = [];
      for (let k = 0; k < 10; k++) {
        state[k * 1000] = k & 1 ? 1 : 8;
        fullTimes.push(renderer.setSplatState(state, N, 0, -1));
      }
      const partialTimes = [];
      for (let k = 0; k < 10; k++) {
        state[50000 + k] = k & 1 ? 1 : 0;
        partialTimes.push(renderer.setSplatState(state, N, 48, 50));
      }
      const glErrBeforeDispose = gl.getError();
      const reallocsAfterWarmup = renderer.reallocCount;
      renderer.dispose();
      const ledgerAfterDispose = renderer.getMemoryLedger(false);
      const glErrAfterDispose = gl.getError();
      fullTimes.sort((a, b) => a - b);
      partialTimes.sort((a, b) => a - b);
      return {
        n: N,
        stateTextureBytes: ledgerAlloc.allocatedTextureBytes,
        reallocsAfterWarmup,
        fullMedianMs: +fullTimes[5].toFixed(3),
        partialMedianMs: +partialTimes[5].toFixed(3),
        glErrBeforeDispose,
        glErrAfterDispose,
        leakedTexBytes: ledgerAfterDispose.allocatedTextureBytes,
        leakedBufBytes: ledgerAfterDispose.allocatedBufferBytes,
      };
    });
    assert.equal(gpuBench.glErrBeforeDispose, 0);
    assert.equal(gpuBench.glErrAfterDispose, 0);
    assert.equal(gpuBench.leakedTexBytes, 0);
    assert.equal(gpuBench.leakedBufBytes, 0);
    assert.equal(gpuBench.reallocsAfterWarmup, 0);
    reportData.gpu400kBench = gpuBench;
    console.log(`PASS [A]: 400k GPU uSplatState -> tex=${(gpuBench.stateTextureBytes/1024).toFixed(0)} KiB, full texSubImage2D=${gpuBench.fullMedianMs}ms, dirty-row=${gpuBench.partialMedianMs}ms, 0 leaks`);

    // =========================================================================
    // Part B: Real LatinSolo_550f_SH0_PCG_crop_v4.gsseq (Pure-Static python http.server)
    // =========================================================================
    assert.ok(fs.existsSync(LATINSOLO_PATH), 'Missing LatinSolo v4 gsseq: ' + LATINSOLO_PATH);
    await page.setInputFiles('#file', LATINSOLO_PATH);
    await page.waitForFunction(() => document.getElementById('index')?.textContent === '1', null, { timeout: 30000 });
    await page.waitForFunction(() => ['Float', 'Direct', 'Direct（回退）'].includes(document.getElementById('actual')?.textContent || ''), null, { timeout: 30000 });
    await page.waitForFunction(() => document.getElementById('error')?.textContent === '0x0000', null, { timeout: 15000 });
    await waitFrames(page, 6);

    // Open Cleanup Workbench
    await page.click('#cleanupToggle');
    await page.waitForFunction(() => window.__cleanupWorkbench?.getTelemetry()?.active === true);
    await waitFrames(page, 4);

    const initTel = await page.evaluate(() => window.__cleanupWorkbench.getTelemetry());
    const origPts = initTel.counts.total;
    assert.ok(origPts > 100000, 'Expected real LatinSolo frame >100k pts, got ' + origPts);

    // B1: 2D Selection (Rect -> Brush Shift+Add -> Lasso Ctrl+Remove) + Delete + Ctrl+Z
    const viewBox = await page.locator('#view').boundingBox();
    const cx = viewBox.x + viewBox.width * 0.5;
    const cy = viewBox.y + viewBox.height * 0.5;

    // Rect tool (R)
    await page.click('#cwToolButtons button[data-tool="rect"]');
    await page.mouse.move(cx - 110, cy - 170);
    await page.mouse.down();
    await page.mouse.move(cx + 110, cy + 20, { steps: 10 });
    await page.mouse.up();
    await page.waitForFunction(() => (window.__cleanupWorkbench?.getTelemetry()?.counts?.selected ?? 0) > 0);
    const afterRect = await page.evaluate(() => window.__cleanupWorkbench.getTelemetry());
    assert.ok(afterRect.counts.selected > 5000, 'Rect selection should select >5000 pts: ' + afterRect.counts.selected);

    // Brush tool (B) + Add mode
    await page.click('#cwToolButtons button[data-tool="brush"]');
    await page.click('#cwSetOpButtons button[data-op="add"]');
    await page.mouse.move(cx - 60, cy + 60);
    await page.mouse.down();
    await page.mouse.move(cx + 60, cy + 120, { steps: 10 });
    await page.mouse.up();
    await waitFrames(page, 4);
    const afterBrush = await page.evaluate(() => window.__cleanupWorkbench.getTelemetry());
    assert.ok(afterBrush.counts.selected >= afterRect.counts.selected, 'Brush Add should grow or maintain selection');

    // Lasso tool (L) + Remove mode
    await page.click('#cwToolButtons button[data-tool="lasso"]');
    await page.click('#cwSetOpButtons button[data-op="remove"]');
    await page.mouse.move(cx - 40, cy - 120);
    await page.mouse.down();
    await page.mouse.move(cx + 40, cy - 120, { steps: 6 });
    await page.mouse.move(cx + 40, cy - 40, { steps: 6 });
    await page.mouse.move(cx - 40, cy - 40, { steps: 6 });
    await page.mouse.up();
    await waitFrames(page, 5);
    const afterLasso = await page.evaluate(() => window.__cleanupWorkbench.getTelemetry());
    assert.ok(afterLasso.counts.selected < afterBrush.counts.selected, 'Lasso Remove should subtract points');

    // Reset set-op to 'set' for clean visual UI state and capture Screenshot 1
    await page.click('#cwSetOpButtons button[data-op="set"]');
    await waitFrames(page, 4);
    const shot1 = path.join(OUT_DIR, '01_cleanup_2d_selection_highlight.png');
    await page.screenshot({ path: shot1 });

    // Soft-Delete selected points -> verify deleted count -> Ctrl+Z instant restore!
    const selBeforeDel = afterLasso.counts.selected;
    await page.keyboard.press('Delete');
    await page.waitForFunction(exp => window.__cleanupWorkbench?.getTelemetry()?.counts?.deleted === exp, selBeforeDel);
    await page.keyboard.press('Control+z');
    await page.waitForFunction(exp =>
      window.__cleanupWorkbench?.getTelemetry()?.counts?.deleted === 0 &&
      window.__cleanupWorkbench?.getTelemetry()?.counts?.selected === exp, selBeforeDel);

    reportData.latinSolo2D = {
      framePoints: origPts,
      afterRectSelected: afterRect.counts.selected,
      afterBrushSelected: afterBrush.counts.selected,
      afterLassoSelected: afterLasso.counts.selected,
      lastSelectionMs: +afterLasso.lastSelectionMs.toFixed(2),
      lastStateUploadMs: +afterLasso.lastStateUploadMs.toFixed(2),
      undoDepth: afterLasso.undoDepth,
      historyBytes: afterLasso.historyBytes,
    };
    console.log(`PASS [B1]: LatinSolo 2D Rect/Brush/Lasso + Delete + Ctrl+Z (pts=${origPts}, sel=${selBeforeDel}, upload=${afterLasso.lastStateUploadMs.toFixed(2)}ms)`);

    // B2: 3D Box Gizmo + Fit to Subject + One-Click Crop Outside -> Screenshot 2
    await page.click('#cwSelectClear');
    await page.click('#cwToolButtons button[data-tool="volume"]');
    await page.click('#cwVolFit');
    await waitFrames(page, 4);
    // Tighten box slightly around upper torso/subject so crop effect is visibly crisp inside the wireframe box
    await page.evaluate(() => {
      const wb = window.__cleanupWorkbench;
      wb.volume.size[0] = +(wb.volume.size[0] * 0.65).toFixed(2);
      wb.volume.size[1] = +(wb.volume.size[1] * 0.72).toFixed(2);
      wb.volume.size[2] = +(wb.volume.size[2] * 0.65).toFixed(2);
      wb.volume.visible = true;
    });
    await page.click('#cwVolCropOut');
    await page.waitForFunction(() => (window.__cleanupWorkbench?.getTelemetry()?.counts?.deleted ?? 0) > 0);
    await waitFrames(page, 6);
    const afterCrop = await page.evaluate(() => window.__cleanupWorkbench.getTelemetry());
    assert.ok(afterCrop.counts.deleted > 1000 && afterCrop.counts.active > 1000);

    // Ensure 3D volume card is visible in sidebar for Screenshot 2
    await page.evaluate(() => document.getElementById('cwVolCropOut')?.scrollIntoView({ block: 'center' }));
    await waitFrames(page, 3);
    const shot2 = path.join(OUT_DIR, '02_cleanup_3d_box_gizmo_crop.png');
    await page.screenshot({ path: shot2 });

    // Ctrl+Z restores cropped points instantly!
    await page.keyboard.press('Control+z');
    await page.waitForFunction(() => window.__cleanupWorkbench?.getTelemetry()?.counts?.deleted === 0);
    await page.click('#cwVolShow'); // hide gizmo before Data Panel shot
    reportData.latinSolo3DCrop = {
      croppedDeleted: afterCrop.counts.deleted,
      croppedActive: afterCrop.counts.active,
    };
    console.log(`PASS [B2]: 3D Box Gizmo + Crop Outside (${afterCrop.counts.deleted} deleted, Ctrl+Z restored)`);

    // B3: 1D Histogram (Log Counts) + 2D Max Scale x Opacity Heatmap Box Drag -> Screenshot 3
    await page.selectOption('#cwHist1DMetric', 'maxScale');
    await page.evaluate(() => document.getElementById('cwHeatmapCanvas')?.scrollIntoView({ block: 'center' }));
    await waitFrames(page, 4);

    // Real mouse drag on 2D Max Scale x Opacity heatmap (large scale, low opacity bottom-right floater zone)
    const hmBox = await page.locator('#cwHeatmapCanvas').boundingBox();
    await page.mouse.move(hmBox.x + hmBox.width * 0.74, hmBox.y + hmBox.height * 0.68);
    await page.mouse.down();
    await page.mouse.move(hmBox.x + hmBox.width * 0.99, hmBox.y + hmBox.height * 0.99, { steps: 8 });
    await page.mouse.up();
    await page.waitForFunction(() => (window.__cleanupWorkbench?.getTelemetry()?.counts?.selected ?? 0) > 0);
    await waitFrames(page, 6);
    const afterHm = await page.evaluate(() => window.__cleanupWorkbench.getTelemetry());
    assert.ok(afterHm.counts.selected > 0, '2D Heatmap drag should select large semi-transparent floaters');

    const shot3 = path.join(OUT_DIR, '03_cleanup_data_panel_1d_2d.png');
    await page.screenshot({ path: shot3 });
    reportData.latinSoloDataPanel = {
      heatmapSelectedFloaters: afterHm.counts.selected,
      hist1DMetric: afterHm.hist1DMetric,
      hist1DLogCounts: afterHm.hist1DLogCounts,
    };
    console.log(`PASS [B3]: 1D Histogram (Log Counts) + 2D Max Scale x Opacity Heatmap selected ${afterHm.counts.selected} floaters`);

    // B4: 4D Time Scope Window [1..3] + Delete + Pure-Web Clean Export + Replay -> Screenshot 4
    await page.click('#cwDelSel');
    await page.waitForFunction(exp => window.__cleanupWorkbench?.getTelemetry()?.counts?.deleted === exp, afterHm.counts.selected);
    await page.click('#cwTimeModeButtons button[data-tmode="window"]');
    await page.fill('#cwTimeFStart', '1');
    await page.fill('#cwTimeFEnd', '3');
    await page.locator('#cwTimeFEnd').dispatchEvent('change');

    await page.click('#cwCleanExportBtn');
    await page.waitForFunction(() => document.getElementById('cwCleanExportStatus')?.classList.contains('ok'), null, { timeout: 60000 });
    await page.evaluate(() => document.getElementById('cwCleanExportStatus')?.scrollIntoView({ block: 'end' }));
    await waitFrames(page, 4);
    const afterExp = await page.evaluate(() => window.__cleanupWorkbench.getTelemetry());
    assert.equal(afterExp.lastCleanExport.ok, true);
    assert.equal(afterExp.lastCleanExport.format, 'gsseq');
    assert.equal(afterExp.lastCleanExport.writeMode, 'fsa');
    assert.equal(afterExp.lastCleanExport.deletedTotalPoints, afterHm.counts.selected);
    assert.equal(
      afterExp.lastCleanExport.cleanedTotalPoints,
      afterExp.lastCleanExport.sourceTotalPoints - afterHm.counts.selected
    );

    const shot4 = path.join(OUT_DIR, '04_cleanup_4d_time_scope_and_export.png');
    await page.screenshot({ path: shot4 });

    // One-click replay of the exported .gsseq and verify frame 1 point count physically dropped!
    await page.click('#cwCleanReplayBtn');
    await page.waitForFunction(exp => {
      const txt = (document.getElementById('points')?.textContent || '').replace(/,/g, '');
      return Number(txt) === exp;
    }, origPts - afterHm.counts.selected, { timeout: 20000 });
    await page.waitForFunction(() => document.getElementById('error')?.textContent === '0x0000');
    reportData.latinSoloExport = afterExp.lastCleanExport;
    console.log(`PASS [B4]: 4D Time Scope [1..3] + Pure-Web Clean Export (${afterExp.lastCleanExport.sourceTotalPoints} -> ${afterExp.lastCleanExport.cleanedTotalPoints}) + Replay verified`);

    // =========================================================================
    // Part C: Real Static .ply (Shiba.ply) Clean Export + Replay
    // =========================================================================
    await page.setInputFiles('#file', REAL_PLY_PATH);
    await page.waitForFunction(() => document.getElementById('name')?.textContent?.includes('Shiba'), null, { timeout: 20000 });
    await page.waitForFunction(() => document.getElementById('cleanupToggle')?.disabled === false, null, { timeout: 20000 });
    await page.waitForFunction(() => document.getElementById('error')?.textContent === '0x0000');
    await page.click('#cleanupToggle');
    await waitFrames(page, 4);
    const plyOrig = await page.evaluate(() => window.__cleanupWorkbench.getTelemetry().counts.total);
    await page.click('#cwHeatmapFloaterPreset');
    await page.waitForFunction(() => (window.__cleanupWorkbench?.getTelemetry()?.counts?.selected ?? 0) > 0);
    const plySel = await page.evaluate(() => window.__cleanupWorkbench.getTelemetry().counts.selected);
    await page.click('#cwDelSel');
    await page.waitForFunction(exp => window.__cleanupWorkbench?.getTelemetry()?.counts?.deleted === exp, plySel);
    await page.click('#cwCleanExportBtn');
    await page.waitForFunction(() => document.getElementById('cwCleanExportStatus')?.classList.contains('ok'), null, { timeout: 20000 });
    const plyExp = await page.evaluate(() => window.__cleanupWorkbench.getTelemetry().lastCleanExport);
    assert.equal(plyExp.format, 'ply');
    assert.equal(plyExp.cleanedTotalPoints, plyOrig - plySel);
    await page.click('#cwCleanReplayBtn');
    await page.waitForFunction(exp => Number((document.getElementById('points')?.textContent || '').replace(/,/g, '')) === exp, plyOrig - plySel, { timeout: 20000 });
    await page.waitForFunction(() => document.getElementById('error')?.textContent === '0x0000');
    reportData.realPlyExport = plyExp;
    console.log(`PASS [C]: Real .ply (Shiba.ply) Clean Export ${plyOrig} -> ${plyOrig - plySel} + Replay verified`);

    // =========================================================================
    // Part D: Real Dynamic 4D .ftc (ar/content/id01/model.ftc) 4D Time Window + Clean Export
    // =========================================================================
    await page.setInputFiles('#file', REAL_FTC_PATH);
    await page.waitForFunction(() => document.getElementById('name')?.textContent?.includes('model.ftc'), null, { timeout: 30000 });
    await page.waitForFunction(() => document.getElementById('transport')?.disabled === false, null, { timeout: 45000 });
    await page.waitForFunction(() => document.getElementById('error')?.textContent === '0x0000', null, { timeout: 15000 });
    await page.click('#cleanupToggle');
    await waitFrames(page, 6);
    const ftcOrigSeg = await page.evaluate(() => window.__cleanupWorkbench.getTelemetry().counts.total);
    assert.ok(ftcOrigSeg > 10000);
    // Enable 4D Time Scope Window [0.00s, 0.35s] -> Select All in Window -> verify subset (strictly < total)
    await page.click('#cwTimeModeButtons button[data-tmode="window"]');
    await page.fill('#cwTimeTStart', '0.00');
    await page.fill('#cwTimeTEnd', '0.35');
    await page.locator('#cwTimeTEnd').dispatchEvent('change');
    await page.click('#cwSelectAll');
    await page.waitForFunction(() => (window.__cleanupWorkbench?.getTelemetry()?.counts?.selected ?? 0) > 0);
    const ftcWinSel = await page.evaluate(() => window.__cleanupWorkbench.getTelemetry().counts.selected);
    assert.ok(ftcWinSel > 0 && ftcWinSel < ftcOrigSeg, `Expected 4D time window subset, got ${ftcWinSel}/${ftcOrigSeg}`);
    // Shrink selection via 2D heatmap preset (so remaining segment stays non-empty and realistic)
    await page.click('#cwHeatmapFloaterPreset');
    await page.waitForFunction(() => (window.__cleanupWorkbench?.getTelemetry()?.counts?.selected ?? 0) > 0);
    const ftcDelSel = await page.evaluate(() => window.__cleanupWorkbench.getTelemetry().counts.selected);
    await page.click('#cwDelSel');
    await page.waitForFunction(exp => window.__cleanupWorkbench?.getTelemetry()?.counts?.deleted === exp, ftcDelSel);
    await page.click('#cwCleanExportBtn');
    await page.waitForFunction(() => document.getElementById('cwCleanExportStatus')?.classList.contains('ok'), null, { timeout: 60000 });
    const ftcExp = await page.evaluate(() => window.__cleanupWorkbench.getTelemetry().lastCleanExport);
    assert.equal(ftcExp.format, 'ftc');
    assert.equal(ftcExp.deletedTotalPoints, ftcDelSel);
    assert.equal(ftcExp.cleanedTotalPoints, ftcExp.sourceTotalPoints - ftcDelSel);
    reportData.realFtcExport = { seg0Total: ftcOrigSeg, windowSelected: ftcWinSel, ...ftcExp };
    console.log(`PASS [D]: Real .ftc (model.ftc) 4D time-window (${ftcWinSel}/${ftcOrigSeg}) + Clean Export (${ftcExp.sourceTotalPoints} -> ${ftcExp.cleanedTotalPoints})`);

    // Close asset and verify 0 console errors & 0 WebGL errors
    await page.click('#close');
    await waitFrames(page, 3);
    assert.equal(await page.locator('#error').textContent(), '0x0000');
    assert.deepEqual(errors, [], 'Unexpected console/page errors: ' + errors.join('; '));

    fs.writeFileSync(path.join(OUT_DIR, 'metrics.json'), JSON.stringify(reportData, null, 2));
    console.log('ALL E2E CHECKS PASSED: 0 console errors, 0 WebGL errors, 4 screenshots saved.');
  } finally {
    await browser?.close();
    srv.stop();
  }
}

run().catch(err => {
  console.error(err);
  process.exitCode = 1;
});

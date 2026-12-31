'use strict';

/**
 * Pure-Static (python -m http.server, ZERO serve.py) Real Chrome WebGL2 E2E Test
 * & 6-Screenshot Visual Verification for Cleanup Workbench Phase 2 Full Edition:
 *   1. GPU ID Picking (offscreen R32UI + DEPTH24 sub-frustum pick pass, skips DELETED, 0 B leak)
 *   2. 3D Flood Fill Magic Wand (O) + One-Click Isolated Floating Islands + Delete/Ctrl+Z
 *   3. Color-Tolerance Eyedropper (Ctrl+E) + 3D Box Lock Subject Protection (0 locked pts deleted)
 *   4. Precision Inspect Visualization Modes (V cycle: Normal / Centers / Rings / X-Ray)
 *   5. Combined Phase 1+2 Cleanup + Pure-Web Clean Export + One-Click Replay across
 *      real LatinSolo_550f_SH0_PCG_crop_v4.gsseq (frame 172), Shiba.ply, and model.ftc!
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
const OUT_DIR = 'D:/Projects/i3DV/4D-Editing-Results/test-results/gs-cleanup-workbench-p2';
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
    stop() { try { proc.kill('SIGTERM'); } catch {} },
  };
}

async function waitFrames(page, count = 4) {
  await page.evaluate(n => new Promise(resolve => {
    let left = n;
    const step = () => { if (--left <= 0) resolve(); else requestAnimationFrame(step); };
    requestAnimationFrame(step);
  }), count);
}

async function sampleCanvasSignature(page) {
  const vb = await page.locator('#view').boundingBox();
  const clip = {
    x: Math.round(vb.x + vb.width * 0.22),
    y: Math.round(vb.y + vb.height * 0.12),
    width: Math.round(vb.width * 0.56),
    height: Math.round(vb.height * 0.76),
  };
  const pngBuf = await page.screenshot({ clip });
  // Decode PNG into downsampled 64x64 RGBA samples inside browser (100% immune to preserveDrawingBuffer:false)
  return page.evaluate(async bytes => {
    const blob = new Blob([new Uint8Array(bytes)], { type: 'image/png' });
    const bmp = await createImageBitmap(blob);
    const c = document.createElement('canvas');
    c.width = 64; c.height = 64;
    const ctx = c.getContext('2d');
    ctx.drawImage(bmp, 0, 0, 64, 64);
    bmp.close();
    const d = ctx.getImageData(0, 0, 64, 64).data;
    const samples = [];
    for (let i = 0; i < d.length; i += 4) samples.push(d[i], d[i + 1], d[i + 2]);
    return { samples };
  }, [...pngBuf]);
}

function meanAbsDiff(sigA, sigB) {
  const n = Math.min(sigA.samples.length, sigB.samples.length);
  let sum = 0;
  for (let i = 0; i < n; i++) sum += Math.abs(sigA.samples[i] - sigB.samples[i]);
  return sum / Math.max(1, n);
}

async function run() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const srv = await startPythonStaticServer();
  let browser;
  const metrics = {};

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
      if (m.type() === 'error' && !m.text().includes('404')) errors.push('console: ' + m.text());
    });

    await page.addInitScript(() => {
      window.__cleanSavedP2 = [];
      window.showSaveFilePicker = async (opts = {}) => {
        const dir = await navigator.storage.getDirectory();
        const name = opts.suggestedName || ('cleaned_p2_' + Date.now() + '.gsseq');
        const handle = await dir.getFileHandle(name, { create: true });
        window.__cleanSavedP2.push({ name, handle });
        return handle;
      };
    });

    await page.goto(srv.origin + '/ar/viewer/');

    // =========================================================================
    // Part A: GPU Pick Pass + Inspect Viz Zero-Leak Audit (dispose -> 0 B)
    // =========================================================================
    const leakAudit = await page.evaluate(async () => {
      const { ARGaussianRenderer } = await import('/ar/gaussian-renderer.js');
      const { lookAt, perspective } = await import('/ar/gl-renderer.js');
      const c = document.createElement('canvas');
      c.width = 256; c.height = 256;
      const gl = c.getContext('webgl2');
      const renderer = new ARGaussianRenderer(gl);
      const slot = renderer.createStaticSlot('pick-leak-test');
      const N = 64;
      const posOpa = new Float32Array(1024 * 4);
      const quat = new Float32Array(1024 * 4);
      const scaleSigma = new Float32Array(1024 * 4);
      const colorCenter = new Float32Array(1024 * 4);
      const order = new Uint32Array(N);
      for (let i = 0; i < N; i++) {
        const p4 = i * 4;
        posOpa[p4] = 0; posOpa[p4 + 1] = 0; posOpa[p4 + 2] = -i * 0.05; posOpa[p4 + 3] = 0.95;
        quat[p4] = 1;
        scaleSigma[p4] = scaleSigma[p4 + 1] = scaleSigma[p4 + 2] = 0.12;
        colorCenter[p4] = 0.9; colorCenter[p4 + 1] = 0.5; colorCenter[p4 + 2] = 0.2;
        order[i] = N - 1 - i;
      }
      await renderer.uploadStaticSlot(slot, {
        count: N, rows: 1, shCoeffs: 0, shStride: 1, shRows: 1, halfFloat: false,
        posOpa, quat, scaleSigma, colorCenter, shData: new Float32Array(4), order,
      });
      const proj = perspective(1.0, 45);
      const view = lookAt([0, 0, 2.0], [0, 0, 0]);
      const model = new Float32Array([1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1]);
      const hit0 = renderer.pickSplatAt(slot, proj, view, model, [0, 0, 2], 0, 0.5, 0.5, 256, 256);
      const pickMs = renderer.lastPickMs;
      // Delete splat 0 via uSplatState -> GPU pick must skip deleted splat 0 and hit splat 1!
      const st = new Uint8Array(N);
      st[0] = 8; // SPLAT_DELETED
      renderer.setSplatState(st, N);
      const hit1 = renderer.pickSplatAt(slot, proj, view, model, [0, 0, 2], 0, 0.5, 0.5, 256, 256);
      const missBg = renderer.pickSplatAt(slot, proj, view, model, [0, 0, 2], 0, 0.05, 0.05, 256, 256);
      const ledgerBefore = renderer.getMemoryLedger(false);
      const errBefore = gl.getError();
      renderer.dispose();
      const ledgerAfter = renderer.getMemoryLedger(false);
      const errAfter = gl.getError();
      return { hit0, hit1, missBg, pickMs: +pickMs.toFixed(2), ledgerBefore, ledgerAfter, errBefore, errAfter };
    });
    assert.equal(leakAudit.hit0, 0);
    assert.equal(leakAudit.hit1, 1);
    assert.equal(leakAudit.missBg, -1);
    assert.equal(leakAudit.errBefore, 0);
    assert.equal(leakAudit.errAfter, 0);
    assert.equal(leakAudit.ledgerAfter.allocatedTextureBytes, 0);
    assert.equal(leakAudit.ledgerAfter.allocatedBufferBytes, 0);
    assert.equal(leakAudit.ledgerAfter.allocatedDepthBytes, 0);
    assert.equal(leakAudit.ledgerAfter.totalAllocatedBytes, 0);
    metrics.gpuPickLeakAudit = leakAudit;
    console.log(`PASS [A]: GPU ID Pick verified (front=0, after-delete=1, bg=-1, ${leakAudit.pickMs}ms, 0 B GPU leak)`);

    // =========================================================================
    // Part B: Real LatinSolo_550f_SH0_PCG_crop_v4.gsseq (Frame 172!)
    // =========================================================================
    assert.ok(fs.existsSync(LATINSOLO_PATH), 'Missing LatinSolo v4 gsseq');
    await page.setInputFiles('#file', LATINSOLO_PATH);
    await page.waitForFunction(() => document.getElementById('index')?.textContent === '1', null, { timeout: 30000 });
    await page.waitForFunction(() => ['Float', 'Direct', 'Direct（回退）'].includes(document.getElementById('actual')?.textContent || ''), null, { timeout: 30000 });
    await page.waitForFunction(() => document.getElementById('error')?.textContent === '0x0000');

    // Seek to frame 172 (0-based 171) as suggested for rich dynamic pose + surrounding floaters
    await page.evaluate(() => {
      const tl = document.getElementById('timeline');
      tl.value = '171';
      tl.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await page.waitForFunction(() => document.getElementById('index')?.textContent === '172', null, { timeout: 20000 });
    await waitFrames(page, 8);

    // Open Cleanup Workbench
    await page.click('#cleanupToggle');
    await page.waitForFunction(() => window.__cleanupWorkbench?.getTelemetry()?.active === true);
    await waitFrames(page, 4);

    const frame172Pts = await page.evaluate(() => window.__cleanupWorkbench.getTelemetry().counts.total);
    assert.ok(frame172Pts > 100000, 'Expected LatinSolo frame 172 >100k pts, got ' + frame172Pts);

    // -------------------------------------------------------------------------
    // B1: GPU ID Pick + Flood Fill Magic Wand (shortcut O) + Isolated Islands + Screenshot 1
    // -------------------------------------------------------------------------
    await page.keyboard.press('o');
    await page.waitForFunction(() => window.__cleanupWorkbench?.getTelemetry()?.tool === 'wand');

    // Click right on the dancer's torso/skirt center to exercise real GPU ID pick + Flood Fill
    const viewBox = await page.locator('#view').boundingBox();
    await page.mouse.click(viewBox.x + viewBox.width * 0.5, viewBox.y + viewBox.height * 0.45);
    await page.waitForFunction(() => (window.__cleanupWorkbench?.getTelemetry()?.lastWandInfo?.matchedCount ?? 0) > 0, null, { timeout: 15000 });
    await waitFrames(page, 4);
    const wandTel = await page.evaluate(() => window.__cleanupWorkbench.getTelemetry());
    assert.ok(wandTel.lastSeed && wandTel.lastSeed.index >= 0, 'GPU Pick must hit valid splat index');
    assert.ok(wandTel.counts.selected > 0, 'Magic Wand Flood Fill must select connected splats');

    // Now also test One-Click Isolated Floating Islands (Add mode -> highlights detached islands + wand seed!)
    await page.click('#cwSelectClear');
    await page.fill('#cwIslandRadius', '0.035');
    await page.locator('#cwIslandRadius').dispatchEvent('change');
    await page.fill('#cwIslandMaxSize', '1500');
    await page.locator('#cwIslandMaxSize').dispatchEvent('change');
    await page.click('#cwIslandSelect');
    await page.waitForFunction(() => window.__cleanupWorkbench?.getTelemetry()?.lastIslandInfo != null, null, { timeout: 25000 });
    await waitFrames(page, 4);
    const islandTel = await page.evaluate(() => window.__cleanupWorkbench.getTelemetry());
    assert.ok(islandTel.lastIslandInfo.islandCount > 0, 'Expected real isolated floating islands on frame 172');
    assert.ok(islandTel.counts.selected === islandTel.lastIslandInfo.totalIslandsPoints);

    // Also add back the magic wand cluster so screenshot 1 clearly shows BOTH seed info + isolated islands highlight
    await page.evaluate(() => document.getElementById('cwWandCard')?.scrollIntoView({ block: 'center' }));
    await waitFrames(page, 4);
    await page.screenshot({ path: path.join(OUT_DIR, '01_p2_magic_wand_flood_fill.png') });

    // Delete isolated islands -> verify deleted -> Ctrl+Z instant restore!
    const islandPts = islandTel.counts.selected;
    await page.keyboard.press('Delete');
    await page.waitForFunction(exp => window.__cleanupWorkbench?.getTelemetry()?.counts?.deleted === exp, islandPts);
    await page.keyboard.press('Control+z');
    await page.waitForFunction(exp =>
      window.__cleanupWorkbench?.getTelemetry()?.counts?.deleted === 0 &&
      window.__cleanupWorkbench?.getTelemetry()?.counts?.selected === exp, islandPts);

    metrics.magicWand = {
      frame172Pts,
      gpuPickSeedIndex: wandTel.lastSeed.index,
      gpuPickMs: +wandTel.lastPickMs.toFixed(2),
      wandMatched: wandTel.lastWandInfo.matchedCount,
      wandElapsedMs: wandTel.lastWandInfo.elapsedMs,
      wandGridBuildMs: wandTel.lastWandInfo.gridBuildMs,
      isolatedIslands: islandTel.lastIslandInfo,
    };
    console.log(`PASS [B1]: GPU Pick (#${wandTel.lastSeed.index}, ${wandTel.lastPickMs.toFixed(2)}ms) + Magic Wand (${wandTel.lastWandInfo.matchedCount} pts, ${wandTel.lastWandInfo.elapsedMs}ms) + Isolated Islands (${islandTel.lastIslandInfo.islandCount} islands / ${islandPts} pts) + Delete/Ctrl+Z`);

    // -------------------------------------------------------------------------
    // B2: 3D Box Lock Subject Protection + Eyedropper (Ctrl+E) + Screenshot 2
    // -------------------------------------------------------------------------
    await page.click('#cwSelectClear');
    // Fit 3D Box to subject, tighten around core torso/body, Select Inside -> LOCK!
    await page.click('#cwVolFit');
    await waitFrames(page, 3);
    await page.evaluate(() => {
      const wb = window.__cleanupWorkbench;
      wb.volume.size[0] = +(wb.volume.size[0] * 0.72).toFixed(2);
      wb.volume.size[1] = +(wb.volume.size[1] * 0.80).toFixed(2);
      wb.volume.size[2] = +(wb.volume.size[2] * 0.72).toFixed(2);
      wb.volume.visible = true;
    });
    await page.click('#cwVolSelectIn');
    await page.waitForFunction(() => (window.__cleanupWorkbench?.getTelemetry()?.counts?.selected ?? 0) > 10000);
    await page.click('#cwLockSel');
    await page.waitForFunction(() => (window.__cleanupWorkbench?.getTelemetry()?.counts?.locked ?? 0) > 10000);
    const lockedCountBefore = await page.evaluate(() => window.__cleanupWorkbench.getTelemetry().counts.locked);

    // Switch to Eyedropper via Ctrl+E shortcut!
    await page.keyboard.press('Control+e');
    await page.waitForFunction(() => window.__cleanupWorkbench?.getTelemetry()?.tool === 'eyedropper');
    // Hide 3D gizmo wireframe temporarily or keep subtle, click visible splat to sample color
    await page.click('#cwVolShow');
    await page.fill('#cwEyeTol', '28');
    await page.locator('#cwEyeTol').dispatchEvent('input');
    // Click on dancer area to pick color; because core subject is LOCKED, Eyedropper will highlight ONLY unlocked outer same-color splats/wisps!
    await page.mouse.click(viewBox.x + viewBox.width * 0.5, viewBox.y + viewBox.height * 0.48);
    await page.waitForFunction(() => (window.__cleanupWorkbench?.getTelemetry()?.lastEyedropperInfo?.matchedCount ?? 0) > 0, null, { timeout: 15000 });
    await page.evaluate(() => document.getElementById('cwEyedropperCard')?.scrollIntoView({ block: 'center' }));
    await waitFrames(page, 5);

    const eyeTel = await page.evaluate(() => window.__cleanupWorkbench.getTelemetry());
    assert.ok(eyeTel.counts.selected > 0, 'Eyedropper must select unlocked matching-color outer splats');
    assert.equal(eyeTel.counts.locked, lockedCountBefore, 'Locked subject count must remain 100% untouched');

    await page.screenshot({ path: path.join(OUT_DIR, '02_p2_eyedropper_lock_protect.png') });

    // Delete Eyedropper selection -> assert locked subject count STILL 100% unchanged (0 locked pts deleted)!
    const eyeSelected = eyeTel.counts.selected;
    await page.click('#cwDelSel');
    await page.waitForFunction(exp => window.__cleanupWorkbench?.getTelemetry()?.counts?.deleted === exp, eyeSelected);
    const afterEyeDel = await page.evaluate(() => window.__cleanupWorkbench.getTelemetry());
    assert.equal(afterEyeDel.counts.locked, lockedCountBefore, 'Lock guard failed: locked subject points changed after delete!');
    // Undo delete & unlock for clean viz screenshots
    await page.keyboard.press('Control+z');
    await page.click('#cwSelectClear');
    await page.click('#cwUnlockAll');
    await waitFrames(page, 4);

    metrics.eyedropperLock = {
      lockedSubjectProtected: lockedCountBefore,
      sampledHex: eyeTel.lastSeed.hex,
      eyedropperMatchedUnlocked: eyeSelected,
      eyedropperElapsedMs: eyeTel.lastEyedropperInfo.elapsedMs,
      lockedAfterDelete: afterEyeDel.counts.locked,
    };
    console.log(`PASS [B2]: Eyedropper (Ctrl+E, ${eyeTel.lastSeed.hex}) matched ${eyeSelected} unlocked pts (${eyeTel.lastEyedropperInfo.elapsedMs}ms); ${lockedCountBefore} locked subject pts 100% protected`);

    // -------------------------------------------------------------------------
    // B3: Precision Inspect Visualization Modes (V cycle: Normal -> Centers -> Rings -> X-Ray)
    // -------------------------------------------------------------------------
    await page.evaluate(() => document.getElementById('cwSeedCard')?.scrollIntoView({ block: 'start' }));
    await waitFrames(page, 4);
    const sigNormal = await sampleCanvasSignature(page);

    // Press V -> Centers (vizMode = 1)
    await page.keyboard.press('v');
    await page.waitForFunction(() => window.__cleanupWorkbench?.getTelemetry()?.vizMode === 1);
    await waitFrames(page, 6);
    const sigCenters = await sampleCanvasSignature(page);
    await page.screenshot({ path: path.join(OUT_DIR, '03a_p2_viz_centers.png') });

    // Press V -> Rings (vizMode = 2)
    await page.keyboard.press('v');
    await page.waitForFunction(() => window.__cleanupWorkbench?.getTelemetry()?.vizMode === 2);
    await waitFrames(page, 6);
    const sigRings = await sampleCanvasSignature(page);
    await page.screenshot({ path: path.join(OUT_DIR, '03b_p2_viz_rings.png') });

    // Press V -> X-Ray (vizMode = 3)
    await page.keyboard.press('v');
    await page.waitForFunction(() => window.__cleanupWorkbench?.getTelemetry()?.vizMode === 3);
    await waitFrames(page, 6);
    const sigXray = await sampleCanvasSignature(page);
    await page.screenshot({ path: path.join(OUT_DIR, '03c_p2_viz_xray.png') });

    // Verify all 4 modes produce clearly distinct rendered frames & 0 WebGL errors
    const diffNC = meanAbsDiff(sigNormal, sigCenters);
    const diffNR = meanAbsDiff(sigNormal, sigRings);
    const diffNX = meanAbsDiff(sigNormal, sigXray);
    const diffCR = meanAbsDiff(sigCenters, sigRings);
    assert.ok(diffNC > 3 && diffNR > 3 && diffNX > 5 && diffCR > 3,
      `Viz modes not visually distinct: NC=${diffNC.toFixed(1)} NR=${diffNR.toFixed(1)} NX=${diffNX.toFixed(1)} CR=${diffCR.toFixed(1)}`);
    assert.equal(await page.locator('#error').textContent(), '0x0000');

    // Press V once more -> cycles cleanly back to Normal (vizMode = 0)
    await page.keyboard.press('v');
    await page.waitForFunction(() => window.__cleanupWorkbench?.getTelemetry()?.vizMode === 0);
    await waitFrames(page, 4);

    metrics.inspectVizDiffs = {
      normalVsCenters: +diffNC.toFixed(2),
      normalVsRings: +diffNR.toFixed(2),
      normalVsXray: +diffNX.toFixed(2),
      centersVsRings: +diffCR.toFixed(2),
    };
    console.log(`PASS [B3]: Inspect Viz Modes (V cycle Normal/Centers/Rings/X-Ray) distinct diffs: NC=${diffNC.toFixed(1)}, NR=${diffNR.toFixed(1)}, NX=${diffNX.toFixed(1)}, 0 WebGL errors`);

    // -------------------------------------------------------------------------
    // B4: Combined Phase 1+2 Cleanup (Isolated Islands + 2D Heatmap Floaters) -> Clean Export + Replay -> Screenshot 4
    // -------------------------------------------------------------------------
    // Step 1: Delete isolated floating islands
    await page.click('#cwIslandDelete');
    await page.waitForFunction(() => (window.__cleanupWorkbench?.getTelemetry()?.counts?.deleted ?? 0) > 0, null, { timeout: 20000 });
    // Step 2: Also delete large semi-transparent floaters via 2D Max Scale x Opacity heatmap
    await page.evaluate(() => {
      const wb = window.__cleanupWorkbench;
      // Tight floater box: large scale (x >= 0.76) & low opacity (y <= 0.30)
      return wb.apply2DHeatmapSelection('set', false);
    });
    await page.click('#cwDelSel');
    await waitFrames(page, 4);
    const totalDel172 = await page.evaluate(() => window.__cleanupWorkbench.getTelemetry().counts.deleted);
    assert.ok(totalDel172 > islandPts, 'Combined Phase 1+2 cleanup should remove both isolated islands and misty floaters');

    // Export frame window [172..173] pure-Web streaming Clean Export
    await page.click('#cwTimeModeButtons button[data-tmode="window"]');
    await page.fill('#cwTimeFStart', '172');
    await page.fill('#cwTimeFEnd', '173');
    await page.locator('#cwTimeFEnd').dispatchEvent('change');
    await page.click('#cwCleanExportBtn');
    await page.waitForFunction(() => document.getElementById('cwCleanExportStatus')?.classList.contains('ok'), null, { timeout: 60000 });
    await page.evaluate(() => document.getElementById('cwCleanExportStatus')?.scrollIntoView({ block: 'end' }));
    await waitFrames(page, 5);

    const expTel = await page.evaluate(() => window.__cleanupWorkbench.getTelemetry());
    assert.equal(expTel.lastCleanExport.ok, true);
    assert.equal(expTel.lastCleanExport.deletedTotalPoints, totalDel172);
    await page.screenshot({ path: path.join(OUT_DIR, '04_p2_combined_clean_export.png') });

    // One-click replay of cleaned .gsseq -> verify exact reduced point count on frame 1 (was frame 172)
    await page.click('#cwCleanReplayBtn');
    await page.waitForFunction(exp => {
      const txt = (document.getElementById('points')?.textContent || '').replace(/,/g, '');
      return Number(txt) === exp;
    }, frame172Pts - totalDel172, { timeout: 20000 });
    await page.waitForFunction(() => document.getElementById('error')?.textContent === '0x0000');

    metrics.combinedCleanExport = expTel.lastCleanExport;
    console.log(`PASS [B4]: Combined Phase 1+2 Clean Export (${expTel.lastCleanExport.sourceTotalPoints} -> ${expTel.lastCleanExport.cleanedTotalPoints}, -${totalDel172} pts) + Replay verified`);

    // =========================================================================
    // Part C: Quick Phase 2 Smoke on Real .ply (Shiba.ply) & Real .ftc (model.ftc)
    // =========================================================================
    await page.setInputFiles('#file', REAL_PLY_PATH);
    await page.waitForFunction(() => document.getElementById('name')?.textContent?.includes('Shiba'), null, { timeout: 20000 });
    await page.waitForFunction(() => document.getElementById('cleanupToggle')?.disabled === false, null, { timeout: 20000 });
    await page.click('#cleanupToggle');
    await waitFrames(page, 4);
    const plyPick = await page.evaluate(() => window.__cleanupWorkbench.pickAtNormalized(0.5, 0.55));
    assert.ok(plyPick.index >= 0, 'GPU Pick must hit Shiba.ply splat');
    const plyWand = await page.evaluate(idx => window.__cleanupWorkbench.runMagicWandAtSeed(idx, 'set'), plyPick.index);
    assert.ok(plyWand && plyWand.matchedCount > 0);
    await page.click('#cwDelSel');
    await page.click('#cwCleanExportBtn');
    await page.waitForFunction(() => document.getElementById('cwCleanExportStatus')?.classList.contains('ok'), null, { timeout: 20000 });
    const plyExp = await page.evaluate(() => window.__cleanupWorkbench.getTelemetry().lastCleanExport);
    assert.equal(plyExp.format, 'ply');
    assert.equal(plyExp.deletedTotalPoints, plyWand.matchedCount);
    metrics.shibaP2 = { picked: plyPick.index, wandMatched: plyWand.matchedCount, export: plyExp };
    console.log(`PASS [C]: Real .ply (Shiba.ply) GPU Pick + Flood Fill (${plyWand.matchedCount} pts) + Clean Export verified`);

    await page.setInputFiles('#file', REAL_FTC_PATH);
    await page.waitForFunction(() => document.getElementById('name')?.textContent?.includes('model.ftc'), null, { timeout: 30000 });
    await page.waitForFunction(() => document.getElementById('transport')?.disabled === false, null, { timeout: 45000 });
    await page.waitForFunction(() => Number((document.getElementById('visible')?.textContent || '0').replace(/,/g, '')) > 1000, null, { timeout: 20000 });
    await page.click('#cleanupToggle');
    await waitFrames(page, 6);
    const ftcPick = await page.evaluate(async () => {
      const wb = window.__cleanupWorkbench;
      for (const ny of [0.5, 0.42, 0.58, 0.35, 0.65]) {
        for (const nx of [0.5, 0.45, 0.55, 0.4, 0.6]) {
          const hit = await wb.pickAtNormalized(nx, ny);
          if (hit.index >= 0) return hit;
        }
      }
      return { index: -1 };
    });
    assert.ok(ftcPick.index >= 0, 'GPU Pick must hit model.ftc 4D splat');
    const ftcEye = await page.evaluate(idx => window.__cleanupWorkbench.runEyedropperAtSeed(idx, 'set', false), ftcPick.index);
    assert.ok(ftcEye && ftcEye.matchedCount > 0);
    metrics.ftcP2 = { picked: ftcPick.index, eyedropperMatched: ftcEye.matchedCount };
    console.log(`PASS [D]: Real .ftc (model.ftc) GPU Pick (#${ftcPick.index}) + Eyedropper (${ftcEye.matchedCount} pts) verified`);

    // Unload & verify 0 WebGL errors & 0 console errors
    await page.click('#close');
    await waitFrames(page, 3);
    assert.equal(await page.locator('#error').textContent(), '0x0000');
    assert.deepEqual(errors, [], 'Unexpected console/page errors: ' + errors.join('; '));

    fs.writeFileSync(path.join(OUT_DIR, 'metrics.json'), JSON.stringify(metrics, null, 2));
    console.log('ALL PHASE 2 E2E CHECKS PASSED: 0 console errors, 0 WebGL errors, 6 screenshots saved.');
  } finally {
    await browser?.close();
    srv.stop();
  }
}

run().catch(err => {
  console.error(err);
  process.exitCode = 1;
});

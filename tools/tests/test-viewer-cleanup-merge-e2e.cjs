'use strict';

/**
 * Pure-Static (python -m http.server, ZERO serve.py) Real Chrome WebGPU + CPU Fallback
 * End-to-End Test for the Unified GSSEQ Viewer Closed Loop:
 *   Cleanup Workbench (delete floaters) <-> WebGPU/CPU Moment-Matching Merge Preview <-> Pure-Web Streaming Export.
 *
 * Verifies:
 *   1. Real 550-frame LatinSolo_550f_SH0_PCG_crop_v4.gsseq on real Chrome WebGPU:
 *      - Delete real floaters in Cleanup Workbench -> main export badge updates automatically
 *      - Moment-Matching Merge preview shows "原始 N 点 → 清理后 M 点 → 矩匹配合并 K 点 · WebGPU ...ms"
 *      - Undo (Ctrl+Z) invalidates merge cache & hides cleanup badge; Redo (Ctrl+Y) restores linkage
 *      - Main Export Bar streaming export (OPFS FSA) produces valid .gsseq with every frame <= maxPoints
 *      - Cleanup Workbench Clean Export + "导出时同步矩匹配合并至目标点数" checkbox exports & replays cleanly
 *   2. Synthetic multi-frame v4 .gsseq with explicit far-out floater cluster (x >= 4.0, z >= 4.0)
 *      on BOTH WebGPU Chrome (FSA) AND No-WebGPU CPU Fallback Chrome (Blob):
 *      - Mark far-out floaters SPLAT_DELETED -> live merge preview reflects cleaned count
 *      - Exported .gsseq decoded back verifies 0 residual points in deleted floater zone & exact <= maxPoints
 *      - 0 console errors / 0 page errors / 0 WebGL errors
 *
 * Saves 3 visual verification screenshots under:
 *   D:/Projects/i3DV/4D-Editing-Results/test-results/viewer-cleanup-merge-bridge/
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
const { mortonOrder, packFrameTo4dv1 } = require('../converters/pack-gs4d-gsseq-v4.cjs');

const OUT_DIR = 'D:/Projects/i3DV/4D-Editing-Results/test-results/viewer-cleanup-merge-bridge';
const LATINSOLO_PATH = 'D:/Projects/i3DV/4D-Editing-Results/dist/LatinSolo_550f_SH0_PCG_crop_v4.gsseq';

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

function makeSyntheticV4WithFloaters() {
  const frameSpecs = [
    { core: 2000, floaters: 300 },
    { core: 1500, floaters: 250 },
    { core: 1300, floaters: 200 },
  ];
  const frameBufs = [];
  const counts = [];
  for (let f = 0; f < frameSpecs.length; f++) {
    const { core, floaters } = frameSpecs[f];
    const count = core + floaters;
    const pos = new Float32Array(count * 3);
    const logScale = new Float32Array(count * 3);
    const quat = new Float32Array(count * 4);
    const rgb = new Float32Array(count * 3);
    const alpha = new Float32Array(count);
    const sh45 = new Float32Array(count * 45);
    const srcIdx = new Uint32Array(count);
    for (let i = 0; i < count; i++) {
      srcIdx[i] = i;
      const p3 = i * 3, p4 = i * 4;
      if (i < core) {
        const t = i / core;
        const a = t * 32 + f * 0.6;
        const r = 0.28 + 0.06 * Math.sin(i * 0.37);
        pos[p3] = r * Math.cos(a);
        pos[p3 + 1] = t * 1.4;
        pos[p3 + 2] = r * Math.sin(a);
        logScale[p3] = Math.log(0.008);
        logScale[p3 + 1] = Math.log(0.006);
        logScale[p3 + 2] = Math.log(0.004);
        rgb[p3] = 0.3 + 0.4 * Math.abs(Math.sin(a));
        rgb[p3 + 1] = 0.4 + 0.4 * t;
        rgb[p3 + 2] = 0.3 + 0.4 * Math.abs(Math.cos(a));
        alpha[i] = 0.72;
      } else {
        const u = (i - core) / floaters;
        pos[p3] = 4.6 + 0.5 * Math.cos(u * 17 + f);
        pos[p3 + 1] = 2.0 + 0.4 * u;
        pos[p3 + 2] = 4.6 + 0.5 * Math.sin(u * 17 + f);
        logScale[p3] = Math.log(0.012);
        logScale[p3 + 1] = Math.log(0.011);
        logScale[p3 + 2] = Math.log(0.009);
        rgb[p3] = 0.95; rgb[p3 + 1] = 0.12; rgb[p3 + 2] = 0.12;
        alpha[i] = 0.93;
      }
      quat[p4] = 1;
    }
    const order = mortonOrder(pos, count, {});
    const fb = packFrameTo4dv1({ count, srcIdx, pos, logScale, quat, rgb, alpha }, order, sh45, 0);
    fb[13] |= 2;
    frameBufs.push(fb);
    counts.push(count);
  }
  const headerReserve = 4096;
  let cursor = headerReserve;
  const frames = [];
  const parts = [];
  for (let i = 0; i < frameBufs.length; i++) {
    const fb = frameBufs[i];
    frames.push({ sourceFrame: 100 + i, offset: cursor, byteLength: fb.length, points: counts[i] });
    const next = (cursor + fb.length + 7) & ~7;
    parts.push(fb);
    if (next > cursor + fb.length) parts.push(Buffer.alloc(next - cursor - fb.length));
    cursor = next;
  }
  const hdrJson = Buffer.from(JSON.stringify({
    version: 4, codec: 'chunk-4dv', compression: 'none', name: 'synth-floater-v4', fps: 25,
    frameCount: frames.length, frames,
  }), 'utf8');
  const prefix = Buffer.alloc(headerReserve, 0x20);
  prefix.write('GSEQ', 0, 'ascii');
  prefix.writeUInt32LE(headerReserve - 8, 4);
  hdrJson.copy(prefix, 8);
  return Buffer.concat([prefix, ...parts]);
}

async function runSyntheticFloaterFlow(page, v4Buf, expectedBackendLabel, useFsa) {
  await page.setInputFiles('#file', {
    name: 'synth_floaters_v4.gsseq',
    mimeType: 'application/octet-stream',
    buffer: v4Buf,
  });
  await page.waitForFunction(() => document.getElementById('index')?.textContent === '1', null, { timeout: 20000 });
  await page.waitForFunction(() => ['Float', 'Direct', 'Direct（回退）'].includes(document.getElementById('actual')?.textContent || ''), null, { timeout: 20000 });
  await page.waitForFunction(() => document.getElementById('error')?.textContent === '0x0000');

  // Open Cleanup Workbench and delete the far-out floater cluster on frame 0 (using 3D Box around core subject -> Crop Outside)
  await page.click('#cleanupToggle');
  await page.waitForFunction(() => window.__cleanupWorkbench?.getTelemetry()?.active === true);
  await page.evaluate(async () => {
    const wb = window.__cleanupWorkbench;
    wb.volume.type = 'box';
    wb.volume.center = [0, 0.7, 0];
    wb.volume.size = [2.0, 2.5, 2.0];
    wb.volume.rotationDeg = [0, 0, 0];
    await wb.runVolumeAction('crop-outside');
  });
  await page.waitForFunction(() => window.__cleanupWorkbench?.getDeletedCount(0) === 300);
  assert.equal(await page.evaluate(() => window.__cleanupWorkbench.hasDeletions()), true);
  assert.equal(await page.evaluate(() => window.__cleanupWorkbench.getTotalDeletedFrames()), 1);

  // Close Cleanup Workbench -> main panel badge must show 300 deleted points (1 frame)
  await page.click('#cleanupToggle');
  await page.waitForFunction(() => document.getElementById('exportCleanupBadge')?.hidden === false);
  const badgeText = await page.locator('#exportCleanupBadge').textContent();
  assert.ok(badgeText.includes('300') && badgeText.includes('1 帧'), 'Unexpected cleanup badge: ' + badgeText);

  // Enable Moment-Matching Merge (1,000 pts) -> verify 3-stage preview summary & backend label
  await page.click('#filterModeMerge');
  await page.fill('#budgetInput', '1000');
  await page.locator('#budgetInput').dispatchEvent('change');
  await page.waitForFunction(() => {
    const r = document.getElementById('alphaRatio')?.textContent || '';
    return r.includes('原始 2,300 点 → 清理后 2,000 点 → 矩匹配合并 1,000 点');
  }, null, { timeout: 25000 });
  const ratioText = await page.locator('#alphaRatio').textContent();
  assert.ok(ratioText.includes(expectedBackendLabel), `Expected ${expectedBackendLabel} in ratio: ${ratioText}`);

  // Run browser streaming export -> inspect saved .gsseq and decode frame 0 & frame 2 back to 3D coords!
  await page.click('#exportBtn');
  await page.waitForFunction(() => document.getElementById('exportStatus')?.classList.contains('ok'), null, { timeout: 30000 });
  const detailText = await page.locator('#exportStatusDetail').textContent();
  assert.ok(detailText.includes('原始 5,550 → 清理后 5,250 → 导出 3,000'), 'Unexpected export detail: ' + detailText);
  assert.ok(detailText.includes(expectedBackendLabel), 'Expected backend in export detail: ' + detailText);

  // Read exported file directly (OPFS handle for FSA or preview click for Blob) & verify 0 residual floaters on frame 0
  const inspectRes = await page.evaluate(async ({ isFsa }) => {
    const src = await import('/ar/ply-sequence-source.js');
    const adapter = await import('/ar/viewer/cleanup/splat-data-adapter.js');
    let file;
    if (isFsa) {
      const last = window.__savedHandles[window.__savedHandles.length - 1];
      file = await last.handle.getFile();
    } else {
      // Grab latest downloaded blob URL or verify via one-click replay below
      return null;
    }
    const seq = await src.inspectGsseqFile(file);
    const f0Raw = await file.slice(seq.frames[0].offset, seq.frames[0].offset + seq.frames[0].byteLength).arrayBuffer();
    const f2Raw = await file.slice(seq.frames[2].offset, seq.frames[2].offset + seq.frames[2].byteLength).arrayBuffer();
    const f0Soa = adapter.extractFrameSoa(seq.codec, f0Raw);
    const f2Soa = adapter.extractFrameSoa(seq.codec, f2Raw);
    let f0Floaters = 0, f2Floaters = 0;
    for (let i = 0; i < f0Soa.count; i++) if (f0Soa.pos[i * 3] > 2.5 || f0Soa.pos[i * 3 + 2] > 2.5) f0Floaters++;
    for (let i = 0; i < f2Soa.count; i++) if (f2Soa.pos[i * 3] > 2.5 || f2Soa.pos[i * 3 + 2] > 2.5) f2Floaters++;
    return {
      points: seq.frames.map(f => f.points),
      f0Floaters,
      f2Floaters,
    };
  }, { isFsa: useFsa });

  if (useFsa) {
    assert.deepEqual(inspectRes.points, [1000, 1000, 1000]);
    assert.equal(inspectRes.f0Floaters, 0, 'Exported frame 0 leaked deleted far floaters!');
    assert.ok(inspectRes.f2Floaters > 0, 'Untouched frame 2 should preserve its far points');
  }

  // Click one-click replay to prove exported file reloads cleanly in viewer (works for BOTH FSA and Blob!)
  await page.click('#exportPreviewBtn');
  await page.waitForFunction(() => document.getElementById('points')?.textContent === '1,000', null, { timeout: 20000 });
  await page.waitForFunction(() => document.getElementById('error')?.textContent === '0x0000');

  // Even on Blob fallback, verify loaded frame 0 inside Cleanup Workbench has 0 points in floater zone!
  const replayFloaters = await page.evaluate(async () => {
    const wb = window.__cleanupWorkbench;
    await wb.setActive(true);
    wb.volume.type = 'box';
    wb.volume.center = [0, 0.7, 0];
    wb.volume.size = [2.0, 2.5, 2.0];
    wb.volume.rotationDeg = [0, 0, 0];
    await wb.runVolumeAction('select-outside');
    const sel = wb.getTelemetry().counts.selected;
    await wb.setActive(false);
    return sel;
  });
  assert.equal(replayFloaters, 0, 'Replayed exported frame 0 must have 0 points outside core box!');
  return { ratioText, detailText, replayFloaters };
}

async function run() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const srv = await startPythonStaticServer();
  const synthV4Buf = makeSyntheticV4WithFloaters();
  let gpuBrowser, cpuBrowser;
  const metrics = {};

  try {
    // =========================================================================
    // Part 1: Real Chrome WebGPU E2E on Real LatinSolo_550f_SH0_PCG_crop_v4.gsseq
    // =========================================================================
    gpuBrowser = await chromium.launch({
      headless: false,
      executablePath: fs.existsSync(CHROME_PATH) ? CHROME_PATH : undefined,
      args: ['--headless=new', '--enable-unsafe-webgpu', '--disable-gpu-sandbox'],
    });
    const page = await gpuBrowser.newPage({ viewport: { width: 1440, height: 900 } });
    const errors = [];
    page.on('pageerror', e => errors.push('pageerror: ' + e.message));
    page.on('console', m => {
      if (m.type() === 'error' && !m.text().includes('404')) errors.push('console: ' + m.text());
    });

    await page.addInitScript(() => {
      window.__savedHandles = [];
      window.showSaveFilePicker = async (opts = {}) => {
        const dir = await navigator.storage.getDirectory();
        const name = opts.suggestedName || ('bridge_' + Date.now() + '.gsseq');
        const handle = await dir.getFileHandle(name, { create: true });
        window.__savedHandles.push({ name, handle });
        return handle;
      };
    });

    await page.goto(srv.origin + '/ar/viewer/');

    assert.ok(fs.existsSync(LATINSOLO_PATH), 'Missing LatinSolo v4 gsseq: ' + LATINSOLO_PATH);
    await page.setInputFiles('#file', LATINSOLO_PATH);
    await page.waitForFunction(() => document.getElementById('index')?.textContent === '1', null, { timeout: 30000 });
    await page.waitForFunction(() => ['Float', 'Direct', 'Direct（回退）'].includes(document.getElementById('actual')?.textContent || ''), null, { timeout: 30000 });
    await page.waitForFunction(() => document.getElementById('error')?.textContent === '0x0000');
    await waitFrames(page, 5);

    // Step 1: Open Cleanup Workbench, delete real isolated floating islands on Frame 1
    await page.click('#cleanupToggle');
    await page.waitForFunction(() => window.__cleanupWorkbench?.getTelemetry()?.active === true);
    await waitFrames(page, 4);
    const origPts = await page.evaluate(() => window.__cleanupWorkbench.getTelemetry().counts.total);
    assert.ok(origPts > 100000, 'Expected LatinSolo frame 1 > 100k pts, got ' + origPts);

    await page.fill('#cwIslandRadius', '0.035');
    await page.locator('#cwIslandRadius').dispatchEvent('change');
    await page.fill('#cwIslandMaxSize', '1500');
    await page.locator('#cwIslandMaxSize').dispatchEvent('change');
    await page.click('#cwIslandDelete');
    await page.waitForFunction(() => (window.__cleanupWorkbench?.getDeletedCount(0) ?? 0) > 0, null, { timeout: 25000 });

    const delCount = await page.evaluate(() => window.__cleanupWorkbench.getDeletedCount(0));
    const revAfterDel = await page.evaluate(() => window.__cleanupWorkbench.getDeletionRevision());
    const cleanedPts = origPts - delCount;
    assert.ok(delCount > 0 && revAfterDel >= 1);

    // Step 2: Close Cleanup Workbench -> verify main panel badge + WebGPU Moment-Matching Merge Preview (100,000 pts)
    await page.click('#cleanupToggle');
    await page.waitForFunction(() => document.getElementById('exportCleanupBadge')?.hidden === false);
    const badgeReal = await page.locator('#exportCleanupBadge').textContent();
    assert.ok(badgeReal.includes('已联动清理工作台') && badgeReal.includes('1 帧'), badgeReal);

    await page.click('#filterModeMerge');
    await page.fill('#budgetInput', '100000');
    await page.locator('#budgetInput').dispatchEvent('change');
    await page.waitForFunction(() => {
      const r = document.getElementById('alphaRatio')?.textContent || '';
      return document.getElementById('alphaKept')?.textContent === '100,000' && r.includes('清理后') && r.includes('WebGPU');
    }, null, { timeout: 30000 });
    await waitFrames(page, 6);

    const previewRatioReal = await page.locator('#alphaRatio').textContent();
    assert.ok(previewRatioReal.includes('原始') && previewRatioReal.includes('清理后') && previewRatioReal.includes('矩匹配合并 100,000 点') && previewRatioReal.includes('WebGPU'),
      'Unexpected preview ratio: ' + previewRatioReal);

    // Screenshot 1: WebGPU live merged preview after cleanup + 3-stage summary + cleanup badge in main panel
    await page.evaluate(() => document.getElementById('alphaSection')?.scrollIntoView({ block: 'start' }));
    await waitFrames(page, 4);
    await page.screenshot({ path: path.join(OUT_DIR, '01_webgpu_cleanup_merge_preview.png') });

    // Step 3: Verify Undo invalidates merge cache & Redo restores linkage cleanly
    await page.click('#cleanupToggle');
    await page.keyboard.press('Control+z');
    await page.waitForFunction(prevRev =>
      window.__cleanupWorkbench?.getDeletedCount(0) === 0 &&
      window.__cleanupWorkbench?.getDeletionRevision() > prevRev, revAfterDel);
    await page.click('#cleanupToggle');
    await page.waitForFunction(() => document.getElementById('exportCleanupBadge')?.hidden === true);
    await page.waitForFunction(() => {
      const r = document.getElementById('alphaRatio')?.textContent || '';
      return document.getElementById('alphaKept')?.textContent === '100,000' && !r.includes('清理后') && r.includes('WebGPU');
    }, null, { timeout: 30000 });

    // Redo restores deletions and refreshes merge cache back to 3-stage cleaned preview!
    await page.click('#cleanupToggle');
    await page.keyboard.press('Control+y');
    await page.waitForFunction(exp => window.__cleanupWorkbench?.getDeletedCount(0) === exp, delCount);
    await page.click('#cleanupToggle');
    await page.waitForFunction(() => {
      const r = document.getElementById('alphaRatio')?.textContent || '';
      return document.getElementById('exportCleanupBadge')?.hidden === false && r.includes('清理后') && r.includes('WebGPU');
    }, null, { timeout: 30000 });

    // Step 4: Main Export Bar Streaming Export (frames 1..3, WebGPU + cleanup deletion automatically stripped!)
    await page.fill('#exportStartFrame', '1');
    await page.fill('#exportEndFrame', '3');
    await page.locator('#exportEndFrame').dispatchEvent('change');
    await page.click('#exportBtn');
    await page.waitForFunction(() => document.getElementById('exportStatus')?.classList.contains('ok'), null, { timeout: 60000 });
    await page.evaluate(() => document.getElementById('exportStatus')?.scrollIntoView({ block: 'end' }));
    await waitFrames(page, 4);

    const mainExpDetail = await page.locator('#exportStatusDetail').textContent();
    assert.ok(mainExpDetail.includes('WebGPU') && mainExpDetail.includes('清理后') && mainExpDetail.includes('剔除'), mainExpDetail);

    const mainExpInspect = await page.evaluate(async () => {
      const src = await import('/ar/ply-sequence-source.js');
      const last = window.__savedHandles[window.__savedHandles.length - 1];
      const file = await last.handle.getFile();
      const seq = await src.inspectGsseqFile(file);
      return { name: file.name, bytes: file.size, frameCount: seq.frames.length, points: seq.frames.map(f => f.points) };
    });
    assert.equal(mainExpInspect.frameCount, 3);
    assert.ok(mainExpInspect.points.every(p => p > 0 && p <= 100000), 'Exported points exceeded budget: ' + mainExpInspect.points);

    // Screenshot 2: Main export panel completed with cleanup + WebGPU merge details
    await page.screenshot({ path: path.join(OUT_DIR, '02_main_export_cleanup_merge_done.png') });

    // Step 5: Cleanup Workbench Clean Export with "导出时同步矩匹配合并至目标点数" checkbox (target 80,000, window 1..3)
    await page.click('#cleanupToggle');
    await page.click('#cwTimeModeButtons button[data-tmode="window"]');
    await page.fill('#cwTimeFStart', '1');
    await page.fill('#cwTimeFEnd', '3');
    await page.locator('#cwTimeFEnd').dispatchEvent('change');
    await page.check('#cwCleanMergeEnable');
    await page.fill('#cwCleanMergeBudget', '80000');
    await page.locator('#cwCleanMergeBudget').dispatchEvent('change');
    await page.click('#cwCleanExportBtn');
    await page.waitForFunction(() => document.getElementById('cwCleanExportStatus')?.classList.contains('ok'), null, { timeout: 60000 });
    await page.evaluate(() => document.getElementById('cwCleanExportStatus')?.scrollIntoView({ block: 'end' }));
    await waitFrames(page, 4);

    const wbExpTel = await page.evaluate(() => window.__cleanupWorkbench.getTelemetry().lastCleanExport);
    assert.equal(wbExpTel.ok, true);
    assert.equal(wbExpTel.merged, true);
    assert.equal(wbExpTel.maxPoints, 80000);
    assert.equal(wbExpTel.deletedTotalPoints, delCount);
    assert.ok(wbExpTel.outputTotalPoints <= 80000 * 3);

    // Screenshot 3: Cleanup Workbench Clean + Merge unified export done
    await page.screenshot({ path: path.join(OUT_DIR, '03_workbench_clean_merge_export.png') });

    // One-click replay from Cleanup Workbench -> frame 1 has <= 80,000 pts and 0 WebGL errors
    await page.click('#cwCleanReplayBtn');
    await page.waitForFunction(() => {
      const p = Number((document.getElementById('points')?.textContent || '').replace(/,/g, ''));
      return p > 0 && p <= 80000;
    }, null, { timeout: 20000 });
    await page.waitForFunction(() => document.getElementById('error')?.textContent === '0x0000');

    metrics.realLatinSolo = {
      origPts,
      deletedIslands: delCount,
      cleanedPts,
      previewRatioReal,
      mainExportFrames: mainExpInspect.points,
      workbenchCleanMerge: wbExpTel,
    };
    console.log(`PASS [Part 1 - Real LatinSolo WebGPU]: orig=${origPts}, deleted=${delCount}, preview="${previewRatioReal}", mainExport=${mainExpInspect.points.join('/')}, wbCleanMerge=${wbExpTel.outputTotalPoints}`);

    // =========================================================================
    // Part 2A: Synthetic Floater Cluster Zero-Leak Verification on WebGPU Chrome (FSA)
    // =========================================================================
    metrics.synthWebGpu = await runSyntheticFloaterFlow(page, synthV4Buf, 'WebGPU', true);
    assert.deepEqual(errors, []);
    console.log('PASS [Part 2A - Synthetic Floater WebGPU]: 0 deleted floaters leaked, exact 1000/1000/1000, 0 console errors');

    // =========================================================================
    // Part 2B: Synthetic Floater Cluster Zero-Leak Verification on No-WebGPU CPU Fallback Chrome (Blob)
    // =========================================================================
    cpuBrowser = await chromium.launch({
      headless: true,
      executablePath: fs.existsSync(CHROME_PATH) ? CHROME_PATH : undefined,
      args: ['--disable-features=WebGPU'],
    });
    const cpuPage = await cpuBrowser.newPage({ viewport: { width: 1440, height: 900 } });
    const cpuErrors = [];
    cpuPage.on('pageerror', e => cpuErrors.push('pageerror: ' + e.message));
    cpuPage.on('console', m => {
      if (m.type() === 'error' && !m.text().includes('404')) cpuErrors.push('console: ' + m.text());
    });
    await cpuPage.addInitScript(() => {
      Object.defineProperty(Navigator.prototype, 'gpu', { get: () => undefined, configurable: true });
      try { delete window.showSaveFilePicker; } catch { window.showSaveFilePicker = undefined; }
    });
    await cpuPage.goto(srv.origin + '/ar/viewer/');
    metrics.synthCpuFallback = await runSyntheticFloaterFlow(cpuPage, synthV4Buf, 'CPU', false);
    assert.deepEqual(cpuErrors, []);
    console.log('PASS [Part 2B - Synthetic Floater CPU Fallback + Blob]: 0 deleted floaters leaked, 0 console errors');

    fs.writeFileSync(path.join(OUT_DIR, 'e2e-metrics.json'), JSON.stringify(metrics, null, 2));
    console.log('ALL E2E CLOSED-LOOP CLEANUP <-> MERGE <-> EXPORT TESTS PASSED');
  } finally {
    await gpuBrowser?.close();
    await cpuBrowser?.close();
    srv.stop();
  }
}

run().catch(err => {
  console.error(err);
  process.exitCode = 1;
});

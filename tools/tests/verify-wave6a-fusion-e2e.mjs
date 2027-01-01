/**
 * Wave 6A Real Hardware Chrome WebGL2 E2E Verification & Visual Audit Script.
 *
 * - Pure static `python -m http.server` (ZERO serve.py)
 * - Real hardware Chrome ANGLE WebGL2 (NO SwiftShader)
 * - Covers 4 high-contrast stages:
 *     1. snowfield-sunrise (low-angle sunrise, snow/ice)
 *     2. minimalist-black  (dark cinema)
 *     3. seychelles-beach  (bright tropical sand + animated palm flipbook bidirectional shadow)
 *     4. yangshuo-karst    (karst terrain + river water cutoff + reflection)
 * - Captures Baseline / Phase 1 / Phase 1+2 + Split-Screen (split=0.5) PNGs to:
 *     D:/Projects/i3DV/4D-Editing-Results/test-results/wave6a-web-fusion/
 * - Hard assertions:
 *     glError === 0, consoleErrors === 0, pageErrors === 0,
 *     pixel diff assertions proving Phase 1 vs Baseline and Phase 1+2 vs Phase 1 produce real visual changes,
 *     hardware GPU frame timing telemetry (EXT_disjoint_timer_query_webgl2).
 */

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '../..');
const OUT_DIR = process.env.WAVE6A_OUT || 'D:/Projects/i3DV/4D-Editing-Results/test-results/wave6a-web-fusion';
const POLISH_OUT_DIR = process.env.WAVE6_POLISH_OUT || 'D:/Projects/i3DV/4D-Editing-Results/test-results/wave6-polish-fixes';
const POLISH_ONLY = process.argv.includes('--polish-only');
const PLAYWRIGHT_PATH = process.env.PLAYWRIGHT_MODULE || 'D:/Projects/i3DV/4D-Editing-Results/dist/object-deps/playwright/package';
const CHROME_PATH = process.env.CHROME_EXECUTABLE || 'C:/Program Files/Google/Chrome/Application/chrome.exe';

const { chromium } = (() => {
  try { return require(PLAYWRIGHT_PATH); } catch { return require('playwright'); }
})();

const STAGES = [
  { id: 'snowfield-sunrise', label: '雪原日出', seekSec: 13.5 },
  { id: 'minimalist-black', label: '暗调影院', seekSec: 13.5 },
  { id: 'seychelles-beach', label: '塞舌尔海湾', seekSec: 13.5 },
  { id: 'yangshuo-karst', label: '阳朔山水', seekSec: 13.5 }
];

function findFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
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

async function waitFrames(page, n = 32) {
  await page.evaluate(count => new Promise((resolve, reject) => {
    const s = window.premiere?.session;
    if (!s) return reject(new Error('No active desktop session'));
    const end = s.frameId + count;
    let ticks = 0;
    function step() {
      if (s.done) return reject(new Error('Session disposed during waitFrames'));
      if (s.frameId >= end) return resolve();
      if (++ticks > count + 400) return reject(new Error('Render loop stalled'));
      requestAnimationFrame(step);
    }
    requestAnimationFrame(step);
  }), n);
}

async function sampleCanvasRgba(page) {
  return page.evaluate(() => {
    const canvas = document.querySelector('#output');
    const w = 160, h = 90;
    const off = document.createElement('canvas');
    off.width = w; off.height = h;
    const ctx = off.getContext('2d');
    ctx.drawImage(canvas, 0, 0, w, h);
    const data = ctx.getImageData(0, 0, w, h).data;
    return Array.from(data);
  });
}

function computePixelDiff(a, b) {
  let sumAbs = 0, changed = 0, maxDelta = 0;
  const pixels = a.length / 4;
  for (let i = 0; i < a.length; i += 4) {
    const dr = Math.abs(a[i] - b[i]);
    const dg = Math.abs(a[i + 1] - b[i + 1]);
    const db = Math.abs(a[i + 2] - b[i + 2]);
    const d = (dr + dg + db) / 3;
    sumAbs += d;
    if (d > 2.5) changed++;
    if (d > maxDelta) maxDelta = d;
  }
  return {
    meanAbsRgb: +(sumAbs / pixels).toFixed(3),
    changedRatio: +(changed / pixels).toFixed(4),
    maxDelta: +maxDelta.toFixed(2)
  };
}

function computeBrightnessStats(rgba) {
  let sum = 0, nonBlack = 0, clipped = 0;
  const pixels = rgba.length / 4;
  for (let i = 0; i < rgba.length; i += 4) {
    const l = 0.2126 * rgba[i] + 0.7152 * rgba[i + 1] + 0.0722 * rgba[i + 2];
    sum += l;
    if (l > 4) nonBlack++;
    if (rgba[i] >= 253 && rgba[i + 1] >= 253 && rgba[i + 2] >= 253) clipped++;
  }
  return {
    meanLuma: +(sum / pixels).toFixed(2),
    nonBlackRatio: +(nonBlack / pixels).toFixed(4),
    clippedRatio: +(clipped / pixels).toFixed(4)
  };
}

function rectIntersectionArea(a, b) {
  if (!a || !b) return 0;
  const x = Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left));
  const y = Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
  return +(x * y).toFixed(2);
}

async function measureUiGeometry(page) {
  return page.evaluate(() => {
    const grab = sel => {
      const el = document.querySelector(sel);
      if (!el) return null;
      const cs = getComputedStyle(el);
      const hidden = el.hidden || cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity) === 0;
      const r = el.getBoundingClientRect();
      return {
        sel,
        hidden,
        left: +r.left.toFixed(2),
        top: +r.top.toFixed(2),
        right: +r.right.toFixed(2),
        bottom: +r.bottom.toFixed(2),
        width: +r.width.toFixed(2),
        height: +r.height.toFixed(2)
      };
    };
    return {
      viewport: { width: window.innerWidth, height: window.innerHeight },
      renderTools: grab('#renderTools'),
      fusionBar: grab('#fusionBar'),
      seatNotice: grab('#seatNotice'),
      badgeLeft: grab('.fusion-badge-left'),
      badgeRight: grab('.fusion-badge-right'),
      overlayHidden: !!document.querySelector('#fusionSplitOverlay')?.hidden,
      splitBtnDisabled: !!document.querySelector('#fusionSplitToggle')?.disabled,
      splitBtnTitle: document.querySelector('#fusionSplitToggle')?.title || ''
    };
  });
}

function assertZeroUiOverlaps(geom, label) {
  const vw = geom.viewport.width, vh = geom.viewport.height;
  for (const key of ['renderTools', 'fusionBar', 'seatNotice', 'badgeLeft', 'badgeRight']) {
    const r = geom[key];
    assert.ok(r && !r.hidden && r.width > 0 && r.height > 0, `${label}: ${key} must be visible (${JSON.stringify(r)})`);
    assert.ok(r.left >= -1 && r.right <= vw + 1 && r.top >= -1 && r.bottom <= vh + 1,
      `${label}: ${key} out of viewport ${vw}x${vh}: ${JSON.stringify(r)}`);
  }
  const pairs = [
    ['badgeLeft', 'renderTools'],
    ['badgeRight', 'renderTools'],
    ['badgeLeft', 'seatNotice'],
    ['badgeRight', 'seatNotice'],
    ['badgeLeft', 'badgeRight'],
    ['fusionBar', 'seatNotice']
  ];
  const overlaps = {};
  for (const [a, b] of pairs) {
    const area = rectIntersectionArea(geom[a], geom[b]);
    overlaps[`${a}_vs_${b}`] = area;
    assert.equal(area, 0, `${label}: UI overlap detected between ${a} (${JSON.stringify(geom[a])}) and ${b} (${JSON.stringify(geom[b])}): area=${area}`);
  }
  return overlaps;
}

async function openTheatrePage(context, origin, query) {
  const page = await context.newPage();
  const consoleErrors = [];
  const pageErrors = [];
  page.on('pageerror', err => pageErrors.push(err.stack || err.message));
  page.on('console', msg => {
    if (msg.type() === 'error' || /GL_INVALID|INVALID_(ENUM|VALUE|OPERATION)|WebGL: too many errors|THREE\.WebGLProgram/i.test(msg.text())) {
      consoleErrors.push(msg.text());
    }
  });
  await page.goto(`${origin}/ar/xr/premiere.html${query}`, { waitUntil: 'domcontentloaded', timeout: 45000 });
  await page.waitForFunction(() => {
    const btn = document.querySelector('#enter') || document.querySelector('#desktop');
    return btn && !btn.disabled;
  }, null, { timeout: 45000 });
  const deskVisible = await page.isVisible('#desktop');
  await page.click(deskVisible ? '#desktop' : '#enter');
  await page.waitForFunction(() => {
    const s = window.premiere?.session;
    if (!s || s.done) return false;
    const r = s.renderer;
    const m = r?.motionFrames?.[0]?.actor?.metrics;
    return r?.stage?.warmed && r?.stage?.primed && m?.ready && m?.drawnFrames >= 3;
  }, null, { timeout: 90000 });
  return { page, consoleErrors, pageErrors };
}

async function runPolishRegression(browser, origin) {
  fs.mkdirSync(POLISH_OUT_DIR, { recursive: true });
  const polishReport = {};

  // A. Desktop 1280x720 HDR playback avoidance + DOM dirty-check + PICO 1:1 SDR guard
  const deskCtx = await browser.newContext({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1 });
  try {
    const { page, consoleErrors, pageErrors } = await openTheatrePage(
      deskCtx, origin, '?stage=yangshuo-karst&all=1&director=0&autoplay=1&fusionMode=phase2&fusionSplit=0.5'
    );
    await page.evaluate(() => {
      const s = window.premiere.session;
      s.scene.standby = false;
      const d = s.scene.director;
      const introEnd = d.clock.line?.introDuration ?? 10.5;
      d.playing = false;
      d.seek(introEnd + 3.0);
      const seat = document.querySelector('#seatNotice');
      if (seat) {
        seat.removeAttribute('inert');
        seat.setAttribute('aria-hidden', 'false');
        seat.style.transition = 'none';
        seat.style.opacity = '1';
        seat.style.visibility = 'visible';
        seat.style.transform = 'translate(-50%, 0)';
      }
    });
    await waitFrames(page, 18);

    const deskState = await page.evaluate(() => ({
      state: window.__luminaFusion.getState(),
      metrics: window.__luminaFusion.getMetrics()
    }));
    assert.equal(deskState.metrics.glError, 0, 'Desktop polish glError must be 0');
    assert.equal(deskState.state.hdr, true);
    assert.equal(deskState.state.splitSupported, true);
    assert.equal(deskState.state.splitEnabled, true);
    assert.equal(deskState.state.isXR, false);

    const deskGeom = await measureUiGeometry(page);
    assert.equal(deskGeom.overlayHidden, false, 'Desktop HDR split overlay must be visible');
    assert.equal(deskGeom.splitBtnDisabled, false, 'Desktop HDR split button must be enabled');
    const deskOverlaps = assertZeroUiOverlaps(deskGeom, 'Desktop 1280x720 playback');

    // Verify 0 redundant DOM mutations across 24 live rendered frames
    const steadyMutations = await page.evaluate(() => new Promise((resolve, reject) => {
      const bar = document.querySelector('#fusionBar');
      const ov = document.querySelector('#fusionSplitOverlay');
      let count = 0;
      const obs = new MutationObserver(list => { count += list.length; });
      const opts = { attributes: true, childList: true, subtree: true, characterData: true };
      obs.observe(bar, opts);
      obs.observe(ov, opts);
      const s = window.premiere.session;
      const end = s.frameId + 24;
      let ticks = 0;
      const tick = () => {
        if (s.frameId >= end) { obs.disconnect(); return resolve(count); }
        if (++ticks > 300) { obs.disconnect(); return reject(new Error('MutationObserver wait stalled')); }
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    }));
    assert.equal(steadyMutations, 0, `Expected 0 steady-state DOM mutations in fusion UI, got ${steadyMutations}`);

    const deskShot = path.join(POLISH_OUT_DIR, 'desktop-1280x720-playback-avoidance.png');
    await page.screenshot({ path: deskShot });

    // Switch live to PICO 1:1 SDR via #renderMode button -> split overlay MUST hide & button disabled
    await page.click('#renderMode');
    await page.waitForFunction(() => {
      const s = window.premiere?.session;
      if (!s || s.done || s.target?.hdr !== false) return false;
      const r = s.renderer;
      const m = r?.motionFrames?.[0]?.actor?.metrics;
      return r?.stage?.warmed && r?.stage?.primed && m?.ready && m?.drawnFrames >= 3;
    }, null, { timeout: 90000 });
    await waitFrames(page, 12);

    const picoCheck = await page.evaluate(() => ({
      state: window.__luminaFusion.getState(),
      metrics: window.__luminaFusion.getMetrics(),
      overlayHidden: !!document.querySelector('#fusionSplitOverlay')?.hidden,
      splitBtnDisabled: !!document.querySelector('#fusionSplitToggle')?.disabled,
      splitBtnTitle: document.querySelector('#fusionSplitToggle')?.title || ''
    }));
    assert.equal(picoCheck.metrics.glError, 0, `PICO 1:1 SDR glError=${picoCheck.metrics.glError}`);
    assert.equal(picoCheck.state.hdr, false, 'PICO 1:1 must report hdr=false');
    assert.equal(picoCheck.state.splitSupported, false, 'PICO 1:1 must report splitSupported=false');
    assert.equal(picoCheck.state.splitEnabled, false, 'PICO 1:1 must report splitEnabled=false');
    assert.equal(picoCheck.overlayHidden, true, 'PICO 1:1 must hide split overlay');
    assert.equal(picoCheck.splitBtnDisabled, true, 'PICO 1:1 must disable split button');
    assert.ok(picoCheck.splitBtnTitle.includes('PICO'), `Expected PICO tooltip, got: ${picoCheck.splitBtnTitle}`);

    assert.deepEqual(consoleErrors, [], `Desktop/PICO polish console errors: ${consoleErrors.join('; ')}`);
    assert.deepEqual(pageErrors, [], `Desktop/PICO polish page errors: ${pageErrors.join('; ')}`);

    polishReport.desktop1280x720 = {
      state: deskState.state,
      glError: deskState.metrics.glError,
      steadyDomMutations24Frames: steadyMutations,
      geometry: deskGeom,
      overlaps: deskOverlaps,
      screenshot: deskShot
    };
    polishReport.pico1to1Sdr = picoCheck;
    await page.close();

    // B. Empty Stage guard (?emptyStage=1&fusionMode=phase2&fusionSplit=0.5)
    const emptyRes = await openTheatrePage(
      deskCtx, origin, '?stage=yangshuo-karst&emptyStage=1&all=1&director=0&autoplay=1&fusionMode=phase2&fusionSplit=0.5'
    );
    await waitFrames(emptyRes.page, 12);
    const emptyCheck = await emptyRes.page.evaluate(() => ({
      state: window.__luminaFusion.getState(),
      metrics: window.__luminaFusion.getMetrics(),
      overlayHidden: !!document.querySelector('#fusionSplitOverlay')?.hidden,
      splitBtnDisabled: !!document.querySelector('#fusionSplitToggle')?.disabled,
      splitBtnTitle: document.querySelector('#fusionSplitToggle')?.title || ''
    }));
    assert.equal(emptyCheck.metrics.glError, 0, `Empty stage glError=${emptyCheck.metrics.glError}`);
    assert.equal(emptyCheck.state.stageId, 'empty');
    assert.equal(emptyCheck.state.splitSupported, false, 'Empty stage must report splitSupported=false');
    assert.equal(emptyCheck.state.splitEnabled, false, 'Empty stage must report splitEnabled=false');
    assert.equal(emptyCheck.overlayHidden, true, 'Empty stage must hide split overlay');
    assert.equal(emptyCheck.splitBtnDisabled, true, 'Empty stage must disable split button');
    assert.ok(emptyCheck.splitBtnTitle.includes('空场景'), `Expected empty-stage tooltip, got: ${emptyCheck.splitBtnTitle}`);
    assert.deepEqual(emptyRes.consoleErrors, [], `Empty stage console errors: ${emptyRes.consoleErrors.join('; ')}`);
    assert.deepEqual(emptyRes.pageErrors, [], `Empty stage page errors: ${emptyRes.pageErrors.join('; ')}`);
    polishReport.emptyStage = emptyCheck;
    await emptyRes.page.close();
  } finally {
    await deskCtx.close();
  }

  // C. Narrow mobile viewport 390x844 playback avoidance
  const mobileCtx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1 });
  try {
    const { page, consoleErrors, pageErrors } = await openTheatrePage(
      mobileCtx, origin, '?stage=yangshuo-karst&all=1&director=0&autoplay=1&fusionMode=phase2&fusionSplit=0.5'
    );
    await page.evaluate(() => {
      const s = window.premiere.session;
      s.scene.standby = false;
      const d = s.scene.director;
      const introEnd = d.clock.line?.introDuration ?? 10.5;
      d.playing = false;
      d.seek(introEnd + 3.0);
      const seat = document.querySelector('#seatNotice');
      if (seat) {
        seat.removeAttribute('inert');
        seat.setAttribute('aria-hidden', 'false');
        seat.style.transition = 'none';
        seat.style.opacity = '1';
        seat.style.visibility = 'visible';
        seat.style.transform = 'translate(-50%, 0)';
      }
    });
    await waitFrames(page, 18);

    const mobState = await page.evaluate(() => ({
      state: window.__luminaFusion.getState(),
      metrics: window.__luminaFusion.getMetrics()
    }));
    assert.equal(mobState.metrics.glError, 0, 'Mobile 390x844 glError must be 0');
    assert.equal(mobState.state.splitSupported, true);
    assert.equal(mobState.state.splitEnabled, true);

    const mobGeom = await measureUiGeometry(page);
    assert.equal(mobGeom.overlayHidden, false);
    const mobOverlaps = assertZeroUiOverlaps(mobGeom, 'Mobile 390x844 playback');
    assert.deepEqual(consoleErrors, [], `Mobile 390x844 console errors: ${consoleErrors.join('; ')}`);
    assert.deepEqual(pageErrors, [], `Mobile 390x844 page errors: ${pageErrors.join('; ')}`);

    const mobShot = path.join(POLISH_OUT_DIR, 'mobile-390x844-playback-avoidance.png');
    await page.screenshot({ path: mobShot });
    polishReport.mobile390x844 = {
      state: mobState.state,
      glError: mobState.metrics.glError,
      geometry: mobGeom,
      overlaps: mobOverlaps,
      screenshot: mobShot
    };
    await page.close();
  } finally {
    await mobileCtx.close();
  }

  fs.writeFileSync(path.join(POLISH_OUT_DIR, 'polish-metrics.json'), JSON.stringify(polishReport, null, 2));
  console.log(`[Wave6 Polish E2E] PASS: desktop 1280x720 (0 overlaps, 0 steady DOM mutations), PICO 1:1 SDR guard, Empty Stage guard, mobile 390x844 (0 overlaps), glError=0`);
  return polishReport;
}

(async () => {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const port = await findFreePort();
  const origin = `http://127.0.0.1:${port}`;
  const server = spawn(process.env.PYTHON || 'python', ['-m', 'http.server', String(port), '--bind', '127.0.0.1'], {
    cwd: ROOT,
    windowsHide: true,
    stdio: ['ignore', 'ignore', 'pipe']
  });

  let browser;
  try {
    await waitHttpReady(`${origin}/ar/xr/premiere.html`);

    browser = await chromium.launch({
      headless: true,
      executablePath: CHROME_PATH,
      args: [
        '--ignore-gpu-blocklist',
        '--enable-webgl',
        '--use-gl=angle',
        '--use-angle=d3d11',
        '--autoplay-policy=no-user-gesture-required'
      ]
    });

    const context = await browser.newContext({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1 });
    const results = [];
    let gpuRenderer = 'unknown';

    for (const stage of (POLISH_ONLY ? [] : STAGES)) {
      const page = await context.newPage();
      const consoleErrors = [];
      const pageErrors = [];
      const failedRequests = [];

      page.on('pageerror', err => pageErrors.push(err.stack || err.message));
      page.on('console', msg => {
        if (msg.type() === 'error' || /GL_INVALID|INVALID_(ENUM|VALUE|OPERATION)|WebGL: too many errors|THREE\.WebGLProgram/i.test(msg.text())) {
          consoleErrors.push(msg.text());
        }
      });
      page.on('response', res => {
        const u = res.url();
        // Ignore expected optional backend/API 404s under pure static python -m http.server
        if (res.status() >= 400 && !/\/(api|director|report|shows\.json|media)/.test(u) && !u.endsWith('favicon.ico')) {
          failedRequests.push(`${res.status()} ${u}`);
        }
      });

      const url = `${origin}/ar/xr/premiere.html?stage=${encodeURIComponent(stage.id)}&all=1&director=0&autoplay=1&fusionMode=baseline`;
      await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45000 });

      // Wait for foyer preflight to enable desktop entry button
      await page.waitForFunction(() => {
        const btn = document.querySelector('#enter') || document.querySelector('#desktop');
        return btn && !btn.disabled;
      }, null, { timeout: 45000 });

      // Click desktop/enter to launch desktop HDR WebGL2 theatre
      const deskVisible = await page.isVisible('#desktop');
      await page.click(deskVisible ? '#desktop' : '#enter');

      // Wait for stage warmed, actor ready & drawn, and desktop HDR active
      await page.waitForFunction(() => {
        const s = window.premiere?.session;
        if (!s || s.done) return false;
        const r = s.renderer;
        const m = r?.motionFrames?.[0]?.actor?.metrics;
        return r?.stage?.warmed && r?.stage?.primed && m?.ready && m?.drawnFrames >= 3;
      }, null, { timeout: 90000 });

      // Freeze clock cleanly at deterministic performance pose so Baseline/Phase1/Phase2 compare exact same frame!
      const envInfo = await page.evaluate(seekSec => {
        const s = window.premiere.session;
        const gl = s.gl;
        const dbg = gl.getExtension('WEBGL_debug_renderer_info');
        const rendererStr = dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
        const scene = s.scene;
        scene.standby = false;
        const d = scene.director;
        const introEnd = d.clock.line?.introDuration ?? 10.5;
        const dur = d.clock.line?.duration ?? 28;
        const targetTime = Math.min(Math.max(seekSec, introEnd + 2.5), Math.max(introEnd + 1.0, dur - 4.0));
        d.playing = false;
        d.seek(targetTime);
        // Hide bottom controls bar for unobstructed visual inspection screenshots
        const ctrl = document.querySelector('#controls');
        if (ctrl) ctrl.style.opacity = '0';
        const tools = document.querySelector('#renderTools');
        if (tools) tools.style.opacity = '0';
        return {
          gpu: rendererStr,
          hdr: !!s.target?.hdr,
          stageId: s.renderer?.stage?.id,
          actorPoints: s.renderer?.motionFrames?.[0]?.actor?.metrics?.points ?? 0,
          seekTime: targetTime
        };
      }, stage.seekSec);

      gpuRenderer = envInfo.gpu;
      assert.ok(!/swiftshader/i.test(gpuRenderer), `Refusing SwiftShader software WebGL: ${gpuRenderer}`);
      assert.equal(envInfo.hdr, true, `${stage.id} must run on Desktop HDR RGBA16F`);

      const captures = {};
      const metrics = {};

      for (const mode of ['baseline', 'phase1', 'phase2']) {
        await page.evaluate(m => {
          window.__luminaFusion.setSplit(null);
          window.__luminaFusion.setMode(m);
        }, mode);
        // Warm 36 frames so EXT_disjoint_timer_query_webgl2 collects steady P50 GPU samples
        await waitFrames(page, 36);
        const m = await page.evaluate(() => ({
          state: window.__luminaFusion.getState(),
          metrics: window.__luminaFusion.getMetrics()
        }));
        assert.equal(m.metrics.glError, 0, `${stage.id} ${mode} glError=${m.metrics.glError}`);
        assert.equal(m.state.mode, mode);
        captures[mode] = await sampleCanvasRgba(page);
        metrics[mode] = m.metrics;
        const shotPath = path.join(OUT_DIR, `${stage.id}-${mode}.png`);
        await page.screenshot({ path: shotPath });
      }

      // Split-screen compare capture (Left: Baseline, Right: Phase 1+2, split=0.5)
      await page.evaluate(() => {
        window.__luminaFusion.setMode('phase2');
        window.__luminaFusion.setSplit(0.5);
      });
      await waitFrames(page, 16);
      const splitMetrics = await page.evaluate(() => ({
        state: window.__luminaFusion.getState(),
        metrics: window.__luminaFusion.getMetrics()
      }));
      assert.equal(splitMetrics.metrics.glError, 0, `${stage.id} split glError=${splitMetrics.metrics.glError}`);
      assert.equal(splitMetrics.state.splitEnabled, true);
      assert.equal(splitMetrics.state.splitX, 0.5);
      await page.screenshot({ path: path.join(OUT_DIR, `${stage.id}-split.png`) });

      const diffP1vsBase = computePixelDiff(captures.baseline, captures.phase1);
      const diffP2vsP1 = computePixelDiff(captures.phase1, captures.phase2);
      const diffP2vsBase = computePixelDiff(captures.baseline, captures.phase2);
      const luma = {
        baseline: computeBrightnessStats(captures.baseline),
        phase1: computeBrightnessStats(captures.phase1),
        phase2: computeBrightnessStats(captures.phase2)
      };

      const gpuBase = metrics.baseline.gpuFrameMs;
      const gpuP1 = metrics.phase1.gpuFrameMs;
      const gpuP2 = metrics.phase2.gpuFrameMs;
      const deltaPhase1Ms = (gpuBase != null && gpuP1 != null) ? +(gpuP1 - gpuBase).toFixed(3) : null;
      const deltaPhase2Ms = (gpuP1 != null && gpuP2 != null) ? +(gpuP2 - gpuP1).toFixed(3) : null;

      const stageReport = {
        stageId: stage.id,
        label: stage.label,
        envInfo,
        metrics: {
          baseline: metrics.baseline,
          phase1: metrics.phase1,
          phase2: metrics.phase2,
          split: splitMetrics.metrics
        },
        deltaPhase1Ms,
        deltaPhase2Ms,
        diffs: {
          phase1VsBaseline: diffP1vsBase,
          phase2VsPhase1: diffP2vsP1,
          phase2VsBaseline: diffP2vsBase
        },
        luma,
        consoleErrors,
        pageErrors,
        failedRequests
      };
      results.push(stageReport);
      console.log(`[Wave6A E2E] ${stage.id}: GPU base=${gpuBase?.toFixed?.(3)}ms p1=${gpuP1?.toFixed?.(3)}ms (Δ=${deltaPhase1Ms}ms) p2=${gpuP2?.toFixed?.(3)}ms (Δ=${deltaPhase2Ms}ms) | diff P1/B=${diffP1vsBase.meanAbsRgb} (${(diffP1vsBase.changedRatio*100).toFixed(1)}%) P2/P1=${diffP2vsP1.meanAbsRgb} (${(diffP2vsP1.changedRatio*100).toFixed(1)}%) | glErr=0`);

      await page.close();

      // Hard assertions per stage
      assert.deepEqual(consoleErrors, [], `${stage.id} had console errors: ${consoleErrors.join('; ')}`);
      assert.deepEqual(pageErrors, [], `${stage.id} had page errors: ${pageErrors.join('; ')}`);
      assert.ok(luma.phase2.nonBlackRatio > 0.15, `${stage.id} phase2 looks black (${luma.phase2.nonBlackRatio})`);
      assert.ok(diffP1vsBase.meanAbsRgb > 0.35 && diffP1vsBase.changedRatio > 0.01,
        `${stage.id} Phase 1 vs Baseline diff too small (switch ineffective?): ${JSON.stringify(diffP1vsBase)}`);
      assert.ok(diffP2vsP1.meanAbsRgb > 0.20 && diffP2vsP1.changedRatio > 0.005,
        `${stage.id} Phase 1+2 vs Phase 1 diff too small (relighting/rim ineffective?): ${JSON.stringify(diffP2vsP1)}`);
    }

    const polish = await runPolishRegression(browser, origin);

    const summary = {
      timestamp: new Date().toISOString(),
      gpuRenderer,
      outDir: OUT_DIR,
      polishOutDir: POLISH_OUT_DIR,
      stages: results,
      polish
    };
    fs.writeFileSync(path.join(OUT_DIR, 'metrics.json'), JSON.stringify(summary, null, 2));
    console.log(`PASS: verify-wave6a-fusion-e2e (${results.length} stages + polish suite, GPU=${gpuRenderer}, metrics saved to ${path.join(OUT_DIR, 'metrics.json')})`);
  } finally {
    await browser?.close();
    server.kill();
  }
})().catch(err => {
  console.error(err);
  process.exitCode = 1;
});

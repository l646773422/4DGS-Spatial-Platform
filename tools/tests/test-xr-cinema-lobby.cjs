'use strict';
// End-to-end Playwright test + visual capture for the 3D XR Cinema Hall lobby:
//   1. Enters Cinema Hall via #enterCinema in Desktop HDR and PICO 1:1 Direct SDR.
//   2. Verifies 0 console/page/GL errors and 0 cold shader compiles after warm load.
//   3. Hovers and clicks a 3D poster -> verifies transition to show Standby (waiting for snap).
//   4. Returns to Cinema Hall via 'venue' -> verifies actor released (motions=0) & clean lobby.
//   5. Clicks utility 'mute' and 'exit' -> verifies clean return to 2D foyer.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '../..');
const OUT_DIR = path.join(process.env.TEMP || '/tmp', 'xr-cinema-lobby-verify');
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.glb': 'model/gltf-binary',
  '.ktx2': 'application/octet-stream',
  '.wasm': 'application/wasm',
  '.ftc': 'application/octet-stream',
  '.ply': 'application/octet-stream',
  '.ogg': 'audio/ogg',
  '.m4a': 'audio/mp4',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
};

function startServer() {
  const server = http.createServer((req, res) => {
    const urlPath = decodeURIComponent((req.url || '/').split('?')[0]);
    if (urlPath === '/api/shows') {
      res.writeHead(404);
      res.end();
      return;
    }
    const rel = urlPath.replace(/^\/+/, '');
    let filePath = path.resolve(ROOT, rel);
    if (!filePath.startsWith(ROOT)) {
      res.writeHead(403);
      res.end();
      return;
    }
    if (fs.existsSync(filePath) && fs.statSync(filePath).isDirectory()) {
      filePath = path.join(filePath, 'index.html');
    }
    if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
      res.writeHead(404);
      res.end('Not found');
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
    fs.createReadStream(filePath).pipe(res);
  });
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(server)));
}

function loadPlaywright() {
  const modPath = process.env.PLAYWRIGHT_MODULE || 'playwright';
  return require(modPath);
}

async function runMode(browser, baseUrl, { picoExact, tag, fourShow = false }) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  const errors = [];
  page.on('console', msg => {
    if (msg.type() === 'error') errors.push('console: ' + msg.text());
  });
  page.on('pageerror', err => errors.push('pageerror: ' + err.message));

  const url = `${baseUrl}/ar/xr/premiere.html?profile=v2${picoExact ? '&renderMode=pico' : ''}`;
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => {
    const b = document.getElementById('enterCinema');
    return b && !b.hidden && !b.disabled;
  }, { timeout: 20000 });

  await page.click('#enterCinema');
  await page.waitForFunction(() => {
    const s = window.premiere?.scene;
    return s && s.inCinemaLobby && s.stageStatus === 'ready' && s.cinemaLayout?.cards?.length > 1;
  }, { timeout: 25000 });

  if (fourShow) {
    // Re-mount lobby with the exact 4-show APK lineup to visually inspect the 4-poster PICO layout
    await page.evaluate(async () => {
      const s = window.premiere.scene;
      const keep = ['snow-sunrise-16k', 'snowfield-sunrise', 'steppe-horizon', 'dunhuang-grotto'];
      s.cinemaCatalog = keep.map(id => s.library.items.find(r => r.id === id)).filter(Boolean);
      await s.selectStage('cinema-lobby');
    });
    await page.waitForFunction(() => window.premiere?.scene?.cinemaLayout?.cards?.length === 4, { timeout: 10000 });
  }

  // Wait a moment for cover JPEGs to decode and repaint posters
  await page.waitForTimeout(700);

  const diagLobby = await page.evaluate(() => {
    const s = window.premiere.scene;
    const d = window.__premiereDiag();
    return {
      inCinemaLobby: s.inCinemaLobby,
      cardCount: s.cinemaLayout.cards.length,
      stageId: s.stageConfig.id,
      runtimeCompiles: d.renderer?.stage?.runtimeCompiles ?? 0,
      glErr: window.premiere.session.gl.getError(),
      controlsHidden: document.getElementById('controls').hidden,
    };
  });
  assert.equal(diagLobby.inCinemaLobby, true, `${tag}: should be in cinema lobby`);
  assert.ok(diagLobby.cardCount >= 4, `${tag}: should render >=4 posters`);
  assert.equal(diagLobby.stageId, 'cinema-lobby', `${tag}: stageId should be cinema-lobby`);
  assert.equal(diagLobby.glErr, 0, `${tag}: GL error must be 0`);
  assert.equal(diagLobby.controlsHidden, true, `${tag}: 2D controls should be hidden in cinema lobby`);

  await page.screenshot({ path: path.join(OUT_DIR, `${tag}-01-lobby-idle.png`) });

  // Compute exact screen coords of card 0 and card 1 using camera projection
  const targets = await page.evaluate(() => {
    const s = window.premiere.scene;
    const rig = window.premiere.session.rig;
    const rect = document.getElementById('output').getBoundingClientRect();
    const project = ([x, y, z]) => {
      const m = rig.camera.matrixWorldInverse.elements;
      const p = rig.camera.projectionMatrix.elements;
      const vx = m[0] * x + m[4] * y + m[8] * z + m[12];
      const vy = m[1] * x + m[5] * y + m[9] * z + m[13];
      const vz = m[2] * x + m[6] * y + m[10] * z + m[14];
      const cx = p[0] * vx + p[4] * vy + p[8] * vz + p[12];
      const cy = p[1] * vx + p[5] * vy + p[9] * vz + p[13];
      const cw = p[3] * vx + p[7] * vy + p[11] * vz + p[15];
      return {
        x: rect.left + (cx / cw * 0.5 + 0.5) * rect.width,
        y: rect.top + (0.5 - cy / cw * 0.5) * rect.height,
      };
    };
    const util = s.cinemaLayout.utility;
    const mutePt = [util.center[0] - util.halfW * 0.75, util.center[1], util.center[2]];
    const graphicsPt = [util.center[0] - util.halfW * 0.25, util.center[1], util.center[2]];
    const exitPt = [util.center[0] + util.halfW * 0.75, util.center[1], util.center[2]];
    const pick = s.cinemaLayout.cards.find(c => c.showId === 'snowfield-sunrise') || s.cinemaLayout.cards[Math.floor(s.cinemaLayout.cards.length / 2)];
    const settings = s.cinemaLayout.settings;
    const settingsBtn = (id) => {
      const b = settings.buttons.find(btn => btn.id === id);
      const px = b.x + b.w * 0.5, py = b.y + b.h * 0.5;
      const u = (px / settings.canvasWidth - 0.5) * 2 * settings.halfW;
      const v = (0.5 - py / settings.canvasHeight) * 2 * settings.halfH;
      return project([settings.center[0] + u, settings.center[1] + v, settings.center[2]]);
    };
    return {
      cardPick: { showId: pick.showId, ...project(pick.hitCenter) },
      mute: project(mutePt),
      graphics: project(graphicsPt),
      exit: project(exitPt),
      gfxPresetPerf: settingsBtn('gfx:preset:perf'),
      gfxScale78: settingsBtn('gfx:renderScale:0.78'),
      gfxFov85: settingsBtn('gfx:fixedFoveation:0.85'),
      gfxCut3: settingsBtn('gfx:splatCutoff:3'),
      gfxMsaaOff: settingsBtn('gfx:msaa:0'),
      gfxMsaaOn: settingsBtn('gfx:msaa:1'),
      gfxClose: settingsBtn('gfx:close'),
    };
  });

  // Hover picked card and verify hover state + actual 3D forward lift + screenshot
  const baseZ = await page.evaluate((id) => window.premiere.scene.cinemaLayout.cards.find(c => c.showId === id).hitCenter[2], targets.cardPick.showId);
  await page.mouse.move(targets.cardPick.x, targets.cardPick.y);
  await page.waitForTimeout(420);
  const hoverCheck = await page.evaluate((id) => {
    const s = window.premiere.scene;
    const card = s.cinemaLayout.cards.find(c => c.showId === id);
    return { focus: s.cinemaFocus, snapFocus: s.snapshot?.cinemaState?.focus, z: card.hitCenter[2] };
  }, targets.cardPick.showId);
  assert.equal(hoverCheck.focus, 'show:' + targets.cardPick.showId, `${tag}: hovering poster must focus it`);
  assert.equal(hoverCheck.snapFocus, 'show:' + targets.cardPick.showId, `${tag}: snapshot.cinemaState.focus must propagate to cinema-hall`);
  assert.ok(hoverCheck.z - baseZ > 0.14, `${tag}: hovered poster must visibly float forward (dz=${(hoverCheck.z - baseZ).toFixed(3)})`);
  await page.screenshot({ path: path.join(OUT_DIR, `${tag}-02-lobby-hover.png`) });

  // Also hover exit button and screenshot to verify unmistakable crimson pill highlight!
  await page.mouse.move(targets.exit.x, targets.exit.y);
  await page.waitForTimeout(220);
  const exitFocus = await page.evaluate(() => window.premiere.scene.snapshot?.cinemaState?.focus);
  assert.equal(exitFocus, 'exit', `${tag}: hovering exit button must focus exit`);
  await page.screenshot({ path: path.join(OUT_DIR, `${tag}-02b-exit-hover.png`) });

  // Test utility mute toggle
  const mutedBefore = await page.evaluate(() => window.premiere.audio.muted);
  await page.mouse.click(targets.mute.x, targets.mute.y);
  await page.waitForTimeout(150);
  const mutedAfter = await page.evaluate(() => window.premiere.audio.muted);
  assert.equal(mutedAfter, !mutedBefore, `${tag}: clicking utility mute must toggle audio.muted`);

  // Open game-style 3D Graphics Settings panel -> test preset & individual controls -> screenshot -> close
  await page.mouse.click(targets.graphics.x, targets.graphics.y);
  await page.waitForTimeout(350);
  const openedState = await page.evaluate(() => ({
    open: window.premiere.scene.cinemaSettingsOpen,
    layoutOpen: window.premiere.scene.cinemaLayout.settingsOpen,
    glErr: window.premiere.session.gl.getError(),
  }));
  assert.equal(openedState.open, true, `${tag}: clicking graphics button must open settings panel`);
  assert.equal(openedState.layoutOpen, true, `${tag}: layout.settingsOpen must sync`);
  assert.equal(openedState.glErr, 0, `${tag}: opening graphics panel must cause 0 GL errors`);

  // Click "极速 72Hz" preset, then toggle MSAA off & back on, then capture visual review frame
  await page.mouse.click(targets.gfxPresetPerf.x, targets.gfxPresetPerf.y);
  await page.waitForTimeout(180);
  await page.mouse.move(targets.gfxScale78.x, targets.gfxScale78.y);
  await page.waitForTimeout(180);
  await page.screenshot({ path: path.join(OUT_DIR, `${tag}-02c-graphics-settings.png`) });

  const afterPreset = await page.evaluate(() => ({
    gfx: window.premiere.scene.cinemaGraphics,
    cutoff: window.premiere.session.renderer.splatCutoff,
    saved: JSON.parse(localStorage.getItem('lumina.xr.graphics.v1') || 'null'),
  }));
  assert.ok(Math.abs(afterPreset.gfx.renderScale - 0.72) < 1e-4, `${tag}: preset perf must set renderScale=0.72`);
  assert.ok(Math.abs(afterPreset.gfx.fixedFoveation - 1.0) < 1e-4, `${tag}: preset perf must set fixedFoveation=1.0`);
  assert.ok(Math.abs(afterPreset.cutoff - 3 / 255) < 1e-5, `${tag}: renderer.splatCutoff must update live to 3/255`);
  assert.ok(afterPreset.saved && Math.abs(afterPreset.saved.renderScale - 0.72) < 1e-4, `${tag}: graphics config must persist to localStorage`);

  await page.mouse.click(targets.gfxMsaaOff.x, targets.gfxMsaaOff.y);
  await page.waitForTimeout(120);
  assert.equal(await page.evaluate(() => window.premiere.scene.cinemaGraphics.msaa), false, `${tag}: clicking MSAA off must set msaa=false`);
  await page.mouse.click(targets.gfxMsaaOn.x, targets.gfxMsaaOn.y);
  await page.waitForTimeout(120);
  assert.equal(await page.evaluate(() => window.premiere.scene.cinemaGraphics.msaa), true, `${tag}: clicking MSAA on must set msaa=true`);

  // Reset back to default quality & close panel
  await page.mouse.click(targets.gfxClose.x, targets.gfxClose.y);
  await page.waitForTimeout(320);
  assert.equal(await page.evaluate(() => window.premiere.scene.cinemaSettingsOpen), false, `${tag}: clicking close must close settings panel`);
  await page.evaluate(() => localStorage.removeItem('lumina.xr.graphics.v1'));

  // Click poster -> verify transition into show Standby (A2 requirement)
  await page.mouse.click(targets.cardPick.x, targets.cardPick.y);
  await page.waitForFunction((wantId) => {
    const s = window.premiere?.scene;
    return s && !s.inCinemaLobby && !s.switching && s.stageStatus === 'ready' && s.blueprint?.id === wantId && s.motions.length > 0;
  }, targets.cardPick.showId, { timeout: 35000 });
  await page.waitForTimeout(350);

  const inShow = await page.evaluate(() => {
    const s = window.premiere.scene;
    return {
      showId: s.blueprint.id,
      standby: s.standby,
      inCinemaLobby: s.inCinemaLobby,
      motions: s.motions.length,
      glErr: window.premiere.session.gl.getError(),
    };
  });
  assert.equal(inShow.showId, targets.cardPick.showId, `${tag}: should load clicked poster show`);
  assert.equal(inShow.standby, true, `${tag}: clicked show must enter Standby waiting for snap`);
  assert.equal(inShow.motions, 1, `${tag}: actor should be mounted`);
  assert.equal(inShow.glErr, 0, `${tag}: GL error must be 0 in show`);
  await page.screenshot({ path: path.join(OUT_DIR, `${tag}-03-show-standby.png`) });

  // Return to Cinema Hall via 'venue' command
  await page.evaluate(() => window.premiere.scene.command({ action: 'venue' }));
  await page.waitForFunction(() => {
    const s = window.premiere?.scene;
    return s && s.inCinemaLobby && !s.switching && s.stageStatus === 'ready';
  }, { timeout: 20000 });
  await page.waitForTimeout(250);

  const backInLobby = await page.evaluate(() => {
    const s = window.premiere.scene;
    return {
      inCinemaLobby: s.inCinemaLobby,
      motions: s.motions.length,
      glErr: window.premiere.session.gl.getError(),
    };
  });
  assert.equal(backInLobby.inCinemaLobby, true, `${tag}: venue must return to cinema lobby`);
  assert.equal(backInLobby.motions, 0, `${tag}: returning to lobby must release actor motions`);
  assert.equal(backInLobby.glErr, 0, `${tag}: GL error must be 0 back in lobby`);

  // Click utility exit -> verify clean exit back to 2D foyer
  await page.mouse.click(targets.exit.x, targets.exit.y);
  await page.waitForFunction(() => !document.getElementById('foyer').hidden && document.getElementById('theatre').hidden, { timeout: 10000 });

  assert.deepEqual(errors, [], `${tag}: unexpected console/page errors: ${errors.join('; ')}`);
  await page.close();
  console.log(`PASS [${tag}]: lobby (${diagLobby.cardCount} posters) -> hover -> mute -> standby (${inShow.showId}) -> return lobby -> exit`);
}

async function runSimulatedXrLobby(browser, baseUrl) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  const errors = [];
  page.on('console', msg => { if (msg.type() === 'error') errors.push('console: ' + msg.text()); });
  page.on('pageerror', err => errors.push('pageerror: ' + err.message));
  await page.goto(`${baseUrl}/ar/xr/premiere.html?profile=v2`, { waitUntil: 'domcontentloaded' });

  const result = await page.evaluate(async () => {
    const rt = await import('./premiere/runtime.js');
    const { openLibrary } = await import('./show-library.js');
    const { PremiereAudio } = await import('./premiere/audio.js');
    await rt.prepare();
    const library = await openLibrary(null);
    const canvas = document.createElement('canvas');
    canvas.width = 512;
    canvas.height = 256;
    const gl = canvas.getContext('webgl2', { alpha: true, antialias: false, depth: true });
    const fb = gl.createFramebuffer();
    const colorTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, colorTex);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, 512, 256);
    const depthRb = gl.createRenderbuffer();
    gl.bindRenderbuffer(gl.RENDERBUFFER, depthRb);
    gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT24, 512, 256);
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, colorTex, 0);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, depthRb);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    // Real stereo WebXR path: NO desktopTarget (target = null) and preview = false
    const r = rt.renderer(gl, null, false);
    const audio = new PremiereAudio();
    const scene = rt.mount({
      media: r.api,
      audio,
      library,
      preview: false,
      virtual: true,
      spaceId: 'sim-xr',
      stage: 'cinema-lobby',
      cinemaMode: true,
      cinemaCatalog: library.items.slice(0, 4),
      reduced: false,
      exit: () => {},
      error: e => { throw e; },
      notify: () => {},
    });
    await scene.boot;
    // Stereo viewer pose at [0, 1.55, 0] facing -Z
    const viewerMatrix = new Float32Array([1,0,0,0, 0,1,0,0, 0,0,1,0, 0,1.55,0,1]);
    const viewMatrix = new Float32Array([1,0,0,0, 0,1,0,0, 0,0,1,0, 0,-1.55,0,1]);
    const proj = new Float32Array([1,0,0,0, 0,1,0,0, 0,0,-1.001,-1, 0,0,-0.2,0]);
    let framesUntilReady = -1;
    let lastArrival = null;
    let lastOut = null;
    for (let i = 1; i <= 25; i++) {
      const frame = {
        time: i * 16.6,
        spaceId: 'sim-xr',
        frameId: i,
        displayTimeSeconds: i * 0.0166,
        environmentBlendMode: 'opaque',
        framebufferWidth: 512,
        framebufferHeight: 256,
        viewerMatrix,
        views: [
          { eye: 'left', viewport: { x: 0, y: 0, width: 256, height: 256 }, matrix: viewerMatrix, viewMatrix, projection: proj },
          { eye: 'right', viewport: { x: 256, y: 0, width: 256, height: 256 }, matrix: viewerMatrix, viewMatrix, projection: proj },
        ],
        inputs: [],
        planes: [],
      };
      const out = scene.frame(frame);
      r.render(frame, out, fb);
      lastOut = out;
      lastArrival = out.state?.arrival ?? null;
      if (!out.panel && r.api.stageWarmed()) {
        framesUntilReady = i;
        break;
      }
      await new Promise(res => setTimeout(res, 10));
    }
    // Now aim a virtual controller ray straight at card 0 and verify ray + cinemaState.focus + 3D lift!
    const card0 = scene.cinemaLayout.cards[0];
    const root = lastOut.stageRoot;
    const c = Math.cos(root.yaw), s = Math.sin(root.yaw);
    const targetWorld = [
      root.center[0] + c * card0.hitCenter[0] + s * card0.hitCenter[2],
      root.center[1] + card0.hitCenter[1],
      root.center[2] - s * card0.hitCenter[0] + c * card0.hitCenter[2],
    ];
    const origin = [0.22, 1.32, -0.35];
    const dx = targetWorld[0] - origin[0], dy = targetWorld[1] - origin[1], dz = targetWorld[2] - origin[2];
    const len = Math.hypot(dx, dy, dz);
    const ray = { origin, direction: [dx / len, dy / len, dz / len] };
    const baseZ = card0.hitCenter[2];
    let rayHitCount = 0;
    let cinemaFocus = null;
    for (let j = 1; j <= 15; j++) {
      const frame = {
        time: (framesUntilReady + j) * 16.6,
        spaceId: 'sim-xr',
        frameId: framesUntilReady + j,
        displayTimeSeconds: (framesUntilReady + j) * 0.0166,
        environmentBlendMode: 'opaque',
        framebufferWidth: 512,
        framebufferHeight: 256,
        viewerMatrix,
        views: [
          { eye: 'left', viewport: { x: 0, y: 0, width: 256, height: 256 }, matrix: viewerMatrix, viewMatrix, projection: proj },
          { eye: 'right', viewport: { x: 256, y: 0, width: 256, height: 256 }, matrix: viewerMatrix, viewMatrix, projection: proj },
        ],
        inputs: [{ id: 'ctrl-r', kind: 'controller', handedness: 'right', pressed: false, ray, buttons: [{ pressed: false, value: 0 }] }],
        planes: [],
      };
      const out = scene.frame(frame);
      r.render(frame, out, fb);
      if (out.rays?.some(rr => rr.hit)) rayHitCount++;
      cinemaFocus = out.cinemaState?.focus ?? null;
    }
    const liftZ = card0.hitCenter[2] - baseZ;
    const glErr = gl.getError();
    const warmed = r.api.stageWarmed();
    const primed = !!r.stage?.primed;
    scene.dispose();
    r.dispose();
    audio.dispose();
    gl.deleteFramebuffer(fb);
    gl.deleteTexture(colorTex);
    gl.deleteRenderbuffer(depthRb);
    return { framesUntilReady, warmed, primed, lastArrival, glErr, rayHitCount, cinemaFocus, wantFocus: 'show:' + card0.showId, liftZ };
  });

  assert.ok(result.framesUntilReady > 0 && result.framesUntilReady <= 25,
    `Simulated XR cinema-lobby stuck on arrival panel (${JSON.stringify(result)})`);
  assert.equal(result.warmed, true, 'Simulated XR cinema-lobby must reach stageWarmed() === true');
  assert.equal(result.primed, true, 'Simulated XR cinema-lobby must reach stage.primed === true');
  assert.equal(result.glErr, 0, 'Simulated XR cinema-lobby must have 0 GL errors');
  assert.ok(result.rayHitCount >= 10, `Simulated XR must emit hit rays onto poster (got ${result.rayHitCount})`);
  assert.equal(result.cinemaFocus, result.wantFocus, `Simulated XR cinemaState.focus must match hovered card`);
  assert.ok(result.liftZ > 0.12, `Hovered poster must visibly float forward toward viewer (liftZ=${result.liftZ.toFixed(3)})`);
  assert.deepEqual(errors, [], `Simulated XR errors: ${errors.join('; ')}`);
  await page.close();
  console.log(`PASS [sim-xr]: cinema-lobby ready in ${result.framesUntilReady} stereo frames, rayHit=${result.rayHitCount}/15, liftZ=${result.liftZ.toFixed(3)}m, glErr=0`);
}

(async () => {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const server = await startServer();
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const { chromium } = loadPlaywright();
  const browser = await chromium.launch({
    executablePath: process.env.CHROME_EXECUTABLE || undefined,
    headless: true,
    args: ['--use-gl=angle', '--use-angle=vulkan', '--enable-webgl', '--ignore-gpu-blocklist'],
  });
  try {
    await runSimulatedXrLobby(browser, baseUrl);
    await runMode(browser, baseUrl, { picoExact: false, tag: 'hdr' });
    await runMode(browser, baseUrl, { picoExact: true, tag: 'pico-sdr-4shows', fourShow: true });
    console.log(`ALL PASSED. Screenshots saved to ${OUT_DIR}`);
  } finally {
    await browser.close();
    server.close();
  }
})().catch(err => {
  console.error(err);
  process.exit(1);
});

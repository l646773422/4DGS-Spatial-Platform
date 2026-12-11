const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const { mockXR } = require('./test-xr-check-ui.cjs');
const { mockSurfaces, tapSurface } = require('./ar-test-helpers.cjs');

const ROOT = path.resolve(__dirname, '..');
const origin = process.env.TEST_ORIGIN || 'http://127.0.0.1:18765';
const out = path.join(ROOT, 'test-results', 'ply-sequence');
const gsseqPath = path.join(ROOT, 'dist', 'latin_250_259.gsseq');
const seqDirPath = path.join(ROOT, 'dist', 'latin_250_259');

function driveHands() {
  const f = window.fakeXR;
  const fingerNames = ['index', 'middle', 'ring', 'pinky'];
  const jointNames = ['phalanx-proximal', 'phalanx-intermediate', 'phalanx-distal', 'tip'];
  const finger = (joints, name, points) => jointNames.forEach((part, i) => { joints[`${name}-finger-${part}`] = points[i]; });
  f.hand = (p, closed) => {
    const a = (x, y, z = 0) => [p[0] + x, p[1] + y, p[2] + z];
    const gap = closed ? 0.006 : 0.030;
    const joints = {
      wrist: a(-0.02, -0.075, 0.01),
      'thumb-tip': a(-gap, 0),
      'index-finger-tip': a(gap, 0),
      'thumb-metacarpal': a(-0.04, -0.045),
      'thumb-phalanx-proximal': a(-0.037, -0.025),
      'thumb-phalanx-distal': a(-0.026, -0.012),
    };
    for (const [i, name] of fingerNames.entries()) {
      for (const [k, part] of jointNames.entries()) {
        const key = `${name}-finger-${part}`;
        if (!joints[key]) joints[key] = a(0.007 + i * 0.015, -0.038 + k * 0.013);
      }
    }
    f.setHand(joints);
  };
  f.snap = (mode = 'charge-full') => new Promise(resolve => {
    const left = { handedness: 'left', targetRayMode: 'tracked-pointer', targetRaySpace: { kind: 'ray' }, hand: new Map() };
    f.session.inputSources.push(left);
    const a = ([x, y, z]) => [x - 0.20, y + 1.45, z - 0.55];
    const sample = (middle, thumb = [-0.015, 0.047, 0.039]) => ({
      wrist: a([-0.01, -0.07, 0]),
      'thumb-tip': a(thumb),
      'index-finger-tip': a([0.026, 0.073, 0.020]),
      'middle-finger-phalanx-proximal': a([0, 0.01, 0]),
      'middle-finger-tip': middle && a(middle),
    });
    const contact = sample([0.004, 0.044, 0.038]);
    const release = sample([-0.004, -0.012, 0.018]);
    const frames = mode === 'quick' ? [contact, contact, release, release] : Array(74).fill(contact).concat([release, release]);
    const phases = [];
    let time;
    f.beforeFrame = now => {
      const phase = window.xrAssets?.report().scene?.snapPhase;
      if (phase && phases.at(-1) !== phase) phases.push(phase);
      time = time === undefined ? now : time + 20;
      const joints = frames.shift();
      left.hand = new Map(Object.entries(joints));
      if (!frames.length) {
        f.beforeFrame = null;
        f.session.inputSources.splice(f.session.inputSources.indexOf(left), 1);
        setTimeout(() => resolve(phases), 40);
      }
      return time;
    };
  });
}

(async () => {
  fs.mkdirSync(out, { recursive: true });
  const browser = await chromium.launch({
    headless: true,
    executablePath: process.env.CHROME_EXECUTABLE,
    args: ['--enable-webgl', '--ignore-gpu-blocklist'],
  });
  const errors = [];
  const requests = [];

  try {
    // -------------------------------------------------------------------------
    // 1. /ar/xr/ with .gsseq file
    // -------------------------------------------------------------------------
    {
      const page = await browser.newPage({ viewport: { width: 1000, height: 840 }, ignoreHTTPSErrors: true });
      page.setDefaultTimeout(60000);
      page.on('pageerror', e => errors.push(`xr: ${e.message}`));
      page.on('request', r => requests.push(r.url()));
      await page.addInitScript(mockXR);
      await page.addInitScript(driveHands);

      await page.goto(`${origin}/ar/xr/?snap=quick`);
      await page.locator('#start-ar:enabled').waitFor();
      console.log('1a: /ar/xr/ loaded');

      await page.setInputFiles('#local-seq-files', gsseqPath);
      await page.waitForFunction(() => document.getElementById('local-seq-status').textContent.includes('10 帧'));
      const statusText = await page.locator('#local-seq-status').textContent();
      assert.ok(statusText.includes('750–768') && statusText.includes('步长 2'), statusText);

      // Test folder input as well on the landing page before switching back to gsseq
      await page.setInputFiles('#local-seq-dir', seqDirPath);
      await page.waitForFunction(() => document.getElementById('local-seq-status').textContent.includes('latin_250_259'));
      const dirStatus = await page.locator('#local-seq-status').textContent();
      assert.ok(dirStatus.includes('10 帧') && dirStatus.includes('750–768') && dirStatus.includes('步长 2'), dirStatus);
      const dirFrames = await page.evaluate(() => {
        const entry = window.xrAssets.report().catalog.find(c => c.id === 'local-3dgs-sequence');
        return Boolean(entry);
      });
      assert.equal(dirFrames, true);

      // Re-select .gsseq and enter AR
      await page.setInputFiles('#local-seq-files', gsseqPath);
      await page.waitForFunction(() => document.getElementById('local-seq-status').textContent.includes('10 帧'));

      await page.click('#start-ar');
      await page.waitForFunction(() => xrAssets.report().scene?.planes >= 1);

      const drive = async (method, ...args) => {
        const frame = await page.evaluate(({ method, args }) => {
          fakeXR[method](...args);
          return xrObjects.report().session.current.frames;
        }, { method, args });
        await page.waitForFunction(frame => xrObjects.report().session.current.frames >= frame + 2, frame, { polling: 25 });
      };
      const pose = (p, closed) => drive('hand', p, closed);
      const aimButton = async (id, label) => {
        await page.evaluate(async ({ id, label }) => {
          const { buttons, WIDTH, HEIGHT } = await import('./objects/panel.js');
          const b = buttons(xrObjects.report().scene).find(b => b.id === id);
          if (!b) throw new Error(`Missing spatial button ${id}`);
          if (!b.enabled || (label && !b.label.includes(label))) throw new Error(`Unexpected spatial button ${b.label}`);
          fakeXR.aimAt([0.43 + (b.x + b.w / 2 - 0.5) * WIDTH, 1.66 + (0.5 - b.y - b.h / 2) * HEIGHT, -1.22]);
        }, { id, label });
      };
      const click = async (id, label) => {
        await aimButton(id, label);
        await pose([-0.26, 1.16, -0.23], false);
        await pose([-0.26, 1.16, -0.23], true);
      };

      assert.equal(await page.evaluate(() => xrAssets.report().catalog[0].id), 'local-3dgs-sequence');
      await click('add', '放置数字资产');
      assert.equal(await page.evaluate(() => xrObjects.report().scene.options[0].id), 'motion:local-3dgs-sequence');

      await click('asset:motion:local-3dgs-sequence');
      console.log('1b: staged local-3dgs-sequence, waiting for load...');
      await page.waitForFunction(() => !xrObjects.report().scene.loading && xrObjects.report().scene.pending, null, { timeout: 60000 });
      console.log('1c: local-3dgs-sequence loaded, placing on floor...');

      await page.evaluate(() => fakeXR.aimAt([0, 0, -2.0]));
      await page.waitForFunction(() => xrObjects.report().scene.aimedSurface === '地面');
      await pose([-0.26, 1.16, -0.23], false);
      await pose([-0.26, 1.16, -0.23], true);
      await page.waitForFunction(() => xrObjects.report().scene.motions.length === 1);
      console.log('1d: placed, triggering snap reveal...');

      // Reveal via spatial 'preview-entrance' button (deterministic entrance -> visible -> playback)
      await click('preview-entrance', '预览入场');
      await page.waitForFunction(() => {
        const s = xrAssets.report().scene;
        const m = s.motions[0];
        return s.display.phase === 'visible' && m && m.playing && m.draws > 0;
      }, null, { timeout: 60000 });
      console.log('1e: revealed & drawing!');

      // Collect multiple source frames to confirm sequence advances smoothly across skipped source frame numbers
      const seenFrames = new Set();
      for (let i = 0; i < 20; i++) {
        const snap = await page.evaluate(() => {
          const actor = xrAssets.host.renderer.motions.values().next().value;
          return actor ? {
            ready: actor.metrics.ready,
            shCoeffs: actor.metrics.shCoeffs,
            gpuTextureMiB: actor.metrics.gpuTextureMiB,
            drawnFrames: actor.metrics.drawnFrames,
            sourceFrame: actor.metrics.sourceFrame,
            frameCount: actor.metrics.frameCount,
            glErr: xrAssets.host.gl.getError(),
          } : null;
        });
        assert.ok(snap && snap.ready);
        assert.equal(snap.shCoeffs, 15);
        assert.equal(snap.frameCount, 10);
        assert.equal(snap.glErr, 0);
        assert.ok(snap.gpuTextureMiB < 360, `Expected bounded GPU ring pool, got ${snap.gpuTextureMiB} MiB`);
        seenFrames.add(snap.sourceFrame);
        if (seenFrames.size >= 6) break;
        await page.waitForTimeout(50);
      }
      assert.ok(seenFrames.size >= 6, `Expected rapidly advancing sourceFrames, got ${[...seenFrames]}`);

      // Rotate viewer 180 degrees around the dancer and verify ALL slots re-sort rapidly without multi-loop lag.
      await page.evaluate(() => {
        fakeXR.viewerX = 0;
        fakeXR.viewerYaw = Math.PI;
      });
      await page.waitForFunction(() => {
        const actor = xrAssets.host.renderer.motions.values().next().value;
        return actor?.metrics?.viewReady === true && actor.metrics.warmedSlots === actor.metrics.targetSlots;
      }, null, { timeout: 5000 });
      const rotatedSnap = await page.evaluate(() => {
        const actor = xrAssets.host.renderer.motions.values().next().value;
        return {
          viewReady: actor.metrics.viewReady,
          warmedSlots: actor.metrics.warmedSlots,
          targetSlots: actor.metrics.targetSlots,
          glErr: xrAssets.host.gl.getError(),
        };
      });
      assert.equal(rotatedSnap.viewReady, true);
      assert.equal(rotatedSnap.warmedSlots, rotatedSnap.targetSlots);
      assert.equal(rotatedSnap.glErr, 0);

      const stereoPng = await page.evaluate(() => {
        const { gl, framebuffer, framebufferWidth: w, framebufferHeight: h } = fakeXR.layer;
        const data = new Uint8Array(w * h * 4);
        gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
        gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, data);
        const c = document.createElement('canvas');
        c.width = w; c.height = h;
        const ctx = c.getContext('2d');
        const im = ctx.createImageData(w, h);
        for (let y = 0; y < h; y++) im.data.set(data.subarray(y * w * 4, (y + 1) * w * 4), (h - 1 - y) * w * 4);
        ctx.putImageData(im, 0, 0);
        return c.toDataURL().split(',')[1];
      });
      fs.writeFileSync(path.join(out, 'xr-stereo.png'), Buffer.from(stereoPng, 'base64'));

      await page.click('#stop');
      await page.waitForFunction(() => xrAssets.host.phase === 'idle');
      await page.close();
      console.log('PASS [/ar/xr/]: seen sourceFrames =', [...seenFrames].join(','));
    }

    // -------------------------------------------------------------------------
    // 2. /ar/xr/player.html with .gsseq file
    // -------------------------------------------------------------------------
    {
      const page = await browser.newPage({ viewport: { width: 1200, height: 900 }, ignoreHTTPSErrors: true });
      page.setDefaultTimeout(60000);
      page.on('pageerror', e => errors.push(`xr-player: ${e.message}`));
      await page.addInitScript(mockXR);

      await page.goto(`${origin}/ar/xr/player.html`);
      await page.waitForFunction(() => xrPlayer.state.content && !document.getElementById('start').disabled);
      await page.setInputFiles('#local-seq-files', gsseqPath);
      await page.waitForFunction(() => xrPlayer.state.content?.id === 'local-3dgs-sequence');

      await page.click('#start');
      await page.waitForFunction(() => xrPlayer.state.asset.ready || xrPlayer.state.asset.error, null, { timeout: 60000 });
      assert.equal(await page.evaluate(() => xrPlayer.state.asset.error), null);

      await page.evaluate(async () => {
        fakeXR.aimAt([0, 0, -2.0]);
        fakeXR.session.select();
        const { getButtons } = await import('./controls.js');
        const b = getButtons(xrPlayer.state).find(btn => btn.id === 'confirm');
        const u = b.x + b.w / 2;
        const v = b.y + b.h / 2;
        fakeXR.aimAt([fakeXR.viewerX + 0.5 + (u - 0.5) * 0.82, 1.62 + (0.5 - v) * 0.82, -1.6]);
        fakeXR.session.select();
      });

      await page.waitForFunction(() => xrPlayer.state.asset.eyeDraws > 4);
      const seenPlayerFrames = new Set();
      for (let i = 0; i < 15; i++) {
        const m = await page.evaluate(() => xrPlayer.state.asset);
        seenPlayerFrames.add(m.sourceFrame);
        if (seenPlayerFrames.size >= 3) break;
        await page.waitForTimeout(80);
      }
      assert.ok(seenPlayerFrames.size >= 3, `Expected advancing player sourceFrames, got ${[...seenPlayerFrames]}`);

      await page.evaluate(() => {
        window.oldActor = xrPlayer.host.renderer.actor;
        window.oldTex = oldActor.plySequence.slots[0].resource.textures[0];
      });
      await page.click('#stop');
      await page.waitForFunction(() => xrPlayer.host.phase === 'idle');
      assert.equal(await page.evaluate(() => oldActor.disposed), true);
      assert.equal(await page.evaluate(() => fakeXR.layer.gl.isTexture(oldTex)), false);
      await page.close();
      console.log('PASS [/ar/xr/player.html]: seen sourceFrames =', [...seenPlayerFrames].join(','));
    }

    // -------------------------------------------------------------------------
    // 3. /ar/?experience=ar Desktop Preview with .gsseq file
    // -------------------------------------------------------------------------
    {
      const page = await browser.newPage({ viewport: { width: 960, height: 720 }, ignoreHTTPSErrors: true });
      page.setDefaultTimeout(60000);
      page.on('pageerror', e => errors.push(`ar-preview: ${e.message}`));
      page.on('request', r => requests.push(r.url()));
      await page.addInitScript(mockSurfaces);

      await page.goto(`${origin}/ar/?experience=ar`);
      await page.waitForFunction(() => window.arPrototype?.catalog);
      await page.setInputFiles('#localSeqFileInput', gsseqPath);
      await page.waitForFunction(() => arPrototype.catalog.items.some(c => c.id === arPrototype.state.content && c.localSequence));

      await page.click('#preview');
      await page.waitForFunction(() => arPrototype.actor?.metrics.ready || arPrototype.actor?.metrics.error, null, { timeout: 60000 });
      assert.equal(await page.evaluate(() => arPrototype.actor.metrics.error), null);

      await tapSurface(page, 'floor');
      await page.click('#place');
      await page.waitForFunction(() => arPrototype.actor.metrics.drawnFrames > 4);

      // Make actor 1.0x so it fills the preview framing clearly for visual inspection
      await page.click('#appearance summary');
      await page.evaluate(() => {
        const s = document.getElementById('actorScale');
        s.value = '1';
        s.dispatchEvent(new Event('input'));
      });
      await page.click('#closeAppearance');

      const seenArFrames = new Set();
      for (let i = 0; i < 15; i++) {
        seenArFrames.add(await page.evaluate(() => arPrototype.actor.metrics.sourceFrame));
        if (seenArFrames.size >= 3) break;
        await page.waitForTimeout(80);
      }
      assert.ok(seenArFrames.size >= 3, `Expected advancing AR preview sourceFrames, got ${[...seenArFrames]}`);
      await page.screenshot({ path: path.join(out, 'ar-preview.png') });
      await page.close();
      console.log('PASS [/ar/ desktop preview]: seen sourceFrames =', [...seenArFrames].join(','));
    }

    // -------------------------------------------------------------------------
    // 4. /ar/xr/ Show mode with snow-sunrise 16K cubemap + .gsseq prewarming
    // -------------------------------------------------------------------------
    {
      const page = await browser.newPage({ viewport: { width: 1000, height: 840 }, ignoreHTTPSErrors: true });
      page.setDefaultTimeout(60000);
      page.on('pageerror', e => errors.push(`xr-show: ${e.message}`));
      await page.addInitScript(mockXR);
      await page.addInitScript(driveHands);
      await page.addInitScript(() => {
        localStorage.setItem('4dgs-xr-vr-env', 'snow-sunrise');
        localStorage.setItem('4dgs-xr-vr-scene', JSON.stringify({
          version: 1,
          effects: { entrance: 'gather', exit: 'ash' },
          environment: { id: 'snow-sunrise', transition: 'rift', yaw: 0, grounded: true },
          tables: [],
          objects: [],
          motions: [{
            asset: 'local-3dgs-sequence',
            pose: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, -2.0, 1],
            height: 1.6,
            yaw: 0,
            onFloor: true,
          }],
        }));
      });

      await page.goto(`${origin}/ar/xr/?snap=quick`);
      await page.locator('#start-practice-show:enabled').waitFor();
      await page.setInputFiles('#local-seq-files', gsseqPath);
      await page.waitForFunction(() => document.getElementById('local-seq-status').textContent.includes('10 帧'));

      await page.click('#start-practice-show');
      await page.waitForFunction(() => {
        const s = xrAssets.report().scene;
        return s && s.menu === 'show' && s.environmentReady === true && s.motionsViewReady === true && s.showAssetsReady === true;
      }, null, { timeout: 60000 });

      const prewarmCheck = await page.evaluate(() => {
        const actor = xrAssets.host.renderer.motions.values().next().value;
        const envStatus = xrAssets.host.renderer.api.environmentStatus();
        const dots = actor.plySequence.slots.map(slot => {
          const sb = slot.sortedBack;
          const cb = actor.camera.back;
          return sb ? sb[0] * cb[0] + sb[1] * cb[1] + sb[2] * cb[2] : -1;
        });
        return {
          envStatus,
          viewReady: actor.metrics.viewReady,
          warmedSlots: actor.metrics.warmedSlots,
          targetSlots: actor.metrics.targetSlots,
          time: actor.time,
          minDot: Math.min(...dots),
          glErr: xrAssets.host.gl.getError(),
        };
      });
      assert.equal(prewarmCheck.envStatus.status, 'ready');
      assert.equal(prewarmCheck.envStatus.activeId, 'snow-sunrise');
      assert.equal(prewarmCheck.viewReady, true);
      assert.equal(prewarmCheck.warmedSlots, 10);
      assert.equal(prewarmCheck.targetSlots, 10);
      assert.equal(prewarmCheck.time, 0);
      assert.ok(prewarmCheck.minDot >= 0.99, `Expected all 10 slots pre-sorted for real camera, minDot=${prewarmCheck.minDot}`);
      assert.equal(prewarmCheck.glErr, 0);

      // Snap to open show and verify immediate smooth cubemap + pre-sorted sequence playback
      await page.evaluate(() => fakeXR.snap('quick'));
      await page.waitForFunction(() => {
        const s = xrAssets.report().scene;
        return s?.display.phase === 'visible' && s.motions[0]?.playing && s.motions[0]?.draws > 2;
      }, null, { timeout: 60000 });

      await page.click('#stop');
      await page.waitForFunction(() => xrAssets.host.phase === 'idle');
      await page.close();
      console.log('PASS [/ar/xr/ show prewarm + snow-sunrise cubemap]:', JSON.stringify(prewarmCheck));
    }

    assert.deepEqual(errors, []);
    assert.ok(requests.every(u => !u.includes('.ply') && !u.includes('.gsseq')), 'Local sequences must never be requested over network');
    console.log('PASS: test-ply-sequence-ui.cjs');
  } finally {
    await browser.close();
  }
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});

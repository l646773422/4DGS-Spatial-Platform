const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const { mockXR } = require('./test-xr-check-ui.cjs');
const { mockSurfaces, tapSurface } = require('./ar-test-helpers.cjs');

const ROOT = path.resolve(__dirname, '../..');
const origin = process.env.TEST_ORIGIN || 'http://127.0.0.1:18765';
const out = path.join(ROOT, 'test-results', 'ply-sequence');
const gsseqPath = path.join(ROOT, 'dist', 'latin_250_259.gsseq');
const seqDirPath = path.join(ROOT, 'dist', 'latin_250_259');
const v1FiftyPath = path.join(ROOT, 'dist', 'Latin_SOG_690_50.gsseq');
const v2FiftyPath = path.join(ROOT, 'dist', 'Latin_SOG_690_50_v2.gsseq');

function ensureFallbackSeqDir() {
  if (fs.existsSync(seqDirPath)) return { dir: seqDirPath, cleanup: () => {} };
  const tmpBase = path.join(out, 'tmp-seq');
  const tmpDir = path.join(tmpBase, 'latin_250_259');
  fs.mkdirSync(tmpDir, { recursive: true });
  const header = 'ply\nformat binary_little_endian 1.0\nelement vertex 1\nproperty float x\nend_header\n';
  const payload = Buffer.concat([Buffer.from(header, 'ascii'), Buffer.alloc(4)]);
  for (let f = 750; f <= 768; f += 2) {
    fs.writeFileSync(path.join(tmpDir, `frame000${f}.ply`), payload);
  }
  return { dir: tmpDir, cleanup: () => fs.rmSync(tmpBase, { recursive: true, force: true }) };
}

async function readStereoFrameRgba(page) {
  const res = await page.evaluate(() => {
    const { gl, framebuffer, framebufferWidth: w, framebufferHeight: h } = fakeXR.layer;
    const raw = new Uint8Array(w * h * 4);
    gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
    gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, raw);
    const flipped = new Uint8Array(w * h * 4);
    for (let y = 0; y < h; y++) {
      flipped.set(raw.subarray(y * w * 4, (y + 1) * w * 4), (h - 1 - y) * w * 4);
    }
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    const ctx = c.getContext('2d');
    const im = ctx.createImageData(w, h);
    im.data.set(flipped);
    ctx.putImageData(im, 0, 0);
    let b64 = '';
    for (let i = 0; i < flipped.length; i += 32768) {
      b64 += String.fromCharCode(...flipped.subarray(i, i + 32768));
    }
    return { w, h, png: c.toDataURL().split(',')[1], rgbaB64: btoa(b64) };
  });
  return {
    width: res.w,
    height: res.h,
    png: Buffer.from(res.png, 'base64'),
    rgba: Buffer.from(res.rgbaB64, 'base64'),
  };
}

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

  const folderFixture = ensureFallbackSeqDir();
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
      await page.setInputFiles('#local-seq-dir', folderFixture.dir);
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

      // Continuously rotate motion.transform.yaw (~3.5 rad/s over 25 XR frames while playing, simulating telekinesis)
      const spinCheck = await page.evaluate(() => new Promise(resolve => {
        const actor = xrAssets.host.renderer.motions.values().next().value;
        const seq = actor.plySequence;
        const origPrepare = seq.prepareFrame.bind(seq);
        const samples = [];
        let lastNow = null;
        let frames = 0;

        seq.prepareFrame = (...args) => {
          const res = origPrepare(...args);
          if (res && seq.activeSlot?.sortedBack) {
            const sb = seq.activeSlot.sortedBack;
            const cb = actor.camera.back;
            const dot = sb[0] * cb[0] + sb[1] * cb[1] + sb[2] * cb[2];
            samples.push({ dot, frameIndex: seq.activeSlot.frameIndex });
          }
          return res;
        };

        const prevBeforeFrame = fakeXR.beforeFrame;
        fakeXR.beforeFrame = now => {
          const t = prevBeforeFrame ? prevBeforeFrame(now) : now;
          const dtSec = lastNow === null ? 0.02 : Math.min(0.04, Math.max(0.005, (t - lastNow) / 1000));
          lastNow = t;
          const motion = xrAssets.host.renderer.renderScene?.motions?.[0];
          if (motion) motion.transform.yaw += 3.5 * dtSec;
          frames++;
          if (frames >= 25) {
            fakeXR.beforeFrame = prevBeforeFrame;
            setTimeout(() => {
              seq.prepareFrame = origPrepare;
              const minDot = samples.reduce((m, s) => Math.min(m, s.dot), Infinity);
              const uniqueFrames = new Set(samples.map(s => s.frameIndex)).size;
              resolve({
                count: samples.length,
                minDot,
                uniqueFrames,
                glErr: xrAssets.host.gl.getError(),
              });
            }, 30);
          }
          return t;
        };
      }));
      assert.ok(spinCheck.count >= 25, `Expected >= 25 sampled XR frames during spin, got ${spinCheck.count}`);
      assert.ok(spinCheck.uniqueFrames >= 4, `Expected >= 4 sequence frames during continuous spin, got ${spinCheck.uniqueFrames}`);
      assert.ok(spinCheck.minDot >= 0.75, `Expected min dot >= 0.75 during continuous spin (zero inverted frames), got ${spinCheck.minDot.toFixed(3)}`);
      assert.equal(spinCheck.glErr, 0);
      console.log(`PASS [/ar/xr/ continuous spin]: samples=${spinCheck.count}, uniqueFrames=${spinCheck.uniqueFrames}, minDot=${spinCheck.minDot.toFixed(3)}`);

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

      const stereo = await readStereoFrameRgba(page);
      fs.writeFileSync(path.join(out, 'xr-stereo.png'), stereo.png);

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

    // -------------------------------------------------------------------------
    // 5. .gsseq v2 (sog-quantized) WebGL2 pixel parity vs v1 + show spread
    // -------------------------------------------------------------------------
    if (fs.existsSync(v1FiftyPath) && fs.existsSync(v2FiftyPath)) {
      const captureFrame0 = async (seqFile, outPngName) => {
        const page = await browser.newPage({ viewport: { width: 1200, height: 900 }, ignoreHTTPSErrors: true });
        page.setDefaultTimeout(60000);
        page.on('pageerror', e => errors.push(`parity-${outPngName}: ${e.message}`));
        page.on('request', r => requests.push(r.url()));
        await page.addInitScript(mockXR);

        await page.goto(`${origin}/ar/xr/player.html`);
        await page.waitForFunction(() => xrPlayer.state.content && !document.getElementById('start').disabled);
        await page.setInputFiles('#local-seq-files', seqFile);
        await page.waitForFunction(() => xrPlayer.state.content?.id === 'local-3dgs-sequence');

        await page.click('#start');
        await page.waitForFunction(() => xrPlayer.state.asset.ready || xrPlayer.state.asset.error, null, { timeout: 60000 });
        assert.equal(await page.evaluate(() => xrPlayer.state.asset.error), null);

        await page.evaluate(async () => {
          xrPlayer.host.renderer.api.setPlaying(false);
          xrPlayer.host.renderer.actor.seek(0);
          fakeXR.aimAt([0, 0, -2.0]);
          fakeXR.session.select();
          const { getButtons } = await import('./controls.js');
          const b = getButtons(xrPlayer.state).find(btn => btn.id === 'confirm');
          const u = b.x + b.w / 2;
          const v = b.y + b.h / 2;
          fakeXR.aimAt([fakeXR.viewerX + 0.5 + (u - 0.5) * 0.82, 1.62 + (0.5 - v) * 0.82, -1.6]);
          fakeXR.session.select();
        });

        await page.waitForFunction(() => {
          const actor = xrPlayer.host.renderer.actor;
          const seq = actor?.plySequence;
          const active = seq?.activeSlot;
          if (!seq || !active || active.frameIndex !== 0 || active.uploading) return false;
          if (seq.uploadJob || seq.sortBusy || (seq.pendingSortResults?.size ?? 0) > 0) return false;
          if (actor.metrics.warmedSlots < actor.metrics.targetSlots) return false;
          const sb = active.sortedBack, cb = actor.camera.back;
          const dot = sb ? sb[0] * cb[0] + sb[1] * cb[1] + sb[2] * cb[2] : -1;
          return dot >= 0.9999 && xrPlayer.state.asset.eyeDraws >= 6;
        }, null, { timeout: 60000 });

        await page.evaluate(() => {
          window._afterDraws = xrPlayer.host.renderer.actor.metrics.drawnFrames + 4;
        });
        await page.waitForFunction(() => xrPlayer.host.renderer.actor.metrics.drawnFrames >= window._afterDraws, null, { timeout: 60000 });

        const info = await page.evaluate(() => {
          const actor = xrPlayer.host.renderer.actor;
          const allocatedSlots = actor.plySequence.slots.filter(s => s.frameIndex >= 0).length;
          return {
            glErr: fakeXR.layer.gl.getError(),
            quantized: Boolean(actor.plySequence.activeSlot?.resource?.quantized),
            gpuTextureMiB: actor.metrics.gpuTextureMiB,
            allocatedSlots,
            perSlotMiB: +(actor.metrics.gpuTextureMiB / Math.max(1, allocatedSlots)).toFixed(2),
            shCoeffs: actor.metrics.shCoeffs,
            frameCount: actor.metrics.frameCount,
            sourceFrame: actor.metrics.sourceFrame,
          };
        });
        assert.equal(info.glErr, 0);
        const frame = await readStereoFrameRgba(page);
        fs.writeFileSync(path.join(out, outPngName), frame.png);

        await page.click('#stop');
        await page.waitForFunction(() => xrPlayer.host.phase === 'idle');
        await page.close();
        return { ...info, width: frame.width, height: frame.height, rgba: frame.rgba };
      };

      const v1 = await captureFrame0(v1FiftyPath, 'v1-frame0.png');
      const v2 = await captureFrame0(v2FiftyPath, 'v2-frame0.png');
      assert.equal(v1.quantized, false);
      assert.equal(v2.quantized, true);
      assert.equal(v1.shCoeffs, 15);
      assert.equal(v2.shCoeffs, 15);
      assert.equal(v1.frameCount, 50);
      assert.equal(v2.frameCount, 50);
      assert.equal(v1.sourceFrame, 640);
      assert.equal(v2.sourceFrame, 640);
      assert.ok(v2.gpuTextureMiB < v1.gpuTextureMiB * 0.5, `Expected v2 VRAM < 50% of v1 (v2=${v2.gpuTextureMiB}MiB/${v2.allocatedSlots}slots, v1=${v1.gpuTextureMiB}MiB/${v1.allocatedSlots}slots)`);
      assert.ok(v2.perSlotMiB < v1.perSlotMiB * 0.4, `Expected v2 per-slot VRAM < 40% of v1 (v2=${v2.perSlotMiB}MiB, v1=${v1.perSlotMiB}MiB)`);

      assert.equal(v1.rgba.length, v2.rgba.length);
      let fgCount = 0;
      let fgAbsSum = 0;
      let totalAbsSum = 0;
      const totalPx = v1.rgba.length / 4;
      for (let i = 0; i < v1.rgba.length; i += 4) {
        const dr = Math.abs(v1.rgba[i] - v2.rgba[i]);
        const dg = Math.abs(v1.rgba[i + 1] - v2.rgba[i + 1]);
        const db = Math.abs(v1.rgba[i + 2] - v2.rgba[i + 2]);
        totalAbsSum += dr + dg + db;
        const a1 = v1.rgba[i + 3];
        const a2 = v2.rgba[i + 3];
        if (a1 > 16 || a2 > 16 || v1.rgba[i] + v1.rgba[i + 1] + v1.rgba[i + 2] > 12 || v2.rgba[i] + v2.rgba[i + 1] + v2.rgba[i + 2] > 12) {
          fgCount++;
          fgAbsSum += dr + dg + db;
        }
      }
      const fgMae = fgAbsSum / (3 * Math.max(1, fgCount));
      const allMae = totalAbsSum / (3 * totalPx);
      assert.ok(fgCount > 5000, `Expected non-empty rendered figure pixels, got ${fgCount}`);
      assert.ok(fgMae < 4.0, `Expected v1 vs v2 foreground RGB MAE < 4.0/255, got ${fgMae.toFixed(3)}`);
      console.log(`PASS [.gsseq v2 vs v1 WebGL2 parity]: v1VRAM=${v1.gpuTextureMiB}MiB(${v1.allocatedSlots}s,${v1.perSlotMiB}/s), v2VRAM=${v2.gpuTextureMiB}MiB(${v2.allocatedSlots}s,${v2.perSlotMiB}/s), fgPixels=${fgCount}, fgMAE=${fgMae.toFixed(3)}/255, allMAE=${allMae.toFixed(3)}/255`);

      // Also verify /ar/xr/ show mode + spread entrance effect with 50-frame v2
      const showPage = await browser.newPage({ viewport: { width: 1000, height: 840 }, ignoreHTTPSErrors: true });
      showPage.setDefaultTimeout(60000);
      showPage.on('pageerror', e => errors.push(`v2-xr-show: ${e.message}`));
      await showPage.addInitScript(mockXR);
      await showPage.addInitScript(driveHands);
      await showPage.addInitScript(() => {
        localStorage.setItem('4dgs-xr-vr-env', 'snow-sunrise');
        localStorage.setItem('4dgs-xr-vr-scene', JSON.stringify({
          version: 1,
          effects: { entrance: 'spread', exit: 'ash' },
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

      await showPage.goto(`${origin}/ar/xr/?snap=quick`);
      await showPage.locator('#start-practice-show:enabled').waitFor();
      await showPage.setInputFiles('#local-seq-files', v2FiftyPath);
      await showPage.waitForFunction(() => document.getElementById('local-seq-status').textContent.includes('50 帧'));
      await showPage.click('#start-practice-show');
      await showPage.waitForFunction(() => {
        const s = xrAssets.report().scene;
        return s && s.menu === 'show' && s.environmentReady === true && s.motionsViewReady === true && s.showAssetsReady === true;
      }, null, { timeout: 60000 });

      const showV2 = await showPage.evaluate(() => {
        const actor = xrAssets.host.renderer.motions.values().next().value;
        return {
          quantized: Boolean(actor?.plySequence?.activeSlot?.resource?.quantized),
          targetSlots: actor?.metrics?.targetSlots,
          warmedSlots: actor?.metrics?.warmedSlots,
          gpuTextureMiB: actor?.metrics?.gpuTextureMiB,
          glErr: xrAssets.host.gl.getError(),
        };
      });
      assert.equal(showV2.quantized, true);
      assert.equal(showV2.glErr, 0);

      await showPage.evaluate(() => fakeXR.snap('quick'));
      await showPage.waitForFunction(() => {
        const s = xrAssets.report().scene;
        return s?.display.phase === 'visible' && s.motions[0]?.playing && s.motions[0]?.draws > 4;
      }, null, { timeout: 60000 });
      const showFrame = await readStereoFrameRgba(showPage);
      fs.writeFileSync(path.join(out, 'v2-show-spread.png'), showFrame.png);
      await showPage.click('#stop');
      await showPage.waitForFunction(() => xrAssets.host.phase === 'idle');
      await showPage.close();
      console.log('PASS [/ar/xr/ v2 show + spread]:', JSON.stringify(showV2));
    }

    // -------------------------------------------------------------------------
    // 6. Missing/deleted local-3dgs-sequence preset upfront alert + non-blocking enter
    // -------------------------------------------------------------------------
    {
      const alertPage = await browser.newPage({ viewport: { width: 1000, height: 840 }, ignoreHTTPSErrors: true });
      alertPage.setDefaultTimeout(60000);
      alertPage.on('pageerror', e => errors.push(`local-seq-alert: ${e.message}`));
      await alertPage.addInitScript(mockXR);
      await alertPage.addInitScript(() => {
        localStorage.setItem('4dgs-xr-vr-scene', JSON.stringify({
          version: 1,
          effects: { entrance: 'scan', exit: 'ash' },
          tables: [],
          objects: [{
            asset: 'cup',
            size: 1,
            pose: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0.4, 0, -1.5, 1],
            table: null,
          }],
          motions: [{
            asset: 'local-3dgs-sequence',
            localSequence: { name: 'Deleted_Test_Seq', kind: 'gsseq', frames: 50, fps: 25 },
            pose: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, -2.0, 1],
            height: 1.6,
            yaw: 0,
            onFloor: true,
          }],
        }));
      });

      await alertPage.goto(`${origin}/ar/xr/`);
      await alertPage.locator('#start-vr:enabled').waitFor();
      await alertPage.locator('#start-practice-show:enabled').waitFor();

      const beforeSelect = await alertPage.evaluate(() => {
        const alertEl = document.getElementById('local-seq-alert');
        const statusEl = document.getElementById('local-seq-status');
        return {
          alertVisible: alertEl && !alertEl.hidden,
          alertTone: alertEl?.dataset?.tone,
          alertText: alertEl?.textContent || '',
          statusState: statusEl?.dataset?.state,
          statusText: statusEl?.textContent || '',
          startVrDisabled: document.getElementById('start-vr').disabled,
          startPracticeDisabled: document.getElementById('start-practice-show').disabled,
          reportAlert: xrAssets.report().localSequenceAlert,
        };
      });
      assert.equal(beforeSelect.alertVisible, true);
      assert.equal(beforeSelect.alertTone, 'warn');
      assert.ok(beforeSelect.alertText.includes('Deleted_Test_Seq'), beforeSelect.alertText);
      assert.equal(beforeSelect.statusState, 'warn');
      assert.ok(beforeSelect.statusText.includes('Deleted_Test_Seq'), beforeSelect.statusText);
      assert.equal(beforeSelect.startVrDisabled, false, 'Must NOT block entering VR when local sequence file is missing/deleted');
      assert.equal(beforeSelect.startPracticeDisabled, false, 'Must NOT block launching show when other assets exist');
      assert.equal(beforeSelect.reportAlert.missing, true);

      // Verify zero horizontal overflow at narrow viewports while alert is visible
      for (const width of [320, 430]) {
        await alertPage.setViewportSize({ width, height: 850 });
        assert.equal(await alertPage.evaluate(() => document.documentElement.scrollWidth > innerWidth), false, `No horizontal overflow at ${width}px with local-seq alert`);
      }
      await alertPage.setViewportSize({ width: 1000, height: 840 });

      // Enter VR WITHOUT selecting any file -> skips missing local sequence gracefully & keeps cup
      await alertPage.click('#start-vr');
      await alertPage.waitForFunction(() => xrAssets.host.phase === 'running' && xrAssets.report().scene?.menu === 'home');
      const enteredWithoutSeq = await alertPage.evaluate(() => ({
        scene: xrAssets.report().scene,
        glErr: xrAssets.host.gl.getError(),
      }));
      assert.equal(enteredWithoutSeq.scene.objects.length, 1);
      assert.equal(enteredWithoutSeq.scene.motions.length, 0);
      assert.ok(enteredWithoutSeq.scene.presetStatus.includes('Deleted_Test_Seq'), enteredWithoutSeq.scene.presetStatus);
      assert.equal(enteredWithoutSeq.glErr, 0);

      await alertPage.click('#stop');
      await alertPage.waitForFunction(() => xrAssets.host.phase === 'idle');

      // Now select a different .gsseq file -> alert clears missing state and shows info mismatch notice
      await alertPage.setInputFiles('#local-seq-files', gsseqPath);
      await alertPage.waitForFunction(() => document.getElementById('local-seq-status').textContent.includes('10 帧'));
      const afterMismatchSelect = await alertPage.evaluate(() => {
        const alertEl = document.getElementById('local-seq-alert');
        return {
          alertVisible: alertEl && !alertEl.hidden,
          alertTone: alertEl?.dataset?.tone,
          alertText: alertEl?.textContent || '',
          reportAlert: xrAssets.report().localSequenceAlert,
        };
      });
      assert.equal(afterMismatchSelect.reportAlert.missing, false);
      assert.equal(afterMismatchSelect.reportAlert.mismatch, true);
      assert.equal(afterMismatchSelect.alertVisible, true);
      assert.equal(afterMismatchSelect.alertTone, 'info');
      assert.ok(afterMismatchSelect.alertText.includes('latin_250_259') && afterMismatchSelect.alertText.includes('Deleted_Test_Seq'));

      // Update saved preset name to match selected file -> alert hides completely
      const afterMatchedPreset = await alertPage.evaluate(() => {
        const preset = JSON.parse(localStorage.getItem('4dgs-xr-vr-scene'));
        preset.motions[0].localSequence.name = 'latin_250_259';
        localStorage.setItem('4dgs-xr-vr-scene', JSON.stringify(preset));
        window.dispatchEvent(new StorageEvent('storage', { key: '4dgs-xr-vr-scene' }));
        const alertEl = document.getElementById('local-seq-alert');
        return {
          alertHidden: Boolean(alertEl?.hidden),
          reportAlert: xrAssets.report().localSequenceAlert,
        };
      });
      assert.equal(afterMatchedPreset.reportAlert.missing, false);
      assert.equal(afterMatchedPreset.reportAlert.mismatch, false);
      assert.equal(afterMatchedPreset.alertHidden, true);

      // Matching the practice preset must not hide a different file required by the room.
      const otherRoom = await alertPage.evaluate(() => {
        const room = JSON.parse(localStorage.getItem('4dgs-xr-vr-scene'));
        room.version = 2;
        room.anchorHandle = 'test-anchor';
        room.motions[0].localSequence.name = 'Room_Seq';
        localStorage.setItem('4dgs-xr-anchored-room', JSON.stringify(room));
        window.dispatchEvent(new StorageEvent('storage', { key: '4dgs-xr-anchored-room' }));
        return xrAssets.report().localSequenceAlert;
      });
      assert.equal(otherRoom.mismatch, true);
      assert.equal(await alertPage.locator('#local-seq-alert').isVisible(), true);
      assert.match(await alertPage.locator('#local-seq-alert-text').innerText(), /Room_Seq/);

      await alertPage.close();
      console.log('PASS [/ar/xr/ missing local-sequence alert + non-blocking enter]');
    }

    assert.deepEqual(errors, []);
    assert.ok(requests.every(u => !u.includes('.ply') && !u.includes('.gsseq')), 'Local sequences must never be requested over network');
    console.log('PASS: test-ply-sequence-ui.cjs');
  } finally {
    folderFixture.cleanup();
    await browser.close();
  }
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});

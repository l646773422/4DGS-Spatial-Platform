'use strict';
/**
 * End-to-end verification:
 *   Signed offline APK (mounted via real JVM LoopbackServer + DirectorRelay)
 *     <--> Real serve.py DirectorHub (HTTP + UDP discovery)
 *     <--> Real PC Director Console (/ar/xr/director/)
 * Tests:
 *   1. Auto-discovery connects offline headset to PC Director Console with "离线包" badge
 *      and bundled-show filtering (bundled shows enabled, unbundled shows disabled).
 *   2. Free choice: default unchecked standby allows manual XR entry & manual control while
 *      PC Director still receives live telemetry and can send cues (selectShow, startShow, exitXr).
 *   3. Switching to pure offline manual mode ("断开导播 · 仅本地手动") hides director UI and
 *      preserves 100% offline manual playback.
 */
const assert = require('node:assert/strict');
const {spawn, execFileSync} = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {chromium} = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const {mockXR} = require('../test-xr-check-ui.cjs');

const ROOT = path.resolve(__dirname, '../../..');
const PY = process.platform === 'win32' ? 'python' : 'python3';

function startProcess(cmd, args, readyRegex) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, {cwd: ROOT, stdio: ['pipe', 'pipe', 'pipe']});
    let out = '', err = '';
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`Timeout waiting for ${cmd} ${args.join(' ')}\nOUT:\n${out}\nERR:\n${err}`));
    }, 30000);
    const check = () => {
      const m = out.match(readyRegex);
      if (m) {
        clearTimeout(timer);
        resolve({child, match: m});
      }
    };
    child.stdout.on('data', d => { out += d.toString('utf8'); check(); });
    child.stderr.on('data', d => { err += d.toString('utf8'); });
    child.on('exit', code => {
      clearTimeout(timer);
      reject(new Error(`Process exited early (${code})\nOUT:\n${out}\nERR:\n${err}`));
    });
  });
}

(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lumina-offline-dir-e2e-'));
  const bundleDir = path.join(tmp, 'bundle');
  let hubProc, mountProc, browser;
  try {
    // 1. Build a real signed 2-show APK (snow-sunrise-16k + snowfield-sunrise).
    execFileSync(PY, [
      '-X', 'utf8', 'tools/offline-pico/package.py',
      '--show', 'snow-sunrise-16k',
      '--show', 'snowfield-sunrise',
      '--default', 'snow-sunrise-16k',
      '--format', 'apk',
      '--application-id', 'org.lumina.offline.directore2e',
      '--output', bundleDir,
    ], {cwd: ROOT, stdio: 'pipe'});
    execFileSync(PY, ['-X', 'utf8', 'tools/offline-pico/package.py', '--verify', bundleDir], {cwd: ROOT, stdio: 'pipe'});

    // 2. Start real serve.py (random port) with DirectorHub + UDP beacon on a random UDP port.
    const hubScript = `
import sys, threading
from http.server import ThreadingHTTPServer
from pathlib import Path
sys.path.insert(0, str(Path.cwd()))
import serve, show_store, director_hub
srv = ThreadingHTTPServer(('127.0.0.1', 0), serve.Handler)
srv.director_hub = director_hub.DirectorHub()
srv.shows = show_store.ShowStore(Path.cwd(), edit_token='test-token')
beacon = director_hub.start_discovery_beacon(srv.server_port, '127.0.0.1', udp_port=0, name='E2E-PC')
print(f'HUB_READY http://127.0.0.1:{srv.server_port} UDP={beacon.udp_port}', flush=True)
try:
    srv.serve_forever()
finally:
    beacon.close()
    srv.server_close()
`;
    const hub = await startProcess(PY, ['-u', '-c', hubScript], /HUB_READY (http:\/\/127\.0\.0\.1:\d+) UDP=(\d+)/);
    hubProc = hub.child;
    const hubUrl = hub.match[1];
    const udpPort = hub.match[2];

    // 3. Mount the REAL signed APK via production JVM LoopbackServer + DirectorRelay (auto-discovery only, no --director!).
    const mountScript = `
import sys, tempfile
from pathlib import Path
sys.path.insert(0, str(Path('tools/tests/offline-pico').resolve()))
from mount import apk_rows, serve
with tempfile.TemporaryDirectory() as td:
    with serve(Path(td), list(apk_rows(Path(sys.argv[1]))), discovery_port=int(sys.argv[2])) as base:
        print(f'OFFLINE_READY {base}', flush=True)
        sys.stdin.readline()
`;
    const mount = await startProcess(PY, ['-u', '-c', mountScript, bundleDir, udpPort], /OFFLINE_READY (http:\/\/127\.0\.0\.1:\d+\/s\/[^\s]+)/);
    mountProc = mount.child;
    const offlineBase = mount.match[1];

    // 4. Launch Chrome with Playwright: Page 1 = PC Director Console, Page 2 = Offline APK Premiere on PICO loopback.
    browser = await chromium.launch({
      executablePath: process.env.CHROME_EXECUTABLE || undefined,
      headless: true,
      args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--autoplay-policy=no-user-gesture-required'],
    });
    const dirCtx = await browser.newContext();
    const dirPage = await dirCtx.newPage();
    const offlineCtx = await browser.newContext();
    const offlinePage = await offlineCtx.newPage();
    await offlinePage.addInitScript(mockXR);

    const errors = [];
    dirPage.on('pageerror', e => errors.push('director: ' + e.message));
    offlinePage.on('pageerror', e => errors.push('offline: ' + e.message));

    await dirPage.goto(`${hubUrl}/ar/xr/director/`, {waitUntil: 'domcontentloaded'});
    await offlinePage.goto(`${offlineBase}/ar/xr/premiere.html?profile=v2&all=1&show=snow-sunrise-16k`, {waitUntil: 'domcontentloaded'});

    // Wait for offline page preflight ready & auto-connected to Director Console!
    await offlinePage.waitForSelector('#enter:enabled', {timeout: 30000});
    await offlinePage.waitForFunction(() => {
      const link = document.getElementById('directorLink');
      const pill = document.getElementById('directorName');
      return link && !link.hidden && pill && pill.dataset.live === 'true';
    }, null, {timeout: 15000});

    // No separate director standby checkbox; first entry reuses the show's own opening.
    assert.equal(await offlinePage.$('#directorStandby'), null, 'No separate director standby checkbox');

    // Director Console sees the offline headset with "离线包" badge, auto-start unchecked by default, and disables unbundled shows!
    assert.equal(await dirPage.isChecked('#auto'), false, 'Hot-switch auto-start must default to unchecked');
    await dirPage.waitForFunction(() => {
      const dev = document.querySelector('#devices .device');
      return dev && /离线包/.test(dev.textContent);
    }, null, {timeout: 15000});
    const showStates = await dirPage.evaluate(() =>
      Array.from(document.querySelectorAll('#shows button')).map(b => ({id: b.dataset.show, disabled: b.disabled, title: b.title}))
    );
    const bundled16k = showStates.find(s => s.id === 'snow-sunrise-16k');
    const bundledSnow = showStates.find(s => s.id === 'snowfield-sunrise');
    const unbundledPrism = showStates.find(s => s.id === 'prism-nova');
    assert.ok(bundled16k && !bundled16k.disabled, 'Bundled snow-sunrise-16k must be enabled');
    assert.ok(bundledSnow && !bundledSnow.disabled, 'Bundled snowfield-sunrise must be enabled');
    assert.ok(unbundledPrism && unbundledPrism.disabled, 'Unbundled prism-nova must be disabled for offline headset');

    // From foyer (device online, zero clicks on device): PC "一键启幕" (openShow) opens the show into 准备阶段 (standby).
    await dirPage.click('button[data-action="openShow"]');
    await offlinePage.waitForFunction(() => premiere.scene?.canPerform && !premiere.scene.switching && !premiere.scene.venueChange && premiere.scene.standby && !premiere.scene.blackStandby && !premiere.scene.director.playing, null, {timeout: 30000});

    // PC Director monitor renders the live opening (no standby overlay), shows "准备阶段", and aligns headset actor!
    await dirPage.waitForFunction(() => document.getElementById('phase').textContent === '准备阶段' && document.getElementById('playLabel').textContent === '开始演出', null, {timeout: 15000});
    await dirPage.waitForFunction(() => {
      const shade = document.getElementById('shade');
      const sig = document.getElementById('signal');
      return shade && shade.hidden && sig && /Direct SDR/.test(sig.textContent);
    }, null, {timeout: 30000});
    const twinCheck = await dirPage.evaluate(async () => {
      const {Monitor} = await import('/ar/xr/director/monitor.js');
      const sampleSeqs = [
        {id: 'latin-solo', sha256: 'aaaa1111'},
        {id: 'menggu-solo', sha256: 'bbbb2222'},
      ];
      return {
        notice: document.getElementById('notice')?.textContent || '',
        bySha: Monitor.prototype.resolveLocalActor({actorSource: {kind: 'local-media', mediaId: 'custom-name', sha256: 'bbbb2222'}}, sampleSeqs),
        byId: Monitor.prototype.resolveLocalActor({actorSource: {kind: 'local-media', mediaId: 'latin-solo', sha256: null}}, sampleSeqs),
      };
    });
    assert.equal(twinCheck.notice, '', 'PC monitor must align headset actor without mismatch notice');
    assert.deepEqual(twinCheck.bySha.localActor, {kind: 'local-media', mediaId: 'menggu-solo'}, 'PC monitor must resolve local-media by sha256');
    assert.deepEqual(twinCheck.byId.localActor, {kind: 'local-media', mediaId: 'latin-solo'}, 'PC monitor must resolve local-media by mediaId');

    // In 准备阶段, clicking "开始演出" starts the show formally!
    await dirPage.click('button[data-action="togglePlay"]');
    try {
      await offlinePage.waitForFunction(() => premiere.scene?.director?.playing && !premiere.scene.standby, null, {timeout: 15000});
    } catch (e) {
      const offState = await offlinePage.evaluate(() => ({
        hasLaunch: !!document.getElementById('directorLaunch'),
        phase: premiere.host?.phase,
        standby: premiere.scene?.standby,
        playing: premiere.scene?.director?.playing,
        canPerform: premiere.scene?.canPerform,
        switching: premiere.scene?.switching,
        venueChange: premiere.scene?.venueChange,
        notice: document.getElementById('noticeText')?.textContent,
        directorLive: document.getElementById('directorName')?.dataset?.live,
      }));
      const dirState = await dirPage.evaluate(() => ({
        toast: document.getElementById('toast')?.textContent,
        phase: document.getElementById('phase')?.textContent,
        playLabel: document.getElementById('playLabel')?.textContent,
        playDisabled: document.getElementById('playBtn')?.disabled,
      }));
      throw new Error(`Line 180 timeout: offline=${JSON.stringify(offState)} dir=${JSON.stringify(dirState)}`, {cause: e});
    }

    // PC Director switches to bundled snowfield-sunrise -> stays in 准备阶段, user can snap/start themselves!
    await dirPage.click('#shows button[data-show="snowfield-sunrise"]');
    await offlinePage.waitForFunction(() =>
      premiere.scene?.blueprint?.id === 'snowfield-sunrise' &&
      !premiere.scene.switching &&
      !premiere.scene.venueChange &&
      premiere.scene.canPerform &&
      premiere.scene.standby &&
      !premiere.scene.blackStandby,
    null, {timeout: 30000});
    // User starts the switched show themselves via snap!
    await offlinePage.evaluate(() => premiere.scene.command({action: 'snap'}));
    await offlinePage.waitForFunction(() => premiere.scene?.director?.playing && !premiere.scene.standby, null, {timeout: 15000});

    // PC Director exits XR cleanly back to foyer.
    dirPage.once('dialog', d => d.accept());
    await dirPage.click('button[data-action="exitXr"]');
    await offlinePage.waitForSelector('#enter:enabled', {timeout: 20000});

    // From foyer (device online): PC "开始演出" starts immediately without needing 准备阶段 first!
    await dirPage.waitForFunction(() => document.getElementById('phase').textContent === '大厅', null, {timeout: 15000});
    await dirPage.click('button[data-action="togglePlay"]');
    await offlinePage.waitForFunction(() => premiere.scene?.canPerform && !premiere.scene.standby && premiere.scene.director.playing, null, {timeout: 30000});

    // Exit back to foyer to test pure offline manual switch.
    dirPage.once('dialog', d => d.accept());
    await dirPage.click('button[data-action="exitXr"]');
    await offlinePage.waitForSelector('#enter:enabled', {timeout: 20000});

    // User switches to pure offline manual mode via top-right "管理" drawer.
    await offlinePage.click('#offlineMenu');
    await offlinePage.waitForSelector('#offlineDrawer .od-director:not([hidden])', {timeout: 5000});
    await offlinePage.click('#offlineDrawer button:has-text("断开导播")');
    await offlinePage.waitForFunction(() => document.getElementById('directorLink').hidden === true, null, {timeout: 5000});
    await offlinePage.click('#offlineMenu'); // close drawer

    // Manual offline playback still works cleanly after disconnecting director!
    await offlinePage.click('#enter');
    await offlinePage.waitForFunction(() => premiere.scene?.canPerform && !premiere.scene.blackStandby, null, {timeout: 30000});
    await offlinePage.evaluate(() => premiere.host.stop('user-exit'));
    await offlinePage.waitForSelector('#enter:enabled', {timeout: 15000});

    assert.deepEqual(errors, [], 'Unexpected browser errors: ' + errors.join('; '));
    console.log('PASS: test-offline-director-e2e.cjs (signed APK + UDP auto-discovery + loopback relay + PC director control + pure offline manual switch)');
  } finally {
    if (browser) await browser.close().catch(() => {});
    if (mountProc) { try { mountProc.stdin.write('\n'); } catch {} mountProc.kill(); }
    if (hubProc) hubProc.kill();
    fs.rmSync(tmp, {recursive: true, force: true});
  }
})().catch(err => {
  console.error(err);
  process.exit(1);
});

'use strict';
// Unattended real-device PICO Space Pro (Adreno 840) per-object / per-effect stage profiler.
// Drives real WebGL2 4x MSAA (2203x2040 per eye, stereo 2 eyes = 4406x2040) + MSAA resolve on PicoBrowser via ADB+CDP,
// performing interleaved leave-one-out ablation (Full ON vs Object OFF) on every visible mesh/group
// plus opt-in B1 experiment flags, and logging thermal/GPU memory telemetry from ADB.

const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const args = process.argv.slice(2);
const argVal = (flag, def) => {
  const i = args.indexOf(flag);
  return i >= 0 && args[i + 1] ? args[i + 1] : def;
};
const STAGE_ID = argVal('--stage', 'steppe-horizon');
const QUERY = argVal('--query', 'stageOpt=0&ritual=0');
const EYE_W = Number(argVal('--w', '2203'));
const EYE_H = Number(argVal('--h', '2040'));
const PAIRS = Number(argVal('--pairs', '3'));
const FRAMES = Number(argVal('--frames', '6'));
const CDP_PORT = Number(argVal('--port', '9229'));
const ORIGIN = argVal('--origin', 'https://192.168.0.100:8443');
const OUT_FILE = argVal('--out', '');
const DESKTOP = args.includes('--desktop');
const ADB = path.join(process.env.ANDROID_HOME || 'C:\\Users\\123\\AppData\\Local\\Android\\Sdk', 'platform-tools', 'adb.exe');

function adb(cmdArgs) {
  return execFileSync(ADB, cmdArgs, { encoding: 'utf8', timeout: 15000 }).trim();
}

function getDeviceSerial() {
  const lines = adb(['devices']).split(/\r?\n/).slice(1).map((l) => l.trim()).filter(Boolean);
  const dev = lines.find((l) => /\tdevice$/.test(l));
  if (!dev) throw new Error('No ADB device connected');
  return dev.split('\t')[0];
}

function readDeviceTelemetry(serial) {
  const wake = adb(['-s', serial, 'shell', "dumpsys power | grep -E 'mWakefulness=|mProximityPositive='"]);
  const therm = adb(['-s', serial, 'shell', "dumpsys thermalservice | grep -E 'Thermal Status:|mName=GPU0|mName=GPU1|mName=battery'"]);
  const gpuMem = adb(['-s', serial, 'shell', "dumpsys gpu | grep -E 'Global total:'"]);
  return { wake: wake.replace(/\s+/g, ' '), thermal: therm.replace(/\s+/g, ' '), gpuMem: gpuMem.trim() };
}

function setupCdpForward(serial) {
  const unix = adb(['-s', serial, 'shell', "cat /proc/net/unix | grep -oE '@weblayer_devtools_remote_[0-9]+' | head -n 1"]);
  if (!unix) throw new Error('No PicoBrowser DevTools socket found (is PicoBrowser running?)');
  const sock = unix.replace(/^@/, '');
  adb(['-s', serial, 'forward', `tcp:${CDP_PORT}`, `localabstract:${sock}`]);
  return sock;
}

async function httpJson(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`GET ${url} -> ${res.status}`);
  return res.json();
}

class CDP {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.id = 0;
    this.pending = new Map();
    this.listeners = new Map();
    this.ready = new Promise((res, rej) => {
      this.ws.addEventListener('open', res, { once: true });
      this.ws.addEventListener('error', rej, { once: true });
    });
    this.ws.addEventListener('message', (ev) => {
      const m = JSON.parse(ev.data);
      if (m.id) {
        const p = this.pending.get(m.id);
        if (p) {
          this.pending.delete(m.id);
          m.error ? p.reject(new Error(`${m.error.code}: ${m.error.message}`)) : p.resolve(m.result);
        }
      } else if (m.method) {
        for (const fn of this.listeners.get(m.method) || []) fn(m.params);
      }
    });
  }
  on(method, fn) {
    if (!this.listeners.has(method)) this.listeners.set(method, []);
    this.listeners.get(method).push(fn);
  }
  send(method, params = {}, timeoutMs = 15000) {
    const id = ++this.id;
    return new Promise((res, rej) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        rej(new Error(`CDP timeout (${timeoutMs}ms) on ${method} — PICO 可能已休眠冻结渲染进程，请唤醒头显或开启「充电时保持常亮」`));
      }, timeoutMs);
      this.pending.set(id, {
        resolve: (v) => { clearTimeout(timer); res(v); },
        reject: (e) => { clearTimeout(timer); rej(e); },
      });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async eval(expression, timeoutMs = 180000) {
    const r = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, timeoutMs);
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    return r.result?.value;
  }
  close() { try { this.ws.close(); } catch {} }
}

async function waitForLoad(cdp, url) {
  const p = new Promise((res) => { cdp.on('Page.loadEventFired', res); });
  await cdp.send('Page.navigate', { url });
  await Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error(`Timeout: ${url}`)), 25000))]);
  await new Promise((r) => setTimeout(r, 400));
}

function buildEvalScript() {
  return `(async () => {
      // Bypass hidden-tab setTimeout throttling while PICO is asleep on desk
      const _st = window.setTimeout.bind(window), _ct = window.clearTimeout.bind(window);
      let _tid = 1; const _can = new Set();
      window.setTimeout = (fn, ms = 0, ...a) => {
        if (ms > 200) return _st(fn, ms, ...a);
        const id = ++_tid; const ch = new MessageChannel();
        ch.port1.onmessage = () => { ch.port1.close(); ch.port2.close(); if (!_can.has(id) && typeof fn === 'function') fn(...a); };
        ch.port2.postMessage(null);
        return id;
      };
      window.clearTimeout = (id) => { _can.add(id); _ct(id); };

      const T = await import('/ar/vendor/three/build/three.module.min.js');
      const { ThreeStageHost } = await import('/ar/xr/objects/stage/three-stage-host.js');

      const W = ${EYE_W}, H = ${EYE_H};
      const canvas = document.createElement('canvas');
      canvas.width = W; canvas.height = H;
      const gl = canvas.getContext('webgl2', { antialias: false, alpha: true, depth: true, powerPreference: 'high-performance' });
      const dbg = gl.getExtension('WEBGL_debug_renderer_info');
      const rendererName = dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
      const tq = gl.getExtension('EXT_disjoint_timer_query_webgl2');

      const samples = Math.min(4, gl.getParameter(gl.MAX_SAMPLES));
      const fb = gl.createFramebuffer(), crb = gl.createRenderbuffer(), drb = gl.createRenderbuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
      gl.bindRenderbuffer(gl.RENDERBUFFER, crb);
      gl.renderbufferStorageMultisample(gl.RENDERBUFFER, samples, gl.RGBA8, W, H);
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, crb);
      gl.bindRenderbuffer(gl.RENDERBUFFER, drb);
      gl.renderbufferStorageMultisample(gl.RENDERBUFFER, samples, gl.DEPTH_COMPONENT24, W, H);
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, drb);

      const rfb = gl.createFramebuffer(), rrb = gl.createRenderbuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, rfb);
      gl.bindRenderbuffer(gl.RENDERBUFFER, rrb);
      gl.renderbufferStorage(gl.RENDERBUFFER, gl.RGBA8, W, H);
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, rrb);
      gl.bindFramebuffer(gl.FRAMEBUFFER, fb);

      const host = new ThreeStageHost(gl, { production: true });
      await host.load(${JSON.stringify(STAGE_ID)}, new AbortController().signal, { profile: 'premiere-v2' });

      const makeCam = (eyeX) => {
        const cam = new T.PerspectiveCamera(78, W / H, 0.06, 220);
        cam.position.set(eyeX, 1.55, 4.2);
        cam.lookAt(0, 1.25, 0);
        cam.updateMatrixWorld();
        return {
          eye: eyeX < 0 ? 'left' : 'right',
          viewport: { x: 0, y: 0, width: W, height: H },
          matrix: cam.matrixWorld.elements,
          viewMatrix: cam.matrixWorldInverse.elements,
          projection: cam.projectionMatrix.elements,
        };
      };
      const views = [makeCam(-0.032), makeCam(0.032)];
      const scene = {
        stageRoot: { center: [0, 0, 0], yaw: 0, matrix: new T.Matrix4().elements },
        intro: { reducedMotion: false },
        motions: [],
        stageState: {
          id: ${JSON.stringify(STAGE_ID)},
          light: 1, reveal: 1, pulse: 0, age: 13.5, solarAge: 7.5,
          effects: { bloom: false, beams: true, fog: true, particles: true, reflection: true, rings: true },
        },
        clock: { time: 13.5, stageTime: 13.5, bass: 0.2, mid: 0.2, high: 0.2, pulse: 0.1, onset: 0, hold: 0 },
      };

      const px = new Uint8Array(4);
      let frameId = 0;
      const drawStereo = (doA = true, doC = true, hiddenObjs = null) => {
        host.update({ frameId: frameId++, time: 13500 + frameId * 14, framebufferWidth: W, framebufferHeight: H }, scene, 'opaque');
        const list = Array.isArray(hiddenObjs) ? hiddenObjs : (hiddenObjs ? [hiddenObjs] : []);
        const prev = list.map((o) => [o, o.visible]);
        for (const o of list) o.visible = false;
        for (const v of views) {
          gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
          gl.viewport(0, 0, W, H);
          gl.clearColor(0, 0, 0, 1);
          gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
          if (doA) host.draw('A', v, fb);
          if (doC) host.draw('C', v, fb);
          gl.bindFramebuffer(gl.READ_FRAMEBUFFER, fb);
          gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, rfb);
          gl.blitFramebuffer(0, 0, W, H, 0, 0, W, H, gl.COLOR_BUFFER_BIT, gl.NEAREST);
          gl.bindFramebuffer(gl.READ_FRAMEBUFFER, rfb);
          gl.readPixels(W >> 1, H >> 1, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
        }
        for (const [o, pv] of prev) o.visible = pv;
      };

      while (!host.warmed && frameId < 12) {
        drawStereo(true, true);
        await new Promise((r) => setTimeout(r, 0));
      }
      for (let i = 0; i < 6; i++) drawStereo(true, true);

      const items = [];
      const triCount = (o) => {
        const g = o.geometry;
        if (!g) return 0;
        const base = g.index ? g.index.count / 3 : (g.attributes.position?.count || 0) / 3;
        const inst = o.isInstancedMesh ? o.count : (g.isInstancedBufferGeometry ? (g.instanceCount || 1) : 1);
        return Math.round(base * inst);
      };
      for (const [pass, root] of [['A', host.box.A], ['C', host.box.C]]) {
        root.traverse((o) => {
          if (!(o.isMesh || o.isPoints || o.isLine)) return;
          if (!o.visible) return;
          let cur = o.parent;
          while (cur) { if (!cur.visible) return; cur = cur.parent; }
          const mat = Array.isArray(o.material) ? o.material[0] : o.material;
          items.push({
            pass,
            obj: o,
            name: o.name || mat?.name || o.parent?.name || 'unnamed',
            matName: mat?.name || mat?.type || '',
            tris: triCount(o),
            doubleSided: mat?.side === 2,
            transparent: !!mat?.transparent,
          });
        });
      }
      console.log('[profiler] found ' + items.length + ' visible renderables');

      const median = (a) => {
        const s = [...a].sort((x, y) => x - y);
        return (s[Math.floor(s.length / 2)] + s[Math.floor((s.length - 1) / 2)]) / 2;
      };
      const measure = (fn, n = ${FRAMES}) => {
        fn();
        gl.finish();
        const arr = [];
        for (let i = 0; i < n; i++) {
          const q = tq ? gl.createQuery() : null;
          const t0 = performance.now();
          if (q) gl.beginQuery(tq.TIME_ELAPSED_EXT, q);
          fn();
          if (q) gl.endQuery(tq.TIME_ELAPSED_EXT);
          gl.finish();
          const wall = performance.now() - t0;
          if (q) {
            const disjoint = gl.getParameter(tq.GPU_DISJOINT_EXT);
            const ns = gl.getQueryParameter(q, gl.QUERY_RESULT);
            gl.deleteQuery(q);
            arr.push(!disjoint && ns > 0 ? ns / 1e6 : wall);
          } else {
            arr.push(wall);
          }
        }
        return median(arr);
      };

      const clearMs = measure(() => drawStereo(false, false));
      const fullMs = measure(() => drawStereo(true, true));
      const diag = host.diagnostics();
      const passAMs = measure(() => drawStereo(true, false));
      const passCMs = measure(() => drawStereo(false, true));

      const rows = [];
      for (let idx = 0; idx < items.length; idx++) {
        const it = items[idx];
        const diffs = [], onTimes = [], offTimes = [];
        for (let p = 0; p < ${PAIRS}; p++) {
          const onFirst = p % 2 === 0;
          if (onFirst) {
            const tOn = measure(() => drawStereo(true, true, null));
            const tOff = measure(() => drawStereo(true, true, it.obj));
            onTimes.push(tOn); offTimes.push(tOff); diffs.push(tOn - tOff);
          } else {
            const tOff = measure(() => drawStereo(true, true, it.obj));
            const tOn = measure(() => drawStereo(true, true, null));
            onTimes.push(tOn); offTimes.push(tOff); diffs.push(tOn - tOff);
          }
        }
        const deltaMs = Number(median(diffs).toFixed(3));
        console.log('[profiler] (' + (idx + 1) + '/' + items.length + ') [' + it.pass + '] ' + it.name + ' tris=' + it.tris + ' delta=' + deltaMs + 'ms');
        rows.push({
          pass: it.pass, name: it.name, mat: it.matName, tris: it.tris,
          doubleSided: it.doubleSided, transparent: it.transparent,
          onMs: Number(median(onTimes).toFixed(3)),
          offMs: Number(median(offTimes).toFixed(3)),
          deltaMs,
        });
      }

      rows.sort((a, b) => b.deltaMs - a.deltaMs);

      // Measure raw isolated cost of each visible object (only that object drawn, no Early-Z fill-in from sky/horizon)
      const soloRows = [];
      for (let idx = 0; idx < items.length; idx++) {
        const it = items[idx];
        const others = items.filter((x) => x !== it).map((x) => x.obj);
        const soloMs = measure(() => drawStereo(it.pass === 'A', it.pass === 'C', others));
        const netSolo = Number((soloMs - clearMs).toFixed(3));
        soloRows.push({ pass: it.pass, name: it.name, tris: it.tris, soloMs: Number(soloMs.toFixed(3)), netSoloMs: netSolo });
      }
      soloRows.sort((a, b) => b.netSoloMs - a.netSoloMs);

      const glErr = gl.getError();
      host.dispose();
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.deleteFramebuffer(fb); gl.deleteFramebuffer(rfb);
      gl.deleteRenderbuffer(crb); gl.deleteRenderbuffer(drb); gl.deleteRenderbuffer(rrb);

      return {
        stageId: ${JSON.stringify(STAGE_ID)},
        query: ${JSON.stringify(QUERY)},
        renderer: rendererName,
        timerQuery: !!tq,
        resolution: W + 'x' + H + ' x2 (MSAA ' + samples + 'x)',
        vis: document.visibilityState,
        callsPerEye: diag.calls,
        trianglesPerEye: diag.triangles,
        ledger: diag.ledger,
        summary: {
          clearResolveMs: Number(clearMs.toFixed(3)),
          passAOnlyMs: Number(passAMs.toFixed(3)),
          passCOnlyMs: Number(passCMs.toFixed(3)),
          fullMs: Number(fullMs.toFixed(3)),
          netStageMs: Number((fullMs - clearMs).toFixed(3)),
        },
        rows,
        soloRows,
        glErr,
      };
    })()`;
}

function printReport(report, before, after) {
  console.log('\n=== STAGE PROFILE SUMMARY ===');
  console.log(`${report.stageId} (${report.query}) | ${report.renderer} | ${report.resolution} | timerQuery=${report.timerQuery} | vis=${report.vis}`);
  console.log(`Calls/eye: ${report.callsPerEye} | Tris/eye: ${report.trianglesPerEye} | glErr=${report.glErr}`);
  console.log(`Full=${report.summary.fullMs} ms | Clear+Resolve=${report.summary.clearResolveMs} ms | NetStage=${report.summary.netStageMs} ms | PassA=${report.summary.passAOnlyMs} ms | PassC=${report.summary.passCOnlyMs} ms`);
  if (after) console.log(`After: ${after.wake} | ${after.thermal}`);
  console.log('\nPass | Object Name                      | Material                 |    Tris | 2S | Tr |  ON ms | OFF ms |  Δms (cost)');
  console.log('-----+----------------------------------+--------------------------+---------+----+----+--------+--------+-----------');
  for (const r of report.rows) {
    console.log(
      `  ${r.pass}  | ${r.name.slice(0, 32).padEnd(32)} | ${r.mat.slice(0, 24).padEnd(24)} | ${String(r.tris).padStart(7)} | ${r.doubleSided ? 'Y ' : '  '} | ${r.transparent ? 'Y ' : '  '} | ${r.onMs.toFixed(2).padStart(6)} | ${r.offMs.toFixed(2).padStart(6)} | ${(r.deltaMs >= 0 ? '+' : '') + r.deltaMs.toFixed(3).padStart(6)} ms`
    );
  }
  if (report.soloRows?.length) {
    console.log('\n--- SOLO (ISOLATED RAW GPU COST = solo - clearResolve) ---');
    for (const r of report.soloRows.slice(0, 10)) {
      console.log(`  ${r.pass}  | ${r.name.slice(0, 32).padEnd(32)} | tris=${String(r.tris).padStart(7)} | solo=${r.soloMs.toFixed(2).padStart(6)} ms | net=${r.netSoloMs.toFixed(2).padStart(6)} ms`);
    }
  }
  if (OUT_FILE) {
    fs.mkdirSync(path.dirname(OUT_FILE), { recursive: true });
    fs.writeFileSync(OUT_FILE, JSON.stringify({ before, after, ...report }, null, 2));
    console.log('\nSaved JSON:', OUT_FILE);
  }
}

(async () => {
  if (DESKTOP) {
    const pwPath = process.env.PLAYWRIGHT_MODULE || path.join(__dirname, '..', '..', 'dist', 'object-deps', 'playwright', 'package');
    const { chromium } = require(pwPath);
    const browser = await chromium.launch({
      executablePath: process.env.CHROME_EXECUTABLE || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
      headless: true,
      args: ['--use-gl=angle', '--use-angle=vulkan', '--enable-unsafe-swiftshader'],
    });
    try {
      const page = await browser.newPage();
      page.on('console', (msg) => { if (msg.text().startsWith('[profiler]')) console.log(msg.text()); });
      const base = argVal('--origin', 'http://127.0.0.1:8765');
      await page.goto(`${base}/ar/content/catalog.json?${QUERY}`, { waitUntil: 'load' });
      const report = await page.evaluate(buildEvalScript());
      printReport(report, null, null);
    } finally {
      await browser.close();
    }
    return;
  }

  const serial = getDeviceSerial();
  const before = readDeviceTelemetry(serial);
  if (/mWakefulness=Asleep/.test(before.wake)) {
    try {
      adb(['-s', serial, 'shell', 'input keyevent KEYCODE_WAKEUP']);
      await new Promise((r) => setTimeout(r, 800));
    } catch {}
  }
  let sock = '';
  try { sock = setupCdpForward(serial); } catch {}
  console.log(`Device: ${serial}${sock ? ` (${sock})` : ''}`);
  console.log(`Before: ${before.wake} | ${before.thermal}`);

  let cdp = null;
  try {
    const startUrl = `${ORIGIN}/ar/content/catalog.json?${QUERY}`;
    // Bring PicoBrowser to foreground on our target URL so its renderer is unfrozen and active
    try {
      adb(['-s', serial, 'shell', `am start -a android.intent.action.VIEW -d '${startUrl}' com.picoxr.browser`]);
      await new Promise((r) => setTimeout(r, 2500));
    } catch {}
    // Discover or re-discover devtools socket after PicoBrowser is active
    const sock2 = setupCdpForward(serial);
    if (sock2 !== sock) console.log(`Forwarded socket: ${sock2}`);
    const list = await httpJson(`http://127.0.0.1:${CDP_PORT}/json/list`);
    const target = list.find((t) => t.type === 'page' && t.url.includes('catalog.json')) ||
      list.find((t) => t.type === 'page' && (t.url.includes(':8443') || t.url.includes(':8765'))) ||
      list.find((t) => t.type === 'page');
    if (!target) throw new Error('No PicoBrowser page target found');
    console.log(`Target tab: ${target.id} (${target.url})`);
    cdp = new CDP(target.webSocketDebuggerUrl);
    await cdp.ready;
    await cdp.send('Page.enable', {}, 10000);
    await cdp.send('Runtime.enable', {}, 10000);
    cdp.on('Runtime.consoleAPICalled', (p) => {
      const txt = (p.args || []).map((a) => a.value ?? a.description ?? '').join(' ');
      if (txt.startsWith('[profiler]')) console.log(txt);
    });

    if (!target.url.includes(`catalog.json?${QUERY}`)) {
      await waitForLoad(cdp, startUrl);
    }
    const report = await cdp.eval(buildEvalScript(), 240000);
    const after = readDeviceTelemetry(serial);
    printReport(report, before, after);
  } finally {
    if (cdp) {
      try { await waitForLoad(cdp, `${ORIGIN}/ar/xr/lab.html`); } catch {}
      cdp.close();
    }
    try { adb(['-s', serial, 'forward', '--remove', `tcp:${CDP_PORT}`]); } catch {}
  }
})().catch((e) => { console.error('FATAL:', e); process.exit(1); });

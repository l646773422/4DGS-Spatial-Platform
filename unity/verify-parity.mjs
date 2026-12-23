import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const require = createRequire(import.meta.url);
const worker = require(path.join(repoRoot, 'ar/ply-sequence-worker.js'));
const { presentationLine } = await import('../ar/xr/show-timing.js');
const { compileCurves, curveValue } = await import('../ar/xr/show-motion.js');
const { resolveAnchor } = await import('../ar/xr/show-blueprint.js');
const { sampleCue } = await import('../ar/xr/premiere/transport.js');

const dotnetExe = fs.existsSync(path.join(process.env.LOCALAPPDATA || '', 'Microsoft/dotnet/dotnet.exe'))
  ? path.join(process.env.LOCALAPPDATA, 'Microsoft/dotnet/dotnet.exe')
  : 'dotnet';

const csproj = path.join(__dirname, 'LuminaPlayer.Tests/LuminaPlayer.Tests.csproj');

// Build once so repeated dumps are fast
execFileSync(dotnetExe, ['build', csproj, '-nologo', '-v', 'q'], { stdio: 'inherit' });
const testExe = path.join(__dirname, 'LuminaPlayer.Tests/bin/Debug/net8.0/LuminaPlayer.Tests.exe');

function runCs(args) {
  const out = execFileSync(testExe, args, { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
  return JSON.parse(out.trim().split(/\r?\n/).pop());
}

function assertClose(a, b, tol, label) {
  if (!Number.isFinite(a) || !Number.isFinite(b) || Math.abs(a - b) > tol) {
    throw new Error(`${label}: JS=${a} vs C#=${b} (tol=${tol})`);
  }
}

function readGsseqFrame0(filePath) {
  const fd = fs.openSync(filePath, 'r');
  try {
    const pre = Buffer.alloc(8);
    fs.readSync(fd, pre, 0, 8, 0);
    const headerLen = pre.readUInt32LE(4);
    const hdrBuf = Buffer.alloc(headerLen);
    fs.readSync(fd, hdrBuf, 0, headerLen, 8);
    const hdr = JSON.parse(hdrBuf.toString('utf8'));
    const f0 = hdr.frames[0];
    const payload = Buffer.alloc(f0.byteLength);
    fs.readSync(fd, payload, 0, f0.byteLength, f0.offset);
    const ab = payload.buffer.slice(payload.byteOffset, payload.byteOffset + payload.byteLength);
    return { codec: hdr.codec, ab };
  } finally {
    fs.closeSync(fd);
  }
}

function compareFrame(label, filePath) {
  const cs = runCs(['--dump-frame', filePath, '0']);
  let jsRes;
  if (filePath.endsWith('.ply')) {
    const buf = fs.readFileSync(filePath);
    const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
    jsRes = worker.parsePlyFrame(ab, [0, 0, 1], false, true, false);
    assertClose(jsRes.count, cs.count, 0, `${label} count`);
    assertClose(jsRes.visibleCount, cs.visibleCount, 0, `${label} visibleCount`);
    assertClose(jsRes.shCoeffs, cs.shCoeffs, 0, `${label} shCoeffs`);
    for (const s of cs.samples) {
      const i = s.i;
      assertClose(jsRes.posOpa[i * 4], s.pos[0], 1e-4, `${label}[${i}].x`);
      assertClose(jsRes.posOpa[i * 4 + 1], s.pos[1], 1e-4, `${label}[${i}].y`);
      assertClose(jsRes.posOpa[i * 4 + 2], s.pos[2], 1e-4, `${label}[${i}].z`);
      assertClose(jsRes.posOpa[i * 4 + 3], s.alpha, 1e-4, `${label}[${i}].alpha`);
      assertClose(jsRes.scaleSigma[i * 4], s.scale[0], 1e-4, `${label}[${i}].sx`);
      assertClose(jsRes.colorCenter[i * 4], s.col[0], 1e-4, `${label}[${i}].r`);
    }
  } else {
    const { codec, ab } = readGsseqFrame0(filePath);
    if (codec === 'sog-quantized') {
      jsRes = worker.parseSogQuantizedFrame(ab, [0, 0, 1], false, false, false);
      assertClose(jsRes.count, cs.count, 0, `${label} count`);
      assertClose(jsRes.visibleCount, cs.visibleCount, 0, `${label} visibleCount`);
      assertClose(jsRes.shCoeffs, cs.shCoeffs, 0, `${label} shCoeffs`);
      // Verify visible positions & alpha via LUT
      for (const s of cs.samples) {
        const i = s.i;
        const p4 = i * 4;
        const alphaJs = jsRes.lut[jsRes.sh0[p4 + 3] * 4 + 3];
        const rJs = jsRes.lut[jsRes.sh0[p4] * 4 + 1];
        const sxJs = jsRes.lut[jsRes.scale[p4] * 4];
        assertClose(alphaJs, s.alpha, 1e-4, `${label}[${i}].alpha`);
        assertClose(rJs, s.col[0], 1e-4, `${label}[${i}].r`);
        assertClose(sxJs, s.scale[0], 1e-4, `${label}[${i}].sx`);
      }
    } else if (codec === 'chunk-4dv') {
      jsRes = worker.parseChunk4dvFrame(ab, [0, 0, 1], false, false);
      assertClose(jsRes.count, cs.count, 0, `${label} count`);
      assertClose(jsRes.visibleCount, cs.visibleCount, 0, `${label} visibleCount`);
      assertClose(jsRes.shCoeffs, cs.shCoeffs, 0, `${label} shCoeffs`);
      for (const s of cs.samples) {
        const i = s.i;
        const c = (i >>> 8) * 20;
        const p4 = i * 4;
        const pkPos = jsRes.packed[p4];
        const xJs = jsRes.chunks[c] + (jsRes.chunks[c + 3] - jsRes.chunks[c]) * ((pkPos >>> 21) / 2047);
        const yJs = jsRes.chunks[c + 1] + (jsRes.chunks[c + 4] - jsRes.chunks[c + 1]) * (((pkPos >>> 11) & 1023) / 1023);
        const zJs = jsRes.chunks[c + 2] + (jsRes.chunks[c + 5] - jsRes.chunks[c + 2]) * ((pkPos & 2047) / 2047);
        const aJs = (jsRes.packed[p4 + 3] & 255) / 255;
        assertClose(xJs, s.pos[0], 1e-4, `${label}[${i}].x`);
        assertClose(yJs, s.pos[1], 1e-4, `${label}[${i}].y`);
        assertClose(zJs, s.pos[2], 1e-4, `${label}[${i}].z`);
        assertClose(aJs, s.alpha, 1e-4, `${label}[${i}].alpha`);
      }
    }
  }
  console.log(`  [PARITY PASS] ${label} | codec=${cs.codec} | count=${cs.count} | visible=${cs.visibleCount} | shCoeffs=${cs.shCoeffs}`);
}

function compareShow(label, filePath) {
  const show = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  const line = presentationLine(show);
  const curves = compileCurves(show, v => resolveAnchor(v, show.timeline) + line.mainOffsetSec);
  const cs = runCs(['--dump-show', filePath]);
  assertClose(line.duration, cs.duration, 1e-4, `${label} duration`);
  assertClose(line.introDuration, cs.introDuration, 1e-4, `${label} introDuration`);
  assertClose(line.mainOffsetSec, cs.mainOffsetSec, 1e-4, `${label} mainOffsetSec`);
  assertClose(line.awakenAtSec, cs.awakenAtSec, 1e-4, `${label} awakenAtSec`);
  for (const row of cs.cues) {
    const jsCue = sampleCue(line, row.t);
    assertClose(jsCue.actorClipTime, row.clip, 1e-4, `${label} clip@${row.t}`);
    assertClose(jsCue.act, row.act, 0, `${label} act@${row.t}`);
    if (jsCue.hold !== row.hold) throw new Error(`${label} hold@${row.t}: JS=${jsCue.hold} C#=${row.hold}`);
    assertClose(curveValue(curves.lightIntensity, row.t), row.light, 1e-4, `${label} light@${row.t}`);
    assertClose(curveValue(curves.particleDensity, row.t), row.density, 1e-4, `${label} density@${row.t}`);
  }
  console.log(`  [PARITY PASS] ShowBlueprint ${label} | duration=${cs.duration}s | intro=${cs.introDuration}s | ${cs.cues.length} checkpoints`);
}

console.log('Cross-Language JS <-> C# Parity Verification');
compareFrame('display-table.ply', path.join(repoRoot, 'ar/content/objects/display-table.ply'));

// Optional real large local-media sequences & local-shows (from repo or LUMINA_LOCAL_DATA_ROOT env var)
const dataRoot = process.env.LUMINA_LOCAL_DATA_ROOT || repoRoot;
const realSeqs = [
  ['latin-solo (real GSSEQ v2 SOG2)', path.join(dataRoot, 'local-media/sequences/latin-solo/actor.gsseq')],
  ['menggu-solo (real GSSEQ v4 4DV1)', path.join(dataRoot, 'local-media/sequences/menggu-solo/actor.gsseq')],
  ['stress-sh3 (real GSSEQ v4 4DV1 SH3)', path.join(dataRoot, 'local-media/sequences/stress-sh3/actor.gsseq')],
];
for (const [label, p] of realSeqs) {
  if (fs.existsSync(p)) compareFrame(label, p);
}

const realShows = [
  ['opening-antigravity', path.join(dataRoot, 'local-shows/items/opening-antigravity.json')],
  ['latin-neon-arena', path.join(dataRoot, 'local-shows/items/latin-neon-arena.json')],
];
for (const [label, p] of realShows) {
  if (fs.existsSync(p)) compareShow(label, p);
}

console.log('ALL JS <-> C# PARITY CHECKS PASSED.');

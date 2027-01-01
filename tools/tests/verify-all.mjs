#!/usr/bin/env node
/**
 * Repository-wide tiered regression gate (`verify-all.mjs`).
 *
 * Tiers:
 *   --tier fast    : No browser / no GPU hardware required (Python + Node core + Unity C# + JS<->C# parity)
 *   --tier browser : fast + key real-Chrome WebGL2 / WebGPU E2E suites (graceful SKIP if Playwright missing)
 *   --tier full    : browser + Unity HLSL shader verification + Windows PC offline E2E
 *
 * Options:
 *   --tier <fast|browser|full>  Tier to run (default: fast)
 *   --json <path>               Write structured JSON report to <path>
 *   --fail-fast                 Abort remaining checks immediately after the first FAIL
 *   --help, -h                  Show usage
 */

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '../..');
const { tryLoadPlaywright } = require('./resolve-playwright.cjs');

const VALID_TIERS = new Set(['fast', 'browser', 'full']);

function printUsage() {
  console.log([
    'Usage: node tools/tests/verify-all.mjs [options]',
    '',
    'Options:',
    '  --tier <fast|browser|full>  Regression tier to run (default: fast)',
    '  --json <path>               Write structured JSON summary to file',
    '  --fail-fast                 Stop immediately after the first FAIL',
    '  --help, -h                  Show this help text',
  ].join('\n'));
}

function parseArgs(argv) {
  let tier = 'fast';
  let jsonPath = null;
  let failFast = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      printUsage();
      process.exit(0);
    } else if (arg === '--fail-fast') {
      failFast = true;
    } else if (arg === '--tier') {
      const val = argv[++i];
      if (!val || !VALID_TIERS.has(val)) {
        throw new Error(`Invalid --tier value "${val || ''}". Expected one of: fast, browser, full`);
      }
      tier = val;
    } else if (arg.startsWith('--tier=')) {
      const val = arg.slice('--tier='.length);
      if (!VALID_TIERS.has(val)) {
        throw new Error(`Invalid --tier value "${val}". Expected one of: fast, browser, full`);
      }
      tier = val;
    } else if (arg === '--json') {
      const val = argv[++i];
      if (!val) throw new Error('Missing file path after --json');
      jsonPath = val;
    } else if (arg.startsWith('--json=')) {
      const val = arg.slice('--json='.length);
      if (!val) throw new Error('Missing file path after --json=');
      jsonPath = val;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  return { tier, jsonPath, failFast };
}

function resolvePythonBin() {
  if (process.env.PYTHON && process.env.PYTHON.trim()) return process.env.PYTHON.trim();
  return process.platform === 'win32' ? 'python' : 'python3';
}

function resolveDotnetBin() {
  if (process.env.DOTNET_EXE && fs.existsSync(process.env.DOTNET_EXE)) {
    return process.env.DOTNET_EXE;
  }
  if (process.platform === 'win32') {
    const userDotnet = path.join(process.env.LOCALAPPDATA || '', 'Microsoft', 'dotnet', 'dotnet.exe');
    if (fs.existsSync(userDotnet)) return userDotnet;
    const progDotnet = path.join(process.env.ProgramFiles || 'C:\\Program Files', 'dotnet', 'dotnet.exe');
    if (fs.existsSync(progDotnet)) return progDotnet;
  }
  return 'dotnet';
}

function resolvePowershellBin() {
  if (process.platform !== 'win32') return null;
  return 'powershell.exe';
}

function buildSuitePlan(tier) {
  const pythonBin = resolvePythonBin();
  const nodeBin = process.execPath;
  const dotnetBin = resolveDotnetBin();
  const psBin = resolvePowershellBin();

  const fastSuites = [
    // Python COS / Serve / Package suites
    { name: 'test-cos-assets.py', category: 'python', tier: 'fast', cmd: pythonBin, args: ['tools/tests/test-cos-assets.py'] },
    { name: 'test-cos-storage.py', category: 'python', tier: 'fast', cmd: pythonBin, args: ['tools/tests/test-cos-storage.py'] },
    { name: 'test-serve.py', category: 'python', tier: 'fast', cmd: pythonBin, args: ['tools/tests/test-serve.py'] },
    { name: 'test-package-ar.py', category: 'python', tier: 'fast', cmd: pythonBin, args: ['tools/tests/test-package-ar.py'] },

    // Node core unit tests
    { name: 'test-resolve-playwright.cjs', category: 'node', tier: 'fast', cmd: nodeBin, args: ['tools/tests/test-resolve-playwright.cjs'] },
    { name: 'test-wave6a-fusion-rig.cjs', category: 'node', tier: 'fast', cmd: nodeBin, args: ['tools/tests/test-wave6a-fusion-rig.cjs'] },
    { name: 'test-viewer-cleanup-merge-bridge.cjs', category: 'node', tier: 'fast', cmd: nodeBin, args: ['tools/tests/test-viewer-cleanup-merge-bridge.cjs'] },
    { name: 'test-gs-cleanup-workbench.cjs', category: 'node', tier: 'fast', cmd: nodeBin, args: ['tools/tests/test-gs-cleanup-workbench.cjs'] },
    { name: 'test-gs-moment-merge.cjs', category: 'node', tier: 'fast', cmd: nodeBin, args: ['tools/tests/test-gs-moment-merge.cjs'] },
    { name: 'test-gsseq-crop-export.cjs', category: 'node', tier: 'fast', cmd: nodeBin, args: ['tools/tests/test-gsseq-crop-export.cjs'] },
    { name: 'test-xr-perf-guards.cjs', category: 'node', tier: 'fast', cmd: nodeBin, args: ['tools/tests/test-xr-perf-guards.cjs'] },
    { name: 'test-stage-glsl-lint.cjs', category: 'node', tier: 'fast', cmd: nodeBin, args: ['tools/tests/test-stage-glsl-lint.cjs'] },
    { name: 'test-blueprint-runtime.mjs', category: 'node', tier: 'fast', cmd: nodeBin, args: ['tools/tests/test-blueprint-runtime.mjs'] },

    // Unity pure C# core unit tests + cross-runtime numerical parity
    { name: 'LuminaPlayer.Tests (C#)', category: 'unity', tier: 'fast', cmd: dotnetBin, args: ['run', '--project', 'unity/LuminaPlayer.Tests/LuminaPlayer.Tests.csproj'] },
    { name: 'unity/verify-parity.mjs', category: 'unity', tier: 'fast', cmd: nodeBin, args: ['unity/verify-parity.mjs'] },
  ];

  const browserSuites = [
    { name: 'test-desktop-target.cjs', category: 'browser', tier: 'browser', requiresPlaywright: true, cmd: nodeBin, args: ['tools/tests/test-desktop-target.cjs'] },
    { name: 'test-xr-classic-render.cjs', category: 'browser', tier: 'browser', requiresPlaywright: true, cmd: nodeBin, args: ['tools/tests/test-xr-classic-render.cjs'] },
    { name: 'verify-wave6a-fusion-e2e.mjs', category: 'browser', tier: 'browser', requiresPlaywright: true, cmd: nodeBin, args: ['tools/tests/verify-wave6a-fusion-e2e.mjs'] },
    { name: 'test-viewer-cleanup-merge-e2e.cjs', category: 'browser', tier: 'browser', requiresPlaywright: true, cmd: nodeBin, args: ['tools/tests/test-viewer-cleanup-merge-e2e.cjs'] },
  ];

  const fullSuites = [
    {
      name: 'unity/verify-shaders.ps1',
      category: 'unity-full',
      tier: 'full',
      windowsOnly: true,
      cmd: psBin,
      args: ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', 'unity/verify-shaders.ps1'],
    },
    {
      name: 'unity/verify-pc-e2e.ps1',
      category: 'unity-full',
      tier: 'full',
      windowsOnly: true,
      cmd: psBin,
      args: ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', 'unity/verify-pc-e2e.ps1', '-SkipOnlinePaginationSmoke'],
    },
  ];

  if (tier === 'fast') return fastSuites;
  if (tier === 'browser') return [...fastSuites, ...browserSuites];
  return [...fastSuites, ...browserSuites, ...fullSuites];
}

function runCommand(cmd, args, extraEnv = {}) {
  return new Promise(resolve => {
    const started = Date.now();
    let stdout = '';
    let stderr = '';
    let spawnError = null;

    const child = spawn(cmd, args, {
      cwd: REPO_ROOT,
      env: { ...process.env, ...extraEnv },
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    child.stdout.on('data', chunk => { stdout += chunk.toString('utf8'); });
    child.stderr.on('data', chunk => { stderr += chunk.toString('utf8'); });

    child.on('error', err => {
      spawnError = err;
      resolve({
        exitCode: 1,
        durationMs: Date.now() - started,
        stdout,
        stderr: stderr + (err && err.message ? `\n${err.message}` : ''),
        spawnError,
      });
    });

    child.on('close', code => {
      if (spawnError) return;
      resolve({
        exitCode: code === null ? 1 : code,
        durationMs: Date.now() - started,
        stdout,
        stderr,
        spawnError: null,
      });
    });
  });
}

function extractLastMeaningfulLine(stdout, stderr) {
  const combined = `${stdout || ''}\n${stderr || ''}`
    .split(/\r?\n/)
    .map(l => l.trim())
    .filter(Boolean);
  return combined.length > 0 ? combined[combined.length - 1] : '';
}

function detectSkipFromOutput(stdout) {
  const lines = (stdout || '').split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  for (const line of lines) {
    const m = /^SKIP\s*:\s*(.+)$/i.exec(line);
    if (m) return m[1].trim();
  }
  return null;
}

function formatDuration(ms) {
  return `${(ms / 1000).toFixed(2)}s`;
}

function padRight(str, width) {
  const s = String(str);
  return s.length >= width ? s : s + ' '.repeat(width - s.length);
}

function padLeft(str, width) {
  const s = String(str);
  return s.length >= width ? s : ' '.repeat(width - s.length) + s;
}

function printSummaryTable(results, totalDurationMs, tier) {
  const nameCol = Math.max(24, ...results.map(r => r.name.length));
  const catCol = Math.max(10, ...results.map(r => r.category.length));
  const durCol = 9;
  const header = `${padRight('Test', nameCol)}  ${padRight('Category', catCol)}  ${padLeft('Duration', durCol)}  Status`;
  const divider = '-'.repeat(Math.max(header.length + 12, 76));

  console.log('');
  console.log(`=== verify-all summary (tier=${tier}) ===`);
  console.log(divider);
  console.log(header);
  console.log(divider);

  for (const r of results) {
    const statusText = r.status === 'SKIP'
      ? `SKIP (${r.reason || 'skipped'})`
      : r.status === 'FAIL'
        ? `FAIL (exit ${r.exitCode}${r.reason ? `: ${r.reason}` : ''})`
        : 'PASS';
    console.log(
      `${padRight(r.name, nameCol)}  ${padRight(r.category, catCol)}  ${padLeft(formatDuration(r.durationMs), durCol)}  ${statusText}`
    );
  }
  console.log(divider);

  const passed = results.filter(r => r.status === 'PASS').length;
  const failed = results.filter(r => r.status === 'FAIL').length;
  const skipped = results.filter(r => r.status === 'SKIP').length;
  console.log(
    `Total: ${results.length} | PASS: ${passed} | FAIL: ${failed} | SKIP: ${skipped} | Elapsed: ${formatDuration(totalDurationMs)}`
  );
  console.log('');
}

async function main() {
  const { tier, jsonPath, failFast } = parseArgs(process.argv.slice(2));
  const startedAt = new Date().toISOString();
  const wallStart = Date.now();

  const suites = buildSuitePlan(tier);
  const needsPlaywright = suites.some(s => s.requiresPlaywright);
  const pwProbe = needsPlaywright ? tryLoadPlaywright() : null;

  console.log(`[verify-all] tier=${tier} | suites=${suites.length} | repo=${REPO_ROOT}`);
  if (needsPlaywright) {
    if (pwProbe.ok) {
      console.log(`[verify-all] Playwright resolved (${pwProbe.source}): ${pwProbe.path}`);
    } else {
      console.log(`[verify-all] Playwright unavailable -> browser suites will SKIP: ${pwProbe.reason}`);
    }
  }

  const results = [];
  for (const suite of suites) {
    const commandLabel = suite.cmd ? [path.basename(suite.cmd), ...suite.args].join(' ') : '(unavailable)';

    if (suite.requiresPlaywright && pwProbe && !pwProbe.ok) {
      const entry = {
        name: suite.name,
        category: suite.category,
        tier: suite.tier,
        command: commandLabel,
        status: 'SKIP',
        exitCode: 0,
        durationMs: 0,
        reason: pwProbe.reason,
        summary: `SKIP (${pwProbe.reason})`,
      };
      results.push(entry);
      console.log(`  [SKIP] ${suite.name} (${pwProbe.reason})`);
      continue;
    }

    if (suite.windowsOnly && process.platform !== 'win32') {
      const reason = 'Windows PowerShell required';
      results.push({
        name: suite.name,
        category: suite.category,
        tier: suite.tier,
        command: commandLabel,
        status: 'SKIP',
        exitCode: 0,
        durationMs: 0,
        reason,
        summary: `SKIP (${reason})`,
      });
      console.log(`  [SKIP] ${suite.name} (${reason})`);
      continue;
    }

    process.stdout.write(`  [RUN ] ${suite.name} ...`);
    const extraEnv = suite.requiresPlaywright && pwProbe && pwProbe.ok
      ? { PLAYWRIGHT_MODULE: pwProbe.path }
      : {};

    const res = await runCommand(suite.cmd, suite.args, extraEnv);
    const skipReason = res.exitCode === 0 ? detectSkipFromOutput(res.stdout) : null;
    const status = res.exitCode !== 0 ? 'FAIL' : (skipReason ? 'SKIP' : 'PASS');
    const summaryLine = extractLastMeaningfulLine(res.stdout, res.stderr);

    const record = {
      name: suite.name,
      category: suite.category,
      tier: suite.tier,
      command: commandLabel,
      status,
      exitCode: res.exitCode,
      durationMs: res.durationMs,
      reason: status === 'SKIP' ? skipReason : (status === 'FAIL' ? summaryLine.slice(0, 240) : null),
      summary: summaryLine.slice(0, 300),
    };
    results.push(record);

    if (status === 'PASS') {
      console.log(` PASS (${formatDuration(res.durationMs)})`);
    } else if (status === 'SKIP') {
      console.log(` SKIP (${formatDuration(res.durationMs)}) - ${skipReason}`);
    } else {
      console.log(` FAIL (${formatDuration(res.durationMs)}, exit=${res.exitCode})`);
      const tail = `${res.stdout}\n${res.stderr}`.trim().split(/\r?\n/).slice(-20);
      for (const line of tail) {
        console.error(`    | ${line}`);
      }
      if (failFast) {
        console.error('[verify-all] --fail-fast triggered, aborting remaining suites.');
        break;
      }
    }
  }

  const totalDurationMs = Date.now() - wallStart;
  printSummaryTable(results, totalDurationMs, tier);

  const passed = results.filter(r => r.status === 'PASS').length;
  const failed = results.filter(r => r.status === 'FAIL').length;
  const skipped = results.filter(r => r.status === 'SKIP').length;

  const report = {
    tier,
    repoRoot: REPO_ROOT,
    startedAt,
    finishedAt: new Date().toISOString(),
    durationMs: totalDurationMs,
    failFast,
    playwright: pwProbe
      ? { ok: pwProbe.ok, source: pwProbe.source, path: pwProbe.path, reason: pwProbe.reason || null }
      : null,
    counts: {
      total: results.length,
      passed,
      failed,
      skipped,
    },
    ok: failed === 0,
    results,
  };

  if (jsonPath) {
    const absJson = path.resolve(jsonPath);
    fs.mkdirSync(path.dirname(absJson), { recursive: true });
    fs.writeFileSync(absJson, JSON.stringify(report, null, 2) + '\n', 'utf8');
    console.log(`[verify-all] JSON report written: ${absJson}`);
  }

  process.exit(failed > 0 ? 1 : 0);
}

main().catch(err => {
  console.error(`[verify-all] Fatal error: ${err && err.message ? err.message : err}`);
  process.exit(2);
});

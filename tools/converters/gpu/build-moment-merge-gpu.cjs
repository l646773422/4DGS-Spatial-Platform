#!/usr/bin/env node
'use strict';

/**
 * Build helper for the Clean-Room CUDA 3DGS moment-matching merge engine
 * (`tools/converters/gpu/moment_merge_gpu.cu`).
 *
 * Locates `nvcc` and MSVC `cl.exe` (on Windows) automatically, compiles into
 * `tools/converters/gpu/bin/moment_merge_gpu[.exe]` atomically via temp file + rename,
 * and skips rebuild when the binary is already up to date with the `.cu` source.
 */

const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const GPU_DIR = __dirname;
const SRC_PATH = path.join(GPU_DIR, 'moment_merge_gpu.cu');
const BIN_DIR = path.join(GPU_DIR, 'bin');
const BIN_NAME = process.platform === 'win32' ? 'moment_merge_gpu.exe' : 'moment_merge_gpu';
const BIN_PATH = path.join(BIN_DIR, BIN_NAME);
const META_PATH = path.join(BIN_DIR, 'build-meta.json');

function findNvcc() {
  const candidates = [];
  if (process.env.CUDA_PATH) {
    candidates.push(path.join(process.env.CUDA_PATH, 'bin', process.platform === 'win32' ? 'nvcc.exe' : 'nvcc'));
  }
  if (process.env.CUDA_HOME) {
    candidates.push(path.join(process.env.CUDA_HOME, 'bin', process.platform === 'win32' ? 'nvcc.exe' : 'nvcc'));
  }
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  try {
    const cmd = process.platform === 'win32' ? 'where.exe' : 'which';
    const out = execFileSync(cmd, ['nvcc'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    const first = out.split(/\r?\n/)[0]?.trim();
    if (first && fs.existsSync(first)) return first;
  } catch {}
  return null;
}

function findMsvcCompilerDir() {
  if (process.platform !== 'win32') return null;
  try {
    const out = execFileSync('where.exe', ['cl.exe'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    const first = out.split(/\r?\n/)[0]?.trim();
    if (first && fs.existsSync(first)) return path.dirname(first);
  } catch {}
  const vswhere = path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)',
    'Microsoft Visual Studio', 'Installer', 'vswhere.exe');
  if (fs.existsSync(vswhere)) {
    try {
      const inst = execFileSync(vswhere, [
        '-latest', '-products', '*',
        '-requires', 'Microsoft.VisualStudio.Component.VC.Tools.x86.x64',
        '-property', 'installationPath',
      ], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
      const vcToolsDir = path.join(inst, 'VC', 'Tools', 'MSVC');
      if (fs.existsSync(vcToolsDir)) {
        const vers = fs.readdirSync(vcToolsDir).sort().reverse();
        for (const v of vers) {
          const clDir = path.join(vcToolsDir, v, 'bin', 'Hostx64', 'x64');
          if (fs.existsSync(path.join(clDir, 'cl.exe'))) return clDir;
        }
      }
    } catch {}
  }
  return null;
}

function detectLocalSm() {
  try {
    const out = execFileSync(
      'nvidia-smi',
      ['--query-gpu=compute_cap', '--format=csv,noheader'],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 4000 }
    ).trim();
    const first = out.split(/\r?\n/)[0]?.trim();
    const m = /^(\d+)\.(\d+)$/.exec(first || '');
    if (m) return Number(m[1]) * 10 + Number(m[2]);
  } catch {}
  return null;
}

function computeSourceHash() {
  const data = fs.readFileSync(SRC_PATH);
  return crypto.createHash('sha256').update(data).digest('hex');
}

function isBinaryUpToDate() {
  if (!fs.existsSync(BIN_PATH) || !fs.existsSync(META_PATH)) return false;
  try {
    const meta = JSON.parse(fs.readFileSync(META_PATH, 'utf8'));
    return meta.sourceSha256 === computeSourceHash();
  } catch {
    return false;
  }
}

function buildGpuBinary({ force = false, quiet = false } = {}) {
  if (!fs.existsSync(SRC_PATH)) {
    throw new Error(`CUDA source missing: ${SRC_PATH}`);
  }
  if (!force && isBinaryUpToDate()) {
    return { ok: true, built: false, binPath: BIN_PATH };
  }
  const nvcc = findNvcc();
  if (!nvcc) {
    throw new Error('nvcc not found in PATH or CUDA_PATH');
  }
  fs.mkdirSync(BIN_DIR, { recursive: true });

  const localSm = detectLocalSm();
  // Build native SASS for local GPU plus PTX fallback for forward compatibility
  const archFlags = [];
  if (localSm && localSm >= 75) {
    archFlags.push(`-gencode=arch=compute_${localSm},code=sm_${localSm}`);
    archFlags.push(`-gencode=arch=compute_${localSm},code=compute_${localSm}`);
  } else {
    archFlags.push('-gencode=arch=compute_86,code=sm_86');
    archFlags.push('-gencode=arch=compute_89,code=sm_89');
    archFlags.push('-gencode=arch=compute_89,code=compute_89');
  }

  const tmpTag = crypto.randomUUID().slice(0, 8);
  const tmpExe = path.join(BIN_DIR, `moment_merge_gpu.${tmpTag}${process.platform === 'win32' ? '.exe' : ''}`);
  const args = [
    '-O3',
    '-std=c++17',
    '--allow-unsupported-compiler',
    ...archFlags,
    SRC_PATH,
    '-o', tmpExe,
  ];
  const msvcDir = findMsvcCompilerDir();
  if (msvcDir) {
    args.unshift('-ccbin', msvcDir);
  }

  const t0 = Date.now();
  try {
    execFileSync(nvcc, args, {
      cwd: BIN_DIR,
      encoding: 'utf8',
      stdio: quiet ? ['ignore', 'pipe', 'pipe'] : 'inherit',
      timeout: 180000,
    });
    fs.renameSync(tmpExe, BIN_PATH);
    // Clean up MSVC .lib / .exp linker sidecars if generated
    for (const ext of ['.lib', '.exp']) {
      const sidecar = tmpExe.replace(/\.exe$/i, ext);
      if (fs.existsSync(sidecar)) try { fs.unlinkSync(sidecar); } catch {}
    }
    const meta = {
      sourceSha256: computeSourceHash(),
      localSm,
      nvcc,
      builtAt: new Date().toISOString(),
      buildMs: Date.now() - t0,
    };
    fs.writeFileSync(META_PATH, JSON.stringify(meta, null, 2) + '\n', 'utf8');
    return { ok: true, built: true, binPath: BIN_PATH, ...meta };
  } catch (err) {
    if (fs.existsSync(tmpExe)) try { fs.unlinkSync(tmpExe); } catch {}
    throw err;
  }
}

if (require.main === module) {
  const force = process.argv.includes('--force');
  const res = buildGpuBinary({ force, quiet: false });
  console.log(JSON.stringify(res, null, 2));
}

module.exports = {
  GPU_DIR,
  SRC_PATH,
  BIN_DIR,
  BIN_PATH,
  META_PATH,
  findNvcc,
  findMsvcCompilerDir,
  detectLocalSm,
  isBinaryUpToDate,
  buildGpuBinary,
};

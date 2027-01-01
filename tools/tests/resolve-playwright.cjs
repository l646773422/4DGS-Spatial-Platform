'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const DEFAULT_REPO_ROOT = path.resolve(__dirname, '../..');
const REL_OBJECT_DEPS_PLAYWRIGHT = path.join('dist', 'object-deps', 'playwright', 'package');

function findCommonRepoRoot(repoRoot = DEFAULT_REPO_ROOT) {
  try {
    const gitMarker = path.join(repoRoot, '.git');
    if (!fs.existsSync(gitMarker)) return null;
    const raw = execFileSync('git', ['rev-parse', '--git-common-dir'], {
      cwd: repoRoot,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    if (!raw) return null;
    const commonGitDir = path.isAbsolute(raw) ? path.normalize(raw) : path.resolve(repoRoot, raw);
    if (path.basename(commonGitDir).toLowerCase() === '.git') {
      return path.dirname(commonGitDir);
    }
    return null;
  } catch {
    return null;
  }
}

function defaultResolve(id) {
  return require.resolve(id);
}

function resolveEnvCandidate(rawValue, cwd) {
  const trimmed = String(rawValue || '').trim();
  if (!trimmed) return null;
  if (trimmed.startsWith('.') || trimmed.includes('/') || trimmed.includes('\\')) {
    const abs = path.isAbsolute(trimmed) ? trimmed : path.resolve(cwd, trimmed);
    if (fs.existsSync(abs)) return abs;
    return abs;
  }
  return trimmed;
}

function resolvePlaywright(options = {}) {
  const env = options.env || process.env;
  const cwd = options.cwd || process.cwd();
  const repoRoot = path.resolve(options.repoRoot || DEFAULT_REPO_ROOT);
  const resolveFn = options.resolveFn || defaultResolve;
  const searched = [];

  // 1. Explicit PLAYWRIGHT_MODULE override (strict: do not silently fall back if explicitly broken)
  const rawEnv = env && typeof env.PLAYWRIGHT_MODULE === 'string' ? env.PLAYWRIGHT_MODULE.trim() : '';
  if (rawEnv) {
    const candidate = resolveEnvCandidate(rawEnv, cwd);
    searched.push(`env:${rawEnv}`);
    try {
      const resolvedPath = resolveFn(candidate);
      return { ok: true, path: resolvedPath, source: 'env', searched };
    } catch (err) {
      const detail = err && (err.code || err.message) ? String(err.code || err.message) : 'not found';
      return {
        ok: false,
        path: null,
        source: 'env',
        reason: `PLAYWRIGHT_MODULE="${rawEnv}" could not be resolved (${detail})`,
        searched,
      };
    }
  }

  // 2. Standard Node resolution (`playwright` in node_modules)
  if (!options.skipStandardResolve) {
    searched.push('playwright');
    try {
      const resolvedPath = resolveFn('playwright');
      return { ok: true, path: resolvedPath, source: 'node_modules', searched };
    } catch {
      // Continue to repo-relative fallbacks.
    }
  }

  // 3. Relative to current repository root: dist/object-deps/playwright/package
  const repoCandidate = path.resolve(repoRoot, REL_OBJECT_DEPS_PLAYWRIGHT);
  searched.push(repoCandidate);
  try {
    const resolvedPath = resolveFn(repoCandidate);
    return { ok: true, path: resolvedPath, source: 'repo-dist', searched };
  } catch {
    // Continue to common git dir fallback for linked worktrees.
  }

  // 4. Common git dir (linked worktree -> main repository dist/object-deps/playwright/package)
  const commonRoot = options.commonRepoRoot !== undefined
    ? options.commonRepoRoot
    : findCommonRepoRoot(repoRoot);
  if (commonRoot) {
    const resolvedCommonRoot = path.resolve(commonRoot);
    if (resolvedCommonRoot.toLowerCase() !== repoRoot.toLowerCase()) {
      const commonCandidate = path.resolve(resolvedCommonRoot, REL_OBJECT_DEPS_PLAYWRIGHT);
      searched.push(commonCandidate);
      try {
        const resolvedPath = resolveFn(commonCandidate);
        return { ok: true, path: resolvedPath, source: 'common-repo-dist', searched };
      } catch {
        // Fall through to structured not-found result.
      }
    }
  }

  return {
    ok: false,
    path: null,
    source: null,
    reason: `Playwright not found (searched: ${searched.join(', ')})`,
    searched,
  };
}

function tryLoadPlaywright(options = {}) {
  const resolved = resolvePlaywright(options);
  if (!resolved.ok) {
    return {
      ok: false,
      playwright: null,
      chromium: null,
      path: null,
      source: resolved.source,
      reason: resolved.reason,
      searched: resolved.searched,
    };
  }
  const loadFn = options.loadFn || require;
  try {
    const mod = loadFn(resolved.path);
    if (!mod || typeof mod !== 'object' || !mod.chromium) {
      return {
        ok: false,
        playwright: null,
        chromium: null,
        path: resolved.path,
        source: resolved.source,
        reason: `Playwright module at "${resolved.path}" did not export chromium`,
        searched: resolved.searched,
      };
    }
    return {
      ok: true,
      playwright: mod,
      chromium: mod.chromium,
      path: resolved.path,
      source: resolved.source,
      searched: resolved.searched,
    };
  } catch (err) {
    const msg = err && err.message ? err.message : String(err);
    return {
      ok: false,
      playwright: null,
      chromium: null,
      path: resolved.path,
      source: resolved.source,
      reason: `Failed to load Playwright from "${resolved.path}": ${msg}`,
      searched: resolved.searched,
    };
  }
}

module.exports = {
  findCommonRepoRoot,
  resolvePlaywright,
  tryLoadPlaywright,
};

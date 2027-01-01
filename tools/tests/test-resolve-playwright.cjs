'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { pathToFileURL } = require('node:url');

const {
  findCommonRepoRoot,
  resolvePlaywright,
  tryLoadPlaywright,
} = require('./resolve-playwright.cjs');

function writeStubPlaywright(dir, tag) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'package.json'),
    JSON.stringify({ name: 'playwright-stub', main: 'index.js' }),
    'utf8'
  );
  fs.writeFileSync(
    path.join(dir, 'index.js'),
    `module.exports = { chromium: { __stubTag: ${JSON.stringify(tag)} }, __stubTag: ${JSON.stringify(tag)} };\n`,
    'utf8'
  );
}

(async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'resolve-playwright-test-'));
  try {
    // 1. PLAYWRIGHT_MODULE override takes top priority
    const envStubDir = path.join(tmpRoot, 'custom-pw');
    writeStubPlaywright(envStubDir, 'from-env');
    const envRes = resolvePlaywright({
      env: { PLAYWRIGHT_MODULE: envStubDir },
      repoRoot: path.join(tmpRoot, 'empty-repo'),
      commonRepoRoot: null,
    });
    assert.equal(envRes.ok, true);
    assert.equal(envRes.source, 'env');
    const envLoaded = tryLoadPlaywright({
      env: { PLAYWRIGHT_MODULE: envStubDir },
      repoRoot: path.join(tmpRoot, 'empty-repo'),
      commonRepoRoot: null,
    });
    assert.equal(envLoaded.ok, true);
    assert.equal(envLoaded.chromium.__stubTag, 'from-env');

    // 2. Relative repo dist/object-deps/playwright/package fallback when env unset
    const repoWithDist = path.join(tmpRoot, 'repo-with-dist');
    const repoDistPw = path.join(repoWithDist, 'dist', 'object-deps', 'playwright', 'package');
    writeStubPlaywright(repoDistPw, 'from-repo-dist');
    const repoLoaded = tryLoadPlaywright({
      env: {},
      repoRoot: repoWithDist,
      commonRepoRoot: null,
      skipStandardResolve: true,
    });
    assert.equal(repoLoaded.ok, true);
    assert.equal(repoLoaded.source, 'repo-dist');
    assert.equal(repoLoaded.chromium.__stubTag, 'from-repo-dist');

    // 3. Cross-worktree common git dir fallback (linked worktree -> main repo dist)
    const emptyWorktree = path.join(tmpRoot, 'linked-worktree');
    fs.mkdirSync(emptyWorktree, { recursive: true });
    const commonLoaded = tryLoadPlaywright({
      env: {},
      repoRoot: emptyWorktree,
      commonRepoRoot: repoWithDist,
      skipStandardResolve: true,
    });
    assert.equal(commonLoaded.ok, true);
    assert.equal(commonLoaded.source, 'common-repo-dist');
    assert.equal(commonLoaded.chromium.__stubTag, 'from-repo-dist');

    // 4. Real repository default resolution (works from main repo or linked worktree)
    const realLoaded = tryLoadPlaywright({ env: {} });
    assert.equal(realLoaded.ok, true, `Expected real repo/worktree Playwright discovery to succeed: ${realLoaded.reason}`);
    assert.equal(typeof realLoaded.chromium.launch, 'function');
    assert.ok(['node_modules', 'repo-dist', 'common-repo-dist'].includes(realLoaded.source));
    const detectedCommon = findCommonRepoRoot(path.resolve(__dirname, '../..'));
    assert.ok(detectedCommon && fs.existsSync(detectedCommon), 'Expected findCommonRepoRoot to detect git root');

    // 5. Missing Playwright via invalid PLAYWRIGHT_MODULE gracefully returns { ok: false, reason }
    const missingEnvPath = path.join(tmpRoot, 'does-not-exist', 'playwright');
    const missingEnv = tryLoadPlaywright({
      env: { PLAYWRIGHT_MODULE: missingEnvPath },
    });
    assert.equal(missingEnv.ok, false);
    assert.equal(missingEnv.source, 'env');
    assert.ok(typeof missingEnv.reason === 'string' && missingEnv.reason.includes('PLAYWRIGHT_MODULE'));

    // 6. Missing Playwright everywhere (no env, no node_modules, no dist, no common repo) gracefully returns { ok: false, reason }
    const isolatedEmpty = path.join(tmpRoot, 'no-pw-anywhere');
    fs.mkdirSync(isolatedEmpty, { recursive: true });
    const missingAll = tryLoadPlaywright({
      env: {},
      repoRoot: isolatedEmpty,
      commonRepoRoot: null,
      skipStandardResolve: true,
    });
    assert.equal(missingAll.ok, false);
    assert.equal(missingAll.path, null);
    assert.ok(typeof missingAll.reason === 'string' && missingAll.reason.includes('Playwright not found'));

    // 7. ESM createRequire interop check
    const resolverUrl = pathToFileURL(path.join(__dirname, 'resolve-playwright.cjs')).href;
    const esmOut = execFileSync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `import { createRequire } from 'node:module';
         const req = createRequire(import.meta.url);
         const { tryLoadPlaywright } = req(${JSON.stringify(path.join(__dirname, 'resolve-playwright.cjs'))});
         const res = tryLoadPlaywright({ env: {} });
         if (!res.ok || typeof res.chromium?.launch !== 'function') process.exit(2);
         console.log(JSON.stringify({ ok: res.ok, source: res.source, url: ${JSON.stringify(resolverUrl)} }));`,
      ],
      { encoding: 'utf8' }
    ).trim();
    const parsedEsm = JSON.parse(esmOut);
    assert.equal(parsedEsm.ok, true);

    console.log(`PASS: test-resolve-playwright.cjs (7 checks, real source=${realLoaded.source}, path=${realLoaded.path})`);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
})().catch(err => {
  console.error(err);
  process.exit(1);
});

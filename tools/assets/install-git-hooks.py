"""Install, inspect, uninstall, and execute local Git hooks guarding COS externalized assets.

Hooks installed (without overwriting existing custom hooks or changing core.hooksPath):
  - pre-commit: blocks force-added (.gitignore) heavy binaries or >10 MB blobs, and validates
                staged tools/assets/cos-assets.manifest.json syntax, schema, and deterministic sort.
  - pre-push:   blocks pushing when local COS-managed assets have unpublished MODIFIED_LOCAL edits
                or when commits modify cos-assets.manifest.json with SHAs missing on COS.

Usage:
  python tools/assets/install-git-hooks.py --install
  python tools/assets/install-git-hooks.py --check
  python tools/assets/install-git-hooks.py --uninstall
"""
from __future__ import annotations

import argparse
import importlib.util
import json
import os
from pathlib import Path
import stat
import subprocess
import sys

MANAGED_START = "# >>> lumina-cos-assets-hook >>>"
MANAGED_END = "# <<< lumina-cos-assets-hook <<<"
DEFAULT_MAX_STAGED_BYTES = 10 * 1024 * 1024
ZERO_SHA = "0" * 40


def _load_sync_module():
    script_path = Path(__file__).resolve().with_name("sync-cos-assets.py")
    spec = importlib.util.spec_from_file_location("lumina_sync_cos_assets", script_path)
    mod = importlib.util.module_from_spec(spec)
    sys.modules["lumina_sync_cos_assets"] = mod
    spec.loader.exec_module(mod)
    return mod


def _run_git(repo_root: Path, args: list[str], *, input_text: str | None = None, timeout: int = 15) -> subprocess.CompletedProcess:
    return subprocess.run(
        ["git", "-C", str(repo_root), *args],
        input=input_text,
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        timeout=timeout,
        creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
    )


def resolve_hooks_dir(repo_root: Path) -> Path:
    root = repo_root.resolve()
    cfg = _run_git(root, ["config", "--get", "core.hooksPath"])
    if cfg.returncode == 0 and cfg.stdout.strip():
        custom = Path(cfg.stdout.strip())
        return custom.resolve() if custom.is_absolute() else (root / custom).resolve()
    common = _run_git(root, ["rev-parse", "--git-common-dir"])
    if common.returncode != 0 or not common.stdout.strip():
        raise RuntimeError(f"Not a git repository: {root}")
    common_dir = Path(common.stdout.strip())
    if not common_dir.is_absolute():
        common_dir = (root / common_dir).resolve()
    else:
        common_dir = common_dir.resolve()
    return common_dir / "hooks"


def _hook_block(hook_name: str) -> str:
    return "\n".join([
        MANAGED_START,
        f'if [ "${{COS_SKIP_HOOKS:-0}}" != "1" ]; then',
        '  _LUMINA_ROOT="$(git rev-parse --show-toplevel 2>/dev/null)"',
        '  _LUMINA_HOOK_PY="$_LUMINA_ROOT/tools/assets/install-git-hooks.py"',
        '  if [ -f "$_LUMINA_HOOK_PY" ]; then',
        '    if command -v python3 >/dev/null 2>&1; then',
        '      _LUMINA_PY="python3"',
        '    elif command -v python >/dev/null 2>&1; then',
        '      _LUMINA_PY="python"',
        '    else',
        '      echo "[cos-hooks] WARNING: python not found; skipping COS asset hook." >&2',
        '      _LUMINA_PY=""',
        '    fi',
        '    if [ -n "$_LUMINA_PY" ]; then',
        f'      "$_LUMINA_PY" "$_LUMINA_HOOK_PY" --repo-root "$_LUMINA_ROOT" --run-hook {hook_name} || exit $?',
        '    fi',
        '  fi',
        'fi',
        MANAGED_END,
    ])


def _strip_managed_block(text: str) -> str:
    lines = text.splitlines()
    out: list[str] = []
    inside = False
    for line in lines:
        if line.strip() == MANAGED_START:
            inside = True
            continue
        if line.strip() == MANAGED_END:
            inside = False
            continue
        if not inside:
            out.append(line)
    return "\n".join(out).rstrip()


def _has_managed_block(hook_path: Path) -> bool:
    if not hook_path.is_file():
        return False
    text = hook_path.read_text(encoding="utf-8", errors="replace")
    return MANAGED_START in text and MANAGED_END in text


def install_hooks(repo_root: Path) -> dict:
    hooks_dir = resolve_hooks_dir(repo_root)
    hooks_dir.mkdir(parents=True, exist_ok=True)
    installed: list[str] = []
    for hook_name in ("pre-commit", "pre-push"):
        hook_path = hooks_dir / hook_name
        block = _hook_block(hook_name)
        if hook_path.is_file():
            existing = hook_path.read_text(encoding="utf-8", errors="replace")
            base = _strip_managed_block(existing)
            if not base.strip():
                content = "#!/bin/sh\n\n" + block + "\n"
            else:
                content = base + "\n\n" + block + "\n"
        else:
            content = "#!/bin/sh\n\n" + block + "\n"
        hook_path.write_text(content, encoding="utf-8", newline="\n")
        try:
            mode = hook_path.stat().st_mode
            hook_path.chmod(mode | stat.S_IXUSR | stat.S_IXGRP | stat.S_IXOTH)
        except OSError:
            pass
        installed.append(str(hook_path))
    return {"hooksDir": str(hooks_dir), "installed": installed}


def check_hooks(repo_root: Path) -> dict:
    hooks_dir = resolve_hooks_dir(repo_root)
    status = {name: _has_managed_block(hooks_dir / name) for name in ("pre-commit", "pre-push")}
    return {"hooksDir": str(hooks_dir), "hooks": status, "ok": all(status.values())}


def uninstall_hooks(repo_root: Path) -> dict:
    hooks_dir = resolve_hooks_dir(repo_root)
    removed: list[str] = []
    preserved: list[str] = []
    for hook_name in ("pre-commit", "pre-push"):
        hook_path = hooks_dir / hook_name
        if not hook_path.is_file() or not _has_managed_block(hook_path):
            continue
        remaining = _strip_managed_block(hook_path.read_text(encoding="utf-8", errors="replace"))
        meaningful = [ln for ln in remaining.splitlines() if ln.strip() and not ln.strip().startswith("#!")]
        if not meaningful:
            hook_path.unlink()
            removed.append(str(hook_path))
        else:
            hook_path.write_text(remaining + "\n", encoding="utf-8", newline="\n")
            preserved.append(str(hook_path))
    return {"hooksDir": str(hooks_dir), "removed": removed, "preserved": preserved}


def run_pre_commit_check(repo_root: Path, *, max_staged_bytes: int | None = None) -> tuple[bool, list[str]]:
    """Validate staged files: reject .gitignore force-added binaries, >10 MB blobs, or invalid/unsorted manifest."""
    if os.environ.get("COS_SKIP_HOOKS") == "1":
        return True, []
    root = repo_root.resolve()
    limit = max_staged_bytes if max_staged_bytes is not None else int(os.environ.get("COS_HOOK_MAX_BYTES", DEFAULT_MAX_STAGED_BYTES))
    errors: list[str] = []

    diff = _run_git(root, ["diff", "--cached", "--name-only", "--diff-filter=ACMR", "-z"])
    if diff.returncode != 0:
        return True, []
    staged = [p for p in diff.stdout.split("\0") if p]
    if not staged:
        return True, []

    # 1. Detect force-added files that match .gitignore rules.
    ign = _run_git(root, ["check-ignore", "--no-index", "--stdin", "-z"], input_text="\0".join(staged) + "\0")
    ignored_staged = [p for p in ign.stdout.split("\0") if p] if ign.returncode == 0 else []
    for rel in ignored_staged:
        errors.append(
            f"禁止将 .gitignore 忽略的重资产强制暂存（git add -f）: {rel}。"
            "请运行 `git reset HEAD -- <path>` 取消暂存，并通过 `python tools/assets/sync-cos-assets.py publish` 发布到 COS。"
        )

    # 2. Detect oversized staged blobs (>10 MB by default).
    for rel in staged:
        if rel in ignored_staged:
            continue
        sz_res = _run_git(root, ["cat-file", "-s", f":{rel}"])
        if sz_res.returncode == 0:
            try:
                blob_size = int(sz_res.stdout.strip())
            except ValueError:
                blob_size = 0
            if blob_size > limit:
                errors.append(
                    f"暂存文件超过体积上限 ({blob_size / 1e6:.2f} MB > {limit / 1e6:.2f} MB): {rel}。"
                    "重二进制资产应外置到腾讯云 COS，而非直接提交进 Git。"
                )

    # 3. Validate staged cos-assets.manifest.json syntax, schema, and deterministic sorting.
    sync_mod = _load_sync_module()
    if sync_mod.DEFAULT_MANIFEST_REL in staged:
        show = _run_git(root, ["show", f":{sync_mod.DEFAULT_MANIFEST_REL}"])
        if show.returncode != 0:
            errors.append(f"无法读取暂存区中的 {sync_mod.DEFAULT_MANIFEST_REL}。")
        else:
            try:
                data = json.loads(show.stdout)
                sync_mod.validate_manifest(data)
                keys = [(e["profile"], e["path"]) for e in data["files"]]
                if keys != sorted(keys):
                    errors.append(
                        f"{sync_mod.DEFAULT_MANIFEST_REL} 未按 (profile, path) 确定性排序。"
                        "请使用 `python tools/assets/sync-cos-assets.py publish` 或 `generate` 重新生成。"
                    )
            except (json.JSONDecodeError, sync_mod.AssetSyncError) as err:
                errors.append(f"暂存区 {sync_mod.DEFAULT_MANIFEST_REL} 校验失败: {err}")

    return (not errors), errors


def _collect_pushed_manifest_changes(repo_root: Path, sync_mod, stdin_lines: list[str] | None) -> list[dict]:
    """Return manifest entries added or changed in commits being pushed."""
    root = repo_root.resolve()
    pairs: list[tuple[str, str | None]] = []

    if stdin_lines:
        for raw in stdin_lines:
            parts = raw.strip().split()
            if len(parts) < 4:
                continue
            _lref, lsha, _rref, rsha = parts[:4]
            if lsha == ZERO_SHA:
                continue
            base_ref = None if rsha == ZERO_SHA else rsha
            if base_ref is None:
                for fallback in ("origin/main", "main"):
                    chk = _run_git(root, ["rev-parse", "--verify", "--quiet", f"{fallback}^{{commit}}"])
                    if chk.returncode == 0 and chk.stdout.strip() and chk.stdout.strip() != lsha:
                        base_ref = chk.stdout.strip()
                        break
            pairs.append((lsha, base_ref))
    else:
        head_res = _run_git(root, ["rev-parse", "--verify", "--quiet", "HEAD"])
        if head_res.returncode == 0 and head_res.stdout.strip():
            base_ref = None
            for fallback in ("@{u}", "origin/main", "main", "HEAD~1"):
                chk = _run_git(root, ["rev-parse", "--verify", "--quiet", f"{fallback}^{{commit}}"])
                if chk.returncode == 0 and chk.stdout.strip() and chk.stdout.strip() != head_res.stdout.strip():
                    base_ref = chk.stdout.strip()
                    break
            pairs.append((head_res.stdout.strip(), base_ref))

    changed: dict[str, dict] = {}
    for lsha, base_ref in pairs:
        local_manifest = sync_mod.load_manifest_at_git_ref(root, lsha)
        if local_manifest is None:
            continue
        base_map: dict[str, str] = {}
        if base_ref:
            base_manifest = sync_mod.load_manifest_at_git_ref(root, base_ref)
            if base_manifest is not None:
                base_map = {e["path"]: e["sha256"] for e in base_manifest["files"]}
        for entry in local_manifest["files"]:
            if base_map.get(entry["path"]) != entry["sha256"]:
                changed[entry["cosKey"]] = entry
    return sorted(changed.values(), key=lambda e: e["path"])


def run_pre_push_check(
    repo_root: Path,
    *,
    stdin_lines: list[str] | None = None,
    client=None,
    bucket: str | None = None,
) -> tuple[bool, list[str]]:
    """Block push if local heavy assets have unpublished edits or new manifest SHAs are missing on COS."""
    if os.environ.get("COS_SKIP_HOOKS") == "1":
        return True, []
    root = repo_root.resolve()
    sync_mod = _load_sync_module()
    manifest_path = root / sync_mod.DEFAULT_MANIFEST_REL
    if not manifest_path.is_file():
        return True, []

    errors: list[str] = []
    manifest = sync_mod.load_manifest(manifest_path)

    # 1. Local unpublished MODIFIED_LOCAL check.
    st = sync_mod.status_assets(
        manifest,
        root,
        profile="all",
        include_untracked=False,
        include_catalog_drift=False,
    )
    if st["modifiedLocal"]:
        names = ", ".join(item["path"] for item in st["modifiedLocal"][:5])
        extra = f" (+{len(st['modifiedLocal']) - 5} more)" if len(st["modifiedLocal"]) > 5 else ""
        errors.append(
            f"检测到 {len(st['modifiedLocal'])} 个本机重资产已修改但尚未发布到 COS: {names}{extra}。"
            "请先运行 `python tools/assets/sync-cos-assets.py publish` 上传并提交新 manifest 后再推送。"
        )

    # 2. Remote existence check for newly added/updated manifest entries in pushed commits.
    if os.environ.get("COS_HOOK_SKIP_REMOTE") != "1":
        changed_entries = _collect_pushed_manifest_changes(root, sync_mod, stdin_lines)
        if changed_entries:
            temp_manifest = dict(manifest)
            temp_manifest["files"] = changed_entries
            try:
                res = sync_mod.verify_remote_assets(
                    temp_manifest,
                    root,
                    profile="all",
                    client=client,
                    bucket=bucket,
                )
            except sync_mod.AssetSyncError as err:
                errors.append(
                    f"待推送提交修改了 {len(changed_entries)} 个 COS 资产条目，但远端核验失败: {err}。"
                    "请配置 COS 凭据完成核验，或在确认远端已上传后临时设置 COS_HOOK_SKIP_REMOTE=1。"
                )
            else:
                if not res["passed"]:
                    for item in res["missing"]:
                        errors.append(
                            f"防断链拦截：待推送 manifest 中的新版本资产在 COS 上不存在: "
                            f"{item['path']} ({item['sha256'][:12]})。请先运行 `python tools/assets/sync-cos-assets.py publish`。"
                        )
                    for item in res["mismatched"]:
                        errors.append(
                            f"防断链拦截：COS 远端对象与 manifest 校验不一致: "
                            f"{item['path']} ({item['reason']})。"
                        )

    return (not errors), errors


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--repo-root", type=Path, default=Path(__file__).resolve().parents[2])
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--install", action="store_true", help="Install pre-commit and pre-push hooks")
    mode.add_argument("--check", action="store_true", help="Check whether hooks are installed")
    mode.add_argument("--uninstall", action="store_true", help="Remove managed COS hook blocks")
    mode.add_argument("--run-hook", choices=("pre-commit", "pre-push"), help="Internal entrypoint invoked by git hooks")

    args = parser.parse_args(argv)
    repo_root = args.repo_root.resolve()

    try:
        if args.install:
            res = install_hooks(repo_root)
            print(f"[cos-hooks] Installed hooks in {res['hooksDir']}: pre-commit, pre-push")
            return 0
        if args.check:
            res = check_hooks(repo_root)
            state_str = ", ".join(f"{k}={'installed' if v else 'missing'}" for k, v in res["hooks"].items())
            print(f"[cos-hooks] {res['hooksDir']}: {state_str}")
            return 0 if res["ok"] else 1
        if args.uninstall:
            res = uninstall_hooks(repo_root)
            print(
                f"[cos-hooks] Uninstalled from {res['hooksDir']}: "
                f"removed={len(res['removed'])}, preserved_custom={len(res['preserved'])}"
            )
            return 0
        if args.run_hook == "pre-commit":
            ok, errors = run_pre_commit_check(repo_root)
            for msg in errors:
                print(f"[cos-hooks pre-commit] ERROR: {msg}", file=sys.stderr)
            return 0 if ok else 1
        if args.run_hook == "pre-push":
            stdin_lines = sys.stdin.read().splitlines() if not sys.stdin.isatty() else []
            ok, errors = run_pre_push_check(repo_root, stdin_lines=stdin_lines)
            for msg in errors:
                print(f"[cos-hooks pre-push] ERROR: {msg}", file=sys.stderr)
            return 0 if ok else 1
    except Exception as err:
        print(f"[cos-hooks] ERROR: {err}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

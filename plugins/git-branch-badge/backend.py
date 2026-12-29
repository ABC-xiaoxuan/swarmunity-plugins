"""Backend for Swarmunity Plugin: Git Branch Badge (git-branch-badge) v1.0.0.

Runs isolated inside 3721 Web UI (`/api/plugin-api/git-branch-badge/*`).
NEVER touches 3722 Swarm Daemon and NEVER spawns git subprocesses.

Resolves the current Git branch for working directories using pure filesystem I/O:
  - Walks upward from target directory (up to MAX_ASCEND_DEPTH) to locate `.git`
  - Standard repositories (`.git/HEAD`)
  - Git worktrees & submodules (`.git` file with `gitdir: <path>`, relative or absolute)
  - Normal branches (`ref: refs/heads/<branch>`, preserving slashes like `feat/foo`)
  - Detached HEAD (40/64-char hex commit hash -> 7-char short SHA + `detached: true`)
  - Non-Git / nonexistent paths (`is_git: false`)
  - 5-second bounded in-memory TTL cache keyed by normalized path (`force=true` bypasses)
"""

from __future__ import annotations

import os
from pathlib import Path
import re
import threading
import time
from typing import Any

from fastapi import APIRouter, Query
from pydantic import BaseModel, Field


CACHE_TTL_SEC = 5.0
MAX_CACHE_ENTRIES = 512
MAX_BATCH_PATHS = 128
MAX_ASCEND_DEPTH = 24
DEFAULT_BRANCHES = frozenset({"main", "master"})

_HEX_SHA_RE = re.compile(r"^[0-9a-fA-F]{40,64}$")

_NOT_GIT_RESULT: dict[str, Any] = {
    "is_git": False,
    "branch": "",
    "detached": False,
    "is_worktree": False,
    "is_default": False,
}


def _not_git() -> dict[str, Any]:
    return dict(_NOT_GIT_RESULT)


def _normalize_cache_key(raw_path: str) -> str:
    cleaned = str(raw_path or "").strip()
    if not cleaned:
        return ""
    try:
        expanded = os.path.expanduser(cleaned)
        return os.path.normpath(expanded)
    except Exception:
        return cleaned


def _read_small_text(path: Path, max_bytes: int = 4096) -> str:
    try:
        with path.open("rb") as fp:
            raw = fp.read(max_bytes)
        return raw.decode("utf-8", errors="replace")
    except OSError:
        return ""


def _parse_gitdir_file(dot_git_file: Path, repo_dir: Path) -> tuple[Path | None, bool]:
    """Parse a `.git` text file (`gitdir: <path>`) used by worktrees and submodules."""
    text = _read_small_text(dot_git_file, 4096)
    if not text:
        return None, False

    gitdir_raw = ""
    for line in text.splitlines():
        stripped = line.strip()
        if not stripped:
            continue
        if stripped.lower().startswith("gitdir:"):
            gitdir_raw = stripped[7:].strip()
            break
    if not gitdir_raw:
        return None, False

    try:
        gd = Path(gitdir_raw)
        if not gd.is_absolute():
            gd = (repo_dir / gd).resolve()
        else:
            gd = gd.resolve()
    except OSError:
        return None, False

    if not gd.is_dir():
        return None, False

    # Git worktrees always contain a `commondir` file and live under `.git/worktrees/<name>`.
    # Submodules live under `.git/modules/<name>` and do not have a `commondir` file.
    is_worktree = False
    try:
        if (gd / "commondir").is_file():
            is_worktree = True
        elif "worktrees" in gd.parts and (gd / "gitdir").is_file():
            is_worktree = True
    except OSError:
        pass

    return gd, is_worktree


def _parse_head_content(content: str, *, is_worktree: bool) -> dict[str, Any]:
    first_line = ""
    for ln in content.splitlines():
        s = ln.strip()
        if s:
            first_line = s
            break
    if not first_line:
        return _not_git()

    if first_line.lower().startswith("ref:"):
        ref = first_line[4:].strip()
        if not ref:
            return _not_git()
        if ref.startswith("refs/heads/"):
            branch = ref[len("refs/heads/") :]
        elif ref.startswith("refs/tags/"):
            branch = ref[len("refs/tags/") :]
        elif ref.startswith("refs/remotes/"):
            branch = ref[len("refs/remotes/") :]
        else:
            branch = ref
        return {
            "is_git": True,
            "branch": branch,
            "detached": False,
            "is_worktree": is_worktree,
            "is_default": branch in DEFAULT_BRANCHES,
        }

    if _HEX_SHA_RE.match(first_line):
        return {
            "is_git": True,
            "branch": first_line[:7].lower(),
            "detached": True,
            "is_worktree": is_worktree,
            "is_default": False,
        }

    # Unexpected non-empty HEAD value: treat safely as detached label
    return {
        "is_git": True,
        "branch": first_line[:32],
        "detached": True,
        "is_worktree": is_worktree,
        "is_default": False,
    }


def resolve_git_branch_uncached(raw_path: str) -> dict[str, Any]:
    """Resolve Git branch metadata for a filesystem path using pure file I/O."""
    cleaned = str(raw_path or "").strip()
    if not cleaned:
        return _not_git()

    try:
        target = Path(cleaned).expanduser()
        if not target.exists():
            return _not_git()
        cur = target if target.is_dir() else target.parent
    except OSError:
        return _not_git()

    for _ in range(MAX_ASCEND_DEPTH):
        dot_git = cur / ".git"
        try:
            if dot_git.is_dir():
                head_file = dot_git / "HEAD"
                if head_file.is_file():
                    return _parse_head_content(_read_small_text(head_file, 512), is_worktree=False)
                return _not_git()

            if dot_git.is_file():
                gitdir, is_worktree = _parse_gitdir_file(dot_git, cur)
                if gitdir is not None:
                    head_file = gitdir / "HEAD"
                    if head_file.is_file():
                        return _parse_head_content(
                            _read_small_text(head_file, 512),
                            is_worktree=is_worktree,
                        )
                return _not_git()
        except OSError:
            return _not_git()

        parent = cur.parent
        if parent == cur:
            break
        cur = parent

    return _not_git()


class GitBranchService:
    """Thread-safe Git branch resolver with bounded 5-second TTL memory cache."""

    def __init__(self, ttl_sec: float = CACHE_TTL_SEC, max_entries: int = MAX_CACHE_ENTRIES) -> None:
        self._ttl_sec = max(0.0, float(ttl_sec))
        self._max_entries = max(16, int(max_entries))
        self._lock = threading.RLock()
        self._cache: dict[str, tuple[float, dict[str, Any]]] = {}

    def resolve_one(self, raw_path: str, *, force: bool = False) -> dict[str, Any]:
        key = _normalize_cache_key(raw_path)
        if not key:
            return _not_git()

        now = time.monotonic()
        if not force and self._ttl_sec > 0.0:
            with self._lock:
                hit = self._cache.get(key)
                if hit is not None:
                    ts, val = hit
                    if now - ts < self._ttl_sec:
                        return dict(val)

        result = resolve_git_branch_uncached(raw_path)

        with self._lock:
            if len(self._cache) >= self._max_entries and key not in self._cache:
                # Evict expired entries first, then oldest inserted key
                expired = [k for k, (ts, _) in self._cache.items() if now - ts >= self._ttl_sec]
                for k in expired:
                    self._cache.pop(k, None)
                if len(self._cache) >= self._max_entries:
                    oldest_key = next(iter(self._cache))
                    self._cache.pop(oldest_key, None)
            self._cache[key] = (now, result)

        return dict(result)

    def resolve_batch(self, paths: list[str], *, force: bool = False) -> dict[str, dict[str, Any]]:
        out: dict[str, dict[str, Any]] = {}
        seen: set[str] = set()
        for item in paths or []:
            if not isinstance(item, str):
                continue
            if item in seen:
                continue
            seen.add(item)
            if len(seen) > MAX_BATCH_PATHS:
                break
            out[item] = self.resolve_one(item, force=force)
        return out

    def clear_cache(self) -> None:
        with self._lock:
            self._cache.clear()


class ResolveBatchReq(BaseModel):
    paths: list[str] = Field(default_factory=list)
    force: bool = False


def register(router: APIRouter, ctx: dict[str, Any]) -> None:
    svc = GitBranchService(ttl_sec=CACHE_TTL_SEC, max_entries=MAX_CACHE_ENTRIES)

    on_unload = ctx.get("on_unload")
    if callable(on_unload):
        on_unload(svc.clear_cache)

    @router.post("/resolve")
    def api_resolve_batch(body: ResolveBatchReq) -> dict[str, Any]:
        branches = svc.resolve_batch(body.paths, force=bool(body.force))
        return {"ok": True, "branches": branches}

    @router.get("/resolve")
    def api_resolve_single(
        path: str = Query(default=""),
        force: bool = Query(default=False),
    ) -> dict[str, Any]:
        if not path:
            return {"ok": True, "branches": {}}
        info = svc.resolve_one(path, force=bool(force))
        return {"ok": True, "branches": {path: info}}

"""Backend for Swarmunity Plugin: GitHub-Style Work Heatmap (work-heatmap) v1.1.0.

Runs isolated inside 3721 Web UI (`/api/plugin-api/work-heatmap/*`).
NEVER touches 3722 Swarm Daemon.
Aggregates 3 sources cleanly with 60s memory cache & graceful degradation:
  1. Notion engineering logs (`data/plugin_data/work-heatmap/notion_logs.json`)
  2. Full historical sessions: Swarmunity managed (`data/managed/*.json`) +
     local agy transcripts (`~/.gemini/antigravity-cli/brain/*`) +
     local Codex sessions (`~/.codex/sessions/**/*.jsonl`)
  3. Local Git commits discovered from managed session working directories & user config
Plus on-demand detail endpoints:
  - `GET /session-detail?kind=...&id=...`  (read full historical chat messages)
  - `GET /commit-detail?repo=...&hash=...` (read git commit stat + linked same-day sessions)
"""

from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime, timedelta
import io
import json
import os
from pathlib import Path
import re
import shutil
import subprocess

try:
    from compression import zstd as _stdlib_zstd  # Python 3.14+ PEP 784
except Exception:
    _stdlib_zstd = None  # type: ignore[assignment]

try:
    import zstandard as _zstandard  # Optional third-party fallback for Python < 3.14
except Exception:
    _zstandard = None  # type: ignore[assignment]

try:
    import pyzstd as _pyzstd  # Optional third-party fallback for Python < 3.14
except Exception:
    _pyzstd = None  # type: ignore[assignment]


def _iter_codex_lines(path: Path):
    """Stream UTF-8 lines from plain .jsonl or .jsonl.zst safely with minimal RAM."""
    if path.suffix == ".zst":
        if _stdlib_zstd is not None and hasattr(_stdlib_zstd, "open"):
            try:
                with _stdlib_zstd.open(path, "rt", encoding="utf-8", errors="ignore") as tf:
                    for line in tf:
                        yield line
                return
            except Exception:
                return
        if _zstandard is not None:
            try:
                dctx = _zstandard.ZstdDecompressor()
                with path.open("rb") as fh:
                    with dctx.stream_reader(fh, read_across_frames=True) as reader:
                        with io.TextIOWrapper(reader, encoding="utf-8", errors="ignore") as tf:
                            for line in tf:
                                yield line
                return
            except Exception:
                return
        if _pyzstd is not None and hasattr(_pyzstd, "open"):
            try:
                with _pyzstd.open(path, "rt", encoding="utf-8", errors="ignore") as tf:
                    for line in tf:
                        yield line
                return
            except Exception:
                return
        if shutil.which("zstd"):
            cflags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
            proc = None
            try:
                proc = subprocess.Popen(
                    ["zstd", "-dc", "--", str(path)],
                    stdout=subprocess.PIPE,
                    stderr=subprocess.DEVNULL,
                    creationflags=cflags,
                )
                if proc.stdout is not None:
                    with io.TextIOWrapper(proc.stdout, encoding="utf-8", errors="ignore") as tf:
                        for line in tf:
                            yield line
            except Exception:
                return
            finally:
                if proc is not None:
                    try:
                        proc.wait(timeout=3.0)
                    except Exception:
                        try:
                            proc.kill()
                        except Exception:
                            pass
            return
        return
    try:
        with path.open("r", encoding="utf-8", errors="ignore") as fp:
            for line in fp:
                yield line
    except Exception:
        return
import threading
import time
from typing import Any
import urllib.error
import urllib.request

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel


CACHE_TTL_SEC = 120.0
IDLE_EVICT_SEC = 180.0
MAX_GIT_REPOS = 40
GIT_TIMEOUT_SEC = 4.0
VALID_WEEKS = (16, 26, 52)
VALID_SOURCES = frozenset({"all", "notion", "swarm", "git"})

DEFAULT_CONFIG: dict[str, Any] = {
    "default_weeks": 52,
    "default_source": "all",
    "pin_home_card": False,
    "git_enabled": True,
    "git_only_mine": True,
    "git_authors": [],
    "git_repos": [],
    "notion_db_id": "",
    "notion_token": "",
}

_SKIP_SCAN_DIRS = frozenset(
    {
        "node_modules",
        ".venv",
        "venv",
        ".git",
        "Library",
        ".Trash",
        "Applications",
        "Movies",
        "Music",
        "Pictures",
        "Downloads",
        "Public",
        ".cache",
        ".npm",
        ".cargo",
        ".rustup",
        "__pycache__",
        "dist",
        "build",
        "dev-toolchain",
        ".hermes",
        ".openclaw",
        "Android",
        "Xcode",
    }
)

_NOISE_SESSION_RE = re.compile(
    r"(\[ZHONGLING_[A-Z0-9_]+\]|The following is a <SYSTEM_MESSAGE>|predict the user's most likely next message|"
    r"Return ONLY valid JSON|你是 Swarmunity 的|长效风格记忆|复盘提炼引擎|后台巡检|思维预测副驾|只输出\s*JSON)",
    re.I,
)
_SAFE_ID_RE = re.compile(r"^[A-Za-z0-9._:-]{4,120}$")
_SAFE_HASH_RE = re.compile(r"^[0-9a-fA-F]{6,40}$")


def _clean_prompt_text(raw: str) -> str:
    txt = str(raw or "")
    txt = re.sub(r"<ADDITIONAL_METADATA>[\s\S]*?</ADDITIONAL_METADATA>", "", txt)
    txt = re.sub(r"<USER_SETTINGS_CHANGE>[\s\S]*?</USER_SETTINGS_CHANGE>", "", txt)
    txt = re.sub(r"<CONTEXT_SUMMARY>[\s\S]*?</CONTEXT_SUMMARY>", "", txt)
    txt = re.sub(r"</?USER_REQUEST>", "", txt)
    txt = re.sub(r"</?SYSTEM_MESSAGE>", "", txt)
    return txt.strip()


def _parse_iso_to_local(ts_str: str) -> tuple[str, str]:
    raw = str(ts_str or "").strip()
    if not raw:
        return "", ""
    try:
        norm = raw.replace("Z", "+00:00")
        dt = datetime.fromisoformat(norm)
        if dt.tzinfo is not None:
            dt = dt.astimezone()
        return dt.strftime("%Y-%m-%d"), dt.strftime("%H:%M")
    except Exception:
        if len(raw) >= 10 and raw[4] == "-" and raw[7] == "-":
            return raw[:10], raw[11:16] if len(raw) >= 16 else ""
        return "", ""


def _find_git_root(path_str: str) -> Path | None:
    raw = str(path_str or "").strip()
    if not raw:
        return None
    try:
        p = Path(raw).expanduser()
        if not p.exists():
            return None
        cur = p if p.is_dir() else p.parent
        for _ in range(6):
            if (cur / ".git").exists():
                return cur.resolve()
            if cur.parent == cur:
                break
            cur = cur.parent
    except Exception:
        return None
    return None


def _mask_token(tok: str) -> str:
    s = str(tok or "").strip()
    if not s:
        return ""
    if len(s) <= 8:
        return "****"
    return f"{s[:4]}••••{s[-4:]}"


def _extract_notion_prop_text(prop: dict[str, Any] | None) -> str:
    if not isinstance(prop, dict):
        return ""
    ptype = prop.get("type")
    if ptype == "title":
        return "".join(str(x.get("plain_text") or "") for x in (prop.get("title") or [])).strip()
    if ptype == "rich_text":
        return "".join(str(x.get("plain_text") or "") for x in (prop.get("rich_text") or [])).strip()
    if ptype == "select":
        sel = prop.get("select")
        return str(sel.get("name") or "").strip() if isinstance(sel, dict) else ""
    if ptype == "status":
        st = prop.get("status")
        return str(st.get("name") or "").strip() if isinstance(st, dict) else ""
    if ptype == "multi_select":
        return " / ".join(
            str(x.get("name") or "").strip()
            for x in (prop.get("multi_select") or [])
            if isinstance(x, dict) and x.get("name")
        )
    if ptype == "date":
        dt = prop.get("date")
        return str(dt.get("start") or "")[:10] if isinstance(dt, dict) else ""
    return ""


def _extract_codex_text(content: Any) -> str:
    if isinstance(content, str):
        return content.strip()
    if isinstance(content, list):
        parts = []
        for blk in content:
            if isinstance(blk, dict):
                t = blk.get("text") or blk.get("input_text") or blk.get("output_text")
                if t:
                    parts.append(str(t))
        return "\n".join(parts).strip()
    return ""


class HeatmapService:
    def __init__(self, data_dir: Path, plugin_data_dir: Path) -> None:
        self._data_dir = data_dir
        self._plugin_data_dir = plugin_data_dir
        self._plugin_data_dir.mkdir(parents=True, exist_ok=True)
        self._cfg_path = self._plugin_data_dir / "config.json"
        self._notion_path = self._plugin_data_dir / "notion_logs.json"
        self._snapshot_path = self._plugin_data_dir / "heatmap_snapshot.json"
        self._lock = threading.RLock()
        self._config = self._load_config()
        self._cache_ts = 0.0
        self._last_access_ts = 0.0
        self._evict_timer: threading.Timer | None = None
        self._bg_refreshing = False
        self._cache_items: list[dict[str, Any]] = []
        self._cache_repos: dict[str, Path] = {}
        self._cache_codex_paths: dict[str, Path] = {}
        self._cache_notion_synced_at = ""

    def _read_disk_snapshot(self, weeks: int, source: str) -> dict[str, Any] | None:
        if not self._snapshot_path.is_file():
            return None
        try:
            raw = json.loads(self._snapshot_path.read_text(encoding="utf-8"))
            if not isinstance(raw, dict):
                return None
            if raw.get("end_date") != date.today().isoformat():
                return None
            if int(raw.get("weeks") or 0) != weeks or str(raw.get("source") or "") != source:
                return None
            raw["config"] = self.public_config()
            raw["stale_snapshot"] = True
            return raw
        except Exception:
            return None

    def _write_disk_snapshot(self, payload: dict[str, Any]) -> None:
        if payload.get("weeks") != 52 or payload.get("source") != "all":
            return
        try:
            tmp = self._snapshot_path.with_suffix(".tmp")
            tmp.write_text(json.dumps(payload, ensure_ascii=False) + "\n", encoding="utf-8")
            os.replace(tmp, self._snapshot_path)
        except Exception:
            pass

    def _trigger_bg_refresh(self) -> None:
        with self._lock:
            if self._bg_refreshing:
                return
            self._bg_refreshing = True

        def _worker() -> None:
            try:
                res = self.build_heatmap(weeks=52, source="all", force=True)
                self._write_disk_snapshot(res)
            except Exception:
                pass
            finally:
                with self._lock:
                    self._bg_refreshing = False

        t = threading.Thread(target=_worker, daemon=True)
        t.start()

    def _schedule_idle_evict_locked(self) -> None:
        self._last_access_ts = time.time()
        if self._evict_timer is not None:
            try:
                self._evict_timer.cancel()
            except Exception:
                pass
        t = threading.Timer(IDLE_EVICT_SEC, self._evict_if_idle)
        t.daemon = True
        self._evict_timer = t
        t.start()

    def _evict_if_idle(self) -> None:
        with self._lock:
            if time.time() - self._last_access_ts >= IDLE_EVICT_SEC - 1.0:
                self._cache_items = []
                self._cache_codex_paths = {}
                self._cache_ts = 0.0
                self._evict_timer = None

    def _load_config(self) -> dict[str, Any]:
        cfg = dict(DEFAULT_CONFIG)
        if self._cfg_path.is_file():
            try:
                raw = json.loads(self._cfg_path.read_text(encoding="utf-8"))
                if isinstance(raw, dict):
                    for k in DEFAULT_CONFIG:
                        if k in raw and raw[k] is not None:
                            cfg[k] = raw[k]
            except Exception:
                pass
        return cfg

    def _save_config_locked(self) -> None:
        tmp = self._cfg_path.with_suffix(".tmp")
        tmp.write_text(json.dumps(self._config, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        os.replace(tmp, self._cfg_path)

    def _detect_default_git_authors(self) -> list[str]:
        found: list[str] = []
        creationflags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
        for key in ("user.name", "user.email"):
            try:
                proc = subprocess.run(
                    ["git", "config", "--global", key],
                    capture_output=True,
                    text=True,
                    timeout=1.5,
                    creationflags=creationflags,
                )
                val = proc.stdout.strip()
                if val and val not in found:
                    found.append(val)
            except Exception:
                pass
        home_user = Path.home().name.strip()
        if home_user and len(home_user) >= 3 and home_user.lower() not in ("user", "admin", "root", "mac"):
            if all(home_user.lower() not in f.lower() for f in found):
                found.append(home_user)
        return found

    def _discover_local_git_repos(self, seed_repos: set[Path], extra_repos: list[str]) -> list[Path]:
        found: dict[str, Path] = {}
        for p in seed_repos:
            try:
                rp = p.resolve()
                found[str(rp)] = rp
            except Exception:
                pass
        for er in extra_repos:
            gr = _find_git_root(er)
            if gr:
                found[str(gr)] = gr

        scan_bases: list[tuple[Path, int]] = [
            (Path.home(), 2),
            (Path.home() / "Desktop", 3),
        ]
        vols = Path("/Volumes")
        if vols.is_dir():
            try:
                for v in vols.iterdir():
                    if not v.is_dir() or v.is_symlink() or v.name.startswith("."):
                        continue
                    scan_bases.append((v, 3))
            except Exception:
                pass

        for base, max_d in scan_bases:
            if not base.is_dir():
                continue
            try:
                for cur, dirs, _ in os.walk(base):
                    p = Path(cur)
                    try:
                        depth = len(p.relative_to(base).parts)
                    except Exception:
                        depth = 0
                    dirs[:] = [d for d in dirs if d not in _SKIP_SCAN_DIRS and not d.startswith(".")]
                    if (p / ".git").exists():
                        rp = p.resolve()
                        found[str(rp)] = rp
                        dirs[:] = []
                        continue
                    if depth >= max_d:
                        dirs[:] = []
            except Exception:
                continue

        # Sort so active Desktop / home repos come before backup volumes (dedup keeps primary repo name!)
        def _rank(p: Path) -> tuple[int, str]:
            s = str(p)
            if "备份" in s or "副本" in s or "HYX_WORK" in s:
                return (2, p.name.lower())
            if str(Path.home() / "Desktop") in s or str(self._data_dir.parent) in s:
                return (0, p.name.lower())
            return (1, p.name.lower())

        return sorted(found.values(), key=_rank)

    def public_config(self) -> dict[str, Any]:
        with self._lock:
            tok = str(self._config.get("notion_token") or "").strip()
            return {
                "default_weeks": int(self._config.get("default_weeks") or 52),
                "default_source": str(self._config.get("default_source") or "all"),
                "pin_home_card": bool(self._config.get("pin_home_card", False)),
                "git_enabled": bool(self._config.get("git_enabled", True)),
                "git_only_mine": bool(self._config.get("git_only_mine", True)),
                "git_authors": list(self._config.get("git_authors") or []),
                "detected_git_authors": self._detect_default_git_authors(),
                "git_repos": list(self._config.get("git_repos") or []),
                "notion_db_id": str(self._config.get("notion_db_id") or DEFAULT_CONFIG["notion_db_id"]),
                "has_notion_token": bool(tok),
                "notion_token_mask": _mask_token(tok),
                "notion_last_sync": self._cache_notion_synced_at or self._read_notion_synced_at(),
            }

    def patch_config(self, patch: dict[str, Any]) -> dict[str, Any]:
        with self._lock:
            if "default_weeks" in patch and patch["default_weeks"] is not None:
                w = int(patch["default_weeks"])
                if w not in VALID_WEEKS:
                    raise ValueError("default_weeks 仅支持 16 / 26 / 52")
                self._config["default_weeks"] = w
            if "default_source" in patch and patch["default_source"] is not None:
                src = str(patch["default_source"]).strip().lower()
                if src not in VALID_SOURCES:
                    raise ValueError("default_source 仅支持 all / notion / swarm / git")
                self._config["default_source"] = src
            if "pin_home_card" in patch and patch["pin_home_card"] is not None:
                self._config["pin_home_card"] = bool(patch["pin_home_card"])
            if "git_enabled" in patch and patch["git_enabled"] is not None:
                self._config["git_enabled"] = bool(patch["git_enabled"])
            if "git_only_mine" in patch and patch["git_only_mine"] is not None:
                self._config["git_only_mine"] = bool(patch["git_only_mine"])
            if "git_authors" in patch and patch["git_authors"] is not None:
                authors = [str(x).strip() for x in patch["git_authors"] if str(x).strip()][:12]
                self._config["git_authors"] = authors
            if "git_repos" in patch and patch["git_repos"] is not None:
                repos = [str(x).strip() for x in patch["git_repos"] if str(x).strip()][:20]
                self._config["git_repos"] = repos
            if "notion_db_id" in patch and patch["notion_db_id"] is not None:
                dbid = str(patch["notion_db_id"]).strip()[:80]
                if dbid:
                    self._config["notion_db_id"] = dbid
            if "notion_token" in patch and patch["notion_token"] is not None:
                self._config["notion_token"] = str(patch["notion_token"]).strip()[:200]
            self._save_config_locked()
            self._cache_ts = 0.0
            return self.public_config()

    def _read_notion_synced_at(self) -> str:
        if not self._notion_path.is_file():
            return ""
        try:
            raw = json.loads(self._notion_path.read_text(encoding="utf-8"))
            return str(raw.get("synced_at") or "")
        except Exception:
            return ""

    def _load_notion_items(self) -> tuple[list[dict[str, Any]], str]:
        if not self._notion_path.is_file():
            return [], ""
        try:
            raw = json.loads(self._notion_path.read_text(encoding="utf-8"))
            synced_at = str(raw.get("synced_at") or "")
            items_raw = raw.get("items") if isinstance(raw, dict) else []
            out: list[dict[str, Any]] = []
            for it in items_raw or []:
                if not isinstance(it, dict):
                    continue
                dt = str(it.get("date") or "").strip()[:10]
                if len(dt) != 10:
                    continue
                out.append(
                    {
                        "id": f"notion:{it.get('id') or it.get('url') or dt + '-' + str(it.get('title') or '')}",
                        "source": "notion",
                        "date": dt,
                        "time": "",
                        "title": str(it.get("title") or "未命名记录").strip(),
                        "summary": str(it.get("summary") or "").strip(),
                        "tag": str(it.get("module") or "工程流水").strip(),
                        "subtag": str(it.get("kind") or "").strip(),
                        "status": str(it.get("status") or "").strip(),
                        "meta": str(it.get("commit") or "").strip(),
                        "url": str(it.get("url") or "").strip(),
                    }
                )
            return out, synced_at
        except Exception:
            return [], ""

    def upsert_notion_items(self, incoming: list[dict[str, Any]], replace: bool = False) -> dict[str, Any]:
        with self._lock:
            existing_map: dict[str, dict[str, Any]] = {}
            if not replace and self._notion_path.is_file():
                try:
                    raw = json.loads(self._notion_path.read_text(encoding="utf-8"))
                    for it in raw.get("items") or []:
                        if isinstance(it, dict):
                            k = str(it.get("id") or it.get("url") or f"{it.get('date')}|{it.get('title')}")
                            existing_map[k] = it
                except Exception:
                    pass

            for it in incoming:
                if not isinstance(it, dict):
                    continue
                dt = str(it.get("date") or "").strip()[:10]
                title = str(it.get("title") or "").strip()
                if len(dt) != 10 or not title:
                    continue
                norm = {
                    "id": str(it.get("id") or "").strip() or (str(it.get("url") or "").split("/")[-1].split("?")[0]),
                    "date": dt,
                    "title": title[:160],
                    "module": str(it.get("module") or "").strip()[:48],
                    "kind": str(it.get("kind") or "").strip()[:48],
                    "status": str(it.get("status") or "").strip()[:48],
                    "summary": str(it.get("summary") or "").strip()[:400],
                    "commit": str(it.get("commit") or "").strip()[:180],
                    "url": str(it.get("url") or "").strip()[:260],
                }
                k = str(norm["id"] or norm["url"] or f"{dt}|{title}")
                existing_map[k] = norm

            merged = sorted(existing_map.values(), key=lambda x: (x.get("date") or "", x.get("title") or ""), reverse=True)
            synced_at = datetime.now().strftime("%Y-%m-%d %H:%M")
            payload = {"synced_at": synced_at, "source": "sync", "items": merged}
            tmp = self._notion_path.with_suffix(".tmp")
            tmp.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
            os.replace(tmp, self._notion_path)
            self._cache_notion_synced_at = synced_at
            self._cache_ts = 0.0
            return {"count": len(merged), "synced_at": synced_at}

    def pull_notion_via_api(self) -> dict[str, Any]:
        with self._lock:
            token = str(self._config.get("notion_token") or "").strip()
            db_id = str(self._config.get("notion_db_id") or DEFAULT_CONFIG["notion_db_id"]).strip()
        if not token:
            raise ValueError("尚未配置 Notion 集成令牌（ntn_...），请先在设置里填写令牌，或直接让助理帮你一键同步。")
        clean_db = db_id.replace("-", "")
        url = f"https://api.notion.com/v1/databases/{clean_db}/query"
        headers = {
            "Authorization": f"Bearer {token}",
            "Notion-Version": "2022-06-28",
            "Content-Type": "application/json",
        }
        collected: list[dict[str, Any]] = []
        cursor: str | None = None
        for _ in range(10):
            body: dict[str, Any] = {
                "page_size": 100,
                "sorts": [{"property": "解决日期", "direction": "descending"}],
            }
            if cursor:
                body["start_cursor"] = cursor
            req = urllib.request.Request(url, data=json.dumps(body).encode("utf-8"), headers=headers, method="POST")
            try:
                with urllib.request.urlopen(req, timeout=15) as resp:
                    payload = json.loads(resp.read().decode("utf-8"))
            except urllib.error.HTTPError as exc:
                detail = ""
                try:
                    detail = exc.read().decode("utf-8", errors="ignore")[:180]
                except Exception:
                    pass
                raise RuntimeError(f"Notion 接口返回 {exc.code}：{detail or exc.reason}") from exc
            except Exception as exc:
                raise RuntimeError(f"连接 Notion 失败：{exc}") from exc

            for row in payload.get("results") or []:
                props = row.get("properties") or {}
                dt = _extract_notion_prop_text(props.get("解决日期"))
                if not dt:
                    dt = str(row.get("created_time") or "")[:10]
                title = _extract_notion_prop_text(props.get("日志标题")) or _extract_notion_prop_text(props.get("名称"))
                if not dt or not title:
                    continue
                collected.append(
                    {
                        "id": str(row.get("id") or ""),
                        "date": dt,
                        "title": title,
                        "module": _extract_notion_prop_text(props.get("所属模块")),
                        "kind": _extract_notion_prop_text(props.get("问题类型")),
                        "status": _extract_notion_prop_text(props.get("状态")),
                        "summary": _extract_notion_prop_text(props.get("一句话结论")),
                        "commit": _extract_notion_prop_text(props.get("关联提交与备份")),
                        "url": str(row.get("url") or ""),
                    }
                )
            if not payload.get("has_more") or not payload.get("next_cursor"):
                break
            cursor = str(payload["next_cursor"])

        return self.upsert_notion_items(collected, replace=True)

    def _scan_historical_sessions(self) -> tuple[list[dict[str, Any]], set[Path], dict[str, Path]]:
        managed_dir = self._data_dir / "managed"
        items: list[dict[str, Any]] = []
        discovered_repos: set[Path] = set()
        codex_paths: dict[str, Path] = {}
        seen_session_ids: set[str] = set()

        sw_root = _find_git_root(str(self._data_dir.parent))
        if sw_root:
            discovered_repos.add(sw_root)

        # 1) Swarmunity managed sessions (richest titles & recaps)
        if managed_dir.is_dir():
            for f in managed_dir.glob("*.json"):
                try:
                    raw = json.loads(f.read_text(encoding="utf-8"))
                except Exception:
                    continue
                if not isinstance(raw, dict):
                    continue
                wid = str(raw.get("work_id") or f.stem).strip()
                seen_session_ids.add(wid)
                title = str(raw.get("title") or "").strip() or f"会话 {wid[:8]}"
                project = str(raw.get("project") or "").strip()
                cwd = str(raw.get("cwd") or "").strip()
                if cwd:
                    groot = _find_git_root(cwd)
                    if groot:
                        discovered_repos.add(groot)
                    if not project:
                        project = Path(cwd).name
                recap = str(
                    raw.get("recap_one_line") or raw.get("current_status_note") or raw.get("last_outcome") or ""
                ).strip()
                stage = str(raw.get("user_stage") or "active").strip()
                model = str(raw.get("model") or "").strip()
                stype = str(raw.get("source_type") or "agy").strip().lower()

                upd_date, upd_time = _parse_iso_to_local(str(raw.get("updated_at") or ""))
                cre_date, cre_time = _parse_iso_to_local(str(raw.get("created_at") or ""))
                main_date = upd_date or cre_date
                if not main_date:
                    continue

                items.append(
                    {
                        "id": f"swarm:{wid}:{main_date}",
                        "source": "swarm",
                        "date": main_date,
                        "time": upd_time or cre_time,
                        "title": title,
                        "summary": recap,
                        "tag": project or "Swarmunity",
                        "subtag": model or stype,
                        "status": stage,
                        "meta": wid,
                        "url": "",
                        "work_id": wid,
                        "session_id": wid,
                        "session_kind": "managed",
                    }
                )
                if cre_date and cre_date != main_date:
                    items.append(
                        {
                            "id": f"swarm-start:{wid}:{cre_date}",
                            "source": "swarm",
                            "date": cre_date,
                            "time": cre_time,
                            "title": f"开启任务：{title}",
                            "summary": recap,
                            "tag": project or "Swarmunity",
                            "subtag": model or stype,
                            "status": "created",
                            "meta": wid,
                            "url": "",
                            "work_id": wid,
                            "session_id": wid,
                            "session_kind": "managed",
                        }
                    )

        # 2) Historical agy transcripts (`~/.gemini/antigravity-cli/brain/<id>`)
        brain_root = Path.home() / ".gemini" / "antigravity-cli" / "brain"
        if brain_root.is_dir():
            for d in brain_root.iterdir():
                if not d.is_dir() or d.name in seen_session_ids:
                    continue
                tf = d / ".system_generated" / "logs" / "transcript.jsonl"
                if not tf.is_file():
                    continue
                try:
                    with tf.open("r", encoding="utf-8", errors="ignore") as fp:
                        first_line = fp.readline()
                    if not first_line:
                        continue
                    obj = json.loads(first_line)
                    if obj.get("type") != "USER_INPUT":
                        continue
                    raw_content = str(obj.get("content") or "")
                    if _NOISE_SESSION_RE.search(raw_content[:360]):
                        continue
                    clean_txt = _clean_prompt_text(raw_content)
                    if len(clean_txt) < 2:
                        continue
                    # Use transcript mtime for latest activity date, fallback to first step created_at
                    c_date, c_time = _parse_iso_to_local(str(obj.get("created_at") or ""))
                    if not c_date:
                        mtime_dt = datetime.fromtimestamp(tf.stat().st_mtime)
                        c_date, c_time = mtime_dt.strftime("%Y-%m-%d"), mtime_dt.strftime("%H:%M")
                    first_line_title = clean_txt.splitlines()[0].strip()
                    title = (first_line_title[:64] + "…") if len(first_line_title) > 64 else first_line_title
                    seen_session_ids.add(d.name)
                    items.append(
                        {
                            "id": f"agy:{d.name}",
                            "source": "swarm",
                            "date": c_date,
                            "time": c_time,
                            "title": title,
                            "summary": clean_txt.replace("\n", " ")[:120] if len(clean_txt) > 64 else "",
                            "tag": "历史 agy 会话",
                            "subtag": "agy",
                            "status": "archived",
                            "meta": d.name[:8],
                            "url": "",
                            "session_id": d.name,
                            "session_kind": "agy",
                        }
                    )
                except Exception:
                    continue

        # 3) Historical Codex sessions (`~/.codex/sessions` & `archived_sessions`, .jsonl & .jsonl.zst)
        codex_roots = [Path.home() / ".codex" / "sessions", Path.home() / ".codex" / "archived_sessions"]
        for codex_root in codex_roots:
            if not codex_root.is_dir():
                continue
            codex_files = list(codex_root.rglob("*.jsonl")) + list(codex_root.rglob("*.jsonl.zst"))
            for cf in codex_files:
                try:
                    sid = cf.name.removesuffix(".zst").removesuffix(".jsonl")
                    cwd = ""
                    c_date, c_time = "", ""
                    first_user = ""
                    if True:
                        for idx, ln in enumerate(_iter_codex_lines(cf)):
                            if idx > 80:
                                break
                            try:
                                obj = json.loads(ln)
                            except Exception:
                                continue
                            tp = obj.get("type")
                            payload = obj.get("payload") or {}
                            if tp == "session_meta":
                                cwd = str(payload.get("cwd") or "")
                                if payload.get("id"):
                                    sid = str(payload["id"])
                                d0, t0 = _parse_iso_to_local(str(obj.get("timestamp") or ""))
                                if d0:
                                    c_date, c_time = d0, t0
                            elif tp == "response_item" and payload.get("role") == "user" and not first_user:
                                utxt = _clean_prompt_text(_extract_codex_text(payload.get("content")))
                                if utxt and not _NOISE_SESSION_RE.search(utxt[:260]):
                                    first_user = utxt
                                    break
                    if not first_user:
                        continue
                    if not c_date:
                        mt = datetime.fromtimestamp(cf.stat().st_mtime)
                        c_date, c_time = mt.strftime("%Y-%m-%d"), mt.strftime("%H:%M")
                    if cwd:
                        gr = _find_git_root(cwd)
                        if gr:
                            discovered_repos.add(gr)
                    codex_paths[sid] = cf
                    if sid in seen_session_ids:
                        continue
                    seen_session_ids.add(sid)
                    proj = Path(cwd).name if cwd else "Codex"
                    line0 = first_user.splitlines()[0].strip()
                    title = (line0[:64] + "…") if len(line0) > 64 else line0
                    items.append(
                        {
                            "id": f"codex:{sid}",
                            "source": "swarm",
                            "date": c_date,
                            "time": c_time,
                            "title": title,
                            "summary": first_user.replace("\n", " ")[:120] if len(first_user) > 64 else "",
                            "tag": f"{proj} · Codex",
                            "subtag": "codex",
                            "status": "archived",
                            "meta": sid[:8],
                            "url": "",
                            "session_id": sid,
                            "session_kind": "codex",
                        }
                    )
                except Exception:
                    continue

        return items, discovered_repos, codex_paths

    def _scan_git_commits(
        self,
        repos: list[Path],
        only_mine: bool = True,
        extra_authors: list[str] | None = None,
        since_days: int = 370,
    ) -> tuple[list[dict[str, Any]], dict[str, Path]]:
        since_str = (date.today() - timedelta(days=since_days)).isoformat()
        items: list[dict[str, Any]] = []
        repo_map: dict[str, Path] = {}
        seen_hashes: set[str] = set()
        creationflags = getattr(subprocess, "CREATE_NO_WINDOW", 0)

        author_terms: list[str] = []
        if only_mine:
            for a in self._detect_default_git_authors() + list(extra_authors or []):
                clean_a = str(a or "").strip()
                if clean_a and clean_a not in author_terms:
                    author_terms.append(clean_a)

        def _scan_one(rp: Path) -> tuple[Path, list[tuple[str, str, str, str, str]]]:
            cmd = [
                "git",
                "-C",
                str(rp),
                "log",
                "--all",
                f"--since={since_str}",
                "--no-merges",
                "--date=format-local:%Y-%m-%d|%H:%M",
                "--pretty=format:%H%x1f%h%x1f%ad%x1f%an%x1f%s",
            ]
            if only_mine and author_terms:
                cmd.append("--regexp-ignore-case")
                for term in author_terms:
                    cmd.append(f"--author={term}")
            try:
                proc = subprocess.run(
                    cmd,
                    capture_output=True,
                    text=True,
                    timeout=GIT_TIMEOUT_SEC,
                    creationflags=creationflags,
                )
            except Exception:
                return rp, []
            if proc.returncode != 0 or not proc.stdout:
                return rp, []
            parsed: list[tuple[str, str, str, str, str]] = []
            for line in proc.stdout.splitlines():
                parts = line.split("\x1f")
                if len(parts) >= 5:
                    parsed.append((parts[0], parts[1], parts[2], parts[3], parts[4]))
            return rp, parsed

        target_repos = repos[:MAX_GIT_REPOS]
        results: list[tuple[Path, list[tuple[str, str, str, str, str]]]] = []
        if len(target_repos) > 1:
            with ThreadPoolExecutor(max_workers=min(6, len(target_repos))) as pool:
                results = list(pool.map(_scan_one, target_repos))
        else:
            results = [_scan_one(rp) for rp in target_repos]

        for rp, rows in results:
            name = rp.name
            repo_has_commits = False
            for full_h, short_h, dt_part, author, subject in rows:
                if full_h in seen_hashes:
                    continue
                seen_hashes.add(full_h)
                d_str, _, t_str = dt_part.partition("|")
                if len(d_str) != 10:
                    continue
                repo_has_commits = True
                items.append(
                    {
                        "id": f"git:{name}:{short_h}",
                        "source": "git",
                        "date": d_str,
                        "time": t_str,
                        "title": subject.strip() or short_h,
                        "summary": f"{name} · {short_h} · {author}",
                        "tag": name,
                        "subtag": short_h,
                        "status": "commit",
                        "meta": short_h,
                        "repo": name,
                        "hash": short_h,
                        "url": "",
                    }
                )
            if repo_has_commits and name not in repo_map:
                repo_map[name] = rp
        return items, repo_map

    def _collect_all(self, force: bool = False) -> tuple[list[dict[str, Any]], dict[str, Path], str]:
        now = time.time()
        with self._lock:
            self._schedule_idle_evict_locked()
            if not force and self._cache_ts > 0 and (now - self._cache_ts) < CACHE_TTL_SEC:
                return self._cache_items, self._cache_repos, self._cache_notion_synced_at
            git_enabled = bool(self._config.get("git_enabled", True))
            git_only_mine = bool(self._config.get("git_only_mine", True))
            git_authors = list(self._config.get("git_authors") or [])
            extra_repos = list(self._config.get("git_repos") or [])

        notion_items, synced_at = self._load_notion_items()
        swarm_items, discovered_repos, codex_paths = self._scan_historical_sessions()

        git_items: list[dict[str, Any]] = []
        repo_map: dict[str, Path] = {}
        if git_enabled:
            ordered_repos = self._discover_local_git_repos(discovered_repos, extra_repos)
            git_items, repo_map = self._scan_git_commits(
                ordered_repos,
                only_mine=git_only_mine,
                extra_authors=git_authors,
            )

        all_items = notion_items + swarm_items + git_items
        with self._lock:
            self._cache_items = all_items
            self._cache_repos = repo_map
            self._cache_codex_paths = codex_paths
            self._cache_notion_synced_at = synced_at
            self._cache_ts = now
            self._schedule_idle_evict_locked()
        return all_items, repo_map, synced_at

    def get_day_detail(self, target_date: str, source: str = "all") -> dict[str, Any]:
        ds = str(target_date or "").strip()[:10]
        if len(ds) != 10 or ds[4] != "-" or ds[7] != "-":
            raise ValueError("日期格式必须为 YYYY-MM-DD")
        src = source if source in VALID_SOURCES else "all"
        all_items, _, _ = self._collect_all(force=False)
        day_items = [
            it
            for it in all_items
            if it.get("date") == ds and (src == "all" or it.get("source") == src)
        ]
        src_rank = {"notion": 0, "swarm": 1, "git": 2}
        day_items.sort(
            key=lambda x: (
                src_rank.get(x.get("source", ""), 9),
                -(int((x.get("time") or "00:00").replace(":", "") or 0)),
            )
        )
        return {"ok": True, "date": ds, "source": src, "count": len(day_items), "items": day_items}

    def get_session_detail(self, kind: str, sid: str) -> dict[str, Any]:
        clean_id = str(sid or "").strip()
        clean_kind = str(kind or "").strip().lower()
        if not clean_id or not _SAFE_ID_RE.match(clean_id):
            raise ValueError("无效的会话 ID")

        all_items, _, _ = self._collect_all(force=False)

        title = f"会话 {clean_id[:8]}"
        project = ""
        model = ""
        summary = ""
        session_date = ""
        messages: list[dict[str, str]] = []

        # Load managed metadata if available
        managed_path = self._data_dir / "managed" / f"{clean_id}.json"
        if managed_path.is_file():
            try:
                m = json.loads(managed_path.read_text(encoding="utf-8"))
                title = str(m.get("title") or title)
                project = str(m.get("project") or (Path(m["cwd"]).name if m.get("cwd") else ""))
                model = str(m.get("model") or "")
                summary = str(m.get("recap_paragraph") or m.get("recap_one_line") or "")
                d0, _ = _parse_iso_to_local(str(m.get("updated_at") or m.get("created_at") or ""))
                session_date = d0
            except Exception:
                pass

        # Try reading agy transcript (both for `agy` and `managed` agy sessions)
        tf = Path.home() / ".gemini" / "antigravity-cli" / "brain" / clean_id / ".system_generated" / "logs" / "transcript.jsonl"
        if tf.is_file():
            try:
                with tf.open("r", encoding="utf-8", errors="ignore") as fp:
                    for ln in fp:
                        try:
                            obj = json.loads(ln)
                        except Exception:
                            continue
                        tp = obj.get("type")
                        d0, t0 = _parse_iso_to_local(str(obj.get("created_at") or ""))
                        if d0 and not session_date:
                            session_date = d0
                        if tp == "USER_INPUT":
                            txt = _clean_prompt_text(str(obj.get("content") or ""))
                            if txt and not _NOISE_SESSION_RE.search(txt[:260]):
                                messages.append({"role": "user", "time": t0, "text": txt[:2400]})
                                if title.startswith("会话 "):
                                    l0 = txt.splitlines()[0].strip()
                                    title = (l0[:64] + "…") if len(l0) > 64 else l0
                        elif tp == "PLANNER_RESPONSE":
                            if obj.get("model") and not model:
                                model = str(obj["model"])
                            txt = str(obj.get("content") or obj.get("response") or "").strip()
                            if txt:
                                messages.append({"role": "assistant", "time": t0, "text": txt[:2600]})
            except Exception:
                pass

        # Fallback to Codex JSONL if kind == codex or no messages yet
        if not messages:
            with self._lock:
                cf = self._cache_codex_paths.get(clean_id)
            if cf and cf.is_file():
                try:
                    if True:
                        for ln in _iter_codex_lines(cf):
                            try:
                                obj = json.loads(ln)
                            except Exception:
                                continue
                            tp = obj.get("type")
                            payload = obj.get("payload") or {}
                            d0, t0 = _parse_iso_to_local(str(obj.get("timestamp") or ""))
                            if d0 and not session_date:
                                session_date = d0
                            if tp == "session_meta" and payload.get("cwd") and not project:
                                project = Path(str(payload["cwd"])).name
                            elif tp == "response_item" and payload.get("role") in ("user", "assistant"):
                                role = str(payload["role"])
                                txt = _clean_prompt_text(_extract_codex_text(payload.get("content")))
                                if not txt:
                                    continue
                                if role == "user" and _NOISE_SESSION_RE.search(txt[:260]):
                                    continue
                                messages.append({"role": role, "time": t0, "text": txt[:2400]})
                                if role == "user" and title.startswith("会话 "):
                                    l0 = txt.splitlines()[0].strip()
                                    title = (l0[:64] + "…") if len(l0) > 64 else l0
                except Exception:
                    pass

        # Keep latest 80 messages for fast rendering
        total_msgs = len(messages)
        if total_msgs > 80:
            messages = messages[-80:]

        return {
            "ok": True,
            "id": clean_id,
            "kind": clean_kind or "agy",
            "title": title,
            "project": project or "本地会话",
            "model": model,
            "date": session_date,
            "summary": summary,
            "total_messages": total_msgs,
            "messages": messages,
        }

    def get_commit_detail(self, repo_name: str, commit_hash: str) -> dict[str, Any]:
        h = str(commit_hash or "").strip()
        if not _SAFE_HASH_RE.match(h):
            raise ValueError("无效的提交哈希")
        all_items, repo_map, _ = self._collect_all(force=False)
        rp = repo_map.get(repo_name)
        if not rp or not rp.exists():
            raise ValueError(f"未找到本地仓库：{repo_name}")

        creationflags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
        cmd = [
            "git",
            "-C",
            str(rp),
            "show",
            "--stat",
            "--date=format-local:%Y-%m-%d %H:%M",
            "--format=%H%x1f%h%x1f%an%x1f%ad%x1f%s%x1f%b%x1e",
            h,
        ]
        try:
            proc = subprocess.run(cmd, capture_output=True, text=True, timeout=GIT_TIMEOUT_SEC, creationflags=creationflags)
        except Exception as exc:
            raise RuntimeError(f"读取提交详情失败：{exc}") from exc
        if proc.returncode != 0:
            raise ValueError("未找到对应提交记录")

        head_part, _, stat_part = proc.stdout.partition("\x1e")
        parts = head_part.split("\x1f")
        full_h = parts[0].strip() if len(parts) > 0 else h
        short_h = parts[1].strip() if len(parts) > 1 else h
        author = parts[2].strip() if len(parts) > 2 else ""
        dt_str = parts[3].strip() if len(parts) > 3 else ""
        subject = parts[4].strip() if len(parts) > 4 else ""
        body_txt = parts[5].strip() if len(parts) > 5 else ""
        c_date = dt_str[:10]

        # Find related historical sessions from the exact same day (prioritize matching project/repo name)
        related: list[dict[str, Any]] = []
        seen_rel: set[str] = set()
        repo_low = repo_name.lower()
        for it in all_items:
            if it.get("source") != "swarm" or it.get("date") != c_date:
                continue
            sid = str(it.get("session_id") or "")
            if not sid or sid in seen_rel:
                continue
            seen_rel.add(sid)
            score = 0
            tag_low = str(it.get("tag") or "").lower()
            title_low = str(it.get("title") or "").lower()
            if repo_low in tag_low or repo_low in title_low:
                score += 2
            if it.get("session_kind") == "managed":
                score += 1
            related.append((score, it))
        related.sort(key=lambda x: (-x[0], x[1].get("time") or ""), reverse=False)
        related_sessions = [
            {
                "session_id": it.get("session_id"),
                "session_kind": it.get("session_kind"),
                "title": it.get("title"),
                "tag": it.get("tag"),
                "time": it.get("time"),
                "summary": it.get("summary"),
            }
            for _, it in related[:6]
        ]

        return {
            "ok": True,
            "repo": repo_name,
            "full_hash": full_h,
            "short_hash": short_h,
            "author": author,
            "datetime": dt_str,
            "date": c_date,
            "subject": subject,
            "body": body_txt,
            "stat": stat_part.strip()[:4000],
            "related_sessions": related_sessions,
        }

    def build_heatmap(self, weeks: int = 52, source: str = "all", force: bool = False) -> dict[str, Any]:
        w = weeks if weeks in VALID_WEEKS else 52
        src = source if source in VALID_SOURCES else "all"

        # Fast path: if RAM cache was evicted for low idle memory, serve tiny disk snapshot in <2ms
        # and warm fresh cache in background so clicking the heatmap NEVER blocks!
        if not force:
            with self._lock:
                has_ram = self._cache_ts > 0 and (time.time() - self._cache_ts) < CACHE_TTL_SEC
            if not has_ram:
                snap = self._read_disk_snapshot(w, src)
                if snap is not None:
                    self._trigger_bg_refresh()
                    return snap

        all_items, repo_map, _synced_at = self._collect_all(force=force)

        today = date.today()
        this_monday = today - timedelta(days=today.weekday())
        start_day = this_monday - timedelta(days=(w - 1) * 7)
        start_str = start_day.isoformat()
        today_str = today.isoformat()

        by_source_total = {"notion": 0, "swarm": 0, "git": 0}
        day_buckets: dict[str, dict[str, Any]] = {}

        for it in all_items:
            d_str = it.get("date") or ""
            if not d_str or d_str < start_str or d_str > today_str:
                continue
            it_src = it.get("source") or "notion"
            if it_src in by_source_total:
                by_source_total[it_src] += 1
            if src != "all" and it_src != src:
                continue
            b = day_buckets.get(d_str)
            if b is None:
                b = {"count": 0, "counts": {"notion": 0, "swarm": 0, "git": 0}, "items": []}
                day_buckets[d_str] = b
            b["count"] += 1
            if it_src in b["counts"]:
                b["counts"][it_src] += 1
            b["items"].append(it)

        src_rank = {"notion": 0, "swarm": 1, "git": 2}
        compact_days: dict[str, dict[str, Any]] = {}
        for d_str, b in day_buckets.items():
            b["items"].sort(
                key=lambda x: (
                    src_rank.get(x.get("source", ""), 9),
                    -(int((x.get("time") or "00:00").replace(":", "") or 0)),
                )
            )
            previews = [str(x.get("title") or "").strip()[:44] for x in b["items"][:2] if x.get("title")]
            compact_days[d_str] = {
                "count": b["count"],
                "counts": b["counts"],
                "preview": previews,
            }

        non_zero = sorted(b["count"] for b in compact_days.values() if b["count"] > 0)
        max_cnt = non_zero[-1] if non_zero else 0

        def _level(c: int) -> int:
            if c <= 0:
                return 0
            if max_cnt <= 4:
                return min(4, c)
            p25 = non_zero[int((len(non_zero) - 1) * 0.25)]
            p55 = non_zero[int((len(non_zero) - 1) * 0.55)]
            p82 = non_zero[int((len(non_zero) - 1) * 0.82)]
            q1 = max(1, p25)
            q2 = max(q1 + 1, p55)
            q3 = max(q2 + 1, p82)
            if c <= q1:
                return 1
            if c <= q2:
                return 2
            if c <= q3:
                return 3
            return 4

        for b in compact_days.values():
            b["level"] = _level(b["count"])

        longest_streak = 0
        run = 0
        cur_d = start_day
        peak_date = ""
        peak_count = 0
        while cur_d <= today:
            ds = cur_d.isoformat()
            cnt = compact_days.get(ds, {}).get("count", 0)
            if cnt > 0:
                run += 1
                if run > longest_streak:
                    longest_streak = run
                if cnt > peak_count:
                    peak_count = cnt
                    peak_date = ds
            else:
                run = 0
            cur_d += timedelta(days=1)

        current_streak = 0
        probe = today if compact_days.get(today_str, {}).get("count", 0) > 0 else today - timedelta(days=1)
        while probe >= start_day:
            if compact_days.get(probe.isoformat(), {}).get("count", 0) > 0:
                current_streak += 1
                probe -= timedelta(days=1)
            else:
                break

        total_filtered = sum(b["count"] for b in compact_days.values())
        res = {
            "ok": True,
            "weeks": w,
            "source": src,
            "start_date": start_str,
            "end_date": today_str,
            "summary": {
                "total": total_filtered,
                "active_days": len(compact_days),
                "today_count": compact_days.get(today_str, {}).get("count", 0),
                "current_streak": current_streak,
                "longest_streak": longest_streak,
                "peak_count": peak_count,
                "peak_date": peak_date,
                "by_source": by_source_total,
            },
            "days": compact_days,
            "repos": sorted(repo_map.keys(), key=str.lower),
            "config": self.public_config(),
        }
        self._write_disk_snapshot(res)
        return res


class ConfigPatchReq(BaseModel):
    default_weeks: int | None = None
    default_source: str | None = None
    pin_home_card: bool | None = None
    git_enabled: bool | None = None
    git_only_mine: bool | None = None
    git_authors: list[str] | None = None
    git_repos: list[str] | None = None
    notion_db_id: str | None = None
    notion_token: str | None = None


class SyncNotionReq(BaseModel):
    items: list[dict[str, Any]] | None = None
    replace: bool = False
    pull: bool = False


def register(router: APIRouter, ctx: dict[str, Any]) -> None:
    svc = HeatmapService(
        data_dir=Path(ctx["data_dir"]),
        plugin_data_dir=Path(ctx["plugin_data_dir"]),
    )

    @router.get("/heatmap")
    def api_get_heatmap(weeks: int = 52, source: str = "all", force: bool = False):
        return svc.build_heatmap(weeks=weeks, source=source, force=bool(force))

    @router.get("/day-detail")
    def api_day_detail(date: str = "", source: str = "all"):
        try:
            return svc.get_day_detail(target_date=date, source=source)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    @router.get("/session-detail")
    def api_session_detail(kind: str = "agy", id: str = ""):
        try:
            return svc.get_session_detail(kind=kind, sid=id)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    @router.get("/commit-detail")
    def api_commit_detail(repo: str = "", hash: str = ""):
        try:
            return svc.get_commit_detail(repo_name=repo, commit_hash=hash)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        except RuntimeError as exc:
            raise HTTPException(status_code=500, detail=str(exc)) from exc

    @router.get("/config")
    def api_get_config():
        return {"ok": True, "config": svc.public_config()}

    @router.patch("/config")
    def api_patch_config(body: ConfigPatchReq):
        try:
            cfg = svc.patch_config(body.model_dump(exclude_none=True))
            return {"ok": True, "config": cfg}
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    @router.post("/sync-notion")
    def api_sync_notion(body: SyncNotionReq):
        try:
            if body.pull:
                res = svc.pull_notion_via_api()
                return {"ok": True, **res}
            if body.items is not None:
                res = svc.upsert_notion_items(body.items, replace=bool(body.replace))
                return {"ok": True, **res}
            raise ValueError("请提供 items 数组，或传 pull=true 使用已配置的 Notion 令牌拉取")
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        except RuntimeError as exc:
            raise HTTPException(status_code=502, detail=str(exc)) from exc

"""Swarmunity Plugin Backend: AI Coding Roaming Journal (coding-journal) v1.3.0.

100% local, zero-telemetry, self-contained multi-engine aggregator mounted inside 3721 at
`/api/plugin-api/coding-journal/*`. Never touches 3722 Swarm Daemon.

Read-only local data sources (gracefully skipped when absent, deduplicated across dirs):
  - Antigravity (agy): `~/.gemini/antigravity-cli/brain` + `~/.gemini/antigravity/brain`
  - Codex: `~/.codex/sessions/**` + `~/.codex/archived_sessions/**` (.jsonl & .jsonl.zst)
  - Claude Code: `~/.claude/projects/**/*.jsonl` (deduped by message.id/requestId) + stats-cache fallback
  - OpenCode: `~/.local/share/opencode/opencode.db` + legacy `storage/message/**/*.json`
  - Kiro: `~/.kiro/sessions/**` (CLI json/jsonl & workspace session jsonl)
  - Pi Coding Agent: `~/.pi/agent/sessions/**/*.jsonl`
  - Gemini CLI: `~/.gemini/tmp/*/chats/*.json`
  - Cursor: `~/.cursor/ai-tracking/ai-code-tracking.db` (genuine requests/sessions, zero fake tokens)
  - GitHub Copilot: `~/.copilot/session-state/**/*.jsonl` (genuine requests/tokens, zero fake tokens)
  - Local incremental session ledger (`data/plugin_data/coding-journal/session_ledger_v1.json`)
  - Swarmunity managed sessions (`data/managed/*.json` + `data/managed_sessions.json`)
  - Local Git repositories discovered from managed sessions (lightweight timeout-protected)
  - Local assistant brand name (`data/brand_config.json` / `data/brand.json`)
"""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import date, datetime, timedelta, timezone
import io
import json
import os
from pathlib import Path
import re
import sqlite3
import subprocess
import threading
import time
from typing import Any, Callable, Dict, Iterable, List, Optional, Set, Tuple
from urllib.parse import quote

from fastapi import APIRouter
from pydantic import BaseModel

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

import shutil

MEM_CACHE_TTL_SEC = 180.0
DISK_CACHE_TTL_SEC = 6 * 3600.0
IDLE_EVICT_SEC = 180.0
MAX_GIT_REPOS = 24
GIT_TIMEOUT_SEC = 3.0
TOTAL_STAGES = 9

_VALID_RANGES = ("year", "month", "30d")
_WEEKDAY_LABELS = ("周一", "周二", "周三", "周四", "周五", "周六", "周日")
_MASKED_ASSISTANT_NAME = "助理"
_MASKED_NODE_NAME = "本地旅人"
LEDGER_FILENAME = "session_ledger_v1.json"
_LEDGER_LOCK = threading.RLock()
_MASKED_PROJECT_NAMES = (
    "项目 Alpha",
    "项目 Beta",
    "项目 Gamma",
    "项目 Delta",
    "项目 Epsilon",
    "项目 Zeta",
    "项目 Eta",
    "项目 Theta",
)

# Public API list-price estimates in USD per 1M tokens:
# (uncached_input, cache_read, output, cache_write)
_MODEL_PRICE_RULES: List[Tuple[re.Pattern, Tuple[float, float, float, float]]] = [
    (re.compile(r"(neon|orchestrator|gemini.*pro)", re.I), (1.25, 0.3125, 10.00, 1.25)),
    (re.compile(r"(carbon|hydrogen|flash|gemini.*lite)", re.I), (0.30, 0.075, 2.50, 0.30)),
    (re.compile(r"claude.*opus.*(4[._-]?[56]|5)", re.I), (5.00, 0.50, 25.00, 6.25)),
    (re.compile(r"claude.*opus|\bopus\b", re.I), (15.00, 1.50, 75.00, 18.75)),
    (re.compile(r"claude.*sonnet|\bsonnet\b", re.I), (3.00, 0.30, 15.00, 3.75)),
    (re.compile(r"claude.*haiku|\bhaiku\b", re.I), (0.80, 0.08, 4.00, 1.00)),
    (re.compile(r"(gpt-?5.*mini|gpt-?4o-?mini|o[134]-?mini|nano)", re.I), (0.25, 0.025, 2.00, 0.25)),
    (re.compile(r"(codex|gpt-?5|gpt-?6|gpt-?4\.1|gpt-?4o|\bo3\b)", re.I), (2.50, 0.25, 10.00, 2.50)),
    (re.compile(r"deepseek.*(r1|reasoner)", re.I), (0.55, 0.14, 2.19, 0.55)),
    (re.compile(r"deepseek", re.I), (0.27, 0.07, 1.10, 0.27)),
    (re.compile(r"\bglm", re.I), (0.60, 0.12, 2.20, 0.60)),
    (re.compile(r"(qwen|kimi|minimax)", re.I), (0.50, 0.10, 2.00, 0.50)),
]
_DEFAULT_PRICE = (1.50, 0.30, 6.00, 1.50)

_ENGINE_LABELS = {
    "agy": "agy",
    "codex": "Codex",
    "claude": "Claude Code",
    "opencode": "OpenCode",
    "kiro": "Kiro",
    "pi": "Pi",
    "gemini_cli": "Gemini CLI",
    "cursor": "Cursor",
    "copilot": "Copilot",
}


def get_model_pricing(model: str) -> Tuple[float, float, float, float]:
    clean = str(model or "").strip()
    if clean:
        for pat, rates in _MODEL_PRICE_RULES:
            if pat.search(clean):
                return rates
    return _DEFAULT_PRICE


def estimate_token_value(
    input_tokens: int,
    cache_read_tokens: int,
    output_tokens: int,
    cache_write_tokens: int,
    model: str,
) -> Tuple[float, float]:
    p_in, p_cread, p_out, p_cwrite = get_model_pricing(model)
    inp = max(0, int(input_tokens))
    cread = max(0, int(cache_read_tokens))
    out = max(0, int(output_tokens))
    cwrite = max(0, int(cache_write_tokens))
    est_usd = (inp * p_in + cread * p_cread + cwrite * p_cwrite + out * p_out) / 1_000_000.0
    saved_usd = max(0.0, (cread * max(0.0, p_in - p_cread)) / 1_000_000.0)
    return est_usd, saved_usd


def format_model_label(engine: str, model: str) -> str:
    raw = str(model or "").strip()
    if not raw or raw.endswith("-default"):
        return _ENGINE_LABELS.get(engine, engine or "Unknown")
    low = raw.lower()
    if engine == "agy":
        m = re.match(r"^gemini-(\d+(?:\.\d+)?)-([a-z]+)-([a-z]+)$", low)
        if m:
            tier = m.group(2).capitalize()
            effort = "XHigh" if m.group(3) == "xhigh" else m.group(3).capitalize()
            return f"Gemini {tier} ({effort})"
        m2 = re.match(r"^claude-([a-z]+)-(\d+)-(\d+)-([a-z]+)$", low)
        if m2:
            return f"Claude {m2.group(1).capitalize()} {m2.group(2)}.{m2.group(3)}"
        return raw
    short = raw.split("/", 1)[-1] if "/" in raw else raw
    if short.lower().startswith("auto-"):
        short = short[5:]
    if engine == "codex" and short.lower().startswith("gpt-"):
        short = "GPT-" + short[4:]
    return short


def parse_dt_utc(raw: Any) -> Optional[datetime]:
    if raw is None or raw == "":
        return None
    if isinstance(raw, (int, float)):
        ts = float(raw)
        if ts > 1e12:
            ts /= 1000.0
        if ts <= 0:
            return None
        try:
            return datetime.fromtimestamp(ts, tz=timezone.utc)
        except Exception:
            return None
    s = str(raw).strip()
    if not s:
        return None
    if s.endswith("Z"):
        s = s[:-1] + "+00:00"
    try:
        dt = datetime.fromisoformat(s)
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return dt.astimezone(timezone.utc)
    except Exception:
        return None


def resolve_time_window(
    range_key: str,
    year: Optional[int] = None,
    now_local: Optional[datetime] = None,
) -> Tuple[str, int, datetime, datetime, str]:
    now = now_local or datetime.now().astimezone()
    rk = str(range_key or "year").strip().lower()
    if rk not in _VALID_RANGES:
        rk = "year"
    target_year = int(year) if year and 2020 <= int(year) <= 2099 else now.year

    if rk == "month":
        start_local = now.replace(day=1, hour=0, minute=0, second=0, microsecond=0)
        end_local = now
        label = f"{now.year} 年 {now.month} 月"
        return rk, now.year, start_local, end_local, label

    if rk == "30d":
        start_local = (now - timedelta(days=29)).replace(hour=0, minute=0, second=0, microsecond=0)
        end_local = now
        label = "近 30 天"
        return rk, now.year, start_local, end_local, label

    start_local = now.replace(year=target_year, month=1, day=1, hour=0, minute=0, second=0, microsecond=0)
    if target_year == now.year:
        end_local = now
    else:
        end_local = now.replace(year=target_year, month=12, day=31, hour=23, minute=59, second=59, microsecond=999999)
    label = f"{target_year} 年度"
    return rk, target_year, start_local, end_local, label


# ==================== Path Resolvers (Zero Hardcoded User Paths) ====================
def resolve_agy_brain_dirs(override: Optional[Path] = None) -> List[Path]:
    if override is not None:
        return [Path(override)]
    dirs: List[Path] = []
    app_data = os.environ.get("AGY_APP_DATA_DIR", "").strip()
    if app_data:
        p = Path(app_data).expanduser()
        dirs.append(p if p.name == "brain" else (p / "brain"))
    agy_home = os.environ.get("ZHONGLING_AGY_HOME", "").strip()
    if agy_home:
        p = Path(agy_home).expanduser()
        dirs.append(p if p.name == "brain" else (p / "brain"))
    if not dirs:
        dirs.append(Path.home() / ".gemini" / "antigravity-cli" / "brain")
        dirs.append(Path.home() / ".gemini" / "antigravity" / "brain")
    # Deduplicate resolved paths
    out: List[Path] = []
    seen: Set[str] = set()
    for d in dirs:
        key = str(d)
        if key not in seen:
            seen.add(key)
            out.append(d)
    return out


def resolve_codex_roots(override: Optional[Path] = None) -> List[Path]:
    if override is not None:
        p = Path(override)
        # If override is sessions dir, also check sibling archived_sessions
        roots = [p]
        sib = p.parent / "archived_sessions"
        if p.name == "sessions" and sib.is_dir():
            roots.append(sib)
        return roots
    codex_home = os.environ.get("CODEX_HOME", "").strip()
    base = Path(codex_home).expanduser() if codex_home else (Path.home() / ".codex")
    return [base / "sessions", base / "archived_sessions"]


def resolve_claude_home(override: Optional[Path] = None) -> Path:
    if override is not None:
        return Path(override)
    env = os.environ.get("CLAUDE_CONFIG_DIR", "").strip()
    if env:
        return Path(env).expanduser()
    return Path.home() / ".claude"


def resolve_opencode_dir(override: Optional[Path] = None) -> Tuple[Path, Path]:
    if override is not None:
        p = Path(override)
        if p.is_file() or p.suffix == ".db":
            return p, p.parent / "storage"
        return p / "opencode.db", p / "storage"
    env_db = os.environ.get("OPENCODE_DB_PATH", "").strip()
    if env_db:
        p = Path(env_db).expanduser()
        return p, p.parent / "storage"
    xdg = os.environ.get("XDG_DATA_HOME", "").strip()
    if xdg:
        base = Path(xdg).expanduser() / "opencode"
        if base.exists():
            return base / "opencode.db", base / "storage"
    home_base = Path.home() / ".local" / "share" / "opencode"
    if home_base.exists() or os.name != "nt":
        return home_base / "opencode.db", home_base / "storage"
    local_app = os.environ.get("LOCALAPPDATA", "").strip()
    if local_app:
        win_base = Path(local_app) / "opencode"
        if win_base.exists():
            return win_base / "opencode.db", win_base / "storage"
    return home_base / "opencode.db", home_base / "storage"


def resolve_kiro_sessions_dir(override: Optional[Path] = None) -> Path:
    if override is not None:
        return Path(override)
    kiro_home = os.environ.get("KIRO_HOME", "").strip()
    if kiro_home:
        p = Path(kiro_home).expanduser()
        return p if p.name == "sessions" else (p / "sessions")
    return Path.home() / ".kiro" / "sessions"


def resolve_pi_sessions_dir(override: Optional[Path] = None) -> Path:
    if override is not None:
        return Path(override)
    pi_home = os.environ.get("PI_AGENT_DIR", "").strip()
    if pi_home:
        p = Path(pi_home).expanduser()
        return p if p.name == "sessions" else (p / "sessions")
    return Path.home() / ".pi" / "agent" / "sessions"


def resolve_gemini_cli_tmp_dir(override: Optional[Path] = None) -> Path:
    if override is not None:
        return Path(override)
    return Path.home() / ".gemini" / "tmp"


def resolve_cursor_tracking_dir(override: Optional[Path] = None) -> Path:
    if override is not None:
        return Path(override)
    return Path.home() / ".cursor" / "ai-tracking"


def resolve_copilot_dir(override: Optional[Path] = None) -> Path:
    if override is not None:
        return Path(override)
    return Path.home() / ".copilot"


def _detect_zstd_backend() -> str:
    """Return active zstd streaming backend name, or '' if none available."""
    if _stdlib_zstd is not None and hasattr(_stdlib_zstd, "open"):
        return "stdlib"
    if _zstandard is not None:
        return "zstandard"
    if _pyzstd is not None and hasattr(_pyzstd, "open"):
        return "pyzstd"
    if shutil.which("zstd"):
        return "cli"
    return ""


def _iter_jsonl_lines(path: Path) -> Iterable[str]:
    """Stream UTF-8 lines from plain .jsonl or .jsonl.zst without loading whole file into RAM."""
    if path.suffix == ".zst":
        if _stdlib_zstd is not None and hasattr(_stdlib_zstd, "open"):
            try:
                with _stdlib_zstd.open(path, "rt", encoding="utf-8", errors="replace") as tf:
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
                        with io.TextIOWrapper(reader, encoding="utf-8", errors="replace") as tf:
                            for line in tf:
                                yield line
                return
            except Exception:
                return
        if _pyzstd is not None and hasattr(_pyzstd, "open"):
            try:
                with _pyzstd.open(path, "rt", encoding="utf-8", errors="replace") as tf:
                    for line in tf:
                        yield line
                return
            except Exception:
                return
        if shutil.which("zstd"):
            cflags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
            proc: Optional[subprocess.Popen] = None
            try:
                proc = subprocess.Popen(
                    ["zstd", "-dc", "--", str(path)],
                    stdout=subprocess.PIPE,
                    stderr=subprocess.DEVNULL,
                    creationflags=cflags,
                )
                if proc.stdout is not None:
                    with io.TextIOWrapper(proc.stdout, encoding="utf-8", errors="replace") as tf:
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
        with path.open("r", encoding="utf-8", errors="replace") as fh:
            for line in fh:
                yield line
    except Exception:
        return


def compute_streaks(active_dates: Set[str], end_iso: str) -> Tuple[int, int]:
    """Compute (longest_streak, current_streak) from a set of YYYY-MM-DD strings."""
    if not active_dates:
        return 0, 0
    parsed: List[date] = []
    for ds in active_dates:
        try:
            parsed.append(date.fromisoformat(ds))
        except ValueError:
            continue
    if not parsed:
        return 0, 0
    parsed = sorted(set(parsed))

    longest = 1
    cur = 1
    for i in range(1, len(parsed)):
        if (parsed[i] - parsed[i - 1]).days == 1:
            cur += 1
            if cur > longest:
                longest = cur
        else:
            cur = 1

    try:
        end_d = date.fromisoformat(end_iso)
    except ValueError:
        end_d = parsed[-1]

    date_set = set(parsed)
    cur_streak = 0
    cursor = end_d
    if cursor not in date_set and (cursor - timedelta(days=1)) in date_set:
        cursor = cursor - timedelta(days=1)
    while cursor in date_set:
        cur_streak += 1
        cursor = cursor - timedelta(days=1)

    return longest, cur_streak


def _find_git_root(path_str: str) -> Optional[Path]:
    raw = str(path_str or "").strip()
    if not raw:
        return None
    try:
        p = Path(raw).expanduser()
        if not p.exists():
            return None
        cur = p if p.is_dir() else p.parent
        for _ in range(5):
            if (cur / ".git").exists():
                return cur.resolve()
            if cur.parent == cur:
                break
            cur = cur.parent
    except Exception:
        return None
    return None


@dataclass
class _EngineStats:
    engine: str
    input_tokens: int = 0
    cache_read_tokens: int = 0
    cache_write_tokens: int = 0
    output_tokens: int = 0
    requests: int = 0
    tool_calls: int = 0
    credits: float = 0.0
    reported_cost_usd: float = 0.0
    est_usd: float = 0.0
    saved_usd: float = 0.0
    sessions: Set[str] = field(default_factory=set)

    @property
    def total_tokens(self) -> int:
        return self.input_tokens + self.cache_read_tokens + self.cache_write_tokens + self.output_tokens


@dataclass
class _ModelStats:
    engine: str
    model: str
    input_tokens: int = 0
    cache_read_tokens: int = 0
    cache_write_tokens: int = 0
    output_tokens: int = 0
    requests: int = 0
    reported_cost_usd: float = 0.0
    est_usd: float = 0.0
    saved_usd: float = 0.0

    @property
    def total_tokens(self) -> int:
        return self.input_tokens + self.cache_read_tokens + self.cache_write_tokens + self.output_tokens


@dataclass
class _SessionRecord:
    engine: str
    session_id: str
    source: str = "live"
    first_ts: Optional[int] = None
    last_ts: Optional[int] = None
    project: str = ""
    cwd: str = ""
    days: Dict[str, Dict[str, Any]] = field(default_factory=dict)


def _new_day_bucket() -> Dict[str, Any]:
    return {
        "in": 0,
        "cr": 0,
        "cw": 0,
        "out": 0,
        "req": 0,
        "tc": 0,
        "cred": 0.0,
        "rcost": 0.0,
        "est": 0.0,
        "saved": 0.0,
        "hours": {},
        "models": {},
        "latest_late": "",
        "latest_any": "",
    }


def _hhmm_to_late_score(hhmm: str) -> int:
    try:
        hh, mm = hhmm.split(":", 1)
        h = int(hh)
        m = int(mm)
        if 0 <= h < 6 and 0 <= m < 60:
            return h * 60 + m
    except Exception:
        pass
    return -1


def _hhmm_to_any_score(hhmm: str) -> int:
    try:
        hh, mm = hhmm.split(":", 1)
        h = int(hh)
        m = int(mm)
        if 0 <= h < 24 and 0 <= m < 60:
            return ((h - 6) % 24) * 60 + m
    except Exception:
        pass
    return -1


def _load_session_ledger(ledger_path: Path) -> Dict[str, Any]:
    if not ledger_path.is_file():
        return {"version": 1, "updated_at": "", "sessions": {}}
    try:
        raw = json.loads(ledger_path.read_text(encoding="utf-8", errors="replace"))
        if isinstance(raw, dict) and isinstance(raw.get("sessions"), dict):
            return {
                "version": 1,
                "updated_at": str(raw.get("updated_at") or ""),
                "sessions": raw["sessions"],
            }
    except Exception:
        pass
    return {"version": 1, "updated_at": "", "sessions": {}}


def _save_session_ledger(ledger_path: Path, ledger: Dict[str, Any]) -> None:
    try:
        ledger_path.parent.mkdir(parents=True, exist_ok=True)
        tmp_name = f"{ledger_path.name}.tmp.{os.getpid()}.{threading.get_ident()}"
        tmp_path = ledger_path.with_name(tmp_name)
        tmp_path.write_text(json.dumps(ledger, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
        os.replace(tmp_path, ledger_path)
    except Exception:
        pass


def _finalize_day_bucket(raw: Dict[str, Any]) -> Dict[str, Any]:
    hours_out: Dict[str, List[int]] = {}
    if isinstance(raw.get("hours"), dict):
        for hk, hv in raw["hours"].items():
            if isinstance(hv, (list, tuple)) and len(hv) >= 2:
                hours_out[str(hk)] = [int(hv[0] or 0), int(hv[1] or 0)]
    models_out: Dict[str, List[Any]] = {}
    if isinstance(raw.get("models"), dict):
        for mk, mv in raw["models"].items():
            if isinstance(mv, (list, tuple)) and len(mv) >= 6:
                models_out[str(mk)] = [
                    int(mv[0] or 0),
                    int(mv[1] or 0),
                    int(mv[2] or 0),
                    int(mv[3] or 0),
                    int(mv[4] or 0),
                    round(float(mv[5] or 0.0), 6),
                ]
    return {
        "in": int(raw.get("in") or 0),
        "cr": int(raw.get("cr") or 0),
        "cw": int(raw.get("cw") or 0),
        "out": int(raw.get("out") or 0),
        "req": int(raw.get("req") or 0),
        "tc": int(raw.get("tc") or 0),
        "cred": round(float(raw.get("cred") or 0.0), 6),
        "rcost": round(float(raw.get("rcost") or 0.0), 6),
        "est": round(float(raw.get("est") or 0.0), 6),
        "saved": round(float(raw.get("saved") or 0.0), 6),
        "hours": hours_out,
        "models": models_out,
        "latest_late": str(raw.get("latest_late") or ""),
        "latest_any": str(raw.get("latest_any") or ""),
    }


def _recompute_ledger_entry_summary(entry: Dict[str, Any]) -> None:
    tot_in = tot_cr = tot_cw = tot_out = tot_req = tot_tc = 0
    tot_cred = tot_rcost = tot_est = tot_saved = 0.0
    hours_agg: Dict[str, List[int]] = {}
    models_agg: Dict[str, List[Any]] = {}
    days = entry.get("days") if isinstance(entry.get("days"), dict) else {}
    for drec in days.values():
        if not isinstance(drec, dict):
            continue
        tot_in += int(drec.get("in") or 0)
        tot_cr += int(drec.get("cr") or 0)
        tot_cw += int(drec.get("cw") or 0)
        tot_out += int(drec.get("out") or 0)
        tot_req += int(drec.get("req") or 0)
        tot_tc += int(drec.get("tc") or 0)
        tot_cred += float(drec.get("cred") or 0.0)
        tot_rcost += float(drec.get("rcost") or 0.0)
        tot_est += float(drec.get("est") or 0.0)
        tot_saved += float(drec.get("saved") or 0.0)
        dh = drec.get("hours")
        if isinstance(dh, dict):
            for hk, hv in dh.items():
                if isinstance(hv, (list, tuple)) and len(hv) >= 2:
                    cur = hours_agg.get(hk)
                    if cur is None:
                        hours_agg[hk] = [int(hv[0] or 0), int(hv[1] or 0)]
                    else:
                        cur[0] += int(hv[0] or 0)
                        cur[1] += int(hv[1] or 0)
        dm = drec.get("models")
        if isinstance(dm, dict):
            for mk, mv in dm.items():
                if isinstance(mv, (list, tuple)) and len(mv) >= 6:
                    cur_m = models_agg.get(mk)
                    if cur_m is None:
                        models_agg[mk] = [
                            int(mv[0] or 0),
                            int(mv[1] or 0),
                            int(mv[2] or 0),
                            int(mv[3] or 0),
                            int(mv[4] or 0),
                            round(float(mv[5] or 0.0), 6),
                        ]
                    else:
                        cur_m[0] += int(mv[0] or 0)
                        cur_m[1] += int(mv[1] or 0)
                        cur_m[2] += int(mv[2] or 0)
                        cur_m[3] += int(mv[3] or 0)
                        cur_m[4] += int(mv[4] or 0)
                        cur_m[5] = round(float(cur_m[5]) + float(mv[5] or 0.0), 6)
    entry["totals"] = {
        "in": tot_in,
        "cr": tot_cr,
        "cw": tot_cw,
        "out": tot_out,
        "tokens": tot_in + tot_cr + tot_cw + tot_out,
        "req": tot_req,
        "tc": tot_tc,
        "cred": round(tot_cred, 6),
        "rcost": round(tot_rcost, 6),
        "est": round(tot_est, 6),
        "saved": round(tot_saved, 6),
    }
    entry["hours"] = hours_agg
    entry["models"] = models_agg


def _get_ledger_codex_live_sids(ledger: Dict[str, Any], start_iso: str, end_iso: str) -> Set[str]:
    """Return Codex session_ids already preserved in ledger with richer 'live' records in this window."""
    out: Set[str] = set()
    sessions = ledger.get("sessions")
    if not isinstance(sessions, dict):
        return out
    for entry in sessions.values():
        if not isinstance(entry, dict):
            continue
        if entry.get("engine") != "codex" or entry.get("source") != "live":
            continue
        sid = str(entry.get("session_id") or "").strip()
        days = entry.get("days")
        if not sid or not isinstance(days, dict):
            continue
        for day_iso in days.keys():
            if day_iso != "_undated" and start_iso <= day_iso <= end_iso:
                out.add(sid)
                break
    return out


@dataclass
class _JournalAccum:
    local_tz: Any
    engines: Dict[str, _EngineStats] = field(default_factory=dict)
    models: Dict[Tuple[str, str], _ModelStats] = field(default_factory=dict)
    daily: Dict[str, Dict[str, int]] = field(default_factory=dict)
    hourly_req: List[int] = field(default_factory=lambda: [0] * 24)
    hourly_tok: List[int] = field(default_factory=lambda: [0] * 24)
    latest_late_dt: Optional[datetime] = None
    latest_late_score: int = -1
    latest_any_dt: Optional[datetime] = None
    latest_any_score: int = -1
    source_status: Dict[str, Dict[str, Any]] = field(default_factory=dict)
    session_records: Dict[Tuple[str, str], _SessionRecord] = field(default_factory=dict)
    active_scan_keys: Set[Tuple[str, str]] = field(default_factory=set)

    def add_turn(
        self,
        *,
        engine: str,
        model: str,
        sid: str,
        dt_utc: Optional[datetime],
        inp: int = 0,
        cread: int = 0,
        cwrite: int = 0,
        out: int = 0,
        requests: int = 1,
        tool_calls: int = 0,
        credits: float = 0.0,
        reported_cost: float = 0.0,
        has_time_of_day: bool = True,
        source: str = "live",
        cwd: str = "",
        project: str = "",
    ) -> None:
        inp = max(0, int(inp))
        cread = max(0, int(cread))
        cwrite = max(0, int(cwrite))
        out = max(0, int(out))
        tot = inp + cread + cwrite + out
        req = max(0, int(requests))
        tc = max(0, int(tool_calls))
        cr = max(0.0, float(credits))
        rcost = max(0.0, float(reported_cost))

        if tot <= 0 and req <= 0 and tc <= 0 and cr <= 0.0:
            return

        clean_model = str(model or "").strip() or f"{engine}-default"
        est_usd, saved_usd = estimate_token_value(inp, cread, out, cwrite, clean_model)
        if rcost > 0.0 and est_usd == 0.0:
            est_usd = rcost

        es = self.engines.setdefault(engine, _EngineStats(engine=engine))
        es.input_tokens += inp
        es.cache_read_tokens += cread
        es.cache_write_tokens += cwrite
        es.output_tokens += out
        es.requests += req
        es.tool_calls += tc
        es.credits += cr
        es.reported_cost_usd += rcost
        es.est_usd += est_usd
        es.saved_usd += saved_usd
        if sid:
            es.sessions.add(sid)

        if tot > 0:
            mk = (engine, clean_model)
            ms = self.models.get(mk)
            if ms is None:
                ms = _ModelStats(engine=engine, model=clean_model)
                self.models[mk] = ms
            ms.input_tokens += inp
            ms.cache_read_tokens += cread
            ms.cache_write_tokens += cwrite
            ms.output_tokens += out
            ms.requests += req
            ms.reported_cost_usd += rcost
            ms.est_usd += est_usd
            ms.saved_usd += saved_usd

        day_iso = "_undated"
        hr_idx = -1
        hhmm = ""
        req_inc = max(1, req) if (tot > 0 or req > 0) else 0
        if dt_utc is not None:
            dt_loc = dt_utc.astimezone(self.local_tz)
            day_iso = dt_loc.strftime("%Y-%m-%d")
            drec = self.daily.get(day_iso)
            if drec is None:
                drec = {"tokens": 0, "requests": 0}
                self.daily[day_iso] = drec
            drec["tokens"] += tot
            drec["requests"] += req_inc

            if has_time_of_day:
                hr = dt_loc.hour
                hr_idx = hr
                hhmm = dt_loc.strftime("%H:%M")
                self.hourly_req[hr] += req_inc
                self.hourly_tok[hr] += tot

                mins = hr * 60 + dt_loc.minute
                if 0 <= hr < 6 and mins > self.latest_late_score:
                    self.latest_late_score = mins
                    self.latest_late_dt = dt_loc
                shifted = ((hr - 6) % 24) * 60 + dt_loc.minute
                if shifted > self.latest_any_score:
                    self.latest_any_score = shifted
                    self.latest_any_dt = dt_loc

        # Track compact per-session record for local incremental ledger
        if sid:
            skey = (engine, sid)
            self.active_scan_keys.add(skey)
            srec = self.session_records.get(skey)
            if srec is None:
                srec = _SessionRecord(engine=engine, session_id=sid, source=source)
                self.session_records[skey] = srec
            elif source == "live":
                srec.source = "live"
            if cwd and not srec.cwd:
                srec.cwd = cwd
            if project and not srec.project:
                srec.project = project
            if dt_utc is not None:
                ts_int = int(dt_utc.timestamp())
                if srec.first_ts is None or ts_int < srec.first_ts:
                    srec.first_ts = ts_int
                if srec.last_ts is None or ts_int > srec.last_ts:
                    srec.last_ts = ts_int
            db = srec.days.get(day_iso)
            if db is None:
                db = _new_day_bucket()
                srec.days[day_iso] = db
            db["in"] += inp
            db["cr"] += cread
            db["cw"] += cwrite
            db["out"] += out
            db["req"] += req
            db["tc"] += tc
            db["cred"] += cr
            db["rcost"] += rcost
            db["est"] += est_usd
            db["saved"] += saved_usd
            if tot > 0:
                mb = db["models"].get(clean_model)
                if mb is None:
                    db["models"][clean_model] = [inp, cread, cwrite, out, req, rcost]
                else:
                    mb[0] += inp
                    mb[1] += cread
                    mb[2] += cwrite
                    mb[3] += out
                    mb[4] += req
                    mb[5] += rcost
            if hr_idx >= 0 and (tot > 0 or req_inc > 0):
                hkey = str(hr_idx)
                hb = db["hours"].get(hkey)
                if hb is None:
                    db["hours"][hkey] = [req_inc, tot]
                else:
                    hb[0] += req_inc
                    hb[1] += tot
                if hhmm:
                    if 0 <= hr_idx < 6:
                        if _hhmm_to_late_score(hhmm) > _hhmm_to_late_score(db["latest_late"]):
                            db["latest_late"] = hhmm
                    if _hhmm_to_any_score(hhmm) > _hhmm_to_any_score(db["latest_any"]):
                        db["latest_any"] = hhmm

    def replay_ledger_day(self, engine: str, sid: str, day_iso: str, drec: Dict[str, Any]) -> bool:
        if not isinstance(drec, dict):
            return False
        inp = max(0, int(drec.get("in") or 0))
        cread = max(0, int(drec.get("cr") or 0))
        cwrite = max(0, int(drec.get("cw") or 0))
        out = max(0, int(drec.get("out") or 0))
        tot = inp + cread + cwrite + out
        req = max(0, int(drec.get("req") or 0))
        tc = max(0, int(drec.get("tc") or 0))
        cr = max(0.0, float(drec.get("cred") or 0.0))
        rcost = max(0.0, float(drec.get("rcost") or 0.0))
        est_usd = max(0.0, float(drec.get("est") or 0.0))
        saved_usd = max(0.0, float(drec.get("saved") or 0.0))
        if tot <= 0 and req <= 0 and tc <= 0 and cr <= 0.0:
            return False

        es = self.engines.setdefault(engine, _EngineStats(engine=engine))
        es.input_tokens += inp
        es.cache_read_tokens += cread
        es.cache_write_tokens += cwrite
        es.output_tokens += out
        es.requests += req
        es.tool_calls += tc
        es.credits += cr
        es.reported_cost_usd += rcost
        es.est_usd += est_usd
        es.saved_usd += saved_usd
        if sid:
            es.sessions.add(sid)

        d_models = drec.get("models")
        if isinstance(d_models, dict):
            for mod_name, mv in d_models.items():
                if not isinstance(mv, (list, tuple)) or len(mv) < 6:
                    continue
                m_in = max(0, int(mv[0] or 0))
                m_cr = max(0, int(mv[1] or 0))
                m_cw = max(0, int(mv[2] or 0))
                m_out = max(0, int(mv[3] or 0))
                m_req = max(0, int(mv[4] or 0))
                m_rcost = max(0.0, float(mv[5] or 0.0))
                if (m_in + m_cr + m_cw + m_out) <= 0:
                    continue
                m_est, m_saved = estimate_token_value(m_in, m_cr, m_out, m_cw, mod_name)
                if m_rcost > 0.0 and m_est == 0.0:
                    m_est = m_rcost
                mk = (engine, str(mod_name))
                ms = self.models.get(mk)
                if ms is None:
                    ms = _ModelStats(engine=engine, model=str(mod_name))
                    self.models[mk] = ms
                ms.input_tokens += m_in
                ms.cache_read_tokens += m_cr
                ms.cache_write_tokens += m_cw
                ms.output_tokens += m_out
                ms.requests += m_req
                ms.reported_cost_usd += m_rcost
                ms.est_usd += m_est
                ms.saved_usd += m_saved

        if day_iso and day_iso != "_undated":
            req_inc = max(1, req) if (tot > 0 or req > 0) else 0
            day_row = self.daily.get(day_iso)
            if day_row is None:
                day_row = {"tokens": 0, "requests": 0}
                self.daily[day_iso] = day_row
            day_row["tokens"] += tot
            day_row["requests"] += req_inc

            d_hours = drec.get("hours")
            if isinstance(d_hours, dict):
                for hk, hv in d_hours.items():
                    try:
                        hr = int(hk)
                    except (TypeError, ValueError):
                        continue
                    if 0 <= hr < 24 and isinstance(hv, (list, tuple)) and len(hv) >= 2:
                        self.hourly_req[hr] += max(0, int(hv[0] or 0))
                        self.hourly_tok[hr] += max(0, int(hv[1] or 0))

            for fld, is_late in (("latest_late", True), ("latest_any", False)):
                hhmm = str(drec.get(fld) or "").strip()
                if not hhmm:
                    continue
                score = _hhmm_to_late_score(hhmm) if is_late else _hhmm_to_any_score(hhmm)
                if score < 0:
                    continue
                try:
                    d_obj = date.fromisoformat(day_iso)
                    hh_s, mm_s = hhmm.split(":", 1)
                    dt_loc = datetime(
                        d_obj.year, d_obj.month, d_obj.day,
                        int(hh_s), int(mm_s),
                        tzinfo=self.local_tz,
                    )
                    if is_late and score > self.latest_late_score:
                        self.latest_late_score = score
                        self.latest_late_dt = dt_loc
                    elif not is_late and score > self.latest_any_score:
                        self.latest_any_score = score
                        self.latest_any_dt = dt_loc
                except Exception:
                    pass
        return True


def _sync_and_replay_ledger(
    *,
    ledger_path: Optional[Path],
    ledger: Dict[str, Any],
    acc: _JournalAccum,
    start_iso: str,
    end_iso: str,
    start_ts: float,
    end_ts: float,
    sid_meta: Dict[str, Tuple[str, str]],
) -> Tuple[int, int]:
    """Upsert active live sessions into local ledger (preserving out-of-window days),
    then replay deleted sessions whose days fall inside [start_iso, end_iso] with 0 double-counting.
    Returns (ledger_archived_sessions, ledger_total_sessions).
    """
    sessions = ledger.setdefault("sessions", {})
    changed = False

    # 1. Upsert live-scanned sessions (present disk scans always take precedence for in-window days)
    for (engine, sid), srec in acc.session_records.items():
        if sid in sid_meta:
            m_proj, m_cwd = sid_meta[sid]
            if m_proj and not srec.project:
                srec.project = m_proj
            if m_cwd and not srec.cwd:
                srec.cwd = m_cwd
        if srec.cwd and not srec.project:
            try:
                srec.project = Path(srec.cwd).name
            except Exception:
                pass

        key = f"{engine}::{sid}"
        existing = sessions.get(key) if isinstance(sessions.get(key), dict) else None
        existing_days = existing.get("days") if (existing and isinstance(existing.get("days"), dict)) else {}
        existing_src = str(existing.get("source") or "") if existing else ""

        merged_days: Dict[str, Dict[str, Any]] = {}
        # Preserve days outside current query window so month/30d scans never truncate year history
        for d_iso, d_val in existing_days.items():
            if d_iso == "_undated" or d_iso < start_iso or d_iso > end_iso:
                if isinstance(d_val, dict):
                    merged_days[d_iso] = _finalize_day_bucket(d_val)
            elif existing_src == "live" and srec.source != "live":
                # Do not downgrade richer live turn records with coarse sqlite approximations
                if isinstance(d_val, dict):
                    merged_days[d_iso] = _finalize_day_bucket(d_val)

        for d_iso, d_val in srec.days.items():
            if existing_src == "live" and srec.source != "live" and d_iso in merged_days:
                continue
            merged_days[d_iso] = _finalize_day_bucket(d_val)

        first_ts = srec.first_ts
        last_ts = srec.last_ts
        if existing:
            ex_f = existing.get("first_ts")
            ex_l = existing.get("last_ts")
            if isinstance(ex_f, (int, float)) and (first_ts is None or int(ex_f) < first_ts):
                first_ts = int(ex_f)
            if isinstance(ex_l, (int, float)) and (last_ts is None or int(ex_l) > last_ts):
                last_ts = int(ex_l)

        new_entry: Dict[str, Any] = {
            "engine": engine,
            "session_id": sid,
            "source": "live" if (srec.source == "live" or existing_src == "live") else srec.source,
            "first_ts": first_ts,
            "last_ts": last_ts,
            "project": srec.project or (str(existing.get("project") or "") if existing else ""),
            "cwd": srec.cwd or (str(existing.get("cwd") or "") if existing else ""),
            "days": merged_days,
        }
        _recompute_ledger_entry_summary(new_entry)
        if existing != new_entry:
            sessions[key] = new_entry
            changed = True

    # 2. Replay deleted/archived sessions (present in ledger, absent from active_scan_keys)
    archived_sessions = 0
    for entry in sessions.values():
        if not isinstance(entry, dict):
            continue
        engine = str(entry.get("engine") or "").strip()
        sid = str(entry.get("session_id") or "").strip()
        if not engine or not sid:
            continue
        if (engine, sid) in acc.active_scan_keys:
            continue
        days = entry.get("days")
        if not isinstance(days, dict):
            continue
        replayed_any = False
        for d_iso, d_val in days.items():
            if d_iso == "_undated":
                fts = entry.get("first_ts")
                lts = entry.get("last_ts")
                if lts is None and fts is None:
                    continue
                if lts is not None and float(lts) < start_ts:
                    continue
                if fts is not None and float(fts) > end_ts:
                    continue
            else:
                if d_iso < start_iso or d_iso > end_iso:
                    continue
            if acc.replay_ledger_day(engine, sid, d_iso, d_val):
                replayed_any = True
        if replayed_any:
            archived_sessions += 1

    # 3. Atomic persist when changed or file does not yet exist
    if ledger_path is not None and (changed or not ledger_path.is_file()):
        ledger["updated_at"] = datetime.now().astimezone().isoformat(timespec="seconds")
        _save_session_ledger(ledger_path, ledger)

    return archived_sessions, len(sessions)


# ==================== Engine 1: Antigravity (CLI + Desktop, deduped by session_id) ====================
def _scan_agy(acc: _JournalAccum, brain_dirs: List[Path], start_utc: datetime, end_utc: datetime) -> None:
    start_ts = start_utc.timestamp()
    seen_sids: Set[str] = set()
    scanned = 0
    any_dir = False

    for bdir in brain_dirs:
        if not bdir.is_dir():
            continue
        any_dir = True
        try:
            for entry in bdir.iterdir():
                if not entry.is_dir():
                    continue
                sid = entry.name
                if sid in seen_sids:
                    continue
                tf = entry / ".system_generated" / "logs" / "transcript.jsonl"
                try:
                    st = tf.stat()
                except OSError:
                    continue
                if st.st_mtime < (start_ts - 60.0):
                    continue
                seen_sids.add(sid)
                scanned += 1
                try:
                    with tf.open("r", encoding="utf-8", errors="replace") as fh:
                        for raw_line in fh:
                            line = raw_line.strip()
                            if not line or not line.startswith("{"):
                                continue
                            if (
                                '"input_tokens"' not in line
                                and '"output_tokens"' not in line
                                and '"cache_read_tokens"' not in line
                                and '"tool_calls"' not in line
                            ):
                                continue
                            try:
                                d = json.loads(line)
                            except json.JSONDecodeError:
                                continue
                            if not isinstance(d, dict):
                                continue
                            dt = parse_dt_utc(d.get("created_at") or d.get("timestamp"))
                            if dt is not None and (dt < start_utc or dt > end_utc):
                                continue
                            inp = int(d.get("input_tokens") or 0)
                            cread = int(d.get("cache_read_tokens") or 0)
                            cwrite = int(d.get("cache_write_tokens") or 0)
                            out = int(d.get("output_tokens") or 0)
                            tc = d.get("tool_calls")
                            tc_count = len(tc) if isinstance(tc, list) else 0
                            if inp <= 0 and cread <= 0 and out <= 0 and cwrite <= 0 and tc_count <= 0:
                                continue
                            model = str(d.get("model") or "gemini-default").strip()
                            acc.add_turn(
                                engine="agy",
                                model=model,
                                sid=sid,
                                dt_utc=dt,
                                inp=inp,
                                cread=cread,
                                cwrite=cwrite,
                                out=out,
                                requests=1 if (inp > 0 or cread > 0 or out > 0) else 0,
                                tool_calls=tc_count,
                            )
                except Exception:
                    continue
        except Exception:
            continue

    acc.source_status["agy"] = {"ok": any_dir, "files": scanned}


# ==================== Engine 2: Codex (sessions + archived_sessions .jsonl/.zst, deduped) ====================
def _iter_codex_files(roots: List[Path], start_utc: datetime) -> List[Path]:
    start_ts = start_utc.timestamp()
    min_day = (start_utc - timedelta(days=1)).strftime("%Y/%m/%d")
    out: List[Path] = []
    for root in roots:
        if not root.is_dir():
            continue
        is_archive = root.name == "archived_sessions"
        try:
            for item in root.iterdir():
                if item.is_file():
                    if item.suffix == ".jsonl" or item.name.endswith(".jsonl.zst"):
                        try:
                            if not is_archive and item.stat().st_mtime < (start_ts - 60.0):
                                continue
                        except OSError:
                            continue
                        out.append(item)
                    continue
                if not item.is_dir() or not item.name.isdigit():
                    continue
                for mdir in item.iterdir():
                    if not mdir.is_dir() or not mdir.name.isdigit():
                        continue
                    for ddir in mdir.iterdir():
                        if not ddir.is_dir() or not ddir.name.isdigit():
                            continue
                        day_key = f"{item.name}/{mdir.name.zfill(2)}/{ddir.name.zfill(2)}"
                        if day_key < min_day:
                            try:
                                if ddir.stat().st_mtime < (start_ts - 60.0):
                                    continue
                            except OSError:
                                continue
                        for jf in ddir.iterdir():
                            if not jf.is_file():
                                continue
                            if not (jf.suffix == ".jsonl" or jf.name.endswith(".jsonl.zst")):
                                continue
                            try:
                                if jf.stat().st_mtime >= (start_ts - 60.0):
                                    out.append(jf)
                            except OSError:
                                continue
        except Exception:
            continue
    return out


def _fallback_codex_sqlite(
    acc: _JournalAccum,
    codex_home: Path,
    seen_sids: Set[str],
    start_utc: datetime,
    end_utc: datetime,
) -> int:
    """When .jsonl.zst cannot be decoded (no zstd backend), fall back to ~/.codex/state_*.sqlite threads."""
    if not codex_home.is_dir():
        return 0
    dbs = sorted(
        (p for p in codex_home.glob("state_*.sqlite") if p.is_file()),
        key=lambda p: p.stat().st_mtime,
        reverse=True,
    )
    if not dbs:
        return 0
    db_path = dbs[0]
    quoted_db = quote(str(db_path.resolve()), safe="/:\\")
    uri = f"file:{quoted_db}?mode=ro"
    conn: Optional[sqlite3.Connection] = None
    added = 0
    try:
        conn = sqlite3.connect(uri, uri=True, timeout=2.0)
        conn.row_factory = sqlite3.Row
        cur = conn.cursor()
        cols = {str(r[1]) for r in cur.execute("PRAGMA table_info(threads)").fetchall()}
        if "id" not in cols or "tokens_used" not in cols:
            return 0
        sel = ["id", "tokens_used"]
        for opt in ("created_at", "updated_at", "model"):
            if opt in cols:
                sel.append(opt)
        rows = cur.execute(f"SELECT {', '.join(sel)} FROM threads WHERE tokens_used > 0").fetchall()
        for r in rows:
            sid = str(r["id"] or "").strip()
            if not sid or sid in seen_sids:
                continue
            try:
                tok = int(r["tokens_used"] or 0)
            except Exception:
                tok = 0
            if tok <= 0:
                continue
            ts_raw = r["updated_at"] if "updated_at" in cols and r["updated_at"] else (r["created_at"] if "created_at" in cols else None)
            dt_utc: Optional[datetime] = None
            if isinstance(ts_raw, (int, float)) and ts_raw > 0:
                sec = float(ts_raw) / 1000.0 if ts_raw > 1e12 else float(ts_raw)
                dt_utc = datetime.fromtimestamp(sec, tz=timezone.utc)
            elif isinstance(ts_raw, str):
                dt_utc = parse_dt_utc(ts_raw)
            if dt_utc is None or not (start_utc <= dt_utc <= end_utc):
                continue
            model = str(r["model"] or "codex-default").strip() if "model" in cols else "codex-default"
            # state_*.sqlite stores total tokens_used without input/cache/output split; approximate conservatively
            est_out = int(tok * 0.03)
            est_cread = int(tok * 0.85)
            est_inp = max(0, tok - est_out - est_cread)
            acc.add_turn(
                engine="codex",
                model=model or "codex-default",
                sid=sid,
                dt_utc=dt_utc,
                inp=est_inp,
                cread=est_cread,
                cwrite=0,
                out=est_out,
                requests=1,
                tool_calls=0,
                has_time_of_day=False,
                source="codex_sqlite",
            )
            seen_sids.add(sid)
            added += 1
    except Exception:
        return added
    finally:
        if conn is not None:
            try:
                conn.close()
            except Exception:
                pass
    return added


def _scan_codex(
    acc: _JournalAccum,
    roots: List[Path],
    start_utc: datetime,
    end_utc: datetime,
    ledger_live_sids: Optional[Set[str]] = None,
) -> None:
    codex_home = roots[0].parent if roots else (Path.home() / ".codex")
    has_roots = any(r.is_dir() for r in roots)
    has_state_db = codex_home.is_dir() and any(codex_home.glob("state_*.sqlite"))
    if not has_roots and not has_state_db:
        acc.source_status["codex"] = {"ok": False, "files": 0}
        return
    files = _iter_codex_files(roots, start_utc) if has_roots else []
    seen_sids: Set[str] = set()
    scanned = 0
    zstd_backend = _detect_zstd_backend()
    zst_total = 0
    zst_decoded = 0
    zst_skipped = 0

    for jf in files:
        is_zst = jf.suffix == ".zst"
        if is_zst:
            zst_total += 1
            if not zstd_backend:
                zst_skipped += 1
                continue
        sid = jf.name.removesuffix(".zst").removesuffix(".jsonl")
        cur_model = "codex-default"
        session_cwd = ""
        prev_total: Optional[Tuple[int, int, int, int]] = None
        pending_tools = 0
        # Buffer turns for this file so we can skip cleanly if session_id was already counted
        file_turns: List[Dict[str, Any]] = []
        dup_sid = False

        for raw_line in _iter_jsonl_lines(jf):
            line = raw_line.strip()
            if not line or not line.startswith("{"):
                continue
            if (
                '"token_count"' not in line
                and '"session_meta"' not in line
                and '"turn_context"' not in line
                and '"world_state"' not in line
                and '"token_usage_record"' not in line
                and '"function_call"' not in line
                and '"custom_tool_call"' not in line
            ):
                continue
            try:
                d = json.loads(line)
            except json.JSONDecodeError:
                continue
            if not isinstance(d, dict):
                continue
            etype = str(d.get("type") or "")
            payload = d.get("payload") or {}
            if not isinstance(payload, dict):
                continue

            if etype == "session_meta":
                msid = str(payload.get("session_id") or payload.get("id") or "").strip()
                if msid:
                    sid = msid
                mcwd = str(payload.get("cwd") or "").strip()
                if mcwd and not session_cwd:
                    session_cwd = mcwd
                if sid in seen_sids:
                    dup_sid = True
                    break
                continue
            if etype == "turn_context":
                m = str(payload.get("model") or "").strip()
                if m:
                    cur_model = m
                continue
            if etype == "world_state":
                cm = ((payload.get("state") or {}).get("collaboration_mode") or {})
                if isinstance(cm, dict) and cm.get("model"):
                    cur_model = str(cm["model"]).strip()
                continue
            if etype == "token_usage_record":
                m = str(payload.get("model") or "").strip()
                if m:
                    cur_model = m
                continue

            dt = parse_dt_utc(d.get("timestamp") or payload.get("timestamp"))
            in_win = dt is None or (start_utc <= dt <= end_utc)

            if etype == "response_item":
                ptype = str(payload.get("type") or "")
                if ptype in ("function_call", "custom_tool_call", "web_search_call") and in_win:
                    pending_tools += 1
                continue

            if etype == "event_msg" and payload.get("type") == "token_count":
                info = payload.get("info")
                if not isinstance(info, dict):
                    continue
                tot = info.get("total_token_usage")
                last = info.get("last_token_usage")
                d_in = d_cached = d_cwrite = d_out = 0
                if isinstance(tot, dict):
                    cur_tot = (
                        int(tot.get("input_tokens") or 0),
                        int(tot.get("cached_input_tokens") or 0),
                        int(tot.get("cache_write_input_tokens") or 0),
                        int(tot.get("output_tokens") or 0),
                    )
                    if prev_total == cur_tot:
                        continue
                    if prev_total is not None and all(cur_tot[i] >= prev_total[i] for i in range(4)):
                        d_in = cur_tot[0] - prev_total[0]
                        d_cached = cur_tot[1] - prev_total[1]
                        d_cwrite = cur_tot[2] - prev_total[2]
                        d_out = cur_tot[3] - prev_total[3]
                    elif isinstance(last, dict):
                        d_in = int(last.get("input_tokens") or 0)
                        d_cached = int(last.get("cached_input_tokens") or 0)
                        d_cwrite = int(last.get("cache_write_input_tokens") or 0)
                        d_out = int(last.get("output_tokens") or 0)
                    else:
                        d_in, d_cached, d_cwrite, d_out = cur_tot
                    prev_total = cur_tot
                elif isinstance(last, dict):
                    d_in = int(last.get("input_tokens") or 0)
                    d_cached = int(last.get("cached_input_tokens") or 0)
                    d_cwrite = int(last.get("cache_write_input_tokens") or 0)
                    d_out = int(last.get("output_tokens") or 0)
                else:
                    continue

                if not in_win or (d_in + d_cached + d_cwrite + d_out) <= 0:
                    continue
                file_turns.append({
                    "model": cur_model,
                    "dt": dt,
                    "inp": max(0, d_in - d_cached),
                    "cread": max(0, d_cached),
                    "cwrite": max(0, d_cwrite),
                    "out": max(0, d_out),
                    "tools": pending_tools,
                })
                pending_tools = 0

        if dup_sid or sid in seen_sids:
            continue
        seen_sids.add(sid)
        scanned += 1
        if is_zst:
            zst_decoded += 1
        for ft in file_turns:
            acc.add_turn(
                engine="codex",
                model=ft["model"],
                sid=sid,
                dt_utc=ft["dt"],
                inp=ft["inp"],
                cread=ft["cread"],
                cwrite=ft["cwrite"],
                out=ft["out"],
                requests=1,
                tool_calls=ft["tools"],
                cwd=session_cwd,
            )

    codex_home = roots[0].parent if roots else (Path.home() / ".codex")
    # Reconcile against state_*.sqlite while skipping both live-scanned sids and deleted sids already
    # preserved in the local incremental ledger with richer 'live' records (0 double counting)
    sqlite_skip_sids = set(seen_sids)
    if ledger_live_sids:
        sqlite_skip_sids.update(ledger_live_sids)
    sqlite_fallback = _fallback_codex_sqlite(acc, codex_home, sqlite_skip_sids, start_utc, end_utc)
    hint = ""
    if zst_skipped > 0:
        if sqlite_fallback > 0:
            hint = f"检测到 {zst_skipped} 个 Codex 压缩会话（缺 zstandard，已用本地索引补全 {sqlite_fallback} 个总量；pip install zstandard 后刷新可还原逐轮明细）"
        else:
            hint = f"检测到 {zst_skipped} 个 Codex 压缩会话未解压（执行 pip install zstandard 后点刷新即可补全）"

    acc.source_status["codex"] = {
        "ok": True,
        "files": scanned,
        "zst_total": zst_total,
        "zst_decoded": zst_decoded,
        "zst_skipped": zst_skipped,
        "zstd_backend": zstd_backend or "none",
        "sqlite_fallback_threads": sqlite_fallback,
        "hint": hint,
    }


# ==================== Engine 3: Claude Code (projects/**/*.jsonl + stats-cache fallback) ====================
def _scan_claude(acc: _JournalAccum, claude_home: Path, start_utc: datetime, end_utc: datetime) -> None:
    proj_dir = claude_home / "projects"
    stats_file = claude_home / "stats-cache.json"
    if not proj_dir.is_dir() and not stats_file.is_file():
        acc.source_status["claude"] = {"ok": False, "files": 0}
        return

    start_ts = start_utc.timestamp()
    scanned = 0
    # Dedup across streaming chunks by message.id / requestId (keep final/highest-token chunk)
    dedup_turns: Dict[str, Dict[str, Any]] = {}
    fallback_seq = 0
    covered_days: Set[str] = set()

    if proj_dir.is_dir():
        try:
            for jf in proj_dir.rglob("*.jsonl"):
                if not jf.is_file():
                    continue
                try:
                    if jf.stat().st_mtime < (start_ts - 60.0):
                        continue
                except OSError:
                    continue
                scanned += 1
                default_sid = jf.stem
                try:
                    with jf.open("r", encoding="utf-8", errors="replace") as fh:
                        for raw_line in fh:
                            line = raw_line.strip()
                            if not line or not line.startswith("{") or '"usage"' not in line:
                                continue
                            try:
                                d = json.loads(line)
                            except json.JSONDecodeError:
                                continue
                            if not isinstance(d, dict):
                                continue
                            msg = d.get("message")
                            if not isinstance(msg, dict):
                                continue
                            usage = msg.get("usage")
                            if not isinstance(usage, dict):
                                continue

                            dt = parse_dt_utc(d.get("timestamp") or msg.get("timestamp"))
                            if dt is not None and (dt < start_utc or dt > end_utc):
                                continue

                            inp = int(usage.get("input_tokens") or 0)
                            out = int(usage.get("output_tokens") or 0)
                            cread = int(usage.get("cache_read_input_tokens") or 0)
                            cwrite = int(usage.get("cache_creation_input_tokens") or 0)
                            if (inp + out + cread + cwrite) <= 0:
                                continue

                            sid = str(d.get("sessionId") or default_sid)
                            model = str(msg.get("model") or d.get("model") or "claude-default").strip()
                            scwd = str(d.get("cwd") or "").strip()
                            content = msg.get("content")
                            tools = 0
                            if isinstance(content, list):
                                tools = sum(1 for blk in content if isinstance(blk, dict) and blk.get("type") == "tool_use")

                            mid = str(msg.get("id") or d.get("requestId") or "").strip()
                            if mid:
                                key = f"{sid}:{mid}"
                            else:
                                fallback_seq += 1
                                key = f"{sid}:_line_{fallback_seq}"

                            tot = inp + out + cread + cwrite
                            prev = dedup_turns.get(key)
                            if prev is None or tot >= prev["tot"] or tools > prev["tools"]:
                                dedup_turns[key] = {
                                    "sid": sid,
                                    "model": model,
                                    "dt": dt,
                                    "inp": inp,
                                    "cread": cread,
                                    "cwrite": cwrite,
                                    "out": out,
                                    "tools": max(tools, prev["tools"] if prev else 0),
                                    "tot": tot,
                                    "cwd": scwd or (prev["cwd"] if prev else ""),
                                }
                except Exception:
                    continue
        except Exception:
            pass

    for rec in dedup_turns.values():
        dt = rec["dt"]
        if dt is not None:
            covered_days.add(dt.astimezone(acc.local_tz).strftime("%Y-%m-%d"))
        acc.add_turn(
            engine="claude",
            model=rec["model"],
            sid=rec["sid"],
            dt_utc=dt,
            inp=rec["inp"],
            cread=rec["cread"],
            cwrite=rec["cwrite"],
            out=rec["out"],
            requests=1,
            tool_calls=rec["tools"],
            cwd=rec.get("cwd", ""),
        )

    # Optional supplementary check of ~/.claude/stats-cache.json ONLY for days missing from projects/ JSONL
    if stats_file.is_file() and not dedup_turns:
        try:
            sc = json.loads(stats_file.read_text(encoding="utf-8", errors="replace"))
            if isinstance(sc, dict):
                start_iso = start_utc.astimezone(acc.local_tz).strftime("%Y-%m-%d")
                end_iso = end_utc.astimezone(acc.local_tz).strftime("%Y-%m-%d")
                daily_tokens = sc.get("dailyModelTokens")
                if isinstance(daily_tokens, list):
                    for item in daily_tokens:
                        if not isinstance(item, dict):
                            continue
                        ds = str(item.get("date") or "")[:10]
                        if not ds or ds < start_iso or ds > end_iso or ds in covered_days:
                            continue
                        dt_day = parse_dt_utc(f"{ds}T12:00:00Z")
                        tbm = item.get("tokensByModel")
                        if isinstance(tbm, dict):
                            for mod, tok_val in tbm.items():
                                tok_int = int(tok_val or 0)
                                if tok_int > 0:
                                    acc.add_turn(
                                        engine="claude",
                                        model=str(mod),
                                        sid=f"stats-cache-{ds}",
                                        dt_utc=dt_day,
                                        inp=tok_int,
                                        requests=1,
                                        has_time_of_day=False,
                                    )
        except Exception:
            pass

    acc.source_status["claude"] = {"ok": True, "files": scanned, "turns": len(dedup_turns)}


# ==================== Engine 4: OpenCode (SQLite + legacy storage JSON) ====================
def _extract_opencode_model(raw_model: Any, provider_id: str = "") -> str:
    if isinstance(raw_model, dict):
        mid = str(raw_model.get("id") or raw_model.get("modelID") or "").strip()
        pid = str(raw_model.get("providerID") or provider_id or "").strip()
        if pid and mid and "/" not in mid:
            return f"{pid}/{mid}"
        return mid or pid or "opencode-default"
    s = str(raw_model or "").strip()
    if s.startswith("{"):
        try:
            obj = json.loads(s)
            if isinstance(obj, dict):
                return _extract_opencode_model(obj, provider_id=provider_id)
        except Exception:
            pass
    if provider_id and s and "/" not in s:
        return f"{provider_id}/{s}"
    return s or "opencode-default"


def _scan_opencode(acc: _JournalAccum, db_path: Path, storage_dir: Path, start_utc: datetime, end_utc: datetime) -> None:
    if not db_path.is_file() and not (storage_dir / "message").is_dir():
        acc.source_status["opencode"] = {"ok": False, "rows": 0}
        return

    rows_read = 0
    seen_msg_ids: Set[str] = set()

    if db_path.is_file():
        quoted_db = quote(str(db_path.resolve()), safe="/:\\")
        uri = f"file:{quoted_db}?mode=ro"
        conn: Optional[sqlite3.Connection] = None
        try:
            conn = sqlite3.connect(uri, uri=True, timeout=2.0)
            conn.row_factory = sqlite3.Row
            cur = conn.cursor()
            tables = {str(r[0]) for r in cur.execute("SELECT name FROM sqlite_master WHERE type='table'").fetchall()}
            start_ms = int(start_utc.timestamp() * 1000)

            session_meta: Dict[str, Dict[str, Any]] = {}
            if "session" in tables:
                s_cols = {str(r[1]) for r in cur.execute("PRAGMA table_info(session)").fetchall()}
                sel_cols = [
                    c for c in (
                        "id", "model", "cost", "tokens_input", "tokens_output",
                        "tokens_cache_read", "tokens_cache_write", "time_created", "time_updated",
                    ) if c in s_cols
                ]
                if "id" in sel_cols:
                    for row in cur.execute(f"SELECT {', '.join(sel_cols)} FROM session").fetchall():
                        rd = dict(row)
                        session_meta[str(rd["id"])] = rd

            sessions_with_msg: Set[str] = set()
            if "message" in tables:
                m_cols = {str(r[1]) for r in cur.execute("PRAGMA table_info(message)").fetchall()}
                has_direct = "tokens_input" in m_cols or "tokens_output" in m_cols
                sel = [
                    c for c in (
                        "id", "session_id", "time_created", "time_updated", "data", "model",
                        "cost", "tokens_input", "tokens_output", "tokens_cache_read", "tokens_cache_write",
                    ) if c in m_cols
                ]
                if "session_id" in sel:
                    cond = ""
                    params: List[Any] = []
                    if "time_created" in m_cols:
                        cond = " WHERE (time_created >= ? OR (time_created < 100000000000 AND time_created >= ?))"
                        params = [start_ms, int(start_ms // 1000)]
                    for row in cur.execute(f"SELECT {', '.join(sel)} FROM message{cond}", params).fetchall():
                        rows_read += 1
                        rd = dict(row)
                        sid = str(rd.get("session_id") or "")
                        if not sid:
                            continue
                        mid = str(rd.get("id") or "")
                        if mid:
                            seen_msg_ids.add(mid)
                        dt = parse_dt_utc(rd.get("time_created") or rd.get("time_updated"))
                        if dt is not None and (dt < start_utc or dt > end_utc):
                            continue
                        inp = cread = cwrite = out = 0
                        cost = 0.0
                        model = ""
                        is_tool = False
                        if has_direct:
                            inp = int(rd.get("tokens_input") or 0)
                            out = int(rd.get("tokens_output") or 0)
                            cread = int(rd.get("tokens_cache_read") or 0)
                            cwrite = int(rd.get("tokens_cache_write") or 0)
                            cost = float(rd.get("cost") or 0.0)
                            model = _extract_opencode_model(rd.get("model"))
                        raw_data = rd.get("data")
                        if raw_data and isinstance(raw_data, str) and raw_data.startswith("{"):
                            try:
                                dj = json.loads(raw_data)
                            except json.JSONDecodeError:
                                dj = None
                            if isinstance(dj, dict):
                                toks = dj.get("tokens")
                                if isinstance(toks, dict) and (inp + out + cread + cwrite) == 0:
                                    inp = int(toks.get("input") or 0)
                                    out = int(toks.get("output") or 0)
                                    cache = toks.get("cache")
                                    if isinstance(cache, dict):
                                        cread = int(cache.get("read") or 0)
                                        cwrite = int(cache.get("write") or 0)
                                if cost == 0.0 and dj.get("cost") is not None:
                                    try:
                                        cost = float(dj.get("cost") or 0.0)
                                    except Exception:
                                        pass
                                if not model or model == "opencode-default":
                                    model = _extract_opencode_model(
                                        dj.get("modelID") or dj.get("model"),
                                        provider_id=str(dj.get("providerID") or ""),
                                    )
                                if str(dj.get("finish") or "") == "tool-calls":
                                    is_tool = True
                        if (inp + out + cread + cwrite) <= 0:
                            continue
                        if (not model or model == "opencode-default") and sid in session_meta:
                            model = _extract_opencode_model(session_meta[sid].get("model"))
                        sessions_with_msg.add(sid)
                        acc.add_turn(
                            engine="opencode",
                            model=model,
                            sid=sid,
                            dt_utc=dt,
                            inp=inp,
                            cread=cread,
                            cwrite=cwrite,
                            out=out,
                            requests=1,
                            tool_calls=1 if is_tool else 0,
                            reported_cost=cost,
                        )

            for sid, sm in session_meta.items():
                if sid in sessions_with_msg:
                    continue
                inp = int(sm.get("tokens_input") or 0)
                out = int(sm.get("tokens_output") or 0)
                cread = int(sm.get("tokens_cache_read") or 0)
                cwrite = int(sm.get("tokens_cache_write") or 0)
                if (inp + out + cread + cwrite) <= 0:
                    continue
                dt = parse_dt_utc(sm.get("time_updated") or sm.get("time_created"))
                if dt is not None and (dt < start_utc or dt > end_utc):
                    continue
                acc.add_turn(
                    engine="opencode",
                    model=_extract_opencode_model(sm.get("model")),
                    sid=sid,
                    dt_utc=dt,
                    inp=inp,
                    cread=cread,
                    cwrite=cwrite,
                    out=out,
                    requests=1,
                    reported_cost=float(sm.get("cost") or 0.0),
                )
        except Exception:
            pass
        finally:
            if conn is not None:
                try:
                    conn.close()
                except Exception:
                    pass

    # Legacy JSON storage fallback (~/.local/share/opencode/storage/message/**/*.json)
    msg_stor = storage_dir / "message"
    if msg_stor.is_dir():
        start_ts = start_utc.timestamp()
        try:
            for jf in msg_stor.rglob("*.json"):
                if not jf.is_file():
                    continue
                try:
                    if jf.stat().st_mtime < (start_ts - 60.0):
                        continue
                    obj = json.loads(jf.read_text(encoding="utf-8", errors="replace"))
                except Exception:
                    continue
                if not isinstance(obj, dict):
                    continue
                mid = str(obj.get("id") or jf.stem)
                if mid in seen_msg_ids:
                    continue
                toks = obj.get("tokens")
                if not isinstance(toks, dict):
                    continue
                inp = int(toks.get("input") or 0)
                out = int(toks.get("output") or 0)
                cache = toks.get("cache") if isinstance(toks.get("cache"), dict) else {}
                cread = int(cache.get("read") or 0)
                cwrite = int(cache.get("write") or 0)
                if (inp + out + cread + cwrite) <= 0:
                    continue
                time_obj = obj.get("time") if isinstance(obj.get("time"), dict) else {}
                dt = parse_dt_utc(time_obj.get("created") or obj.get("time_created"))
                if dt is not None and (dt < start_utc or dt > end_utc):
                    continue
                seen_msg_ids.add(mid)
                rows_read += 1
                acc.add_turn(
                    engine="opencode",
                    model=_extract_opencode_model(obj.get("modelID") or obj.get("model"), str(obj.get("providerID") or "")),
                    sid=str(obj.get("sessionID") or jf.parent.name),
                    dt_utc=dt,
                    inp=inp,
                    cread=cread,
                    cwrite=cwrite,
                    out=out,
                    requests=1,
                    reported_cost=float(obj.get("cost") or 0.0),
                )
        except Exception:
            pass

    acc.source_status["opencode"] = {"ok": True, "rows": rows_read}


# ==================== Engine 5: Kiro ====================
def _extract_kiro_tokens(obj: Dict[str, Any]) -> Tuple[int, int, int, int]:
    if not isinstance(obj, dict):
        return 0, 0, 0, 0

    def _from_u(u: Dict[str, Any]) -> Tuple[int, int, int, int]:
        inp = int(u.get("input_tokens") or u.get("inputTokens") or u.get("promptTokens") or 0)
        out = int(u.get("output_tokens") or u.get("outputTokens") or u.get("completionTokens") or 0)
        cread = int(
            u.get("cache_read_input_tokens")
            or u.get("cachedReadTokens")
            or u.get("cacheReadInputTokens")
            or u.get("cache_read_tokens")
            or 0
        )
        cwrite = int(
            u.get("cache_creation_input_tokens")
            or u.get("cachedWriteTokens")
            or u.get("cacheWriteInputTokens")
            or u.get("cache_write_tokens")
            or 0
        )
        details = u.get("input_token_details")
        if isinstance(details, dict):
            if cread == 0:
                cread = int(details.get("cache_read") or 0)
            if cwrite == 0:
                cwrite = int(details.get("cache_creation") or 0)
        uncached = max(0, inp - cread) if (inp >= cread and cread > 0 and "input_token_details" in u) else max(0, inp)
        return uncached, max(0, cread), max(0, cwrite), max(0, out)

    for key in ("usage_metadata", "tokenUsage", "usage", "normalizedTokenUsage", "contextBreakdown"):
        sub = obj.get(key)
        if isinstance(sub, dict):
            res = _from_u(sub)
            if sum(res) > 0:
                return res
    return 0, 0, 0, 0


def _scan_kiro(acc: _JournalAccum, sessions_dir: Path, start_utc: datetime, end_utc: datetime) -> None:
    if not sessions_dir.is_dir():
        acc.source_status["kiro"] = {"ok": False, "files": 0}
        return
    start_ts = start_utc.timestamp()
    scanned = 0

    def _scan_jsonl(jf: Path, sid: str, default_model: str, default_dt: Optional[datetime]) -> None:
        nonlocal scanned
        try:
            st = jf.stat()
            if st.st_size <= 0 or st.st_mtime < (start_ts - 60.0):
                return
        except OSError:
            return
        scanned += 1
        cur_model = default_model or "auto"
        try:
            with jf.open("r", encoding="utf-8", errors="replace") as fh:
                for raw_line in fh:
                    line = raw_line.strip()
                    if not line or not line.startswith("{"):
                        continue
                    try:
                        d = json.loads(line)
                    except json.JSONDecodeError:
                        continue
                    if not isinstance(d, dict):
                        continue
                    payload = d.get("payload") if isinstance(d.get("payload"), dict) else d
                    dt = parse_dt_utc(d.get("timestamp") or payload.get("timestamp") or d.get("created_at")) or default_dt
                    if dt is not None and (dt < start_utc or dt > end_utc):
                        continue
                    m = str(payload.get("modelId") or payload.get("model") or d.get("model") or "").strip()
                    if m:
                        cur_model = m
                    ptype = str(payload.get("type") or d.get("type") or "")
                    if ptype == "usage_summary":
                        pts = payload.get("promptTurnSummaries")
                        cr = 0.0
                        tools = 0
                        if isinstance(pts, list):
                            for item in pts:
                                if not isinstance(item, dict):
                                    continue
                                if item.get("usage") is not None:
                                    try:
                                        cr += max(0.0, float(item.get("usage") or 0.0))
                                    except (TypeError, ValueError):
                                        pass
                                ut = item.get("usedTools")
                                if isinstance(ut, list):
                                    tools += len(ut)
                        inp, cread, cwrite, out = _extract_kiro_tokens(payload)
                        acc.add_turn(
                            engine="kiro",
                            model=cur_model,
                            sid=sid,
                            dt_utc=dt,
                            inp=inp,
                            cread=cread,
                            cwrite=cwrite,
                            out=out,
                            requests=1,
                            tool_calls=tools,
                            credits=cr,
                        )
                        continue
                    inp, cread, cwrite, out = _extract_kiro_tokens(payload)
                    if (inp + cread + cwrite + out) == 0 and payload is not d:
                        inp, cread, cwrite, out = _extract_kiro_tokens(d)
                    tc = payload.get("tool_calls") if isinstance(payload.get("tool_calls"), list) else []
                    if (inp + cread + cwrite + out) > 0 or tc:
                        acc.add_turn(
                            engine="kiro",
                            model=cur_model,
                            sid=sid,
                            dt_utc=dt,
                            inp=inp,
                            cread=cread,
                            cwrite=cwrite,
                            out=out,
                            requests=1 if (inp + cread + cwrite + out) > 0 else 0,
                            tool_calls=len(tc),
                        )
        except Exception:
            pass

    try:
        for bucket in sessions_dir.iterdir():
            if not bucket.is_dir() or bucket.name.startswith("."):
                continue
            if bucket.name == "cli":
                for mf in bucket.glob("*.json"):
                    sid = mf.stem
                    dmodel = "auto"
                    ddt: Optional[datetime] = None
                    try:
                        meta = json.loads(mf.read_text(encoding="utf-8", errors="replace"))
                        if isinstance(meta, dict):
                            sid = str(meta.get("session_id") or sid)
                            ddt = parse_dt_utc(meta.get("updated_at") or meta.get("created_at"))
                            sstate = meta.get("session_state") if isinstance(meta.get("session_state"), dict) else {}
                            rts = sstate.get("rts_model_state") if isinstance(sstate.get("rts_model_state"), dict) else {}
                            minfo = rts.get("model_info") if isinstance(rts.get("model_info"), dict) else {}
                            if minfo.get("model_id") or minfo.get("model_name"):
                                dmodel = str(minfo.get("model_id") or minfo.get("model_name"))
                            cmeta = sstate.get("conversation_metadata") if isinstance(sstate.get("conversation_metadata"), dict) else {}
                            utm = cmeta.get("user_turn_metadatas")
                            if isinstance(utm, list):
                                for turn in utm:
                                    if not isinstance(turn, dict):
                                        continue
                                    tdt = parse_dt_utc(turn.get("timestamp") or turn.get("created_at")) or ddt
                                    if tdt is not None and (tdt < start_utc or tdt > end_utc):
                                        continue
                                    tmodel = str(turn.get("model_id") or turn.get("model") or dmodel)
                                    tcred = 0.0
                                    for ck in ("credits", "usage", "credit_usage"):
                                        if isinstance(turn.get(ck), (int, float)):
                                            tcred += max(0.0, float(turn[ck]))
                                            break
                                    inp, cread, cwrite, out = _extract_kiro_tokens(turn)
                                    if tcred > 0 or (inp + cread + cwrite + out) > 0:
                                        acc.add_turn(
                                            engine="kiro",
                                            model=tmodel,
                                            sid=sid,
                                            dt_utc=tdt,
                                            inp=inp,
                                            cread=cread,
                                            cwrite=cwrite,
                                            out=out,
                                            requests=1,
                                            credits=tcred,
                                        )
                    except Exception:
                        pass
                    jl = bucket / f"{mf.stem}.jsonl"
                    if jl.is_file():
                        _scan_jsonl(jl, sid, dmodel, ddt)
                continue

            for sdir in bucket.iterdir():
                if not sdir.is_dir() or sdir.name.startswith("."):
                    continue
                mf = sdir / "session.json"
                sid = sdir.name
                dmodel = "auto"
                ddt = None
                if mf.is_file():
                    try:
                        meta = json.loads(mf.read_text(encoding="utf-8", errors="replace"))
                        if isinstance(meta, dict):
                            sid = str(meta.get("sessionId") or meta.get("session_id") or sid)
                            ddt = parse_dt_utc(meta.get("updatedAt") or meta.get("createdAt"))
                            dmodel = str(meta.get("modelId") or meta.get("model") or dmodel)
                    except Exception:
                        pass
                for jl in sdir.glob("*.jsonl"):
                    _scan_jsonl(jl, sid, dmodel, ddt)
    except Exception:
        pass
    acc.source_status["kiro"] = {"ok": True, "files": scanned}


# ==================== Engine 6: Pi Coding Agent (~/.pi/agent/sessions/**/*.jsonl) ====================
def _scan_pi(acc: _JournalAccum, sessions_dir: Path, start_utc: datetime, end_utc: datetime) -> None:
    if not sessions_dir.is_dir():
        acc.source_status["pi"] = {"ok": False, "files": 0}
        return
    start_ts = start_utc.timestamp()
    seen_sids: Set[str] = set()
    scanned = 0

    try:
        for jf in sessions_dir.rglob("*.jsonl"):
            if not jf.is_file():
                continue
            try:
                if jf.stat().st_mtime < (start_ts - 60.0):
                    continue
            except OSError:
                continue

            sid = jf.stem
            cur_model = "pi-default"
            file_turns: List[Dict[str, Any]] = []
            dup = False

            try:
                with jf.open("r", encoding="utf-8", errors="replace") as fh:
                    for raw_line in fh:
                        line = raw_line.strip()
                        if not line or not line.startswith("{"):
                            continue
                        try:
                            d = json.loads(line)
                        except json.JSONDecodeError:
                            continue
                        if not isinstance(d, dict):
                            continue
                        etype = str(d.get("type") or "")
                        if etype == "session":
                            msid = str(d.get("id") or "").strip()
                            if msid:
                                sid = msid
                            if sid in seen_sids:
                                dup = True
                                break
                            continue
                        if etype == "model_change":
                            m = str(d.get("modelId") or d.get("model") or "").strip()
                            if m:
                                cur_model = m
                            continue
                        if etype != "message":
                            continue
                        msg = d.get("message")
                        if not isinstance(msg, dict) or msg.get("role") != "assistant":
                            continue
                        usage = msg.get("usage")
                        if not isinstance(usage, dict):
                            continue

                        dt = parse_dt_utc(msg.get("timestamp") or d.get("timestamp"))
                        if dt is not None and (dt < start_utc or dt > end_utc):
                            continue

                        inp = int(usage.get("input") or usage.get("inputTokens") or 0)
                        out = int(usage.get("output") or usage.get("outputTokens") or 0)
                        cread = int(usage.get("cacheRead") or usage.get("cache_read") or 0)
                        cwrite = int(usage.get("cacheWrite") or usage.get("cache_write") or 0)
                        if (inp + out + cread + cwrite) <= 0:
                            continue

                        cost_obj = usage.get("cost")
                        rcost = 0.0
                        if isinstance(cost_obj, dict) and cost_obj.get("total") is not None:
                            try:
                                rcost = max(0.0, float(cost_obj.get("total") or 0.0))
                            except (TypeError, ValueError):
                                rcost = 0.0

                        model = str(msg.get("model") or cur_model or "pi-default").strip()
                        content = msg.get("content")
                        tools = 0
                        if isinstance(content, list):
                            tools = sum(
                                1 for blk in content
                                if isinstance(blk, dict) and blk.get("type") in ("toolCall", "tool_use")
                            )

                        file_turns.append({
                            "model": model,
                            "dt": dt,
                            "inp": inp,
                            "cread": cread,
                            "cwrite": cwrite,
                            "out": out,
                            "tools": tools,
                            "rcost": rcost,
                        })
            except Exception:
                continue

            if dup or sid in seen_sids:
                continue
            seen_sids.add(sid)
            scanned += 1
            for ft in file_turns:
                acc.add_turn(
                    engine="pi",
                    model=ft["model"],
                    sid=sid,
                    dt_utc=ft["dt"],
                    inp=ft["inp"],
                    cread=ft["cread"],
                    cwrite=ft["cwrite"],
                    out=ft["out"],
                    requests=1,
                    tool_calls=ft["tools"],
                    reported_cost=ft["rcost"],
                )
    except Exception:
        pass

    acc.source_status["pi"] = {"ok": True, "files": scanned}


# ==================== Engine 7: Gemini CLI / Cursor / Copilot (Probed, Zero Fake Tokens) ====================
def _scan_gemini_cli(acc: _JournalAccum, tmp_dir: Path, start_utc: datetime, end_utc: datetime) -> None:
    if not tmp_dir.is_dir():
        acc.source_status["gemini_cli"] = {"ok": False, "files": 0}
        return
    start_ts = start_utc.timestamp()
    scanned = 0
    try:
        for jf in tmp_dir.glob("*/chats/*.json"):
            if not jf.is_file():
                continue
            try:
                if jf.stat().st_mtime < (start_ts - 60.0):
                    continue
                obj = json.loads(jf.read_text(encoding="utf-8", errors="replace"))
            except Exception:
                continue
            if not isinstance(obj, dict):
                continue
            scanned += 1
            sid = str(obj.get("sessionId") or jf.stem)
            msgs = obj.get("messages")
            if not isinstance(msgs, list):
                continue
            for m in msgs:
                if not isinstance(m, dict):
                    continue
                toks = m.get("tokens")
                if not isinstance(toks, dict):
                    continue
                dt = parse_dt_utc(m.get("timestamp") or obj.get("lastUpdated"))
                if dt is not None and (dt < start_utc or dt > end_utc):
                    continue
                inp = int(toks.get("input") or 0)
                cread = int(toks.get("cached") or 0)
                out = int(toks.get("output") or 0) + int(toks.get("thoughts") or 0)
                if (inp + cread + out) <= 0:
                    continue
                tcs = m.get("toolCalls")
                acc.add_turn(
                    engine="gemini_cli",
                    model=str(m.get("model") or "gemini-cli-default"),
                    sid=sid,
                    dt_utc=dt,
                    inp=max(0, inp - cread) if inp >= cread else inp,
                    cread=cread,
                    out=out,
                    requests=1,
                    tool_calls=len(tcs) if isinstance(tcs, list) else 0,
                )
    except Exception:
        pass
    acc.source_status["gemini_cli"] = {"ok": True, "files": scanned}


def _scan_cursor(acc: _JournalAccum, tracking_dir: Path, start_utc: datetime, end_utc: datetime) -> None:
    db_path = tracking_dir / "ai-code-tracking.db"
    if not db_path.is_file():
        acc.source_status["cursor"] = {"ok": False, "rows": 0}
        return
    quoted_db = quote(str(db_path.resolve()), safe="/:\\")
    uri = f"file:{quoted_db}?mode=ro"
    conn: Optional[sqlite3.Connection] = None
    rows_counted = 0
    try:
        conn = sqlite3.connect(uri, uri=True, timeout=2.0)
        conn.row_factory = sqlite3.Row
        cur = conn.cursor()
        tables = {str(r[0]) for r in cur.execute("SELECT name FROM sqlite_master WHERE type='table'").fetchall()}

        seen_reqs: Set[str] = set()
        if "ai_code_hashes" in tables:
            cols = {str(r[1]) for r in cur.execute("PRAGMA table_info(ai_code_hashes)").fetchall()}
            if "timestamp" in cols or "createdAt" in cols:
                ts_col = "timestamp" if "timestamp" in cols else "createdAt"
                q = f"SELECT requestId, conversationId, {ts_col} AS ts, model FROM ai_code_hashes"
                for row in cur.execute(q).fetchall():
                    rd = dict(row)
                    dt = parse_dt_utc(rd.get("ts"))
                    if dt is not None and (dt < start_utc or dt > end_utc):
                        continue
                    rid = str(rd.get("requestId") or "")
                    cid = str(rd.get("conversationId") or "cursor")
                    dedup_key = rid or f"{cid}:{rd.get('ts')}"
                    if dedup_key in seen_reqs:
                        continue
                    seen_reqs.add(dedup_key)
                    rows_counted += 1
                    # Genuine request count only — NEVER fabricate fake tokens!
                    acc.add_turn(
                        engine="cursor",
                        model=str(rd.get("model") or "cursor"),
                        sid=cid,
                        dt_utc=dt,
                        requests=1,
                    )
        if rows_counted == 0 and "conversation_summaries" in tables:
            cols = {str(r[1]) for r in cur.execute("PRAGMA table_info(conversation_summaries)").fetchall()}
            if "conversationId" in cols and "updatedAt" in cols:
                for row in cur.execute("SELECT conversationId, model, updatedAt FROM conversation_summaries").fetchall():
                    rd = dict(row)
                    dt = parse_dt_utc(rd.get("updatedAt"))
                    if dt is not None and (dt < start_utc or dt > end_utc):
                        continue
                    rows_counted += 1
                    acc.add_turn(
                        engine="cursor",
                        model=str(rd.get("model") or "cursor"),
                        sid=str(rd.get("conversationId") or "cursor"),
                        dt_utc=dt,
                        requests=1,
                    )
        acc.source_status["cursor"] = {"ok": True, "rows": rows_counted}
    except Exception:
        acc.source_status["cursor"] = {"ok": False, "rows": rows_counted}
    finally:
        if conn is not None:
            try:
                conn.close()
            except Exception:
                pass


def _scan_copilot(acc: _JournalAccum, copilot_dir: Path, start_utc: datetime, end_utc: datetime) -> None:
    ss_dir = copilot_dir / "session-state"
    if not ss_dir.is_dir():
        acc.source_status["copilot"] = {"ok": False, "files": 0}
        return
    start_ts = start_utc.timestamp()
    scanned = 0
    try:
        for jf in ss_dir.rglob("*.jsonl"):
            if not jf.is_file():
                continue
            try:
                if jf.stat().st_mtime < (start_ts - 60.0):
                    continue
            except OSError:
                continue
            scanned += 1
            sid = jf.parent.name if jf.stem == "events" else jf.stem
            cur_model = "copilot-default"
            try:
                with jf.open("r", encoding="utf-8", errors="replace") as fh:
                    for raw_line in fh:
                        line = raw_line.strip()
                        if not line or not line.startswith("{"):
                            continue
                        try:
                            d = json.loads(line)
                        except json.JSONDecodeError:
                            continue
                        if not isinstance(d, dict):
                            continue
                        data = d.get("data") if isinstance(d.get("data"), dict) else d
                        dt = parse_dt_utc(d.get("timestamp") or data.get("timestamp"))
                        if dt is not None and (dt < start_utc or dt > end_utc):
                            continue
                        m = str(data.get("model") or d.get("model") or "").strip()
                        if m:
                            cur_model = m
                        usage = data.get("usage") if isinstance(data.get("usage"), dict) else (
                            d.get("usage") if isinstance(d.get("usage"), dict) else None
                        )
                        if usage:
                            inp = int(usage.get("input_tokens") or usage.get("prompt_tokens") or 0)
                            out = int(usage.get("output_tokens") or usage.get("completion_tokens") or 0)
                            cread = int(usage.get("cache_read_input_tokens") or usage.get("cached_tokens") or 0)
                            if (inp + out + cread) > 0:
                                acc.add_turn(
                                    engine="copilot",
                                    model=cur_model,
                                    sid=sid,
                                    dt_utc=dt,
                                    inp=inp,
                                    cread=cread,
                                    out=out,
                                    requests=1,
                                )
                                continue
                        etype = str(d.get("type") or "")
                        if etype in ("assistant.message", "assistant.turn_end"):
                            acc.add_turn(
                                engine="copilot",
                                model=cur_model,
                                sid=sid,
                                dt_utc=dt,
                                requests=1,
                            )
            except Exception:
                continue
    except Exception:
        pass
    acc.source_status["copilot"] = {"ok": True, "files": scanned}


# ==================== Managed Sessions, Git & Brand ====================
def _scan_managed_sessions(
    data_dir: Path,
    start_utc: datetime,
    end_utc: datetime,
) -> Tuple[int, Dict[str, Dict[str, Any]], Dict[str, Path], Dict[str, Tuple[str, str]]]:
    records: List[Dict[str, Any]] = []
    seen_ids: Set[str] = set()

    managed_dir = data_dir / "managed"
    if managed_dir.is_dir():
        for jf in managed_dir.glob("*.json"):
            try:
                obj = json.loads(jf.read_text(encoding="utf-8", errors="replace"))
                if isinstance(obj, dict):
                    wid = str(obj.get("work_id") or jf.stem)
                    if wid not in seen_ids:
                        seen_ids.add(wid)
                        records.append(obj)
            except Exception:
                continue

    legacy_file = data_dir / "managed_sessions.json"
    if legacy_file.is_file():
        try:
            raw = json.loads(legacy_file.read_text(encoding="utf-8", errors="replace"))
            items = list(raw.values()) if isinstance(raw, dict) else (raw if isinstance(raw, list) else [])
            for obj in items:
                if not isinstance(obj, dict):
                    continue
                wid = str(obj.get("work_id") or obj.get("id") or "")
                if wid and wid in seen_ids:
                    continue
                if wid:
                    seen_ids.add(wid)
                records.append(obj)
        except Exception:
            pass

    projects: Dict[str, Dict[str, Any]] = {}
    git_roots: Dict[str, Path] = {}
    sid_meta: Dict[str, Tuple[str, str]] = {}
    in_window_sessions = 0

    for obj in records:
        cwd = str(obj.get("cwd") or "").strip()
        proj_name = str(obj.get("project") or "").strip()
        git_root = _find_git_root(cwd) if cwd else None
        if not proj_name:
            if git_root is not None:
                proj_name = git_root.name
            elif cwd:
                proj_name = Path(cwd).name
        if not proj_name:
            proj_name = "未归类工作区"

        for k in ("session_id", "conversation_id", "thread_id", "work_id", "id"):
            val = str(obj.get(k) or "").strip()
            if val and val not in sid_meta:
                sid_meta[val] = (proj_name, cwd)

        dt = parse_dt_utc(
            obj.get("updated_at")
            or obj.get("last_active_at")
            or obj.get("created_at")
        )
        if dt is not None and (dt < start_utc or dt > end_utc):
            continue
        in_window_sessions += 1

        prec = projects.get(proj_name)
        if prec is None:
            prec = {"name": proj_name, "sessions": 0, "commits": 0, "engines": set()}
            projects[proj_name] = prec
        prec["sessions"] += 1
        eng = str(obj.get("source_type") or obj.get("engine") or "").strip().lower()
        if eng in _ENGINE_LABELS:
            prec["engines"].add(eng)

        if git_root is not None and len(git_roots) < MAX_GIT_REPOS:
            git_roots.setdefault(proj_name, git_root)

    return in_window_sessions, projects, git_roots, sid_meta


def _scan_git_commits(
    git_roots: Dict[str, Path],
    projects: Dict[str, Dict[str, Any]],
    start_local: datetime,
    end_local: datetime,
) -> Tuple[int, int]:
    if not git_roots:
        return 0, 0
    since_str = start_local.strftime("%Y-%m-%d 00:00:00")
    until_str = end_local.strftime("%Y-%m-%d 23:59:59")
    cflags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
    total_commits = 0
    repos_scanned = 0
    seen_real_roots: Set[Path] = set()

    for proj_name, root in list(git_roots.items())[:MAX_GIT_REPOS]:
        if root in seen_real_roots or not root.is_dir():
            continue
        seen_real_roots.add(root)
        repos_scanned += 1
        try:
            proc = subprocess.run(
                [
                    "git", "-C", str(root), "log",
                    f"--since={since_str}", f"--until={until_str}",
                    "--oneline", "--no-merges",
                ],
                capture_output=True,
                text=True,
                timeout=GIT_TIMEOUT_SEC,
                creationflags=cflags,
            )
            if proc.returncode != 0:
                continue
            lines = [ln for ln in (proc.stdout or "").splitlines() if ln.strip()]
            cnt = len(lines)
            total_commits += cnt
            if proj_name in projects:
                projects[proj_name]["commits"] += cnt
        except Exception:
            continue

    return total_commits, repos_scanned


def _resolve_brand_and_node(data_dir: Path) -> Tuple[str, str]:
    assistant_name = "Swarmunity 助理"
    for bname in ("brand_config.json", "brand.json"):
        brand_file = data_dir / bname
        if brand_file.is_file():
            try:
                b = json.loads(brand_file.read_text(encoding="utf-8", errors="replace"))
                if isinstance(b, dict):
                    cand = str(b.get("assistant_name") or b.get("name") or "").strip()
                    if cand:
                        assistant_name = cand[:32]
                        break
            except Exception:
                pass

    node_name = "本地旅人"
    for cand_path in (data_dir / "relay.json", data_dir.parent / "relay.json"):
        if cand_path.is_file():
            try:
                cfg = json.loads(cand_path.read_text(encoding="utf-8", errors="replace"))
                if isinstance(cfg, dict):
                    nid = str(cfg.get("node_id") or "").strip()
                    if nid:
                        node_name = nid[:32]
                        break
            except Exception:
                pass
    return assistant_name, node_name


def _pick_chronotype(quadrants: List[Dict[str, Any]], late_share: float, peak_hour: int) -> Tuple[str, str]:
    if late_share >= 18.0 or (0 <= peak_hour < 5):
        return "深夜造物主", "万籁俱寂时灵感最亮，与 AI 并肩点亮凌晨的屏幕"
    top_q = max(quadrants, key=lambda q: q["requests"]) if quadrants else None
    qid = top_q["id"] if top_q and top_q["requests"] > 0 else "afternoon"
    if qid == "morning":
        return "晨光先行者", "迎着朝霞开启每日编码漫游，早起效率拉满"
    if qid == "evening":
        return "暮色架构师", "晚风起时思绪最清晰，黄金晚间输出满满"
    if qid == "late_night":
        return "星夜巡航员", "在零点后的静谧星海里，静静打磨每一行代码"
    return "白昼舵手", "稳健而专注的日常节奏，在阳光下持续推进造物"


def _build_achievements(
    *,
    total_tokens: int,
    active_days: int,
    longest_streak: int,
    active_engines: int,
    cache_hit_pct: float,
    late_requests: int,
    total_commits: int,
) -> List[Dict[str, Any]]:
    candidates: List[Dict[str, Any]] = []

    if total_tokens >= 1_000_000_000:
        tok_b = total_tokens / 1_000_000_000.0
        candidates.append({
            "id": "billion_tokens",
            "title": "十亿算力",
            "subtitle": f"累计 {tok_b:.1f}B Token",
            "icon_key": "spark",
            "priority": 100,
        })
    elif total_tokens >= 100_000_000:
        tok_m = total_tokens / 1_000_000.0
        candidates.append({
            "id": "hundred_million",
            "title": "亿级漫游",
            "subtitle": f"累计 {tok_m:.0f}M Token",
            "icon_key": "spark",
            "priority": 90,
        })

    if longest_streak >= 14:
        candidates.append({
            "id": "streak_master",
            "title": "连肝达人",
            "subtitle": f"最长连续 {longest_streak} 天",
            "icon_key": "flame",
            "priority": 95,
        })
    elif longest_streak >= 5:
        candidates.append({
            "id": "steady_rhythm",
            "title": "稳定节拍",
            "subtitle": f"连续协作 {longest_streak} 天",
            "icon_key": "flame",
            "priority": 75,
        })

    if active_engines >= 5:
        candidates.append({
            "id": "omni_fleet",
            "title": "全擎统帅",
            "subtitle": f"{active_engines} 大引擎全线协同",
            "icon_key": "fleet",
            "priority": 96,
        })
    elif active_engines >= 4:
        candidates.append({
            "id": "four_engines",
            "title": "四引擎通吃",
            "subtitle": "四路编队全员上阵",
            "icon_key": "fleet",
            "priority": 92,
        })
    elif active_engines >= 2:
        candidates.append({
            "id": "multi_engine",
            "title": "多擎协奏",
            "subtitle": f"{active_engines} 个引擎协同",
            "icon_key": "fleet",
            "priority": 70,
        })

    if cache_hit_pct >= 60.0:
        candidates.append({
            "id": "cache_alchemist",
            "title": "缓存炼金师",
            "subtitle": f"命中率 {cache_hit_pct:.0f}%",
            "icon_key": "shield",
            "priority": 84,
        })

    if late_requests >= 50:
        candidates.append({
            "id": "night_owl",
            "title": "深夜造物主",
            "subtitle": f"深夜协作 {late_requests} 次",
            "icon_key": "moon",
            "priority": 80,
        })

    if total_commits >= 50:
        candidates.append({
            "id": "git_artisan",
            "title": "代码高产",
            "subtitle": f"本地 {total_commits} 次提交",
            "icon_key": "branch",
            "priority": 78,
        })

    if active_days >= 30:
        candidates.append({
            "id": "long_voyager",
            "title": "常青旅人",
            "subtitle": f"累计活跃 {active_days} 天",
            "icon_key": "compass",
            "priority": 72,
        })

    fallbacks = [
        {"id": "first_spark", "title": "初航星火", "subtitle": "开启 AI 协作手帐", "icon_key": "spark", "priority": 20},
        {"id": "privacy_guard", "title": "零上传守护", "subtitle": "100% 本地统计生成", "icon_key": "shield", "priority": 15},
        {"id": "voyager_badge", "title": "造物旅人", "subtitle": "记录每次灵感闪光", "icon_key": "compass", "priority": 10},
    ]
    seen_ids = {c["id"] for c in candidates}
    for fb in fallbacks:
        if fb["id"] not in seen_ids:
            candidates.append(fb)

    candidates.sort(key=lambda x: x["priority"], reverse=True)
    return [{k: v for k, v in item.items() if k != "priority"} for item in candidates[:3]]


def _format_cn_tokens(n: int) -> str:
    if n >= 100_000_000:
        return f"{n / 100_000_000:.1f} 亿"
    if n >= 10_000:
        return f"{n / 10_000:.1f} 万"
    return f"{n:,}"


def _build_backcover_message(
    assistant_label: str,
    active_days: int,
    total_tokens: int,
    *,
    masked: bool = False,
) -> str:
    if masked:
        if total_tokens > 0:
            return (
                f"这一程里，{_MASKED_ASSISTANT_NAME}陪你走过 {active_days} 个灵感闪烁的日子，"
                f"共编织 {_format_cn_tokens(total_tokens)} Token 的思维星轨。下一段代码漫游，继续并肩同行。"
            )
        return (
            f"新的手帐页刚刚展开，{_MASKED_ASSISTANT_NAME}已在案头备好茶与笔。"
            f"每一次对话与提交，都会在这里沉淀成属于你的造物记忆。"
        )
    if total_tokens > 0:
        return (
            f"这一程里，{assistant_label} 陪你走过 {active_days} 个灵感闪烁的日子，"
            f"共编织 {_format_cn_tokens(total_tokens)} Token 的思维星轨。下一段代码漫游，继续并肩同行。"
        )
    return (
        f"新的手帐页刚刚展开，{assistant_label} 已在案头备好茶与笔。"
        f"每一次对话与提交，都会在这里沉淀成属于你的造物记忆。"
    )


def _mask_assistant_in_text(text: str, assistant_names: Iterable[str]) -> str:
    out = str(text or "")
    if not out:
        return out
    cands = sorted(
        {
            str(n or "").strip()
            for n in assistant_names
            if str(n or "").strip() and str(n or "").strip() != _MASKED_ASSISTANT_NAME
        },
        key=len,
        reverse=True,
    )
    for name in cands:
        out = out.replace(f"{name} ", _MASKED_ASSISTANT_NAME)
        out = out.replace(name, _MASKED_ASSISTANT_NAME)
    return out


def _normalize_summary_payload(payload: Dict[str, Any]) -> Dict[str, Any]:
    """Ensure cached or fresh payloads always include consistent masked assistant, node, and ledger fields."""
    if not isinstance(payload, dict):
        return payload
    ident = payload.get("identity")
    if not isinstance(ident, dict):
        ident = {}
        payload["identity"] = ident
    back = payload.get("backcover")
    if not isinstance(back, dict):
        back = {}
        payload["backcover"] = back

    raw_assistant = str(ident.get("assistant_name") or back.get("assistant_name") or "Swarmunity 助理").strip()
    ident.setdefault("assistant_name", raw_assistant)
    ident["masked_assistant_name"] = _MASKED_ASSISTANT_NAME
    ident.setdefault("node_name", _MASKED_NODE_NAME)
    ident["masked_node_name"] = str(ident.get("masked_node_name") or _MASKED_NODE_NAME)

    back.setdefault("assistant_name", raw_assistant)
    back["masked_assistant_name"] = _MASKED_ASSISTANT_NAME
    raw_msg = str(back.get("message") or "")
    if not back.get("masked_message"):
        if raw_msg:
            back["masked_message"] = _mask_assistant_in_text(
                raw_msg,
                (raw_assistant, str(back.get("assistant_name") or ""), "Swarmunity 助理"),
            )
        else:
            ov = payload.get("overview") if isinstance(payload.get("overview"), dict) else {}
            back["masked_message"] = _build_backcover_message(
                _MASKED_ASSISTANT_NAME,
                int(ov.get("active_days") or 0),
                int(ov.get("total_tokens") or 0),
                masked=True,
            )

    sources = payload.get("sources")
    if isinstance(sources, dict):
        sources.setdefault("ledger_archived_sessions", 0)
        sources.setdefault("ledger_total_sessions", 0)
    return payload


def _apply_mask_to_payload(payload: Dict[str, Any]) -> Dict[str, Any]:
    """Return a masked copy of a summary payload where assistant, node, and projects are anonymized."""
    masked = json.loads(json.dumps(payload, ensure_ascii=False))
    _normalize_summary_payload(masked)
    ident = masked["identity"]
    back = masked["backcover"]
    raw_names = (
        str(ident.get("assistant_name") or ""),
        str(back.get("assistant_name") or ""),
        "Swarmunity 助理",
    )
    ident["assistant_name"] = _MASKED_ASSISTANT_NAME
    ident["node_name"] = ident.get("masked_node_name") or _MASKED_NODE_NAME
    back["assistant_name"] = _MASKED_ASSISTANT_NAME
    back["message"] = _mask_assistant_in_text(
        str(back.get("masked_message") or back.get("message") or ""),
        raw_names,
    )
    proj = masked.get("projects")
    if isinstance(proj, dict) and isinstance(proj.get("top_projects"), list):
        for idx, item in enumerate(proj["top_projects"]):
            if isinstance(item, dict):
                fallback = _MASKED_PROJECT_NAMES[idx] if idx < len(_MASKED_PROJECT_NAMES) else f"项目 #{idx + 1}"
                item["name"] = str(item.get("masked_name") or fallback)
    return masked


def build_journal_summary(
    *,
    data_dir: Path,
    plugin_data_dir: Optional[Path] = None,
    ledger_path: Optional[Path] = None,
    range_key: str = "year",
    year: Optional[int] = None,
    now_local: Optional[datetime] = None,
    agy_dir: Optional[Path] = None,
    codex_dir: Optional[Path] = None,
    claude_dir: Optional[Path] = None,
    opencode_db: Optional[Path] = None,
    kiro_dir: Optional[Path] = None,
    pi_dir: Optional[Path] = None,
    gemini_cli_dir: Optional[Path] = None,
    cursor_dir: Optional[Path] = None,
    copilot_dir: Optional[Path] = None,
    skip_git: bool = False,
    progress_cb: Optional[Callable[[int, int, str], None]] = None,
) -> Dict[str, Any]:
    """Execute complete local multi-engine journal aggregation with dedup, local incremental ledger, and progress reporting."""
    rk, target_year, start_local, end_local, range_label = resolve_time_window(
        range_key, year=year, now_local=now_local
    )
    start_utc = start_local.astimezone(timezone.utc)
    end_utc = end_local.astimezone(timezone.utc)
    local_tz = start_local.tzinfo or datetime.now().astimezone().tzinfo
    start_iso = start_local.strftime("%Y-%m-%d")
    end_iso = end_local.strftime("%Y-%m-%d")

    eff_ledger_path: Path = (
        Path(ledger_path)
        if ledger_path is not None
        else (
            (Path(plugin_data_dir) / LEDGER_FILENAME)
            if plugin_data_dir is not None
            else (Path(data_dir) / "plugin_data" / "coding-journal" / LEDGER_FILENAME)
        )
    )
    with _LEDGER_LOCK:
        pre_ledger = _load_session_ledger(eff_ledger_path)
    ledger_codex_live_sids = _get_ledger_codex_live_sids(pre_ledger, start_iso, end_iso)

    def _report(done: int, stage: str) -> None:
        if progress_cb is not None:
            try:
                progress_cb(done, TOTAL_STAGES, stage)
            except Exception:
                pass

    acc = _JournalAccum(local_tz=local_tz)

    _report(0, "正在扫描 agy 对话日志")
    _scan_agy(acc, resolve_agy_brain_dirs(agy_dir), start_utc, end_utc)

    _report(1, "正在扫描 Codex 活跃与归档会话")
    _scan_codex(
        acc,
        resolve_codex_roots(codex_dir),
        start_utc,
        end_utc,
        ledger_live_sids=ledger_codex_live_sids,
    )

    _report(2, "正在扫描 Claude Code 日志")
    _scan_claude(acc, resolve_claude_home(claude_dir), start_utc, end_utc)

    _report(3, "正在扫描 OpenCode 本地库")
    oc_db, oc_stor = resolve_opencode_dir(opencode_db)
    _scan_opencode(acc, oc_db, oc_stor, start_utc, end_utc)

    _report(4, "正在扫描 Kiro 会话记录")
    _scan_kiro(acc, resolve_kiro_sessions_dir(kiro_dir), start_utc, end_utc)

    _report(5, "正在扫描 Pi 会话日志")
    _scan_pi(acc, resolve_pi_sessions_dir(pi_dir), start_utc, end_utc)

    _report(6, "正在探测 Gemini CLI / Cursor / Copilot")
    _scan_gemini_cli(acc, resolve_gemini_cli_tmp_dir(gemini_cli_dir), start_utc, end_utc)
    _scan_cursor(acc, resolve_cursor_tracking_dir(cursor_dir), start_utc, end_utc)
    _scan_copilot(acc, resolve_copilot_dir(copilot_dir), start_utc, end_utc)

    _report(7, "正在整理项目、增量账本与会话足迹")
    managed_sessions_cnt, projects_map, git_roots, sid_meta = _scan_managed_sessions(data_dir, start_utc, end_utc)

    with _LEDGER_LOCK:
        cur_ledger = _load_session_ledger(eff_ledger_path)
        ledger_archived_sessions, ledger_total_sessions = _sync_and_replay_ledger(
            ledger_path=eff_ledger_path,
            ledger=cur_ledger,
            acc=acc,
            start_iso=start_iso,
            end_iso=end_iso,
            start_ts=start_utc.timestamp(),
            end_ts=end_utc.timestamp(),
            sid_meta=sid_meta,
        )
    acc.source_status["ledger_archived_sessions"] = ledger_archived_sessions
    acc.source_status["ledger_total_sessions"] = ledger_total_sessions
    acc.source_status["ledger"] = {
        "ok": True,
        "archived_sessions": ledger_archived_sessions,
        "total_sessions": ledger_total_sessions,
    }

    _report(8, "正在汇总 Git 战绩与手帐页")
    if skip_git:
        total_commits, repos_scanned = 0, 0
    else:
        total_commits, repos_scanned = _scan_git_commits(git_roots, projects_map, start_local, end_local)

    assistant_name, node_name = _resolve_brand_and_node(data_dir)

    # Aggregate totals across all scanned engines
    total_input = sum(e.input_tokens for e in acc.engines.values())
    total_cread = sum(e.cache_read_tokens for e in acc.engines.values())
    total_cwrite = sum(e.cache_write_tokens for e in acc.engines.values())
    total_output = sum(e.output_tokens for e in acc.engines.values())
    total_tokens = total_input + total_cread + total_cwrite + total_output
    total_requests = sum(e.requests for e in acc.engines.values())
    total_tool_calls = sum(e.tool_calls for e in acc.engines.values())
    total_est_usd = round(sum(e.est_usd for e in acc.engines.values()), 2)
    total_saved_usd = round(sum(e.saved_usd for e in acc.engines.values()), 2)
    log_sessions_cnt = sum(len(e.sessions) for e in acc.engines.values())
    total_sessions = max(log_sessions_cnt, managed_sessions_cnt)

    input_denom = total_input + total_cread + total_cwrite
    cache_hit_pct = round((total_cread / input_denom) * 100.0, 1) if input_denom > 0 else 0.0

    # Active days & streaks
    active_dates = {k for k, v in acc.daily.items() if v.get("tokens", 0) > 0 or v.get("requests", 0) > 0}
    start_iso = start_local.strftime("%Y-%m-%d")
    end_iso = end_local.strftime("%Y-%m-%d")
    active_days = len(active_dates)
    longest_streak, current_streak = compute_streaks(active_dates, end_iso)
    total_days_in_range = max(1, (end_local.date() - start_local.date()).days + 1)

    # Page 2: Dynamic multi-engine roster (all engines that have genuine data!)
    engine_rows: List[Dict[str, Any]] = []
    for eid, es in acc.engines.items():
        etot = es.total_tokens
        has_data = bool(etot > 0 or es.requests > 0 or es.credits > 0)
        if not has_data:
            continue
        share = round((etot / total_tokens) * 100.0, 1) if (total_tokens > 0 and etot > 0) else (
            round((es.requests / total_requests) * 100.0, 1) if total_requests > 0 else 0.0
        )
        engine_rows.append({
            "id": eid,
            "label": _ENGINE_LABELS.get(eid, eid),
            "total_tokens": etot,
            "input_tokens": es.input_tokens,
            "cache_read_tokens": es.cache_read_tokens,
            "output_tokens": es.output_tokens,
            "requests": es.requests,
            "tool_calls": es.tool_calls,
            "sessions": len(es.sessions),
            "credits": round(es.credits, 2),
            "est_usd": round(es.est_usd, 2),
            "share_pct": share,
            "available": True,
            "has_tokens": etot > 0,
        })

    engine_rows.sort(key=lambda r: (r["total_tokens"], r["requests"], r["credits"]), reverse=True)
    active_engines_count = len(engine_rows)

    # Friendly placeholder rows only on a completely empty fresh machine
    if not engine_rows:
        for eid in ("agy", "codex", "claude", "opencode"):
            engine_rows.append({
                "id": eid,
                "label": _ENGINE_LABELS[eid],
                "total_tokens": 0,
                "input_tokens": 0,
                "cache_read_tokens": 0,
                "output_tokens": 0,
                "requests": 0,
                "tool_calls": 0,
                "sessions": 0,
                "credits": 0.0,
                "est_usd": 0.0,
                "share_pct": 0.0,
                "available": False,
                "has_tokens": False,
                "is_primary": False,
            })
    else:
        for idx, row in enumerate(engine_rows):
            row["is_primary"] = bool(idx == 0 and row["available"])

    # Page 3: Top 5 Models
    model_list = sorted(
        acc.models.values(),
        key=lambda m: (m.total_tokens, m.requests),
        reverse=True,
    )
    top_models: List[Dict[str, Any]] = []
    for ms in model_list[:5]:
        mtot = ms.total_tokens
        mshare = round((mtot / total_tokens) * 100.0, 1) if total_tokens > 0 else (
            round((ms.requests / total_requests) * 100.0, 1) if total_requests > 0 else 0.0
        )
        top_models.append({
            "engine": ms.engine,
            "engine_label": _ENGINE_LABELS.get(ms.engine, ms.engine),
            "model": ms.model,
            "label": format_model_label(ms.engine, ms.model),
            "total_tokens": mtot,
            "requests": ms.requests,
            "est_usd": round(ms.est_usd, 2),
            "share_pct": mshare,
        })

    # Page 4: 24h Chronotype
    hourly = [
        {"hour": h, "requests": acc.hourly_req[h], "tokens": acc.hourly_tok[h]}
        for h in range(24)
    ]
    total_h_req = sum(acc.hourly_req)
    q_specs = [
        ("morning", "晨光", "06–11", range(6, 12)),
        ("afternoon", "午后", "12–17", range(12, 18)),
        ("evening", "暮夜", "18–23", range(18, 24)),
        ("late_night", "深夜", "00–05", range(0, 6)),
    ]
    quadrants: List[Dict[str, Any]] = []
    late_req = 0
    late_share = 0.0
    for qid, qlbl, qhrs, hr_range in q_specs:
        qreq = sum(acc.hourly_req[h] for h in hr_range)
        qtok = sum(acc.hourly_tok[h] for h in hr_range)
        qshare = round((qreq / total_h_req) * 100.0, 1) if total_h_req > 0 else 0.0
        if qid == "late_night":
            late_req = qreq
            late_share = qshare
        quadrants.append({
            "id": qid,
            "label": qlbl,
            "hours": qhrs,
            "requests": qreq,
            "tokens": qtok,
            "share_pct": qshare,
        })

    peak_hour = max(range(24), key=lambda h: (acc.hourly_req[h], acc.hourly_tok[h])) if total_h_req > 0 else 15
    peak_hour_label = f"{peak_hour:02d}:00–{(peak_hour + 1) % 24:02d}:00"
    latest_dt = acc.latest_late_dt or acc.latest_any_dt
    latest_record = (
        {"time": latest_dt.strftime("%H:%M"), "date": latest_dt.strftime("%Y-%m-%d")}
        if latest_dt is not None
        else {"time": "--:--", "date": ""}
    )
    persona_title, persona_desc = _pick_chronotype(quadrants, late_share, peak_hour)

    # Page 5: Calendar & Peak Day
    day_values = [
        v["tokens"] if v["tokens"] > 0 else v["requests"] * 1000
        for v in acc.daily.values()
        if (v["tokens"] > 0 or v["requests"] > 0)
    ]
    if day_values:
        svals = sorted(day_values)
        q1 = svals[int(len(svals) * 0.25)]
        q2 = svals[int(len(svals) * 0.55)]
        q3 = svals[int(len(svals) * 0.82)]
    else:
        q1 = q2 = q3 = 1

    days_out: Dict[str, Dict[str, int]] = {}
    weekday_acc = [{"label": lbl, "tokens": 0, "requests": 0, "active_days": 0} for lbl in _WEEKDAY_LABELS]
    peak_day_iso = ""
    peak_day_tok = -1
    peak_day_req = -1

    for iso_day, v in sorted(acc.daily.items()):
        tok = int(v.get("tokens") or 0)
        req = int(v.get("requests") or 0)
        if tok <= 0 and req <= 0:
            continue
        score = tok if tok > 0 else req * 1000
        if score >= q3 and q3 > 0:
            lvl = 4
        elif score >= q2 and q2 > 0:
            lvl = 3
        elif score >= q1 and q1 > 0:
            lvl = 2
        else:
            lvl = 1
        days_out[iso_day] = {"tokens": tok, "requests": req, "level": lvl}

        if (tok, req) > (peak_day_tok, peak_day_req):
            peak_day_tok = tok
            peak_day_req = req
            peak_day_iso = iso_day
        try:
            wd = date.fromisoformat(iso_day).weekday()
            weekday_acc[wd]["tokens"] += tok
            weekday_acc[wd]["requests"] += req
            weekday_acc[wd]["active_days"] += 1
        except ValueError:
            pass

    peak_day_wd = ""
    if peak_day_iso:
        try:
            peak_day_wd = _WEEKDAY_LABELS[date.fromisoformat(peak_day_iso).weekday()]
        except ValueError:
            pass
    busiest_wd = max(weekday_acc, key=lambda w: (w["tokens"], w["requests"])) if any(w["requests"] > 0 for w in weekday_acc) else weekday_acc[2]

    # Page 6: Projects & Git
    proj_sorted = sorted(
        projects_map.values(),
        key=lambda p: (p["sessions"] * 3 + p["commits"], p["sessions"], p["commits"]),
        reverse=True,
    )
    total_proj_weight = sum(max(1, p["sessions"] + p["commits"]) for p in proj_sorted) or 1
    top_projects: List[Dict[str, Any]] = []
    for idx, p in enumerate(proj_sorted[:4]):
        masked = _MASKED_PROJECT_NAMES[idx] if idx < len(_MASKED_PROJECT_NAMES) else f"项目 #{idx + 1}"
        weight = max(1, p["sessions"] + p["commits"])
        top_projects.append({
            "name": p["name"],
            "masked_name": masked,
            "sessions": int(p["sessions"]),
            "commits": int(p["commits"]),
            "engines": sorted(p["engines"]),
            "share_pct": round((weight / total_proj_weight) * 100.0, 1),
        })

    # Page 7: Back cover achievements & warm note
    achievements = _build_achievements(
        total_tokens=total_tokens,
        active_days=active_days,
        longest_streak=longest_streak,
        active_engines=active_engines_count,
        cache_hit_pct=cache_hit_pct,
        late_requests=late_req,
        total_commits=total_commits,
    )
    back_msg = _build_backcover_message(assistant_name, active_days, total_tokens, masked=False)
    masked_back_msg = _build_backcover_message(_MASKED_ASSISTANT_NAME, active_days, total_tokens, masked=True)

    _report(TOTAL_STAGES, "手帐汇总完成")

    return {
        "range": rk,
        "year": target_year,
        "range_label": range_label,
        "start_date": start_iso,
        "end_date": end_iso,
        "generated_at": datetime.now().astimezone().strftime("%Y-%m-%d %H:%M"),
        "identity": {
            "assistant_name": assistant_name,
            "masked_assistant_name": _MASKED_ASSISTANT_NAME,
            "node_name": node_name,
            "masked_node_name": _MASKED_NODE_NAME,
        },
        "overview": {
            "total_tokens": total_tokens,
            "input_tokens": total_input,
            "cache_read_tokens": total_cread,
            "cache_write_tokens": total_cwrite,
            "output_tokens": total_output,
            "total_requests": total_requests,
            "tool_calls": total_tool_calls,
            "sessions_count": total_sessions,
            "est_usd": total_est_usd,
            "saved_usd": total_saved_usd,
            "cache_hit_pct": cache_hit_pct,
            "active_days": active_days,
            "longest_streak": longest_streak,
            "current_streak": current_streak,
            "total_days_in_range": total_days_in_range,
            "active_engines_count": active_engines_count,
        },
        "engines": engine_rows,
        "models": {
            "top_models": top_models,
            "total_models_count": len(model_list),
            "cache_read_tokens": total_cread,
            "cache_hit_pct": cache_hit_pct,
            "saved_usd": total_saved_usd,
        },
        "chronotype": {
            "hourly": hourly,
            "quadrants": quadrants,
            "peak_hour": peak_hour,
            "peak_hour_label": peak_hour_label,
            "peak_hour_requests": acc.hourly_req[peak_hour],
            "latest_record": latest_record,
            "persona_title": persona_title,
            "persona_desc": persona_desc,
        },
        "calendar": {
            "days": days_out,
            "peak_day": {
                "date": peak_day_iso,
                "tokens": max(0, peak_day_tok),
                "requests": max(0, peak_day_req),
                "weekday": peak_day_wd,
            },
            "weekdays": weekday_acc,
            "busiest_weekday": busiest_wd,
        },
        "projects": {
            "top_projects": top_projects,
            "total_projects": len(proj_sorted),
            "total_sessions": total_sessions,
            "managed_sessions": managed_sessions_cnt,
            "total_git_commits": total_commits,
            "git_repos_scanned": repos_scanned,
        },
        "backcover": {
            "assistant_name": assistant_name,
            "masked_assistant_name": _MASKED_ASSISTANT_NAME,
            "message": back_msg,
            "masked_message": masked_back_msg,
            "achievements": achievements,
        },
        "sources": acc.source_status,
    }


class JournalService:
    """Manages progressive background builds, disk caching, and idle RAM eviction."""

    def __init__(self, data_dir: Path, plugin_data_dir: Path) -> None:
        self._data_dir = Path(data_dir)
        self._plugin_data_dir = Path(plugin_data_dir)
        self._plugin_data_dir.mkdir(parents=True, exist_ok=True)
        self._lock = threading.RLock()
        self._mem_cache: Dict[str, Tuple[float, Dict[str, Any]]] = {}
        self._jobs: Dict[str, Dict[str, Any]] = {}
        self._evict_timer: Optional[threading.Timer] = None
        self._closed = False

    def _cache_key(self, range_key: str, year: int) -> str:
        return f"{range_key}_{year}"

    def _disk_path(self, key: str) -> Path:
        return self._plugin_data_dir / f"journal_cache_v3_{key}.json"

    def _touch_idle_evict_locked(self) -> None:
        if self._closed:
            return
        if self._evict_timer is not None:
            self._evict_timer.cancel()
        t = threading.Timer(IDLE_EVICT_SEC, self._evict_memory)
        t.daemon = True
        t.start()
        self._evict_timer = t

    def _evict_memory(self) -> None:
        with self._lock:
            self._mem_cache.clear()
            for k in list(self._jobs.keys()):
                if self._jobs[k].get("status") != "building":
                    self._jobs.pop(k, None)

    def shutdown(self) -> None:
        with self._lock:
            self._closed = True
            if self._evict_timer is not None:
                self._evict_timer.cancel()
                self._evict_timer = None
            self._mem_cache.clear()
            self._jobs.clear()

    def _read_disk_cache(self, key: str) -> Optional[Tuple[float, Dict[str, Any]]]:
        p = self._disk_path(key)
        if not p.is_file():
            return None
        try:
            st = p.stat()
            raw = json.loads(p.read_text(encoding="utf-8"))
            if isinstance(raw, dict) and isinstance(raw.get("overview"), dict):
                return st.st_mtime, raw
        except Exception:
            return None
        return None

    def _write_disk_cache(self, key: str, payload: Dict[str, Any]) -> None:
        p = self._disk_path(key)
        try:
            tmp = p.with_suffix(".tmp")
            tmp.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")
            os.replace(tmp, p)
        except Exception:
            pass

    def _start_job_locked(self, range_key: str, year: int, key: str) -> Dict[str, Any]:
        existing = self._jobs.get(key)
        if existing and existing.get("status") == "building":
            return dict(existing)

        job = {
            "status": "building",
            "done": 0,
            "total": TOTAL_STAGES,
            "stage": "正在准备扫描全部本地引擎",
            "error": "",
            "started_at": time.time(),
        }
        self._jobs[key] = job

        def _progress(done: int, total: int, stage: str) -> None:
            with self._lock:
                cur = self._jobs.get(key)
                if cur is not None:
                    cur["done"] = int(done)
                    cur["total"] = int(total)
                    cur["stage"] = str(stage)

        def _worker() -> None:
            try:
                data = build_journal_summary(
                    data_dir=self._data_dir,
                    plugin_data_dir=self._plugin_data_dir,
                    range_key=range_key,
                    year=year,
                    progress_cb=_progress,
                )
                self._write_disk_cache(key, data)
                with self._lock:
                    if not self._closed:
                        self._mem_cache[key] = (time.time(), data)
                        self._jobs[key] = {
                            "status": "ready",
                            "done": TOTAL_STAGES,
                            "total": TOTAL_STAGES,
                            "stage": "手帐汇总完成",
                            "error": "",
                        }
                        self._touch_idle_evict_locked()
            except Exception as exc:
                with self._lock:
                    self._jobs[key] = {
                        "status": "error",
                        "done": 0,
                        "total": TOTAL_STAGES,
                        "stage": "汇总失败",
                        "error": str(exc),
                    }

        th = threading.Thread(target=_worker, name=f"cj-build-{key}", daemon=True)
        th.start()
        return dict(job)

    def get_summary(
        self,
        range_key: str = "year",
        year: Optional[int] = None,
        force: bool = False,
        mask: bool = False,
    ) -> Dict[str, Any]:
        rk, target_year, _, _, _ = resolve_time_window(range_key, year=year)
        key = self._cache_key(rk, target_year)
        now_ts = time.time()

        def _finalize(resp: Dict[str, Any]) -> Dict[str, Any]:
            d = resp.get("data")
            if isinstance(d, dict):
                _normalize_summary_payload(d)
                if mask:
                    resp["data"] = _apply_mask_to_payload(d)
            return resp

        with self._lock:
            self._touch_idle_evict_locked()
            job = self._jobs.get(key)

            if not force and job and job.get("status") == "building":
                stale_disk = self._read_disk_cache(key)
                return _finalize({
                    "ok": True,
                    "status": "building",
                    "progress": {
                        "done": job.get("done", 0),
                        "total": job.get("total", TOTAL_STAGES),
                        "stage": job.get("stage", ""),
                    },
                    "from_cache": bool(stale_disk),
                    "data": stale_disk[1] if stale_disk else None,
                })

            if not force and key in self._mem_cache:
                ts, payload = self._mem_cache[key]
                if now_ts - ts < MEM_CACHE_TTL_SEC:
                    return _finalize({
                        "ok": True,
                        "status": "ready",
                        "progress": {"done": TOTAL_STAGES, "total": TOTAL_STAGES, "stage": "已就绪"},
                        "from_cache": True,
                        "data": payload,
                    })

            disk = self._read_disk_cache(key)
            if not force and disk is not None:
                mtime, payload = disk
                self._mem_cache[key] = (now_ts, payload)
                is_same_day = payload.get("end_date") == date.today().isoformat() or (rk == "year" and target_year < date.today().year)
                if is_same_day and (now_ts - mtime) < DISK_CACHE_TTL_SEC:
                    return _finalize({
                        "ok": True,
                        "status": "ready",
                        "progress": {"done": TOTAL_STAGES, "total": TOTAL_STAGES, "stage": "来自本地缓存"},
                        "from_cache": True,
                        "data": payload,
                    })
                job_state = self._start_job_locked(rk, target_year, key)
                return _finalize({
                    "ok": True,
                    "status": "building",
                    "progress": {
                        "done": job_state.get("done", 0),
                        "total": job_state.get("total", TOTAL_STAGES),
                        "stage": job_state.get("stage", ""),
                    },
                    "from_cache": True,
                    "data": payload,
                })

            job_state = self._start_job_locked(rk, target_year, key)
            return _finalize({
                "ok": True,
                "status": "building",
                "progress": {
                    "done": job_state.get("done", 0),
                    "total": job_state.get("total", TOTAL_STAGES),
                    "stage": job_state.get("stage", ""),
                },
                "from_cache": bool(disk),
                "data": disk[1] if disk else None,
            })

    def trigger_refresh(self, range_key: str = "year", year: Optional[int] = None) -> Dict[str, Any]:
        rk, target_year, _, _, _ = resolve_time_window(range_key, year=year)
        key = self._cache_key(rk, target_year)
        with self._lock:
            self._mem_cache.pop(key, None)
            self._touch_idle_evict_locked()
            job_state = self._start_job_locked(rk, target_year, key)
            disk = self._read_disk_cache(key)
            disk_data = _normalize_summary_payload(disk[1]) if disk else None
            return {
                "ok": True,
                "status": "building",
                "progress": {
                    "done": job_state.get("done", 0),
                    "total": job_state.get("total", TOTAL_STAGES),
                    "stage": job_state.get("stage", ""),
                },
                "from_cache": bool(disk_data),
                "data": disk_data,
            }


class RefreshBody(BaseModel):
    range: str = "year"
    year: Optional[int] = None


def register(router: APIRouter, ctx: Dict[str, Any]) -> None:
    data_dir = Path(ctx.get("data_dir") or Path.cwd() / "data")
    plugin_data_dir = Path(ctx.get("plugin_data_dir") or (data_dir / "plugin_data" / "coding-journal"))
    svc = JournalService(data_dir=data_dir, plugin_data_dir=plugin_data_dir)

    on_unload = ctx.get("on_unload")
    if callable(on_unload):
        on_unload(svc.shutdown)

    @router.get("/summary")
    def get_summary(
        range: str = "year",
        year: Optional[int] = None,
        force: bool = False,
        mask: bool = False,
    ) -> Dict[str, Any]:
        return svc.get_summary(range_key=range, year=year, force=bool(force), mask=bool(mask))

    @router.post("/refresh")
    def post_refresh(body: Optional[RefreshBody] = None) -> Dict[str, Any]:
        rk = body.range if body else "year"
        yr = body.year if body else None
        return svc.trigger_refresh(range_key=rk, year=yr)

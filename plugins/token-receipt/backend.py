"""Swarmunity Plugin Backend: Local Zero-Token Cross-Engine Token Usage Receipt.

Read-only local log aggregator across agy / Codex / OpenCode / Kiro mounted inside 3721 at
`/api/plugin-api/token-receipt/*`. Zero extra LLM tokens, zero network calls,
never touches 3722, 60s in-memory TTL cache, and graceful per-source degradation.
"""

import asyncio
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
import getpass
import io
import json
import os
from pathlib import Path
import re
import shutil
import socket
import sqlite3
import subprocess
import tempfile
import threading
import time
from typing import Any, Dict, List, Optional, Set, Tuple
import unicodedata
from urllib.parse import quote, urlsplit

from fastapi import APIRouter
import httpx
from starlette.responses import PlainTextResponse

try:
    import tomllib  # type: ignore[import-not-found]
except Exception:
    tomllib = None  # type: ignore[assignment]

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


def _iter_codex_jsonl_lines(path: Path):
    """Stream UTF-8 lines from plain .jsonl or .jsonl.zst safely with minimal RAM."""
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
            proc = None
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

RECEIPT_CACHE_TTL_SEC = 60.0
QUOTA_CACHE_TTL_SEC = 600.0
QUOTA_COOLDOWN_SEC = 15.0
LOCAL_QUOTA_WINDOW_DAYS = 14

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

_RANGE_LABELS: Dict[str, str] = {
    "today": "今日",
    "7d": "近 7 天",
    "30d": "近 30 天",
    "session": "单会话",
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
    if not raw:
        return {"agy": "Gemini", "codex": "Codex", "opencode": "OpenCode", "kiro": "Kiro"}.get(engine, "Unknown")
    low = raw.lower()
    if engine == "agy":
        m = re.match(r"^gemini-(\d+(?:\.\d+)?)-([a-z]+)-([a-z]+)$", low)
        if m:
            tier = m.group(2).capitalize()
            effort = m.group(3).upper() if m.group(3) == "xhigh" else m.group(3).capitalize()
            return f"Gemini {tier} ({effort})"
        m2 = re.match(r"^claude-([a-z]+)-(\d+)-(\d+)-([a-z]+)$", low)
        if m2:
            return f"Claude {m2.group(1).capitalize()} {m2.group(2)}.{m2.group(3)} ({m2.group(4).capitalize()})"
        return raw
    if engine == "codex":
        short = raw.split("/", 1)[-1] if "/" in raw else raw
        if short.lower().startswith("gpt-"):
            short = "GPT-" + short[4:]
        return f"Codex / {short}"
    if engine == "opencode":
        short = raw.split("/", 1)[-1] if "/" in raw else raw
        return f"OpenCode / {short}"
    if engine == "kiro":
        short = raw.split("/", 1)[-1] if "/" in raw else raw
        return f"Kiro / {short}"
    return raw


def format_tokens_short(n: float) -> str:
    v = max(0.0, float(n or 0))
    if v >= 1_000_000_000:
        return f"{v / 1_000_000_000:.2f}B"
    if v >= 1_000_000:
        return f"{v / 1_000_000:.2f}M" if v < 10_000_000 else f"{v / 1_000_000:.1f}M"
    if v >= 1_000:
        return f"{v / 1_000:.1f}K"
    return str(int(round(v)))


def _parse_iso_dt(raw: Any) -> Optional[datetime]:
    if not raw:
        return None
    if isinstance(raw, (int, float)):
        ts = float(raw)
        if ts > 1e12:
            ts /= 1000.0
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


def _resolve_time_window(range_key: str, now_local: Optional[datetime] = None) -> Tuple[Optional[datetime], datetime]:
    now = now_local or datetime.now().astimezone()
    end_utc = now.astimezone(timezone.utc)
    rk = (range_key or "today").strip().lower()
    if rk == "session":
        return None, end_utc
    if rk == "7d":
        start_local = (now - timedelta(days=6)).replace(hour=0, minute=0, second=0, microsecond=0)
        return start_local.astimezone(timezone.utc), end_utc
    if rk == "30d":
        start_local = (now - timedelta(days=29)).replace(hour=0, minute=0, second=0, microsecond=0)
        return start_local.astimezone(timezone.utc), end_utc
    start_local = now.replace(hour=0, minute=0, second=0, microsecond=0)
    return start_local.astimezone(timezone.utc), end_utc


def resolve_agy_brain_dir(override: Optional[Path] = None) -> Path:
    if override is not None:
        return Path(override)
    app_data = os.environ.get("AGY_APP_DATA_DIR", "").strip()
    if app_data:
        p = Path(app_data).expanduser()
        return p if p.name == "brain" else (p / "brain")
    agy_home = os.environ.get("ZHONGLING_AGY_HOME", "").strip()
    if agy_home:
        p = Path(agy_home).expanduser()
        return p if p.name == "brain" else (p / "brain")
    return Path.home() / ".gemini" / "antigravity-cli" / "brain"


def resolve_codex_sessions_dir(override: Optional[Path] = None) -> Path:
    if override is not None:
        return Path(override)
    codex_home = os.environ.get("CODEX_HOME", "").strip()
    if codex_home:
        return Path(codex_home).expanduser() / "sessions"
    return Path.home() / ".codex" / "sessions"


def resolve_opencode_db_path(override: Optional[Path] = None) -> Path:
    if override is not None:
        return Path(override)
    env_db = os.environ.get("OPENCODE_DB_PATH", "").strip()
    if env_db:
        return Path(env_db).expanduser()
    xdg = os.environ.get("XDG_DATA_HOME", "").strip()
    if xdg:
        cand = Path(xdg).expanduser() / "opencode" / "opencode.db"
        if cand.is_file():
            return cand
    home_default = Path.home() / ".local" / "share" / "opencode" / "opencode.db"
    if home_default.is_file() or os.name != "nt":
        return home_default
    local_app = os.environ.get("LOCALAPPDATA", "").strip()
    if local_app:
        win_cand = Path(local_app) / "opencode" / "opencode.db"
        if win_cand.is_file():
            return win_cand
    return home_default


def resolve_kiro_sessions_dir(override: Optional[Path] = None) -> Path:
    if override is not None:
        return Path(override)
    kiro_home = os.environ.get("KIRO_HOME", "").strip()
    if kiro_home:
        p = Path(kiro_home).expanduser()
        return p if p.name == "sessions" else (p / "sessions")
    return Path.home() / ".kiro" / "sessions"


def _resolve_node_name(data_dir: Optional[Path] = None) -> str:
    candidates: List[Path] = []
    if data_dir is not None:
        candidates.append(Path(data_dir) / "relay.json")
        candidates.append(Path(data_dir).parent / "relay.json")
    for p in candidates:
        if p.is_file():
            try:
                cfg = json.loads(p.read_text(encoding="utf-8", errors="replace"))
                nid = str(cfg.get("node_id") or "").strip()
                if nid:
                    return nid
            except Exception:
                pass
    try:
        user = getpass.getuser().strip()
        if user:
            return user
    except Exception:
        pass
    return socket.gethostname() or "local"


@dataclass
class _ModelBucket:
    engine: str
    model: str
    input_tokens: int = 0
    cache_read_tokens: int = 0
    cache_write_tokens: int = 0
    output_tokens: int = 0
    reasoning_tokens: int = 0
    turns: int = 0
    tool_calls: int = 0
    files_read: int = 0
    reported_cost_usd: float = 0.0
    credits: float = 0.0
    sessions: Set[str] = field(default_factory=set)

    @property
    def total_tokens(self) -> int:
        return self.input_tokens + self.cache_read_tokens + self.cache_write_tokens + self.output_tokens


@dataclass
class _ScanAccum:
    buckets: Dict[Tuple[str, str], _ModelBucket] = field(default_factory=dict)
    sessions_seen: Set[str] = field(default_factory=set)
    session_titles: Dict[str, str] = field(default_factory=dict)
    session_engines: Dict[str, str] = field(default_factory=dict)
    min_dt: Optional[datetime] = None
    max_dt: Optional[datetime] = None
    peak_context_tokens: int = 0
    peak_context_pct: int = 0
    source_status: Dict[str, Dict[str, Any]] = field(default_factory=dict)

    def get_bucket(self, engine: str, model: str) -> _ModelBucket:
        clean_m = str(model or "").strip() or f"{engine}-default"
        key = (engine, clean_m)
        b = self.buckets.get(key)
        if b is None:
            b = _ModelBucket(engine=engine, model=clean_m)
            self.buckets[key] = b
        return b

    def record_dt(self, dt: Optional[datetime]) -> None:
        if dt is None:
            return
        if self.min_dt is None or dt < self.min_dt:
            self.min_dt = dt
        if self.max_dt is None or dt > self.max_dt:
            self.max_dt = dt


def _scan_agy(
    acc: _ScanAccum,
    brain_dir: Path,
    start_dt: Optional[datetime],
    end_dt: datetime,
    session_id: str = "",
) -> None:
    if not brain_dir.is_dir():
        acc.source_status["agy"] = {"ok": False, "reason": "未找到 agy 本地目录"}
        return

    start_ts = start_dt.timestamp() if start_dt is not None else 0.0
    target_sid = session_id.strip()
    candidates: List[Tuple[str, Path]] = []

    try:
        if target_sid:
            tf = brain_dir / target_sid / ".system_generated" / "logs" / "transcript.jsonl"
            if tf.is_file():
                candidates.append((target_sid, tf))
        else:
            for entry in brain_dir.iterdir():
                if not entry.is_dir():
                    continue
                tf = entry / ".system_generated" / "logs" / "transcript.jsonl"
                try:
                    st = tf.stat()
                except OSError:
                    continue
                if start_ts > 0 and st.st_mtime < (start_ts - 60.0):
                    continue
                candidates.append((entry.name, tf))
    except Exception as exc:
        acc.source_status["agy"] = {"ok": False, "reason": f"扫描 agy 目录失败: {exc}"}
        return

    scanned_files = 0
    for sid, tf in candidates:
        scanned_files += 1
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

                    dt = _parse_iso_dt(d.get("created_at") or d.get("timestamp"))
                    if start_dt is not None and dt is not None and dt < start_dt:
                        continue
                    if dt is not None and dt > end_dt:
                        continue

                    inp = int(d.get("input_tokens") or 0)
                    cread = int(d.get("cache_read_tokens") or 0)
                    cwrite = int(d.get("cache_write_tokens") or 0)
                    out = int(d.get("output_tokens") or 0)
                    tool_calls = d.get("tool_calls")
                    tc_count = len(tool_calls) if isinstance(tool_calls, list) else 0
                    files_read = 0
                    if isinstance(tool_calls, list):
                        for tc in tool_calls:
                            tname = str((tc.get("name") or tc.get("tool") or "") if isinstance(tc, dict) else tc).lower()
                            if "read" in tname or "view" in tname:
                                files_read += 1

                    if inp <= 0 and cread <= 0 and out <= 0 and cwrite <= 0 and tc_count <= 0:
                        continue

                    model = str(d.get("model") or "gemini-default").strip()
                    b = acc.get_bucket("agy", model)
                    b.input_tokens += max(0, inp)
                    b.cache_read_tokens += max(0, cread)
                    b.cache_write_tokens += max(0, cwrite)
                    b.output_tokens += max(0, out)
                    if inp > 0 or cread > 0 or out > 0:
                        b.turns += 1
                    b.tool_calls += tc_count
                    b.files_read += files_read
                    b.sessions.add(sid)
                    acc.sessions_seen.add(f"agy:{sid}")
                    acc.session_engines[sid] = "agy"
                    acc.record_dt(dt)
                    ctx_step = max(0, inp) + max(0, cread)
                    if ctx_step > acc.peak_context_tokens:
                        acc.peak_context_tokens = ctx_step
        except Exception:
            continue

    acc.source_status["agy"] = {"ok": True, "files": scanned_files}


def _iter_codex_session_files(
    sessions_dir: Path,
    start_dt: Optional[datetime],
    session_id: str = "",
) -> List[Path]:
    if not sessions_dir.is_dir():
        return []
    start_ts = start_dt.timestamp() if start_dt is not None else 0.0
    min_date_str = ""
    if start_dt is not None and not session_id:
        min_date_str = (start_dt - timedelta(days=1)).strftime("%Y/%m/%d")

    out: List[Path] = []
    target_sid = session_id.strip()
    try:
        for year_dir in sessions_dir.iterdir():
            if not year_dir.is_dir():
                if year_dir.suffix == ".jsonl":
                    if target_sid and target_sid not in year_dir.name:
                        continue
                    try:
                        if start_ts > 0 and year_dir.stat().st_mtime < (start_ts - 60.0):
                            continue
                    except OSError:
                        continue
                    out.append(year_dir)
                continue
            if not year_dir.name.isdigit():
                continue
            for month_dir in year_dir.iterdir():
                if not month_dir.is_dir() or not month_dir.name.isdigit():
                    continue
                for day_dir in month_dir.iterdir():
                    if not day_dir.is_dir() or not day_dir.name.isdigit():
                        continue
                    day_key = f"{year_dir.name}/{month_dir.name.zfill(2)}/{day_dir.name.zfill(2)}"
                    if min_date_str and day_key < min_date_str:
                        try:
                            if day_dir.stat().st_mtime < (start_ts - 60.0):
                                continue
                        except OSError:
                            continue
                    for jf in day_dir.iterdir():
                        if not jf.is_file() or not (jf.suffix == ".jsonl" or jf.name.endswith(".jsonl.zst")):
                            continue
                        if target_sid and target_sid not in jf.name:
                            continue
                        try:
                            if start_ts > 0 and jf.stat().st_mtime < (start_ts - 60.0):
                                continue
                        except OSError:
                            continue
                        out.append(jf)
    except Exception:
        return out
    arch_dir = sessions_dir.parent / "archived_sessions"
    if arch_dir.is_dir():
        try:
            for jf in arch_dir.iterdir():
                if not jf.is_file() or not (jf.suffix == ".jsonl" or jf.name.endswith(".jsonl.zst")):
                    continue
                if target_sid and target_sid not in jf.name:
                    continue
                try:
                    if start_ts > 0 and jf.stat().st_mtime < (start_ts - 60.0):
                        continue
                except OSError:
                    continue
                out.append(jf)
        except Exception:
            pass
    return out


def _scan_codex(
    acc: _ScanAccum,
    sessions_dir: Path,
    start_dt: Optional[datetime],
    end_dt: datetime,
    session_id: str = "",
) -> None:
    if not sessions_dir.is_dir():
        acc.source_status["codex"] = {"ok": False, "reason": "未找到 Codex 本地会话目录"}
        return

    files = _iter_codex_session_files(sessions_dir, start_dt, session_id=session_id)
    scanned_files = 0
    for jf in files:
        scanned_files += 1
        sid = jf.name.removesuffix(".zst").removesuffix(".jsonl")
        cur_model = "codex-default"
        prev_total: Optional[Tuple[int, int, int, int, int]] = None
        pending_tools = 0
        pending_reads = 0

        try:
            if True:
                for raw_line in _iter_codex_jsonl_lines(jf):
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
                        and '"web_search_call"' not in line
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
                        meta_sid = str(payload.get("session_id") or payload.get("id") or "").strip()
                        if meta_sid:
                            sid = meta_sid
                        if session_id and session_id.strip() and sid != session_id.strip():
                            break
                        continue

                    if etype == "turn_context":
                        m = str(payload.get("model") or "").strip()
                        if m:
                            cur_model = m
                        continue

                    if etype == "world_state":
                        cm = ((payload.get("state") or {}).get("collaboration_mode") or {})
                        if isinstance(cm, dict):
                            m = str(cm.get("model") or "").strip()
                            if m:
                                cur_model = m
                        continue

                    if etype == "token_usage_record":
                        # Borrow model name only; tokens are counted via event_msg/token_count
                        m = str(payload.get("model") or "").strip()
                        if m:
                            cur_model = m
                        continue

                    dt = _parse_iso_dt(d.get("timestamp") or payload.get("timestamp"))
                    in_window = True
                    if start_dt is not None and dt is not None and dt < start_dt:
                        in_window = False
                    if dt is not None and dt > end_dt:
                        in_window = False

                    if etype == "response_item":
                        ptype = str(payload.get("type") or "")
                        if ptype in ("function_call", "custom_tool_call", "web_search_call") and in_window:
                            pending_tools += 1
                            cname = str(payload.get("name") or "").lower()
                            if "read" in cname or "cat" in cname or "view" in cname:
                                pending_reads += 1
                        continue

                    if etype == "event_msg" and payload.get("type") == "token_count":
                        info = payload.get("info")
                        if not isinstance(info, dict):
                            continue
                        tot = info.get("total_token_usage")
                        last = info.get("last_token_usage")

                        delta_in_total = 0
                        delta_cached = 0
                        delta_cwrite = 0
                        delta_out = 0
                        delta_reason = 0

                        if isinstance(tot, dict):
                            cur_tot = (
                                int(tot.get("input_tokens") or 0),
                                int(tot.get("cached_input_tokens") or 0),
                                int(tot.get("cache_write_input_tokens") or 0),
                                int(tot.get("output_tokens") or 0),
                                int(tot.get("reasoning_output_tokens") or 0),
                            )
                            if prev_total == cur_tot:
                                continue
                            if prev_total is not None and all(cur_tot[i] >= prev_total[i] for i in range(5)):
                                delta_in_total = cur_tot[0] - prev_total[0]
                                delta_cached = cur_tot[1] - prev_total[1]
                                delta_cwrite = cur_tot[2] - prev_total[2]
                                delta_out = cur_tot[3] - prev_total[3]
                                delta_reason = cur_tot[4] - prev_total[4]
                            elif isinstance(last, dict):
                                delta_in_total = int(last.get("input_tokens") or 0)
                                delta_cached = int(last.get("cached_input_tokens") or 0)
                                delta_cwrite = int(last.get("cache_write_input_tokens") or 0)
                                delta_out = int(last.get("output_tokens") or 0)
                                delta_reason = int(last.get("reasoning_output_tokens") or 0)
                            else:
                                delta_in_total, delta_cached, delta_cwrite, delta_out, delta_reason = cur_tot
                            prev_total = cur_tot
                        elif isinstance(last, dict):
                            delta_in_total = int(last.get("input_tokens") or 0)
                            delta_cached = int(last.get("cached_input_tokens") or 0)
                            delta_cwrite = int(last.get("cache_write_input_tokens") or 0)
                            delta_out = int(last.get("output_tokens") or 0)
                            delta_reason = int(last.get("reasoning_output_tokens") or 0)
                        else:
                            continue

                        if not in_window:
                            continue
                        if delta_in_total <= 0 and delta_cached <= 0 and delta_out <= 0 and delta_cwrite <= 0:
                            continue

                        uncached_in = max(0, delta_in_total - delta_cached)
                        b = acc.get_bucket("codex", cur_model)
                        b.input_tokens += uncached_in
                        b.cache_read_tokens += max(0, delta_cached)
                        b.cache_write_tokens += max(0, delta_cwrite)
                        b.output_tokens += max(0, delta_out)
                        b.reasoning_tokens += max(0, delta_reason)
                        b.turns += 1
                        if pending_tools > 0:
                            b.tool_calls += pending_tools
                            b.files_read += pending_reads
                            pending_tools = 0
                            pending_reads = 0
                        b.sessions.add(sid)
                        acc.sessions_seen.add(f"codex:{sid}")
                        acc.session_engines[sid] = "codex"
                        acc.record_dt(dt)

                        step_ctx = max(0, delta_in_total)
                        if step_ctx > acc.peak_context_tokens:
                            acc.peak_context_tokens = step_ctx
                        ctx_win = int(info.get("model_context_window") or 0)
                        if ctx_win > 0 and step_ctx > 0:
                            pct = min(100, int(round((step_ctx / ctx_win) * 100)))
                            if pct > acc.peak_context_pct:
                                acc.peak_context_pct = pct

            if pending_tools > 0 and f"codex:{sid}" in acc.sessions_seen:
                b = acc.get_bucket("codex", cur_model)
                b.tool_calls += pending_tools
                b.files_read += pending_reads
        except Exception:
            continue

    acc.source_status["codex"] = {"ok": True, "files": scanned_files}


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


def _scan_opencode(
    acc: _ScanAccum,
    db_path: Path,
    start_dt: Optional[datetime],
    end_dt: datetime,
    session_id: str = "",
) -> None:
    if not db_path.is_file():
        acc.source_status["opencode"] = {"ok": False, "reason": "未找到 OpenCode 本地数据库"}
        return

    quoted_db = quote(str(db_path.resolve()), safe="/:\\")
    uri = f"file:{quoted_db}?mode=ro"
    conn: Optional[sqlite3.Connection] = None
    try:
        conn = sqlite3.connect(uri, uri=True, timeout=2.0)
        conn.row_factory = sqlite3.Row
        cur = conn.cursor()

        tables = {
            str(r[0])
            for r in cur.execute("SELECT name FROM sqlite_master WHERE type='table'").fetchall()
        }
        start_ms = int(start_dt.timestamp() * 1000) if start_dt is not None else 0
        target_sid = session_id.strip()

        session_meta: Dict[str, Dict[str, Any]] = {}
        if "session" in tables:
            s_cols = {str(r[1]) for r in cur.execute("PRAGMA table_info(session)").fetchall()}
            sel_cols = [
                c
                for c in (
                    "id",
                    "title",
                    "model",
                    "cost",
                    "tokens_input",
                    "tokens_output",
                    "tokens_reasoning",
                    "tokens_cache_read",
                    "tokens_cache_write",
                    "time_created",
                    "time_updated",
                )
                if c in s_cols
            ]
            if "id" in sel_cols:
                q = f"SELECT {', '.join(sel_cols)} FROM session"
                params: List[Any] = []
                if target_sid:
                    q += " WHERE id = ?"
                    params.append(target_sid)
                for row in cur.execute(q, params).fetchall():
                    rd = dict(row)
                    session_meta[str(rd["id"])] = rd

        sessions_with_msg_tokens: Set[str] = set()
        rows_read = 0

        if "message" in tables:
            m_cols = {str(r[1]) for r in cur.execute("PRAGMA table_info(message)").fetchall()}
            has_direct_toks = "tokens_input" in m_cols or "tokens_output" in m_cols
            sel = [
                c
                for c in (
                    "id",
                    "session_id",
                    "time_created",
                    "time_updated",
                    "data",
                    "model",
                    "cost",
                    "tokens_input",
                    "tokens_output",
                    "tokens_reasoning",
                    "tokens_cache_read",
                    "tokens_cache_write",
                )
                if c in m_cols
            ]
            if "session_id" in sel:
                conds: List[str] = []
                params2: List[Any] = []
                if target_sid:
                    conds.append("session_id = ?")
                    params2.append(target_sid)
                if start_ms > 0 and "time_created" in m_cols:
                    conds.append("(time_created >= ? OR (time_created < 100000000000 AND time_created >= ?))")
                    params2.extend([start_ms, int(start_ms // 1000)])
                where_sql = f" WHERE {' AND '.join(conds)}" if conds else ""
                q2 = f"SELECT {', '.join(sel)} FROM message{where_sql}"

                for row in cur.execute(q2, params2).fetchall():
                    rows_read += 1
                    rd = dict(row)
                    sid = str(rd.get("session_id") or "")
                    if not sid:
                        continue
                    dt = _parse_iso_dt(rd.get("time_created") or rd.get("time_updated"))
                    if start_dt is not None and dt is not None and dt < start_dt:
                        continue
                    if dt is not None and dt > end_dt:
                        continue

                    inp = cread = cwrite = out = reasoning = 0
                    cost = 0.0
                    model = ""
                    is_tool_turn = False

                    if has_direct_toks:
                        inp = int(rd.get("tokens_input") or 0)
                        out = int(rd.get("tokens_output") or 0)
                        reasoning = int(rd.get("tokens_reasoning") or 0)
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
                                reasoning = int(toks.get("reasoning") or 0)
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
                                is_tool_turn = True

                    if (inp + out + cread + cwrite) <= 0:
                        continue

                    if (not model or model == "opencode-default") and sid in session_meta:
                        model = _extract_opencode_model(session_meta[sid].get("model"))

                    b = acc.get_bucket("opencode", model)
                    b.input_tokens += max(0, inp)
                    b.cache_read_tokens += max(0, cread)
                    b.cache_write_tokens += max(0, cwrite)
                    b.output_tokens += max(0, out)
                    b.reasoning_tokens += max(0, reasoning)
                    b.reported_cost_usd += max(0.0, cost)
                    b.turns += 1
                    if is_tool_turn:
                        b.tool_calls += 1
                    b.sessions.add(sid)
                    sessions_with_msg_tokens.add(sid)
                    acc.sessions_seen.add(f"opencode:{sid}")
                    acc.session_engines[sid] = "opencode"
                    if sid in session_meta and session_meta[sid].get("title"):
                        acc.session_titles[sid] = str(session_meta[sid]["title"])
                    acc.record_dt(dt)
                    step_ctx = max(0, inp) + max(0, cread)
                    if step_ctx > acc.peak_context_tokens:
                        acc.peak_context_tokens = step_ctx

        for sid, sm in session_meta.items():
            if sid in sessions_with_msg_tokens:
                continue
            inp = int(sm.get("tokens_input") or 0)
            out = int(sm.get("tokens_output") or 0)
            reasoning = int(sm.get("tokens_reasoning") or 0)
            cread = int(sm.get("tokens_cache_read") or 0)
            cwrite = int(sm.get("tokens_cache_write") or 0)
            if (inp + out + cread + cwrite) <= 0:
                continue
            dt = _parse_iso_dt(sm.get("time_updated") or sm.get("time_created"))
            if start_dt is not None and dt is not None and dt < start_dt:
                continue
            if dt is not None and dt > end_dt:
                continue
            model = _extract_opencode_model(sm.get("model"))
            b = acc.get_bucket("opencode", model)
            b.input_tokens += max(0, inp)
            b.cache_read_tokens += max(0, cread)
            b.cache_write_tokens += max(0, cwrite)
            b.output_tokens += max(0, out)
            b.reasoning_tokens += max(0, reasoning)
            b.reported_cost_usd += max(0.0, float(sm.get("cost") or 0.0))
            b.turns += 1
            b.sessions.add(sid)
            acc.sessions_seen.add(f"opencode:{sid}")
            acc.session_engines[sid] = "opencode"
            if sm.get("title"):
                acc.session_titles[sid] = str(sm["title"])
            acc.record_dt(dt)
            step_ctx = max(0, inp) + max(0, cread)
            if step_ctx > acc.peak_context_tokens:
                acc.peak_context_tokens = step_ctx

        acc.source_status["opencode"] = {"ok": True, "rows": rows_read, "sessions": len(session_meta)}
    except Exception as exc:
        acc.source_status["opencode"] = {"ok": False, "reason": f"读取 OpenCode 数据库失败: {exc}"}
    finally:
        if conn is not None:
            try:
                conn.close()
            except Exception:
                pass


def _extract_kiro_tokens(obj: Dict[str, Any]) -> Tuple[int, int, int, int]:
    if not isinstance(obj, dict):
        return 0, 0, 0, 0

    def _from_dict(u: Dict[str, Any]) -> Tuple[int, int, int, int]:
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
            res = _from_dict(sub)
            if sum(res) > 0:
                return res
    return 0, 0, 0, 0


def _scan_kiro(
    acc: _ScanAccum,
    sessions_dir: Path,
    start_dt: Optional[datetime],
    end_dt: datetime,
    session_id: str = "",
) -> None:
    if not sessions_dir.is_dir():
        acc.source_status["kiro"] = {"ok": False, "reason": "未找到 Kiro 本地会话目录"}
        return

    target_sid = session_id.strip()
    start_ts = start_dt.timestamp() if start_dt is not None else 0.0
    scanned_files = 0

    def _record_kiro(
        sid: str,
        title: str,
        model: str,
        dt: Optional[datetime],
        *,
        turns: int = 0,
        tools: int = 0,
        reads: int = 0,
        credits: float = 0.0,
        inp: int = 0,
        cread: int = 0,
        cwrite: int = 0,
        out: int = 0,
    ) -> None:
        if start_dt is not None and dt is not None and dt < start_dt:
            return
        if dt is not None and dt > end_dt:
            return
        if turns <= 0 and tools <= 0 and credits <= 0.0 and (inp + cread + cwrite + out) <= 0:
            return
        b = acc.get_bucket("kiro", model or "auto")
        b.input_tokens += max(0, inp)
        b.cache_read_tokens += max(0, cread)
        b.cache_write_tokens += max(0, cwrite)
        b.output_tokens += max(0, out)
        b.turns += max(0, turns)
        b.tool_calls += max(0, tools)
        b.files_read += max(0, reads)
        b.credits += max(0.0, credits)
        b.sessions.add(sid)
        acc.sessions_seen.add(f"kiro:{sid}")
        acc.session_engines[sid] = "kiro"
        if title:
            acc.session_titles[sid] = title
        acc.record_dt(dt)
        step_ctx = max(0, inp) + max(0, cread)
        if step_ctx > acc.peak_context_tokens:
            acc.peak_context_tokens = step_ctx

    def _scan_jsonl(jf: Path, sid: str, title: str, default_model: str, default_dt: Optional[datetime]) -> None:
        nonlocal scanned_files
        try:
            st = jf.stat()
            if st.st_size <= 0:
                return
            if start_ts > 0 and not target_sid and st.st_mtime < (start_ts - 60.0):
                return
        except OSError:
            return

        scanned_files += 1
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
                    dt = _parse_iso_dt(d.get("timestamp") or payload.get("timestamp") or d.get("created_at")) or default_dt
                    m = str(payload.get("modelId") or payload.get("model") or d.get("model") or "").strip()
                    if m:
                        cur_model = m

                    ptype = str(payload.get("type") or d.get("type") or "")
                    if ptype == "session_metadata" and payload.get("key") == "contextUsage":
                        val = payload.get("value")
                        if isinstance(val, dict) and val.get("usagePercentage") is not None:
                            try:
                                pct = min(100, int(round(float(val["usagePercentage"]))))
                                if pct > acc.peak_context_pct:
                                    acc.peak_context_pct = pct
                            except (TypeError, ValueError):
                                pass
                        continue

                    if ptype == "usage_summary":
                        pts = payload.get("promptTurnSummaries")
                        turn_credits = 0.0
                        turn_tools = 0
                        turn_reads = 0
                        if isinstance(pts, list):
                            for item in pts:
                                if not isinstance(item, dict):
                                    continue
                                if item.get("usage") is not None:
                                    try:
                                        turn_credits += max(0.0, float(item.get("usage") or 0.0))
                                    except (TypeError, ValueError):
                                        pass
                                ut = item.get("usedTools")
                                if isinstance(ut, list):
                                    turn_tools += len(ut)
                                    for tn in ut:
                                        tns = str(tn).lower()
                                        if "read" in tns or "view" in tns:
                                            turn_reads += 1
                        inp, cread, cwrite, out = _extract_kiro_tokens(payload)
                        _record_kiro(
                            sid,
                            title,
                            cur_model,
                            dt,
                            turns=1,
                            tools=turn_tools,
                            reads=turn_reads,
                            credits=turn_credits,
                            inp=inp,
                            cread=cread,
                            cwrite=cwrite,
                            out=out,
                        )
                        continue

                    inp, cread, cwrite, out = _extract_kiro_tokens(payload)
                    if (inp + cread + cwrite + out) == 0 and payload is not d:
                        inp, cread, cwrite, out = _extract_kiro_tokens(d)
                    tc = payload.get("tool_calls") if isinstance(payload.get("tool_calls"), list) else []
                    if (inp + cread + cwrite + out) > 0 or len(tc) > 0:
                        reads = sum(
                            1
                            for x in tc
                            if "read" in str((x.get("name") or "") if isinstance(x, dict) else x).lower()
                        )
                        _record_kiro(
                            sid,
                            title,
                            cur_model,
                            dt,
                            turns=1 if (inp + cread + cwrite + out) > 0 else 0,
                            tools=len(tc),
                            reads=reads,
                            credits=0.0,
                            inp=inp,
                            cread=cread,
                            cwrite=cwrite,
                            out=out,
                        )
        except Exception:
            pass

    try:
        for bucket in sessions_dir.iterdir():
            if not bucket.is_dir() or bucket.name.startswith("."):
                continue
            if bucket.name == "cli":
                for meta_file in bucket.glob("*.json"):
                    sid = meta_file.stem
                    title = ""
                    default_model = "auto"
                    default_dt: Optional[datetime] = None
                    try:
                        meta = json.loads(meta_file.read_text(encoding="utf-8", errors="replace"))
                        if isinstance(meta, dict):
                            sid = str(meta.get("session_id") or sid)
                            if target_sid and sid != target_sid:
                                continue
                            title = str(meta.get("title") or "").strip()
                            default_dt = _parse_iso_dt(meta.get("updated_at") or meta.get("created_at"))
                            sstate = meta.get("session_state") if isinstance(meta.get("session_state"), dict) else {}
                            rts = sstate.get("rts_model_state") if isinstance(sstate.get("rts_model_state"), dict) else {}
                            minfo = rts.get("model_info") if isinstance(rts.get("model_info"), dict) else {}
                            if minfo.get("model_id") or minfo.get("model_name"):
                                default_model = str(minfo.get("model_id") or minfo.get("model_name"))
                            cmeta = sstate.get("conversation_metadata") if isinstance(sstate.get("conversation_metadata"), dict) else {}
                            utm = cmeta.get("user_turn_metadatas")
                            if isinstance(utm, list):
                                for turn in utm:
                                    if not isinstance(turn, dict):
                                        continue
                                    tdt = _parse_iso_dt(turn.get("timestamp") or turn.get("created_at")) or default_dt
                                    tmodel = str(turn.get("model_id") or turn.get("model") or default_model)
                                    tcred = 0.0
                                    for ck in ("credits", "usage", "credit_usage"):
                                        if isinstance(turn.get(ck), (int, float)):
                                            tcred += max(0.0, float(turn[ck]))
                                            break
                                    inp, cread, cwrite, out = _extract_kiro_tokens(turn)
                                    _record_kiro(
                                        sid,
                                        title,
                                        tmodel,
                                        tdt,
                                        turns=1 if (tcred > 0 or (inp + cread + cwrite + out) > 0) else 0,
                                        credits=tcred,
                                        inp=inp,
                                        cread=cread,
                                        cwrite=cwrite,
                                        out=out,
                                    )
                    except Exception:
                        if target_sid and sid != target_sid:
                            continue
                    jl = bucket / f"{meta_file.stem}.jsonl"
                    if jl.is_file():
                        _scan_jsonl(jl, sid, title, default_model, default_dt)
                continue

            for sess_dir in bucket.iterdir():
                if not sess_dir.is_dir() or sess_dir.name.startswith("."):
                    continue
                meta_file = sess_dir / "session.json"
                if not meta_file.is_file():
                    continue
                sid = sess_dir.name
                title = ""
                default_model = "auto"
                default_dt = None
                try:
                    meta = json.loads(meta_file.read_text(encoding="utf-8", errors="replace"))
                    if isinstance(meta, dict):
                        sid = str(meta.get("id") or sid)
                        if target_sid and sid != target_sid:
                            continue
                        title = str(meta.get("title") or "").strip()
                        default_dt = _parse_iso_dt(meta.get("lastModifiedAt") or meta.get("createdAt"))
                        if meta.get("modelId") or meta.get("model"):
                            default_model = str(meta.get("modelId") or meta.get("model"))
                except Exception:
                    if target_sid and sid != target_sid:
                        continue

                msg_file = sess_dir / "messages.jsonl"
                if msg_file.is_file():
                    _scan_jsonl(msg_file, sid, title, default_model, default_dt)
                sub_dir = sess_dir / "sub-executions"
                if sub_dir.is_dir():
                    for sf in sub_dir.glob("*.jsonl"):
                        if sf.is_file():
                            _scan_jsonl(sf, sid, title, default_model, default_dt)
    except Exception as exc:
        acc.source_status["kiro"] = {"ok": False, "reason": f"扫描 Kiro 目录失败: {exc}"}
        return

    acc.source_status["kiro"] = {"ok": True, "files": scanned_files}


def _build_fun_comparison(total_tokens: int, est_usd: float) -> str:
    if total_tokens <= 0:
        return "暂无 Token 消耗，随时准备开工"
    cups = est_usd / 4.5
    novellas = total_tokens / 400_000.0
    parts: List[str] = []
    if cups >= 0.1:
        parts.append(f"约合 {cups:.1f} 杯美式")
    else:
        parts.append("不到 0.1 杯美式")
    if novellas >= 1.0:
        parts.append(f"相当于精读 {int(round(novellas))} 本短篇小说")
    elif total_tokens >= 1000:
        pages = max(1, int(round(total_tokens / 600.0)))
        parts.append(f"相当于翻完 {pages} 页技术文档")
    else:
        parts.append(f"共 {total_tokens} tokens")
    return " · ".join(parts)


def _display_width(text: str) -> int:
    w = 0
    for ch in text:
        w += 2 if unicodedata.east_asian_width(ch) in ("W", "F") else 1
    return w


def render_ascii_receipt(data: Dict[str, Any]) -> str:
    width = 44
    hr = "-" * width
    dbl = "=" * width

    def lr(left: str, right: str) -> str:
        gap = max(1, width - _display_width(left) - _display_width(right))
        return f"{left}{' ' * gap}{right}"

    def center_cjk(text: str) -> str:
        pad = max(0, width - _display_width(text))
        left_p = pad // 2
        return f"{' ' * left_p}{text}"

    node = str(data.get("node") or "local")
    range_label = str(data.get("range_label") or data.get("range") or "今日")
    date_str = str(data.get("date_label") or datetime.now().strftime("%Y-%m-%d"))
    receipt_no = str(data.get("receipt_no") or "#SW-000000")
    sessions_cnt = int(data.get("sessions_count") or 0)

    lines: List[str] = [
        dbl,
        center_cjk("SWARMUNITY"),
        center_cjk("本地 AI 用量热敏小票"),
        dbl,
        lr(f"节点：{node}", f"{date_str} {range_label}"),
        lr(f"单号：{receipt_no}", f"会话：{sessions_cnt} 个"),
        hr,
        lr("引擎 / 模型", "列表估算"),
        hr,
    ]

    items = data.get("models") or []
    if not items:
        lines.append(center_cjk("（当前周期暂无本地 Token 记录）"))
    else:
        for it in items:
            eng = str(it.get("engine") or "").upper()[:3]
            badge = {"AGY": "[agy]", "COD": "[Codex]", "OPE": "[OpenCode]", "KIR": "[Kiro]"}.get(eng, f"[{eng}]")
            lbl = str(it.get("label") or it.get("model") or "未知模型")[:22]
            val = f"${float(it.get('estimated_api_value_usd') or 0.0):.2f}"
            lines.append(lr(f"{badge} {lbl}", val))
            cr = float(it.get("credits") or 0.0)
            if str(it.get("engine") or "") == "kiro" and int(it.get("total_tokens") or 0) == 0 and cr > 0:
                sub = f"  消耗 {cr:.2f} Credits"
            else:
                sub = (
                    f"  输入 {format_tokens_short(it.get('input_tokens', 0))} "
                    f"缓存 {format_tokens_short(it.get('cache_read_tokens', 0))} "
                    f"输出 {format_tokens_short(it.get('output_tokens', 0))}"
                )
                if cr > 0:
                    sub += f" · {cr:.2f}Cr"
            turns = f"{int(it.get('turns_count') or 0)} 轮"
            lines.append(lr(sub, turns))

    lines.append(hr)
    hit = float(data.get("cache_hit_rate") or 0.0)
    saved = float(data.get("cache_saved_usd") or 0.0)
    lines.append(lr(f"缓存命中率 {hit:.1f}%", f"已省 ${saved:.2f}"))

    lines.append(dbl)
    lines.append(lr("总计用量", format_tokens_short(data.get("total_tokens", 0))))
    lines.append(lr("官方列表等价（非实付）", f"${float(data.get('estimated_api_value_usd') or 0.0):.2f}"))
    lines.append(
        lr(
            f"工具调用 {int(data.get('tool_calls_count') or 0)} 次 · {int(data.get('turns_count') or 0)} 轮",
            "本地零耗",
        )
    )
    lines.append(hr)
    fun = str(data.get("fun_comparison") or "").strip()
    if fun:
        lines.append(center_cjk(fun))
    lines.append(center_cjk("感谢使用 SWARMUNITY · 祝开发顺利"))
    barcode = str(data.get("barcode_text") or "")
    if barcode:
        lines.append(center_cjk(f"* {barcode} *"))
    lines.append(dbl)
    return "\n".join(lines)


class UsageReceiptAggregator:
    def __init__(
        self,
        *,
        data_dir: Optional[Path] = None,
        agy_brain_dir: Optional[Path] = None,
        codex_sessions_dir: Optional[Path] = None,
        opencode_db_path: Optional[Path] = None,
        kiro_sessions_dir: Optional[Path] = None,
        ttl_sec: float = RECEIPT_CACHE_TTL_SEC,
        node_name: Optional[str] = None,
    ) -> None:
        self._data_dir = data_dir
        self._agy_brain_dir = agy_brain_dir
        self._codex_sessions_dir = codex_sessions_dir
        self._opencode_db_path = opencode_db_path
        self._kiro_sessions_dir = kiro_sessions_dir
        self._ttl_sec = max(0.0, float(ttl_sec))
        self._node_name = node_name
        self._lock = threading.Lock()
        self._cache: Dict[Tuple[str, str, str], Tuple[float, Dict[str, Any]]] = {}
        self._last_access_mono: float = 0.0
        self._evict_timer: Optional[threading.Timer] = None

    def _schedule_idle_evict_locked(self) -> None:
        self._last_access_mono = time.monotonic()
        if self._evict_timer is not None:
            try:
                self._evict_timer.cancel()
            except Exception:
                pass
        t = threading.Timer(180.0, self._evict_if_idle)
        t.daemon = True
        self._evict_timer = t
        t.start()

    def _evict_if_idle(self) -> None:
        with self._lock:
            if time.monotonic() - self._last_access_mono >= 179.0:
                self._cache.clear()
                self._evict_timer = None

    def get_receipt(
        self,
        *,
        range_key: str = "today",
        engine: str = "all",
        session_id: str = "",
        session_title: str = "",
        force: bool = False,
        now_local: Optional[datetime] = None,
    ) -> Dict[str, Any]:
        rk = (range_key or "today").strip().lower()
        if rk not in ("today", "7d", "30d", "session"):
            rk = "today"
        eng = (engine or "all").strip().lower()
        if eng not in ("all", "agy", "codex", "opencode", "kiro"):
            eng = "all"
        sid = (session_id or "").strip()
        if sid and rk != "session":
            rk = "session"

        cache_key = (rk, eng, sid)
        now_mono = time.monotonic()
        if not force and self._ttl_sec > 0 and now_local is None:
            with self._lock:
                hit = self._cache.get(cache_key)
                if hit is not None:
                    ts, cached_data = hit
                    age = now_mono - ts
                    if age < self._ttl_sec:
                        return {**cached_data, "cached": True, "cache_age_sec": int(age)}

        data = self._compute_receipt(
            range_key=rk,
            engine=eng,
            session_id=sid,
            session_title=session_title,
            now_local=now_local,
        )
        if self._ttl_sec > 0 and now_local is None:
            with self._lock:
                if len(self._cache) >= 12:
                    self._cache.clear()
                self._cache[cache_key] = (now_mono, data)
                self._schedule_idle_evict_locked()
        return {**data, "cached": False, "cache_age_sec": 0}

    def _compute_receipt(
        self,
        *,
        range_key: str,
        engine: str,
        session_id: str,
        session_title: str,
        now_local: Optional[datetime],
    ) -> Dict[str, Any]:
        now_l = now_local or datetime.now().astimezone()
        start_dt, end_dt = _resolve_time_window(range_key, now_local=now_l)
        acc = _ScanAccum()

        if engine in ("all", "agy"):
            _scan_agy(acc, resolve_agy_brain_dir(self._agy_brain_dir), start_dt, end_dt, session_id=session_id)
        if engine in ("all", "codex"):
            _scan_codex(acc, resolve_codex_sessions_dir(self._codex_sessions_dir), start_dt, end_dt, session_id=session_id)
        if engine in ("all", "opencode"):
            _scan_opencode(acc, resolve_opencode_db_path(self._opencode_db_path), start_dt, end_dt, session_id=session_id)
        if engine in ("all", "kiro"):
            _scan_kiro(acc, resolve_kiro_sessions_dir(self._kiro_sessions_dir), start_dt, end_dt, session_id=session_id)

        models_out: List[Dict[str, Any]] = []
        by_engine: Dict[str, Dict[str, Any]] = {
            e: {
                "engine": e,
                "input_tokens": 0,
                "cache_read_tokens": 0,
                "cache_write_tokens": 0,
                "output_tokens": 0,
                "reasoning_tokens": 0,
                "total_tokens": 0,
                "turns_count": 0,
                "tool_calls_count": 0,
                "sessions_count": 0,
                "credits": 0.0,
                "estimated_api_value_usd": 0.0,
                "cache_saved_usd": 0.0,
                "_sids": set(),
            }
            for e in ("agy", "codex", "opencode", "kiro")
        }

        tot_in = tot_cread = tot_cwrite = tot_out = tot_reason = 0
        tot_turns = tot_tools = tot_files_read = 0
        tot_est_usd = 0.0
        tot_saved_usd = 0.0
        tot_reported_usd = 0.0
        tot_kiro_credits = 0.0

        for b in acc.buckets.values():
            est_usd, saved_usd = estimate_token_value(
                b.input_tokens,
                b.cache_read_tokens,
                b.output_tokens,
                b.cache_write_tokens,
                b.model,
            )
            if b.engine == "kiro" and b.total_tokens == 0 and b.credits > 0:
                # Kiro Pro standard credit overage reference: $0.04 / credit
                est_usd = b.credits * 0.04
            hit_denom = b.input_tokens + b.cache_read_tokens
            hit_rate = round((b.cache_read_tokens / hit_denom) * 100.0, 1) if hit_denom > 0 else 0.0

            models_out.append(
                {
                    "engine": b.engine,
                    "model": b.model,
                    "label": format_model_label(b.engine, b.model),
                    "input_tokens": b.input_tokens,
                    "cache_read_tokens": b.cache_read_tokens,
                    "cache_write_tokens": b.cache_write_tokens,
                    "output_tokens": b.output_tokens,
                    "reasoning_tokens": b.reasoning_tokens,
                    "total_tokens": b.total_tokens,
                    "turns_count": b.turns,
                    "tool_calls_count": b.tool_calls,
                    "files_read_count": b.files_read,
                    "sessions_count": len(b.sessions),
                    "credits": round(b.credits, 4),
                    "cache_hit_rate": hit_rate,
                    "estimated_api_value_usd": round(est_usd, 4),
                    "cache_saved_usd": round(saved_usd, 4),
                    "reported_cost_usd": round(b.reported_cost_usd, 4),
                }
            )

            eb = by_engine[b.engine]
            eb["input_tokens"] += b.input_tokens
            eb["cache_read_tokens"] += b.cache_read_tokens
            eb["cache_write_tokens"] += b.cache_write_tokens
            eb["output_tokens"] += b.output_tokens
            eb["reasoning_tokens"] += b.reasoning_tokens
            eb["total_tokens"] += b.total_tokens
            eb["turns_count"] += b.turns
            eb["tool_calls_count"] += b.tool_calls
            eb["credits"] += b.credits
            eb["_sids"].update(b.sessions)
            eb["estimated_api_value_usd"] += est_usd
            eb["cache_saved_usd"] += saved_usd

            tot_in += b.input_tokens
            tot_cread += b.cache_read_tokens
            tot_cwrite += b.cache_write_tokens
            tot_out += b.output_tokens
            tot_reason += b.reasoning_tokens
            tot_turns += b.turns
            tot_tools += b.tool_calls
            tot_files_read += b.files_read
            tot_est_usd += est_usd
            tot_saved_usd += saved_usd
            tot_reported_usd += b.reported_cost_usd
            if b.engine == "kiro":
                tot_kiro_credits += b.credits

        models_out.sort(key=lambda x: (x["estimated_api_value_usd"], x["total_tokens"], x["credits"]), reverse=True)

        engines_summary: Dict[str, Dict[str, Any]] = {}
        active_engines_count = 0
        for ek, eb in by_engine.items():
            sids = eb.pop("_sids")
            eb["sessions_count"] = len(sids)
            eb["credits"] = round(eb["credits"], 4)
            eb["estimated_api_value_usd"] = round(eb["estimated_api_value_usd"], 2)
            eb["cache_saved_usd"] = round(eb["cache_saved_usd"], 2)
            denom = eb["input_tokens"] + eb["cache_read_tokens"]
            eb["cache_hit_rate"] = round((eb["cache_read_tokens"] / denom) * 100.0, 1) if denom > 0 else 0.0
            if eb["total_tokens"] > 0 or eb["credits"] > 0:
                active_engines_count += 1
            engines_summary[ek] = eb

        total_tokens = tot_in + tot_cread + tot_cwrite + tot_out
        hit_denom_all = tot_in + tot_cread
        cache_hit_rate = round((tot_cread / hit_denom_all) * 100.0, 1) if hit_denom_all > 0 else 0.0

        node = self._node_name or _resolve_node_name(self._data_dir)
        date_ymd = now_l.strftime("%Y-%m-%d")
        date_compact = now_l.strftime("%Y%m%d")
        sessions_count = len(acc.sessions_seen)
        tok_tag = format_tokens_short(total_tokens).replace(".", "")
        clean_node_tag = re.sub(r"[^A-Za-z0-9_-]+", "", node).upper()[:14] or "LOCAL"

        if range_key == "session" and session_id:
            sid_tag = re.sub(r"[^A-Za-z0-9]+", "", session_id).upper()[:8] or "SESSION"
            receipt_no = f"#SES-{sid_tag}"
            barcode_text = f"SES-{sid_tag}-{tok_tag}"
        else:
            receipt_no = f"#SW-{now_l.strftime('%y%m%d')}-{sessions_count:02d}"
            barcode_text = f"SW-{date_compact}-{clean_node_tag}-{tok_tag}"

        duration_min = 0
        if acc.min_dt and acc.max_dt and acc.max_dt >= acc.min_dt:
            duration_min = max(1, int(round((acc.max_dt - acc.min_dt).total_seconds() / 60.0)))

        resolved_title = session_title.strip() or (acc.session_titles.get(session_id, "") if session_id else "")
        resolved_eng = acc.session_engines.get(session_id, engine) if session_id else engine

        result: Dict[str, Any] = {
            "generated_at": datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
            "generated_local": now_l.strftime("%Y-%m-%d %H:%M"),
            "date_label": date_ymd,
            "node": node,
            "range": range_key,
            "range_label": _RANGE_LABELS.get(range_key, range_key),
            "engine": engine,
            "session_id": session_id,
            "session_title": resolved_title,
            "session_engine": resolved_eng,
            "duration_minutes": duration_min,
            "receipt_no": receipt_no,
            "barcode_text": barcode_text,
            "pricing_basis": "estimated_official_api_list_price",
            "pricing_note": "官方公开 API 列表价等价估算，非实际账单扣费",
            "input_tokens": tot_in,
            "cache_read_tokens": tot_cread,
            "cache_write_tokens": tot_cwrite,
            "output_tokens": tot_out,
            "reasoning_tokens": tot_reason,
            "total_tokens": total_tokens,
            "cache_hit_rate": cache_hit_rate,
            "estimated_api_value_usd": round(tot_est_usd, 2),
            "cache_saved_usd": round(tot_saved_usd, 2),
            "reported_cost_usd": round(tot_reported_usd, 2),
            "kiro_credits": round(tot_kiro_credits, 4),
            "sessions_count": sessions_count,
            "turns_count": tot_turns,
            "tool_calls_count": tot_tools,
            "files_read_count": tot_files_read,
            "active_engines_count": active_engines_count,
            "peak_context_tokens": acc.peak_context_tokens,
            "peak_context_pct": acc.peak_context_pct,
            "avg_tokens_per_turn": int(round(total_tokens / tot_turns)) if tot_turns > 0 else 0,
            "fun_comparison": _build_fun_comparison(total_tokens, tot_est_usd),
            "models": models_out,
            "engines": engines_summary,
            "sources": acc.source_status,
        }
        result["ascii_receipt"] = render_ascii_receipt(result)
        return result


# ---------------------------------------------------------------------------
# Integrated Multi-Engine Quota Monitor (agy + Codex fallback + optional Kiro)
# ---------------------------------------------------------------------------


def _no_window_flags() -> int:
    return getattr(subprocess, "CREATE_NO_WINDOW", 0) if os.name == "nt" else 0


def _format_reset_in(iso_str: Optional[str]) -> str:
    if not iso_str:
        return ""
    try:
        s = iso_str.strip()
        if re.fullmatch(r"\d{4}-\d{2}-\d{2}", s):
            s = f"{s}T00:00:00+00:00"
        elif s.endswith("Z"):
            s = s[:-1] + "+00:00"
        dt = datetime.fromisoformat(s)
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        sec = int((dt - datetime.now(timezone.utc)).total_seconds())
        if sec <= 0:
            return "即将重置"
        days, rem = divmod(sec, 86400)
        hours, rem = divmod(rem, 3600)
        mins = rem // 60
        if days > 0:
            return f"{days}天{hours}小时后"
        if hours > 0:
            return f"{hours}小时{mins}分后"
        return f"{max(1, mins)}分钟后"
    except Exception:
        return ""


def _cache_hit_pct_val(input_tokens: int, cache_read_tokens: int) -> float:
    denom = max(0, input_tokens) + max(0, cache_read_tokens)
    if denom <= 0:
        return 0.0
    return round((max(0, cache_read_tokens) / denom) * 100.0, 1)


def _mask_email(email: str) -> str:
    s = str(email or "").strip()
    if "@" not in s:
        return s
    local, domain = s.split("@", 1)
    if not local or not domain:
        return s
    prefix = local[:2] if len(local) >= 3 else local[:1]
    return f"{prefix}***@{domain}"


def _build_codex_usage_url(base_url: str) -> str:
    clean = str(base_url or "").strip().rstrip("/")
    if not clean:
        return ""
    path_low = urlsplit(clean).path.rstrip("/").lower()
    if path_low.endswith("/v1/usage"):
        return clean
    if path_low.endswith("/v1"):
        return f"{clean}/usage"
    return f"{clean}/v1/usage"


def _fetch_agy_quota() -> Dict[str, Any]:
    agy_bin = shutil.which("agy") or shutil.which("agy.exe") or "agy"
    try:
        proc = subprocess.run(
            [agy_bin, "usage", "--json"],
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=15,
            creationflags=_no_window_flags(),
        )
    except Exception as exc:
        return {"ok": False, "error": f"调用 agy usage 失败：{exc}", "groups": []}

    raw_out = (proc.stdout or "").strip()
    if proc.returncode != 0 or not raw_out:
        err = (proc.stderr or raw_out or f"exit {proc.returncode}").strip()[:180]
        return {"ok": False, "error": f"agy usage 返回异常：{err}", "groups": []}

    try:
        payload = json.loads(raw_out)
    except Exception as exc:
        return {"ok": False, "error": f"解析 agy usage JSON 失败：{exc}", "groups": []}

    cmd_data = (payload.get("command") or {}).get("data") or {}
    groups: List[Dict[str, Any]] = []
    for g in cmd_data.get("groups") or []:
        if not isinstance(g, dict):
            continue
        gname = str(g.get("name") or "").strip()
        short_name = "Gemini" if "gemini" in gname.lower() else ("Claude / GPT" if "claude" in gname.lower() else gname)
        buckets: List[Dict[str, Any]] = []
        for b in g.get("buckets") or []:
            if not isinstance(b, dict):
                continue
            win = str(b.get("window") or "").strip().lower()
            frac = float(b.get("remaining_fraction") if b.get("remaining_fraction") is not None else 1.0)
            pct = round(max(0.0, min(100.0, frac * 100.0)), 1)
            reset_time = str(b.get("reset_time") or "").strip()
            buckets.append(
                {
                    "id": str(b.get("id") or f"{short_name}-{win}"),
                    "label": "5 小时" if win == "5h" else ("周额度" if win == "weekly" else str(b.get("name") or win)),
                    "window": win,
                    "remaining_pct": pct,
                    "reset_time": reset_time,
                    "reset_in": _format_reset_in(reset_time),
                }
            )
        buckets.sort(key=lambda x: 0 if x["window"] == "5h" else 1)
        groups.append(
            {
                "name": gname,
                "short_name": short_name,
                "description": str(g.get("description") or "").strip(),
                "buckets": buckets,
            }
        )
    return {"ok": True, "error": "", "groups": groups}


def _read_codex_provider_creds() -> Tuple[str, str, str]:
    """Read (provider_name, base_url, bearer_token) strictly in memory."""
    codex_home = os.environ.get("CODEX_HOME", "").strip()
    codex_dir = Path(codex_home).expanduser() if codex_home else (Path.home() / ".codex")
    cfg_path = codex_dir / "config.toml"
    base_url = ""
    token = ""
    provider_name = ""

    if cfg_path.is_file():
        raw_toml = cfg_path.read_text(encoding="utf-8", errors="replace")
        if tomllib is not None:
            try:
                cfg = tomllib.loads(raw_toml)
                mp_key = str(cfg.get("model_provider") or "").strip()
                providers = cfg.get("model_providers") or {}
                mp = providers.get(mp_key) if (mp_key and isinstance(providers, dict)) else None
                if isinstance(mp, dict):
                    base_url = str(mp.get("base_url") or "").strip().rstrip("/")
                    token = str(mp.get("experimental_bearer_token") or "").strip()
                    provider_name = str(mp.get("name") or mp_key or "").strip()
            except Exception:
                pass
        else:
            m_mp = re.search(r'(?m)^\s*model_provider\s*=\s*["\']([^"\']+)["\']', raw_toml)
            mp_key = m_mp.group(1).strip() if m_mp else ""
            if mp_key:
                sec_header = f"[model_providers.{mp_key}]"
                in_sec = False
                sec_kv: Dict[str, str] = {}
                for line in raw_toml.splitlines():
                    s = line.strip()
                    if not s or s.startswith("#"):
                        continue
                    if s.startswith("["):
                        in_sec = s == sec_header
                        continue
                    if in_sec and "=" in s:
                        k, v = s.split("=", 1)
                        v = v.strip()
                        if len(v) >= 2 and v[0] == v[-1] and v[0] in ("'", '"'):
                            v = v[1:-1]
                        sec_kv[k.strip()] = v
                base_url = sec_kv.get("base_url", "").strip().rstrip("/")
                token = sec_kv.get("experimental_bearer_token", "").strip()
                provider_name = sec_kv.get("name", mp_key).strip()

    if not token:
        auth_path = codex_dir / "auth.json"
        if auth_path.is_file():
            try:
                auth = json.loads(auth_path.read_text(encoding="utf-8", errors="replace"))
                token = str(auth.get("OPENAI_API_KEY") or "").strip()
            except Exception:
                pass

    return provider_name, base_url, token


def _empty_codex_local_bucket() -> Dict[str, Any]:
    return {
        "requests": 0,
        "sessions": 0,
        "input_tokens": 0,
        "cache_read_tokens": 0,
        "cache_write_tokens": 0,
        "output_tokens": 0,
        "reasoning_tokens": 0,
        "total_tokens": 0,
        "cache_hit_pct": 0.0,
        "estimated_cost": 0.0,
        "actual_cost": 0.0,
    }


def _finalize_codex_local_bucket(raw: Dict[str, Any], sids: Optional[Set[str]] = None) -> Dict[str, Any]:
    inp = int(raw.get("input_tokens") or 0)
    cread = int(raw.get("cache_read_tokens") or 0)
    cwrite = int(raw.get("cache_write_tokens") or 0)
    out = int(raw.get("output_tokens") or 0)
    reason = int(raw.get("reasoning_tokens") or 0)
    return {
        "requests": int(raw.get("requests") or 0),
        "sessions": len(sids) if sids is not None else int(raw.get("sessions") or 0),
        "input_tokens": inp,
        "cache_read_tokens": cread,
        "cache_write_tokens": cwrite,
        "output_tokens": out,
        "reasoning_tokens": reason,
        "total_tokens": inp + cread + cwrite + out,
        "cache_hit_pct": _cache_hit_pct_val(inp, cread),
        "estimated_cost": round(float(raw.get("estimated_cost") or 0.0), 4),
        "actual_cost": 0.0,
    }


def _scan_codex_quota_local(
    sessions_dir: Optional[Path] = None,
    *,
    days: int = LOCAL_QUOTA_WINDOW_DAYS,
    now_local: Optional[datetime] = None,
) -> Dict[str, Any]:
    sdir = resolve_codex_sessions_dir(sessions_dir)
    if not sdir.is_dir():
        return {
            "available": False,
            "window_days": days,
            "sessions_count": 0,
            "today": _empty_codex_local_bucket(),
            "last_7d": _empty_codex_local_bucket(),
            "total": _empty_codex_local_bucket(),
            "daily": [],
            "models": [],
        }

    now_l = now_local or datetime.now().astimezone()
    local_tz = now_l.tzinfo or timezone.utc
    start_local = (now_l - timedelta(days=max(1, days) - 1)).replace(hour=0, minute=0, second=0, microsecond=0)
    start_utc = start_local.astimezone(timezone.utc)
    end_utc = now_l.astimezone(timezone.utc)
    today_key = now_l.strftime("%Y-%m-%d")
    seven_d_key = (now_l - timedelta(days=6)).strftime("%Y-%m-%d")

    files = _iter_codex_session_files(sdir, start_utc)
    today_acc = _empty_codex_local_bucket()
    today_sids: Set[str] = set()
    week_acc = _empty_codex_local_bucket()
    week_sids: Set[str] = set()
    total_acc = _empty_codex_local_bucket()
    total_sids: Set[str] = set()
    daily_acc: Dict[str, Dict[str, Any]] = {}
    daily_sids: Dict[str, Set[str]] = {}
    model_acc: Dict[str, Dict[str, Any]] = {}
    model_sids: Dict[str, Set[str]] = {}

    def _add(target: Dict[str, Any], sids: Set[str], sid: str, uin: int, cr: int, cw: int, out_t: int, rsn: int, est: float) -> None:
        target["requests"] += 1
        target["input_tokens"] += uin
        target["cache_read_tokens"] += cr
        target["cache_write_tokens"] += cw
        target["output_tokens"] += out_t
        target["reasoning_tokens"] += rsn
        target["estimated_cost"] += est
        sids.add(sid)

    for jf in files:
        sid = jf.stem
        cur_model = "codex"
        prev_total: Optional[Tuple[int, int, int, int, int]] = None
        try:
            with jf.open("r", encoding="utf-8", errors="replace") as fh:
                for raw_line in fh:
                    line = raw_line.strip()
                    if not line or not line.startswith("{"):
                        continue
                    if (
                        '"token_count"' not in line
                        and '"session_meta"' not in line
                        and '"turn_context"' not in line
                        and '"world_state"' not in line
                        and '"token_usage_record"' not in line
                    ):
                        continue
                    try:
                        d = json.loads(line)
                    except json.JSONDecodeError:
                        continue
                    if not isinstance(d, dict):
                        continue
                    etype = str(d.get("type") or "")
                    payload = d.get("payload")
                    if not isinstance(payload, dict):
                        continue
                    if etype == "session_meta":
                        meta_sid = str(payload.get("session_id") or payload.get("id") or "").strip()
                        if meta_sid:
                            sid = meta_sid
                        continue
                    if etype in ("turn_context", "token_usage_record"):
                        m = str(payload.get("model") or "").strip()
                        if m:
                            cur_model = m
                        continue
                    if etype == "world_state":
                        cm = (payload.get("state") or {}).get("collaboration_mode")
                        if isinstance(cm, dict) and cm.get("model"):
                            cur_model = str(cm["model"]).strip()
                        continue
                    if etype != "event_msg" or payload.get("type") != "token_count":
                        continue
                    info = payload.get("info")
                    if not isinstance(info, dict):
                        continue
                    tot = info.get("total_token_usage")
                    last = info.get("last_token_usage")
                    d_in = d_cr = d_cw = d_out = d_rsn = 0
                    if isinstance(tot, dict):
                        cur_tot = (
                            int(tot.get("input_tokens") or 0),
                            int(tot.get("cached_input_tokens") or 0),
                            int(tot.get("cache_write_input_tokens") or 0),
                            int(tot.get("output_tokens") or 0),
                            int(tot.get("reasoning_output_tokens") or 0),
                        )
                        if prev_total == cur_tot:
                            continue
                        if prev_total is not None and all(cur_tot[i] >= prev_total[i] for i in range(5)):
                            d_in = cur_tot[0] - prev_total[0]
                            d_cr = cur_tot[1] - prev_total[1]
                            d_cw = cur_tot[2] - prev_total[2]
                            d_out = cur_tot[3] - prev_total[3]
                            d_rsn = cur_tot[4] - prev_total[4]
                        elif isinstance(last, dict):
                            d_in = int(last.get("input_tokens") or 0)
                            d_cr = int(last.get("cached_input_tokens") or 0)
                            d_cw = int(last.get("cache_write_input_tokens") or 0)
                            d_out = int(last.get("output_tokens") or 0)
                            d_rsn = int(last.get("reasoning_output_tokens") or 0)
                        else:
                            d_in, d_cr, d_cw, d_out, d_rsn = cur_tot
                        prev_total = cur_tot
                    elif isinstance(last, dict):
                        d_in = int(last.get("input_tokens") or 0)
                        d_cr = int(last.get("cached_input_tokens") or 0)
                        d_cw = int(last.get("cache_write_input_tokens") or 0)
                        d_out = int(last.get("output_tokens") or 0)
                        d_rsn = int(last.get("reasoning_output_tokens") or 0)
                    else:
                        continue

                    if d_in <= 0 and d_cr <= 0 and d_cw <= 0 and d_out <= 0:
                        continue
                    dt = _parse_iso_dt(d.get("timestamp") or payload.get("timestamp"))
                    if dt is None:
                        try:
                            dt = datetime.fromtimestamp(jf.stat().st_mtime, tz=timezone.utc)
                        except OSError:
                            dt = end_utc
                    if dt < start_utc or dt > end_utc:
                        continue

                    uin = max(0, d_in - d_cr)
                    cr = max(0, d_cr)
                    cw = max(0, d_cw)
                    out_t = max(0, d_out)
                    rsn = max(0, d_rsn)
                    est_usd, _ = estimate_token_value(uin, cr, out_t, cw, cur_model)
                    day_key = dt.astimezone(local_tz).strftime("%Y-%m-%d")

                    _add(total_acc, total_sids, sid, uin, cr, cw, out_t, rsn, est_usd)
                    if day_key == today_key:
                        _add(today_acc, today_sids, sid, uin, cr, cw, out_t, rsn, est_usd)
                    if day_key >= seven_d_key:
                        _add(week_acc, week_sids, sid, uin, cr, cw, out_t, rsn, est_usd)
                    _add(
                        daily_acc.setdefault(day_key, _empty_codex_local_bucket()),
                        daily_sids.setdefault(day_key, set()),
                        sid,
                        uin,
                        cr,
                        cw,
                        out_t,
                        rsn,
                        est_usd,
                    )
                    _add(
                        model_acc.setdefault(cur_model, _empty_codex_local_bucket()),
                        model_sids.setdefault(cur_model, set()),
                        sid,
                        uin,
                        cr,
                        cw,
                        out_t,
                        rsn,
                        est_usd,
                    )
        except Exception:
            continue

    daily_out: List[Dict[str, Any]] = []
    for dk in sorted(daily_acc.keys())[-days:]:
        nb = _finalize_codex_local_bucket(daily_acc[dk], daily_sids.get(dk))
        nb["date"] = dk
        daily_out.append(nb)

    models_out: List[Dict[str, Any]] = []
    for mn, mb in model_acc.items():
        nb = _finalize_codex_local_bucket(mb, model_sids.get(mn))
        nb["model"] = mn
        models_out.append(nb)
    models_out.sort(key=lambda x: (x["total_tokens"], x["estimated_cost"]), reverse=True)

    return {
        "available": True,
        "window_days": days,
        "sessions_count": len(total_sids),
        "today": _finalize_codex_local_bucket(today_acc, today_sids),
        "last_7d": _finalize_codex_local_bucket(week_acc, week_sids),
        "total": _finalize_codex_local_bucket(total_acc, total_sids),
        "daily": daily_out,
        "models": models_out[:12],
    }


def _fetch_codex_quota() -> Dict[str, Any]:
    provider_name, base_url, token = _read_codex_provider_creds()
    fallback_note = ""
    hard_error = ""

    if base_url and token:
        usage_url = _build_codex_usage_url(base_url)
        try:
            with httpx.Client(trust_env=False, timeout=10.0, follow_redirects=True) as client:
                r = client.get(usage_url, headers={"Authorization": f"Bearer {token}"})
            if r.status_code == 200:
                data = r.json()
                if isinstance(data, dict):
                    grp = data.get("group") if isinstance(data.get("group"), dict) else {}
                    usage = data.get("usage") if isinstance(data.get("usage"), dict) else {}
                    today_raw = usage.get("today") if isinstance(usage.get("today"), dict) else {}
                    total_raw = usage.get("total") if isinstance(usage.get("total"), dict) else {}

                    def _norm(raw: Dict[str, Any]) -> Dict[str, Any]:
                        inp = int(raw.get("input_tokens") or 0)
                        cread = int(raw.get("cache_read_tokens") or 0)
                        out = int(raw.get("output_tokens") or 0)
                        tot = int(raw.get("total_tokens") or (inp + cread + out))
                        return {
                            "actual_cost": round(float(raw.get("actual_cost") or 0.0), 4),
                            "cost": round(float(raw.get("cost") or 0.0), 4),
                            "requests": int(raw.get("requests") or 0),
                            "input_tokens": inp,
                            "output_tokens": out,
                            "cache_read_tokens": cread,
                            "total_tokens": tot,
                            "cache_hit_pct": _cache_hit_pct_val(inp, cread),
                        }

                    daily_out = []
                    for d in (data.get("daily_usage") or [])[-14:]:
                        if isinstance(d, dict):
                            nb = _norm(d)
                            nb["date"] = str(d.get("date") or "")
                            daily_out.append(nb)

                    models_out = []
                    for m in (data.get("model_stats") or [])[:12]:
                        if isinstance(m, dict):
                            nb = _norm(m)
                            nb["model"] = str(m.get("model") or "unknown")
                            models_out.append(nb)
                    models_out.sort(key=lambda x: x["actual_cost"], reverse=True)

                    bal = data.get("remaining")
                    if bal is None:
                        bal = data.get("balance")
                    return {
                        "ok": True,
                        "mode": "provider_api",
                        "error": "",
                        "provider": provider_name or base_url.replace("https://", "").replace("http://", ""),
                        "group_name": str(grp.get("name") or "").strip(),
                        "plan_name": str(data.get("planName") or "钱包余额").strip(),
                        "rate_multiplier": grp.get("effective_rate_multiplier") or grp.get("rate_multiplier"),
                        "balance": round(float(bal or 0.0), 4) if bal is not None else None,
                        "unit": str(data.get("unit") or "USD").strip(),
                        "today": _norm(today_raw),
                        "total": _norm(total_raw),
                        "daily": daily_out,
                        "models": models_out,
                    }
                fallback_note = f"{provider_name + ' 网关' if provider_name else 'Codex 网关'}余额接口格式不兼容，已切换本地会话统计"
            elif r.status_code in (404, 405, 501):
                fallback_note = f"{provider_name + ' 网关' if provider_name else 'Codex 网关'}无余额接口，已切换本地会话统计"
            else:
                hard_error = f"{provider_name or 'Codex API'} /v1/usage 返回 HTTP {r.status_code}"
                fallback_note = f"{provider_name + ' 网关' if provider_name else 'Codex 网关'}余额接口暂不可用（HTTP {r.status_code}），已切换本地会话统计"
        except Exception as exc:
            hard_error = f"查询 Codex 余额失败：{type(exc).__name__}"
            fallback_note = f"{provider_name + ' 网关' if provider_name else 'Codex 网关'}余额接口暂不可达，已切换本地会话统计"
    else:
        fallback_note = "未配置中转余额接口，已使用本地会话统计"

    local = _scan_codex_quota_local()
    if local.get("available") or not hard_error:
        return {
            "ok": True,
            "mode": "local_sessions",
            "error": "",
            "provider": provider_name or "Codex 本地日志",
            "note": fallback_note,
            "pricing_note": "本地日志统计 · 官方公开列表价估算（非实际扣费）",
            "window_days": local["window_days"],
            "balance": None,
            "unit": "USD",
            "sessions_count": local["sessions_count"],
            "today": local["today"],
            "last_7d": local["last_7d"],
            "total": local["total"],
            "daily": local["daily"],
            "models": local["models"],
        }

    return {"ok": False, "mode": "error", "error": hard_error or "暂未获取到 Codex 用量", "provider": provider_name}


def _find_kiro_exe() -> Optional[str]:
    for candidate in ("kiro-cli.exe", "kiro-cli", "kiro-cli.cmd", "kiro-cli.bat"):
        found = shutil.which(candidate)
        if found:
            return found
    user_home = Path.home()
    if os.name == "nt":
        local_app = Path(os.environ.get("LOCALAPPDATA", ""))
        app_data = Path(os.environ.get("APPDATA", ""))
        candidates = (
            user_home / ".local" / "bin" / "kiro-cli.exe",
            user_home / ".kiro" / "bin" / "kiro-cli.exe",
            local_app / "Programs" / "kiro-cli" / "kiro-cli.exe",
            local_app / "kiro" / "bin" / "kiro-cli.exe",
            app_data / "npm" / "kiro-cli.cmd",
        )
    else:
        candidates = (
            user_home / ".local" / "bin" / "kiro-cli",
            user_home / ".kiro" / "bin" / "kiro-cli",
            Path("/opt/homebrew/bin/kiro-cli"),
            Path("/usr/local/bin/kiro-cli"),
        )
    for c in candidates:
        try:
            if c.is_file():
                return str(c)
        except OSError:
            continue
    return None


def _build_kiro_cmd(exe: str, *args: str) -> List[str]:
    if os.name == "nt" and Path(exe).suffix.lower() in (".cmd", ".bat"):
        return [os.environ.get("COMSPEC", "cmd.exe"), "/d", "/c", exe, *args]
    return [exe, *args]


def _fetch_kiro_whoami(kiro_exe: str) -> Dict[str, Any]:
    try:
        proc = subprocess.run(
            _build_kiro_cmd(kiro_exe, "whoami", "--format", "json"),
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=5,
            creationflags=_no_window_flags(),
        )
    except Exception:
        return {"logged_in": False, "provider": "", "account_type": "", "email_masked": "", "display": ""}
    raw = (proc.stdout or "").strip()
    if proc.returncode != 0 or not raw:
        return {"logged_in": False, "provider": "", "account_type": "", "email_masked": "", "display": ""}
    try:
        data = json.loads(raw)
    except Exception:
        logged = "logged in" in raw.lower() and "not logged in" not in raw.lower()
        return {"logged_in": logged, "provider": "", "account_type": "", "email_masked": "", "display": "已登录" if logged else ""}
    if not isinstance(data, dict):
        return {"logged_in": False, "provider": "", "account_type": "", "email_masked": "", "display": ""}
    provider = str(data.get("provider") or "").strip()
    acc_type = str(data.get("accountType") or "").strip()
    email_masked = _mask_email(str(data.get("email") or "").strip())
    logged_in = bool(provider or acc_type or email_masked)
    parts = [p for p in (provider, email_masked) if p]
    return {
        "logged_in": logged_in,
        "provider": provider,
        "account_type": acc_type,
        "email_masked": email_masked,
        "display": " · ".join(parts) if parts else ("已登录" if logged_in else "未登录"),
    }


def _parse_kiro_acp_usage(payload: Dict[str, Any]) -> Dict[str, Any]:
    result = payload.get("result") if isinstance(payload.get("result"), dict) else payload
    if not isinstance(result, dict):
        return {"quota_ok": False, "error": "Kiro 返回格式异常"}
    if result.get("success") is False:
        return {"quota_ok": False, "error": str(result.get("message") or "获取 Kiro 配额失败").strip()[:180]}
    data = result.get("data")
    if not isinstance(data, dict):
        return {
            "quota_ok": bool(result.get("success")),
            "error": "",
            "note": str(result.get("message") or "").strip(),
            "plan_name": "",
            "billing_cycle_reset": "",
            "reset_in": "",
            "breakdowns": [],
            "bonus_credits": [],
            "credits_used": None,
            "credits_limit": None,
            "credits_remaining": None,
            "credits_remaining_pct": None,
            "bonus_remaining": None,
            "bonus_total": None,
        }

    plan_name = str(data.get("planName") or "").strip()
    reset_date = str(data.get("billingCycleReset") or "").strip()
    if reset_date.lower() == "unknown":
        reset_date = ""

    breakdowns: List[Dict[str, Any]] = []
    c_used = c_lim = c_rem = c_pct = None
    for b in data.get("usageBreakdowns") or []:
        if not isinstance(b, dict):
            continue
        used = round(float(b.get("used") or 0.0), 4)
        limit = round(float(b.get("limit") or 0.0), 4)
        has_limit = bool(b.get("hasLimit", limit > 0))
        rem = round(max(0.0, limit - used), 4) if (has_limit and limit > 0) else None
        rem_pct = round(max(0.0, min(100.0, (rem / limit) * 100.0)), 1) if (rem is not None and limit > 0) else None
        breakdowns.append(
            {
                "resource_type": str(b.get("resourceType") or "CREDIT").strip(),
                "display_name": str(b.get("displayName") or b.get("resourceType") or "Credits").strip(),
                "used": used,
                "limit": limit,
                "remaining": rem,
                "remaining_pct": rem_pct,
                "has_limit": has_limit,
            }
        )
        if c_lim is None and has_limit and limit > 0:
            c_used, c_lim, c_rem, c_pct = used, limit, rem, rem_pct

    bonus_credits: List[Dict[str, Any]] = []
    b_rem_sum = b_tot_sum = 0.0
    for bc in data.get("bonusCredits") or []:
        if not isinstance(bc, dict):
            continue
        used = round(float(bc.get("used") or 0.0), 4)
        total = round(float(bc.get("total") or 0.0), 4)
        rem = round(max(0.0, total - used), 4)
        rem_pct = round(max(0.0, min(100.0, (rem / total) * 100.0)), 1) if total > 0 else 0.0
        bonus_credits.append(
            {
                "name": str(bc.get("name") or "Bonus Credits").strip(),
                "used": used,
                "total": total,
                "remaining": rem,
                "remaining_pct": rem_pct,
                "days_until_expiry": bc.get("daysUntilExpiry"),
            }
        )
        b_rem_sum += rem
        b_tot_sum += total

    return {
        "quota_ok": True,
        "error": "",
        "note": "",
        "plan_name": plan_name,
        "billing_cycle_reset": reset_date,
        "reset_in": _format_reset_in(reset_date) if reset_date else "",
        "breakdowns": breakdowns,
        "bonus_credits": bonus_credits,
        "credits_used": c_used,
        "credits_limit": c_lim,
        "credits_remaining": c_rem,
        "credits_remaining_pct": c_pct,
        "bonus_remaining": round(b_rem_sum, 4) if bonus_credits else None,
        "bonus_total": round(b_tot_sum, 4) if bonus_credits else None,
    }


def _fetch_kiro_acp_quota(kiro_exe: str, timeout_sec: float = 8.0) -> Dict[str, Any]:
    proc: Optional[subprocess.Popen] = None
    timed_out = threading.Event()
    timer: Optional[threading.Timer] = None
    try:
        proc = subprocess.Popen(
            _build_kiro_cmd(kiro_exe, "acp"),
            cwd=tempfile.gettempdir(),
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            text=True,
            encoding="utf-8",
            errors="replace",
            bufsize=1,
            creationflags=_no_window_flags(),
        )

        def _kill_timeout() -> None:
            timed_out.set()
            try:
                if proc is not None and proc.poll() is None:
                    proc.kill()
            except Exception:
                pass

        timer = threading.Timer(timeout_sec, _kill_timeout)
        timer.daemon = True
        timer.start()

        assert proc.stdin is not None and proc.stdout is not None
        proc.stdin.write(
            json.dumps(
                {
                    "jsonrpc": "2.0",
                    "id": 1,
                    "method": "initialize",
                    "params": {
                        "protocolVersion": 1,
                        "clientCapabilities": {},
                        "clientInfo": {"name": "token-receipt-quota", "version": "1.3.0"},
                    },
                }
            )
            + "\n"
        )
        proc.stdin.flush()

        usage_sent = False
        while True:
            line = proc.stdout.readline()
            if not line:
                break
            line = line.strip()
            if not line or not line.startswith("{"):
                continue
            try:
                msg = json.loads(line)
            except json.JSONDecodeError:
                continue
            if not isinstance(msg, dict):
                continue
            mid = msg.get("id")
            if mid == 1 and not usage_sent:
                if "error" in msg:
                    return {"quota_ok": False, "error": str((msg.get("error") or {}).get("message") or "ACP 初始化失败")[:180]}
                proc.stdin.write(json.dumps({"jsonrpc": "2.0", "id": 2, "method": "_kiro/account/getUsage", "params": {}}) + "\n")
                proc.stdin.flush()
                usage_sent = True
            elif mid == 2:
                if "error" in msg:
                    return {"quota_ok": False, "error": str((msg.get("error") or {}).get("message") or "查询 Kiro 配额失败")[:180]}
                return _parse_kiro_acp_usage(msg)
        return {"quota_ok": False, "error": "查询 Kiro 配额超时" if timed_out.is_set() else "Kiro ACP 未返回配额信息"}
    except Exception as exc:
        return {"quota_ok": False, "error": f"查询 Kiro 配额失败：{type(exc).__name__}"}
    finally:
        if timer is not None:
            timer.cancel()
        if proc is not None:
            try:
                if proc.stdin:
                    proc.stdin.close()
            except Exception:
                pass
            try:
                if proc.poll() is None:
                    proc.terminate()
                    proc.wait(timeout=1.5)
            except Exception:
                try:
                    proc.kill()
                except Exception:
                    pass


def _scan_kiro_quota_local(days: int = LOCAL_QUOTA_WINDOW_DAYS) -> Dict[str, Any]:
    sdir = resolve_kiro_sessions_dir()
    if not sdir.is_dir():
        return {"available": False, "window_days": days, "sessions_count": 0, "today": {}, "total": {}, "models": []}
    now_l = datetime.now().astimezone()
    start_today = now_l.replace(hour=0, minute=0, second=0, microsecond=0).astimezone(timezone.utc)
    start_win = (now_l - timedelta(days=max(1, days) - 1)).replace(hour=0, minute=0, second=0, microsecond=0).astimezone(timezone.utc)
    end_utc = now_l.astimezone(timezone.utc)

    acc_today = _ScanAccum()
    _scan_kiro(acc_today, sdir, start_today, end_utc)
    acc_win = _ScanAccum()
    _scan_kiro(acc_win, sdir, start_win, end_utc)

    def _summarize(acc: _ScanAccum) -> Dict[str, Any]:
        turns = tools = tot_tok = 0
        credits = 0.0
        for b in acc.buckets.values():
            turns += b.turns
            tools += b.tool_calls
            tot_tok += b.total_tokens
            credits += b.credits
        return {
            "sessions": len(acc.sessions_seen),
            "turns": turns,
            "tool_calls": tools,
            "credits": round(credits, 4),
            "total_tokens": tot_tok,
        }

    models_out = []
    for b in acc_win.buckets.values():
        models_out.append(
            {
                "model": b.model,
                "turns": b.turns,
                "tool_calls": b.tool_calls,
                "credits": round(b.credits, 4),
                "total_tokens": b.total_tokens,
            }
        )
    models_out.sort(key=lambda x: (x["credits"], x["total_tokens"], x["turns"]), reverse=True)

    # Count all session dirs/files in ~/.kiro/sessions
    total_sids: Set[str] = set()
    try:
        for bucket in sdir.iterdir():
            if not bucket.is_dir() or bucket.name.startswith("."):
                continue
            if bucket.name == "cli":
                for f in bucket.glob("*.json"):
                    total_sids.add(f.stem)
            else:
                for sd in bucket.iterdir():
                    if sd.is_dir() and (sd / "session.json").is_file():
                        total_sids.add(sd.name)
    except Exception:
        pass

    return {
        "available": True,
        "window_days": days,
        "sessions_count": max(len(total_sids), len(acc_win.sessions_seen)),
        "today": _summarize(acc_today),
        "total": _summarize(acc_win),
        "models": models_out[:8],
    }


def _fetch_kiro_quota() -> Dict[str, Any]:
    kiro_exe = _find_kiro_exe()
    if not kiro_exe:
        return {"available": False, "ok": False, "error": ""}

    holder: Dict[str, Any] = {}
    t1 = threading.Thread(target=lambda: holder.__setitem__("account", _fetch_kiro_whoami(kiro_exe)), daemon=True)
    t2 = threading.Thread(target=lambda: holder.__setitem__("quota", _fetch_kiro_acp_quota(kiro_exe)), daemon=True)
    t1.start()
    t2.start()
    local_sessions = _scan_kiro_quota_local()
    t1.join(timeout=6.0)
    t2.join(timeout=9.0)

    account = holder.get("account") or {"logged_in": False, "provider": "", "account_type": "", "email_masked": "", "display": ""}
    quota = holder.get("quota") or {"quota_ok": False, "error": "查询 Kiro 配额超时"}
    quota_ok = bool(quota.get("quota_ok"))
    return {
        "available": True,
        "ok": quota_ok or bool(local_sessions.get("available")) or bool(account.get("logged_in")),
        "quota_ok": quota_ok,
        "error": "" if quota_ok else str(quota.get("error") or ""),
        "note": str(quota.get("note") or ""),
        "account": account,
        "plan_name": str(quota.get("plan_name") or ""),
        "billing_cycle_reset": str(quota.get("billing_cycle_reset") or ""),
        "reset_in": str(quota.get("reset_in") or ""),
        "breakdowns": quota.get("breakdowns") or [],
        "bonus_credits": quota.get("bonus_credits") or [],
        "credits_used": quota.get("credits_used"),
        "credits_limit": quota.get("credits_limit"),
        "credits_remaining": quota.get("credits_remaining"),
        "credits_remaining_pct": quota.get("credits_remaining_pct"),
        "bonus_remaining": quota.get("bonus_remaining"),
        "bonus_total": quota.get("bonus_total"),
        "local_sessions": local_sessions,
    }


def _build_quota_summary(agy: Dict[str, Any], codex: Dict[str, Any], kiro: Dict[str, Any]) -> Dict[str, Any]:
    gem_5h = gem_wk = cl_5h = cl_wk = None
    low_reasons: List[str] = []
    if agy.get("ok"):
        for g in agy.get("groups") or []:
            sname = str(g.get("short_name") or "").lower()
            for b in g.get("buckets") or []:
                pct = float(b.get("remaining_pct") if b.get("remaining_pct") is not None else 100.0)
                pct_i = int(round(pct))
                win = b.get("window")
                if "gemini" in sname:
                    if win == "5h":
                        gem_5h = pct_i
                    elif win == "weekly":
                        gem_wk = pct_i
                elif "claude" in sname:
                    if win == "5h":
                        cl_5h = pct_i
                    elif win == "weekly":
                        cl_wk = pct_i
                if pct < 20.0:
                    low_reasons.append(f"{g.get('short_name')} {b.get('label')} 仅剩 {pct_i}%")

    codex_mode = codex.get("mode") if codex.get("ok") else None
    codex_bal = codex.get("balance") if (codex.get("ok") and codex_mode != "local_sessions") else None
    codex_today_cost = (codex.get("today") or {}).get("actual_cost") if (codex.get("ok") and codex_mode != "local_sessions") else None
    codex_today_tokens = int((codex.get("today") or {}).get("total_tokens") or 0) if codex.get("ok") else None
    if codex_bal is not None and float(codex_bal) < 5.0:
        low_reasons.append(f"Codex 余额仅剩 ${float(codex_bal):.2f}")

    kiro_avail = bool(kiro.get("available"))
    kiro_rem = kiro.get("credits_remaining") if (kiro_avail and kiro.get("quota_ok")) else None
    kiro_lim = kiro.get("credits_limit") if (kiro_avail and kiro.get("quota_ok")) else None
    kiro_pct = kiro.get("credits_remaining_pct") if (kiro_avail and kiro.get("quota_ok")) else None
    kiro_bonus = kiro.get("bonus_remaining") if (kiro_avail and kiro.get("quota_ok")) else None
    kiro_plan = str(kiro.get("plan_name") or "").strip() or None
    if kiro_pct is not None and float(kiro_pct) < 20.0 and float(kiro_bonus or 0.0) <= 0.0:
        low_reasons.append(f"Kiro Credits 仅剩 {int(round(float(kiro_pct)))}%")

    return {
        "gemini_5h_pct": gem_5h,
        "gemini_weekly_pct": gem_wk,
        "claude_5h_pct": cl_5h,
        "claude_weekly_pct": cl_wk,
        "codex_mode": codex_mode,
        "codex_balance": round(float(codex_bal), 2) if codex_bal is not None else None,
        "codex_today_cost": round(float(codex_today_cost), 2) if codex_today_cost is not None else None,
        "codex_today_tokens": codex_today_tokens,
        "kiro_available": kiro_avail,
        "kiro_plan": kiro_plan,
        "kiro_credits_remaining": round(float(kiro_rem), 2) if kiro_rem is not None else None,
        "kiro_credits_limit": round(float(kiro_lim), 2) if kiro_lim is not None else None,
        "kiro_credits_remaining_pct": round(float(kiro_pct), 1) if kiro_pct is not None else None,
        "kiro_bonus_remaining": round(float(kiro_bonus), 2) if kiro_bonus is not None else None,
        "low_alert": bool(low_reasons),
        "low_reason": "；".join(low_reasons),
    }


class PluginQuotaMonitor:
    def __init__(self, ttl_sec: float = QUOTA_CACHE_TTL_SEC, cooldown_sec: float = QUOTA_COOLDOWN_SEC) -> None:
        self._ttl_sec = ttl_sec
        self._cooldown_sec = cooldown_sec
        self._lock = threading.Lock()
        self._cache: Optional[Dict[str, Any]] = None
        self._last_fetch_mono: float = 0.0
        self._inflight_evt: Optional[threading.Event] = None

    def get_quota(self, force: bool = False) -> Dict[str, Any]:
        now_m = time.monotonic()
        with self._lock:
            age = now_m - self._last_fetch_mono if self._cache is not None else 999999.0
            if self._cache is not None:
                if not force and age < self._ttl_sec:
                    return {**self._cache, "cached": True, "cache_age_sec": int(age)}
                if force and age < self._cooldown_sec:
                    return {
                        **self._cache,
                        "cached": True,
                        "cache_age_sec": int(age),
                        "cooldown_remaining_sec": int(self._cooldown_sec - age) + 1,
                    }
            if self._inflight_evt is not None:
                evt = self._inflight_evt
                waiter = True
            else:
                evt = threading.Event()
                self._inflight_evt = evt
                waiter = False

        if waiter:
            evt.wait(timeout=18.0)
            with self._lock:
                if self._cache is not None:
                    return {**self._cache, "cached": True, "cache_age_sec": int(time.monotonic() - self._last_fetch_mono)}

        try:
            res: Dict[str, Any] = {}
            t1 = threading.Thread(target=lambda: res.__setitem__("agy", _fetch_agy_quota()), daemon=True)
            t2 = threading.Thread(target=lambda: res.__setitem__("codex", _fetch_codex_quota()), daemon=True)
            t3 = threading.Thread(target=lambda: res.__setitem__("kiro", _fetch_kiro_quota()), daemon=True)
            t1.start()
            t2.start()
            t3.start()
            t1.join(timeout=16.0)
            t2.join(timeout=12.0)
            t3.join(timeout=10.0)

            agy = res.get("agy") or {"ok": False, "error": "查询超时", "groups": []}
            codex = res.get("codex") or {"ok": False, "error": "查询超时"}
            kiro = res.get("kiro") or {"available": False, "ok": False, "error": ""}

            snap = {
                "fetched_at": datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
                "fetched_local": datetime.now().strftime("%Y-%m-%d %H:%M"),
                "cache_ttl_sec": int(self._ttl_sec),
                "agy": agy,
                "codex": codex,
                "kiro": kiro,
                "summary": _build_quota_summary(agy, codex, kiro),
            }
            with self._lock:
                self._cache = snap
                self._last_fetch_mono = time.monotonic()
            return {**snap, "cached": False, "cache_age_sec": 0}
        finally:
            with self._lock:
                if self._inflight_evt is not None:
                    self._inflight_evt.set()
                    self._inflight_evt = None


def register(router: APIRouter, ctx: dict) -> None:
    """Mount plugin routes under /api/plugin-api/token-receipt/* inside 3721."""
    data_dir = ctx.get("data_dir") if isinstance(ctx, dict) else None
    aggregator = UsageReceiptAggregator(data_dir=Path(data_dir) if data_dir else None)
    quota_monitor = PluginQuotaMonitor()

    @router.get("/receipt")
    async def get_receipt(
        range: str = "today",
        engine: str = "all",
        session_id: str = "",
        session_title: str = "",
        force: bool = False,
    ):
        return await asyncio.to_thread(
            aggregator.get_receipt,
            range_key=range,
            engine=engine,
            session_id=session_id,
            session_title=session_title,
            force=bool(force),
        )

    @router.get("/ascii")
    async def get_receipt_ascii(
        range: str = "today",
        engine: str = "all",
        session_id: str = "",
        session_title: str = "",
        force: bool = False,
    ):
        data = await asyncio.to_thread(
            aggregator.get_receipt,
            range_key=range,
            engine=engine,
            session_id=session_id,
            session_title=session_title,
            force=bool(force),
        )
        return PlainTextResponse(str(data.get("ascii_receipt") or ""), media_type="text/plain; charset=utf-8")

    @router.get("/quota")
    async def get_quota(force: bool = False):
        return await asyncio.to_thread(quota_monitor.get_quota, bool(force))

    @router.post("/quota/refresh")
    async def refresh_quota():
        return await asyncio.to_thread(quota_monitor.get_quota, True)

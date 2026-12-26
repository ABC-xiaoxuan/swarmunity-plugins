"""Backend for Swarmunity Plugin: 大肥鱼动态灵宠 (dafeiyu-pet).

Runs isolated inside 3721 Web UI (`/api/plugin-api/dafeiyu-pet/*`).
NEVER touches 3722 Swarm Daemon.
Persists vitals, affection, daily water/stretch stats, settings, and custom reminders
in `data/plugin_data/dafeiyu-pet/pet_state.json`.
"""

from __future__ import annotations

from datetime import datetime
import json
import os
from pathlib import Path
import re
import threading
import time
import urllib.parse
import urllib.request
import uuid
from typing import Any

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field


DEFAULT_CONFIG: dict[str, Any] = {
    "skin": "dsh-pet",  # "dsh-pet" | "whale-girl"
    "roam_mode": "roam",  # "roam" (全域自由漫游+爬卡片) | "nest" (仅限左侧小窝)
    "scale": 1.0,  # 0.7 ~ 1.4 尺寸缩放倍率
    "santa_hat": True,  # 兼容旧开关；现统一由 festival_theme 控制
    "festival_theme": "auto",  # "auto" | "none" | "christmas" | "spring_festival" | "sakura" | "mid_autumn" | "halloween" | "birthday"
    "birthday_mmdd": "",  # 可选：个人生日 MM-DD（如 "05-20"），到日自动切换生日装扮
    "weather_enabled": True,  # 开启免费实时天气与突变提醒
    "weather_city": "",  # 留空 = 自动定位，或手动填写城市名
    "weather_fx_sync": True,  # 窗外真下雨/下雪时同步页面粒子氛围
    "fullscreen_fx_enabled": True,  # 是否开启满屏飘落特效（红包/雪花/花瓣/雨滴等，关闭可更清爽省电）
    "minimal_hud": True,  # 小窝顶栏平时极简、悬停展开
    "sedentary_minutes": 45,  # 0 disables
    "water_minutes": 60,  # 0 disables
    "water_goal": 8,
    "pomodoro_work_min": 25,
    "pomodoro_break_min": 5,
    "sound_enabled": True,
    "voice_remind_enabled": True,  # 提醒时复用 Swarmunity 音色开口播报
    "desktop_notify": True,
    "bubble_enabled": True,
    "quiet_when_sleeping": True,
    "hide_in_undercover": True,
}

VALID_SKINS = frozenset({"dsh-pet", "whale-girl"})
VALID_ROAM_MODES = frozenset({"nest", "roam", "free"})
VALID_FESTIVALS = frozenset(
    {"auto", "none", "christmas", "spring_festival", "sakura", "mid_autumn", "halloween", "birthday"}
)
VALID_REMINDER_KINDS = frozenset({"daily", "once", "interval"})
TIME_HHMM_RE = re.compile(r"^([01]\d|2[0-3]):([0-5]\d)$")
TIME_ONCE_RE = re.compile(r"^(\d{4})-(\d{2})-(\d{2})[ T]([01]\d|2[0-3]):([0-5]\d)$")
BIRTHDAY_MMDD_RE = re.compile(r"^(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$")


def _today_str() -> str:
    return datetime.now().strftime("%Y-%m-%d")


def _clamp(val: float, lo: float, hi: float) -> float:
    return max(lo, min(hi, float(val)))


def _default_state() -> dict[str, Any]:
    now = time.time()
    return {
        "schema_version": 1,
        "date": _today_str(),
        "last_tick_ts": now,
        "vitals": {
            "hunger": 82.0,
            "energy": 88.0,
            "mood": 86.0,
            "affection": 10,
            "sleeping": False,
        },
        "daily": {
            "water_today": 0,
            "feed_count_today": 0,
            "pat_count_today": 0,
            "stretch_today": 0,
            "pomodoro_today": 0,
            "tasks_completed_today": 0,
            "evening_recap_shown": False,
        },
        "totals": {
            "total_feeds": 0,
            "total_water": 0,
            "total_stretches": 0,
            "total_pats": 0,
            "total_pomodoros": 0,
            "total_tasks_completed": 0,
        },
        "config": dict(DEFAULT_CONFIG),
        "reminders": [],
        "cmd_seq": 0,
        "last_cmd": None,
        "recent_events": [],
    }


class PetStore:
    def __init__(self, data_dir: Path) -> None:
        self._path = data_dir / "pet_state.json"
        self._lock = threading.RLock()
        self._state = _default_state()
        self._load()

    def _load(self) -> None:
        if not self._path.is_file():
            return
        try:
            raw = json.loads(self._path.read_text(encoding="utf-8"))
            if not isinstance(raw, dict):
                return
            base = _default_state()
            base["date"] = str(raw.get("date") or base["date"])
            base["last_tick_ts"] = float(raw.get("last_tick_ts") or time.time())
            if isinstance(raw.get("vitals"), dict):
                base["vitals"].update(raw["vitals"])
            if isinstance(raw.get("daily"), dict):
                base["daily"].update(raw["daily"])
            if isinstance(raw.get("totals"), dict):
                base["totals"].update(raw["totals"])
            if isinstance(raw.get("config"), dict):
                merged_cfg = dict(DEFAULT_CONFIG)
                for k in DEFAULT_CONFIG:
                    if k in raw["config"] and raw["config"][k] is not None:
                        merged_cfg[k] = raw["config"][k]
                base["config"] = merged_cfg
            if isinstance(raw.get("reminders"), list):
                base["reminders"] = [r for r in raw["reminders"] if isinstance(r, dict)][:30]
            base["cmd_seq"] = int(raw.get("cmd_seq") or 0)
            base["last_cmd"] = raw.get("last_cmd") if isinstance(raw.get("last_cmd"), dict) else None
            if isinstance(raw.get("recent_events"), list):
                base["recent_events"] = raw["recent_events"][-20:]
            self._state = base
        except Exception:
            self._state = _default_state()

    def _save_locked(self) -> None:
        self._path.parent.mkdir(parents=True, exist_ok=True)
        tmp = self._path.with_suffix(".tmp")
        tmp.write_text(json.dumps(self._state, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        os.replace(tmp, self._path)

    def _tick_locked(self) -> bool:
        now = time.time()
        dirty = False
        today = _today_str()
        if self._state.get("date") != today:
            self._state["date"] = today
            self._state["daily"] = {
                "water_today": 0,
                "feed_count_today": 0,
                "pat_count_today": 0,
                "stretch_today": 0,
                "pomodoro_today": 0,
                "tasks_completed_today": 0,
                "evening_recap_shown": False,
            }
            dirty = True

        last_ts = float(self._state.get("last_tick_ts") or now)
        dt_hours = max(0.0, min(12.0, (now - last_ts) / 3600.0))
        if dt_hours >= (1.0 / 60.0):  # update every >= 1 min
            v = self._state["vitals"]
            sleeping = bool(v.get("sleeping", False))
            if sleeping:
                v["hunger"] = round(_clamp(v.get("hunger", 80) - 2.0 * dt_hours, 18.0, 100.0), 1)
                v["energy"] = round(_clamp(v.get("energy", 60) + 24.0 * dt_hours, 15.0, 100.0), 1)
            else:
                v["hunger"] = round(_clamp(v.get("hunger", 80) - 6.5 * dt_hours, 12.0, 100.0), 1)
                v["energy"] = round(_clamp(v.get("energy", 85) - 4.8 * dt_hours, 12.0, 100.0), 1)
                # Mood gently drifts toward 76 when neutral
                mood = float(v.get("mood", 85))
                if mood > 78:
                    mood = max(78.0, mood - 2.5 * dt_hours)
                elif mood < 70:
                    mood = min(70.0, mood + 2.0 * dt_hours)
                v["mood"] = round(_clamp(mood, 20.0, 100.0), 1)
            self._state["last_tick_ts"] = now
            dirty = True

        if dirty:
            self._save_locked()
        return dirty

    def _record_event_locked(self, kind: str, detail: str) -> None:
        ev = {
            "ts": int(time.time()),
            "time": datetime.now().strftime("%H:%M"),
            "kind": kind,
            "detail": detail[:120],
        }
        evts = self._state.setdefault("recent_events", [])
        evts.append(ev)
        if len(evts) > 20:
            del evts[:-20]

    def get_snapshot(self) -> dict[str, Any]:
        with self._lock:
            self._tick_locked()
            return json.loads(json.dumps(self._state))

    def patch_config(self, patch: dict[str, Any]) -> dict[str, Any]:
        with self._lock:
            self._tick_locked()
            cfg = self._state["config"]
            if "skin" in patch and patch["skin"] is not None:
                s = str(patch["skin"]).strip().lower()
                if s not in VALID_SKINS:
                    raise ValueError(f"不支持的皮肤：{s}（可选：dsh-pet, whale-girl）")
                cfg["skin"] = s
            if "roam_mode" in patch and patch["roam_mode"] is not None:
                rm = str(patch["roam_mode"]).strip().lower()
                if rm == "free":
                    rm = "roam"
                if rm not in VALID_ROAM_MODES:
                    raise ValueError(f"不支持的活动模式：{rm}（可选：roam, nest）")
                cfg["roam_mode"] = rm
            if "scale" in patch and patch["scale"] is not None:
                cfg["scale"] = round(_clamp(float(patch["scale"]), 0.7, 1.4), 2)
            if "festival_theme" in patch and patch["festival_theme"] is not None:
                ft = str(patch["festival_theme"]).strip().lower()
                if ft not in VALID_FESTIVALS:
                    raise ValueError(f"不支持的节日装扮：{ft}")
                cfg["festival_theme"] = ft
                if ft == "christmas":
                    cfg["santa_hat"] = True
                elif ft == "none":
                    cfg["santa_hat"] = False
            elif "santa_hat" in patch and patch["santa_hat"] is not None:
                # 兼容旧版只传 santa_hat 布尔开关的调用
                sh = bool(patch["santa_hat"])
                cfg["santa_hat"] = sh
                cfg["festival_theme"] = "christmas" if sh else "none"
            if "birthday_mmdd" in patch and patch["birthday_mmdd"] is not None:
                bd = str(patch["birthday_mmdd"]).strip().replace("/", "-").replace(".", "-")
                if bd:
                    parts = bd.split("-")
                    if len(parts) == 2 and parts[0].isdigit() and parts[1].isdigit():
                        bd = f"{int(parts[0]):02d}-{int(parts[1]):02d}"
                    if not BIRTHDAY_MMDD_RE.match(bd):
                        raise ValueError("生日格式请填 MM-DD（例如 05-20）")
                cfg["birthday_mmdd"] = bd
            if "weather_city" in patch and patch["weather_city"] is not None:
                cfg["weather_city"] = str(patch["weather_city"]).strip()[:40]
            if "sedentary_minutes" in patch and patch["sedentary_minutes"] is not None:
                v = int(patch["sedentary_minutes"])
                cfg["sedentary_minutes"] = 0 if v <= 0 else max(10, min(240, v))
            if "water_minutes" in patch and patch["water_minutes"] is not None:
                v = int(patch["water_minutes"])
                cfg["water_minutes"] = 0 if v <= 0 else max(10, min(240, v))
            if "water_goal" in patch and patch["water_goal"] is not None:
                cfg["water_goal"] = max(1, min(20, int(patch["water_goal"])))
            if "pomodoro_work_min" in patch and patch["pomodoro_work_min"] is not None:
                cfg["pomodoro_work_min"] = max(5, min(90, int(patch["pomodoro_work_min"])))
            if "pomodoro_break_min" in patch and patch["pomodoro_break_min"] is not None:
                cfg["pomodoro_break_min"] = max(1, min(30, int(patch["pomodoro_break_min"])))
            for bk in (
                "weather_enabled",
                "weather_fx_sync",
                "fullscreen_fx_enabled",
                "minimal_hud",
                "sound_enabled",
                "voice_remind_enabled",
                "desktop_notify",
                "bubble_enabled",
                "quiet_when_sleeping",
                "hide_in_undercover",
            ):
                if bk in patch and patch[bk] is not None:
                    cfg[bk] = bool(patch[bk])
            self._save_locked()
            return json.loads(json.dumps(self._state))

    def perform_action(self, action: str, text: str = "", source: str = "ui") -> dict[str, Any]:
        act = str(action or "").strip().lower()
        clean_text = str(text or "").strip()[:140]
        with self._lock:
            self._tick_locked()
            v = self._state["vitals"]
            d = self._state["daily"]
            t = self._state["totals"]

            if act in ("feed", "auto_feed"):
                gain = 32.0 if act == "feed" else 28.0
                v["hunger"] = round(_clamp(v.get("hunger", 70) + gain, 0.0, 100.0), 1)
                v["mood"] = round(_clamp(v.get("mood", 80) + (8.0 if act == "feed" else 5.0), 0.0, 100.0), 1)
                v["sleeping"] = False
                if act == "feed":
                    v["affection"] = int(v.get("affection", 10)) + 2
                d["feed_count_today"] = int(d.get("feed_count_today", 0)) + 1
                t["total_feeds"] = int(t.get("total_feeds", 0)) + 1
                self._record_event_locked(act, clean_text or ("主人投喂了白米饭" if act == "feed" else "大肥鱼自己跑去干饭了"))
            elif act == "drink_water":
                d["water_today"] = int(d.get("water_today", 0)) + 1
                t["total_water"] = int(t.get("total_water", 0)) + 1
                v["mood"] = round(_clamp(v.get("mood", 80) + 6.0, 0.0, 100.0), 1)
                v["affection"] = int(v.get("affection", 10)) + 2
                self._record_event_locked("drink_water", f"今日第 {d['water_today']} 杯水")
            elif act == "stretch_done":
                d["stretch_today"] = int(d.get("stretch_today", 0)) + 1
                t["total_stretches"] = int(t.get("total_stretches", 0)) + 1
                v["energy"] = round(_clamp(v.get("energy", 80) + 8.0, 0.0, 100.0), 1)
                v["mood"] = round(_clamp(v.get("mood", 80) + 6.0, 0.0, 100.0), 1)
                v["affection"] = int(v.get("affection", 10)) + 2
                self._record_event_locked("stretch_done", f"完成起身活动（今日第 {d['stretch_today']} 次）")
            elif act == "pomodoro_done":
                d["pomodoro_today"] = int(d.get("pomodoro_today", 0)) + 1
                t["total_pomodoros"] = int(t.get("total_pomodoros", 0)) + 1
                v["mood"] = round(_clamp(v.get("mood", 80) + 12.0, 0.0, 100.0), 1)
                v["affection"] = int(v.get("affection", 10)) + 4
                self._record_event_locked("pomodoro_done", f"完成第 {d['pomodoro_today']} 轮番茄专注")
            elif act == "task_completed":
                d["tasks_completed_today"] = int(d.get("tasks_completed_today", 0)) + 1
                t["total_tasks_completed"] = int(t.get("total_tasks_completed", 0)) + 1
                v["mood"] = round(_clamp(v.get("mood", 80) + 4.0, 0.0, 100.0), 1)
                if clean_text:
                    self._record_event_locked("task_completed", f"任务完成：{clean_text}")
            elif act == "mark_evening_recap":
                d["evening_recap_shown"] = True
            elif act in ("pat", "play"):
                v["mood"] = round(_clamp(v.get("mood", 80) + 10.0, 0.0, 100.0), 1)
                v["affection"] = int(v.get("affection", 10)) + 1
                v["sleeping"] = False
                d["pat_count_today"] = int(d.get("pat_count_today", 0)) + 1
                t["total_pats"] = int(t.get("total_pats", 0)) + 1
            elif act in ("sleep", "auto_sleep"):
                v["sleeping"] = True
                self._record_event_locked(act, "大肥鱼进入小憩睡眠模式")
            elif act in ("wake", "auto_wake"):
                v["sleeping"] = False
                v["energy"] = round(max(float(v.get("energy", 50)), 48.0), 1)
                self._record_event_locked(act, "大肥鱼睡醒伸了个懒腰")
            elif act in ("say", "wander", "go_home"):
                if act == "say" and not clean_text:
                    raise ValueError("say 动作需要提供 text 内容")
            else:
                raise ValueError(f"未知灵宠动作：{act}")

            if source != "ui_silent":
                self._state["cmd_seq"] = int(self._state.get("cmd_seq") or 0) + 1
                self._state["last_cmd"] = {
                    "seq": self._state["cmd_seq"],
                    "action": act,
                    "text": clean_text,
                    "source": source,
                    "ts": int(time.time()),
                }

            self._save_locked()
            return json.loads(json.dumps(self._state))

    def add_reminder(
        self,
        label: str,
        kind: str = "daily",
        time_str: str = "",
        every_minutes: int = 0,
    ) -> dict[str, Any]:
        clean_label = str(label or "").strip()[:80]
        if not clean_label:
            raise ValueError("提醒内容 label 不能为空")
        k = str(kind or "daily").strip().lower()
        if k not in VALID_REMINDER_KINDS:
            raise ValueError("kind 仅支持 daily / once / interval")
        t_clean = str(time_str or "").strip()
        every = int(every_minutes or 0)

        if k == "daily":
            if not TIME_HHMM_RE.match(t_clean):
                raise ValueError("daily 提醒的 time 格式必须为 HH:MM（例如 15:30）")
        elif k == "once":
            if TIME_HHMM_RE.match(t_clean):
                t_clean = f"{_today_str()} {t_clean}"
            if not TIME_ONCE_RE.match(t_clean):
                raise ValueError("once 提醒的 time 格式必须为 YYYY-MM-DD HH:MM 或 HH:MM")
        elif k == "interval":
            every = max(5, min(720, every or 60))
            t_clean = ""

        item = {
            "id": f"rem-{uuid.uuid4().hex[:8]}",
            "label": clean_label,
            "kind": k,
            "time": t_clean,
            "every_minutes": every if k == "interval" else 0,
            "enabled": True,
            "created_at": int(time.time()),
            "last_fired_key": "",
        }
        with self._lock:
            self._state.setdefault("reminders", []).append(item)
            self._state["reminders"] = self._state["reminders"][-30:]
            self._save_locked()
            return dict(item)

    def patch_reminder(self, rid: str, enabled: bool | None = None, last_fired_key: str | None = None) -> dict[str, Any]:
        with self._lock:
            for item in self._state.get("reminders") or []:
                if item.get("id") == rid:
                    if enabled is not None:
                        item["enabled"] = bool(enabled)
                    if last_fired_key is not None:
                        item["last_fired_key"] = str(last_fired_key)[:40]
                    self._save_locked()
                    return dict(item)
        raise KeyError(f"未找到提醒：{rid}")

    def delete_reminder(self, rid: str) -> bool:
        with self._lock:
            rems = self._state.get("reminders") or []
            new_rems = [r for r in rems if r.get("id") != rid]
            if len(new_rems) == len(rems):
                return False
            self._state["reminders"] = new_rems
            self._save_locked()
            return True

    def build_daily_recap(self) -> dict[str, Any]:
        with self._lock:
            self._tick_locked()
            d = self._state["daily"]
            cfg = self._state["config"]
            v = self._state["vitals"]
            water = int(d.get("water_today", 0))
            goal = max(1, int(cfg.get("water_goal", 8)))
            tasks = int(d.get("tasks_completed_today", 0))
            pomos = int(d.get("pomodoro_today", 0))
            stretches = int(d.get("stretch_today", 0))
            feeds = int(d.get("feed_count_today", 0))
            score = tasks * 18 + pomos * 22 + min(goal, water) * 8 + stretches * 10 + min(3, feeds) * 5
            if score >= 80:
                rank = "🌟 元气满格大丰收"
                comment = "今天推进得太稳啦！饮水和活动都照顾到了，收工后好好犒劳自己一顿吧～"
            elif score >= 40:
                rank = "⚡ 稳步推进中"
                comment = "节奏很不错！别忘了补足今天剩下的几杯水，起身活动一下肩颈哦。"
            else:
                rank = "☕ 轻松蓄力日"
                comment = "哪怕今天节奏慢一点也没关系，大肥鱼一直乖乖陪着你，喝口温水放松一下吧～"
            return {
                "date": self._state["date"],
                "rank": rank,
                "comment": comment,
                "tasks_completed_today": tasks,
                "pomodoro_today": pomos,
                "water_today": water,
                "water_goal": goal,
                "stretch_today": stretches,
                "feed_count_today": feeds,
                "affection": int(v.get("affection", 10)),
            }

    def reset_config(self) -> dict[str, Any]:
        with self._lock:
            self._state["config"] = dict(DEFAULT_CONFIG)
            self._save_locked()
            return json.loads(json.dumps(self._state))


class ConfigPatchReq(BaseModel):
    skin: str | None = None
    roam_mode: str | None = None
    scale: float | None = None
    santa_hat: bool | None = None
    festival_theme: str | None = None
    birthday_mmdd: str | None = None
    weather_enabled: bool | None = None
    weather_city: str | None = None
    weather_fx_sync: bool | None = None
    fullscreen_fx_enabled: bool | None = None
    minimal_hud: bool | None = None
    sedentary_minutes: int | None = None
    water_minutes: int | None = None
    water_goal: int | None = None
    pomodoro_work_min: int | None = None
    pomodoro_break_min: int | None = None
    sound_enabled: bool | None = None
    voice_remind_enabled: bool | None = None
    desktop_notify: bool | None = None
    bubble_enabled: bool | None = None
    quiet_when_sleeping: bool | None = None
    hide_in_undercover: bool | None = None


class ActionReq(BaseModel):
    action: str = Field(..., min_length=1, max_length=32)
    text: str = Field(default="", max_length=140)
    source: str = Field(default="assistant", max_length=24)


class ReminderCreateReq(BaseModel):
    label: str = Field(..., min_length=1, max_length=80)
    kind: str = Field(default="daily")
    time: str = Field(default="")
    every_minutes: int = Field(default=0)


class ReminderPatchReq(BaseModel):
    enabled: bool | None = None
    last_fired_key: str | None = None


# =========================================================================
# Zero-Key Free Weather Engine (VPN-proof Auto Location + Open-Meteo + wttr.in)
# =========================================================================
WMO_WEATHER_MAP: dict[int, tuple[str, str, str]] = {
    0: ("晴", "☀️", "clear"),
    1: ("大部晴朗", "🌤️", "clear"),
    2: ("多云", "⛅", "cloudy"),
    3: ("阴", "☁️", "cloudy"),
    45: ("雾", "🌫️", "fog"),
    48: ("冻雾", "🌫️", "fog"),
    51: ("毛毛雨", "🌦️", "rain"),
    53: ("小雨", "🌦️", "rain"),
    55: ("细雨", "🌧️", "rain"),
    56: ("冻毛毛雨", "🌧️", "rain"),
    57: ("冻雨", "🌧️", "rain"),
    61: ("小雨", "🌦️", "rain"),
    63: ("中雨", "🌧️", "rain"),
    65: ("大雨", "🌧️", "rain"),
    66: ("小冻雨", "🌧️", "rain"),
    67: ("大冻雨", "🌧️", "rain"),
    71: ("小雪", "🌨️", "snow"),
    73: ("中雪", "❄️", "snow"),
    75: ("大雪", "❄️", "snow"),
    77: ("雪粒", "🌨️", "snow"),
    80: ("阵雨", "🌦️", "rain"),
    81: ("中阵雨", "🌧️", "rain"),
    82: ("强阵雨", "⛈️", "storm"),
    85: ("阵雪", "🌨️", "snow"),
    86: ("强阵雪", "❄️", "snow"),
    95: ("雷阵雨", "⛈️", "storm"),
    96: ("雷雨夹雹", "⛈️", "storm"),
    99: ("强雷暴", "⛈️", "storm"),
}


def _wmo_info(code: int) -> tuple[str, str, str]:
    return WMO_WEATHER_MAP.get(int(code), ("多云", "⛅", "cloudy"))


def _http_get_text(url: str, *, timeout: float = 6.0, encoding: str = "utf-8", bypass_proxy: bool = False) -> str:
    req = urllib.request.Request(url, headers={"User-Agent": "Swarmunity-DaFeiYu-Weather/1.0"})
    if bypass_proxy:
        opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
        with opener.open(req, timeout=timeout) as resp:
            return resp.read().decode(encoding, errors="ignore")
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return resp.read().decode(encoding, errors="ignore")


class WeatherService:
    """Free zero-Key weather service with 15-min cache and VPN-proof auto geolocation."""

    CACHE_TTL_SEC = 900.0

    def __init__(self) -> None:
        self._lock = threading.RLock()
        self._cache_key = ""
        self._cache_ts = 0.0
        self._cache_data: dict[str, Any] | None = None

    def _auto_detect_location(self) -> tuple[str, float | None, float | None, str]:
        # 1. Prefer domestic direct IP lookup when local clock is UTC+8 so VPN/Clash exit doesn't hijack city
        try:
            tz_offset_h = round((datetime.now().astimezone().utcoffset().total_seconds()) / 3600)
        except Exception:
            tz_offset_h = 8

        if tz_offset_h == 8:
            for bypass in (True, False):
                try:
                    raw = _http_get_text(
                        "https://whois.pconline.com.cn/ipJson.jsp?json=true",
                        timeout=4.5,
                        encoding="gbk",
                        bypass_proxy=bypass,
                    ).strip()
                    d = json.loads(raw)
                    city = str(d.get("city") or d.get("pro") or "").strip()
                    if city:
                        clean = city.removesuffix("市").removesuffix("地区").removesuffix("省")
                        return (clean or city, None, None, "auto-cn")
                except Exception:
                    continue

        # 2. Global fallback: ip-api.com -> ipwho.is
        try:
            d = json.loads(_http_get_text("http://ip-api.com/json/?lang=zh-CN", timeout=5.0))
            if d.get("status") == "success" and d.get("city"):
                return (str(d["city"]).strip(), float(d["lat"]), float(d["lon"]), "auto-ipapi")
        except Exception:
            pass

        try:
            d = json.loads(_http_get_text("https://ipwho.is/", timeout=5.0))
            if d.get("success") and d.get("city"):
                return (str(d["city"]).strip(), float(d["latitude"]), float(d["longitude"]), "auto-ipwho")
        except Exception:
            pass

        return ("上海", 31.2304, 121.4737, "fallback")

    def _geocode_city(self, city_name: str, prefer_cn: bool = False) -> tuple[str, float, float]:
        q = urllib.parse.quote(city_name.strip())
        url = f"https://geocoding-api.open-meteo.com/v1/search?name={q}&count=5&language=zh&format=json"
        d = json.loads(_http_get_text(url, timeout=6.0))
        results = d.get("results") or []
        if not results:
            raise ValueError(f"未找到城市：{city_name}")
        picked = results[0]
        if prefer_cn:
            for r in results:
                if str(r.get("country_code") or "").upper() == "CN":
                    picked = r
                    break
        disp = str(picked.get("name") or city_name).strip()
        return (disp, float(picked["latitude"]), float(picked["longitude"]))

    def _fetch_open_meteo(self, city: str, lat: float, lon: float, loc_source: str) -> dict[str, Any]:
        url = (
            "https://api.open-meteo.com/v1/forecast"
            f"?latitude={lat:.4f}&longitude={lon:.4f}"
            "&current=temperature_2m,apparent_temperature,relative_humidity_2m,weather_code,wind_speed_10m,is_day"
            "&hourly=precipitation_probability,weather_code,temperature_2m"
            "&daily=temperature_2m_max,temperature_2m_min"
            "&forecast_days=1&timezone=auto"
        )
        d = json.loads(_http_get_text(url, timeout=7.0))
        cur = d.get("current") or {}
        hourly = d.get("hourly") or {}
        daily = d.get("daily") or {}

        code = int(cur.get("weather_code", 0))
        label, icon, category = _wmo_info(code)
        temp = round(float(cur.get("temperature_2m", 0.0)), 1)
        feels = round(float(cur.get("apparent_temperature", temp)), 1)
        humidity = int(round(float(cur.get("relative_humidity_2m", 0))))
        wind_kmh = round(float(cur.get("wind_speed_10m", 0.0)), 1)
        is_day_raw = cur.get("is_day")
        is_day = bool(int(is_day_raw)) if is_day_raw is not None else (6 <= datetime.now().hour < 19)
        is_windy = wind_kmh >= 22.0

        tmax_list = daily.get("temperature_2m_max") or []
        tmin_list = daily.get("temperature_2m_min") or []
        temp_max = round(float(tmax_list[0]), 1) if tmax_list else temp
        temp_min = round(float(tmin_list[0]), 1) if tmin_list else temp

        # Inspect next 2 hours precipitation probability & weather codes
        h_times = hourly.get("time") or []
        h_probs = hourly.get("precipitation_probability") or []
        h_codes = hourly.get("weather_code") or []
        now_hour = datetime.now().hour
        rain_soon_prob = 0
        rain_soon = False
        snow_soon = False
        for idx, tstr in enumerate(h_times):
            try:
                hr = int(str(tstr).split("T", 1)[1].split(":", 1)[0])
            except Exception:
                continue
            if now_hour < hr <= now_hour + 2:
                prob = int(h_probs[idx] or 0) if idx < len(h_probs) else 0
                hc = int(h_codes[idx] or 0) if idx < len(h_codes) else 0
                _, _, hcat = _wmo_info(hc)
                if prob > rain_soon_prob:
                    rain_soon_prob = prob
                if prob >= 55 or hcat in ("rain", "storm"):
                    rain_soon = True
                if hcat == "snow":
                    snow_soon = True

        alerts: list[dict[str, str]] = []
        if category in ("rain", "storm"):
            alerts.append({"key": f"cur-{category}", "level": "warn", "text": f"{city}正在下{label}，出门别忘了带伞哦 ☂️"})
        elif category == "snow":
            alerts.append({"key": "cur-snow", "level": "info", "text": f"{city}外面正在下{label}啦 ❄️ 注意保暖！"})
        elif snow_soon:
            alerts.append({"key": "soon-snow", "level": "info", "text": f"{city}未来 2 小时可能飘雪，出门多穿点哦 ❄️"})
        elif rain_soon:
            alerts.append(
                {
                    "key": "soon-rain",
                    "level": "warn",
                    "text": f"{city}未来 2 小时降雨概率 {max(rain_soon_prob, 60)}%，出门记得带伞 ☂️",
                }
            )
        if temp <= 6.0:
            alerts.append({"key": "cold", "level": "info", "text": f"{city}现在只有 {temp:.0f}°C（体感 {feels:.0f}°C），记得多穿保暖哦 🧣"})
        elif temp >= 34.0:
            alerts.append({"key": "hot", "level": "warn", "text": f"{city}气温高达 {temp:.0f}°C，注意防暑多喝水 💧"})
        if wind_kmh >= 22.0 and category not in ("rain", "storm", "snow"):
            if wind_kmh >= 34.0:
                alerts.append({"key": "wind", "level": "info", "text": f"{city}外面风挺大（{wind_kmh:.0f} km/h），外出注意避风 💨"})

        advice = "天气舒爽，适合专心干活，记得按时喝水呀 💧"
        if category in ("rain", "storm") or rain_soon:
            advice = "记得随身带伞，雨天路滑小心慢行 ☂️"
        elif category == "snow" or snow_soon:
            advice = "外面飘雪啦，注意防寒保暖 ❄️"
        elif is_windy:
            advice = f"外面风不小（{wind_kmh:.0f} km/h），出门注意防风添衣 💨"
        elif category == "fog":
            advice = "能见度偏低有雾气，出门放慢脚步注意安全 🌫️"
        elif temp <= 10.0:
            advice = "气温偏凉，披件外套喝杯热茶更舒服 ☕"
        elif temp >= 32.0:
            advice = "天气炎热，多补充水分少晒太阳 💧"

        return {
            "ok": True,
            "provider": "open-meteo",
            "loc_source": loc_source,
            "city": city,
            "lat": lat,
            "lon": lon,
            "temp": temp,
            "feels_like": feels,
            "temp_min": temp_min,
            "temp_max": temp_max,
            "humidity": humidity,
            "wind_kmh": wind_kmh,
            "is_day": is_day,
            "is_windy": is_windy,
            "weather_code": code,
            "label": label,
            "icon": icon,
            "category": category,
            "rain_soon": rain_soon,
            "snow_soon": snow_soon,
            "rain_soon_prob": rain_soon_prob,
            "advice": advice,
            "alerts": alerts,
            "updated_at": datetime.now().strftime("%H:%M"),
        }

    def _fetch_wttr_fallback(self, city: str, loc_source: str) -> dict[str, Any]:
        q = urllib.parse.quote(city) if city else ""
        d = json.loads(_http_get_text(f"https://wttr.in/{q}?format=j1&lang=zh-cn", timeout=7.0))
        cur = (d.get("current_condition") or [{}])[0]
        area = (d.get("nearest_area") or [{}])[0]
        disp_city = city or str(((area.get("areaName") or [{}])[0]).get("value") or "本地")
        temp = float(cur.get("temp_C", 0))
        feels = float(cur.get("FeelsLikeC", temp))
        humidity = int(cur.get("humidity", 0))
        wind_kmh = float(cur.get("windspeedKmph", 0))
        desc = str(((cur.get("lang_zh-cn") or cur.get("weatherDesc") or [{}])[0]).get("value") or "多云")
        if "雪" in desc:
            icon, cat = "❄️", "snow"
        elif "雷" in desc:
            icon, cat = "⛈️", "storm"
        elif "雨" in desc:
            icon, cat = "🌧️", "rain"
        elif "雾" in desc or "霾" in desc:
            icon, cat = "🌫️", "fog"
        elif "晴" in desc:
            icon, cat = "☀️", "clear"
        else:
            icon, cat = "⛅", "cloudy"
        alerts = []
        if cat in ("rain", "storm"):
            alerts.append({"key": f"cur-{cat}", "level": "warn", "text": f"{disp_city}当前{desc}，出门记得带伞 ☂️"})
        elif cat == "snow":
            alerts.append({"key": "cur-snow", "level": "info", "text": f"{disp_city}正在{desc}，注意保暖 ❄️"})
        return {
            "ok": True,
            "provider": "wttr.in",
            "loc_source": loc_source,
            "city": disp_city,
            "temp": temp,
            "feels_like": feels,
            "temp_min": temp,
            "temp_max": temp,
            "humidity": humidity,
            "wind_kmh": wind_kmh,
            "is_day": 6 <= datetime.now().hour < 19,
            "is_windy": wind_kmh >= 22.0,
            "label": desc,
            "icon": icon,
            "category": cat,
            "rain_soon": cat in ("rain", "storm"),
            "snow_soon": cat == "snow",
            "rain_soon_prob": 75 if cat in ("rain", "storm") else 0,
            "advice": "出门记得带伞哦 ☂️" if cat in ("rain", "storm") else "记得按时喝水休息呀 💧",
            "alerts": alerts,
            "updated_at": datetime.now().strftime("%H:%M"),
        }

    def get_weather(self, city_override: str = "", force: bool = False) -> dict[str, Any]:
        key = str(city_override or "").strip()
        now = time.time()
        with self._lock:
            if not force and self._cache_data and self._cache_key == key and (now - self._cache_ts) < self.CACHE_TTL_SEC:
                return dict(self._cache_data)

        loc_source = "manual"
        try:
            if key:
                disp_city, lat, lon = self._geocode_city(key, prefer_cn=True)
            else:
                auto_city, lat, lon, loc_source = self._auto_detect_location()
                if lat is None or lon is None:
                    disp_city, lat, lon = self._geocode_city(auto_city, prefer_cn=(loc_source == "auto-cn"))
                else:
                    disp_city = auto_city
            data = self._fetch_open_meteo(disp_city, lat, lon, loc_source)
        except Exception as primary_exc:
            try:
                data = self._fetch_wttr_fallback(key, loc_source)
            except Exception as fallback_exc:
                return {
                    "ok": False,
                    "error": f"天气获取暂时不可用：{primary_exc} / {fallback_exc}",
                    "city": key or "自动定位",
                }

        with self._lock:
            self._cache_key = key
            self._cache_ts = now
            self._cache_data = dict(data)
        return data


def register(router: APIRouter, ctx: dict[str, Any]) -> None:
    store = PetStore(Path(ctx["plugin_data_dir"]))
    weather_svc = WeatherService()

    @router.get("/state")
    def api_get_state():
        return {"ok": True, "state": store.get_snapshot()}

    @router.get("/weather")
    def api_get_weather(force: bool = False, city: str = ""):
        st = store.get_snapshot()
        cfg = st.get("config") or {}
        target_city = str(city or cfg.get("weather_city") or "").strip()
        wx = weather_svc.get_weather(city_override=target_city, force=bool(force))
        return {"ok": bool(wx.get("ok")), "weather": wx}

    @router.patch("/config")
    def api_patch_config(body: ConfigPatchReq):
        try:
            st = store.patch_config(body.model_dump(exclude_none=True))
            return {"ok": True, "state": st}
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    @router.post("/action")
    def api_perform_action(body: ActionReq):
        try:
            st = store.perform_action(body.action, text=body.text, source=body.source)
            return {"ok": True, "state": st}
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    @router.get("/reminders")
    def api_list_reminders():
        st = store.get_snapshot()
        return {"ok": True, "reminders": st.get("reminders") or []}

    @router.post("/reminders")
    def api_add_reminder(body: ReminderCreateReq):
        try:
            item = store.add_reminder(
                label=body.label,
                kind=body.kind,
                time_str=body.time,
                every_minutes=body.every_minutes,
            )
            return {"ok": True, "reminder": item, "state": store.get_snapshot()}
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    @router.patch("/reminders/{rid}")
    def api_patch_reminder(rid: str, body: ReminderPatchReq):
        try:
            item = store.patch_reminder(rid, enabled=body.enabled, last_fired_key=body.last_fired_key)
            return {"ok": True, "reminder": item, "state": store.get_snapshot()}
        except KeyError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc

    @router.delete("/reminders/{rid}")
    def api_delete_reminder(rid: str):
        if not store.delete_reminder(rid):
            raise HTTPException(status_code=404, detail=f"未找到提醒：{rid}")
        return {"ok": True, "state": store.get_snapshot()}

    @router.get("/recap")
    def api_get_recap():
        return {"ok": True, "recap": store.build_daily_recap()}

    @router.post("/reset")
    def api_reset():
        return {"ok": True, "state": store.reset_config()}

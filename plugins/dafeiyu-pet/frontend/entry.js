// Swarmunity 独立插件：大肥鱼动态灵宠 (dafeiyu-pet) v1.0.0（零构建原生 ESM）
// 100% 现成开源标准大肥鱼素材：PC2005-cloud/dsh-pet (MIT) + vlln/whale-girl (MIT) + Sutera-Diffusus/dsh-whale-musume (MIT)

import {
  ACTION_TO_WHALE_GIRL,
  DSH_PET_CLIPS,
  FESTIVAL_MAP,
  FESTIVAL_THEMES,
  LINES,
  WHALE_GIRL_SPRITES,
  pickMealClip,
  pickRandom,
  pickTimeGreeting,
} from "./pet_catalog.js?v=1.6.1";

const PLUGIN_ID = "dafeiyu-pet";

const DEFAULT_CFG = {
  skin: "dsh-pet",
  roam_mode: "roam",
  scale: 1.0,
  santa_hat: true,
  festival_theme: "auto",
  birthday_mmdd: "",
  weather_enabled: true,
  weather_city: "",
  weather_fx_sync: true,
  fullscreen_fx_enabled: true,
  minimal_hud: true,
  sedentary_minutes: 45,
  water_minutes: 60,
  water_goal: 8,
  pomodoro_work_min: 25,
  pomodoro_break_min: 5,
  sound_enabled: true,
  voice_remind_enabled: true,
  desktop_notify: true,
  bubble_enabled: true,
  quiet_when_sleeping: true,
  hide_in_undercover: true,
};

const DEFAULT_PET_STATE = {
  vitals: { hunger: 82, energy: 88, mood: 86, affection: 10, sleeping: false },
  daily: {
    water_today: 0,
    feed_count_today: 0,
    pat_count_today: 0,
    stretch_today: 0,
    pomodoro_today: 0,
    tasks_completed_today: 0,
    evening_recap_shown: false,
  },
  totals: {
    total_feeds: 0,
    total_water: 0,
    total_stretches: 0,
    total_pats: 0,
    total_pomodoros: 0,
    total_tasks_completed: 0,
  },
  config: { ...DEFAULT_CFG },
  reminders: [],
  cmd_seq: 0,
  last_cmd: null,
  recent_events: [],
};

function detectAlphaWebmSupport() {
  if (typeof navigator === "undefined" || typeof document === "undefined") return false;
  const ua = navigator.userAgent || "";
  // Safari / iOS WebKit does not render VP9 alpha channel transparently (draws opaque black)
  const isSafari = /^((?!chrome|android|crios|fxios|edg).)*safari/i.test(ua);
  const isIOS = /iPad|iPhone|iPod/.test(ua);
  if (isSafari || isIOS) return false;
  try {
    const v = document.createElement("video");
    return Boolean(v && typeof v.canPlayType === "function" && v.canPlayType('video/webm; codecs="vp9"'));
  } catch {
    return false;
  }
}

const SUPPORTS_ALPHA_WEBM = detectAlphaWebmSupport();

function formatTpl(tpl, vars = {}) {
  return String(tpl || "").replace(/\{(\w+)\}/g, (_, k) => (vars[k] !== undefined ? String(vars[k]) : ""));
}

function nowHHMM() {
  const d = new Date();
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

function nowDateStr() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

// =========================================================================
// Shared Reactive Store (connects init / Brain / SettingsPanel / Overlay)
// =========================================================================
let _sdk = null;
let _openSettingsModal = null;
let _toastFn = null;
let _controller = null;

function escapeHtml(s) {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

const _store = {
  loaded: false,
  pet: JSON.parse(JSON.stringify(DEFAULT_PET_STATE)),
  agentStats: {
    running: 0,
    runningTitles: [],
    waiting: 0,
    waitingMaxSec: 0,
    waitingTopTitle: "",
    error: 0,
    errorTitle: "",
    total: 0,
    sessionsMap: {},
  },
  quota: null,
  weather: null,
  weatherPreview: "", // "" | "rain" | "wind" | "storm" | "snow" | "fog" | "clear" | "cloudy"
  pomo: { phase: "idle", remainingSec: 0, totalSec: 0 },
  recap: null,
  undercover: false,
  currentAction: "idle",
  lastMealSlot: "",
  lastProcessedCmdSeq: -1,
};

const _subs = new Set();

function emitStore() {
  const snap = {
    loaded: _store.loaded,
    pet: _store.pet,
    weather: _store.weather,
    weatherPreview: _store.weatherPreview,
    pomo: { ..._store.pomo },
    recap: _store.recap,
    currentAction: _store.currentAction,
    undercover: _store.undercover,
    supportsAlphaWebm: SUPPORTS_ALPHA_WEBM,
  };
  for (const fn of _subs) {
    try {
      fn(snap);
    } catch {}
  }
}

function subscribeStore(fn) {
  _subs.add(fn);
  return () => _subs.delete(fn);
}

function assetUrl(relPath) {
  const clean = String(relPath || "").replace(/^\/+/, "");
  if (_sdk && typeof _sdk.pluginAssetUrl === "function") {
    return _sdk.pluginAssetUrl(clean);
  }
  const full = `/api/plugins/files/${PLUGIN_ID}/${clean}`;
  return _sdk && typeof _sdk.appUrl === "function" ? _sdk.appUrl(full) : full;
}

async function callPluginApi(path, opts = {}) {
  if (_sdk && typeof _sdk.pluginApi === "function") {
    return _sdk.pluginApi(path, opts);
  }
  const clean = path.startsWith("/") ? path : `/${path}`;
  const url = _sdk && typeof _sdk.appUrl === "function"
    ? _sdk.appUrl(`/api/plugin-api/${PLUGIN_ID}${clean}`)
    : `/api/plugin-api/${PLUGIN_ID}${clean}`;
  const res = await fetch(url, {
    headers: { "Content-Type": "application/json", ...(opts.headers || {}) },
    ...opts,
  });
  if (!res.ok) {
    const txt = await res.text().catch(() => "");
    throw new Error(txt || `HTTP ${res.status}`);
  }
  return res.json();
}

let _lastBackendStateSig = "";

function applyBackendState(st, { handleRemoteCmd = false } = {}) {
  if (!st || typeof st !== "object") return;
  const prevSeq = _store.lastProcessedCmdSeq;
  const newSeq = Number(st.cmd_seq || 0);
  const sig = JSON.stringify({
    d: st.date,
    v: st.vitals,
    dl: st.daily,
    c: st.config,
    r: st.reminders,
    cs: newSeq,
    ec: Array.isArray(st.recent_events) ? st.recent_events.length : 0,
  });
  const isNewRemoteCmd = prevSeq >= 0 && handleRemoteCmd && newSeq > prevSeq && Boolean(st.last_cmd);
  if (_store.loaded && sig === _lastBackendStateSig && !isNewRemoteCmd) {
    return;
  }
  _lastBackendStateSig = sig;
  _store.pet = {
    ...DEFAULT_PET_STATE,
    ...st,
    vitals: { ...DEFAULT_PET_STATE.vitals, ...(st.vitals || {}) },
    daily: { ...DEFAULT_PET_STATE.daily, ...(st.daily || {}) },
    totals: { ...DEFAULT_PET_STATE.totals, ...(st.totals || {}) },
    config: { ...DEFAULT_CFG, ...(st.config || {}) },
    reminders: Array.isArray(st.reminders) ? st.reminders : [],
    recent_events: Array.isArray(st.recent_events) ? st.recent_events : [],
  };
  _store.loaded = true;

  if (prevSeq < 0) {
    _store.lastProcessedCmdSeq = newSeq;
  } else if (isNewRemoteCmd) {
    _store.lastProcessedCmdSeq = newSeq;
    const cmd = _store.pet.last_cmd;
    if (cmd.source !== "ui" && _controller) {
      _controller.handleRemoteCommand(cmd);
    }
  } else {
    _store.lastProcessedCmdSeq = Math.max(prevSeq, newSeq);
  }

  if (_controller) _controller.onStateSynced();
  emitStore();
}

async function fetchBackendState(handleRemoteCmd = false) {
  try {
    const data = await callPluginApi("/state");
    if (data && data.state) applyBackendState(data.state, { handleRemoteCmd });
  } catch (err) {
    console.warn("[dafeiyu-pet] 读取状态失败:", err);
  }
}

async function patchBackendConfig(patch) {
  const data = await callPluginApi("/config", {
    method: "PATCH",
    body: JSON.stringify(patch),
  });
  if (data && data.state) applyBackendState(data.state);
  return data?.state;
}

async function postBackendAction(action, text = "", source = "ui") {
  try {
    const data = await callPluginApi("/action", {
      method: "POST",
      body: JSON.stringify({ action, text, source }),
    });
    if (data && data.state) applyBackendState(data.state);
    return data?.state;
  } catch (err) {
    console.warn("[dafeiyu-pet] 提交动作失败:", err);
    return null;
  }
}

async function addBackendReminder(payload) {
  const data = await callPluginApi("/reminders", {
    method: "POST",
    body: JSON.stringify(payload),
  });
  if (data && data.state) applyBackendState(data.state);
  return data?.reminder;
}

async function patchBackendReminder(rid, payload) {
  const data = await callPluginApi(`/reminders/${encodeURIComponent(rid)}`, {
    method: "PATCH",
    body: JSON.stringify(payload),
  });
  if (data && data.reminder) {
    _store.pet.reminders = (_store.pet.reminders || []).map((r) => (r.id === rid ? data.reminder : r));
    emitStore();
  }
  return data?.reminder;
}

async function deleteBackendReminder(rid) {
  const data = await callPluginApi(`/reminders/${encodeURIComponent(rid)}`, {
    method: "DELETE",
  });
  if (data && data.state) applyBackendState(data.state);
}

function openAssistantChat() {
  // Click native Swarmunity mascot speech box or topbar assistant button
  const speech = document.querySelector(".mascot-speech");
  if (speech) {
    speech.click();
    return;
  }
  const topBtn = document.querySelector(".topbar-flat-btn");
  if (topBtn) topBtn.click();
}

function shortTitle(title, maxLen = 14) {
  const s = String(title || "").trim();
  if (s.length <= maxLen) return s;
  return `${s.slice(0, maxLen)}…`;
}

function openWorkCardByTitle(title) {
  const target = String(title || "").trim();
  if (!target) return false;

  const tryFindAndClick = () => {
    const cards = Array.from(document.querySelectorAll(".work-card"));
    let hit = cards.find((c) => {
      const t = c.querySelector(".card-title")?.textContent?.trim() || "";
      return t === target;
    });
    if (!hit) {
      hit = cards.find((c) => {
        const t = c.querySelector(".card-title")?.textContent?.trim() || "";
        return t && (t.includes(target) || target.includes(t));
      });
    }
    if (hit) {
      try {
        hit.scrollIntoView({ behavior: "smooth", block: "center" });
      } catch {}
      hit.click();
      return true;
    }
    return false;
  };

  if (tryFindAndClick()) return true;

  // If filtered out, try clicking "全部" or "活跃" filter button then retry
  const filterBtns = Array.from(document.querySelectorAll("button"));
  const allBtn = filterBtns.find((b) => {
    const t = (b.textContent || "").trim();
    return t.startsWith("全部") || t === "活跃";
  });
  if (allBtn) {
    allBtn.click();
    window.setTimeout(() => tryFindAndClick(), 140);
    return true;
  }
  return false;
}

function parseQuotaSummary(raw) {
  if (!raw || typeof raw !== "object") return null;
  const s = raw.summary && typeof raw.summary === "object" ? raw.summary : raw;
  const pcts = [];
  const parts = [];

  if (s.gemini_5h_pct != null) {
    pcts.push(Number(s.gemini_5h_pct));
    parts.push(`Gemini ${Math.round(Number(s.gemini_5h_pct))}%`);
  }
  if (s.claude_5h_pct != null) {
    const c5 = Math.round(Number(s.claude_5h_pct));
    const cw = s.claude_weekly_pct != null ? Math.round(Number(s.claude_weekly_pct)) : null;
    pcts.push(c5);
    if (cw != null) pcts.push(cw);
    parts.push(cw != null ? `Claude ${c5}%/周${cw}%` : `Claude ${c5}%`);
  }
  if (s.kiro_available && s.kiro_credits_remaining != null) {
    const kPct = s.kiro_credits_remaining_pct != null ? Number(s.kiro_credits_remaining_pct) : null;
    if (kPct != null) pcts.push(kPct);
    parts.push(`Kiro ${Math.round(Number(s.kiro_credits_remaining))}Cr`);
  }
  if (!pcts.length && !parts.length) return null;
  const minPct = pcts.length ? Math.round(Math.min(...pcts)) : null;
  return {
    minPct,
    lowAlert: Boolean(s.low_alert || (minPct !== null && minPct < 20)),
    detail: parts.join(" · "),
    raw: s,
  };
}

async function fetchTokenReceiptQuota() {
  try {
    const url = _sdk && typeof _sdk.appUrl === "function"
      ? _sdk.appUrl("/api/plugin-api/token-receipt/quota")
      : "/api/plugin-api/token-receipt/quota";
    const res = await fetch(url, { cache: "no-store" });
    if (!res.ok) return null;
    const data = await res.json();
    const parsed = parseQuotaSummary(data);
    if (parsed) {
      _store.quota = parsed;
      if (_controller) _controller.onQuotaUpdated();
      emitStore();
    }
    return parsed;
  } catch {
    return null;
  }
}

async function fetchDailyRecap() {
  try {
    const data = await callPluginApi("/recap");
    if (data && data.recap) {
      _store.recap = data.recap;
      emitStore();
      return data.recap;
    }
  } catch {}
  return null;
}

async function fetchWeather(force = false) {
  try {
    const qs = force ? "?force=true" : "";
    const data = await callPluginApi(`/weather${qs}`);
    if (data && data.weather && data.weather.ok) {
      const prev = _store.weather;
      _store.weather = data.weather;
      if (_controller) _controller.onWeatherUpdated(data.weather, prev);
      emitStore();
      return data.weather;
    }
  } catch (err) {
    console.warn("[dafeiyu-pet] 天气查询失败:", err);
  }
  return null;
}

let _ttsAudio = null;
function cleanSpokenText(raw) {
  return String(raw || "")
    .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu, "")
    .replace(/https?:\/\/\S+/g, "")
    .replace(/[「」『』]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 72);
}

function speakWithSwarmunityVoice(text, fallbackToChime = true) {
  const clean = cleanSpokenText(text);
  if (!clean) return;
  try {
    if (_ttsAudio) {
      _ttsAudio.pause();
      _ttsAudio = null;
    }
    const ttsPath = `/api/voice/tts.mp3?text=${encodeURIComponent(clean)}`;
    const url = _sdk && typeof _sdk.appUrl === "function" ? _sdk.appUrl(ttsPath) : ttsPath;
    const audio = new Audio(url);
    audio.volume = 0.88;
    _ttsAudio = audio;
    audio.play().catch(() => {
      if (fallbackToChime && _sdk && typeof _sdk.playBellChime === "function") {
        try {
          _sdk.playBellChime();
        } catch {}
      }
    });
  } catch {
    if (fallbackToChime && _sdk && typeof _sdk.playBellChime === "function") {
      try {
        _sdk.playBellChime();
      } catch {}
    }
  }
}

function fmtMMSS(sec) {
  const s = Math.max(0, Math.floor(sec || 0));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${String(m).padStart(2, "0")}:${String(r).padStart(2, "0")}`;
}

function renderBowlSvg() {
  return `<svg class="dfy-prop-svg" viewBox="0 0 36 32" aria-hidden="true">
    <path class="dfy-steam" d="M13 7 Q12 4 14 2 M19 6 Q18 3 20 1 M24 8 Q23 5 25 3" fill="none" stroke="rgba(226,240,255,0.85)" stroke-width="1.5" stroke-linecap="round"/>
    <path d="M8 17 C9 11 27 11 28 17 Z" fill="#fffdf7" stroke="#dbeafe" stroke-width="1"/>
    <line x1="22" y1="13" x2="31" y2="7" stroke="#b47b44" stroke-width="1.8" stroke-linecap="round"/>
    <line x1="24" y1="15" x2="33" y2="10" stroke="#925e2e" stroke-width="1.8" stroke-linecap="round"/>
    <path d="M6 17 H30 C29 24.5 24.5 28 18 28 C11.5 28 7 24.5 6 17 Z" fill="#f8fafc" stroke="#3b82f6" stroke-width="1.4"/>
    <path d="M8.5 20.5 Q13 22.5 18 20.5 Q23 18.5 27.5 20.5" fill="none" stroke="#60a5fa" stroke-width="1.4" stroke-linecap="round"/>
    <rect x="13" y="27.5" width="10" height="2.4" rx="1.2" fill="#93c5fd"/>
  </svg>`;
}

function renderWaterCupSvg(ratio = 0.25) {
  const pct = Math.max(0.08, Math.min(0.92, Number(ratio) || 0.08));
  const maxH = 19;
  const h = Math.round(maxH * pct);
  const y = 27 - h;
  return `<svg class="dfy-prop-svg" viewBox="0 0 32 32" aria-hidden="true">
    <defs>
      <clipPath id="dfyCupClip">
        <path d="M8 7 H24 L22 27.5 C21.9 28.6 20.8 29 19.8 29 H12.2 C11.2 29 10.1 28.6 10 27.5 Z"/>
      </clipPath>
    </defs>
    <g clip-path="url(#dfyCupClip)">
      <rect x="6" y="${y}" width="20" height="${h + 4}" fill="rgba(56,189,248,0.68)"/>
      <ellipse cx="16" cy="${y}" rx="9" ry="2.2" fill="rgba(186,230,253,0.9)"/>
    </g>
    <path d="M8 7 H24 L22 27.5 C21.9 28.6 20.8 29 19.8 29 H12.2 C11.2 29 10.1 28.6 10 27.5 Z" fill="rgba(224,242,254,0.16)" stroke="#7dd3fc" stroke-width="1.5" stroke-linejoin="round"/>
    <ellipse cx="16" cy="7" rx="8" ry="2" fill="rgba(224,242,254,0.22)" stroke="#bae6fd" stroke-width="1.2"/>
    <line x1="11.5" y1="11" x2="12.3" y2="23" stroke="rgba(255,255,255,0.55)" stroke-width="1.3" stroke-linecap="round"/>
  </svg>`;
}

function renderBedCushionSvg() {
  return `<svg class="dfy-prop-svg" viewBox="0 0 38 30" aria-hidden="true">
    <ellipse cx="19" cy="24" rx="15" ry="4.5" fill="rgba(30,58,138,0.25)"/>
    <path d="M4 19 C4 11.5 10 9 19 9 C28 9 34 11.5 34 19 C34 24.5 28.5 26 19 26 C9.5 26 4 24.5 4 19 Z" fill="#dbeafe" stroke="#60a5fa" stroke-width="1.5"/>
    <path d="M8 18.5 C9 13.5 13 12 19 12 C25 12 29 13.5 30 18.5" fill="none" stroke="#93c5fd" stroke-width="1.4" stroke-linecap="round"/>
    <path d="M14 19.5 Q19 16 24 19.5" fill="none" stroke="#3b82f6" stroke-width="1.4" stroke-linecap="round"/>
    <circle cx="16" cy="18.2" r="1.1" fill="#2563eb"/>
    <circle cx="22" cy="18.2" r="1.1" fill="#2563eb"/>
  </svg>`;
}

let _lunarFmt = null;
function getChineseLunarMD(date = new Date()) {
  try {
    if (!_lunarFmt) {
      _lunarFmt = new Intl.DateTimeFormat("zh-CN-u-ca-chinese", { month: "numeric", day: "numeric" });
    }
    const parts = _lunarFmt.formatToParts(date);
    const mRaw = String(parts.find((p) => p.type === "month")?.value || "");
    const dRaw = String(parts.find((p) => p.type === "day")?.value || "");
    const isLeap = /bis|闰/i.test(mRaw);
    const month = parseInt(mRaw.replace(/[^\d]/g, ""), 10);
    const day = parseInt(dRaw.replace(/[^\d]/g, ""), 10);
    if (Number.isFinite(month) && Number.isFinite(day)) {
      return { month, day, isLeap };
    }
  } catch {}
  return null;
}

function detectCalendarFestival(birthdayMmdd = "", now = new Date()) {
  const m = now.getMonth() + 1;
  const d = now.getDate();
  const mmdd = `${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;

  if (birthdayMmdd && birthdayMmdd === mmdd) return "birthday";
  if (m === 12 && d >= 23 && d <= 27) return "christmas";
  if (m === 1 && d <= 2) return "spring_festival";

  const lunar = getChineseLunarMD(now);
  if (lunar && !lunar.isLeap) {
    if ((lunar.month === 12 && lunar.day >= 28) || (lunar.month === 1 && (lunar.day <= 8 || lunar.day === 15))) {
      return "spring_festival";
    }
    if (lunar.month === 8 && lunar.day >= 13 && lunar.day <= 16) {
      return "mid_autumn";
    }
  }

  if ((m === 3 && d >= 20) || (m === 4 && d <= 18)) return "sakura";
  if ((m === 10 && d >= 28) || (m === 11 && d === 1)) return "halloween";
  return "none";
}

function resolveActiveFestival(cfg = DEFAULT_CFG, now = new Date()) {
  const mode = String(cfg?.festival_theme || "auto").trim().toLowerCase();
  if (mode === "none") return "none";
  if (FESTIVAL_MAP[mode]) return mode;
  return detectCalendarFestival(cfg?.birthday_mmdd || "", now);
}

function renderFestivalHatSvg(themeId) {
  if (themeId === "christmas") {
    return `<svg class="dfy-santa-hat dfy-hat-christmas" viewBox="0 0 140 104" aria-hidden="true">
      <defs>
        <linearGradient id="dfyHatRed" x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stop-color="#f43f5e"/>
          <stop offset="48%" stop-color="#dc2626"/>
          <stop offset="100%" stop-color="#991b1b"/>
        </linearGradient>
        <linearGradient id="dfyHatFur" x1="0%" y1="0%" x2="0%" y2="100%">
          <stop offset="0%" stop-color="#ffffff"/>
          <stop offset="100%" stop-color="#e2e8f0"/>
        </linearGradient>
      </defs>
      <path d="M24 72 C28 34, 58 10, 88 16 C108 20, 118 38, 116 58 C111 54, 102 45, 92 47 C86 58, 96 66, 102 72 Z" fill="url(#dfyHatRed)" stroke="#7f1d1d" stroke-width="2" stroke-linejoin="round"/>
      <path d="M40 58 C45 35, 65 21, 86 24" fill="none" stroke="rgba(255,255,255,0.34)" stroke-width="5" stroke-linecap="round"/>
      <g class="dfy-pom">
        <circle cx="115" cy="60" r="11.5" fill="url(#dfyHatFur)" stroke="#cbd5e1" stroke-width="1.6"/>
        <circle cx="111.5" cy="56.5" r="3.2" fill="#ffffff" opacity="0.9"/>
      </g>
      <path d="M16 74 C16 64, 27 61, 35 64 C42 58, 56 58, 64 63 C72 58, 86 58, 94 64 C103 61, 113 66, 112 76 C111 85, 98 87, 88 85 C78 89, 50 89, 39 85 C27 87, 16 83, 16 74 Z" fill="url(#dfyHatFur)" stroke="#cbd5e1" stroke-width="1.8" stroke-linejoin="round"/>
      <circle cx="34" cy="74" r="3.4" fill="#fbbf24" stroke="#b45309" stroke-width="1"/>
    </svg>`;
  }

  if (themeId === "spring_festival") {
    return `<svg class="dfy-santa-hat dfy-hat-spring_festival" viewBox="0 0 140 104" aria-hidden="true">
      <defs>
        <linearGradient id="dfyCnyRed" x1="0%" y1="0%" x2="0%" y2="100%">
          <stop offset="0%" stop-color="#ef4444"/>
          <stop offset="55%" stop-color="#dc2626"/>
          <stop offset="100%" stop-color="#991b1b"/>
        </linearGradient>
        <linearGradient id="dfyCnyGold" x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stop-color="#fef08a"/>
          <stop offset="55%" stop-color="#f59e0b"/>
          <stop offset="100%" stop-color="#b45309"/>
        </linearGradient>
      </defs>
      <!-- 顶部喜庆红珠金顶 -->
      <circle cx="70" cy="24" r="7.5" fill="url(#dfyCnyGold)" stroke="#92400e" stroke-width="1.6"/>
      <circle cx="67.5" cy="21.5" r="2.2" fill="#fffbeb" opacity="0.85"/>
      <!-- 喜庆小财神瓜皮帽身 -->
      <path d="M26 70 C27 38, 45 27, 70 27 C95 27, 113 38, 114 70 Z" fill="url(#dfyCnyRed)" stroke="#7f1d1d" stroke-width="2" stroke-linejoin="round"/>
      <!-- 丝绸分瓣线条 -->
      <path d="M52 29 C48 44, 46 56, 46 69 M88 29 C92 44, 94 56, 94 69" fill="none" stroke="rgba(254,240,138,0.45)" stroke-width="1.8" stroke-linecap="round"/>
      <!-- 两侧摇曳金穗流苏 -->
      <g class="dfy-pom">
        <path d="M26 72 L18 89 M26 72 L24 91" stroke="#f59e0b" stroke-width="2.4" stroke-linecap="round"/>
        <circle cx="25" cy="73" r="3.8" fill="url(#dfyCnyGold)" stroke="#92400e" stroke-width="1.2"/>
        <path d="M114 72 L122 89 M114 72 L116 91" stroke="#f59e0b" stroke-width="2.4" stroke-linecap="round"/>
        <circle cx="115" cy="73" r="3.8" fill="url(#dfyCnyGold)" stroke="#92400e" stroke-width="1.2"/>
      </g>
      <!-- 金边祥云帽檐 -->
      <path d="M18 71 C18 63, 30 61, 46 62 L94 62 C110 61, 122 63, 122 71 C122 80, 108 83, 94 82 L46 82 C32 83, 18 80, 18 71 Z" fill="url(#dfyCnyGold)" stroke="#92400e" stroke-width="1.8" stroke-linejoin="round"/>
      <path d="M27 72 Q42 66 56 72 T84 72 T113 72" fill="none" stroke="#991b1b" stroke-width="1.8" stroke-linecap="round" opacity="0.65"/>
      <!-- 正中福字金牌 -->
      <circle cx="70" cy="54" r="13" fill="url(#dfyCnyGold)" stroke="#92400e" stroke-width="1.8"/>
      <circle cx="70" cy="54" r="10.2" fill="#dc2626"/>
      <text x="70" y="59" text-anchor="middle" font-size="13.5" font-weight="800" fill="#fef08a" font-family="PingFang SC, Microsoft YaHei, sans-serif">福</text>
    </svg>`;
  }

  if (themeId === "sakura") {
    return `<svg class="dfy-santa-hat dfy-hat-sakura" viewBox="0 0 140 104" aria-hidden="true">
      <defs>
        <radialGradient id="dfySakuraGrad" cx="50%" cy="40%" r="60%">
          <stop offset="0%" stop-color="#fff1f2"/>
          <stop offset="55%" stop-color="#fbcfe8"/>
          <stop offset="100%" stop-color="#f472b6"/>
        </radialGradient>
      </defs>
      <!-- 柔绿嫩叶 -->
      <path d="M74 68 C86 58, 106 58, 114 68 C102 76, 86 76, 74 68 Z" fill="#4ade80" stroke="#15803d" stroke-width="1.6"/>
      <path d="M62 66 C48 56, 32 58, 26 68 C38 75, 52 74, 62 66 Z" fill="#86efac" stroke="#15803d" stroke-width="1.5"/>
      <!-- 主樱花（五瓣缺口） -->
      <g transform="translate(76 54)">
        <path d="M0 -4 C-8 -22, -4 -28, 0 -22 C4 -28, 8 -22, 0 -4 Z" fill="url(#dfySakuraGrad)" stroke="#db2777" stroke-width="1.4"/>
        <path d="M0 -4 C-8 -22, -4 -28, 0 -22 C4 -28, 8 -22, 0 -4 Z" fill="url(#dfySakuraGrad)" stroke="#db2777" stroke-width="1.4" transform="rotate(72)"/>
        <path d="M0 -4 C-8 -22, -4 -28, 0 -22 C4 -28, 8 -22, 0 -4 Z" fill="url(#dfySakuraGrad)" stroke="#db2777" stroke-width="1.4" transform="rotate(144)"/>
        <path d="M0 -4 C-8 -22, -4 -28, 0 -22 C4 -28, 8 -22, 0 -4 Z" fill="url(#dfySakuraGrad)" stroke="#db2777" stroke-width="1.4" transform="rotate(216)"/>
        <path d="M0 -4 C-8 -22, -4 -28, 0 -22 C4 -28, 8 -22, 0 -4 Z" fill="url(#dfySakuraGrad)" stroke="#db2777" stroke-width="1.4" transform="rotate(288)"/>
        <circle cx="0" cy="0" r="5" fill="#fde047" stroke="#ca8a04" stroke-width="1.2"/>
      </g>
      <!-- 副小樱花 -->
      <g class="dfy-pom" transform="translate(48 64) scale(0.72)">
        <path d="M0 -4 C-8 -22, -4 -28, 0 -22 C4 -28, 8 -22, 0 -4 Z" fill="url(#dfySakuraGrad)" stroke="#db2777" stroke-width="1.6"/>
        <path d="M0 -4 C-8 -22, -4 -28, 0 -22 C4 -28, 8 -22, 0 -4 Z" fill="url(#dfySakuraGrad)" stroke="#db2777" stroke-width="1.6" transform="rotate(72)"/>
        <path d="M0 -4 C-8 -22, -4 -28, 0 -22 C4 -28, 8 -22, 0 -4 Z" fill="url(#dfySakuraGrad)" stroke="#db2777" stroke-width="1.6" transform="rotate(144)"/>
        <path d="M0 -4 C-8 -22, -4 -28, 0 -22 C4 -28, 8 -22, 0 -4 Z" fill="url(#dfySakuraGrad)" stroke="#db2777" stroke-width="1.6" transform="rotate(216)"/>
        <path d="M0 -4 C-8 -22, -4 -28, 0 -22 C4 -28, 8 -22, 0 -4 Z" fill="url(#dfySakuraGrad)" stroke="#db2777" stroke-width="1.6" transform="rotate(288)"/>
        <circle cx="0" cy="0" r="5" fill="#fde047" stroke="#ca8a04" stroke-width="1.3"/>
      </g>
      <!-- 小珍珠点缀 -->
      <circle cx="98" cy="70" r="3.4" fill="#fffbeb" stroke="#f59e0b" stroke-width="1"/>
    </svg>`;
  }

  if (themeId === "mid_autumn") {
    return `<svg class="dfy-santa-hat dfy-hat-mid_autumn" viewBox="0 0 140 104" aria-hidden="true">
      <defs>
        <linearGradient id="dfyBunnyEar" x1="0%" y1="0%" x2="0%" y2="100%">
          <stop offset="0%" stop-color="#ffffff"/>
          <stop offset="100%" stop-color="#f1f5f9"/>
        </linearGradient>
        <linearGradient id="dfyBunnyPink" x1="0%" y1="0%" x2="0%" y2="100%">
          <stop offset="0%" stop-color="#fecdd3"/>
          <stop offset="100%" stop-color="#fda4af"/>
        </linearGradient>
      </defs>
      <!-- 左兔耳 -->
      <path d="M46 72 C34 48, 28 18, 42 12 C56 8, 62 38, 60 70 Z" fill="url(#dfyBunnyEar)" stroke="#cbd5e1" stroke-width="2" stroke-linejoin="round"/>
      <path d="M48 64 C40 46, 37 25, 44 21 C52 18, 55 40, 54 63 Z" fill="url(#dfyBunnyPink)"/>
      <!-- 右兔耳（俏皮微弯） -->
      <g class="dfy-pom">
        <path d="M80 70 C80 42, 86 14, 102 14 C114 14, 118 32, 106 44 C100 50, 96 60, 94 72 Z" fill="url(#dfyBunnyEar)" stroke="#cbd5e1" stroke-width="2" stroke-linejoin="round"/>
        <path d="M85 63 C85 43, 91 23, 100 22 C108 22, 108 32, 101 40 C96 46, 92 54, 91 64 Z" fill="url(#dfyBunnyPink)"/>
      </g>
      <!-- 柔暖发箍底弧 -->
      <path d="M26 78 C44 66, 96 66, 114 78" fill="none" stroke="#f59e0b" stroke-width="6" stroke-linecap="round"/>
      <path d="M28 78 C45 67, 95 67, 112 78" fill="none" stroke="#fef08a" stroke-width="2.2" stroke-linecap="round"/>
      <!-- 眉心金色弯月徽章 -->
      <circle cx="70" cy="69" r="9.5" fill="#1e293b" stroke="#fbbf24" stroke-width="1.8"/>
      <path d="M72 63 A6 6 0 1 0 74 74 A4.6 4.6 0 1 1 72 63 Z" fill="#fde047"/>
      <circle cx="74" cy="67" r="1.3" fill="#fef08a"/>
    </svg>`;
  }

  if (themeId === "halloween") {
    return `<svg class="dfy-santa-hat dfy-hat-halloween" viewBox="0 0 140 104" aria-hidden="true">
      <defs>
        <linearGradient id="dfyWitchBody" x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stop-color="#6d28d9"/>
          <stop offset="55%" stop-color="#4c1d95"/>
          <stop offset="100%" stop-color="#1e1b4b"/>
        </linearGradient>
      </defs>
      <!-- 宽大翘边帽檐 -->
      <ellipse cx="70" cy="76" rx="56" ry="13" fill="url(#dfyWitchBody)" stroke="#1e1b4b" stroke-width="2"/>
      <!-- 尖顶微弯女巫帽身 -->
      <path d="M34 73 C40 42, 56 14, 82 10 C96 8, 108 18, 104 32 C98 24, 90 24, 86 32 C90 46, 98 60, 105 73 Z" fill="url(#dfyWitchBody)" stroke="#1e1b4b" stroke-width="2" stroke-linejoin="round"/>
      <!-- 丝绒紫高光 -->
      <path d="M48 56 C54 36, 66 20, 82 18" fill="none" stroke="rgba(196,181,253,0.34)" stroke-width="4" stroke-linecap="round"/>
      <!-- 暖橘缎带 + 金扣 -->
      <path d="M36 69 Q70 76 104 69 L101 60 Q70 67 39 60 Z" fill="#f97316" stroke="#9a3412" stroke-width="1.5"/>
      <rect x="61" y="61" width="18" height="13" rx="3" fill="none" stroke="#fbbf24" stroke-width="2.6"/>
      <!-- 帽尖悬垂小星星 -->
      <g class="dfy-pom">
        <line x1="104" y1="30" x2="106" y2="43" stroke="#fbbf24" stroke-width="1.4"/>
        <path d="M106 40 L108.4 45 L114 45.6 L109.8 49.2 L111 54.6 L106 51.8 L101 54.6 L102.2 49.2 L98 45.6 L103.6 45 Z" fill="#fde047" stroke="#b45309" stroke-width="1.1"/>
      </g>
    </svg>`;
  }

  if (themeId === "birthday") {
    return `<svg class="dfy-santa-hat dfy-hat-birthday" viewBox="0 0 140 104" aria-hidden="true">
      <defs>
        <linearGradient id="dfyBdayCone" x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stop-color="#fb7185"/>
          <stop offset="50%" stop-color="#f472b6"/>
          <stop offset="100%" stop-color="#a855f7"/>
        </linearGradient>
        <linearGradient id="dfyBdayGold" x1="0%" y1="0%" x2="0%" y2="100%">
          <stop offset="0%" stop-color="#fef08a"/>
          <stop offset="100%" stop-color="#f59e0b"/>
        </linearGradient>
      </defs>
      <!-- 生日派对小尖帽 -->
      <path d="M36 76 L68 18 L104 76 Z" fill="url(#dfyBdayCone)" stroke="#9d174d" stroke-width="2" stroke-linejoin="round"/>
      <!-- 斜条纹与波点 -->
      <path d="M48 56 L84 44 M41 68 L95 58" stroke="#fef08a" stroke-width="4.5" stroke-linecap="round" opacity="0.82"/>
      <circle cx="67" cy="36" r="3.4" fill="#38bdf8"/>
      <circle cx="58" cy="65" r="3.2" fill="#4ade80"/>
      <circle cx="82" cy="67" r="3.2" fill="#fde047"/>
      <!-- 顶上金色闪星毛球 -->
      <g class="dfy-pom">
        <circle cx="68" cy="17" r="9.5" fill="url(#dfyBdayGold)" stroke="#b45309" stroke-width="1.6"/>
        <circle cx="65" cy="14" r="2.8" fill="#ffffff" opacity="0.88"/>
      </g>
      <!-- 底座迷你金色小皇冠边 -->
      <path d="M30 78 L36 67 L47 74 L58 65 L70 73 L82 65 L93 74 L104 67 L110 78 C96 84, 44 84, 30 78 Z" fill="url(#dfyBdayGold)" stroke="#b45309" stroke-width="1.6" stroke-linejoin="round"/>
    </svg>`;
  }

  return "";
}

function getDayPeriodClass() {
  const h = new Date().getHours();
  if (h >= 6 && h < 10) return "dfy-time-morning";
  if (h >= 10 && h < 17) return "dfy-time-day";
  if (h >= 17 && h < 21) return "dfy-time-evening";
  return "dfy-time-night";
}

function effectiveSkin() {
  const wanted = _store.pet?.config?.skin || "dsh-pet";
  if (wanted === "dsh-pet" && !SUPPORTS_ALPHA_WEBM) {
    return "whale-girl";
  }
  return wanted === "whale-girl" ? "whale-girl" : "dsh-pet";
}

// =========================================================================
// Living Pet Controller (DOM Stage + Dual-Skin Renderer + Autonomous Brain)
// =========================================================================
function createPetController() {
  let nestStageEl = null;
  let nestHostEl = null;
  let wxBackdropEl = null;
  let lastWxBackdropCls = "";
  let worldLayerEl = null;
  let snowCanvasEl = null;
  let snowCtx = null;
  let snowFlakes = [];
  let rainDrops = [];
  let rainSplashes = [];
  let windGusts = [];
  let windLeaves = [];
  let fogBanks = [];
  let fogSpriteCanvas = null;
  let fogSpriteLight = null;
  let stormFlashAlpha = 0;
  let nextStormFlashAt = 0;
  let snowW = 0;
  let snowH = 0;
  let snowWindTarget = 0;
  let snowWindCur = 0;
  let weatherPollTimer = 0;
  const weatherAlertCooldown = new Map();
  let perchGuideEl = null;
  let nestAwayEl = null;
  let actorEl = null;
  let scalerEl = null;
  let mediaEl = null;
  let hatSlotEl = null;
  let santaHatEl = null;
  let lastHatTheme = "";
  let videoA = null;
  let videoB = null;
  let activeVideoSlot = "A";
  let spriteEl = null;
  let fxLayerEl = null;
  let bubbleEl = null;
  let vitalsEl = null;
  let miniCornerEl = null;
  let pomoPillEl = null;
  let weatherCardEl = null;
  let sleepBtnEl = null;
  let roamBtnEl = null;
  let fxToggleBtnEl = null;
  let propFoodEl = null;
  let propWaterEl = null;
  let propBedEl = null;

  let wxCollapsed = (() => {
    try {
      return localStorage.getItem("dfy_wx_collapsed") === "1";
    } catch {
      return false;
    }
  })();
  let wxExpanded = false;
  let wxRefreshing = false;
  let lastWxCardKey = "";

  // Zero-RAM-bloat clip URL resolver: relies on fast local HTTP browser cache instead of hoarding JS Blobs
  function resolveClipSrc(file) {
    return assetUrl(`assets/dsh-pet/${file}`);
  }

  function unloadVideoEl(v) {
    if (!v) return;
    try {
      v.pause();
      v.removeAttribute("src");
      v.load();
    } catch {}
  }

  function preloadHotClips() {}

  function syncDayAmbience() {
    if (!nestHostEl) return;
    const cls = getDayPeriodClass();
    for (const c of ["dfy-time-morning", "dfy-time-day", "dfy-time-evening", "dfy-time-night"]) {
      nestHostEl.classList.toggle(c, c === cls);
    }
  }

  const HAT_HIDE_ACTIONS = new Set(["sleep_start", "sleep_loop", "dizzy", "christmas_tree"]);

  let lastFxDrawTs = 0;

  const WX_PREVIEW_META = {
    rain: { label: "下雨预览", icon: "🌧️", category: "rain", windKmh: 18, windy: false },
    wind: { label: "大风预览", icon: "💨", category: "wind", windKmh: 36, windy: true },
    storm: { label: "雷暴预览", icon: "⛈️", category: "storm", windKmh: 34, windy: true },
    fog: { label: "大雾预览", icon: "🌫️", category: "fog", windKmh: 6, windy: false },
    snow: { label: "下雪预览", icon: "❄️", category: "snow", windKmh: 16, windy: false },
    clear: { label: "晴天预览", icon: "☀️", category: "clear", windKmh: 8, windy: false },
    cloudy: { label: "阴天预览", icon: "☁️", category: "cloudy", windKmh: 10, windy: false },
  };

  function resolveEffectiveWeather() {
    const cfg = _store.pet.config || DEFAULT_CFG;
    const hidden = Boolean(_store.undercover && cfg.hide_in_undercover !== false);
    if (hidden) return { active: false, category: "none", windy: false, windKmh: 0, isDay: true, isPreview: false };

    const pv = String(_store.weatherPreview || "").trim();
    const hNow = new Date().getHours();
    const defaultDay = hNow >= 6 && hNow < 19;
    if (pv && WX_PREVIEW_META[pv]) {
      const m = WX_PREVIEW_META[pv];
      return {
        active: true,
        category: m.category,
        windy: m.windy,
        windKmh: m.windKmh,
        isDay: defaultDay,
        isPreview: true,
        label: m.label,
        icon: m.icon,
      };
    }

    if (cfg.weather_enabled === false || cfg.weather_fx_sync === false) {
      return { active: false, category: "none", windy: false, windKmh: 0, isDay: defaultDay, isPreview: false };
    }
    const wx = _store.weather;
    if (!wx || !wx.ok) {
      return { active: false, category: "none", windy: false, windKmh: 0, isDay: defaultDay, isPreview: false };
    }
    const windKmh = Number(wx.wind_kmh || 0);
    const windy = Boolean(wx.is_windy || windKmh >= 22);
    const baseCat = String(wx.category || "cloudy");
    const isDay = wx.is_day !== undefined ? Boolean(wx.is_day) : defaultDay;
    return {
      active: true,
      category: baseCat,
      windy,
      windKmh,
      isDay,
      isPreview: false,
      label: wx.label || "",
      icon: wx.icon || "",
    };
  }

  function syncWeatherBackdrop() {
    const ew = resolveEffectiveWeather();
    let scene = "none";
    if (ew.active) {
      if (ew.category === "storm") scene = "storm";
      else if (ew.category === "rain") scene = "rain";
      else if (ew.category === "snow") scene = "snow";
      else if (ew.category === "fog") scene = "fog";
      else if (ew.category === "wind" || ew.windy) scene = "wind";
      else if (ew.category === "clear") scene = ew.isDay ? "clear-day" : "clear-night";
      else scene = "cloudy";
    }

    if (wxBackdropEl) {
      const nextCls = scene === "none" ? "dfy-wx-backdrop" : `dfy-wx-backdrop is-visible is-wx-${scene}`;
      if (nextCls !== lastWxBackdropCls) {
        lastWxBackdropCls = nextCls;
        wxBackdropEl.className = nextCls;
      }
    }
    document.documentElement.classList.toggle("dfy-wx-bg-active", scene !== "none");
    if (nestHostEl) {
      for (const c of ["dfy-wx-rain", "dfy-wx-storm", "dfy-wx-wind", "dfy-wx-fog", "dfy-wx-snow", "dfy-wx-clear", "dfy-wx-cloudy"]) {
        nestHostEl.classList.toggle(c, c === `dfy-wx-${scene.split("-")[0]}`);
      }
    }
    if (actorEl) {
      actorEl.classList.toggle("is-windy", Boolean(ew.active && (ew.windy || ew.category === "storm")));
    }
  }

  function setWeatherPreview(mode = "") {
    const clean = String(mode || "").trim().toLowerCase();
    _store.weatherPreview = WX_PREVIEW_META[clean] ? clean : "";
    markUserActive();
    syncWeatherBackdrop();
    updateWeatherCardDom();
    emitStore();
    if (_store.weatherPreview) {
      const m = WX_PREVIEW_META[_store.weatherPreview];
      if (clean === "rain" || clean === "storm") setAction("look_around", { lockMs: 3200 });
      else if (clean === "wind") setAction("shy", { lockMs: 3000 });
      else if (clean === "snow") setAction("happy_jump", { lockMs: 3000 });
      else setAction("wave", { lockMs: 2800 });
      spawnParticle(m.icon);
      _toastFn?.(`${m.icon} 已开启「${m.label}」页面背景与特效`);
    } else {
      _toastFn?.("🔄 已恢复为真实天气背景");
    }
    ensureRafRunning();
  }

  function initSnowField(forceReset = false) {
    if (!snowCanvasEl) return;
    // Use 1x backing resolution to cut Retina GPU canvas memory by 75% (~33MB -> ~8MB)
    const w = window.innerWidth || 1280;
    const h = window.innerHeight || 800;
    if (forceReset || w !== snowW || h !== snowH) {
      snowW = w;
      snowH = h;
      snowCanvasEl.width = w;
      snowCanvasEl.height = h;
      snowCtx = snowCanvasEl.getContext("2d");
      if (snowCtx) snowCtx.setTransform(1, 0, 0, 1, 0, 0);
    }
    if (forceReset || !snowFlakes.length) {
      const count = Math.max(32, Math.min(54, Math.round(w / 32)));
      snowFlakes = [];
      for (let i = 0; i < count; i++) {
        const depth = Math.random(); // 0 = far, 1 = near
        snowFlakes.push({
          x: Math.random() * w,
          y: Math.random() * h,
          r: 1.6 + depth * 3.2,
          vy: 22 + depth * 42,
          vxBase: -6 + Math.random() * 14,
          swayAmp: 10 + depth * 16,
          swaySpd: 0.6 + Math.random() * 0.9,
          phase: Math.random() * Math.PI * 2,
          alpha: 0.36 + depth * 0.56,
          crystal: depth > 0.72 && i % 3 === 0,
          variant: i % 5,
          rot: Math.random() * Math.PI,
          rotSpd: (Math.random() - 0.5) * 1.1,
        });
      }
      rainDrops = [];
      const rainCnt = Math.max(46, Math.min(82, Math.round(w / 20)));
      for (let i = 0; i < rainCnt; i++) {
        const d = Math.random();
        rainDrops.push({
          x: Math.random() * w,
          y: Math.random() * h,
          len: 12 + d * 18,
          vy: 420 + d * 300,
          vx: -48 - d * 36,
          alpha: 0.16 + d * 0.3,
        });
      }
      rainSplashes = [];
      windGusts = [];
      for (let i = 0; i < 11; i++) {
        windGusts.push({
          x: Math.random() * w,
          y: 60 + Math.random() * Math.max(200, h - 120),
          len: 95 + Math.random() * 155,
          curve: (Math.random() - 0.5) * 34,
          speed: 360 + Math.random() * 320,
          alpha: 0.14 + Math.random() * 0.2,
          width: 1.1 + Math.random() * 1.2,
        });
      }
      windLeaves = [];
      for (let i = 0; i < 16; i++) {
        windLeaves.push({
          x: Math.random() * w,
          y: Math.random() * h,
          vx: 190 + Math.random() * 190,
          vy: 35 + Math.random() * 65,
          size: 4.5 + Math.random() * 4.5,
          rot: Math.random() * Math.PI * 2,
          rotSpd: 2.2 + Math.random() * 3.8,
          phase: Math.random() * Math.PI * 2,
          colorIdx: i % 3,
        });
      }
      fogBanks = [];
      for (let i = 0; i < 6; i++) {
        fogBanks.push({
          x: Math.random() * w,
          y: 90 + (i / 6) * Math.max(220, h - 140),
          rx: 220 + Math.random() * 200,
          ry: 70 + Math.random() * 65,
          vx: 12 + Math.random() * 18,
          alpha: 0.12 + Math.random() * 0.12,
        });
      }
    }
  }

  function releaseFogSprite() {
    if (fogSpriteCanvas) {
      fogSpriteCanvas.width = 0;
      fogSpriteCanvas.height = 0;
      fogSpriteCanvas = null;
      fogSpriteLight = null;
    }
  }

  function ensureFogSprite(isLight) {
    if (fogSpriteCanvas && fogSpriteLight === isLight) return fogSpriteCanvas;
    releaseFogSprite();
    const size = 128;
    const c = document.createElement("canvas");
    c.width = size;
    c.height = size;
    const ctx = c.getContext("2d");
    if (ctx) {
      const rgb = isLight ? "148, 163, 184" : "203, 213, 225";
      const rings = 14;
      for (let i = rings; i >= 1; i--) {
        const t = i / rings;
        const rad = t * (size * 0.5);
        const stepAlpha = 0.095 * (1 - t * 0.65);
        ctx.fillStyle = `rgba(${rgb}, ${stepAlpha.toFixed(3)})`;
        ctx.beginPath();
        ctx.arc(size * 0.5, size * 0.5, rad, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    fogSpriteCanvas = c;
    fogSpriteLight = isLight;
    return c;
  }

  function resolveActiveFxMode() {
    const cfg = _store.pet.config || DEFAULT_CFG;
    const hidden = Boolean(_store.undercover && cfg.hide_in_undercover !== false);
    const activeFest = resolveActiveFestival(cfg);
    const ew = resolveEffectiveWeather();
    const fxEnabled = cfg.fullscreen_fx_enabled !== false || Boolean(_store.weatherPreview);
    if (hidden || !fxEnabled) return { fxMode: "none", ew };
    let fxMode = "none";
    if (ew.active && (ew.category === "storm" || ew.category === "rain")) {
      fxMode = ew.category;
    } else if (ew.active && ew.category === "snow") {
      fxMode = "wx_snow";
    } else if (ew.active && (ew.category === "wind" || ew.windy)) {
      fxMode = "wind";
    } else if (ew.active && ew.category === "fog") {
      fxMode = "fog";
    } else if (activeFest !== "none") {
      fxMode = activeFest;
    } else if (ew.active && ew.category === "clear") {
      fxMode = ew.isDay ? "clear_day" : "clear_night";
    }
    return { fxMode, ew };
  }

  function stepFullPageSnow(dtSec, nowSec, nowMs) {
    if (!snowCanvasEl) return;
    const { fxMode, ew } = resolveActiveFxMode();

    if (fxMode === "none") {
      // Collapse backing store to 0x0 to free 100% of GPU canvas VRAM when idle
      releaseFogSprite();
      if (snowW !== 0 || snowH !== 0 || snowCanvasEl.style.display !== "none") {
        snowCanvasEl.width = 0;
        snowCanvasEl.height = 0;
        snowW = 0;
        snowH = 0;
        snowCanvasEl.style.display = "none";
      }
      return;
    }
    if (fxMode !== "fog" && fogSpriteCanvas) {
      releaseFogSprite();
    }
    if (nowMs - lastFxDrawTs < 32) return;
    const stepDt = lastFxDrawTs > 0 ? Math.min(0.08, (nowMs - lastFxDrawTs) / 1000) : dtSec;
    lastFxDrawTs = nowMs;
    dtSec = stepDt;
    if (snowCanvasEl.style.display === "none") {
      snowCanvasEl.style.display = "block";
    }
    if (window.innerWidth !== snowW || window.innerHeight !== snowH || !snowCtx) {
      initSnowField(false);
    }
    if (!snowCtx) return;
    const isLight = document.documentElement.getAttribute("data-theme") === "light";
    snowWindCur += (snowWindTarget - snowWindCur) * Math.min(1, dtSec * 1.8);
    snowWindTarget *= Math.pow(0.85, dtSec);
    const realWindBias = ew.active ? Math.min(160, Math.max(0, (ew.windKmh || 0) * 2.4)) : 0;

    snowCtx.clearRect(0, 0, snowW, snowH);

    // 1) Rain & Thunderstorm (wind-slanted rain + bottom splashes + gentle storm lightning + gust overlay when windy)
    if (fxMode === "rain" || fxMode === "storm") {
      const isStorm = fxMode === "storm";
      if (isStorm) {
        if (!nextStormFlashAt) nextStormFlashAt = nowMs + 3200;
        if (nowMs >= nextStormFlashAt) {
          stormFlashAlpha = isLight ? 0.2 : 0.24;
          nextStormFlashAt = nowMs + 4800 + Math.random() * 5200;
        }
        if (stormFlashAlpha > 0.005) {
          snowCtx.fillStyle = isLight
            ? `rgba(219, 234, 254, ${stormFlashAlpha.toFixed(3)})`
            : `rgba(186, 230, 253, ${stormFlashAlpha.toFixed(3)})`;
          snowCtx.fillRect(0, 0, snowW, snowH);
          stormFlashAlpha *= Math.pow(0.04, dtSec);
        }
      }

      const windPush = (isStorm ? -135 : -35) - realWindBias * 0.9;
      snowCtx.lineCap = "round";
      snowCtx.lineWidth = isStorm ? 1.45 : 1.2;
      for (const r of rainDrops) {
        const vx = r.vx + windPush + snowWindCur * 0.6;
        const vy = r.vy * (isStorm ? 1.22 : 1.0);
        r.y += vy * dtSec;
        r.x += vx * dtSec;
        if (r.y > snowH - 4) {
          if (rainSplashes.length < 18 && Math.random() < 0.35) {
            rainSplashes.push({ x: r.x, y: snowH - 6 - Math.random() * 8, r: 1.5, maxR: 8 + Math.random() * 6, alpha: 0.48 });
          }
          r.y = -20 - Math.random() * 40;
          r.x = Math.random() * (snowW + 220);
        }
        if (r.x < -60) r.x = snowW + 40;
        else if (r.x > snowW + 180) r.x = -20;
        snowCtx.strokeStyle = isLight
          ? `rgba(37, 99, 235, ${(r.alpha * (isStorm ? 1.1 : 0.9)).toFixed(2)})`
          : `rgba(147, 197, 253, ${(r.alpha * (isStorm ? 1.2 : 1.0)).toFixed(2)})`;
        snowCtx.beginPath();
        snowCtx.moveTo(r.x, r.y);
        snowCtx.lineTo(r.x + vx * 0.036, r.y + r.len * (isStorm ? 1.2 : 1.0));
        snowCtx.stroke();
      }

      // Subtle raindrop splash rings near viewport bottom
      for (let i = rainSplashes.length - 1; i >= 0; i--) {
        const sp = rainSplashes[i];
        sp.r += 26 * dtSec;
        sp.alpha -= 1.35 * dtSec;
        if (sp.alpha <= 0.02 || sp.r >= sp.maxR) {
          rainSplashes.splice(i, 1);
          continue;
        }
        snowCtx.strokeStyle = isLight
          ? `rgba(59, 130, 246, ${sp.alpha.toFixed(2)})`
          : `rgba(186, 230, 253, ${sp.alpha.toFixed(2)})`;
        snowCtx.lineWidth = 1;
        snowCtx.beginPath();
        snowCtx.ellipse(sp.x, sp.y, sp.r, sp.r * 0.35, 0, 0, Math.PI * 2);
        snowCtx.stroke();
      }
      return;
    }

    // 2) Strong Wind (sweeping curved airflow ribbons + tumbling drifting leaves, zero per-frame allocations)
    if (fxMode === "wind") {
      const baseRgb = isLight ? "71, 128, 168" : "186, 230, 253";
      snowCtx.lineCap = "round";
      for (const g of windGusts) {
        g.x += (g.speed + realWindBias * 1.4) * dtSec;
        if (g.x - g.len > snowW + 40) {
          g.x = -g.len - Math.random() * 140;
          g.y = 56 + Math.random() * Math.max(200, snowH - 110);
        }
        const peakAlpha = g.alpha * (isLight ? 1.05 : 1.15);
        // Soft full-length outer ribbon
        snowCtx.strokeStyle = `rgba(${baseRgb}, ${(peakAlpha * 0.48).toFixed(2)})`;
        snowCtx.lineWidth = g.width;
        snowCtx.beginPath();
        snowCtx.moveTo(g.x - g.len, g.y);
        snowCtx.quadraticCurveTo(g.x - g.len * 0.45, g.y + g.curve, g.x, g.y + g.curve * 0.2);
        snowCtx.stroke();
        // Crisp inner core segment for natural tapered feel
        snowCtx.strokeStyle = `rgba(${baseRgb}, ${peakAlpha.toFixed(2)})`;
        snowCtx.lineWidth = g.width * 1.15;
        snowCtx.beginPath();
        snowCtx.moveTo(g.x - g.len * 0.72, g.y + g.curve * 0.32);
        snowCtx.quadraticCurveTo(g.x - g.len * 0.45, g.y + g.curve * 0.85, g.x - g.len * 0.18, g.y + g.curve * 0.45);
        snowCtx.stroke();
      }
      const leafCols = isLight
        ? ["rgba(34,197,94,0.62)", "rgba(217,119,6,0.58)", "rgba(16,185,129,0.56)"]
        : ["rgba(110,231,183,0.56)", "rgba(251,191,36,0.52)", "rgba(125,211,252,0.5)"];
      for (const lf of windLeaves) {
        lf.x += (lf.vx + realWindBias * 0.9) * dtSec;
        lf.y += (lf.vy + Math.sin(nowSec * 3.2 + lf.phase) * 48) * dtSec;
        lf.rot += lf.rotSpd * dtSec;
        if (lf.x > snowW + 30 || lf.y > snowH + 30) {
          lf.x = -24 - Math.random() * 90;
          lf.y = Math.random() * snowH * 0.85;
        }
        snowCtx.save();
        snowCtx.translate(lf.x, lf.y);
        snowCtx.rotate(lf.rot);
        snowCtx.fillStyle = leafCols[lf.colorIdx];
        snowCtx.beginPath();
        snowCtx.ellipse(0, 0, lf.size, lf.size * 0.44, 0, 0, Math.PI * 2);
        snowCtx.fill();
        snowCtx.restore();
      }
      return;
    }

    // 3) Fog / Mist (reusable pre-rendered soft mist sprite, zero per-frame gradient allocations)
    if (fxMode === "fog") {
      const fogSprite = ensureFogSprite(isLight);
      for (const b of fogBanks) {
        b.x += b.vx * dtSec;
        if (b.x - b.rx > snowW + 40) b.x = -b.rx - 20;
        snowCtx.globalAlpha = Math.min(1, b.alpha * (isLight ? 1.15 : 0.9));
        snowCtx.drawImage(fogSprite, b.x - b.rx, b.y - b.ry, b.rx * 2, b.ry * 2);
      }
      snowCtx.globalAlpha = 1;
      return;
    }

    // 4) Clear Day (gentle floating sun-motes) / Clear Night (soft twinkling stars)
    if (fxMode === "clear_day" || fxMode === "clear_night") {
      const isNight = fxMode === "clear_night";
      for (let i = 0; i < Math.min(28, snowFlakes.length); i++) {
        const f = snowFlakes[i];
        if (!isNight) {
          f.y -= f.vy * 0.16 * dtSec;
          f.x += Math.sin(nowSec * 0.7 + f.phase) * 8 * dtSec;
          if (f.y < -12) {
            f.y = snowH + 10;
            f.x = Math.random() * snowW;
          }
        }
        const tw = 0.45 + 0.55 * Math.sin(nowSec * (isNight ? 2.1 : 1.3) + f.phase);
        const rad = isNight ? f.r * 0.65 : f.r * 1.15;
        snowCtx.fillStyle = isNight
          ? isLight
            ? `rgba(99, 102, 241, ${(0.28 * tw).toFixed(2)})`
            : `rgba(224, 242, 254, ${(0.72 * tw).toFixed(2)})`
          : isLight
            ? `rgba(245, 158, 11, ${(0.24 * tw).toFixed(2)})`
            : `rgba(253, 224, 71, ${(0.34 * tw).toFixed(2)})`;
        snowCtx.beginPath();
        snowCtx.arc(f.x, f.y, rad, 0, Math.PI * 2);
        snowCtx.fill();
      }
      return;
    }

    const CONFETTI_COLORS = ["#f43f5e", "#f59e0b", "#38bdf8", "#34d399", "#a855f7"];
    const SAKURA_COLORS = isLight
      ? ["rgba(244,114,182,", "rgba(249,168,212,", "rgba(251,113,133,"]
      : ["rgba(251,207,232,", "rgba(249,168,212,", "rgba(253,164,175,"];

    for (const f of snowFlakes) {
      const speedMul = fxMode === "sakura" ? 0.78 : fxMode === "birthday" ? 1.12 : fxMode === "mid_autumn" ? 0.72 : 1.0;
      const wxSnowDrift = fxMode === "wx_snow" ? realWindBias * 0.55 : 0;
      f.y += f.vy * speedMul * dtSec;
      f.x += (f.vxBase + wxSnowDrift + snowWindCur + Math.sin(nowSec * f.swaySpd + f.phase) * f.swayAmp) * dtSec;
      f.rot += f.rotSpd * dtSec;

      if (f.y > snowH + 16) {
        f.y = -14;
        f.x = Math.random() * snowW;
      }
      if (f.x > snowW + 18) f.x = -14;
      else if (f.x < -18) f.x = snowW + 14;

      if (fxMode === "sakura") {
        // Gentle notched sakura petal
        snowCtx.save();
        snowCtx.translate(f.x, f.y);
        snowCtx.rotate(f.rot);
        const s = 0.8 + f.r * 0.28;
        const col = SAKURA_COLORS[f.variant % SAKURA_COLORS.length];
        snowCtx.fillStyle = `${col}${(f.alpha * 0.85).toFixed(2)})`;
        snowCtx.beginPath();
        snowCtx.moveTo(0, -4.5 * s);
        snowCtx.bezierCurveTo(3.6 * s, -4.5 * s, 4.4 * s, 1.5 * s, 0, 5 * s);
        snowCtx.bezierCurveTo(-4.4 * s, 1.5 * s, -3.6 * s, -4.5 * s, 0, -4.5 * s);
        snowCtx.fill();
        snowCtx.restore();
      } else if (fxMode === "spring_festival") {
        // Mini floating crimson red-packets & twinkling gold stars
        snowCtx.save();
        snowCtx.translate(f.x, f.y);
        snowCtx.rotate(Math.sin(nowSec * 1.4 + f.phase) * 0.25);
        if (f.variant === 0 && f.r > 2.8) {
          const rw = f.r * 2.2;
          const rh = f.r * 2.9;
          snowCtx.fillStyle = `rgba(220, 38, 38, ${(f.alpha * 0.88).toFixed(2)})`;
          snowCtx.fillRect(-rw / 2, -rh / 2, rw, rh);
          snowCtx.fillStyle = `rgba(251, 191, 36, ${(f.alpha * 0.95).toFixed(2)})`;
          snowCtx.fillRect(-rw / 2, -rh * 0.14, rw, 1.4);
          snowCtx.beginPath();
          snowCtx.arc(0, -rh * 0.08, Math.max(1.4, rw * 0.17), 0, Math.PI * 2);
          snowCtx.fill();
        } else {
          const rad = f.r * 1.25;
          snowCtx.fillStyle = isLight
            ? `rgba(217, 119, 6, ${(f.alpha * 0.72).toFixed(2)})`
            : `rgba(253, 224, 71, ${(f.alpha * 0.85).toFixed(2)})`;
          snowCtx.beginPath();
          snowCtx.moveTo(0, -rad);
          snowCtx.quadraticCurveTo(0, 0, rad, 0);
          snowCtx.quadraticCurveTo(0, 0, 0, rad);
          snowCtx.quadraticCurveTo(0, 0, -rad, 0);
          snowCtx.quadraticCurveTo(0, 0, 0, -rad);
          snowCtx.fill();
        }
        snowCtx.restore();
      } else if (fxMode === "mid_autumn") {
        // Warm tiny 4-petal golden osmanthus blossoms & moonlit dust
        snowCtx.save();
        snowCtx.translate(f.x, f.y);
        snowCtx.rotate(f.rot);
        if (f.variant < 3) {
          const p = f.r * 0.88;
          snowCtx.fillStyle = isLight
            ? `rgba(217, 119, 6, ${(f.alpha * 0.68).toFixed(2)})`
            : `rgba(253, 224, 71, ${(f.alpha * 0.84).toFixed(2)})`;
          for (let k = 0; k < 4; k++) {
            snowCtx.rotate(Math.PI / 2);
            snowCtx.beginPath();
            snowCtx.ellipse(0, -p, p * 0.55, p * 0.95, 0, 0, Math.PI * 2);
            snowCtx.fill();
          }
        } else {
          snowCtx.fillStyle = isLight
            ? `rgba(245, 158, 11, ${(f.alpha * 0.45).toFixed(2)})`
            : `rgba(254, 240, 138, ${(f.alpha * 0.68).toFixed(2)})`;
          snowCtx.beginPath();
          snowCtx.arc(0, 0, f.r * 0.95, 0, Math.PI * 2);
          snowCtx.fill();
        }
        snowCtx.restore();
      } else if (fxMode === "halloween") {
        // Twinkling violet/amber stars & tiny crescent moons
        snowCtx.save();
        snowCtx.translate(f.x, f.y);
        snowCtx.rotate(f.rot * 0.6);
        if (f.variant === 0 && f.r > 2.6) {
          const cr = f.r * 1.4;
          snowCtx.fillStyle = isLight
            ? `rgba(124, 58, 237, ${(f.alpha * 0.7).toFixed(2)})`
            : `rgba(251, 191, 36, ${(f.alpha * 0.85).toFixed(2)})`;
          snowCtx.beginPath();
          snowCtx.arc(0, 0, cr, 0.3, Math.PI * 1.85);
          snowCtx.arc(cr * 0.45, -cr * 0.15, cr * 0.78, Math.PI * 1.75, 0.35, true);
          snowCtx.fill();
        } else {
          const sr = f.r * 1.15;
          snowCtx.fillStyle =
            f.variant % 2 === 0
              ? isLight
                ? `rgba(234, 88, 12, ${(f.alpha * 0.68).toFixed(2)})`
                : `rgba(251, 146, 60, ${(f.alpha * 0.82).toFixed(2)})`
              : isLight
                ? `rgba(124, 58, 237, ${(f.alpha * 0.58).toFixed(2)})`
                : `rgba(196, 181, 253, ${(f.alpha * 0.8).toFixed(2)})`;
          snowCtx.beginPath();
          snowCtx.moveTo(0, -sr);
          snowCtx.quadraticCurveTo(0, 0, sr, 0);
          snowCtx.quadraticCurveTo(0, 0, 0, sr);
          snowCtx.quadraticCurveTo(0, 0, -sr, 0);
          snowCtx.quadraticCurveTo(0, 0, 0, -sr);
          snowCtx.fill();
        }
        snowCtx.restore();
      } else if (fxMode === "birthday") {
        // Playful tumbling celebratory confetti ribbons
        snowCtx.save();
        snowCtx.translate(f.x, f.y);
        snowCtx.rotate(f.rot * 1.4);
        const flip = Math.cos(nowSec * 3.2 + f.phase);
        snowCtx.scale(1, Math.max(0.28, Math.abs(flip)));
        snowCtx.globalAlpha = Math.min(0.92, f.alpha * 0.95);
        snowCtx.fillStyle = CONFETTI_COLORS[f.variant % CONFETTI_COLORS.length];
        const cw = f.r * 2.1;
        const ch = f.r * 1.15;
        snowCtx.fillRect(-cw / 2, -ch / 2, cw, ch);
        snowCtx.restore();
      } else if (f.crystal) {
        // Christmas: Delicate 6-arm snowflake crystal
        snowCtx.save();
        snowCtx.translate(f.x, f.y);
        snowCtx.rotate(f.rot);
        snowCtx.strokeStyle = isLight
          ? `rgba(96, 165, 250, ${(f.alpha * 0.72).toFixed(2)})`
          : `rgba(224, 242, 254, ${(f.alpha * 0.92).toFixed(2)})`;
        snowCtx.lineWidth = 1.2;
        snowCtx.lineCap = "round";
        const arm = f.r * 1.45;
        snowCtx.beginPath();
        for (let a = 0; a < 3; a++) {
          const ang = (a * Math.PI) / 3;
          const cx = Math.cos(ang) * arm;
          const cy = Math.sin(ang) * arm;
          snowCtx.moveTo(-cx, -cy);
          snowCtx.lineTo(cx, cy);
        }
        snowCtx.stroke();
        snowCtx.restore();
      } else {
        // Christmas: Soft layered snow orb
        if (isLight) {
          snowCtx.fillStyle = `rgba(125, 190, 252, ${(f.alpha * 0.42).toFixed(2)})`;
          snowCtx.beginPath();
          snowCtx.arc(f.x, f.y, f.r * 1.45, 0, Math.PI * 2);
          snowCtx.fill();
        } else {
          snowCtx.fillStyle = `rgba(186, 230, 253, ${(f.alpha * 0.22).toFixed(2)})`;
          snowCtx.beginPath();
          snowCtx.arc(f.x, f.y, f.r * 1.6, 0, Math.PI * 2);
          snowCtx.fill();
        }
        snowCtx.fillStyle = isLight
          ? `rgba(255, 255, 255, ${(f.alpha * 0.95).toFixed(2)})`
          : `rgba(255, 255, 255, ${f.alpha.toFixed(2)})`;
        snowCtx.beginPath();
        snowCtx.arc(f.x, f.y, f.r, 0, Math.PI * 2);
        snowCtx.fill();
      }
    }
  }

  function syncSantaHat() {
    const cfg = _store.pet.config || DEFAULT_CFG;
    const activeFest = resolveActiveFestival(cfg);
    if (nestHostEl) {
      nestHostEl.classList.toggle("is-christmas", activeFest === "christmas");
      for (const ft of FESTIVAL_THEMES) {
        nestHostEl.classList.toggle(`dfy-fest-${ft.id}`, activeFest === ft.id);
      }
    }
    if (hatSlotEl && activeFest !== lastHatTheme) {
      lastHatTheme = activeFest;
      hatSlotEl.innerHTML = activeFest !== "none" ? renderFestivalHatSvg(activeFest) : "";
      santaHatEl = hatSlotEl.firstElementChild || null;
    }
    if (!santaHatEl) return;
    const shouldHide = activeFest === "none" || HAT_HIDE_ACTIONS.has(currentAction);
    santaHatEl.classList.toggle("is-hidden", shouldHide);
  }

  function syncPropHighlights() {
    syncSantaHat();
    const sleeping = Boolean(_store.pet.vitals?.sleeping);
    const eating = currentAction.startsWith("eat_") || currentAction === "hungry";
    if (propFoodEl) propFoodEl.classList.toggle("is-active", eating && locationKind === "nest");
    if (propBedEl) propBedEl.classList.toggle("is-active", sleeping && locationKind === "nest");
    if (propWaterEl) propWaterEl.classList.toggle("is-pulse", activeAlertKind === "water");
    if (roamBtnEl) {
      const nextIcon = locationKind === "nest" ? "🦋" : "🏠";
      const nextTitle = locationKind === "nest" ? "放风去任务卡片上逛逛" : "喊大肥鱼飞回左侧小窝";
      if (roamBtnEl.textContent !== nextIcon) roamBtnEl.textContent = nextIcon;
      if (roamBtnEl.title !== nextTitle) roamBtnEl.title = nextTitle;
    }
    if (fxToggleBtnEl) {
      const fxOn = (_store.pet.config?.fullscreen_fx_enabled ?? true) !== false;
      const nextIco = fxOn ? "✨" : "🚫";
      const nextTip = fxOn ? "关闭满屏飘落特效（红包/雪花/雨滴等）" : "重新开启满屏飘落特效";
      if (fxToggleBtnEl.textContent !== nextIco) fxToggleBtnEl.textContent = nextIco;
      if (fxToggleBtnEl.title !== nextTip) fxToggleBtnEl.title = nextTip;
    }
    if (nestAwayEl) {
      const isAway = locationKind !== "nest";
      nestAwayEl.classList.toggle("is-visible", isAway);
      const lbl = nestAwayEl.querySelector(".dfy-nest-away-txt");
      if (lbl && isAway) {
        const nextText =
          locationKind === "card" && perchedCardTitle
            ? `🦋 正在「${shortTitle(perchedCardTitle, 11)}」卡片上盯盘`
            : locationKind === "floor"
              ? "🦋 正在页面底部溜达巡逻"
              : "🦋 正在右侧工作区自由玩耍";
        if (lbl.textContent !== nextText) lbl.textContent = nextText;
      }
    }
  }

  // ---- Geometry Helpers for Nest, Work Cards & Full-Viewport 2D World ----
  function getNestRect() {
    if (!nestStageEl || !nestStageEl.isConnected) return null;
    const r = nestStageEl.getBoundingClientRect();
    if (r.width < 80 || r.height < 160) return null;
    return r;
  }

  function getNestPoint(relX = 0.5) {
    const r = getNestRect();
    if (!r) {
      return { x: Math.min(180, window.innerWidth * 0.25), y: window.innerHeight - 16 };
    }
    const clamped = Math.max(0.24, Math.min(0.76, relX));
    return {
      x: r.left + r.width * clamped,
      y: r.bottom - 138,
    };
  }

  function findVisibleWorkCards() {
    const out = [];
    const cards = document.querySelectorAll(".work-card");
    for (const el of cards) {
      const r = el.getBoundingClientRect();
      if (r.width < 120 || r.height < 48) continue;
      if (r.top < 86 || r.top > window.innerHeight - 36) continue;
      if (r.right < 80 || r.left > window.innerWidth - 40) continue;
      const title = el.querySelector(".card-title")?.textContent?.trim() || "";
      out.push({
        el,
        title,
        rect: r,
        isRunning: el.classList.contains("is-running"),
        isAttention: el.classList.contains("is-attention"),
        isError: el.classList.contains("is-error"),
      });
    }
    return out;
  }

  function findWorkCardByTitle(title) {
    const target = String(title || "").trim();
    if (!target) return null;
    const cards = findVisibleWorkCards();
    return (
      cards.find((c) => c.title === target) ||
      cards.find((c) => c.title && (c.title.includes(target) || target.includes(c.title))) ||
      null
    );
  }

  function findDropCardNear(x, y) {
    const cards = findVisibleWorkCards();
    let best = null;
    let bestDist = 54;
    for (const c of cards) {
      const r = c.rect;
      if (x >= r.left - 18 && x <= r.right + 18) {
        const d = Math.abs(y - r.top);
        if (d < bestDist) {
          bestDist = d;
          best = c;
        }
      }
    }
    return best;
  }

  function showPerchGuide(cardInfo) {
    if (!perchGuideEl) return;
    if (!cardInfo) {
      perchGuideEl.style.display = "none";
      return;
    }
    const r = cardInfo.rect;
    perchGuideEl.style.display = "block";
    perchGuideEl.style.left = `${Math.round(r.left + 8)}px`;
    perchGuideEl.style.top = `${Math.round(r.top - 2)}px`;
    perchGuideEl.style.width = `${Math.round(Math.max(40, r.width - 16))}px`;
    const tag = perchGuideEl.querySelector(".dfy-perch-guide-tag");
    if (tag) {
      tag.textContent = cardInfo.title ? `✨ 松手坐到「${shortTitle(cardInfo.title, 12)}」上` : "✨ 松手坐到这张卡片上";
    }
  }

  function startTravelTo({
    x,
    y,
    destKind = "nest",
    destNestRelX = 0.5,
    destCardEl = null,
    destCardTitle = "",
    destPerchRatio = 0.76,
    onArrive = null,
  }) {
    const dist = Math.hypot(x - worldX, y - worldY);
    if (dist < 14) {
      travel = null;
      worldX = x;
      worldY = y;
      locationKind = destKind;
      nestRelX = destNestRelX;
      perchedCardEl = destCardEl;
      perchedCardTitle = destCardTitle;
      perchOffsetRatio = destPerchRatio;
      updateActorTransform();
      syncPropHighlights();
      if (onArrive) onArrive();
      return;
    }
    const dy = Math.abs(y - worldY);
    const isFlight = dy >= 36 || destKind !== locationKind;
    const speed = isFlight ? 340 : 120;
    const durSec = Math.max(0.45, Math.min(2.2, dist / speed));
    facingLeft = x < worldX;
    travel = {
      startX: worldX,
      startY: worldY,
      endX: x,
      endY: y,
      elapsed: 0,
      durSec,
      arcH: isFlight ? Math.min(82, Math.max(24, dist * 0.14)) : 0,
      destKind,
      destNestRelX,
      destCardEl,
      destCardTitle,
      destPerchRatio,
      onArrive,
    };
    ensureRafRunning();
    setAction(isFlight ? "float_step" : pickRandom(["walk", "crab_walk"]));
    updateActorTransform();
  }

  function goHomeToNest(relX = 0.5, { announce = false, onArrive = null } = {}) {
    const pt = getNestPoint(relX);
    const hasNest = Boolean(getNestRect());
    if (announce && locationKind !== "nest") {
      showBubble(pickRandom(LINES.returnHome), { durationMs: 3600 });
    }
    startTravelTo({
      x: pt.x,
      y: pt.y,
      destKind: hasNest ? "nest" : "floor",
      destNestRelX: relX,
      onArrive: () => {
        if (onArrive) onArrive();
        else setAction("idle");
      },
    });
  }

  function visitCard(cardInfo, { announce = true, onArrive = null } = {}) {
    if (!cardInfo || !cardInfo.el || !cardInfo.el.isConnected) return false;
    const r = cardInfo.el.getBoundingClientRect();
    const ratio = 0.72 + Math.random() * 0.14; // sit on right-top edge so title stays readable
    const tx = Math.max(76, Math.min(window.innerWidth - 76, r.left + r.width * ratio));
    const ty = Math.max(96, Math.min(window.innerHeight - 24, r.top + 8));
    startTravelTo({
      x: tx,
      y: ty,
      destKind: "card",
      destCardEl: cardInfo.el,
      destCardTitle: cardInfo.title || "",
      destPerchRatio: ratio,
      onArrive: () => {
        if (onArrive) {
          onArrive();
        } else {
          setAction(cardInfo.isRunning ? pickRandom(["coding", "work_busy", "work_think"]) : pickRandom(["wave", "look_around", "bubbles"]), {
            lockMs: 3800,
          });
          if (announce && cardInfo.title) {
            showBubble(formatTpl(pickRandom(LINES.perchCard), { title: shortTitle(cardInfo.title, 14) }), {
              durationMs: 6500,
              actions: [
                { label: "📂 打开此卡", onClick: () => openWorkCardByTitle(cardInfo.title) },
                { label: "🏠 回小窝", onClick: () => goHomeToNest(0.5, { announce: true }) },
              ],
            });
          }
        }
      },
    });
    return true;
  }

  function wanderToWorkspace({ announce = true } = {}) {
    if ((_store.pet.config?.roam_mode || "roam") === "nest") {
      patchBackendConfig({ roam_mode: "roam" }).catch(() => {});
    }
    const cards = findVisibleWorkCards();
    const others = cards.filter((c) => c.el !== perchedCardEl);
    const pool = others.length ? others : cards;
    if (pool.length) {
      const priority =
        pool.find((c) => c.isRunning) ||
        pool.find((c) => c.isAttention) ||
        pickRandom(pool);
      return visitCard(priority, { announce });
    }
    // No visible cards: stroll along screen bottom
    const nestR = getNestRect();
    const minX = nestR ? Math.min(window.innerWidth - 160, nestR.right + 90) : 110;
    const tx = minX + Math.random() * Math.max(80, window.innerWidth - minX - 110);
    const ty = window.innerHeight - 10;
    startTravelTo({
      x: tx,
      y: ty,
      destKind: "floor",
      onArrive: () => setAction("idle"),
    });
    return true;
  }

  let currentSkin = "";
  let currentAction = "idle";
  let currentVideoClip = "";
  let actionLockedUntil = 0;
  let queuedNextAction = null;

  // Sprite stepper state (for whale-girl skin)
  let spriteStateName = "idle";
  let spriteFrameIdx = 0;
  let spriteFrameAcc = 0;
  let spriteBlinkWait = 2800;
  let spritePingDir = 1;

  // Unified 2D World Position, Card Perching & Throw/Bounce Physics
  let locationKind = "nest"; // "nest" | "card" | "floor" | "spot"
  let nestRelX = 0.5;
  let worldX = 210;
  let worldY = 520;
  let perchedCardEl = null;
  let perchedCardTitle = "";
  let perchOffsetRatio = 0.78;
  let travel = null;

  let velX = 0;
  let velY = 0;
  let inFlight = false;
  let facingLeft = false;
  let isDragging = false;
  let dragMoved = false;
  let dragStartClientX = 0;
  let dragStartClientY = 0;
  let dragStartWorldX = 210;
  let dragStartWorldY = 520;
  let dragHoverCard = null;
  let dragSamples = [];

  // Bubble state
  let bubbleTimer = 0;
  let activeAlertKind = ""; // "" | "sedentary" | "water" | "custom"

  // Timers & Reminders
  let lastUserActivityTs = Date.now();
  let activeSedentarySec = 0;
  let waterElapsedSec = 0;
  let lastAutoBubbleTs = Date.now() - 40_000;
  let lastAutoDecisionTs = Date.now();
  let lastSleepZzzTs = 0;
  let lastCustomRemCheckTs = 0;
  const intervalLastFire = new Map();

  // Agent transition tracking
  let prevSessionsMap = {};
  let waitingNotifiedAt = 0;
  let errorNotifiedAt = 0;
  let quotaLowAlertedAt = 0;
  let quotaPollTimer = 0;
  let patCombo = 0;
  let lastPatTs = 0;

  let rafId = 0;
  let lastRafTs = performance.now();
  let tickTimer = 0;
  let pollTimer = 0;
  let anchorDirty = true;
  let lastCardCheckTs = 0;
  let ecoIdle = false;
  const ECO_IDLE_MS = 120_000;
  let destroyed = false;

  function needsRafLoop() {
    if (destroyed || document.visibilityState !== "visible" || ecoIdle) return false;
    if (inFlight || travel || anchorDirty || locationKind === "card") return true;
    if (currentSkin === "whale-girl" && spriteEl) return true;
    const { fxMode } = resolveActiveFxMode();
    if (fxMode !== "none") return true;
    // Allow one flush frame if canvas still holds VRAM while fxMode turned "none"
    if (snowW > 0 || snowH > 0) return true;
    return false;
  }

  function stopRafLoop() {
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = 0;
    }
  }

  function ensureRafRunning() {
    if (destroyed || rafId || !needsRafLoop()) return;
    lastRafTs = performance.now();
    rafId = requestAnimationFrame(rafLoop);
  }

  function setEcoIdle(nextIdle) {
    const val = Boolean(nextIdle);
    if (val === ecoIdle) return;
    ecoIdle = val;
    if (worldLayerEl) worldLayerEl.classList.toggle("is-eco-idle", ecoIdle);
    if (nestHostEl) nestHostEl.classList.toggle("is-eco-idle", ecoIdle);
    if (ecoIdle) {
      // Freeze video on current crisp frame (no blanking!) & stop 60fps rAF completely
      try {
        if (videoA) videoA.pause();
        if (videoB) videoB.pause();
      } catch {}
      stopRafLoop();
    } else {
      if (currentSkin === "dsh-pet" && document.visibilityState === "visible") {
        ensureFrontVideoAlive();
      }
      ensureRafRunning();
    }
  }

  const markAnchorDirty = () => {
    anchorDirty = true;
    ensureRafRunning();
  };

  const markUserActive = () => {
    lastUserActivityTs = Date.now();
    if (ecoIdle) setEcoIdle(false);
  };

  function spawnParticle(text) {
    if (!fxLayerEl) return;
    const p = document.createElement("span");
    p.className = "dfy-float-particle";
    p.textContent = text;
    p.style.left = `${34 + Math.random() * 32}%`;
    p.style.top = `${14 + Math.random() * 20}%`;
    fxLayerEl.appendChild(p);
    window.setTimeout(() => p.remove(), 1300);
  }

  function triggerPopAnim() {
    if (!actorEl || !mediaEl) return;
    actorEl.classList.remove("is-popping");
    mediaEl.classList.remove("is-pop-anim");
    void actorEl.offsetWidth;
    if (facingLeft) {
      mediaEl.classList.add("is-pop-anim");
    } else {
      actorEl.classList.add("is-popping");
    }
    window.setTimeout(() => {
      actorEl && actorEl.classList.remove("is-popping");
      mediaEl && mediaEl.classList.remove("is-pop-anim");
    }, 360);
  }

  function clearBubble() {
    clearTimeout(bubbleTimer);
    bubbleTimer = 0;
    activeAlertKind = "";
    if (bubbleEl) {
      bubbleEl.remove();
      bubbleEl = null;
    }
    syncPropHighlights();
  }

  function showBubble(text, { durationMs = 7000, isAlert = false, alertKind = "", iconUrl = "", actions = [] } = {}) {
    if (!actorEl || !text) return;
    const cfg = _store.pet.config || DEFAULT_CFG;
    if (!isAlert && !cfg.bubble_enabled) return;

    clearBubble();
    activeAlertKind = alertKind || "";

    const el = document.createElement("div");
    el.className = "dfy-bubble" + (isAlert ? " is-alert" : "");
    el.addEventListener("click", (e) => e.stopPropagation());
    el.addEventListener("pointerdown", (e) => e.stopPropagation());

    const head = document.createElement("div");
    head.className = "dfy-bubble-head";

    if (iconUrl) {
      const img = document.createElement("img");
      img.className = "dfy-bubble-icon";
      img.src = iconUrl;
      img.alt = "";
      head.appendChild(img);
    }

    const body = document.createElement("div");
    body.className = "dfy-bubble-text";
    body.textContent = text;
    head.appendChild(body);

    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "dfy-bubble-close";
    closeBtn.textContent = "×";
    closeBtn.title = "关闭气泡";
    closeBtn.addEventListener("click", () => clearBubble());
    head.appendChild(closeBtn);
    el.appendChild(head);

    if (actions && actions.length) {
      const actRow = document.createElement("div");
      actRow.className = "dfy-bubble-actions";
      for (const a of actions) {
        const b = document.createElement("button");
        b.type = "button";
        b.className = "dfy-bact" + (a.primary ? " is-primary" : "");
        b.textContent = a.label;
        b.addEventListener("click", () => {
          if (a.closeOnClick !== false) clearBubble();
          a.onClick && a.onClick();
        });
        actRow.appendChild(b);
      }
      el.appendChild(actRow);
    }

    actorEl.appendChild(el);
    bubbleEl = el;
    syncPropHighlights();

    // Keep bubble cleanly inside viewport (horizontal clamp + auto flip below if near top!)
    requestAnimationFrame(() => {
      if (!bubbleEl) return;
      const r = bubbleEl.getBoundingClientRect();
      if (r.top < 58) {
        bubbleEl.classList.add("is-below");
      }
      const r2 = bubbleEl.getBoundingClientRect();
      if (r2.left < 8) {
        bubbleEl.style.left = "0";
        bubbleEl.style.transform = "translateX(0)";
      } else if (r2.right > window.innerWidth - 8) {
        bubbleEl.style.left = "auto";
        bubbleEl.style.right = "0";
        bubbleEl.style.transform = "translateX(0)";
      }
    });

    if (durationMs > 0) {
      bubbleTimer = window.setTimeout(() => {
        if (bubbleEl === el) clearBubble();
      }, durationMs);
    }
  }

  function fireReminderChimeAndDesktop(title, body) {
    const cfg = _store.pet.config || DEFAULT_CFG;
    if (cfg.voice_remind_enabled) {
      speakWithSwarmunityVoice(body, Boolean(cfg.sound_enabled));
    } else if (cfg.sound_enabled && _sdk && typeof _sdk.playBellChime === "function") {
      try {
        _sdk.playBellChime();
      } catch {}
    }
    if (cfg.desktop_notify && _sdk && typeof _sdk.notifyDesktop === "function") {
      try {
        _sdk.notifyDesktop(title, body);
      } catch {}
    }
  }

  function applySpriteVisual(stateName) {
    if (!spriteEl) return;
    const spec = WHALE_GIRL_SPRITES[stateName] || WHALE_GIRL_SPRITES.idle;
    spriteStateName = stateName;
    spriteFrameIdx = 0;
    spriteFrameAcc = 0;
    spriteBlinkWait = 2200 + Math.random() * 2400;
    spritePingDir = 1;

    const url = assetUrl(`assets/whale-girl/${spec.sheet}`);
    spriteEl.style.backgroundImage = `url("${url}")`;
    spriteEl.style.backgroundSize = `${spec.frames * 100}% 100%`;
    spriteEl.style.backgroundPosition = "0% 0%";
    spriteEl.className = "dfy-sprite-box" + (spec.motion ? ` motion-${spec.motion}` : "");
  }

  let videoSwapSeq = 0;
  let videoSwapInFlight = false;

  function ensureFrontVideoAlive() {
    if (destroyed || ecoIdle || currentSkin !== "dsh-pet" || !videoA || !videoB) return;
    if (document.visibilityState !== "visible") return;
    const front = activeVideoSlot === "A" ? videoA : videoB;
    if (front.readyState === 0 && !videoSwapInFlight) {
      currentVideoClip = "";
      applyVideoClip(currentAction || "idle");
    } else if (front.readyState >= 2 && front.paused) {
      front.play().catch(() => {});
    }
  }

  function applyVideoClip(actionKey) {
    if (!videoA || !videoB) return;
    const spec = DSH_PET_CLIPS[actionKey] || DSH_PET_CLIPS.idle;
    const frontNow = activeVideoSlot === "A" ? videoA : videoB;
    if (currentVideoClip === spec.file && frontNow.readyState >= 2) {
      if (frontNow.paused && document.visibilityState === "visible") {
        frontNow.play().catch(() => {});
      }
      return;
    }

    const mySeq = ++videoSwapSeq;
    const prevClip = currentVideoClip;
    currentVideoClip = spec.file;
    videoSwapInFlight = true;

    const nextSlot = activeVideoSlot === "A" ? "B" : "A";
    const incoming = nextSlot === "A" ? videoA : videoB;
    const outgoing = activeVideoSlot === "A" ? videoA : videoB;

    const url = resolveClipSrc(spec.file);
    incoming.loop = true;
    incoming.muted = true;
    incoming.playsInline = true;

    let swapped = false;
    let loadGuardTimer = 0;

    const cleanupHandlers = () => {
      incoming.onloadeddata = null;
      incoming.oncanplay = null;
      incoming.onerror = null;
      if (loadGuardTimer) {
        clearTimeout(loadGuardTimer);
        loadGuardTimer = 0;
      }
      if (mySeq === videoSwapSeq) videoSwapInFlight = false;
    };

    const doSwap = () => {
      if (swapped || destroyed || mySeq !== videoSwapSeq) return;
      // Never swap to an undecoded/blank video frame while outgoing is visible
      if (incoming.readyState < 2 && outgoing.readyState >= 2) return;
      swapped = true;
      cleanupHandlers();
      incoming.classList.add("is-front");
      outgoing.classList.remove("is-front");
      activeVideoSlot = nextSlot;
      window.setTimeout(() => {
        if (destroyed || mySeq !== videoSwapSeq) return;
        const curFront = activeVideoSlot === "A" ? videoA : videoB;
        if (outgoing !== curFront) {
          // Unload inactive decoder only after swap is confirmed & still latest
          unloadVideoEl(outgoing);
        }
      }, 220);
    };

    const onReady = () => {
      if (swapped || destroyed || mySeq !== videoSwapSeq) return;
      if (incoming.readyState < 2) return;
      incoming.play().then(doSwap).catch(doSwap);
    };

    incoming.onloadeddata = onReady;
    incoming.oncanplay = onReady;
    incoming.onerror = () => {
      if (swapped || destroyed || mySeq !== videoSwapSeq) return;
      cleanupHandlers();
      unloadVideoEl(incoming);
      // Keep current visible clip intact instead of turning blank!
      if (outgoing.readyState >= 2) {
        currentVideoClip = prevClip;
      }
    };

    incoming.src = url;
    incoming.load();

    // Safety guard: if a clip fails to decode within 2.5s, abort cleanly and keep old frame visible
    loadGuardTimer = window.setTimeout(() => {
      if (swapped || destroyed || mySeq !== videoSwapSeq) return;
      if (incoming.readyState >= 2) {
        incoming.play().then(doSwap).catch(doSwap);
      } else {
        cleanupHandlers();
        unloadVideoEl(incoming);
        if (outgoing.readyState >= 2) {
          currentVideoClip = prevClip;
        }
      }
    }, 2500);
  }

  function setAction(actionKey, { lockMs = 0, nextAction = null } = {}) {
    const key = DSH_PET_CLIPS[actionKey] ? actionKey : "idle";
    currentAction = key;
    _store.currentAction = key;
    if (lockMs > 0) {
      actionLockedUntil = Date.now() + lockMs;
    }
    queuedNextAction = nextAction;

    const skin = effectiveSkin();
    if (skin === "dsh-pet") {
      applyVideoClip(key);
    } else {
      const wgState = ACTION_TO_WHALE_GIRL[key] || "idle";
      if (wgState !== spriteStateName || !spriteEl?.style.backgroundImage) {
        applySpriteVisual(wgState);
      }
    }
    syncPropHighlights();
  }

  let lastVitalsHtml = "";
  let lastMiniHtml = "";
  let lastWaterRatioKey = "";
  let lastSleepLabel = "";

  function updateVitalsHud() {
    const v = _store.pet.vitals || DEFAULT_PET_STATE.vitals;
    const d = _store.pet.daily || DEFAULT_PET_STATE.daily;
    const cfg = _store.pet.config || DEFAULT_CFG;
    const hVal = Math.round(Number(v.hunger ?? 80));
    const eVal = Math.round(Number(v.energy ?? 85));
    const wCur = Number(d.water_today || 0);
    const wGoal = Math.max(1, Number(cfg.water_goal || 8));
    const q = _store.quota;
    const qHtml =
      q && q.minPct !== null
        ? `<span class="dfy-vital-item ${q.minPct < 15 ? "is-crit" : q.minPct < 35 ? "is-low" : ""}" title="最低引擎剩余额度（${q.detail}）">💰 ${q.minPct}%</span>`
        : "";
    if (vitalsEl) {
      const nextHtml =
        `<span class="dfy-vital-item ${hVal < 40 ? "is-low" : ""}" title="饱食度">🍚 ${hVal}%</span>` +
        `<span class="dfy-vital-item ${eVal < 30 ? "is-low" : ""}" title="精力值">⚡ ${eVal}%</span>` +
        `<span class="dfy-vital-item" title="今日喝水进度">💧 ${wCur}/${wGoal}</span>` +
        qHtml;
      if (nextHtml !== lastVitalsHtml) {
        lastVitalsHtml = nextHtml;
        vitalsEl.innerHTML = nextHtml;
      }
    }
    if (miniCornerEl) {
      const nextMini =
        `<span>${v.sleeping ? "💤" : "🐳"}</span>` +
        `<span>💧${wCur}/${wGoal}</span>` +
        (q && q.minPct !== null ? `<span>💰${q.minPct}%</span>` : "");
      if (nextMini !== lastMiniHtml) {
        lastMiniHtml = nextMini;
        miniCornerEl.innerHTML = nextMini;
      }
    }
    if (nestHostEl) {
      nestHostEl.classList.toggle("is-minimal-hud", cfg.minimal_hud !== false);
    }
    if (propWaterEl) {
      const wKey = `${wCur}/${wGoal}`;
      if (wKey !== lastWaterRatioKey) {
        lastWaterRatioKey = wKey;
        propWaterEl.innerHTML = `${renderWaterCupSvg(wCur / wGoal)}<span class="dfy-prop-lbl">${wCur}/${wGoal}</span>`;
      }
    }
    if (sleepBtnEl) {
      const nextSleep = v.sleeping ? "☀️" : "💤";
      if (nextSleep !== lastSleepLabel) {
        lastSleepLabel = nextSleep;
        sleepBtnEl.textContent = nextSleep;
        sleepBtnEl.title = v.sleeping ? "叫醒大肥鱼" : "哄大肥鱼小憩";
      }
    }
    updatePomoPillDom();
    updateWeatherCardDom();
  }

  function setWxCollapsedState(val) {
    wxCollapsed = Boolean(val);
    if (wxCollapsed) wxExpanded = false;
    try {
      localStorage.setItem("dfy_wx_collapsed", wxCollapsed ? "1" : "0");
    } catch {}
    updateWeatherCardDom();
  }

  function updateWeatherCardDom() {
    if (!weatherCardEl) return;
    const cfg = _store.pet.config || DEFAULT_CFG;
    const wx = _store.weather;
    const hidden =
      Boolean(_store.undercover && cfg.hide_in_undercover !== false) ||
      cfg.weather_enabled === false ||
      !wx ||
      !wx.ok;

    if (hidden) {
      if (lastWxCardKey !== "hidden") {
        lastWxCardKey = "hidden";
        weatherCardEl.style.display = "none";
      }
      return;
    }

    const pv = String(_store.weatherPreview || "");
    const cat = pv ? (WX_PREVIEW_META[pv]?.category || "cloudy") : (wx.category || "cloudy");
    const key = [
      wxCollapsed ? "c" : "f",
      wxExpanded ? "e" : "n",
      wxRefreshing ? "r" : "i",
      pv,
      cat,
      wx.city,
      Math.round(wx.temp),
      Math.round(wx.feels_like),
      Math.round(wx.temp_min),
      Math.round(wx.temp_max),
      wx.label,
      wx.icon,
      wx.humidity,
      Math.round(wx.wind_kmh || 0),
      wx.rain_soon_prob || 0,
      wx.updated_at || "",
      wx.advice || "",
    ].join("|");

    if (key === lastWxCardKey) return;
    lastWxCardKey = key;

    weatherCardEl.style.display = "block";
    weatherCardEl.className = `dfy-wx-widget is-${cat}${wxCollapsed ? " is-collapsed" : ""}${wxExpanded ? " is-expanded" : ""}`;

    if (wxCollapsed) {
      weatherCardEl.innerHTML =
        `<div class="dfy-wx-mini-row" data-wx-act="expand-mini" title="点击展开实时天气卡片">` +
        `<span>${escapeHtml(pv ? WX_PREVIEW_META[pv].icon : wx.icon)}</span>` +
        `<span>${escapeHtml(wx.city)}</span>` +
        `<span>${Math.round(wx.temp)}°C</span>` +
        `</div>`;
      return;
    }

    const updatedHtml = pv
      ? `<span class="dfy-wx-pv-tag">· 试看中</span>`
      : wx.updated_at
        ? `<span>· ${escapeHtml(wx.updated_at)}</span>`
        : "";
    const pvBtns = [
      ["rain", "🌧️", "试看下雨"],
      ["wind", "💨", "试看大风"],
      ["storm", "⛈️", "试看雷暴"],
      ["fog", "🌫️", "试看大雾"],
      ["snow", "❄️", "试看下雪"],
      ["clear", "☀️", "试看晴天"],
    ]
      .map(
        ([k, ico, tip]) =>
          `<button type="button" class="dfy-wx-pvbtn${pv === k ? " is-on" : ""}" data-wx-act="preview" data-wx-pv="${k}" title="${tip}">${ico}</button>`
      )
      .join("");
    const expandHtml = wxExpanded
      ? `<div class="dfy-wx-expand">` +
        `<div class="dfy-wx-chips">` +
        `<span class="dfy-wx-chip">💧 湿度 ${Math.round(wx.humidity || 0)}%</span>` +
        `<span class="dfy-wx-chip">💨 风 ${Math.round(wx.wind_kmh || 0)}km/h</span>` +
        `</div>` +
        `<div class="dfy-wx-advice">${escapeHtml(wx.advice || "")}</div>` +
        `<div class="dfy-wx-pv-row">${pvBtns}${pv ? `<button type="button" class="dfy-wx-pvbtn is-reset" data-wx-act="preview" data-wx-pv="" title="恢复真实天气">↩</button>` : ""}</div>` +
        `<div class="dfy-wx-acts">` +
        `<button type="button" class="dfy-wx-btn" data-wx-act="report">🐟 播报</button>` +
        `<button type="button" class="dfy-wx-btn" data-wx-act="city">⚙️ 城市</button>` +
        `</div>` +
        `</div>`
      : "";

    weatherCardEl.innerHTML =
      `<div class="dfy-wx-head" data-wx-act="toggle-detail" title="点击展开或收起天气详情">` +
      `<div class="dfy-wx-left">` +
      `<span class="dfy-wx-ico">${escapeHtml(wx.icon)}</span>` +
      `<div class="dfy-wx-main-col">` +
      `<div class="dfy-wx-temp-line">` +
      `<span class="dfy-wx-temp">${Math.round(wx.temp)}°</span>` +
      `<span class="dfy-wx-label">${escapeHtml(wx.label)}</span>` +
      `</div>` +
      `<div class="dfy-wx-city-row">` +
      `<span class="dfy-wx-city-name">📍 ${escapeHtml(wx.city)}</span>${updatedHtml}` +
      `</div>` +
      `</div>` +
      `</div>` +
      `<div class="dfy-wx-tools">` +
      `<button type="button" class="dfy-wx-tbtn" data-wx-act="refresh" title="刷新实时天气">${wxRefreshing ? "…" : "↻"}</button>` +
      `<button type="button" class="dfy-wx-tbtn" data-wx-act="collapse" title="折叠成迷你天气胶囊">−</button>` +
      `</div>` +
      `</div>` +
      `<div class="dfy-wx-sub">` +
      `<span>${Math.round(wx.temp_min)}°~${Math.round(wx.temp_max)}°</span>` +
      `<span>体感 ${Math.round(wx.feels_like)}°</span>` +
      `<span>☂️ ${wx.rain_soon_prob || 0}%</span>` +
      `</div>` +
      expandHtml;
  }

  function updatePomoPillDom() {
    if (!pomoPillEl) return;
    const p = _store.pomo;
    if (!p || p.phase === "idle") {
      pomoPillEl.style.display = "none";
      return;
    }
    pomoPillEl.style.display = "inline-flex";
    pomoPillEl.classList.toggle("is-break", p.phase === "break");
    const lbl = p.phase === "focus" ? `🍅 专注 ${fmtMMSS(p.remainingSec)}` : `☕ 休息 ${fmtMMSS(p.remainingSec)}`;
    const txtEl = pomoPillEl.querySelector(".dfy-pomo-txt");
    if (txtEl) txtEl.textContent = lbl;
  }

  function startPomodoro(phase = "focus") {
    const cfg = _store.pet.config || DEFAULT_CFG;
    const mins = phase === "focus" ? Number(cfg.pomodoro_work_min || 25) : Number(cfg.pomodoro_break_min || 5);
    _store.pomo = { phase, remainingSec: mins * 60, totalSec: mins * 60 };
    travel = null;
    if (phase === "focus") {
      setAction("coding", { lockMs: 5000 });
      showBubble(formatTpl(pickRandom(LINES.pomoStart), { min: mins }), { durationMs: 6000 });
    } else {
      setAction(pickRandom(["hum", "pet_cat", "bubbles"]), { lockMs: 5000 });
      showBubble(`☕ 休息 ${mins} 分钟开始啦，离开屏幕放松一下眼睛吧～`, { durationMs: 6000 });
    }
    updatePomoPillDom();
    emitStore();
  }

  function stopPomodoro() {
    _store.pomo = { phase: "idle", remainingSec: 0, totalSec: 0 };
    updatePomoPillDom();
    setAction("idle");
    emitStore();
  }

  function updateActorTransform() {
    if (!actorEl || !mediaEl) return;
    const cfg = _store.pet.config || DEFAULT_CFG;
    const baseScale = Math.max(0.7, Math.min(1.4, Number(cfg.scale ?? 1.0) || 1.0));
    const isAway = locationKind !== "nest" && !(travel && travel.destKind === "nest");
    const effScale = isAway ? baseScale * 0.62 : baseScale;
    const bubbleY = Math.round(284 * effScale);

    actorEl.classList.toggle("is-away", isAway);
    actorEl.style.left = `${Math.round(worldX)}px`;
    actorEl.style.top = `${Math.round(worldY)}px`;
    actorEl.style.setProperty("--dfy-eff-scale", effScale.toFixed(3));
    actorEl.style.setProperty("--dfy-bubble-y", `${bubbleY}px`);
    mediaEl.classList.toggle("is-flipped", facingLeft);
  }

  // Interactive user actions (fly back to left nest props when eating / sleeping!)
  async function doFeed(isAuto = false) {
    const executeEat = async () => {
      travel = null;
      const clip = isAuto ? pickMealClip() : pickRandom(["eat_rice", "eat_bowl", "eat_onigiri", pickMealClip()]);
      const line = isAuto ? pickRandom(LINES.feedAuto) : pickRandom(LINES.feedUser);
      setAction("hungry", {
        lockMs: 1400,
        nextAction: { key: clip, lockMs: 4200 },
      });
      spawnParticle("🍚");
      triggerPopAnim();
      showBubble(line, {
        durationMs: 6500,
        actions: [{ label: "💬 聊两句", onClick: openAssistantChat }],
      });
      await postBackendAction(isAuto ? "auto_feed" : "feed", "", "ui");
      updateVitalsHud();
    };

    const nestR = getNestRect();
    if (nestR && (locationKind !== "nest" || Math.abs(nestRelX - 0.28) > 0.08)) {
      showBubble(pickRandom(LINES.walkToFood), { durationMs: 2400 });
      goHomeToNest(0.28, { onArrive: executeEat });
    } else {
      await executeEat();
    }
  }

  async function doDrinkWater() {
    const executeDrink = async () => {
      travel = null;
      waterElapsedSec = 0;
      const st = await postBackendAction("drink_water", "", "ui");
      const cur = st?.daily?.water_today ?? (_store.pet.daily.water_today || 1);
      const goal = st?.config?.water_goal ?? (_store.pet.config.water_goal || 8);
      setAction("happy_jump", { lockMs: 3400 });
      spawnParticle("💧");
      triggerPopAnim();
      showBubble(formatTpl(pickRandom(LINES.waterDone), { cur, goal }), { durationMs: 5500 });
      syncPropHighlights();
      updateVitalsHud();
    };

    const nestR = getNestRect();
    if (nestR && locationKind === "nest" && Math.abs(nestRelX - 0.66) > 0.08) {
      goHomeToNest(0.66, { onArrive: executeDrink });
    } else {
      await executeDrink();
    }
  }

  async function doReportWeather(force = false) {
    travel = null;
    const wx = force ? await fetchWeather(true) : _store.weather || (await fetchWeather(false));
    if (!wx || !wx.ok) {
      setAction("look_around", { lockMs: 3200 });
      showBubble("🌤️ 刚刚没连上免费天气接口，稍后再试试哦～", { durationMs: 5500 });
      return;
    }
    const rainNote =
      wx.rain_soon || wx.rain_soon_prob >= 40
        ? ` · 未来2h降水${wx.rain_soon_prob}%`
        : "";
    const msg = `${wx.icon} ${wx.city} ${wx.label} ${Math.round(wx.temp)}°C（体感 ${Math.round(wx.feels_like)}°C，今日 ${Math.round(wx.temp_min)}~${Math.round(wx.temp_max)}°C${rainNote}）。${wx.advice}`;
    setAction(wx.category === "rain" || wx.category === "storm" ? "look_around" : "wave", { lockMs: 3600 });
    spawnParticle(wx.icon);
    showBubble(msg, {
      durationMs: 9500,
      actions: [
        { label: "🔄 刷新天气", onClick: () => doReportWeather(true) },
        { label: "⚙️ 换城市", onClick: () => _openSettingsModal && _openSettingsModal("reminders") },
      ],
    });
  }

  function onWeatherUpdated(wx, prevWx) {
    updateVitalsHud();
    syncWeatherBackdrop();
    if (!wx || !wx.ok || destroyed) return;
    const cfg = _store.pet.config || DEFAULT_CFG;
    if (cfg.weather_enabled === false) return;
    if (_store.pet.vitals?.sleeping && cfg.quiet_when_sleeping !== false) return;
    if (_store.pomo.phase === "focus") return;

    const now = Date.now();
    // 1. Live category flip to rain/storm/snow -> immediate real-time notification!
    if (
      prevWx &&
      prevWx.ok &&
      prevWx.category !== wx.category &&
      ["rain", "storm", "snow"].includes(wx.category)
    ) {
      const key = `flip-${wx.category}`;
      if (now - (weatherAlertCooldown.get(key) || 0) > 2 * 3600 * 1000) {
        weatherAlertCooldown.set(key, now);
        const text = `${wx.icon} 天气变化提醒：${wx.city}刚转成「${wx.label}」（${Math.round(wx.temp)}°C），${wx.advice}`;
        setAction("tap_desk", { lockMs: 4200 });
        showBubble(text, { durationMs: 18000, isAlert: true });
        fireReminderChimeAndDesktop(`${wx.icon} 大肥鱼天气提醒`, text);
        return;
      }
    }

    // 2. Smart alerts from weather engine (upcoming rain/snow, high wind, extreme temp) — max once per 3h per key
    const alerts = Array.isArray(wx.alerts) ? wx.alerts : [];
    for (const al of alerts) {
      const k = al.key || "wx";
      if (now - (weatherAlertCooldown.get(k) || 0) < 3 * 3600 * 1000) continue;
      weatherAlertCooldown.set(k, now);
      const text = `${wx.icon} ${al.text}`;
      setAction(al.level === "warn" ? "tap_desk" : "wave", { lockMs: 3800 });
      showBubble(text, {
        durationMs: 16000,
        isAlert: al.level === "warn",
        actions: [{ label: "🌤️ 看详情", onClick: () => doReportWeather(false) }],
      });
      if (al.level === "warn") {
        fireReminderChimeAndDesktop(`${wx.icon} 大肥鱼天气预警`, al.text);
      }
      break;
    }
  }

  async function doCheckQuotaPouch(isAutoAlert = false) {
    travel = null;
    const q = _store.quota || (await fetchTokenReceiptQuota());
    if (!q) {
      setAction("bal_ok", { lockMs: 3600 });
      showBubble("💰 暂未读到 Token 小票额度，点顶部「小票」刷新一下看看吧～", { durationMs: 6000 });
      return;
    }
    const pct = q.minPct;
    let act = "bal_ok";
    let tplArr = LINES.quotaOk;
    if (pct !== null && pct < 12) {
      act = "bal_broke";
      tplArr = LINES.quotaCritical;
    } else if (pct !== null && pct < 22) {
      act = "bal_empty";
      tplArr = LINES.quotaCritical;
    } else if (pct !== null && pct < 40) {
      act = "bal_frown";
      tplArr = LINES.quotaLow;
    } else if (pct !== null && pct >= 70) {
      act = pickRandom(["bal_full", "bal_jingle"]);
      tplArr = LINES.quotaFull;
    }
    setAction(act, { lockMs: 4200 });
    spawnParticle("💰");
    triggerPopAnim();
    const openReceipt = () => {
      const btn = Array.from(document.querySelectorAll("button")).find((b) =>
        (b.textContent || "").includes("小票")
      );
      if (btn) btn.click();
    };
    showBubble(formatTpl(pickRandom(tplArr), { detail: q.detail }), {
      durationMs: isAutoAlert ? 14000 : 8500,
      isAlert: Boolean(isAutoAlert || (pct !== null && pct < 22)),
      actions: [{ label: "🧾 打开额度小票", primary: pct !== null && pct < 22, onClick: openReceipt }],
    });
  }

  async function doStretchDone() {
    travel = null;
    activeSedentarySec = 0;
    await postBackendAction("stretch_done", "", "ui");
    setAction("stretch", { lockMs: 3800 });
    spawnParticle("✨");
    triggerPopAnim();
    showBubble(pickRandom(LINES.stretchDone), { durationMs: 5500 });
    updateVitalsHud();
  }

  async function doToggleSleep(forceSleep = null) {
    const currentlySleeping = Boolean(_store.pet.vitals?.sleeping);
    const targetSleep = forceSleep === null ? !currentlySleeping : Boolean(forceSleep);
    if (targetSleep) {
      const executeSleep = async () => {
        travel = null;
        setAction("sleep_start", {
          lockMs: 2600,
          nextAction: { key: "sleep_loop", lockMs: 0 },
        });
        showBubble(pickRandom(LINES.sleepStart), { durationMs: 5000 });
        await postBackendAction("sleep", "", "ui");
        syncPropHighlights();
        updateVitalsHud();
      };
      const nestR = getNestRect();
      if (nestR && (locationKind !== "nest" || Math.abs(nestRelX - 0.72) > 0.08)) {
        showBubble(pickRandom(LINES.walkToBed), { durationMs: 2400 });
        goHomeToNest(0.72, { onArrive: executeSleep });
      } else {
        await executeSleep();
      }
    } else {
      travel = null;
      setAction("sleep_wake", { lockMs: 2800 });
      spawnParticle("☀️");
      showBubble(pickRandom(LINES.wakeUp), { durationMs: 5500 });
      await postBackendAction("wake", "", "ui");
      syncPropHighlights();
      updateVitalsHud();
    }
  }

  async function doPat() {
    const now = Date.now();
    if (_store.pet.vitals?.sleeping) {
      setAction("doze_wake", { lockMs: 2800, nextAction: { key: "sleep_wake", lockMs: 2200 } });
      showBubble(pickRandom(LINES.wakeUp), { durationMs: 5500 });
      await postBackendAction("wake", "", "ui");
      updateVitalsHud();
      return;
    }

    travel = null;
    if (now - lastPatTs < 5000) {
      patCombo += 1;
    } else {
      patCombo = 1;
    }
    lastPatTs = now;

    const reactions =
      patCombo >= 4
        ? ["tsundere", "shy", "giggle"]
        : ["wave", "happy_jump", "giggle", "shy", "curtsy"];
    const act = pickRandom(reactions);
    setAction(act, { lockMs: 3400 });
    spawnParticle(patCombo >= 3 ? "💙" : "✨");
    triggerPopAnim();
    const acts = [
      { label: "🍚 投喂", onClick: () => doFeed(false) },
      { label: "💧 记喝水", onClick: () => doDrinkWater() },
    ];
    if (locationKind === "nest") {
      acts.push({ label: "🦋 去卡片逛逛", onClick: () => wanderToWorkspace({ announce: true }) });
    } else {
      acts.push({ label: "🦋 换张卡片", onClick: () => wanderToWorkspace({ announce: true }) });
      acts.push({ label: "🏠 回小窝", onClick: () => goHomeToNest(0.5, { announce: true }) });
    }
    acts.push({ label: "💬 聊两句", onClick: openAssistantChat });
    showBubble(pickRandom(LINES.pat), { durationMs: 6800, actions: acts });
    await postBackendAction("pat", "", "ui");
    updateVitalsHud();
  }

  function triggerSedentaryReminder(isTest = false) {
    const cfg = _store.pet.config || DEFAULT_CFG;
    const mins = isTest ? cfg.sedentary_minutes || 45 : Math.max(1, Math.round(activeSedentarySec / 60));
    travel = null;
    setAction("stretch", {
      lockMs: 4200,
      nextAction: { key: "tap_desk", lockMs: 3600 },
    });
    const text = formatTpl(pickRandom(LINES.sedentary), { min: mins });
    showBubble(text, {
      durationMs: 25000,
      isAlert: true,
      alertKind: "sedentary",
      actions: [
        { label: "🧘 已起来活动", primary: true, onClick: () => doStretchDone() },
        {
          label: "稍后提醒",
          onClick: () => {
            activeSedentarySec = Math.max(0, (cfg.sedentary_minutes || 45) * 60 - 600);
          },
        },
      ],
    });
    fireReminderChimeAndDesktop("🐳 大肥鱼久坐提醒", text);
  }

  function triggerWaterReminder(isTest = false) {
    const cfg = _store.pet.config || DEFAULT_CFG;
    const d = _store.pet.daily || DEFAULT_PET_STATE.daily;
    const mins = isTest ? cfg.water_minutes || 60 : Math.max(1, Math.round(waterElapsedSec / 60));
    travel = null;
    setAction(pickRandom(["tail_slap", "water_gun"]), { lockMs: 4000 });
    const text = formatTpl(pickRandom(LINES.water), {
      min: mins,
      cur: d.water_today || 0,
      goal: cfg.water_goal || 8,
    });
    showBubble(text, {
      durationMs: 25000,
      isAlert: true,
      alertKind: "water",
      iconUrl: assetUrl("assets/icons/drink.webp"),
      actions: [
        { label: "💧 喝完啦 (+1杯)", primary: true, onClick: () => doDrinkWater() },
        {
          label: "等会儿喝",
          onClick: () => {
            waterElapsedSec = Math.max(0, (cfg.water_minutes || 60) * 60 - 600);
          },
        },
      ],
    });
    fireReminderChimeAndDesktop("💧 大肥鱼喝水提醒", text);
  }

  function triggerCustomReminder(rem) {
    travel = null;
    setAction("tap_desk", { lockMs: 4200 });
    const text = `⏰ 定时提醒：${rem.label}`;
    showBubble(text, {
      durationMs: 30000,
      isAlert: true,
      alertKind: "custom",
      actions: [
        { label: "✓ 收到啦", primary: true, onClick: () => setAction("wave", { lockMs: 2600 }) },
        { label: "💬 找助理聊聊", onClick: openAssistantChat },
      ],
    });
    fireReminderChimeAndDesktop("⏰ 大肥鱼定时提醒", rem.label);
  }

  function handleRemoteCommand(cmd) {
    if (!cmd || !cmd.action) return;
    const a = cmd.action;
    if (a === "feed") {
      doFeed(false);
    } else if (a === "drink_water") {
      waterElapsedSec = 0;
      setAction("happy_jump", { lockMs: 3400 });
      showBubble(cmd.text || "💧 助理帮你记了一杯水啦，继续保持水润润～", { durationMs: 6000 });
    } else if (a === "stretch_done") {
      activeSedentarySec = 0;
      setAction("stretch", { lockMs: 3800 });
      showBubble(cmd.text || pickRandom(LINES.stretchDone), { durationMs: 6000 });
    } else if (a === "sleep") {
      doToggleSleep(true);
    } else if (a === "wake") {
      doToggleSleep(false);
    } else if (a === "wander") {
      wanderToWorkspace({ announce: true });
    } else if (a === "go_home") {
      goHomeToNest(0.5, { announce: true });
    } else if (a === "say" && cmd.text) {
      setAction("wave", { lockMs: 3400 });
      showBubble(cmd.text, {
        durationMs: 9000,
        actions: [{ label: "💬 回复", onClick: openAssistantChat }],
      });
    } else {
      setAction("happy_jump", { lockMs: 3200 });
      if (cmd.text) showBubble(cmd.text, { durationMs: 6500 });
    }
    updateVitalsHud();
  }

  // Build unified full-viewport Actor DOM (supports 2D drag, card snapping, throw physics!)
  function buildActorDom() {
    const actor = document.createElement("div");
    actor.className = "dfy-actor";
    actor.title = "点我互动 · 拖拽可把我放到任意任务卡片或屏幕任何地方";

    const scaler = document.createElement("div");
    scaler.className = "dfy-actor-scaler";

    const media = document.createElement("div");
    media.className = "dfy-actor-media";

    const vA = document.createElement("video");
    vA.className = "dfy-video-slot is-front";
    vA.muted = true;
    vA.playsInline = true;
    vA.autoplay = true;
    vA.loop = true;

    const vB = document.createElement("video");
    vB.className = "dfy-video-slot";
    vB.muted = true;
    vB.playsInline = true;
    vB.autoplay = true;
    vB.loop = true;

    const sp = document.createElement("div");
    sp.className = "dfy-sprite-box";

    media.appendChild(vA);
    media.appendChild(vB);
    media.appendChild(sp);

    const hatWrap = document.createElement("div");
    hatWrap.className = "dfy-hat-slot";
    const initFest = resolveActiveFestival(_store.pet.config || DEFAULT_CFG);
    hatWrap.innerHTML = initFest !== "none" ? renderFestivalHatSvg(initFest) : "";
    const hatSvg = hatWrap.firstElementChild || null;
    media.appendChild(hatWrap);

    const fx = document.createElement("div");
    fx.className = "dfy-fx-layer";

    scaler.appendChild(media);
    scaler.appendChild(fx);
    actor.appendChild(scaler);

    // Full-Screen 2D Drag, Card Perch Snap, Throw Physics & Click
    actor.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      e.stopPropagation();
      markUserActive();
      isDragging = true;
      inFlight = false;
      travel = null;
      velX = 0;
      velY = 0;
      dragMoved = false;
      dragHoverCard = null;
      dragStartClientX = e.clientX;
      dragStartClientY = e.clientY;
      dragStartWorldX = worldX;
      dragStartWorldY = worldY;
      dragSamples = [{ x: e.clientX, y: e.clientY, t: performance.now() }];
      try {
        actor.setPointerCapture(e.pointerId);
      } catch {}
    });

    actor.addEventListener("pointermove", (e) => {
      if (!isDragging) return;
      const dx = e.clientX - dragStartClientX;
      const dy = e.clientY - dragStartClientY;
      if (!dragMoved && Math.hypot(dx, dy) > 7) {
        dragMoved = true;
        travel = null;
        perchedCardEl = null;
        perchedCardTitle = "";
        actor.classList.add("is-dragging");
        if (worldLayerEl) worldLayerEl.classList.add("is-dragging-world");
        setAction("drag", { lockMs: 1200 });
        showBubble(pickRandom(LINES.drag), { durationMs: 3200 });
      }
      if (dragMoved) {
        const nowT = performance.now();
        dragSamples.push({ x: e.clientX, y: e.clientY, t: nowT });
        if (dragSamples.length > 6) dragSamples.shift();

        worldX = Math.max(58, Math.min(window.innerWidth - 58, dragStartWorldX + dx));
        worldY = Math.max(92, Math.min(window.innerHeight - 6, dragStartWorldY + dy));
        facingLeft = dx < -2 ? true : dx > 2 ? false : facingLeft;

        // Check if dragging over left nest vs a work card
        const nestR = getNestRect();
        const overNest = Boolean(nestR && worldX >= nestR.left && worldX <= nestR.right + 12);
        if (overNest) {
          locationKind = "nest";
          dragHoverCard = null;
          showPerchGuide(null);
        } else {
          locationKind = "spot";
          dragHoverCard = findDropCardNear(worldX, worldY);
          showPerchGuide(dragHoverCard);
        }
        updateActorTransform();
      }
    });

    const endDrag = (e) => {
      if (!isDragging) return;
      isDragging = false;
      actor.classList.remove("is-dragging");
      if (worldLayerEl) worldLayerEl.classList.remove("is-dragging-world");
      showPerchGuide(null);
      try {
        actor.releasePointerCapture(e.pointerId);
      } catch {}

      if (!dragMoved) {
        doPat();
        return;
      }

      const nestR = getNestRect();
      const overNest = Boolean(nestR && worldX >= nestR.left && worldX <= nestR.right + 16);

      // 1) Dropped back inside left nest -> dock home cleanly!
      if (overNest) {
        const rel = Math.max(0.26, Math.min(0.74, (worldX - nestR.left) / Math.max(120, nestR.width)));
        goHomeToNest(rel);
        return;
      }

      // Auto-enable full-page roaming if user manually dragged her out of nest
      if ((_store.pet.config?.roam_mode || "roam") === "nest") {
        patchBackendConfig({ roam_mode: "roam" }).catch(() => {});
      }

      // 2) Dropped near a Work Card's top edge -> perch right on that card!
      const dropCard = dragHoverCard || findDropCardNear(worldX, worldY);
      dragHoverCard = null;
      if (dropCard && dropCard.el && dropCard.el.isConnected) {
        const r = dropCard.el.getBoundingClientRect();
        const ratio = Math.max(0.16, Math.min(0.86, (worldX - r.left) / Math.max(120, r.width)));
        locationKind = "card";
        perchedCardEl = dropCard.el;
        perchedCardTitle = dropCard.title || "";
        perchOffsetRatio = ratio;
        worldX = r.left + r.width * ratio;
        worldY = r.top + 8;
        updateActorTransform();
        syncPropHighlights();
        setAction("happy_jump", { lockMs: 2400 });
        spawnParticle("✨");
        if (perchedCardTitle) {
          showBubble(formatTpl(pickRandom(LINES.perchDrop), { title: shortTitle(perchedCardTitle, 14) }), {
            durationMs: 5500,
            actions: [
              { label: "📂 打开此卡", onClick: () => openWorkCardByTitle(perchedCardTitle) },
              { label: "🏠 回小窝", onClick: () => goHomeToNest(0.5, { announce: true }) },
            ],
          });
        }
        return;
      }

      // 3) Check if user flicked her hard -> launch gravity throw physics!
      const first = dragSamples[0];
      const last = dragSamples[dragSamples.length - 1];
      const dt = first && last ? Math.max(0.016, (last.t - first.t) / 1000) : 0.05;
      const rawVx = first && last ? (last.x - first.x) / dt : 0;
      const rawVy = first && last ? (last.y - first.y) / dt : 0; // screen Y down is +
      const speed = Math.hypot(rawVx, rawVy);
      if (speed > 460) {
        velX = Math.max(-1100, Math.min(1100, rawVx * 0.68));
        velY = Math.max(-860, Math.min(480, rawVy * 0.62));
        locationKind = "floor";
        inFlight = true;
        ensureRafRunning();
        syncPropHighlights();
        setAction("drag", { lockMs: 2500 });
        return;
      }

      // 4) Gentle drop anywhere in open workspace -> stay docked right at that spot!
      locationKind = worldY >= window.innerHeight - 36 ? "floor" : "spot";
      perchedCardEl = null;
      perchedCardTitle = "";
      updateActorTransform();
      syncPropHighlights();
      setAction("idle", { lockMs: 600 });
      showBubble(pickRandom(LINES.spotDrop), {
        durationMs: 4200,
        actions: [{ label: "🏠 回小窝", onClick: () => goHomeToNest(0.5, { announce: true }) }],
      });
    };

    actor.addEventListener("pointerup", endDrag);
    actor.addEventListener("pointercancel", endDrag);
    actor.addEventListener("click", (e) => {
      e.stopPropagation();
      if (typeof e.stopImmediatePropagation === "function") e.stopImmediatePropagation();
    });

    actorEl = actor;
    scalerEl = scaler;
    mediaEl = media;
    hatSlotEl = hatWrap;
    lastHatTheme = initFest;
    santaHatEl = hatSvg || null;
    videoA = vA;
    videoB = vB;
    activeVideoSlot = "A";
    currentVideoClip = "";
    spriteEl = sp;
    fxLayerEl = fx;

    syncSkinVisibility();
    updateActorTransform();
    return actor;
  }

  function syncSkinVisibility() {
    const skin = effectiveSkin();
    currentSkin = skin;
    if (videoA && videoB && spriteEl) {
      const useVideo = skin === "dsh-pet";
      videoA.style.display = useVideo ? "block" : "none";
      videoB.style.display = useVideo ? "block" : "none";
      spriteEl.style.display = useVideo ? "none" : "block";
      if (mediaEl) mediaEl.classList.toggle("is-skin-wg", !useVideo);
      if (!useVideo) {
        unloadVideoEl(videoA);
        unloadVideoEl(videoB);
        currentVideoClip = "";
      }
    }
    setAction(currentAction);
  }

  function detachDom() {
    clearBubble();
    if (nestStageEl) {
      nestStageEl.classList.remove("dfy-pet-active");
    }
    if (nestHostEl) {
      nestHostEl.remove();
      nestHostEl = null;
    }
    unloadVideoEl(videoA);
    unloadVideoEl(videoB);
    releaseFogSprite();
    if (snowCanvasEl) {
      snowCanvasEl.width = 0;
      snowCanvasEl.height = 0;
      snowW = 0;
      snowH = 0;
    }
    if (wxBackdropEl) {
      wxBackdropEl.remove();
      wxBackdropEl = null;
      lastWxBackdropCls = "";
    }
    document.documentElement.classList.remove("dfy-wx-bg-active");
    if (worldLayerEl) {
      worldLayerEl.remove();
      worldLayerEl = null;
    }
    snowCanvasEl = null;
    snowCtx = null;
    snowFlakes = [];
    perchGuideEl = null;
    nestAwayEl = null;
    actorEl = null;
    scalerEl = null;
    mediaEl = null;
    hatSlotEl = null;
    lastHatTheme = "";
    santaHatEl = null;
    videoA = null;
    videoB = null;
    spriteEl = null;
    fxLayerEl = null;
    vitalsEl = null;
    miniCornerEl = null;
    pomoPillEl = null;
    weatherCardEl = null;
    lastWxCardKey = "";
    sleepBtnEl = null;
    roamBtnEl = null;
    fxToggleBtnEl = null;
    propFoodEl = null;
    propWaterEl = null;
    propBedEl = null;
    nestStageEl = null;
  }

  function mountNestInto(stage) {
    if (nestStageEl === stage && nestHostEl && nestHostEl.isConnected) return;
    anchorDirty = true;
    if (nestStageEl) nestStageEl.classList.remove("dfy-pet-active");
    if (nestHostEl) nestHostEl.remove();

    nestStageEl = stage;
    lastVitalsHtml = "";
    lastMiniHtml = "";
    lastWaterRatioKey = "";
    lastSleepLabel = "";
    lastWxCardKey = "";

    if (!stage) {
      nestHostEl = null;
      vitalsEl = null;
      miniCornerEl = null;
      pomoPillEl = null;
      weatherCardEl = null;
      sleepBtnEl = null;
      roamBtnEl = null;
      fxToggleBtnEl = null;
      nestAwayEl = null;
      propFoodEl = null;
      propWaterEl = null;
      propBedEl = null;
      return;
    }

    stage.classList.add("dfy-pet-active");
    const cfg = _store.pet.config || DEFAULT_CFG;

    const host = document.createElement("div");
    host.className = "dfy-nest-host";

    const hud = document.createElement("div");
    hud.className = "dfy-hud-bar";

    const vPill = document.createElement("button");
    vPill.type = "button";
    vPill.className = "dfy-vitals-pill";
    vPill.title = "点击打开大肥鱼灵宠面板";
    vPill.addEventListener("click", (e) => {
      e.stopPropagation();
      _openSettingsModal && _openSettingsModal("overview");
    });
    vitalsEl = vPill;

    const qBar = document.createElement("div");
    qBar.className = "dfy-quick-bar";
    qBar.addEventListener("click", (e) => e.stopPropagation());

    const makeBtn = (ico, title, fn) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "dfy-qbtn";
      b.textContent = ico;
      b.title = title;
      b.addEventListener("click", (e) => {
        e.stopPropagation();
        fn();
      });
      return b;
    };

    qBar.appendChild(makeBtn("🍚", "投喂大肥鱼干饭", () => doFeed(false)));
    qBar.appendChild(makeBtn("💧", "记录喝一杯水", () => doDrinkWater()));
    roamBtnEl = makeBtn("🦋", "放风去任务卡片上逛逛", () => {
      if (locationKind === "nest") wanderToWorkspace({ announce: true });
      else goHomeToNest(0.5, { announce: true });
    });
    qBar.appendChild(roamBtnEl);
    qBar.appendChild(
      makeBtn("🍅", "开启/取消番茄专注钟", () => {
        if (_store.pomo.phase === "idle") startPomodoro("focus");
        else stopPomodoro();
      })
    );
    qBar.appendChild(makeBtn("💰", "掏钱袋看各引擎剩余额度", () => doCheckQuotaPouch(false)));
    sleepBtnEl = makeBtn("💤", "哄大肥鱼小憩", () => doToggleSleep());
    qBar.appendChild(sleepBtnEl);
    fxToggleBtnEl = makeBtn("✨", "关闭满屏飘落特效（红包/雪花/雨滴等）", () => {
      const curOn = (_store.pet.config?.fullscreen_fx_enabled ?? true) !== false;
      const nextOn = !curOn;
      if (!nextOn && _store.weatherPreview) _store.weatherPreview = "";
      patchBackendConfig({ fullscreen_fx_enabled: nextOn })
        .then(() => {
          _toastFn?.(nextOn ? "✨ 已开启满屏飘落特效" : "🚫 已关闭满屏飘落特效（保留头饰与天气卡片）");
        })
        .catch(() => {});
    });
    qBar.appendChild(fxToggleBtnEl);
    qBar.appendChild(makeBtn("⚙️", "灵宠设置与定时提醒", () => _openSettingsModal && _openSettingsModal("settings")));

    hud.appendChild(vPill);
    hud.appendChild(qBar);
    host.appendChild(hud);

    const mini = document.createElement("button");
    mini.type = "button";
    mini.className = "dfy-mini-corner";
    mini.title = "悬停展开快捷栏 · 点击打开灵宠面板";
    mini.addEventListener("click", (e) => {
      e.stopPropagation();
      _openSettingsModal && _openSettingsModal("overview");
    });
    host.appendChild(mini);
    miniCornerEl = mini;

    const pomoPill = document.createElement("div");
    pomoPill.className = "dfy-pomo-pill";
    pomoPill.style.display = "none";
    const pomoTxt = document.createElement("span");
    pomoTxt.className = "dfy-pomo-txt";
    const pomoStop = document.createElement("button");
    pomoStop.type = "button";
    pomoStop.className = "dfy-pomo-stop";
    pomoStop.textContent = "×";
    pomoStop.title = "结束本次番茄钟";
    pomoStop.addEventListener("click", (e) => {
      e.stopPropagation();
      stopPomodoro();
    });
    pomoPill.appendChild(pomoTxt);
    pomoPill.appendChild(pomoStop);
    host.appendChild(pomoPill);
    pomoPillEl = pomoPill;

    // Standalone live weather card docked cleanly at top-right of the left mascot sidebar
    const wxCard = document.createElement("aside");
    wxCard.className = "dfy-wx-widget";
    wxCard.setAttribute("aria-label", "实时天气");
    wxCard.style.display = "none";
    wxCard.addEventListener("pointerdown", (e) => e.stopPropagation());
    wxCard.addEventListener("click", (e) => {
      e.stopPropagation();
      if (wxCollapsed) {
        setWxCollapsedState(false);
        return;
      }
      const target = e.target instanceof Element ? e.target.closest("[data-wx-act]") : null;
      if (!target) return;
      const act = target.getAttribute("data-wx-act");
      if (act === "toggle-detail") {
        wxExpanded = !wxExpanded;
        updateWeatherCardDom();
      } else if (act === "refresh") {
        if (wxRefreshing) return;
        wxRefreshing = true;
        updateWeatherCardDom();
        fetchWeather(true).finally(() => {
          wxRefreshing = false;
          updateWeatherCardDom();
          _toastFn?.("🌤️ 天气已更新");
        });
      } else if (act === "collapse") {
        setWxCollapsedState(true);
      } else if (act === "report") {
        doReportWeather(false);
      } else if (act === "city") {
        _openSettingsModal && _openSettingsModal("reminders");
      } else if (act === "preview") {
        const pvMode = target.getAttribute("data-wx-pv") || "";
        setWeatherPreview(_store.weatherPreview === pvMode ? "" : pvMode);
      }
    });
    host.appendChild(wxCard);
    weatherCardEl = wxCard;

    const dots = document.createElement("div");
    dots.className = "dfy-ambient-dots";
    [
      { left: "16%", top: "14%", delay: "0s" },
      { left: "78%", top: "18%", delay: "1.4s" },
      { left: "44%", top: "9%", delay: "2.7s" },
      { left: "84%", top: "42%", delay: "0.8s" },
    ].forEach((pt) => {
      const dot = document.createElement("span");
      dot.className = "dfy-ambient-dot";
      dot.style.left = pt.left;
      dot.style.top = pt.top;
      dot.style.animationDelay = pt.delay;
      dots.appendChild(dot);
    });
    host.appendChild(dots);

    const floor = document.createElement("div");
    floor.className = "dfy-nest-floor";
    host.appendChild(floor);

    // 3 bespoke SVG props remain permanently interactive in the nest
    const propsBar = document.createElement("div");
    propsBar.className = "dfy-nest-props";
    const makeSvgProp = (cls, svgHtml, lbl, title, fn) => {
      const p = document.createElement("button");
      p.type = "button";
      p.className = `dfy-prop ${cls}`;
      p.title = title;
      p.innerHTML = `${svgHtml}<span class="dfy-prop-lbl">${lbl}</span>`;
      p.addEventListener("click", (e) => {
        e.stopPropagation();
        fn();
      });
      return p;
    };
    const dToday = _store.pet.daily || DEFAULT_PET_STATE.daily;
    const wGoal = Math.max(1, Number(cfg.water_goal || 8));
    propFoodEl = makeSvgProp("dfy-prop-food", renderBowlSvg(), "饭碗", "点青花饭碗喊大肥鱼跑过来干饭", () => doFeed(false));
    propWaterEl = makeSvgProp(
      "dfy-prop-water",
      renderWaterCupSvg((dToday.water_today || 0) / wGoal),
      `${dToday.water_today || 0}/${wGoal}`,
      "点动态水位水杯记录喝一杯水",
      () => doDrinkWater()
    );
    propBedEl = makeSvgProp("dfy-prop-bed", renderBedCushionSvg(), "小窝", "点蓝白小坐垫让大肥鱼走过去躺平休息", () => doToggleSleep());
    propsBar.appendChild(propFoodEl);
    propsBar.appendChild(propWaterEl);
    propsBar.appendChild(propBedEl);
    host.appendChild(propsBar);

    // Subtle away recall bar (shown only while DaFeiYu is roaming outside the left nest)
    const away = document.createElement("div");
    away.className = "dfy-nest-away";
    away.innerHTML = `<div class="dfy-nest-away-txt">🦋 正在工作区溜达</div>`;
    const backBtn = document.createElement("button");
    backBtn.type = "button";
    backBtn.className = "btn btn-xs btn-primary";
    backBtn.textContent = "🏠 喊回小窝";
    backBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      goHomeToNest(0.5, { announce: true });
    });
    away.appendChild(backBtn);
    host.appendChild(away);
    nestAwayEl = away;

    stage.appendChild(host);
    nestHostEl = host;
    syncDayAmbience();
    syncPropHighlights();
    updateWeatherCardDom();
  }

  function mountDom() {
    const cfg = _store.pet.config || DEFAULT_CFG;
    if (_store.undercover && cfg.hide_in_undercover !== false) {
      detachDom();
      return;
    }

    const stage = document.querySelector(".mascot-rail .mascot-stage");
    const isNestOnly = cfg.roam_mode === "nest";

    if (isNestOnly && !stage) {
      detachDom();
      return;
    }

    mountNestInto(stage);

    if (worldLayerEl && worldLayerEl.isConnected) {
      if (currentSkin !== effectiveSkin()) syncSkinVisibility();
      if (isNestOnly && locationKind !== "nest" && !travel) {
        goHomeToNest(0.5);
      }
      syncPropHighlights();
      return;
    }

    // Create lightweight full-page weather atmosphere backdrop once (behind #root, yields to wallpaper-studio)
    if (!wxBackdropEl || !wxBackdropEl.isConnected) {
      const bg = document.createElement("div");
      bg.className = "dfy-wx-backdrop";
      bg.setAttribute("aria-hidden", "true");
      document.body.insertBefore(bg, document.body.firstChild);
      wxBackdropEl = bg;
      lastWxBackdropCls = "dfy-wx-backdrop";
    }
    syncWeatherBackdrop();

    // Create unified full-viewport world layer once
    const layer = document.createElement("div");
    layer.className = "dfy-world-layer";

    const snowCanvas = document.createElement("canvas");
    snowCanvas.className = "dfy-snow-canvas";
    layer.appendChild(snowCanvas);
    snowCanvasEl = snowCanvas;
    initSnowField(true);

    const guide = document.createElement("div");
    guide.className = "dfy-perch-guide";
    guide.innerHTML = `<span class="dfy-perch-guide-tag">✨ 松手坐到卡片上</span>`;
    layer.appendChild(guide);
    perchGuideEl = guide;

    const homePt = getNestPoint(0.5);
    worldX = homePt.x;
    worldY = homePt.y;
    locationKind = getNestRect() ? "nest" : "floor";
    nestRelX = 0.5;

    layer.appendChild(buildActorDom());
    document.body.appendChild(layer);
    worldLayerEl = layer;

    updateVitalsHud();
    syncPropHighlights();
    preloadHotClips();

    // Initial gentle greeting shortly after first mount
    window.setTimeout(() => {
      if (!destroyed && actorEl && !bubbleEl && !_store.pet.vitals?.sleeping) {
        const cfgNow = _store.pet.config || DEFAULT_CFG;
        const activeFest = resolveActiveFestival(cfgNow);
        const festLines = activeFest !== "none" ? LINES.festivals?.[activeFest] : null;
        const greet = festLines ? pickRandom(festLines) : pickTimeGreeting();
        const festMeta = FESTIVAL_MAP[activeFest];
        setAction("wave", { lockMs: 3200 });
        showBubble(greet, {
          durationMs: 7800,
          actions: [
            ...(activeFest === "christmas"
              ? [{ label: "🎄 装点圣诞树", onClick: () => doFestivalEasterEgg("christmas") }]
              : festMeta
                ? [{ label: `${festMeta.icon} ${festMeta.label}彩蛋`, onClick: () => doFestivalEasterEgg(activeFest) }]
                : []),
            { label: "🦋 去卡片逛逛", onClick: () => wanderToWorkspace({ announce: true }) },
            { label: "🍚 喂口饭", onClick: () => doFeed(false) },
          ],
        });
      }
    }, 1200);
  }

  function doFestivalEasterEgg(themeOverride = "") {
    travel = null;
    const cfg = _store.pet.config || DEFAULT_CFG;
    const fest = themeOverride || resolveActiveFestival(cfg);
    if (fest === "christmas") {
      setAction("christmas_tree", { lockMs: 5200 });
      spawnParticle("🎄");
      spawnParticle("❄️");
      showBubble(pickRandom(LINES.festivals.christmas), { durationMs: 6800 });
      return;
    }
    const meta = FESTIVAL_MAP[fest];
    if (!meta) {
      setAction("happy_jump", { lockMs: 3400 });
      spawnParticle("✨");
      showBubble("今天是自在日常模式～想随时换套节日装扮，点灵宠面板「外观与皮肤」就能挑哦 🎀", { durationMs: 6000 });
      return;
    }
    const poseMap = {
      spring_festival: "bal_jingle",
      sakura: "dance",
      mid_autumn: "hum",
      halloween: "water_gun",
      birthday: "work_celebrate",
    };
    setAction(poseMap[fest] || "happy_jump", { lockMs: 4400 });
    spawnParticle(meta.icon);
    spawnParticle(meta.particle || "✨");
    triggerPopAnim();
    const lines = LINES.festivals?.[fest] || LINES.pat;
    showBubble(pickRandom(lines), { durationMs: 6800 });
  }

  function doChristmasTree() {
    doFestivalEasterEgg("christmas");
  }

  // =========================================================================
  // 1-Second Living Brain Tick (Autonomy, Reminders, Agent Sync)
  // =========================================================================
  function brainTick() {
    if (destroyed || document.visibilityState !== "visible") return;
    const cfg = _store.pet.config || DEFAULT_CFG;
    if (_store.undercover && cfg.hide_in_undercover !== false) return;
    if (!actorEl) {
      mountDom();
      return;
    }
    const stageNow = document.querySelector(".mascot-rail .mascot-stage");
    if (stageNow && (!nestHostEl || !nestHostEl.isConnected || nestStageEl !== stageNow)) {
      mountDom();
    } else if (!stageNow && nestHostEl) {
      mountNestInto(null);
    }
    const now = Date.now();
    const v = _store.pet.vitals || DEFAULT_PET_STATE.vitals;
    const ag = _store.agentStats;

    // Auto Eco-Idle after 2 minutes without user input (freezes video on crisp frame + 0fps rAF)
    const wantEco =
      now - lastUserActivityTs >= ECO_IDLE_MS &&
      !inFlight &&
      !travel &&
      !isDragging &&
      !bubbleEl &&
      _store.pomo.phase === "idle";
    setEcoIdle(wantEco);
    if (!ecoIdle) {
      ensureFrontVideoAlive();
      ensureRafRunning();
    }

    // 1. Handle queued action transitions when lock expires
    if (queuedNextAction && now >= actionLockedUntil) {
      const nxt = queuedNextAction;
      queuedNextAction = null;
      setAction(nxt.key, { lockMs: nxt.lockMs || 0 });
      return;
    }

    // 1b. Pomodoro Focus / Break countdown tick
    if (_store.pomo.phase !== "idle") {
      _store.pomo.remainingSec = Math.max(0, _store.pomo.remainingSec - 1);
      updatePomoPillDom();
      if (_store.pomo.remainingSec === 0) {
        const finishedPhase = _store.pomo.phase;
        _store.pomo = { phase: "idle", remainingSec: 0, totalSec: 0 };
        updatePomoPillDom();
        emitStore();
        if (finishedPhase === "focus") {
          const workM = Number(cfg.pomodoro_work_min || 25);
          const brkM = Number(cfg.pomodoro_break_min || 5);
          postBackendAction("pomodoro_done", "", "ui");
          setAction("stretch", { lockMs: 4000, nextAction: { key: "work_celebrate", lockMs: 3600 } });
          const msg = formatTpl(pickRandom(LINES.pomoDone), { min: workM, brk: brkM });
          showBubble(msg, {
            durationMs: 28000,
            isAlert: true,
            actions: [
              { label: `☕ 开始 ${brkM} 分钟休息`, primary: true, onClick: () => startPomodoro("break") },
              { label: "⏭️ 先不休", onClick: () => setAction("wave", { lockMs: 2400 }) },
            ],
          });
          fireReminderChimeAndDesktop("🍅 番茄专注完成！", msg);
          return;
        } else {
          setAction("wave", { lockMs: 3600 });
          const msg = pickRandom(LINES.pomoBreakDone);
          showBubble(msg, {
            durationMs: 18000,
            isAlert: true,
            actions: [{ label: "🍅 再开一轮专注", primary: true, onClick: () => startPomodoro("focus") }],
          });
          fireReminderChimeAndDesktop("✨ 番茄休息结束", msg);
          return;
        }
      } else if (_store.pomo.phase === "focus") {
        // Keep calm coding/thinking pose during focus and silence random chatter
        if (currentAction !== "coding" && currentAction !== "work_think" && now >= actionLockedUntil) {
          setAction("coding");
        }
        if (_store.pomo.remainingSec % 15 === 0) emitStore();
      }
    }

    // 2. Sedentary & Water Timers (only count when user recently active within 6 min)
    const userActiveRecently = now - lastUserActivityTs < 6 * 60 * 1000;
    if (userActiveRecently) {
      activeSedentarySec += 1;
    } else if (now - lastUserActivityTs > 8 * 60 * 1000) {
      // User actually stepped away for > 8 min -> auto reset sedentary timer
      activeSedentarySec = 0;
    }
    waterElapsedSec += 1;

    const sedLimit = Number(cfg.sedentary_minutes || 0) * 60;
    if (sedLimit > 0 && activeSedentarySec >= sedLimit && activeAlertKind !== "sedentary") {
      activeSedentarySec = 0;
      if (!v.sleeping || !cfg.quiet_when_sleeping) {
        triggerSedentaryReminder(false);
        return;
      }
    }

    const waterLimit = Number(cfg.water_minutes || 0) * 60;
    if (waterLimit > 0 && waterElapsedSec >= waterLimit && activeAlertKind !== "water") {
      waterElapsedSec = 0;
      if (!v.sleeping || !cfg.quiet_when_sleeping) {
        triggerWaterReminder(false);
        return;
      }
    }

    // 3. Custom Scheduled Reminders (every 15s)
    if (now - lastCustomRemCheckTs >= 15_000) {
      lastCustomRemCheckTs = now;
      const hhmm = nowHHMM();
      const today = nowDateStr();
      const fullKey = `${today} ${hhmm}`;
      for (const rem of _store.pet.reminders || []) {
        if (!rem || !rem.enabled) continue;
        if (rem.kind === "daily" && rem.time === hhmm && rem.last_fired_key !== fullKey) {
          rem.last_fired_key = fullKey;
          patchBackendReminder(rem.id, { last_fired_key: fullKey }).catch(() => {});
          triggerCustomReminder(rem);
          return;
        }
        if (rem.kind === "once" && rem.time === fullKey && rem.last_fired_key !== fullKey) {
          rem.last_fired_key = fullKey;
          rem.enabled = false;
          patchBackendReminder(rem.id, { enabled: false, last_fired_key: fullKey }).catch(() => {});
          triggerCustomReminder(rem);
          return;
        }
        if (rem.kind === "interval" && Number(rem.every_minutes) >= 5) {
          const lastT = intervalLastFire.get(rem.id) || (rem.created_at ? rem.created_at * 1000 : now);
          if (!intervalLastFire.has(rem.id)) intervalLastFire.set(rem.id, now);
          if (now - lastT >= Number(rem.every_minutes) * 60 * 1000) {
            intervalLastFire.set(rem.id, now);
            triggerCustomReminder(rem);
            return;
          }
        }
      }
    }

    // 4. Sleeping quiet behavior
    if (v.sleeping) {
      if (currentAction !== "sleep_start" && currentAction !== "sleep_loop" && now >= actionLockedUntil) {
        setAction("sleep_loop");
      }
      if (now - lastSleepZzzTs > 3600) {
        lastSleepZzzTs = now;
        spawnParticle("Zzz");
      }
      return;
    }

    if (isDragging || now < actionLockedUntil) return;

    // 5. Swarmunity Agent Live Reactions (with exact session title + click-to-open card!)
    const curMap = ag.sessionsMap || {};
    let finishedTitle = "";
    for (const [wid, prev] of Object.entries(prevSessionsMap)) {
      const nowItem = curMap[wid];
      if (prev && prev.running && nowItem && !nowItem.running && !nowItem.error) {
        finishedTitle = nowItem.title || prev.title || "";
        break;
      }
    }
    prevSessionsMap = curMap;

    if (finishedTitle) {
      travel = null;
      postBackendAction("task_completed", finishedTitle, "ui_silent");
      const showDone = () => {
        setAction("work_celebrate", { lockMs: 4400 });
        showBubble(formatTpl(pickRandom(LINES.agentCelebrateNamed), { title: shortTitle(finishedTitle, 16) }), {
          durationMs: 11000,
          actions: [{ label: `📂 打开任务`, primary: true, onClick: () => openWorkCardByTitle(finishedTitle) }],
        });
      };
      const targetCard = (cfg.roam_mode || "roam") === "roam" ? findWorkCardByTitle(finishedTitle) : null;
      if (targetCard) visitCard(targetCard, { announce: false, onArrive: showDone });
      else showDone();
      return;
    }

    if (ag.error > 0 && now - errorNotifiedAt > 120_000) {
      errorNotifiedAt = now;
      travel = null;
      const errTitle = ag.errorTitle || "";
      const showErr = () => {
        setAction("work_error", { lockMs: 4200 });
        const msg = errTitle
          ? formatTpl(pickRandom(LINES.agentErrorNamed), { title: shortTitle(errTitle, 16) })
          : pickRandom(LINES.agentError);
        showBubble(msg, {
          durationMs: 12000,
          isAlert: true,
          actions: errTitle ? [{ label: "🔧 查看报错", primary: true, onClick: () => openWorkCardByTitle(errTitle) }] : [],
        });
      };
      const errCard = (cfg.roam_mode || "roam") === "roam" && errTitle ? findWorkCardByTitle(errTitle) : null;
      if (errCard) visitCard(errCard, { announce: false, onArrive: showErr });
      else showErr();
      return;
    }

    if (ag.waiting > 0 && ag.waitingMaxSec >= 120 && now - waitingNotifiedAt > 180_000) {
      waitingNotifiedAt = now;
      travel = null;
      const wTitle = ag.waitingTopTitle || "";
      const wMin = Math.max(2, Math.round(ag.waitingMaxSec / 60));
      const showWait = () => {
        setAction("work_wait", { lockMs: 5000 });
        const msg = wTitle
          ? formatTpl(pickRandom(LINES.agentWaitingNamed), { title: shortTitle(wTitle, 16), min: wMin })
          : formatTpl(pickRandom(LINES.agentWaiting), { n: ag.waiting });
        showBubble(msg, {
          durationMs: 12000,
          actions: wTitle ? [{ label: "📂 去回复", primary: true, onClick: () => openWorkCardByTitle(wTitle) }] : [],
        });
      };
      const wCard = (cfg.roam_mode || "roam") === "roam" && wTitle ? findWorkCardByTitle(wTitle) : null;
      if (wCard) visitCard(wCard, { announce: false, onArrive: showWait });
      else showWait();
      return;
    }

    // Quota low auto-warning (at most once every 30 min)
    if (_store.quota && _store.quota.lowAlert && now - quotaLowAlertedAt > 30 * 60 * 1000) {
      quotaLowAlertedAt = now;
      doCheckQuotaPouch(true);
      return;
    }

    // Suppress idle autonomous chatter during Pomodoro focus
    if (_store.pomo.phase === "focus") return;

    // Auto evening wrap-up bubble once after 18:30 if user had activity today
    const curHour = new Date().getHours();
    const curMin = new Date().getMinutes();
    const dToday = _store.pet.daily || DEFAULT_PET_STATE.daily;
    if (
      curHour >= 18 &&
      (curHour > 18 || curMin >= 30) &&
      !dToday.evening_recap_shown &&
      (dToday.water_today > 0 || dToday.tasks_completed_today > 0 || dToday.pomodoro_today > 0)
    ) {
      dToday.evening_recap_shown = true;
      postBackendAction("mark_evening_recap", "", "ui_silent");
      fetchDailyRecap().then((rec) => {
        if (!rec || destroyed) return;
        setAction("curtsy", { lockMs: 3800 });
        showBubble(
          `🌙 今日收工小结：完成 ${rec.tasks_completed_today} 个任务 · ${rec.pomodoro_today} 轮番茄 · 喝水 ${rec.water_today}/${rec.water_goal} 杯！`,
          {
            durationMs: 14000,
            actions: [{ label: "📊 看完整小结", primary: true, onClick: () => _openSettingsModal?.("overview") }],
          }
        );
      });
      return;
    }

    // Skip autonomous clip switching while in Eco-Idle to avoid churning VP9 decoders over hours
    if (ecoIdle) return;

    // 6. Autonomous Living Decisions (every 45~75s to keep Chrome video decoder pool lean over long sessions)
    if (now - lastAutoDecisionTs >= 45_000) {
      lastAutoDecisionTs = now + Math.floor(Math.random() * 30_000);
      syncDayAmbience();

      // Late-night auto sleep if energy is low
      const hour = new Date().getHours();
      if ((v.energy < 22 || (hour >= 23 && v.energy < 45)) && ag.running === 0) {
        doToggleSleep(true);
        return;
      }

      // Autonomous eating when hungry OR once during mealtime window
      const mealSlot =
        hour >= 8 && hour < 10 ? `b-${nowDateStr()}` :
        hour >= 12 && hour < 14 ? `l-${nowDateStr()}` :
        hour >= 18 && hour < 20 ? `d-${nowDateStr()}` : "";
      if (v.hunger < 40 || (mealSlot && _store.lastMealSlot !== mealSlot && v.hunger < 80)) {
        if (mealSlot) _store.lastMealSlot = mealSlot;
        doFeed(true);
        return;
      }

      // When Agents are actively running, hop over to perch on the running card & supervise!
      if (ag.running > 0) {
        const eatTok = Math.random() < 0.25;
        const workAct = eatTok ? "eat_token" : pickRandom(["coding", "work_busy", "work_think"]);
        const runTitle = (ag.runningTitles && ag.runningTitles[0]) || "";
        const allowRoam = (cfg.roam_mode || "roam") === "roam";
        const runCard = allowRoam && runTitle ? findWorkCardByTitle(runTitle) : null;

        const doWorkPose = () => {
          setAction(workAct, { lockMs: 7000 });
          if (now - lastAutoBubbleTs > 220_000) {
            lastAutoBubbleTs = now;
            const msg = eatTok && runTitle
              ? formatTpl(pickRandom(LINES.eatToken), { title: shortTitle(runTitle, 14) })
              : runTitle
                ? formatTpl(pickRandom(LINES.agentWorkingNamed), { title: shortTitle(runTitle, 14) })
                : formatTpl(pickRandom(LINES.agentWorking), { n: ag.running });
            showBubble(msg, {
              durationMs: 6500,
              actions: runTitle ? [{ label: "📂 查看进度", onClick: () => openWorkCardByTitle(runTitle) }] : [],
            });
          }
        };

        if (runCard && perchedCardEl !== runCard.el && Math.random() < 0.65) {
          visitCard(runCard, { announce: false, onArrive: doWorkPose });
        } else {
          doWorkPose();
        }
        return;
      }

      // Free autonomous life: stroll nest, hop onto task cards, play MIT eggs, return home, or idle!
      const allowRoam = (cfg.roam_mode || "roam") === "roam";
      const roll = Math.random();
      if (allowRoam && roll < 0.26) {
        // Venture out to perch on a visible task card (or hop to another card / return home)
        if (locationKind !== "nest" && Math.random() < 0.35 && getNestRect()) {
          goHomeToNest(0.32 + Math.random() * 0.36);
        } else {
          wanderToWorkspace({ announce: Math.random() < 0.35 });
        }
      } else if (roll < 0.44) {
        // Local horizontal patrol (inside nest, along perched card top border, or screen bottom)
        if (locationKind === "nest") {
          const nextRel = 0.28 + Math.random() * 0.44;
          const pt = getNestPoint(nextRel);
          startTravelTo({ x: pt.x, y: pt.y, destKind: "nest", destNestRelX: nextRel });
        } else if (locationKind === "card" && perchedCardEl && perchedCardEl.isConnected) {
          const r = perchedCardEl.getBoundingClientRect();
          const nextRatio = 0.22 + Math.random() * 0.64;
          startTravelTo({
            x: r.left + r.width * nextRatio,
            y: r.top + 8,
            destKind: "card",
            destCardEl: perchedCardEl,
            destCardTitle: perchedCardTitle,
            destPerchRatio: nextRatio,
          });
        } else if (allowRoam) {
          const nestR = getNestRect();
          const minX = nestR ? Math.min(window.innerWidth - 160, nestR.right + 80) : 90;
          const tx = minX + Math.random() * Math.max(80, window.innerWidth - minX - 90);
          startTravelTo({ x: tx, y: window.innerHeight - 10, destKind: "floor" });
        }
      } else if (roll < 0.6) {
        setAction(pickRandom(["look_around", "bubbles", "hum", "curtsy"]), { lockMs: 3800 });
      } else if (roll < 0.76) {
        const activeFest = resolveActiveFestival(cfg);
        const eggPool = activeFest === "christmas"
          ? ["rubik", "pet_cat", "dance", "violin", "christmas_tree"]
          : ["rubik", "pet_cat", "dance", "violin"];
        const egg = pickRandom(eggPool);
        setAction(egg, { lockMs: 4600 });
        if (!bubbleEl && Math.random() < 0.45) {
          const line =
            egg === "christmas_tree"
              ? pickRandom(LINES.festivals.christmas)
              : activeFest !== "none" && Math.random() < 0.38
                ? pickRandom(LINES.festivals[activeFest])
                : LINES.eggLines && LINES.eggLines[egg];
          if (line) showBubble(line, { durationMs: 5500 });
        }
      } else if (roll < 0.83 && v.energy < 55) {
        setAction("yawn", { lockMs: 3600 });
      } else if (roll < 0.88) {
        setAction("eat_snack_caught", { lockMs: 3800 });
      } else {
        setAction("idle");
      }

      // Occasional spontaneous bubble chat (every 3.5~5.5 min)
      if (!bubbleEl && now - lastAutoBubbleTs > 210_000 + Math.random() * 120_000) {
        lastAutoBubbleTs = now;
        showBubble(pickTimeGreeting(), {
          durationMs: 7500,
          actions: [
            { label: "🍚 喂口饭", onClick: () => doFeed(false) },
            { label: "💬 聊两句", onClick: openAssistantChat },
          ],
        });
      }
    }
  }

  // =========================================================================
  // Smooth Animation Frame Loop (Roam Movement + whale-girl Sprite Stepper)
  // =========================================================================
  function rafLoop(ts) {
    rafId = 0;
    if (destroyed || document.visibilityState !== "visible" || ecoIdle) {
      lastRafTs = ts;
      return;
    }

    const dtMs = Math.min(80, Math.max(0, ts - lastRafTs));
    lastRafTs = ts;

    // -1. Full-page gentle festival/weather particles (1x DPR, 30fps, 0x0 auto-free when idle)
    stepFullPageSnow(dtMs / 1000, ts / 1000, ts);

    // 0. 2D Throw & Bounce Physics (with mid-air Work Card landing!)
    if (inFlight && !isDragging && actorEl) {
      const dtSec = dtMs / 1000;
      const GRAVITY = 1580; // screen Y down is +
      const prevY = worldY;
      velY += GRAVITY * dtSec;
      worldX += velX * dtSec;
      worldY += velY * dtSec;
      let hitHard = false;

      const minX = 68;
      const maxX = Math.max(160, window.innerWidth - 68);
      if (worldX < minX) {
        worldX = minX;
        if (Math.abs(velX) > 220) hitHard = true;
        velX = Math.abs(velX) * 0.55;
        facingLeft = false;
      } else if (worldX > maxX) {
        worldX = maxX;
        if (Math.abs(velX) > 220) hitHard = true;
        velX = -Math.abs(velX) * 0.55;
        facingLeft = true;
      }

      if (worldY < 96) {
        worldY = 96;
        velY = Math.abs(velY) * 0.4;
      }

      // Catch and perch on a Work Card if falling onto its top edge!
      if (velY > 0) {
        const cards = findVisibleWorkCards();
        for (const c of cards) {
          const r = c.rect;
          if (worldX >= r.left + 12 && worldX <= r.right - 12 && prevY <= r.top + 10 && worldY >= r.top + 4) {
            worldY = r.top + 8;
            velX = 0;
            velY = 0;
            inFlight = false;
            locationKind = "card";
            perchedCardEl = c.el;
            perchedCardTitle = c.title || "";
            perchOffsetRatio = Math.max(0.16, Math.min(0.84, (worldX - r.left) / Math.max(120, r.width)));
            syncPropHighlights();
            setAction("dizzy", { lockMs: 2800 });
            spawnParticle("💫");
            updateActorTransform();
            break;
          }
        }
      }

      const floorY = window.innerHeight - 8;
      if (inFlight && worldY >= floorY) {
        worldY = floorY;
        if (Math.abs(velY) > 360) {
          velY = -Math.abs(velY) * 0.36;
          velX *= 0.66;
          hitHard = true;
        } else {
          velY = 0;
          velX = 0;
          inFlight = false;
          locationKind = "floor";
          syncPropHighlights();
          setAction("idle", { lockMs: 600 });
        }
      }

      if (hitHard) {
        setAction("dizzy", { lockMs: 3600 });
        spawnParticle("💫");
        if (!bubbleEl) showBubble(pickRandom(LINES.dizzy), { durationMs: 4200 });
      }
      updateActorTransform();
    }

    // 1. Smooth 2D Travel (Nest <-> Task Card <-> Floor)
    if (travel && !isDragging && !inFlight && actorEl) {
      travel.elapsed += dtMs / 1000;
      // Dynamically follow moving target card while flying to it
      if (travel.destKind === "card" && travel.destCardEl && travel.destCardEl.isConnected) {
        const r = travel.destCardEl.getBoundingClientRect();
        travel.endX = Math.max(68, Math.min(window.innerWidth - 68, r.left + r.width * travel.destPerchRatio));
        travel.endY = Math.max(94, Math.min(window.innerHeight - 20, r.top + 8));
      } else if (travel.destKind === "nest") {
        const pt = getNestPoint(travel.destNestRelX);
        travel.endX = pt.x;
        travel.endY = pt.y;
      }

      const t = Math.min(1, travel.elapsed / Math.max(0.1, travel.durSec));
      const ease = t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
      worldX = travel.startX + (travel.endX - travel.startX) * ease;
      worldY = travel.startY + (travel.endY - travel.startY) * ease - Math.sin(t * Math.PI) * travel.arcH;
      facingLeft = travel.endX < travel.startX;

      if (t >= 1) {
        const fin = travel;
        travel = null;
        worldX = fin.endX;
        worldY = fin.endY;
        locationKind = fin.destKind;
        nestRelX = fin.destNestRelX;
        perchedCardEl = fin.destCardEl;
        perchedCardTitle = fin.destCardTitle;
        perchOffsetRatio = fin.destPerchRatio;
        anchorDirty = true;
        syncPropHighlights();
        updateActorTransform();
        if (fin.onArrive) fin.onArrive();
        else setAction("idle");
      } else {
        updateActorTransform();
      }
    } else if (!isDragging && !inFlight && actorEl) {
      // 1b. Event-driven anchor tracking: 0 layout reads while idle in nest; tracks resize/scroll immediately!
      if (locationKind === "nest") {
        if (anchorDirty) {
          anchorDirty = false;
          const pt = getNestPoint(nestRelX);
          if (Math.abs(pt.x - worldX) > 0.5 || Math.abs(pt.y - worldY) > 0.5) {
            worldX = pt.x;
            worldY = pt.y;
            updateActorTransform();
          }
        }
      } else if (locationKind === "card") {
        if (!perchedCardEl || !perchedCardEl.isConnected) {
          perchedCardEl = null;
          perchedCardTitle = "";
          goHomeToNest(0.5);
        } else if (anchorDirty || ts - lastCardCheckTs >= 450) {
          anchorDirty = false;
          lastCardCheckTs = ts;
          const r = perchedCardEl.getBoundingClientRect();
          if (r.width < 100 || r.top < 62 || r.top > window.innerHeight - 12) {
            // Card scrolled out of viewport -> gracefully fly back home!
            perchedCardEl = null;
            perchedCardTitle = "";
            goHomeToNest(0.5);
          } else {
            const nx = Math.max(62, Math.min(window.innerWidth - 62, r.left + r.width * perchOffsetRatio));
            const ny = r.top + 8;
            if (Math.abs(nx - worldX) > 0.5 || Math.abs(ny - worldY) > 0.5) {
              worldX = nx;
              worldY = ny;
              updateActorTransform();
            }
          }
        }
      } else if (locationKind === "floor") {
        if (anchorDirty) {
          anchorDirty = false;
          const ny = window.innerHeight - 10;
          const nx = Math.max(68, Math.min(window.innerWidth - 68, worldX));
          if (Math.abs(nx - worldX) > 0.5 || Math.abs(ny - worldY) > 0.5) {
            worldX = nx;
            worldY = ny;
            updateActorTransform();
          }
        }
      }
    }

    // 2. Sprite frame stepper for whale-girl skin
    if (currentSkin === "whale-girl" && spriteEl) {
      const spec = WHALE_GIRL_SPRITES[spriteStateName] || WHALE_GIRL_SPRITES.idle;
      if (spec.frames > 1) {
        if (spec.playback === "blink" && spriteFrameIdx === 0 && spriteBlinkWait > 0) {
          spriteBlinkWait -= dtMs;
        } else {
          const frameDur =
            Array.isArray(spec.frameMs) && spec.frameMs[spriteFrameIdx]
              ? spec.frameMs[spriteFrameIdx]
              : 1000 / Math.max(1, spec.fps || 3);
          spriteFrameAcc += dtMs;
          if (spriteFrameAcc >= frameDur) {
            spriteFrameAcc = 0;
            if (spec.playback === "pingpong") {
              let next = spriteFrameIdx + spritePingDir;
              if (next >= spec.frames) {
                spritePingDir = -1;
                next = Math.max(0, spec.frames - 2);
              } else if (next < 0) {
                spritePingDir = 1;
                next = Math.min(spec.frames - 1, 1);
              }
              spriteFrameIdx = next;
            } else if (spec.playback === "once") {
              if (spriteFrameIdx < spec.frames - 1) spriteFrameIdx += 1;
            } else {
              spriteFrameIdx = (spriteFrameIdx + 1) % spec.frames;
              if (spec.playback === "blink" && spriteFrameIdx === 0) {
                spriteBlinkWait = 2400 + Math.random() * 2600;
              }
            }
            const pct = spec.frames > 1 ? (spriteFrameIdx / (spec.frames - 1)) * 100 : 0;
            spriteEl.style.backgroundPosition = `${pct}% 0%`;
          }
        }
      }
    }

    // Only schedule next frame when something actually needs per-frame updates (0% CPU when idle!)
    if (needsRafLoop()) {
      rafId = requestAnimationFrame(rafLoop);
    }
  }

  const onVisChange = () => {
    if (document.visibilityState === "hidden") {
      stopRafLoop();
      try {
        if (videoA) videoA.pause();
        if (videoB) videoB.pause();
      } catch {}
    } else {
      lastUserActivityTs = Date.now();
      if (ecoIdle) setEcoIdle(false);
      else if (currentSkin === "dsh-pet") ensureFrontVideoAlive();
      anchorDirty = true;
      ensureRafRunning();
    }
  };

  let lastPointerX = null;
  const onPointerBreeze = (e) => {
    markUserActive();
    if (lastPointerX !== null) {
      const dx = e.clientX - lastPointerX;
      if (Math.abs(dx) > 2 && Math.abs(dx) < 120) {
        snowWindTarget = Math.max(-42, Math.min(42, snowWindTarget + dx * 0.25));
      }
    }
    lastPointerX = e.clientX;
  };

  window.addEventListener("pointermove", onPointerBreeze, { passive: true });
  window.addEventListener("keydown", markUserActive, { passive: true });
  window.addEventListener("resize", markAnchorDirty, { passive: true });
  window.addEventListener("scroll", markAnchorDirty, { passive: true, capture: true });
  document.addEventListener("visibilitychange", onVisChange);

  mountDom();
  tickTimer = window.setInterval(brainTick, 1000);
  pollTimer = window.setInterval(() => {
    if (document.visibilityState === "visible") fetchBackendState(true);
  }, 60_000);
  fetchTokenReceiptQuota();
  quotaPollTimer = window.setInterval(() => {
    if (document.visibilityState === "visible") fetchTokenReceiptQuota();
  }, 300_000);
  if ((_store.pet.config?.weather_enabled ?? true) !== false) {
    window.setTimeout(() => {
      if (!destroyed) fetchWeather(false);
    }, 1800);
  }
  weatherPollTimer = window.setInterval(() => {
    if (document.visibilityState === "visible" && (_store.pet.config?.weather_enabled ?? true) !== false) {
      fetchWeather(false);
    }
  }, 900_000);
  ensureRafRunning();

  return {
    onStateSynced() {
      anchorDirty = true;
      mountDom();
      updateActorTransform();
      updateVitalsHud();
      syncPropHighlights();
      syncWeatherBackdrop();
      ensureRafRunning();
    },
    onQuotaUpdated() {
      updateVitalsHud();
    },
    onWeatherUpdated,
    syncVisibility() {
      anchorDirty = true;
      mountDom();
      ensureRafRunning();
    },
    handleRemoteCommand,
    doFeed,
    doDrinkWater,
    doReportWeather,
    doCheckQuotaPouch,
    doStretchDone,
    doToggleSleep,
    wanderToWorkspace,
    goHomeToNest,
    doChristmasTree,
    doFestivalEasterEgg,
    setWeatherPreview,
    startPomodoro,
    stopPomodoro,
    triggerSedentaryReminder,
    triggerWaterReminder,
    destroy() {
      destroyed = true;
      clearInterval(tickTimer);
      clearInterval(pollTimer);
      clearInterval(quotaPollTimer);
      clearInterval(weatherPollTimer);
      stopRafLoop();
      window.removeEventListener("pointermove", onPointerBreeze);
      window.removeEventListener("keydown", markUserActive);
      window.removeEventListener("resize", markAnchorDirty);
      window.removeEventListener("scroll", markAnchorDirty, true);
      document.removeEventListener("visibilitychange", onVisChange);
      detachDom();
    },
  };
}

// =========================================================================
// Swarmunity Official Plugin Exports
// =========================================================================
export async function init(sdk) {
  _sdk = sdk;
  if (_controller) _controller.destroy();
  _controller = createPetController();
  fetchBackendState(false);

  return () => {
    if (_controller) {
      _controller.destroy();
      _controller = null;
    }
    _sdk = null;
  };
}

export const toolbarItems = [
  {
    id: "dafeiyu-pet-panel",
    icon: "🐟",
    label: "灵宠",
    title: "打开大肥鱼动态灵宠控制台（互动/皮肤/久坐与喝水提醒）",
    onClick: () => _openSettingsModal && _openSettingsModal("overview"),
  },
];

export function SettingsPanel({ sdk }) {
  const { html, useState, useEffect } = sdk;
  const [snap, setSnap] = useState(() => ({
    pet: _store.pet,
    supportsAlphaWebm: SUPPORTS_ALPHA_WEBM,
  }));

  useEffect(() => {
    const unsub = subscribeStore(setSnap);
    if (!_store.loaded) fetchBackendState(false);
    return unsub;
  }, []);

  const pet = snap.pet || DEFAULT_PET_STATE;
  const cfg = pet.config || DEFAULT_CFG;
  const v = pet.vitals || DEFAULT_PET_STATE.vitals;
  const d = pet.daily || DEFAULT_PET_STATE.daily;

  return html`
    <div className="dfy-settings-box">
      <div className="muted-sm">
        状态：<strong>${v.sleeping ? "💤 小憩中" : "✨ 活跃陪伴"}</strong> · 饱食 ${Math.round(v.hunger)}% · 精力
        ${Math.round(v.energy)}% · 今日喝水 ${d.water_today}/${cfg.water_goal} 杯 · 亲密度 ${v.affection}
      </div>
      <div className="muted-sm">
        当前皮肤：<strong>${cfg.skin === "whale-girl" ? "极速精灵图 (vlln/whale-girl)" : "标准动图包 (PC2005-cloud/dsh-pet)"}</strong>
        · 模式：<strong>${cfg.roam_mode === "nest" ? "仅限左侧小窝" : "全域自由漫游（含爬任务卡）"}</strong>
      </div>
      <div className="dfy-settings-actions">
        <button type="button" className="btn btn-xs btn-primary" onClick=${() => _openSettingsModal?.("overview")}>
          🐟 打开灵宠面板
        </button>
        <button type="button" className="btn btn-xs btn-ghost" onClick=${() => _controller?.doFeed(false)}>
          🍚 喂白饭
        </button>
        <button type="button" className="btn btn-xs btn-ghost" onClick=${() => _controller?.doDrinkWater()}>
          💧 记一杯水
        </button>
      </div>
    </div>
  `;
}

export function Overlay({ sdk, snapshot, usageData, undercover, toast }) {
  const { html, Fragment, useState, useEffect } = sdk;
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState("overview");
  const [snap, setSnap] = useState(() => ({
    pet: _store.pet,
    supportsAlphaWebm: SUPPORTS_ALPHA_WEBM,
  }));
  const [remLabel, setRemLabel] = useState("");
  const [remKind, setRemKind] = useState("daily");
  const [remTime, setRemTime] = useState("15:30");
  const [remEvery, setRemEvery] = useState(90);
  const [cityDraft, setCityDraft] = useState(() => _store.pet?.config?.weather_city || "");
  const [bdayDraft, setBdayDraft] = useState(() => _store.pet?.config?.birthday_mmdd || "");

  useEffect(() => {
    _toastFn = toast || null;
    return () => {
      if (_toastFn === toast) _toastFn = null;
    };
  }, [toast]);

  useEffect(() => {
    _openSettingsModal = (initialTab = "overview") => {
      setTab(initialTab);
      setOpen(true);
      fetchBackendState(false);
      fetchDailyRecap();
      setCityDraft(_store.pet?.config?.weather_city || "");
      setBdayDraft(_store.pet?.config?.birthday_mmdd || "");
      if ((_store.pet?.config?.weather_enabled ?? true) !== false && !_store.weather) {
        fetchWeather(false);
      }
    };
    return () => {
      _openSettingsModal = null;
    };
  }, []);

  useEffect(() => subscribeStore(setSnap), []);

  // Sync usageData if Swarmunity passed quota snapshot directly
  useEffect(() => {
    if (!usageData) return;
    const parsed = parseQuotaSummary(usageData);
    if (parsed) {
      _store.quota = parsed;
      if (_controller) _controller.onQuotaUpdated();
    }
  }, [usageData]);

  // Sync live Swarmunity Agent snapshot & undercover mode into Pet Brain (with per-session titles!)
  useEffect(() => {
    const items = (snapshot && snapshot.items) || [];
    let running = 0;
    const runningTitles = [];
    let waiting = 0;
    let waitingMaxSec = 0;
    let waitingTopTitle = "";
    let error = 0;
    let errorTitle = "";
    const sessionsMap = {};

    for (const it of items) {
      if (!it || it.source_type === "manual") continue;
      const stage = (it.memory && it.memory.user_stage) || "active";
      if (stage === "paused" || stage === "archived" || stage === "done") continue;
      const st = it.state || (it.worker && it.worker.state) || "";
      const title = String(it.title || it.work_id || "").trim();
      const isRun = st === "running" || st === "working";
      const isErr = st === "error";
      sessionsMap[it.work_id] = { running: isRun, error: isErr, title };

      if (isRun) {
        running += 1;
        if (title) runningTitles.push(title);
      } else if (isErr) {
        error += 1;
        if (!errorTitle && title) errorTitle = title;
      } else if (it.needs_attention || st === "waiting_input") {
        waiting += 1;
        const wSec = Number(it.waiting_seconds || 0);
        if (wSec >= waitingMaxSec) {
          waitingMaxSec = wSec;
          waitingTopTitle = title;
        }
      }
    }
    _store.agentStats = {
      running,
      runningTitles,
      waiting,
      waitingMaxSec,
      waitingTopTitle,
      error,
      errorTitle,
      total: items.length,
      sessionsMap,
    };
    const prevUndercover = _store.undercover;
    const nextUndercover = Boolean(undercover);
    _store.undercover = nextUndercover;
    if (_controller && prevUndercover !== nextUndercover) {
      _controller.syncVisibility();
    }
  }, [snapshot, undercover]);

  const pet = snap.pet || DEFAULT_PET_STATE;
  const cfg = pet.config || DEFAULT_CFG;
  const v = pet.vitals || DEFAULT_PET_STATE.vitals;
  const d = pet.daily || DEFAULT_PET_STATE.daily;
  const rems = pet.reminders || [];
  const pomo = snap.pomo || _store.pomo || { phase: "idle", remainingSec: 0 };
  const recap = snap.recap || _store.recap;
  const wx = snap.weather || _store.weather;

  const hideAll = Boolean(undercover && cfg.hide_in_undercover !== false);

  const mobileFab = !hideAll
    ? html`
        <button
          type="button"
          className=${`dfy-mobile-fab ${pomo.phase !== "idle" ? "is-pomo" : ""}`}
          onClick=${() => {
            setTab("overview");
            setOpen(true);
            fetchBackendState(false);
            fetchDailyRecap();
          }}
          title="打开大肥鱼动态灵宠控制台"
        >
          <img src=${assetUrl("assets/icons/drink.webp")} alt="大肥鱼" />
          <span>
            ${pomo.phase !== "idle"
              ? `${pomo.phase === "focus" ? "🍅" : "☕"} ${fmtMMSS(pomo.remainingSec)}`
              : `💧 ${d.water_today || 0}/${cfg.water_goal || 8}`}
          </span>
        </button>
      `
    : null;

  if (!open) {
    return html`<${Fragment}>${mobileFab}<//>`;
  }

  const updateCfg = async (patch, msg = "") => {
    try {
      await patchBackendConfig(patch);
      if (msg) toast?.(msg);
    } catch (e) {
      toast?.(e?.message || "保存失败", "warn");
    }
  };

  const handleAddReminder = async (e) => {
    e.preventDefault();
    if (!remLabel.trim()) {
      toast?.("请输入提醒内容", "warn");
      return;
    }
    try {
      await addBackendReminder({
        label: remLabel.trim(),
        kind: remKind,
        time: remKind === "interval" ? "" : remTime.trim(),
        every_minutes: remKind === "interval" ? Number(remEvery || 60) : 0,
      });
      setRemLabel("");
      toast?.("✓ 已添加定时提醒");
    } catch (err) {
      toast?.(err?.message || "添加提醒失败", "warn");
    }
  };

  const lv = Math.max(1, Math.floor((v.affection || 0) / 20) + 1);
  const festMode = String(cfg.festival_theme || "auto");
  const autoFestHit = detectCalendarFestival(cfg.birthday_mmdd || "");
  const activeFest = resolveActiveFestival(cfg);
  const activeFestMeta = FESTIVAL_MAP[activeFest] || null;
  const autoFestMeta = FESTIVAL_MAP[autoFestHit] || null;
  const selectFestival = async (nextMode) => {
    const meta = FESTIVAL_MAP[nextMode];
    const autoLabel = autoFestMeta ? `（今日命中：${autoFestMeta.icon} ${autoFestMeta.label}）` : "（今日为日常无节日）";
    const msg =
      nextMode === "auto"
        ? `🗓️ 已设为自动随日历换装${autoLabel}`
        : nextMode === "none"
          ? "已关闭节日头饰与飘落特效"
          : `${meta?.icon || "🎀"} 已换上「${meta?.label || nextMode}」节日装扮！`;
    await updateCfg({ festival_theme: nextMode }, msg);
    const resolved = nextMode === "auto" ? autoFestHit : nextMode;
    if (resolved && resolved !== "none") {
      _controller?.doFestivalEasterEgg(resolved);
    }
  };
  const renderToggle = (checked, onChange) => html`
    <label className="dfy-switch">
      <input type="checkbox" checked=${Boolean(checked)} onChange=${(e) => onChange(Boolean(e.target.checked))} />
      <span className="dfy-switch-track"></span>
    </label>
  `;

  return html`
    <${Fragment}>
      <div className="dfy-modal-backdrop" onClick=${() => setOpen(false)}>
      <div className="dfy-modal" onClick=${(e) => e.stopPropagation()}>
        <div className="dfy-modal-head">
          <div className="dfy-head-left">
            <img className="dfy-head-avatar" src=${assetUrl("assets/icons/drink.webp")} alt="大肥鱼" />
            <div className="dfy-head-meta">
              <div className="dfy-head-title-row">
                <h3>大肥鱼动态灵宠</h3>
                <span className=${`dfy-badge ${v.sleeping ? "" : "is-jade"}`}>
                  ${v.sleeping ? "💤 小憩中" : "✨ 活跃陪伴"}
                </span>
                <span className="dfy-badge">💙 Lv.${lv} · ${v.affection || 0} 点</span>
              </div>
              <div className="dfy-head-sub">
                今日投喂 ${d.feed_count_today || 0} 次 · 起身活动 ${d.stretch_today || 0} 次${_store.quota?.detail ? ` · ${_store.quota.detail}` : ""}
              </div>
            </div>
          </div>
          <button type="button" className="dfy-close-btn" onClick=${() => setOpen(false)} title="关闭">✕</button>
        </div>

        <div className="dfy-modal-tabs-wrap">
          <div className="dfy-modal-tabs">
            <button type="button" className=${`dfy-tab ${tab === "overview" ? "is-active" : ""}`} onClick=${() => setTab("overview")}>
              状态与互动
            </button>
            <button type="button" className=${`dfy-tab ${tab === "settings" ? "is-active" : ""}`} onClick=${() => setTab("settings")}>
              外观与皮肤
            </button>
            <button type="button" className=${`dfy-tab ${tab === "reminders" ? "is-active" : ""}`} onClick=${() => setTab("reminders")}>
              久坐 / 喝水 / 定时
            </button>
          </div>
        </div>

        <div className="dfy-modal-body">
          ${tab === "overview"
            ? html`
                <div className="dfy-stat-grid">
                  <div className="dfy-stat-card">
                    <div className="dfy-stat-head"><span>🍚 饱食度</span><strong>${Math.round(v.hunger)}%</strong></div>
                    <div className="dfy-bar"><div className="dfy-bar-fill is-hunger" style=${{ width: `${Math.round(v.hunger)}%` }}></div></div>
                  </div>
                  <div className="dfy-stat-card">
                    <div className="dfy-stat-head"><span>⚡ 精力值</span><strong>${Math.round(v.energy)}%</strong></div>
                    <div className="dfy-bar"><div className="dfy-bar-fill is-energy" style=${{ width: `${Math.round(v.energy)}%` }}></div></div>
                  </div>
                  <div className="dfy-stat-card">
                    <div className="dfy-stat-head"><span>💗 心情值</span><strong>${Math.round(v.mood)}%</strong></div>
                    <div className="dfy-bar"><div className="dfy-bar-fill is-mood" style=${{ width: `${Math.round(v.mood)}%` }}></div></div>
                  </div>
                  <div className="dfy-stat-card">
                    <div className="dfy-stat-head"><span>💧 今日喝水</span><strong>${d.water_today} / ${cfg.water_goal} 杯</strong></div>
                    <div className="dfy-bar">
                      <div
                        className="dfy-bar-fill"
                        style=${{ width: `${Math.min(100, Math.round(((d.water_today || 0) / Math.max(1, cfg.water_goal || 8)) * 100))}%` }}
                      ></div>
                    </div>
                  </div>
                </div>

                <div className="dfy-section-label">常用互动</div>
                <div className="dfy-action-grid">
                  <button type="button" className="dfy-act-card is-primary" onClick=${() => { _controller?.doFeed(false); setOpen(false); }}>
                    <span>🍚</span><span>投喂白米饭</span>
                  </button>
                  <button type="button" className="dfy-act-card" onClick=${() => { _controller?.doDrinkWater(); toast?.("💧 已记录喝一杯水"); }}>
                    <span>💧</span><span>喝完一杯水</span>
                  </button>
                  <button
                    type="button"
                    className="dfy-act-card"
                    onClick=${() => {
                      if (pomo.phase === "idle") {
                        _controller?.startPomodoro("focus");
                        setOpen(false);
                      } else {
                        _controller?.stopPomodoro();
                        toast?.("已结束本次番茄钟");
                      }
                    }}
                  >
                    <span>🍅</span><span>${pomo.phase === "idle" ? `${cfg.pomodoro_work_min || 25}分番茄钟` : `结束(${fmtMMSS(pomo.remainingSec)})`}</span>
                  </button>
                  <button type="button" className="dfy-act-card" onClick=${() => { _controller?.doStretchDone(); toast?.("🧘 已完成起身活动"); }}>
                    <span>🧘</span><span>起身伸懒腰</span>
                  </button>
                  <button type="button" className="dfy-act-card" onClick=${() => { _controller?.doToggleSleep(); }}>
                    <span>${v.sleeping ? "☀️" : "💤"}</span><span>${v.sleeping ? "叫醒大肥鱼" : "哄她小憩"}</span>
                  </button>
                  <button type="button" className="dfy-act-card" onClick=${() => { _controller?.doCheckQuotaPouch(false); setOpen(false); }}>
                    <span>💰</span><span>掏钱袋查额度</span>
                  </button>
                </div>

                ${cfg.weather_enabled !== false && wx && wx.ok
                  ? html`
                      <div className="dfy-weather-card">
                        <div className="dfy-weather-top">
                          <div className="dfy-weather-main">
                            <span style=${{ fontSize: "20px" }}>${wx.icon}</span>
                            <span className="dfy-weather-city">${wx.city}</span>
                            <span className="dfy-weather-temp">${Math.round(wx.temp)}°C</span>
                            <span className="dfy-weather-desc">${wx.label} · 体感 ${Math.round(wx.feels_like)}°C · ${Math.round(wx.temp_min)}~${Math.round(wx.temp_max)}°C</span>
                          </div>
                          <button
                            type="button"
                            className="dfy-act-pill"
                            onClick=${async () => {
                              await fetchWeather(true);
                              toast?.("🌤️ 天气已刷新");
                            }}
                          >
                            🔄 ${wx.updated_at || "刷新"}
                          </button>
                        </div>
                        <div className="dfy-recap-metrics">
                          <span className="dfy-recap-chip">💧 湿度 ${wx.humidity}%</span>
                          <span className="dfy-recap-chip">💨 风速 ${Math.round(wx.wind_kmh)} km/h</span>
                          <span className="dfy-recap-chip">☂️ 未来2h降水 ${wx.rain_soon_prob || 0}%</span>
                          <span className="dfy-recap-chip">${wx.loc_source === "manual" ? "📍 手动城市" : "📍 自动定位"}</span>
                        </div>
                        <div className="dfy-recap-comment">${wx.advice}</div>
                      </div>
                    `
                  : null}

                ${recap
                  ? html`
                      <div className="dfy-recap-card">
                        <div className="dfy-recap-head">
                          <span className="dfy-recap-rank">📊 今日小结 · ${recap.rank}</span>
                          <span className="dfy-head-sub">${recap.date}</span>
                        </div>
                        <div className="dfy-recap-metrics">
                          <span className="dfy-recap-chip">✅ 完成任务 ${recap.tasks_completed_today}</span>
                          <span className="dfy-recap-chip">🍅 番茄钟 ${recap.pomodoro_today}</span>
                          <span className="dfy-recap-chip">💧 喝水 ${recap.water_today}/${recap.water_goal}</span>
                          <span className="dfy-recap-chip">🧘 活动 ${recap.stretch_today}</span>
                        </div>
                        <div className="dfy-recap-comment">${recap.comment}</div>
                      </div>
                    `
                  : null}

                <div className="dfy-act-row-sub">
                  <button type="button" className="dfy-act-pill" onClick=${() => { _controller?.doReportWeather(true); setOpen(false); }}>
                    🌤️ 播报实时天气
                  </button>
                  <button type="button" className="dfy-act-pill" onClick=${() => { _controller?.doFestivalEasterEgg(); setOpen(false); }}>
                    ${activeFest === "christmas"
                      ? "🎄 装点圣诞树"
                      : activeFestMeta
                        ? `${activeFestMeta.icon} ${activeFestMeta.label}彩蛋`
                        : "🎀 节日彩蛋"}
                  </button>
                  <button type="button" className="dfy-act-pill" onClick=${() => setTab("settings")}>
                    🎀 切换节日装扮
                  </button>
                  <button type="button" className="dfy-act-pill" onClick=${() => { _controller?.wanderToWorkspace({ announce: true }); setOpen(false); }}>
                    🦋 放风去任务卡逛逛
                  </button>
                  <button type="button" className="dfy-act-pill" onClick=${() => { _controller?.goHomeToNest(0.5, { announce: true }); setOpen(false); }}>
                    🏠 喊回左侧小窝
                  </button>
                  <button type="button" className="dfy-act-pill" onClick=${() => { _controller?.triggerSedentaryReminder(true); setOpen(false); }}>
                    🔔 试看久坐提醒
                  </button>
                  <button type="button" className="dfy-act-pill" onClick=${() => { _controller?.triggerWaterReminder(true); setOpen(false); }}>
                    💧 试看喝水提醒
                  </button>
                  <button type="button" className="dfy-act-pill" onClick=${() => speakWithSwarmunityVoice("主人辛苦啦，记得喝口温水、起来伸个大懒腰哦！", true)}>
                    🔊 试听语音提醒
                  </button>
                </div>

                <div className="dfy-credits">
                  <strong>开源标准素材致谢（100% 现成 MIT 开源原素材，零 AI 自绘）</strong><br />
                  · 主力动图包：<a href="https://github.com/PC2005-cloud/dsh-pet" target="_blank" rel="noreferrer">PC2005-cloud/dsh-pet</a>（MIT · 49 段透明动画）<br />
                  · 极速精灵皮肤：<a href="https://github.com/vlln/whale-girl" target="_blank" rel="noreferrer">vlln/whale-girl</a>（MIT · 15 组 PNG 精灵图，ZipZipPipe 鲸鱼娘设定）<br />
                  · 喝水提醒徽标：<a href="https://github.com/Sutera-Diffusus/dsh-whale-musume" target="_blank" rel="noreferrer">Sutera-Diffusus/dsh-whale-musume</a>（MIT）
                </div>
              `
            : tab === "settings"
              ? html`
                  <div className="dfy-field-row">
                    <div>
                      <div className="dfy-field-title">开源标准皮肤</div>
                      <div className="dfy-field-desc">
                        ${!SUPPORTS_ALPHA_WEBM
                          ? "当前浏览器（Safari/iOS）已自动使用透明 PNG 精灵图以确保无黑底。"
                          : "标准动图包动作最丰富（49 组）；极速精灵包体积仅 2.25 MB、极致省电。"}
                      </div>
                    </div>
                    <div className="dfy-seg">
                      <button
                        type="button"
                        className=${cfg.skin === "dsh-pet" ? "is-active" : ""}
                        onClick=${() => updateCfg({ skin: "dsh-pet" }, "已切换为标准动图包")}
                      >
                        标准动图包
                      </button>
                      <button
                        type="button"
                        className=${cfg.skin === "whale-girl" ? "is-active" : ""}
                        onClick=${() => updateCfg({ skin: "whale-girl" }, "已切换为极速精灵图")}
                      >
                        极速精灵图 (超省内存)
                      </button>
                    </div>
                  </div>

                  <div className="dfy-field-row">
                    <div>
                      <div className="dfy-field-title">活动范围</div>
                      <div className="dfy-field-desc">全域漫游以左侧小窝为家，可自由跳到右侧任务卡上坐着、去干活的 Agent 旁盯盘，并支持全屏任意拖拽停靠。</div>
                    </div>
                    <div className="dfy-seg">
                      <button
                        type="button"
                        className=${cfg.roam_mode !== "nest" ? "is-active" : ""}
                        onClick=${() => updateCfg({ roam_mode: "roam" }, "已开启全域自由漫游（可爬任务卡）")}
                      >
                        全域漫游
                      </button>
                      <button
                        type="button"
                        className=${cfg.roam_mode === "nest" ? "is-active" : ""}
                        onClick=${() => updateCfg({ roam_mode: "nest" }, "已锁定仅在左侧小窝活动")}
                      >
                        仅左侧小窝
                      </button>
                    </div>
                  </div>

                  <div className="dfy-field-row">
                    <div>
                      <div className="dfy-field-title">灵宠体型大小</div>
                      <div className="dfy-field-desc">拖动可实时微调大肥鱼显示比例（70% ~ 140%）。</div>
                    </div>
                    <div className="dfy-range-wrap">
                      <input
                        type="range"
                        min="0.7"
                        max="1.4"
                        step="0.05"
                        style=${{ width: "130px" }}
                        value=${Number(cfg.scale ?? 1.0)}
                        onInput=${(e) => updateCfg({ scale: Number(e.target.value || 1.0) })}
                      />
                      <span className="dfy-range-val">${Math.round(Number(cfg.scale ?? 1.0) * 100)}%</span>
                    </div>
                  </div>

                  <div className="dfy-fest-box">
                    <div className="dfy-fest-head">
                      <div>
                        <div className="dfy-field-title">🎀 节日换装系统（6 套主题 · 自动日历 / 手动随时切）</div>
                        <div className="dfy-field-desc">
                          保留 100% 开源大肥鱼本体，叠加专属矢量头饰、全页飘落特效与节日台词。
                          ${festMode === "auto"
                            ? autoFestMeta
                              ? ` 当前自动命中：${autoFestMeta.icon} ${autoFestMeta.label}`
                              : " 当前日期为日常（到达公历/农历节日或生日将自动换装）"
                            : activeFestMeta
                              ? ` 当前手动固定：${activeFestMeta.icon} ${activeFestMeta.label}`
                              : " 当前已关闭节日装扮"}
                        </div>
                      </div>
                      <div className="dfy-seg">
                        <button
                          type="button"
                          className=${festMode === "auto" ? "is-active" : ""}
                          onClick=${() => selectFestival("auto")}
                        >
                          🗓️ 自动随日历
                        </button>
                        <button
                          type="button"
                          className=${festMode === "none" ? "is-active" : ""}
                          onClick=${() => selectFestival("none")}
                        >
                          关闭
                        </button>
                      </div>
                    </div>

                    <div className="dfy-fest-grid">
                      ${FESTIVAL_THEMES.map((ft) => {
                        const isPicked = festMode === ft.id;
                        const isAutoOn = festMode === "auto" && activeFest === ft.id;
                        return html`
                          <button
                            key=${ft.id}
                            type="button"
                            className=${`dfy-fest-chip ${isPicked ? "is-active" : ""} ${isAutoOn ? "is-auto-hit" : ""}`}
                            title=${ft.desc}
                            onClick=${() => selectFestival(ft.id)}
                          >
                            <span className="dfy-fest-ico">${ft.icon}</span>
                            <span className="dfy-fest-name">${ft.label}</span>
                            <span className="dfy-fest-sub">${isAutoOn ? "今日自动生效" : ft.desc.split(" · ")[0]}</span>
                          </button>
                        `;
                      })}
                    </div>

                    <div className="dfy-bday-row">
                      <span className="dfy-field-desc">🎂 个人生日（填 月-日 如 05-20，自动模式下生日当天自动换上生日皇冠与彩带）：</span>
                      <div style=${{ display: "flex", gap: "6px", alignItems: "center", flexShrink: 0 }}>
                        <input
                          type="text"
                          className="dfy-input"
                          style=${{ width: "92px", textAlign: "center" }}
                          placeholder="MM-DD"
                          value=${bdayDraft}
                          onInput=${(e) => setBdayDraft(e.target.value)}
                        />
                        <button
                          type="button"
                          className="dfy-act-pill"
                          onClick=${async () => {
                            const val = bdayDraft.trim();
                            await updateCfg(
                              { birthday_mmdd: val },
                              val ? `🎂 已记住你的生日：${val}` : "已清除生日设置"
                            );
                          }}
                        >
                          保存
                        </button>
                      </div>
                    </div>
                  </div>

                  <div className="dfy-field-row">
                    <div>
                      <div className="dfy-field-title">✨ 满屏飘落特效（红包 / 雪花 / 花瓣 / 雨滴等）</div>
                      <div className="dfy-field-desc">关闭后立即停止整屏粒子飘落并释放画布显存，只保留大肥鱼头饰、天气卡片与柔和背景色调，更清爽也更省电。</div>
                    </div>
                    ${renderToggle(cfg.fullscreen_fx_enabled !== false, (val) => {
                      if (!val && _store.weatherPreview) _store.weatherPreview = "";
                      updateCfg(
                        { fullscreen_fx_enabled: val },
                        val ? "✨ 已开启满屏飘落特效" : "🚫 已关闭满屏飘落特效"
                      );
                    })}
                  </div>

                  <div className="dfy-field-row">
                    <div>
                      <div className="dfy-field-title">小窝顶栏极简悬停模式</div>
                      <div className="dfy-field-desc">开启后平时只显示轻巧小角标，鼠标移入小窝时再丝滑展开状态条与快捷按钮。</div>
                    </div>
                    ${renderToggle(cfg.minimal_hud !== false, (val) => updateCfg({ minimal_hud: val }))}
                  </div>

                  <div className="dfy-field-row">
                    <div>
                      <div className="dfy-field-title">主动冒泡说话</div>
                      <div className="dfy-field-desc">使用零 Token 本地语料库按时段与状态主动搭话。</div>
                    </div>
                    ${renderToggle(cfg.bubble_enabled !== false, (val) => updateCfg({ bubble_enabled: val }))}
                  </div>

                  <div className="dfy-field-row">
                    <div>
                      <div className="dfy-field-title">卧底模式自动隐藏</div>
                      <div className="dfy-field-desc">开启卧底办公模式时自动收起大肥鱼，避免暴露。</div>
                    </div>
                    ${renderToggle(cfg.hide_in_undercover !== false, (val) => updateCfg({ hide_in_undercover: val }))}
                  </div>

                  <div className="dfy-field-row">
                    <div>
                      <div className="dfy-field-title">睡觉小憩时保持安静</div>
                      <div className="dfy-field-desc">入睡期间暂停闲聊与非紧急打扰，轻点即可叫醒。</div>
                    </div>
                    ${renderToggle(cfg.quiet_when_sleeping !== false, (val) => updateCfg({ quiet_when_sleeping: val }))}
                  </div>
                `
              : html`
                  <div className="dfy-field-row">
                    <div>
                      <div className="dfy-field-title">🌤️ 免费实时天气与突变提醒</div>
                      <div className="dfy-field-desc">使用免 Key 气象接口（Open-Meteo + wttr.in 兜底），每 15 分钟自动更新，临近雨雪/大风/降温自动冒泡提醒。</div>
                    </div>
                    ${renderToggle(cfg.weather_enabled !== false, async (val) => {
                      await updateCfg({ weather_enabled: val }, val ? "🌤️ 已开启实时天气通知" : "已关闭天气通知");
                      if (val) fetchWeather(true);
                    })}
                  </div>

                  <div className="dfy-field-row">
                    <div>
                      <div className="dfy-field-title">定位城市（留空 = 自动定位）</div>
                      <div className="dfy-field-desc">默认自动穿透代理识别真实本地城市，也可手动填如“上海”“北京”。</div>
                    </div>
                    <div style=${{ display: "flex", gap: "6px", alignItems: "center" }}>
                      <input
                        type="text"
                        className="dfy-weather-city-input"
                        placeholder="留空自动定位"
                        value=${cityDraft}
                        onInput=${(e) => setCityDraft(e.target.value)}
                      />
                      <button
                        type="button"
                        className="btn btn-xs btn-primary"
                        onClick=${async () => {
                          await updateCfg({ weather_city: cityDraft.trim() });
                          const w = await fetchWeather(true);
                          if (w && w.ok) toast?.(`✓ 已切换到 ${w.city}（${w.icon} ${Math.round(w.temp)}°C）`);
                          else toast?.("已保存城市，稍后自动重试", "warn");
                        }}
                      >
                        应用
                      </button>
                    </div>
                  </div>

                  <div className="dfy-field-row">
                    <div>
                      <div className="dfy-field-title">随实时天气切换页面背景与气象特效</div>
                      <div className="dfy-field-desc">根据室外实时天气与风速自动切换页面氛围底色与气象画面（下雨/大风/雷暴/大雾/下雪/晴天）；开启壁纸工坊时自动让位不冲突。</div>
                    </div>
                    ${renderToggle(cfg.weather_fx_sync !== false, (val) => updateCfg({ weather_fx_sync: val }))}
                  </div>

                  <div className="dfy-field-row" style=${{ flexDirection: "column", alignItems: "stretch", gap: "8px" }}>
                    <div className="dfy-field-title">🎭 试看各种天气页面效果（${snap.weatherPreview ? "当前试看中" : "当前为真实天气"}）</div>
                    <div className="dfy-act-row-sub">
                      ${[
                        ["rain", "🌧️ 下雨"],
                        ["wind", "💨 大风"],
                        ["storm", "⛈️ 雷暴"],
                        ["fog", "🌫️ 大雾"],
                        ["snow", "❄️ 下雪"],
                        ["clear", "☀️ 晴天"],
                        ["cloudy", "☁️ 阴天"],
                        ["", "🔄 恢复真实天气"],
                      ].map(
                        ([k, lbl]) => html`
                          <button
                            key=${k || "real"}
                            type="button"
                            className=${`dfy-act-pill ${(snap.weatherPreview || "") === k ? "is-active" : ""}`}
                            onClick=${() => _controller?.setWeatherPreview(k)}
                          >
                            ${lbl}
                          </button>
                        `
                      )}
                    </div>
                  </div>

                  <div className="dfy-field-row">
                    <div>
                      <div className="dfy-field-title">久坐提醒间隔（分钟）</div>
                      <div className="dfy-field-desc">仅统计活跃看屏时间，离开超过 8 分钟自动清零（填 0 关闭）。</div>
                    </div>
                    <input
                      type="number"
                      className="dfy-num-input"
                      min="0"
                      max="240"
                      value=${cfg.sedentary_minutes ?? 45}
                      onChange=${(e) => updateCfg({ sedentary_minutes: Number(e.target.value || 0) })}
                    />
                  </div>

                  <div className="dfy-field-row">
                    <div>
                      <div className="dfy-field-title">喝水提醒间隔（分钟）</div>
                      <div className="dfy-field-desc">到点冒泡提醒并记录今日杯数（填 0 关闭）。</div>
                    </div>
                    <input
                      type="number"
                      className="dfy-num-input"
                      min="0"
                      max="240"
                      value=${cfg.water_minutes ?? 60}
                      onChange=${(e) => updateCfg({ water_minutes: Number(e.target.value || 0) })}
                    />
                  </div>

                  <div className="dfy-field-row">
                    <div>
                      <div className="dfy-field-title">每日喝水目标（杯）</div>
                      <div className="dfy-field-desc">进度条会实时显示今日已完成杯数。</div>
                    </div>
                    <input
                      type="number"
                      className="dfy-num-input"
                      min="1"
                      max="20"
                      value=${cfg.water_goal ?? 8}
                      onChange=${(e) => updateCfg({ water_goal: Number(e.target.value || 8) })}
                    />
                  </div>

                  <div className="dfy-field-row">
                    <div>
                      <div className="dfy-field-title">番茄钟专注 / 休息（分钟）</div>
                      <div className="dfy-field-desc">专注期间静音不弹闲聊，结束自动提醒起身休息。</div>
                    </div>
                    <div style=${{ display: "flex", gap: "6px", alignItems: "center" }}>
                      <input
                        type="number"
                        className="dfy-num-input"
                        style=${{ width: "62px" }}
                        min="5"
                        max="90"
                        value=${cfg.pomodoro_work_min ?? 25}
                        onChange=${(e) => updateCfg({ pomodoro_work_min: Number(e.target.value || 25) })}
                      />
                      <span className="dfy-head-sub">/</span>
                      <input
                        type="number"
                        className="dfy-num-input"
                        style=${{ width: "58px" }}
                        min="1"
                        max="30"
                        value=${cfg.pomodoro_break_min ?? 5}
                        onChange=${(e) => updateCfg({ pomodoro_break_min: Number(e.target.value || 5) })}
                      />
                    </div>
                  </div>

                  <div className="dfy-field-row">
                    <div>
                      <div className="dfy-field-title">提醒时大肥鱼开口语音播报</div>
                      <div className="dfy-field-desc">复用 Swarmunity 现有语音音色软萌念出久坐、喝水与定时提醒。</div>
                    </div>
                    ${renderToggle(cfg.voice_remind_enabled !== false, (val) => updateCfg({ voice_remind_enabled: val }))}
                  </div>

                  <div className="dfy-field-row">
                    <div className="dfy-field-title">提醒时播放轻提示音</div>
                    ${renderToggle(cfg.sound_enabled !== false, (val) => updateCfg({ sound_enabled: val }))}
                  </div>

                  <div className="dfy-field-row">
                    <div className="dfy-field-title">提醒时发送系统桌面通知</div>
                    ${renderToggle(cfg.desktop_notify !== false, (val) => updateCfg({ desktop_notify: val }))}
                  </div>

                  <form className="dfy-rem-form" onSubmit=${handleAddReminder}>
                    <input
                      type="text"
                      placeholder="新增自定义提醒（如：站起来拉伸 / 下午开会）"
                      style=${{ flex: "1 1 200px" }}
                      value=${remLabel}
                      onInput=${(e) => setRemLabel(e.target.value)}
                    />
                    <select value=${remKind} onChange=${(e) => setRemKind(e.target.value)}>
                      <option value="daily">每天定时</option>
                      <option value="once">单次提醒</option>
                      <option value="interval">每隔 N 分钟</option>
                    </select>
                    ${remKind === "interval"
                      ? html`
                          <input
                            type="number"
                            min="5"
                            max="720"
                            style=${{ width: "84px" }}
                            value=${remEvery}
                            onInput=${(e) => setRemEvery(Number(e.target.value || 60))}
                          />
                        `
                      : html`
                          <input
                            type="text"
                            style=${{ width: "120px" }}
                            placeholder=${remKind === "daily" ? "15:30" : "2026-12-25 16:00"}
                            value=${remTime}
                            onInput=${(e) => setRemTime(e.target.value)}
                          />
                        `}
                    <button type="submit" className="btn btn-xs btn-primary">+ 添加</button>
                  </form>

                  <div className="dfy-rem-list">
                    ${rems.length === 0
                      ? html`<div className="dfy-field-desc">暂无自定义定时提醒（也可直接在聊天窗对助理说「帮我设个 16:00 提醒开会」）。</div>`
                      : rems.map(
                          (r) => html`
                            <div key=${r.id} className="dfy-rem-item">
                              <div>
                                <strong>${r.label}</strong>
                                <span className="dfy-badge" style=${{ marginLeft: "8px" }}>
                                  ${r.kind === "daily"
                                    ? `每天 ${r.time}`
                                    : r.kind === "once"
                                      ? `单次 ${r.time}`
                                      : `每 ${r.every_minutes} 分钟`}
                                </span>
                              </div>
                              <div style=${{ display: "flex", gap: "8px", alignItems: "center" }}>
                                ${renderToggle(Boolean(r.enabled), (val) => patchBackendReminder(r.id, { enabled: val }))}
                                <button
                                  type="button"
                                  className="btn btn-xs btn-ghost"
                                  onClick=${() => deleteBackendReminder(r.id)}
                                >
                                  删除
                                </button>
                              </div>
                            </div>
                          `
                        )}
                  </div>
                `}
        </div>
      </div>
    </div>
    <//>
  `;
}

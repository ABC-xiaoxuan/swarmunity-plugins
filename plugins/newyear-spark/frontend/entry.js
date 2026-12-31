// Swarmunity Standalone Plugin: 元旦跨年彩蛋 (newyear-spark) v1.1.1
// Zero-backend · Pure ESM · Zero Idle VRAM/CPU · Zero-GC Typed Ring-Buffer Pyro Engine · Auto-Closing Audio · Offline QR 2x Postcard

const PLUGIN_ID = "newyear-spark";
const SETTINGS_KEY = "swarmunity_newyear_spark_v1";
const DAILY_SLIP_KEY = "swarmunity_newyear_spark_slip_v1";
const WISH_KEY = "swarmunity_newyear_spark_wish_v1";
const CELEBRATED_YEAR_KEY = "swarmunity_newyear_spark_celebrated_year";
const AGENT_SPARK_COOLDOWN_MS = 15000;
const AUDIO_IDLE_CLOSE_MS = 8000;

// Strict entity memory/CPU bounds even under rapid click stress
const MAX_ROCKETS = 12;
const MAX_SPARKS = 360;
const MAX_CRACKLES = 160;
const MAX_FOILS = 48;

const DEFAULT_SETTINGS = {
  autoMidnight: true,
  agentDoneSpark: true,
  ambientFoil: false,
  sound: false,
  hideInUndercover: true,
  holidayOnly: true,
  pyroStyle: "random",
};

const PYRO_STYLES = [
  { id: "random", label: "随机" },
  { id: "starfall", label: "星瀑" },
  { id: "willow", label: "垂柳" },
  { id: "cinnabar-ring", label: "朱砂双环" },
];

// Standard ISO/IEC 18004 QR Code (Version 2, ECC Level M, Mask 6, 25x25 modules)
// Payload: "https://www.smucloud.com" (MSB-first per row: bit 24 = col 0 .. bit 0 = col 24)
const QR_MODULE_SIZE = 25;
const QR_QUIET_MODULES = 4;
const QR_TOTAL_MODULES = QR_MODULE_SIZE + QR_QUIET_MODULES * 2; // 33
const QR_ROW_BITS = [
  0x1fd347f, 0x105e041, 0x1752e5d, 0x174fb5d, 0x175815d,
  0x1045441, 0x1fd557f, 0x0009a00, 0x13ff797, 0x0a116be,
  0x19f1369, 0x0ea802f, 0x0851641, 0x153c792, 0x1d4b6df,
  0x17064ad, 0x10f19f6, 0x0013116, 0x1fdf551, 0x1055b11,
  0x17557f0, 0x175de43, 0x174ea9f, 0x104e637, 0x1fdd189,
];

// ==================== 31 New Year Code Fortune Slips (28 Classic + 3 Rare Collector Gold) ====================
const FORTUNE_SLIPS = [
  { rank: "上上签", title: "构建全绿", verse: "千行落笔如流水，一键编译尽青灯。静待新岁启程，所托皆有回响。", yi: "合入主干、轻装发布、整理架构", ji: "深夜强推、忽略编译告警" },
  { rank: "上上签", title: "一遍通过", verse: "静心构思胜百试，初稿落成即终章。难关自开一径，省却反复折腾。", yi: "写清边界、信任直觉、果断交付", ji: "反复横跳、过度防御封装" },
  { rank: "大吉", title: "算力充盈", verse: "群灵协契各司职，静待花开不焦心。调度有度，事半而功倍。", yi: "拆解任务、并行协作、留白思考", ji: "事必躬亲、抢活单干" },
  { rank: "上上签", title: "灵光乍现", verse: "久寻未解千重雾，偶得清风一念通。答案常在抬头看窗之时。", yi: "散步透气、纸笔草图、记录灵感", ji: "死磕报错、硬撑通宵" },
  { rank: "顺遂", title: "安眠无忧", verse: "线上安澜无夜警，合盖关灯好入眠。守得系统稳健，方能自在长行。", yi: "早睡养神、做好备份、按时下班", ji: "周五晚间大改线上配置" },
  { rank: "上上签", title: "缓存满格", verse: "前人栽树荫后路，复用前缀省千金。轻快响应，每一步都恰到好处。", yi: "复用沉淀、优化索引、保持克制", ji: "盲目重造轮子、无谓堆料" },
  { rank: "大吉", title: "零歧合并", verse: "千条分支终归海，代码合流无杂音。评审顺畅，同频共振。", yi: "小步提交、清晰说明、及时同步", ji: "攒巨型改动、临时改主意" },
  { rank: "中吉", title: "删繁就简", verse: "删去冗枝三百行，顿觉满屏清朗风。少即是多，留白自有力量。", yi: "清理死代码、精简配置、收束范围", ji: "为假想场景提前堆功能" },
  { rank: "上上签", title: "秒级定位", verse: "日志一行明症结，拨云见日不费神。疑难杂症迎刃而解。", yi: "先看实证、最小复现、留存现场", ji: "凭空猜测、盲改多处代码" },
  { rank: "大吉", title: "文档明晰", verse: "寥寥数语道筋骨，来日回看如晤友。好注释是最长情的备忘。", yi: "记下关键决定、画清流转图", ji: "只留模糊口头约定" },
  { rank: "顺遂", title: "接口契合", verse: "前后端契如榫卯，字段严丝不差毫。联调顺滑，一气呵成。", yi: "先定契约、对齐边界、联调自测", ji: "私改返回值而不通知" },
  { rank: "上上签", title: "延迟骤降", verse: "轻舟已过万重山，毫秒之间见真章。卡顿消散，丝滑如镜。", yi: "剖析瓶颈、减少冗余渲染", ji: "未测先猜、盲目微调" },
  { rank: "大吉", title: "优雅收官", verse: "旧岁遗留尽归档，新程轻装再扬帆。给过去画个干净句点。", yi: "清理待办、总结复盘、奖励自己", ji: "旧债未清又开五条新坑" },
  { rank: "中吉", title: "稳如磐石", verse: "任凭风浪起高楼，后台守护自岿然。不抢风头，但永远可靠。", yi: "加固关键路径、观察指标", ji: "在稳定期手痒重构核心" },
  { rank: "上上签", title: "灵感丰收", verse: "脑海星河渐成形，小巧作品自生光。今年宜做一件让自己欢喜的小物。", yi: "打磨细节、做有温度的小工具", ji: "自我否定、迟迟不敢动笔" },
  { rank: "大吉", title: "同行知音", verse: "海内存得同道客，一语点破梦中人。好伙伴与好反馈皆在不远处。", yi: "大方分享作品、真诚请教", ji: "闭门造车、羞于展示半成品" },
  { rank: "顺遂", title: "内存清净", verse: "有借有还无泄漏，长跑百日仍轻盈。清爽的系统，清爽的心境。", yi: "回收闲置定时器、关掉冗余标签", ji: "任由后台进程无节制常驻" },
  { rank: "中吉", title: "渐入佳境", verse: "初看平淡无奇处，深耕数日见微光。节奏稳了，好结果自然来。", yi: "循序渐进、守住专注时段", ji: "急于求成、频繁切换上下文" },
  { rank: "上上签", title: "审美在线", verse: "寸楮留白皆合度，一像素里藏匠心。克制之美，最耐细看。", yi: "雕琢留白与对比度、多端实机看图", ji: "堆砌炫技特效、忽视夜色模式" },
  { rank: "大吉", title: "版本常青", verse: "热更无感悄然落，老友新朋皆称善。平滑升级，润物无声。", yi: "保持向后兼容、写好变更说明", ji: "未经回放校验直接发布" },
  { rank: "中吉", title: "静水深流", verse: "喧嚣屏外自安然，深潜一隅蓄远力。今日适合做一件沉淀底气的事。", yi: "深读源码、补齐短板、泡杯热茶", ji: "刷屏焦虑、被琐事切碎时间" },
  { rank: "顺遂", title: "网络通达", verse: "云端隧道静相通，万里之外如比邻。远程掌控，从容不迫。", yi: "核对路径兼容、保持轻量化", ji: "硬编码绝对地址与隐私信息" },
  { rank: "上上签", title: "心手相应", verse: "想法落地无滞涩，键盘起落皆成章。今天进入心流的速度格外快。", yi: "攻克核心模块、一鼓作气收尾", ji: "被无关弹窗打断节奏" },
  { rank: "大吉", title: "化险为夷", verse: "临门一脚见隐患，发布之前巧补牢。提早发现的问题，都是好消息。", yi: "边界自检、敬畏真实环境", ji: "抱着侥幸心理跳过最后一步验证" },
  { rank: "中吉", title: "清欢有余", verse: "写罢代码看云色，热茶半盏慰平生。生活与作品，都值得被温柔对待。", yi: "抬头远眺、好好吃饭、陪陪家人", ji: "连坐四小时不起身" },
  { rank: "大吉", title: "奇思落地", verse: "昔日随手记一笔，今朝竟成点睛章。小念头也能长出好风景。", yi: "翻翻旧灵感笔记、快速做原型", ji: "总等完美时机才开始" },
  { rank: "上上签", title: "清风启程", verse: "旧历翻篇清气至，新程万里好风光。愿你与所爱之物，皆步履轻盈。", yi: "立一个轻盈目标、写下新年首行代码", ji: "沉溺旧憾、给自己贴标签" },
  { rank: "顺遂", title: "自在从容", verse: "不赶虚名不自扰，按己节奏稳前行。慢半拍，反而看得更清。", yi: "分清主次、把一件事做到透彻", ji: "被他人节奏裹挟" },
  // 3 Rare Collector Gold Foil Slips
  { rank: "典藏金签", title: "天工开物", verse: "巧思破局开新境，众器同心成大器。新岁所造之物，皆自带微光与回响。", yi: "立项开篇、打磨传世小物、开源分享", ji: "妄自菲薄、止步于草图", rare: true },
  { rank: "典藏金签", title: "万象更新", verse: "旧历轻舟已远去，春风先到案头来。一岁有一岁之清欢，一行有一行之笃定。", yi: "定下年度北极星、清简行囊再出发", ji: "频回头看旧账、困于细枝末节", rare: true },
  { rank: "典藏金签", title: "岁岁清欢", verse: "灯火可亲代码净，茶烟未散人已闲。愿你手里有好作品，心里有好风景。", yi: "早睡养气、与友小聚、留白观星", ji: "透支精力、忘记好好生活", rare: true },
];

const CLASSIC_COUNT = 28;
const RARE_INDICES = [28, 29, 30];

// ==================== Cached Persistent Storage (Avoid Repeated JSON.parse) ====================
let _cachedSlip = null;
let _cachedWish = null;

function loadSettings() {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (!raw) return { ...DEFAULT_SETTINGS };
    const p = JSON.parse(raw);
    const validPyro = PYRO_STYLES.some((s) => s.id === p.pyroStyle) ? p.pyroStyle : "random";
    return {
      autoMidnight: p.autoMidnight !== false,
      agentDoneSpark: p.agentDoneSpark !== false,
      ambientFoil: Boolean(p.ambientFoil),
      sound: Boolean(p.sound),
      hideInUndercover: p.hideInUndercover !== false,
      holidayOnly: p.holidayOnly !== false,
      pyroStyle: validPyro,
    };
  } catch (_) {
    return { ...DEFAULT_SETTINGS };
  }
}

function saveSettings(next) {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(next));
  } catch (_) {}
}

function loadWish(forceFresh = false) {
  if (!forceFresh && _cachedWish !== null) return _cachedWish;
  try {
    _cachedWish = String(localStorage.getItem(WISH_KEY) || "").slice(0, 32);
  } catch (_) {
    _cachedWish = "";
  }
  return _cachedWish;
}

function saveWish(text) {
  const clean = String(text || "").slice(0, 32);
  _cachedWish = clean;
  try {
    if (clean) localStorage.setItem(WISH_KEY, clean);
    else localStorage.removeItem(WISH_KEY);
  } catch (_) {}
}

function getLocalDateKey(now = new Date()) {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}

function loadDailySlip(forceFresh = false) {
  const today = getLocalDateKey();
  if (!forceFresh && _cachedSlip && _cachedSlip.date === today) {
    return _cachedSlip;
  }
  try {
    const raw = localStorage.getItem(DAILY_SLIP_KEY);
    if (!raw) {
      _cachedSlip = { date: today, firstIndex: null, currentIndex: null };
      return _cachedSlip;
    }
    const p = JSON.parse(raw);
    if (p.date !== today) {
      _cachedSlip = { date: today, firstIndex: null, currentIndex: null };
      return _cachedSlip;
    }
    const fi = Number.isInteger(p.firstIndex) && p.firstIndex >= 0 && p.firstIndex < FORTUNE_SLIPS.length ? p.firstIndex : null;
    const ci = Number.isInteger(p.currentIndex) && p.currentIndex >= 0 && p.currentIndex < FORTUNE_SLIPS.length ? p.currentIndex : fi;
    _cachedSlip = { date: today, firstIndex: fi, currentIndex: ci };
    return _cachedSlip;
  } catch (_) {
    _cachedSlip = { date: today, firstIndex: null, currentIndex: null };
    return _cachedSlip;
  }
}

function saveDailySlip(state) {
  _cachedSlip = state;
  try {
    localStorage.setItem(DAILY_SLIP_KEY, JSON.stringify(state));
  } catch (_) {}
}

function pickNextSlipIndex(prevIdx) {
  let idx = Math.random() < 0.12
    ? RARE_INDICES[Math.floor(Math.random() * RARE_INDICES.length)]
    : Math.floor(Math.random() * CLASSIC_COUNT);
  if (idx === prevIdx) idx = (idx + 1) % FORTUNE_SLIPS.length;
  return idx;
}

// ==================== Dynamic Year & Calendar Helpers ====================
function pad2(n) {
  return String(Math.max(0, Math.floor(n))).padStart(2, "0");
}

function getSeasonInfo(now = new Date()) {
  const y = now.getFullYear();
  const m = now.getMonth() + 1;
  const d = now.getDate();

  if (m === 12 && (d === 30 || d === 31)) {
    const targetYear = y + 1;
    const targetMs = new Date(targetYear, 0, 1, 0, 0, 0, 0).getTime();
    const diffMs = Math.max(0, targetMs - now.getTime());
    const totalSec = Math.floor(diffMs / 1000);
    const hours = Math.floor(totalSec / 3600);
    const minutes = Math.floor((totalSec % 3600) / 60);
    const seconds = totalSec % 60;
    return {
      phase: "countdown",
      inHolidayWindow: true,
      targetYear,
      remainingMs: diffMs,
      countdownText: `${pad2(hours)}:${pad2(minutes)}:${pad2(seconds)}`,
      statusLabel: "跨年倒计时",
      kicker: `距离 ${targetYear} 新岁启封`,
      badgeTitle: `距离 ${targetYear} 年还有 ${pad2(hours)}:${pad2(minutes)}:${pad2(seconds)}`,
    };
  }

  if (m === 1 && d >= 1 && d <= 5) {
    const targetYear = y;
    return {
      phase: "festival",
      inHolidayWindow: true,
      targetYear,
      remainingMs: 0,
      countdownText: "新岁启封 · 万事顺遂",
      statusLabel: "新岁佳节",
      kicker: `${targetYear} · 岁首吉辰`,
      badgeTitle: `${targetYear} 新年好 · 点击打开元旦跨年彩蛋`,
    };
  }

  const targetYear = y + 1;
  const targetMs = new Date(targetYear, 0, 1, 0, 0, 0, 0).getTime();
  const diffMs = Math.max(0, targetMs - now.getTime());
  const days = Math.floor(diffMs / 86400000);
  const remSec = Math.floor((diffMs % 86400000) / 1000);
  const hours = Math.floor(remSec / 3600);
  const minutes = Math.floor((remSec % 3600) / 60);
  const seconds = remSec % 60;
  return {
    phase: "offseason",
    inHolidayWindow: false,
    targetYear,
    remainingMs: diffMs,
    countdownText: `${days}天 ${pad2(hours)}:${pad2(minutes)}:${pad2(seconds)}`,
    statusLabel: "随时体验",
    kicker: `距 ${targetYear} 元旦`,
    badgeTitle: `元旦跨年彩蛋 · 距 ${targetYear} 年还有 ${days} 天`,
  };
}

function getThemeMode() {
  return typeof document !== "undefined" && document.documentElement.getAttribute("data-theme") === "light" ? "light" : "dark";
}

function isUndercoverActive() {
  return typeof document !== "undefined" && document.documentElement.getAttribute("data-undercover") === "1";
}

function prefersReducedMotion() {
  try {
    return typeof window !== "undefined" && window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  } catch (_) {
    return false;
  }
}

function chineseYearNumeral(year) {
  const digits = ["〇", "一", "二", "三", "四", "五", "六", "七", "八", "九"];
  return String(year)
    .split("")
    .map((c) => digits[Number(c)] ?? c)
    .join("");
}

// ==================== Auto-Closing Web Audio Chime Synthesizer (0 Persistent Audio Threads) ====================
let _audioCtx = null;
let _audioIdleTimer = null;

function closeAudioCtxNow() {
  if (_audioIdleTimer) {
    window.clearTimeout(_audioIdleTimer);
    _audioIdleTimer = null;
  }
  if (_audioCtx) {
    try {
      _audioCtx.close();
    } catch (_) {}
    _audioCtx = null;
  }
}

function scheduleAudioIdleClose() {
  if (_audioIdleTimer) window.clearTimeout(_audioIdleTimer);
  _audioIdleTimer = window.setTimeout(closeAudioCtxNow, AUDIO_IDLE_CLOSE_MS);
}

function getAudioCtx() {
  if (typeof window === "undefined") return null;
  const Ctx = window.AudioContext || window.webkitAudioContext;
  if (!Ctx) return null;
  if (!_audioCtx) {
    try {
      _audioCtx = new Ctx();
    } catch (_) {
      return null;
    }
  }
  if (_audioCtx && _audioCtx.state === "suspended") {
    _audioCtx.resume().catch(() => {});
  }
  scheduleAudioIdleClose();
  return _audioCtx;
}

function playSoftSound(kind) {
  if (!_settings.sound || shouldHideEffects()) return;
  const ctx = getAudioCtx();
  if (!ctx) return;
  const now = ctx.currentTime;

  try {
    if (kind === "tick") {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(784, now);
      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.exponentialRampToValueAtTime(0.045, now + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.28);
      osc.connect(gain).connect(ctx.destination);
      osc.start(now);
      osc.stop(now + 0.3);
    } else if (kind === "burst") {
      const freqs = [523.25, 659.25, 783.99, 1046.5];
      const base = freqs[Math.floor(Math.random() * freqs.length)];
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "triangle";
      osc.frequency.setValueAtTime(base, now);
      osc.frequency.exponentialRampToValueAtTime(base * 1.02, now + 0.38);
      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.exponentialRampToValueAtTime(0.032, now + 0.018);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.44);
      osc.connect(gain).connect(ctx.destination);
      osc.start(now);
      osc.stop(now + 0.46);
    } else if (kind === "slip") {
      [587.33, 880].forEach((f, idx) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = "sine";
        const t = now + idx * 0.06;
        osc.frequency.setValueAtTime(f, t);
        gain.gain.setValueAtTime(0.0001, t);
        gain.gain.exponentialRampToValueAtTime(0.036, t + 0.015);
        gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.32);
        osc.connect(gain).connect(ctx.destination);
        osc.start(t);
        osc.stop(t + 0.34);
      });
    } else if (kind === "midnight") {
      [523.25, 659.25, 783.99, 1046.5].forEach((f, idx) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = "sine";
        const t = now + idx * 0.12;
        osc.frequency.setValueAtTime(f, t);
        gain.gain.setValueAtTime(0.0001, t);
        gain.gain.exponentialRampToValueAtTime(0.05, t + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.78);
        osc.connect(gain).connect(ctx.destination);
        osc.start(t);
        osc.stop(t + 0.8);
      });
    }
  } catch (_) {}
}

// ==================== Global State & Subscription ====================
let _settings = loadSettings();
const _listeners = new Set();
let _openModalFn = null;
let _closeModalFn = null;
let _showHoverPeekFn = null;
let _hideHoverPeekFn = null;
let _startMidnightRevealFn = null;
let _lastActivityAt = Date.now();
let _activityListenersBound = false;

function shouldHideEffects() {
  return Boolean(_settings.hideInUndercover && isUndercoverActive());
}

function notifyAll() {
  const snap = {
    settings: { ..._settings },
    theme: getThemeMode(),
    undercover: isUndercoverActive(),
  };
  for (const fn of _listeners) {
    try {
      fn(snap);
    } catch (_) {}
  }
}

function subscribe(fn) {
  _listeners.add(fn);
  return () => _listeners.delete(fn);
}

function onUserActivity() {
  const now = Date.now();
  const wasIdle = now - _lastActivityAt > 45000;
  _lastActivityAt = now;
  if (wasIdle && _settings.ambientFoil) syncAmbientFoil();
}

function syncActivityListeners() {
  const need = Boolean(_settings.ambientFoil && !shouldHideEffects());
  if (need && !_activityListenersBound) {
    window.addEventListener("pointermove", onUserActivity, { passive: true });
    window.addEventListener("keydown", onUserActivity, { passive: true });
    _activityListenersBound = true;
  } else if (!need && _activityListenersBound) {
    window.removeEventListener("pointermove", onUserActivity);
    window.removeEventListener("keydown", onUserActivity);
    _activityListenersBound = false;
  }
}

function updateSettings(patch) {
  _settings = { ..._settings, ...patch };
  saveSettings(_settings);
  if (!_settings.sound) closeAudioCtxNow();
  syncActivityListeners();
  syncTopbarBadge();
  syncAmbientFoil();
  scheduleNextMaintenance();
  if (shouldHideEffects()) {
    clearAllCanvasFx();
    closeAudioCtxNow();
    _hideHoverPeekFn?.(true);
    _closeModalFn?.();
  }
  notifyAll();
}

// ==================== Ephemeral Zero-VRAM + Zero-GC Typed-Array Firework Engine ====================
let _canvasEl = null;
let _ctx = null;
let _rafId = null;
let _lastFrameTs = 0;
let _canvasW = 0;
let _canvasH = 0;

// In-place compacted arrays (zero per-frame array allocations)
const _rockets = [];
const _sparks = [];
const _crackles = [];
const _foils = [];
const _ambientFoils = [];
const _celebrationTimers = [];

const DARK_PALETTES = {
  starfall: ["#f6dc9e", "#fff8e8", "#a8d0f5", "#e8be72"],
  willow: ["#f7dfa4", "#e8bd70", "#fff4da", "#d7a354"],
  "cinnabar-ring": ["#ef6a58", "#f6a28f", "#f6dc9e", "#fff7e5"],
};

const LIGHT_PALETTES = {
  starfall: ["#b57a20", "#d49a3a", "#3d6e9e", "#8f5c16"],
  willow: ["#b87b1e", "#d49a3c", "#966114", "#c98e30"],
  "cinnabar-ring": ["#c93b2b", "#de6150", "#b87b1e", "#9a2a1e"],
};

function ensureCanvas() {
  if (typeof document === "undefined" || !document.body) return null;
  if (_canvasEl && _canvasEl.isConnected) return _canvasEl;

  const old = document.getElementById("nys-fx-canvas");
  if (old) old.remove();

  const c = document.createElement("canvas");
  c.id = "nys-fx-canvas";
  c.className = "nys-fx-canvas";
  c.setAttribute("aria-hidden", "true");
  document.body.appendChild(c);
  _canvasEl = c;
  _ctx = c.getContext("2d", { alpha: true });
  resizeCanvas();
  return c;
}

function resizeCanvas() {
  if (!_canvasEl || !_ctx) return;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const w = window.innerWidth || 1280;
  const h = window.innerHeight || 800;
  _canvasW = w;
  _canvasH = h;
  const bw = Math.floor(w * dpr);
  const bh = Math.floor(h * dpr);
  if (_canvasEl.width !== bw || _canvasEl.height !== bh) {
    _canvasEl.width = bw;
    _canvasEl.height = bh;
  }
  _ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
}

// Immediately frees 100% of GPU/compositor bitmap RAM (0 MB at idle!)
function teardownCanvas() {
  if (_rafId) {
    window.cancelAnimationFrame(_rafId);
    _rafId = null;
  }
  if (_canvasEl) {
    _canvasEl.width = 0;
    _canvasEl.height = 0;
    if (_canvasEl.parentNode) _canvasEl.parentNode.removeChild(_canvasEl);
  }
  _canvasEl = null;
  _ctx = null;
  _canvasW = 0;
  _canvasH = 0;
}

function clearAllCanvasFx() {
  _rockets.length = 0;
  _sparks.length = 0;
  _crackles.length = 0;
  _foils.length = 0;
  _ambientFoils.length = 0;
  for (let i = 0; i < _celebrationTimers.length; i++) {
    window.clearTimeout(_celebrationTimers[i]);
  }
  _celebrationTimers.length = 0;
  teardownCanvas();
}

function isAmbientAllowedNow() {
  if (!_settings.ambientFoil) return false;
  if (shouldHideEffects() || prefersReducedMotion()) return false;
  if (typeof document !== "undefined" && document.hidden) return false;
  if (Date.now() - _lastActivityAt > 45000) return false;
  return true;
}

function seedAmbientFoils() {
  const w = window.innerWidth || 1280;
  const h = window.innerHeight || 800;
  const count = w <= 768 ? 10 : 14;
  _ambientFoils.length = 0;
  for (let i = 0; i < count; i++) {
    const onLeft = i % 2 === 0;
    const margin = Math.max(48, w * 0.13);
    const x = onLeft ? 10 + Math.random() * margin : w - 10 - Math.random() * margin;
    _ambientFoils.push({
      x,
      y: Math.random() * h,
      vy: 10 + Math.random() * 14,
      vx: (Math.random() - 0.5) * 7,
      size: 2.3 + Math.random() * 2.5,
      rot: Math.random() * Math.PI * 2,
      vrot: (Math.random() - 0.5) * 1.4,
      swayPhase: Math.random() * Math.PI * 2,
      alpha: 0.20 + Math.random() * 0.22,
      onLeft,
    });
  }
}

function syncAmbientFoil() {
  if (isAmbientAllowedNow()) {
    ensureCanvas();
    if (_ambientFoils.length === 0) seedAmbientFoils();
    startLoop();
  } else {
    _ambientFoils.length = 0;
    if (_rockets.length === 0 && _sparks.length === 0 && _crackles.length === 0 && _foils.length === 0) {
      teardownCanvas();
    }
  }
}

function startLoop() {
  if (_rafId || shouldHideEffects()) return;
  ensureCanvas();
  _lastFrameTs = performance.now();
  _rafId = window.requestAnimationFrame(tickCanvas);
}

// Ring-buffer trail helper (zero heap objects per frame!)
function pushTrailPoint(ent, x, y) {
  const cap = ent.trailCap;
  const slot = ent.trailHead;
  ent.trailBuf[slot * 2] = x;
  ent.trailBuf[slot * 2 + 1] = y;
  ent.trailHead = (slot + 1) % cap;
  if (ent.trailLen < cap) ent.trailLen += 1;
}

function drawTaperedRingTrail(ctx, ent, color, baseAlpha, baseWidth) {
  const len = ent.trailLen;
  if (len < 2) return;
  const cap = ent.trailCap;
  const buf = ent.trailBuf;
  const startIdx = (ent.trailHead - len + cap) % cap;

  // Draw in 3 smooth tapered bands (4-5x fewer canvas strokes than per-segment drawing!)
  const bands = len >= 6 ? 3 : 2;
  for (let b = 0; b < bands; b++) {
    const i0 = Math.floor((b * (len - 1)) / bands);
    const i1 = Math.floor(((b + 1) * (len - 1)) / bands);
    if (i1 <= i0) continue;
    const ratio = (b + 1) / bands;

    ctx.beginPath();
    let idx = (startIdx + i0) % cap;
    ctx.moveTo(buf[idx * 2], buf[idx * 2 + 1]);
    for (let k = i0 + 1; k <= i1; k++) {
      idx = (startIdx + k) % cap;
      ctx.lineTo(buf[idx * 2], buf[idx * 2 + 1]);
    }
    ctx.strokeStyle = color;
    ctx.globalAlpha = baseAlpha * ratio * ratio * 0.92;
    ctx.lineWidth = baseWidth * (0.35 + 0.65 * ratio);
    ctx.stroke();
  }
}

function pushCapped(arr, item, maxLen) {
  if (arr.length >= maxLen) {
    arr.shift(); // only triggered under extreme spam-click overflow
  }
  arr.push(item);
}

function resolvePyroStyle(hint) {
  const styles = ["starfall", "willow", "cinnabar-ring"];
  if (hint && styles.includes(hint)) return hint;
  if (_settings.pyroStyle && styles.includes(_settings.pyroStyle)) return _settings.pyroStyle;
  return styles[Math.floor(Math.random() * styles.length)];
}

function spawnFireworkBurst(x, y, styleHint = null, scale = 1.0) {
  if (shouldHideEffects()) return;
  ensureCanvas();

  const isLight = getThemeMode() === "light";
  const reduced = prefersReducedMotion();
  const density = reduced ? 0.52 : 1.0;
  const kind = resolvePyroStyle(styleHint);
  const pal = (isLight ? LIGHT_PALETTES : DARK_PALETTES)[kind];

  playSoftSound("burst");

  // Soft bloom halo (zero gradient allocation in rAF)
  pushCapped(
    _sparks,
    {
      isHalo: true,
      x,
      y,
      radius: (kind === "willow" ? 68 : 60) * scale,
      age: 0,
      life: 0.42,
      color: pal[0],
      innerColor: isLight ? pal[1] : "#fff9ea",
    },
    MAX_SPARKS
  );

  const makeRay = (vx, vy, drag, gravity, life, color, width, cap, twinkle, crackleAt) => {
    const buf = new Float32Array(cap * 2);
    buf[0] = x;
    buf[1] = y;
    pushCapped(
      _sparks,
      {
        isHalo: false,
        x,
        y,
        vx,
        vy,
        drag,
        gravity,
        age: 0,
        life,
        color,
        width,
        trailBuf: buf,
        trailCap: cap,
        trailHead: 1 % cap,
        trailLen: 1,
        twinkle,
        crackleAt,
        crackled: false,
      },
      MAX_SPARKS
    );
  };

  if (kind === "cinnabar-ring") {
    const outerCount = Math.max(16, Math.round(46 * scale * density));
    for (let i = 0; i < outerCount; i++) {
      const a = (Math.PI * 2 * i) / outerCount + (Math.random() - 0.5) * 0.05;
      const spd = (142 + Math.random() * 58) * scale;
      makeRay(
        Math.cos(a) * spd,
        Math.sin(a) * spd,
        0.966,
        34,
        1.25 + Math.random() * 0.42,
        i % 3 === 0 ? pal[1] : pal[0],
        (1.8 + Math.random() * 0.55) * Math.max(0.8, scale),
        12,
        false,
        i % 4 === 0 ? 0.62 + Math.random() * 0.16 : 0
      );
    }
    const innerCount = Math.max(10, Math.round(24 * scale * density));
    for (let i = 0; i < innerCount; i++) {
      const a = (Math.PI * 2 * i) / innerCount;
      const spd = (74 + Math.random() * 18) * scale;
      makeRay(
        Math.cos(a) * spd,
        Math.sin(a) * spd,
        0.962,
        26,
        0.95 + Math.random() * 0.28,
        pal[2],
        1.45 * Math.max(0.8, scale),
        8,
        true,
        0
      );
    }
  } else if (kind === "willow") {
    const count = Math.max(18, Math.round(48 * scale * density));
    for (let i = 0; i < count; i++) {
      const a = (Math.PI * 2 * i) / count + (Math.random() - 0.5) * 0.09;
      const spd = (108 + Math.random() * 98) * scale;
      makeRay(
        Math.cos(a) * spd,
        Math.sin(a) * spd - 24 * scale,
        0.968,
        72,
        1.75 + Math.random() * 0.52,
        pal[i % pal.length],
        (1.6 + Math.random() * 0.45) * Math.max(0.8, scale),
        16,
        true,
        i % 5 === 0 ? 0.58 + Math.random() * 0.2 : 0
      );
    }
  } else {
    const count = Math.max(18, Math.round(50 * scale * density));
    for (let i = 0; i < count; i++) {
      const a = (Math.PI * 2 * i) / count + (Math.random() - 0.5) * 0.08;
      const spd = (122 + Math.random() * 94) * scale;
      makeRay(
        Math.cos(a) * spd,
        Math.sin(a) * spd,
        0.965,
        44,
        1.38 + Math.random() * 0.45,
        pal[i % pal.length],
        (1.7 + Math.random() * 0.55) * Math.max(0.8, scale),
        12,
        true,
        i % 3 === 0 ? 0.54 + Math.random() * 0.22 : 0
      );
    }
  }

  startLoop();
}

function spawnSilverCrackle(x, y) {
  const isLight = getThemeMode() === "light";
  const color = isLight ? "#c48d32" : "#ffffff";
  for (let i = 0; i < 4; i++) {
    const a = Math.random() * Math.PI * 2;
    const spd = 22 + Math.random() * 34;
    pushCapped(
      _crackles,
      {
        x,
        y,
        vx: Math.cos(a) * spd,
        vy: Math.sin(a) * spd,
        age: 0,
        life: 0.24 + Math.random() * 0.22,
        size: 1.4 + Math.random() * 1.1,
        color,
      },
      MAX_CRACKLES
    );
  }
}

function launchPoliteFirework(opts = {}) {
  if (shouldHideEffects()) return;
  ensureCanvas();
  const w = _canvasW || window.innerWidth || 1280;
  const h = _canvasH || window.innerHeight || 800;
  const scale = typeof opts.scale === "number" ? opts.scale : 1.0;

  let targetX = opts.x;
  let targetY = opts.y;

  if (typeof targetX !== "number" || typeof targetY !== "number") {
    const zone = opts.zone || (Math.random() < 0.36 ? "left" : Math.random() < 0.72 ? "right" : "top");
    if (zone === "left") {
      targetX = w * (0.11 + Math.random() * 0.18);
      targetY = h * (0.17 + Math.random() * 0.24);
    } else if (zone === "right") {
      targetX = w * (0.71 + Math.random() * 0.18);
      targetY = h * (0.17 + Math.random() * 0.24);
    } else if (zone === "corner-tr") {
      targetX = w * (0.83 + Math.random() * 0.09);
      targetY = h * (0.15 + Math.random() * 0.11);
    } else if (zone === "corner-br") {
      targetX = w * (0.83 + Math.random() * 0.09);
      targetY = h * (0.68 + Math.random() * 0.12);
    } else {
      targetX = w * (0.26 + Math.random() * 0.48);
      targetY = h * (0.13 + Math.random() * 0.16);
    }
  }

  if (opts.instant) {
    spawnFireworkBurst(targetX, targetY, opts.style || null, scale);
    return;
  }

  const startX = typeof opts.startX === "number" ? opts.startX : targetX + (Math.random() - 0.5) * 68;
  const startY = typeof opts.startY === "number" ? opts.startY : Math.min(h - 10, targetY + (165 + Math.random() * 145) * scale);
  const ctrlX = (startX + targetX) * 0.5 + (targetX > startX ? -26 : 26);
  const ctrlY = (startY + targetY) * 0.5 - 32;
  const duration = (0.38 + Math.random() * 0.16) * Math.max(0.8, scale);
  const cap = 10;
  const buf = new Float32Array(cap * 2);
  buf[0] = startX;
  buf[1] = startY;

  pushCapped(
    _rockets,
    {
      x: startX,
      y: startY,
      startX,
      startY,
      ctrlX,
      ctrlY,
      targetX,
      targetY,
      age: 0,
      duration,
      style: opts.style || null,
      scale,
      trailBuf: buf,
      trailCap: cap,
      trailHead: 1,
      trailLen: 1,
    },
    MAX_ROCKETS
  );

  startLoop();
}

function spawnSlipGoldFoils(originRect = null, extraCollector = false) {
  if (shouldHideEffects()) return;
  ensureCanvas();
  const w = _canvasW || window.innerWidth || 1280;
  const h = _canvasH || window.innerHeight || 800;
  const cx = originRect ? originRect.left + originRect.width * 0.5 : w * 0.62;
  const topY = originRect ? originRect.top + 28 : h * 0.3;
  const spreadW = originRect ? originRect.width * 0.78 : 250;
  const count = prefersReducedMotion() ? 6 : extraCollector ? 22 : 13;

  for (let i = 0; i < count; i++) {
    pushCapped(
      _foils,
      {
        x: cx + (Math.random() - 0.5) * spreadW,
        y: topY + (Math.random() - 0.5) * 26,
        vx: (Math.random() - 0.5) * (extraCollector ? 52 : 34),
        vy: 26 + Math.random() * 48,
        size: 3.1 + Math.random() * 2.9,
        rot: Math.random() * Math.PI * 2,
        vrot: (Math.random() - 0.5) * 4.5,
        age: 0,
        life: 1.55 + Math.random() * 0.75,
        cinnabar: !extraCollector && i % 5 === 0,
      },
      MAX_FOILS
    );
  }
  startLoop();
}

function launchMidnightWaves(targetYear, { isRealMidnight = false } = {}) {
  if (shouldHideEffects()) return;
  playSoftSound("midnight");

  const w = window.innerWidth || 1280;
  const h = window.innerHeight || 800;

  const cues = [
    { delay: 0, x: w * 0.21, y: h * 0.28, style: "cinnabar-ring", scale: 1.12, instant: true },
    { delay: 140, x: w * 0.79, y: h * 0.26, style: "starfall", scale: 1.12, instant: true },
    { delay: 320, x: w * 0.50, y: h * 0.16, style: "willow", scale: 0.96, instant: true },
    { delay: 1450, x: w * 0.16, y: h * 0.36, style: "willow", scale: 1.05 },
    { delay: 1680, x: w * 0.84, y: h * 0.34, style: "cinnabar-ring", scale: 1.08 },
    { delay: 1960, x: w * 0.34, y: h * 0.19, style: "starfall", scale: 0.95 },
    { delay: 3150, x: w * 0.68, y: h * 0.20, style: "starfall", scale: 1.05 },
    { delay: 3420, x: w * 0.24, y: h * 0.25, style: "willow", scale: 1.1 },
    { delay: 3720, x: w * 0.78, y: h * 0.30, style: "cinnabar-ring", scale: 1.06 },
  ];

  for (let i = 0; i < cues.length; i++) {
    const c = cues[i];
    const tid = window.setTimeout(() => {
      if (shouldHideEffects()) return;
      launchPoliteFirework({
        x: c.x,
        y: c.y,
        style: c.style,
        scale: c.scale,
        instant: Boolean(c.instant),
      });
    }, c.delay);
    _celebrationTimers.push(tid);
  }

  if (isRealMidnight) {
    try {
      localStorage.setItem(CELEBRATED_YEAR_KEY, String(targetYear));
    } catch (_) {}
  }
}

function tickCanvas(ts) {
  _rafId = null;
  if (!_ctx || !_canvasEl || shouldHideEffects()) {
    teardownCanvas();
    return;
  }

  const dt = Math.min(0.05, Math.max(0.004, (ts - _lastFrameTs) / 1000));
  _lastFrameTs = ts;

  const w = _canvasW || window.innerWidth || 1280;
  const h = _canvasH || window.innerHeight || 800;
  const isLight = getThemeMode() === "light";

  _ctx.clearRect(0, 0, w, h);

  // 1. Ambient edge gold foil
  if (isAmbientAllowedNow()) {
    if (_ambientFoils.length === 0) seedAmbientFoils();
    _ctx.save();
    _ctx.fillStyle = isLight ? "#b8822e" : "#ebd094";
    for (let i = 0; i < _ambientFoils.length; i++) {
      const f = _ambientFoils[i];
      f.swayPhase += dt * 1.15;
      f.y += f.vy * dt;
      f.x += (f.vx + Math.sin(f.swayPhase) * 9) * dt;
      f.rot += f.vrot * dt;

      if (f.y > h + 12) {
        const margin = Math.max(48, w * 0.13);
        f.y = -10;
        f.x = f.onLeft ? 10 + Math.random() * margin : w - 10 - Math.random() * margin;
      }

      _ctx.save();
      _ctx.translate(f.x, f.y);
      _ctx.rotate(f.rot);
      _ctx.globalAlpha = f.alpha * (0.72 + 0.28 * Math.sin(f.swayPhase * 1.6));
      _ctx.beginPath();
      _ctx.moveTo(0, -f.size);
      _ctx.lineTo(f.size * 0.58, 0);
      _ctx.lineTo(0, f.size);
      _ctx.lineTo(-f.size * 0.58, 0);
      _ctx.closePath();
      _ctx.fill();
      _ctx.restore();
    }
    _ctx.restore();
  } else if (_ambientFoils.length > 0) {
    _ambientFoils.length = 0;
  }

  // 2. Curved Ascent Rockets (in-place compaction)
  if (_rockets.length > 0) {
    _ctx.save();
    _ctx.lineCap = "round";
    const trailColor = isLight ? "#b87c24" : "#f5dca0";
    const headColor = isLight ? "#c93b2b" : "#fff9ea";
    let writeIdx = 0;
    for (let i = 0; i < _rockets.length; i++) {
      const r = _rockets[i];
      r.age += dt;
      const t = Math.min(1, r.age / r.duration);
      const u = 1 - Math.pow(1 - t, 2.0);
      const inv = 1 - u;
      r.x = inv * inv * r.startX + 2 * inv * u * r.ctrlX + u * u * r.targetX;
      r.y = inv * inv * r.startY + 2 * inv * u * r.ctrlY + u * u * r.targetY;
      pushTrailPoint(r, r.x, r.y);

      drawTaperedRingTrail(_ctx, r, trailColor, isLight ? 0.78 : 0.90, 1.9);

      _ctx.beginPath();
      _ctx.arc(r.x, r.y, 2.1, 0, Math.PI * 2);
      _ctx.fillStyle = headColor;
      _ctx.globalAlpha = 0.92;
      _ctx.fill();

      if (t >= 1) {
        spawnFireworkBurst(r.targetX, r.targetY, r.style, r.scale);
      } else {
        _rockets[writeIdx++] = r;
      }
    }
    _rockets.length = writeIdx;
    _ctx.restore();
  }

  // 3. Firework Blooms & Tapered Filaments (in-place compaction + zero gradient alloc)
  if (_sparks.length > 0) {
    _ctx.save();
    _ctx.globalCompositeOperation = isLight ? "source-over" : "lighter";
    _ctx.lineCap = "round";
    const dt60 = dt * 60;
    let writeIdx = 0;

    for (let i = 0; i < _sparks.length; i++) {
      const s = _sparks[i];
      s.age += dt;
      if (s.age >= s.life) continue;
      const p = s.age / s.life;
      const fade = Math.pow(1 - p, 1.45);

      if (s.isHalo) {
        // Lightweight 2-layer concentric glow (zero CanvasGradient heap allocations per frame!)
        const curR = s.radius * (0.45 + p * 0.95);
        _ctx.fillStyle = s.color;
        _ctx.globalAlpha = fade * (isLight ? 0.14 : 0.22);
        _ctx.beginPath();
        _ctx.arc(s.x, s.y, curR, 0, Math.PI * 2);
        _ctx.fill();

        _ctx.fillStyle = s.innerColor;
        _ctx.globalAlpha = fade * (isLight ? 0.24 : 0.34);
        _ctx.beginPath();
        _ctx.arc(s.x, s.y, curR * 0.42, 0, Math.PI * 2);
        _ctx.fill();

        _sparks[writeIdx++] = s;
        continue;
      }

      const dragStep = Math.pow(s.drag, dt60);
      s.vx *= dragStep;
      s.vy = s.vy * dragStep + s.gravity * dt;
      s.x += s.vx * dt;
      s.y += s.vy * dt;
      pushTrailPoint(s, s.x, s.y);

      if (s.crackleAt > 0 && !s.crackled && p >= s.crackleAt) {
        s.crackled = true;
        spawnSilverCrackle(s.x, s.y);
      }

      let alpha = fade * (isLight ? 0.90 : 0.96);
      if (s.twinkle && p > 0.42) {
        alpha *= 0.55 + 0.45 * Math.sin(s.age * 38 + s.x);
      }

      drawTaperedRingTrail(_ctx, s, s.color, alpha, s.width);

      _ctx.beginPath();
      _ctx.arc(s.x, s.y, s.width * 0.85, 0, Math.PI * 2);
      _ctx.fillStyle = isLight ? s.color : "#fffaf0";
      _ctx.globalAlpha = Math.min(1, alpha * 0.96);
      _ctx.fill();

      _sparks[writeIdx++] = s;
    }
    _sparks.length = writeIdx;
    _ctx.restore();
  }

  // 4. Secondary Silver Crackle Starlets (in-place compaction)
  if (_crackles.length > 0) {
    _ctx.save();
    _ctx.globalCompositeOperation = isLight ? "source-over" : "lighter";
    let writeIdx = 0;
    for (let i = 0; i < _crackles.length; i++) {
      const c = _crackles[i];
      c.age += dt;
      if (c.age >= c.life) continue;
      c.x += c.vx * dt;
      c.y += c.vy * dt + 14 * dt;
      const a = (1 - c.age / c.life) * (0.5 + 0.5 * Math.sin(c.age * 52));
      _ctx.globalAlpha = a * 0.9;
      _ctx.fillStyle = c.color;
      const r = c.size;
      _ctx.fillRect(c.x - r, c.y - 0.5, r * 2, 1);
      _ctx.fillRect(c.x - 0.5, c.y - r, 1, r * 2);
      _crackles[writeIdx++] = c;
    }
    _crackles.length = writeIdx;
    _ctx.restore();
  }

  // 5. One-shot slip draw gold foils (in-place compaction)
  if (_foils.length > 0) {
    _ctx.save();
    let writeIdx = 0;
    for (let i = 0; i < _foils.length; i++) {
      const f = _foils[i];
      f.age += dt;
      if (f.age >= f.life) continue;
      f.vy += 26 * dt;
      f.x += (f.vx + Math.sin(f.age * 5 + f.rot) * 14) * dt;
      f.y += f.vy * dt;
      f.rot += f.vrot * dt;

      const fade = 1 - Math.pow(f.age / f.life, 2);
      _ctx.save();
      _ctx.translate(f.x, f.y);
      _ctx.rotate(f.rot);
      _ctx.globalAlpha = fade * (isLight ? 0.82 : 0.88);
      _ctx.fillStyle = f.cinnabar
        ? isLight ? "#c93b2b" : "#e36050"
        : isLight ? "#b8822e" : "#f2d294";
      _ctx.beginPath();
      _ctx.moveTo(0, -f.size);
      _ctx.lineTo(f.size * 0.62, 0);
      _ctx.lineTo(0, f.size);
      _ctx.lineTo(-f.size * 0.62, 0);
      _ctx.closePath();
      _ctx.fill();
      _ctx.restore();
      _foils[writeIdx++] = f;
    }
    _foils.length = writeIdx;
    _ctx.restore();
  }

  // Ephemeral Zero-VRAM Guarantee: teardown canvas & release 100% GPU bitmap the instant idle!
  const hasWork =
    _rockets.length > 0 ||
    _sparks.length > 0 ||
    _crackles.length > 0 ||
    _foils.length > 0 ||
    (_ambientFoils.length > 0 && isAmbientAllowedNow());

  if (hasWork) {
    _rafId = window.requestAnimationFrame(tickCanvas);
  } else {
    teardownCanvas();
  }
}

// ==================== Postcard-Grade 2x Retina Fortune PNG (with Offline QR & Immediate Buffer Release) ====================
function wrapLines(ctx, text, maxWidth) {
  const chars = Array.from(String(text || ""));
  const lines = [];
  let current = "";
  for (const ch of chars) {
    const test = current + ch;
    if (ctx.measureText(test).width > maxWidth && current) {
      lines.push(current);
      current = ch;
    } else {
      current = test;
    }
  }
  if (current) lines.push(current);
  return lines;
}

function drawRoundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function drawCornerFret(ctx, x, y, dx, dy, color) {
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.1;
  ctx.beginPath();
  ctx.moveTo(x, y + dy * 14);
  ctx.lineTo(x, y);
  ctx.lineTo(x + dx * 14, y);
  ctx.moveTo(x + dx * 5, y + dy * 10);
  ctx.lineTo(x + dx * 5, y + dy * 5);
  ctx.lineTo(x + dx * 10, y + dy * 5);
  ctx.stroke();
}

function drawOfflineQrCode(ctx, x, y, size, fgColor = "#182232") {
  drawRoundRect(ctx, x, y, size, size, 6);
  ctx.fillStyle = "#FFFFFF";
  ctx.fill();
  ctx.strokeStyle = "rgba(176, 126, 50, 0.34)";
  ctx.lineWidth = 0.8;
  ctx.stroke();

  const cell = size / QR_TOTAL_MODULES;
  ctx.fillStyle = fgColor;
  for (let r = 0; r < QR_MODULE_SIZE; r++) {
    const bits = QR_ROW_BITS[r];
    for (let c = 0; c < QR_MODULE_SIZE; c++) {
      if ((bits >> (QR_MODULE_SIZE - 1 - c)) & 1) {
        const rx = x + (c + QR_QUIET_MODULES) * cell;
        const ry = y + (r + QR_QUIET_MODULES) * cell;
        ctx.fillRect(rx, ry, cell + 0.08, cell + 0.08);
      }
    }
  }
}

function renderFortuneCardCanvas(slip, slipIdx, targetYear, themeMode, customWish = "") {
  const W = 440;
  const H = 620;
  const scale = 2; // 880x1240 crisp 2x Retina Postcard PNG
  const canvas = document.createElement("canvas");
  canvas.width = W * scale;
  canvas.height = H * scale;
  const ctx = canvas.getContext("2d");
  ctx.scale(scale, scale);

  const isLight = themeMode === "light";
  const isRare = Boolean(slip.rare);
  const pal = isLight
    ? {
        bgTop: isRare ? "#FFFBF1" : "#FCF9F1",
        bgBot: isRare ? "#F2E3C2" : "#F2E8D4",
        frameOuter: isRare ? "#C69032" : "#C49A52",
        frameInner: isRare ? "rgba(198, 144, 50, 0.44)" : "rgba(176, 126, 50, 0.34)",
        cinnabar: "#C93B2B",
        cinnabarDeep: "#9D261A",
        gold: "#A67326",
        goldSoft: "rgba(176, 126, 50, 0.14)",
        text: "#1B2029",
        textSoft: "#444E60",
        textMuted: "#7B8393",
        yiBg: "rgba(201, 59, 43, 0.10)",
        jiBg: "rgba(176, 126, 50, 0.13)",
        fiber: "rgba(154, 114, 50, 0.075)",
        qrFg: "#1B2331",
      }
    : {
        bgTop: isRare ? "#1D1A15" : "#141A27",
        bgBot: isRare ? "#10131C" : "#0C1019",
        frameOuter: isRare ? "rgba(244, 212, 142, 0.78)" : "rgba(226, 184, 112, 0.56)",
        frameInner: isRare ? "rgba(244, 212, 142, 0.34)" : "rgba(226, 184, 112, 0.22)",
        cinnabar: "#D94C3C",
        cinnabarDeep: "#A82C1F",
        gold: "#E4BC74",
        goldSoft: "rgba(226, 184, 112, 0.14)",
        text: "#F4F1EA",
        textSoft: "#C4CAD6",
        textMuted: "#828CA0",
        yiBg: "rgba(217, 76, 60, 0.18)",
        jiBg: "rgba(226, 184, 112, 0.14)",
        fiber: "rgba(244, 216, 159, 0.12)",
        qrFg: "#141C2B",
      };

  const bg = ctx.createLinearGradient(0, 0, W, H);
  bg.addColorStop(0, pal.bgTop);
  bg.addColorStop(1, pal.bgBot);
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, W, H);

  const aura = ctx.createRadialGradient(W * 0.80, 96, 8, W * 0.80, 96, 220);
  aura.addColorStop(0, isRare ? "rgba(226, 178, 88, 0.24)" : "rgba(212, 163, 89, 0.15)");
  aura.addColorStop(1, "rgba(212, 163, 89, 0)");
  ctx.fillStyle = aura;
  ctx.fillRect(0, 0, W, H);

  if (isLight) {
    ctx.strokeStyle = pal.fiber;
    ctx.lineWidth = 0.7;
    for (let i = 0; i < 64; i++) {
      const fx = ((i * 73 + 19) % (W - 36)) + 18;
      const fy = ((i * 127 + 29) % (H - 36)) + 18;
      const ang = ((i * 37) % 180) * (Math.PI / 180);
      const len = 5 + (i % 7) * 1.4;
      ctx.beginPath();
      ctx.moveTo(fx, fy);
      ctx.lineTo(fx + Math.cos(ang) * len, fy + Math.sin(ang) * len);
      ctx.stroke();
    }
  } else {
    ctx.fillStyle = pal.fiber;
    for (let i = 0; i < 58; i++) {
      const px = ((i * 89 + 31) % (W - 44)) + 22;
      const py = ((i * 137 + 47) % (H - 44)) + 22;
      const r = (i % 3) * 0.45 + 0.45;
      ctx.beginPath();
      ctx.arc(px, py, r, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  drawRoundRect(ctx, 16, 16, W - 32, H - 32, 14);
  ctx.strokeStyle = pal.frameOuter;
  ctx.lineWidth = isRare ? 1.5 : 1.15;
  ctx.stroke();

  drawRoundRect(ctx, 24, 24, W - 48, H - 48, 10);
  ctx.strokeStyle = pal.frameInner;
  ctx.lineWidth = 0.85;
  ctx.stroke();

  drawCornerFret(ctx, 30, 30, 1, 1, pal.frameOuter);
  drawCornerFret(ctx, W - 30, 30, -1, 1, pal.frameOuter);
  drawCornerFret(ctx, 30, H - 30, 1, -1, pal.frameOuter);
  drawCornerFret(ctx, W - 30, H - 30, -1, -1, pal.frameOuter);

  const sx = 58;
  const sy = 60;
  ctx.strokeStyle = pal.gold;
  ctx.lineWidth = 1.15;
  ctx.lineCap = "round";
  for (let i = 0; i < 8; i++) {
    const a = (Math.PI * 2 * i) / 8;
    const r1 = 4;
    const r2 = i % 2 === 0 ? 11 : 7.5;
    ctx.beginPath();
    ctx.moveTo(sx + Math.cos(a) * r1, sy + Math.sin(a) * r1);
    ctx.lineTo(sx + Math.cos(a) * r2, sy + Math.sin(a) * r2);
    ctx.stroke();
  }
  ctx.fillStyle = pal.cinnabar;
  ctx.beginPath();
  ctx.arc(sx, sy, 2.3, 0, Math.PI * 2);
  ctx.fill();

  ctx.fillStyle = pal.gold;
  ctx.font = '600 12.5px "PingFang SC", "Microsoft YaHei", system-ui, sans-serif';
  ctx.fillText(`${chineseYearNumeral(targetYear)} · 新岁代码上上签`, 80, 57);

  ctx.fillStyle = pal.textMuted;
  ctx.font = '500 11px "PingFang SC", "Microsoft YaHei", system-ui, sans-serif';
  ctx.fillText(`第 ${pad2(slipIdx + 1)} 签 · ${getLocalDateKey()}`, 80, 74);

  if (isRare) {
    drawRoundRect(ctx, W - 110, 48, 66, 24, 12);
    const rg = ctx.createLinearGradient(W - 110, 48, W - 44, 72);
    rg.addColorStop(0, "#D7A243");
    rg.addColorStop(1, "#A67322");
    ctx.fillStyle = rg;
    ctx.fill();
    ctx.fillStyle = "#FFF8E8";
    ctx.font = '700 11px "PingFang SC", "Microsoft YaHei", sans-serif';
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText("✦ 典藏", W - 77, 60.5);
    ctx.textAlign = "left";
    ctx.textBaseline = "alphabetic";
  }

  ctx.strokeStyle = pal.frameInner;
  ctx.lineWidth = 0.9;
  ctx.beginPath();
  ctx.moveTo(44, 96);
  ctx.lineTo(W - 44, 96);
  ctx.stroke();

  const sealX = W - 94;
  const sealY = 122;
  const sealW = 48;
  const sealH = isRare ? 142 : 128;
  const isGoldRank = slip.rank === "顺遂" || slip.rank === "中吉";
  const sealGrad = ctx.createLinearGradient(sealX, sealY, sealX, sealY + sealH);
  if (isRare) {
    sealGrad.addColorStop(0, "#D9A447");
    sealGrad.addColorStop(0.55, "#B63F2A");
    sealGrad.addColorStop(1, "#94271B");
  } else if (isGoldRank) {
    sealGrad.addColorStop(0, "#C9923D");
    sealGrad.addColorStop(1, "#96661F");
  } else {
    sealGrad.addColorStop(0, pal.cinnabar);
    sealGrad.addColorStop(1, pal.cinnabarDeep);
  }
  drawRoundRect(ctx, sealX, sealY, sealW, sealH, 9);
  ctx.fillStyle = sealGrad;
  ctx.fill();

  drawRoundRect(ctx, sealX + 3.5, sealY + 3.5, sealW - 7, sealH - 7, 6);
  ctx.strokeStyle = isRare ? "rgba(255, 244, 214, 0.62)" : "rgba(255, 245, 224, 0.38)";
  ctx.lineWidth = 0.9;
  ctx.stroke();

  const rankChars = Array.from(slip.rank);
  ctx.fillStyle = "#FFF7E8";
  ctx.font = `700 ${isRare ? 17 : 19}px "Songti SC", "STSong", "PingFang SC", serif`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  const stepY = rankChars.length >= 4 ? 29 : rankChars.length === 3 ? 33 : 42;
  const startY = sealY + sealH / 2 - ((rankChars.length - 1) * stepY) / 2;
  rankChars.forEach((ch, idx) => {
    ctx.fillText(ch, sealX + sealW / 2, startY + idx * stepY);
  });

  ctx.textAlign = "left";
  ctx.textBaseline = "alphabetic";
  ctx.fillStyle = pal.gold;
  ctx.font = '600 11.5px "PingFang SC", "Microsoft YaHei", system-ui, sans-serif';
  ctx.fillText(isRare ? `${targetYear} COLLECTOR GOLD ORACLE` : `${targetYear} NEW YEAR ORACLE`, 46, 142);

  ctx.fillStyle = pal.text;
  ctx.font = '700 42px "Songti SC", "STSong", "PingFang SC", serif';
  ctx.fillText(slip.title, 44, 196);

  ctx.fillStyle = isRare ? pal.gold : pal.cinnabar;
  ctx.fillRect(46, 212, 38, 2.5);

  ctx.fillStyle = pal.textSoft;
  ctx.font = '400 15px "PingFang SC", "Microsoft YaHei", system-ui, sans-serif';
  const verseLines = wrapLines(ctx, slip.verse, 268);
  verseLines.forEach((line, idx) => {
    ctx.fillText(line, 46, 248 + idx * 25);
  });

  const divY = 338;
  ctx.strokeStyle = pal.frameInner;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(46, divY);
  ctx.lineTo(W / 2 - 14, divY);
  ctx.moveTo(W / 2 + 14, divY);
  ctx.lineTo(W - 46, divY);
  ctx.stroke();

  ctx.fillStyle = pal.gold;
  ctx.beginPath();
  ctx.moveTo(W / 2, divY - 4);
  ctx.lineTo(W / 2 + 4, divY);
  ctx.lineTo(W / 2, divY + 4);
  ctx.lineTo(W / 2 - 4, divY);
  ctx.closePath();
  ctx.fill();

  const drawYiJi = (label, content, yPos, isYi) => {
    drawRoundRect(ctx, 46, yPos, 26, 26, 6);
    ctx.fillStyle = isYi ? pal.yiBg : pal.jiBg;
    ctx.fill();
    ctx.strokeStyle = isYi ? pal.cinnabar : pal.frameOuter;
    ctx.lineWidth = 0.9;
    ctx.stroke();

    ctx.fillStyle = isYi ? pal.cinnabar : pal.textSoft;
    ctx.font = '700 13px "PingFang SC", "Microsoft YaHei", sans-serif';
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(label, 59, yPos + 13.5);

    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.fillStyle = pal.textSoft;
    ctx.font = '500 13.5px "PingFang SC", "Microsoft YaHei", sans-serif';
    ctx.fillText(content, 84, yPos + 13.5);
  };

  drawYiJi("宜", slip.yi, 362, true);
  drawYiJi("忌", slip.ji, 400, false);

  const cleanWish = String(customWish || "").trim();
  if (cleanWish) {
    drawRoundRect(ctx, 46, 442, W - 92, 34, 8);
    ctx.fillStyle = pal.goldSoft;
    ctx.fill();
    ctx.fillStyle = pal.gold;
    ctx.fillRect(46, 442, 3, 34);

    ctx.fillStyle = pal.text;
    ctx.font = '500 12.5px "Songti SC", "PingFang SC", serif';
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.fillText(`岁首寄语 · ${cleanWish}`, 58, 459.5);
  }

  const footRuleY = 492;
  ctx.strokeStyle = pal.frameInner;
  ctx.setLineDash([3, 3]);
  ctx.beginPath();
  ctx.moveTo(46, footRuleY);
  ctx.lineTo(W - 46, footRuleY);
  ctx.stroke();
  ctx.setLineDash([]);

  drawRoundRect(ctx, 46, 512, 76, 26, 6);
  ctx.fillStyle = pal.cinnabar;
  ctx.fill();
  ctx.fillStyle = "#FFF7E8";
  ctx.font = '700 12px "PingFang SC", "Microsoft YaHei", sans-serif';
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(`${targetYear} 岁首`, 84, 525.5);

  ctx.textAlign = "left";
  ctx.fillStyle = pal.textSoft;
  ctx.font = '600 12px "Segoe UI", "PingFang SC", system-ui, sans-serif';
  ctx.fillText("Swarmunity · 元旦跨年彩蛋", 46, 558);

  ctx.fillStyle = pal.textMuted;
  ctx.font = '500 10.5px "Segoe UI", "PingFang SC", system-ui, sans-serif';
  ctx.fillText("扫码了解 Swarmunity · smucloud.com", 46, 576);

  drawOfflineQrCode(ctx, W - 46 - 74, 506, 74, pal.qrFg);

  return canvas;
}

function canvasToBlob(canvas) {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error("生成图片失败"));
    }, "image/png");
  });
}

// ==================== Managed Topbar Badge & Adaptive Low-Wakeup Scheduler ====================
let _badgeEl = null;
let _attrObserver = null;
let _maintTimer = null;
let _resizeRaf = null;
let _lastBadgeSlot = null;

function createStarburstSvgString(size = 13) {
  return `<svg width="${size}" height="${size}" viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <path d="M8 1.5L9.45 6.55L14.5 8L9.45 9.45L8 14.5L6.55 9.45L1.5 8L6.55 6.55L8 1.5Z" stroke="currentColor" stroke-width="1.35" stroke-linejoin="round"/>
    <circle cx="8" cy="8" r="1.2" fill="currentColor"/>
  </svg>`;
}

function ensureTopbarBadgeMounted() {
  if (typeof document === "undefined") return null;

  const desktopHost = document.querySelector(".topbar .header-actions");
  const mobileHost = document.querySelector(".m-top-actions");
  const host = desktopHost || mobileHost;
  const isMobile = !desktopHost && Boolean(mobileHost);

  if (!host) return null;

  if (!_badgeEl) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.id = "nys-topbar-badge";
    btn.className = "nys-topbar-badge";
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      _hideHoverPeekFn?.(true);
      _openModalFn?.();
    });
    btn.addEventListener("mouseenter", () => {
      if (shouldHideEffects() || btn.classList.contains("is-mobile")) return;
      _showHoverPeekFn?.(btn.getBoundingClientRect());
    });
    btn.addEventListener("mouseleave", () => {
      _hideHoverPeekFn?.(false);
    });
    _badgeEl = btn;
  }

  _badgeEl.classList.toggle("is-mobile", isMobile);

  if (_badgeEl.parentNode !== host || _lastBadgeSlot !== host) {
    const anchor = isMobile
      ? host.querySelector(".plugin-toolbar-wrap") || host.lastElementChild
      : host.querySelector(".topbar-sep") || host.querySelector(".plugin-toolbar-wrap");
    if (anchor && anchor.parentNode === host) {
      host.insertBefore(_badgeEl, anchor);
    } else {
      host.appendChild(_badgeEl);
    }
    _lastBadgeSlot = host;
  }

  return _badgeEl;
}

function syncTopbarBadge() {
  const badge = ensureTopbarBadgeMounted();
  if (!badge) return;

  const season = getSeasonInfo();
  const hiddenByUndercover = shouldHideEffects();
  const hiddenBySeason = _settings.holidayOnly && !season.inHolidayWindow;

  if (hiddenByUndercover || hiddenBySeason) {
    badge.classList.add("is-hidden");
    return;
  }

  badge.classList.remove("is-hidden");
  badge.classList.toggle("is-festival", season.phase === "festival");
  badge.title = badge.classList.contains("is-mobile") ? season.badgeTitle : "";

  const isMobile = badge.classList.contains("is-mobile");
  let innerHtml = "";
  if (season.phase === "countdown") {
    innerHtml = `<span class="nys-topbar-badge-icon">${createStarburstSvgString(isMobile ? 12 : 13)}</span><span class="nys-topbar-badge-year">${season.targetYear}</span>`;
  } else if (season.phase === "festival") {
    innerHtml = isMobile
      ? `<span class="nys-topbar-badge-icon">${createStarburstSvgString(12)}</span><span class="nys-topbar-badge-tag">新岁</span>`
      : `<span class="nys-topbar-badge-icon">${createStarburstSvgString(13)}</span><span class="nys-topbar-badge-year">${season.targetYear}</span><span class="nys-topbar-badge-dot"></span><span class="nys-topbar-badge-tag">新岁</span>`;
  } else {
    innerHtml = `<span class="nys-topbar-badge-icon">${createStarburstSvgString(isMobile ? 12 : 13)}</span><span class="nys-topbar-badge-tag">${isMobile ? season.targetYear : "新岁"}</span>`;
  }

  if (badge.dataset.rendered !== innerHtml) {
    badge.innerHTML = innerHtml;
    badge.dataset.rendered = innerHtml;
  }
}

function checkRealMidnightTrigger(now = new Date()) {
  if (!_settings.autoMidnight || shouldHideEffects()) return;
  if (now.getMonth() === 0 && now.getDate() === 1 && now.getHours() === 0 && now.getMinutes() === 0 && now.getSeconds() <= 10) {
    const yearStr = String(now.getFullYear());
    try {
      if (localStorage.getItem(CELEBRATED_YEAR_KEY) === yearStr) return;
    } catch (_) {}
    _startMidnightRevealFn?.(now.getFullYear(), true);
  }
}

// Adaptive maintenance timer: ZERO 24/7 1s polling!
function scheduleNextMaintenance() {
  if (_maintTimer) {
    window.clearTimeout(_maintTimer);
    _maintTimer = null;
  }
  if (typeof document !== "undefined" && document.hidden) {
    // Sleep completely while tab is hidden (wakes cleanly on visibilitychange)
    return;
  }

  const now = new Date();
  const season = getSeasonInfo(now);
  let delayMs = 15 * 60 * 1000; // Default 15 min off-season / festival sleep

  if (!_badgeEl || !_badgeEl.isConnected) {
    delayMs = 1500; // Briefly retry if header hasn't hydrated yet
  } else if (_settings.ambientFoil && _ambientFoils.length > 0) {
    delayMs = 15000; // Check idle pause every 15s only when ambient foil is actively running
  } else if (season.phase === "countdown" && _settings.autoMidnight) {
    if (season.remainingMs <= 65000) {
      delayMs = Math.max(250, Math.min(1000, season.remainingMs));
    } else {
      delayMs = Math.min(60000, season.remainingMs - 60000);
    }
  }

  _maintTimer = window.setTimeout(() => {
    _maintTimer = null;
    const tickNow = new Date();
    syncTopbarBadge();
    checkRealMidnightTrigger(tickNow);
    if (_settings.ambientFoil && _ambientFoils.length > 0 && !isAmbientAllowedNow()) {
      syncAmbientFoil();
    }
    scheduleNextMaintenance();
  }, delayMs);
}

// ==================== Fine-Line Vector SVG Icons ====================
function StarburstIcon(html, size = 14) {
  return html`
    <svg width=${size} height=${size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path d="M8 1.5L9.45 6.55L14.5 8L9.45 9.45L8 14.5L6.55 9.45L1.5 8L6.55 6.55L8 1.5Z" stroke="currentColor" strokeWidth="1.35" strokeLinejoin="round" />
      <circle cx="8" cy="8" r="1.2" fill="currentColor" />
    </svg>
  `;
}

function FireworkIcon(html, size = 14) {
  return html`
    <svg width=${size} height=${size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path d="M8 2V5M8 11V14M2 8H5M11 8H14M3.75 3.75L5.85 5.85M10.15 10.15L12.25 12.25M12.25 3.75L10.15 5.85M5.85 10.15L3.75 12.25" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" />
      <circle cx="8" cy="8" r="1.4" fill="currentColor" />
    </svg>
  `;
}

function CountdownIcon(html, size = 14) {
  return html`
    <svg width=${size} height=${size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <circle cx="8" cy="8.5" r="5.5" stroke="currentColor" strokeWidth="1.3" />
      <path d="M8 5.5V8.5L10.2 9.8M6.2 1.8H9.8" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  `;
}

function SlipIcon(html, size = 14) {
  return html`
    <svg width=${size} height=${size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <rect x="4" y="2" width="8" height="12" rx="1.8" stroke="currentColor" strokeWidth="1.3" />
      <line x1="6.4" y1="5.2" x2="9.6" y2="5.2" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
      <line x1="8" y1="7.2" x2="8" y2="11.2" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
    </svg>
  `;
}

function DownloadIcon(html, size = 13) {
  return html`
    <svg width=${size} height=${size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path d="M8 2.5V10.2M8 10.2L5.2 7.4M8 10.2L10.8 7.4M3 12.8H13" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  `;
}

function CopyIcon(html, size = 13) {
  return html`
    <svg width=${size} height=${size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <rect x="5.2" y="5.2" width="8" height="8" rx="1.6" stroke="currentColor" strokeWidth="1.3" />
      <path d="M10.5 5.2V3.8C10.5 3.08 9.92 2.5 9.2 2.5H3.8C3.08 2.5 2.5 3.08 2.5 3.8V9.2C2.5 9.92 3.08 10.5 3.8 10.5H5.2" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
    </svg>
  `;
}

function CloseIcon(html, size = 15) {
  return html`
    <svg width=${size} height=${size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path d="M4 4L12 12M12 4L4 12" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
    </svg>
  `;
}

function EasternSkyScenerySvg(html) {
  return html`
    <svg className="nys-sky-scenery" viewBox="0 0 380 204" preserveAspectRatio="none" aria-hidden="true">
      <path d="M-20 40 A220 220 0 0 1 250 -10" stroke="rgba(244, 216, 159, 0.14)" strokeWidth="0.9" fill="none" />
      <path d="M90 -18 A200 200 0 0 1 395 62" stroke="rgba(180, 210, 240, 0.12)" strokeWidth="0.8" strokeDasharray="3 5" fill="none" />
      <path d="M35 12 A155 155 0 0 1 335 28" stroke="rgba(244, 216, 159, 0.10)" strokeWidth="0.8" fill="none" />
      <circle cx="42" cy="34" r="1.2" fill="#faecc9" opacity="0.78" />
      <circle cx="94" cy="22" r="0.9" fill="#d5e5f7" opacity="0.58" />
      <circle cx="152" cy="36" r="1.1" fill="#faecc9" opacity="0.62" />
      <circle cx="242" cy="24" r="1.0" fill="#faecc9" opacity="0.64" />
      <circle cx="302" cy="40" r="1.3" fill="#f3d497" opacity="0.82" />
      <circle cx="342" cy="28" r="0.9" fill="#d5e5f7" opacity="0.56" />
      <circle cx="60" cy="88" r="0.85" fill="#faecc9" opacity="0.46" />
      <circle cx="322" cy="92" r="0.95" fill="#faecc9" opacity="0.52" />
      <circle cx="28" cy="132" r="1.0" fill="#d5e5f7" opacity="0.44" />
      <circle cx="348" cy="134" r="1.1" fill="#f3d497" opacity="0.48" />
      <path d="M0 176 Q58 152 116 168 T242 162 T380 172 L380 204 L0 204 Z" fill="rgba(244, 216, 159, 0.055)" />
      <path d="M0 176 Q58 152 116 168 T242 162 T380 172" stroke="rgba(244, 216, 159, 0.22)" strokeWidth="0.9" fill="none" />
      <path d="M0 189 Q92 174 188 184 T380 185 L380 204 L0 204 Z" fill="rgba(12, 18, 30, 0.34)" />
      <path d="M0 189 Q92 174 188 184 T380 185" stroke="rgba(244, 216, 159, 0.14)" strokeWidth="0.8" fill="none" />
    </svg>
  `;
}

// ==================== Plugin Lifecycle ====================
export async function init() {
  _settings = loadSettings();
  _cachedSlip = null;
  _cachedWish = null;
  _lastActivityAt = Date.now();

  const onResize = () => {
    if (_resizeRaf) return;
    _resizeRaf = window.requestAnimationFrame(() => {
      _resizeRaf = null;
      if (_canvasEl) resizeCanvas();
      syncTopbarBadge();
      _hideHoverPeekFn?.(true);
    });
  };

  const onVisibility = () => {
    if (document.hidden) {
      if (_maintTimer) {
        window.clearTimeout(_maintTimer);
        _maintTimer = null;
      }
      syncAmbientFoil();
    } else {
      _lastActivityAt = Date.now();
      syncTopbarBadge();
      checkRealMidnightTrigger();
      syncAmbientFoil();
      scheduleNextMaintenance();
    }
  };

  window.addEventListener("resize", onResize, { passive: true });
  document.addEventListener("visibilitychange", onVisibility);
  syncActivityListeners();

  if (typeof MutationObserver !== "undefined") {
    _attrObserver = new MutationObserver(() => {
      syncActivityListeners();
      syncTopbarBadge();
      syncAmbientFoil();
      if (shouldHideEffects()) {
        clearAllCanvasFx();
        closeAudioCtxNow();
        _hideHoverPeekFn?.(true);
        _closeModalFn?.();
      }
      notifyAll();
    });
    _attrObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-undercover", "data-theme"],
    });
  }

  syncTopbarBadge();
  syncAmbientFoil();
  scheduleNextMaintenance();

  return () => {
    window.removeEventListener("resize", onResize);
    document.removeEventListener("visibilitychange", onVisibility);
    if (_activityListenersBound) {
      window.removeEventListener("pointermove", onUserActivity);
      window.removeEventListener("keydown", onUserActivity);
      _activityListenersBound = false;
    }
    if (_resizeRaf) {
      window.cancelAnimationFrame(_resizeRaf);
      _resizeRaf = null;
    }
    if (_attrObserver) {
      _attrObserver.disconnect();
      _attrObserver = null;
    }
    if (_maintTimer) {
      window.clearTimeout(_maintTimer);
      _maintTimer = null;
    }
    if (_badgeEl && _badgeEl.parentNode) {
      _badgeEl.parentNode.removeChild(_badgeEl);
    }
    _badgeEl = null;
    _lastBadgeSlot = null;
    clearAllCanvasFx();
    closeAudioCtxNow();
  };
}

// ==================== Plugin Exports ====================
export function toolbarItems({ sdk, undercover }) {
  if (_settings.hideInUndercover && (undercover || isUndercoverActive())) {
    return [];
  }
  const season = getSeasonInfo();
  return [
    {
      id: "newyear-spark-open",
      icon: StarburstIcon(sdk.html, 14),
      label: "元旦彩蛋",
      title: season.badgeTitle,
      onClick: () => _openModalFn?.(),
    },
  ];
}

export function SettingsPanel({ sdk }) {
  const { html, useState, useEffect } = sdk;
  const [snap, setSnap] = useState(() => ({ settings: { ..._settings }, undercover: isUndercoverActive() }));

  useEffect(() => subscribe(setSnap), []);
  const s = snap.settings;

  return html`
    <div className="nys-plugin-settings">
      <div className="muted-sm">
        纯前端零依赖元旦跨年彩蛋（v1.1.1）：零常驻显存/零 GC 东方礼花引擎、顶栏新岁印章与轻悬停速览卡、沉浸式零点倒数、Agent 完工微烟花联动、31 支上上签（含 3 支典藏金签 + 心愿署名 + 2x 离线二维码明信片）。
      </div>
      <div className="nys-plugin-settings-acts">
        <button type="button" className="btn btn-xs btn-primary" onClick=${() => _openModalFn?.()}>
          ${StarburstIcon(html, 13)} 打开元旦跨年彩蛋
        </button>
        <button
          type="button"
          className="btn btn-xs btn-ghost"
          onClick=${() => updateSettings({ holidayOnly: !s.holidayOnly })}
        >
          ${s.holidayOnly ? "顶栏：仅元旦期间亮起" : "顶栏：常驻微入口"}
        </button>
      </div>
    </div>
  `;
}

export function Overlay({ sdk, toast, snapshot }) {
  const { html, useState, useEffect, useRef, useCallback } = sdk;
  const [open, setOpen] = useState(false);
  const [mobileTab, setMobileTab] = useState("sky");
  const [snap, setSnap] = useState(() => ({
    settings: { ..._settings },
    theme: getThemeMode(),
    undercover: isUndercoverActive(),
  }));
  const [season, setSeason] = useState(() => getSeasonInfo());
  const [slipState, setSlipState] = useState(() => loadDailySlip());
  const [wish, setWish] = useState(() => loadWish());
  const [shaking, setShaking] = useState(false);
  const [revealKey, setRevealKey] = useState(0);
  const [ripples, setRipples] = useState([]);
  const [exporting, setExporting] = useState(false);

  const [hoverPeek, setHoverPeek] = useState(null);
  const hoverHideTimerRef = useRef(null);

  const [ceremony, setCeremony] = useState(null);
  const ceremonyTimersRef = useRef([]);

  const [banner, setBanner] = useState(null);
  const bannerTimersRef = useRef([]);

  // Persistent reusable Map for zero-allocation snapshot diffing
  const prevRunningMapRef = useRef(null);
  const lastAgentSparkAtRef = useRef(0);

  const slipStageRef = useRef(null);
  const shakeTimerRef = useRef(null);
  const rippleTimersRef = useRef([]);

  const clearCeremonyTimers = useCallback(() => {
    for (let i = 0; i < ceremonyTimersRef.current.length; i++) {
      window.clearTimeout(ceremonyTimersRef.current[i]);
    }
    ceremonyTimersRef.current.length = 0;
  }, []);

  const clearBannerTimers = useCallback(() => {
    for (let i = 0; i < bannerTimersRef.current.length; i++) {
      window.clearTimeout(bannerTimersRef.current[i]);
    }
    bannerTimersRef.current.length = 0;
  }, []);

  const clearRippleTimers = useCallback(() => {
    for (let i = 0; i < rippleTimersRef.current.length; i++) {
      window.clearTimeout(rippleTimersRef.current[i]);
    }
    rippleTimersRef.current.length = 0;
  }, []);

  const dismissCeremony = useCallback(() => {
    clearCeremonyTimers();
    setCeremony(null);
  }, [clearCeremonyTimers]);

  const triggerZeroHourReveal = useCallback(
    (targetYear, isRealMidnight = false) => {
      if (shouldHideEffects()) return;
      clearCeremonyTimers();
      setOpen(false);
      setHoverPeek(null);
      setCeremony({ mode: "reveal", sec: 0, year: targetYear, fading: false });
      launchMidnightWaves(targetYear, { isRealMidnight });

      const t1 = window.setTimeout(() => {
        setCeremony((prev) => (prev && prev.mode === "reveal" ? { ...prev, fading: true } : prev));
      }, 5400);
      const t2 = window.setTimeout(() => {
        setCeremony(null);
      }, 6150);
      ceremonyTimersRef.current.push(t1, t2);
    },
    [clearCeremonyTimers]
  );

  const startCeremonyPreview = useCallback(() => {
    if (shouldHideEffects()) return;
    clearCeremonyTimers();
    setOpen(false);
    setHoverPeek(null);
    const year = getSeasonInfo().targetYear;
    let cur = 5;
    setCeremony({ mode: "countdown", sec: cur, year, fading: false });
    playSoftSound("tick");

    const step = () => {
      cur -= 1;
      if (cur > 0) {
        setCeremony({ mode: "countdown", sec: cur, year, fading: false });
        playSoftSound("tick");
        ceremonyTimersRef.current.push(window.setTimeout(step, 1000));
      } else {
        triggerZeroHourReveal(year, false);
      }
    };
    ceremonyTimersRef.current.push(window.setTimeout(step, 1000));
  }, [clearCeremonyTimers, triggerZeroHourReveal]);

  // Zero-allocation snapshot diffing for Agent completion celebration + badge mount safety
  useEffect(() => {
    if (!_badgeEl || !_badgeEl.isConnected) syncTopbarBadge();

    if (!_settings.agentDoneSpark || shouldHideEffects()) return;
    const items = Array.isArray(snapshot?.items) ? snapshot.items : null;
    if (!items) return;

    let map = prevRunningMapRef.current;
    const isFirstHydration = map === null;
    if (!map) {
      map = new Map();
      prevRunningMapRef.current = map;
    }

    let newlyFinished = false;
    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      const wid = it?.work_id;
      if (!wid) continue;
      const running = it.state === "running" || it?.worker?.status === "running";
      if (!isFirstHydration && map.get(wid) === true && !running && it.state !== "hibernated" && it.state !== "error") {
        newlyFinished = true;
      }
      map.set(wid, running);
    }

    // Periodically prune stale work_ids only if map grows notably larger than live list
    if (map.size > items.length + 32) {
      const liveIds = new Set();
      for (let i = 0; i < items.length; i++) {
        if (items[i]?.work_id) liveIds.add(items[i].work_id);
      }
      for (const k of map.keys()) {
        if (!liveIds.has(k)) map.delete(k);
      }
    }

    if (
      newlyFinished &&
      !document.hidden &&
      Date.now() - lastAgentSparkAtRef.current >= AGENT_SPARK_COOLDOWN_MS
    ) {
      lastAgentSparkAtRef.current = Date.now();
      const zone = Math.random() < 0.6 ? "corner-tr" : "corner-br";
      launchPoliteFirework({ zone, scale: 0.72, instant: false });
    }
  }, [snapshot]);

  useEffect(() => {
    _openModalFn = () => {
      if (shouldHideEffects()) return;
      setHoverPeek(null);
      setSeason(getSeasonInfo());
      setSlipState(loadDailySlip(true));
      setWish(loadWish(true));
      setOpen(true);
    };
    _closeModalFn = () => {
      setOpen(false);
      setHoverPeek(null);
      dismissCeremony();
      setBanner(null);
    };
    _showHoverPeekFn = (rect) => {
      if (hoverHideTimerRef.current) {
        window.clearTimeout(hoverHideTimerRef.current);
        hoverHideTimerRef.current = null;
      }
      if (!rect) return;
      const cardW = 228;
      const left = Math.max(12, Math.min(window.innerWidth - cardW - 12, rect.right - cardW));
      const top = Math.round(rect.bottom + 8);
      setSeason(getSeasonInfo());
      setSlipState(loadDailySlip(true));
      setHoverPeek({ left, top });
    };
    _hideHoverPeekFn = (immediate) => {
      if (hoverHideTimerRef.current) {
        window.clearTimeout(hoverHideTimerRef.current);
        hoverHideTimerRef.current = null;
      }
      if (immediate) {
        setHoverPeek(null);
      } else {
        hoverHideTimerRef.current = window.setTimeout(() => {
          setHoverPeek(null);
        }, 160);
      }
    };
    _startMidnightRevealFn = (year, isReal) => {
      triggerZeroHourReveal(year, isReal);
    };

    return () => {
      _openModalFn = null;
      _closeModalFn = null;
      _showHoverPeekFn = null;
      _hideHoverPeekFn = null;
      _startMidnightRevealFn = null;
      if (hoverHideTimerRef.current) window.clearTimeout(hoverHideTimerRef.current);
      if (shakeTimerRef.current) window.clearTimeout(shakeTimerRef.current);
      clearRippleTimers();
      clearCeremonyTimers();
      clearBannerTimers();
    };
  }, [clearBannerTimers, clearCeremonyTimers, clearRippleTimers, dismissCeremony, triggerZeroHourReveal]);

  useEffect(() => subscribe(setSnap), []);

  // Tick 1s UI clock ONLY while modal or hover card is open (0 background React renders)
  useEffect(() => {
    if (!open && !hoverPeek) return;
    setSeason(getSeasonInfo());
    const id = window.setInterval(() => setSeason(getSeasonInfo()), 1000);
    return () => window.clearInterval(id);
  }, [open, hoverPeek]);

  useEffect(() => {
    if (!open && !ceremony) return;
    const onKey = (e) => {
      if (e.key === "Escape") {
        if (ceremony) dismissCeremony();
        else setOpen(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, ceremony, dismissCeremony]);

  useEffect(() => {
    if (!open) {
      clearRippleTimers();
      if (ripples.length > 0) setRipples([]);
    }
  }, [open, ripples.length, clearRippleTimers]);

  const handleDrawSlip = useCallback(() => {
    const today = getLocalDateKey();
    const prev = loadDailySlip();
    const nextIdx = pickNextSlipIndex(prev.currentIndex);
    const nextState = {
      date: today,
      firstIndex: prev.firstIndex === null ? nextIdx : prev.firstIndex,
      currentIndex: nextIdx,
    };
    saveDailySlip(nextState);
    setSlipState(nextState);
    setRevealKey((k) => k + 1);

    setShaking(false);
    if (shakeTimerRef.current) window.clearTimeout(shakeTimerRef.current);
    window.requestAnimationFrame(() => {
      setShaking(true);
      shakeTimerRef.current = window.setTimeout(() => setShaking(false), 480);
    });

    playSoftSound("slip");
    const isRare = Boolean(FORTUNE_SLIPS[nextIdx]?.rare);
    const rect = slipStageRef.current ? slipStageRef.current.getBoundingClientRect() : null;
    spawnSlipGoldFoils(rect, isRare);
    if (isRare) {
      toast?.(`✦ 偶遇隐藏典藏金签「${FORTUNE_SLIPS[nextIdx].title}」`);
    }
  }, [toast]);

  const handleRestoreFirstSlip = useCallback(() => {
    if (slipState.firstIndex === null) return;
    const next = { ...slipState, currentIndex: slipState.firstIndex };
    saveDailySlip(next);
    setSlipState(next);
    setRevealKey((k) => k + 1);
  }, [slipState]);

  const handleWishChange = useCallback((val) => {
    const clean = String(val || "").slice(0, 32);
    setWish(clean);
    saveWish(clean);
  }, []);

  const handleSkyClick = useCallback((e) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const relX = e.clientX - rect.left;
    const relY = e.clientY - rect.top;
    const id = `${Date.now()}-${Math.random()}`;
    setRipples((prev) => [...prev.slice(-3), { id, x: relX, y: relY }]);
    const tid = window.setTimeout(() => {
      setRipples((prev) => prev.filter((r) => r.id !== id));
    }, 640);
    rippleTimersRef.current.push(tid);

    launchPoliteFirework({
      startX: rect.left + relX + (Math.random() - 0.5) * 28,
      startY: rect.bottom - 6,
      x: e.clientX,
      y: e.clientY,
      scale: 0.92,
      instant: false,
    });
  }, []);

  const handleLaunchButton = useCallback(() => {
    launchPoliteFirework({ zone: "left", scale: 1.05, instant: false });
    const tid = window.setTimeout(() => {
      launchPoliteFirework({ zone: "right", scale: 1.05, instant: false });
    }, 180);
    _celebrationTimers.push(tid);
  }, []);

  const handleExportPng = useCallback(
    async (mode) => {
      if (slipState.currentIndex === null) return;
      const slip = FORTUNE_SLIPS[slipState.currentIndex];
      setExporting(true);
      let canvas = null;
      try {
        canvas = renderFortuneCardCanvas(slip, slipState.currentIndex, season.targetYear, getThemeMode(), wish);
        const blob = await canvasToBlob(canvas);

        if (mode === "copy") {
          if (navigator.clipboard && typeof window.ClipboardItem !== "undefined") {
            await navigator.clipboard.write([new window.ClipboardItem({ "image/png": blob })]);
            toast?.("已复制 2x 高清签文明信片到剪贴板");
          } else {
            toast?.("当前浏览器不支持直接复制图片，已为你下载 PNG");
            mode = "save";
          }
        }

        if (mode === "save") {
          const url = URL.createObjectURL(blob);
          const a = document.createElement("a");
          a.href = url;
          a.download = `swarmunity-newyear-${season.targetYear}-${slip.title}.png`;
          document.body.appendChild(a);
          a.click();
          a.remove();
          window.setTimeout(() => URL.revokeObjectURL(url), 1000);
          toast?.(`已保存签文明信片「${slip.title}」`);
        }
      } catch (err) {
        toast?.(err?.message || "导出签文图片失败", "warn");
      } finally {
        // Synchronously release 4.4MB offscreen 2x PNG canvas backing store
        if (canvas) {
          canvas.width = 0;
          canvas.height = 0;
          canvas = null;
        }
        setExporting(false);
      }
    },
    [slipState.currentIndex, season.targetYear, toast, wish]
  );

  const s = snap.settings;
  if (s.hideInUndercover && snap.undercover) return null;

  const currentSlip = slipState.currentIndex !== null ? FORTUNE_SLIPS[slipState.currentIndex] : null;
  const isRare = Boolean(currentSlip?.rare);
  const isShowingFirst = currentSlip !== null && slipState.currentIndex === slipState.firstIndex;
  const isGoldRank = currentSlip && (currentSlip.rank === "顺遂" || currentSlip.rank === "中吉");

  const ringRadius = 86;
  const ringCircum = 2 * Math.PI * ringRadius;
  const ringOffset = ceremony && ceremony.mode === "countdown" ? ringCircum * (1 - ceremony.sec / 5) : 0;

  return html`
    <${sdk.Fragment}>
      ${hoverPeek && !open && !ceremony
        ? html`
            <div
              className="nys-hover-card"
              style=${{ left: `${hoverPeek.left}px`, top: `${hoverPeek.top}px` }}
              onMouseEnter=${() => {
                if (hoverHideTimerRef.current) {
                  window.clearTimeout(hoverHideTimerRef.current);
                  hoverHideTimerRef.current = null;
                }
              }}
              onMouseLeave=${() => _hideHoverPeekFn?.(false)}
              onClick=${() => _openModalFn?.()}
            >
              <div className="nys-hover-top">
                <span>${season.kicker}</span>
                <span>${season.targetYear}</span>
              </div>
              <div className=${`nys-hover-clock ${season.phase === "festival" ? "is-festival" : ""}`}>
                ${season.countdownText}
              </div>
              <div className="nys-hover-divider" />
              ${currentSlip
                ? html`
                    <div className="nys-hover-slip">
                      <span>今日签：<strong className="nys-hover-slip-name">${currentSlip.title}</strong></span>
                      <span className=${`nys-hover-rank ${isRare ? "is-collector" : ""}`}>
                        ${isRare ? "典藏" : currentSlip.rank}
                      </span>
                    </div>
                  `
                : html`<div className="nys-hover-hint">今日未抽签 · 点击摇今日新岁签</div>`}
            </div>
          `
        : null}

      ${banner
        ? html`
            <div
              className=${`nys-banner ${banner.leaving ? "is-leaving" : ""}`}
              role="status"
              onClick=${() => {
                clearBannerTimers();
                setBanner(null);
              }}
            >
              <span className="nys-banner-seal">岁</span>
              <span className="nys-banner-text">${banner.text}</span>
            </div>
          `
        : null}

      ${ceremony
        ? html`
            <div
              className=${`nys-ceremony-overlay ${ceremony.mode === "reveal" ? "is-reveal" : ""} ${ceremony.fading ? "is-fading" : ""}`}
              role="dialog"
              aria-label="零点跨年仪式"
              onClick=${dismissCeremony}
            >
              ${ceremony.mode === "countdown"
                ? html`
                    <div className="nys-ceremony-ring-wrap">
                      <div className="nys-ceremony-halo" aria-hidden="true" />
                      <svg className="nys-ceremony-ring-svg" viewBox="0 0 196 196" aria-hidden="true">
                        <circle cx="98" cy="98" r=${ringRadius} fill="none" stroke="rgba(242, 212, 155, 0.16)" strokeWidth="1.5" />
                        <circle cx="98" cy="98" r=${ringRadius - 7} fill="none" stroke="rgba(242, 212, 155, 0.08)" strokeWidth="0.9" />
                        <circle
                          cx="98"
                          cy="98"
                          r=${ringRadius}
                          fill="none"
                          stroke="#ebc479"
                          strokeWidth="2.2"
                          strokeLinecap="round"
                          strokeDasharray=${ringCircum}
                          strokeDashoffset=${ringOffset}
                          style=${{ transition: "stroke-dashoffset 0.92s linear" }}
                        />
                      </svg>
                      <span key=${ceremony.sec} className="nys-ceremony-num">${ceremony.sec}</span>
                    </div>
                    <div className="nys-ceremony-caption">迎接 ${ceremony.year} · 零点跨年仪式</div>
                    <div className="nys-ceremony-subhint">点击任意处或按 Esc 可随时收起</div>
                  `
                : html`
                    <div className="nys-reveal-crest">
                      <span className="nys-reveal-seal">${StarburstIcon(html, 13)} 新岁启封</span>
                      <div className="nys-reveal-headline">${ceremony.year} · 新岁启封</div>
                      <div className="nys-reveal-wish">愿代码清朗，灵光常伴，诸事顺遂</div>
                      <div className="nys-ceremony-subhint" style=${{ marginTop: "14px" }}>点击任意处或按 Esc 提前收起</div>
                    </div>
                  `}
            </div>
          `
        : null}

      ${open
        ? html`
            <div
              className="nys-backdrop"
              role="dialog"
              aria-modal="true"
              aria-label="元旦跨年彩蛋"
              onClick=${(e) => {
                if (e.target === e.currentTarget) setOpen(false);
              }}
            >
              <div className="nys-modal">
                <header className="nys-head">
                  <div className="nys-head-left">
                    <span className="nys-head-seal">${StarburstIcon(html, 15)}</span>
                    <div className="nys-head-titles">
                      <span className="nys-head-title">元旦跨年彩蛋 · ${season.targetYear}</span>
                      <span className="nys-head-pill">${season.statusLabel}</span>
                    </div>
                  </div>
                  <button type="button" className="nys-close-btn" onClick=${() => setOpen(false)} aria-label="关闭弹窗">
                    ${CloseIcon(html, 15)}
                  </button>
                </header>

                <div className="nys-mobile-tabs" role="tablist">
                  <button
                    type="button"
                    role="tab"
                    aria-selected=${mobileTab === "sky"}
                    className=${`nys-mobile-tab ${mobileTab === "sky" ? "is-active" : ""}`}
                    onClick=${() => setMobileTab("sky")}
                  >
                    ${FireworkIcon(html, 13)} 跨年礼花与设置
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected=${mobileTab === "slip"}
                    className=${`nys-mobile-tab ${mobileTab === "slip" ? "is-active" : ""}`}
                    onClick=${() => setMobileTab("slip")}
                  >
                    ${SlipIcon(html, 13)} 新岁代码上上签
                  </button>
                </div>

                <div className="nys-body">
                  <section className=${`nys-col ${mobileTab !== "sky" ? "is-mobile-hidden" : ""}`}>
                    <div className="nys-sky" onClick=${handleSkyClick} title="点击夜空任意坐标，精准升空绽放东方礼花">
                      ${EasternSkyScenerySvg(html)}
                      <span className="nys-sky-corner tl" aria-hidden="true" />
                      <span className="nys-sky-corner tr" aria-hidden="true" />
                      <span className="nys-sky-corner bl" aria-hidden="true" />
                      <span className="nys-sky-corner br" aria-hidden="true" />

                      ${ripples.map(
                        (r) => html`
                          <span key=${r.id} className="nys-sky-ripple" style=${{ left: `${r.x}px`, top: `${r.y}px` }} />
                        `
                      )}

                      <div className="nys-sky-kicker">${season.kicker}</div>
                      <div className="nys-sky-year">${season.targetYear}</div>
                      <div className=${`nys-sky-clock ${season.phase === "festival" ? "is-festival-msg" : ""}`}>
                        ${season.countdownText}
                      </div>
                      <div className="nys-sky-sub">${FireworkIcon(html, 12)} 点击夜空任意处升空绽放</div>
                    </div>

                    <div className="nys-pyro-strip">
                      <span className="nys-pyro-label">礼花形态</span>
                      <div className="nys-pyro-pills" role="radiogroup" aria-label="礼花形态">
                        ${PYRO_STYLES.map(
                          (st) => html`
                            <button
                              key=${st.id}
                              type="button"
                              role="radio"
                              aria-checked=${s.pyroStyle === st.id}
                              className=${`nys-pyro-pill ${s.pyroStyle === st.id ? "is-active" : ""}`}
                              onClick=${() => updateSettings({ pyroStyle: st.id })}
                            >
                              ${st.label}
                            </button>
                          `
                        )}
                      </div>
                    </div>

                    <div className="nys-firework-actions">
                      <button type="button" className="nys-btn nys-btn-primary" onClick=${handleLaunchButton}>
                        ${FireworkIcon(html, 14)} 放一束礼花
                      </button>
                      <button type="button" className="nys-btn nys-btn-gold" onClick=${startCeremonyPreview}>
                        ${CountdownIcon(html, 14)} 预览零点跨年 (5s)
                      </button>
                    </div>

                    <div className="nys-settings-card">
                      <div className="nys-settings-head">
                        <span>轻盈偏好 · 本地记忆</span>
                        <span>待机 0% CPU · 0MB 显存</span>
                      </div>
                      <div className="nys-settings-grid">
                        <label className="nys-toggle-item" onClick=${() => updateSettings({ autoMidnight: !s.autoMidnight })}>
                          <span>零点自动庆典</span>
                          <span className=${`nys-switch ${s.autoMidnight ? "is-on" : ""}`} role="switch" aria-checked=${s.autoMidnight} />
                        </label>

                        <label className="nys-toggle-item" onClick=${() => updateSettings({ agentDoneSpark: !s.agentDoneSpark })}>
                          <span>完工贺喜微烟花</span>
                          <span className=${`nys-switch ${s.agentDoneSpark ? "is-on" : ""}`} role="switch" aria-checked=${s.agentDoneSpark} />
                        </label>

                        <label className="nys-toggle-item" onClick=${() => updateSettings({ ambientFoil: !s.ambientFoil })}>
                          <span>边缘金箔星屑</span>
                          <span className=${`nys-switch ${s.ambientFoil ? "is-on" : ""}`} role="switch" aria-checked=${s.ambientFoil} />
                        </label>

                        <label className="nys-toggle-item" onClick=${() => updateSettings({ sound: !s.sound })}>
                          <span>轻盈铃音效果</span>
                          <span className=${`nys-switch ${s.sound ? "is-on" : ""}`} role="switch" aria-checked=${s.sound} />
                        </label>

                        <label className="nys-toggle-item" onClick=${() => updateSettings({ hideInUndercover: !s.hideInUndercover })}>
                          <span>卧底模式隐身</span>
                          <span className=${`nys-switch ${s.hideInUndercover ? "is-on" : ""}`} role="switch" aria-checked=${s.hideInUndercover} />
                        </label>

                        <label className="nys-toggle-item" onClick=${() => updateSettings({ holidayOnly: !s.holidayOnly })}>
                          <span>仅元旦期间亮起</span>
                          <span className=${`nys-switch ${s.holidayOnly ? "is-on" : ""}`} role="switch" aria-checked=${s.holidayOnly} />
                        </label>
                      </div>
                    </div>
                  </section>

                  <section className=${`nys-col ${mobileTab !== "slip" ? "is-mobile-hidden" : ""}`}>
                    <div
                      ref=${slipStageRef}
                      className=${`nys-slip-stage ${isRare ? "is-collector" : ""} ${shaking ? "is-shaking" : ""}`}
                    >
                      ${currentSlip
                        ? html`
                            <div key=${revealKey} className="nys-slip-rise" style=${{ display: "flex", flexDirection: "column", justifyContent: "space-between", flex: 1 }}>
                              <div className="nys-slip-top">
                                <div className="nys-slip-meta">
                                  <span className="nys-slip-index">第 ${pad2(slipState.currentIndex + 1)} 签</span>
                                  <span>·</span>
                                  <span>${chineseYearNumeral(season.targetYear)}新岁</span>
                                </div>
                                <div className="nys-slip-badges">
                                  ${isRare ? html`<span className="nys-collector-tag">✦ 典藏</span>` : null}
                                  ${isShowingFirst
                                    ? html`<span className="nys-slip-first-tag">今日首签</span>`
                                    : html`
                                        <button type="button" className="nys-slip-return-btn" onClick=${handleRestoreFirstSlip}>
                                          回看首签
                                        </button>
                                      `}
                                </div>
                              </div>

                              <div className="nys-slip-main">
                                <div className="nys-slip-copy">
                                  <div className="nys-slip-kicker">
                                    ${isRare ? "隐藏典藏金箔签" : "新岁代码上上签"}
                                  </div>
                                  <h3 className="nys-slip-title">${currentSlip.title}</h3>
                                  <p className="nys-slip-verse">${currentSlip.verse}</p>
                                </div>
                                <div className=${`nys-rank-seal ${isRare ? "is-collector-rank" : isGoldRank ? "is-gold-rank" : ""}`}>
                                  ${currentSlip.rank}
                                </div>
                              </div>

                              <div className="nys-slip-divider" aria-hidden="true">${StarburstIcon(html, 11)}</div>

                              <div className="nys-yiji">
                                <div className="nys-yiji-row">
                                  <span className="nys-yiji-badge is-yi">宜</span>
                                  <span>${currentSlip.yi}</span>
                                </div>
                                <div className="nys-yiji-row">
                                  <span className="nys-yiji-badge is-ji">忌</span>
                                  <span>${currentSlip.ji}</span>
                                </div>
                              </div>

                              ${wish.trim()
                                ? html`<div className="nys-slip-wish-line">岁首寄语 · ${wish.trim()}</div>`
                                : null}

                              <div className="nys-slip-foot">
                                <span>${getLocalDateKey()}</span>
                                <span>Swarmunity · 新岁记</span>
                              </div>
                            </div>
                          `
                        : html`
                            <div className="nys-slip-top">
                              <div className="nys-slip-meta">
                                <span className="nys-slip-index">${chineseYearNumeral(season.targetYear)} · 岁首签筒</span>
                              </div>
                              <span className="nys-slip-first-tag">31 支含典藏金签</span>
                            </div>

                            <div className="nys-slip-sealed">
                              <div className="nys-sealed-emblem">${SlipIcon(html, 26)}</div>
                              <div className="nys-sealed-title">新岁代码上上签</div>
                              <div className="nys-sealed-desc">
                                每日一签并记住今日首签，内藏 3 支稀有「典藏金箔签」；可写下新年心愿一键导出 2x 明信片留念。
                              </div>
                            </div>

                            <div className="nys-slip-foot">
                              <span>${getLocalDateKey()}</span>
                              <span>轻摇一支，启封新岁</span>
                            </div>
                          `}
                    </div>

                    <div className="nys-wish-row">
                      <input
                        type="text"
                        className="nys-wish-input"
                        maxLength=${32}
                        value=${wish}
                        placeholder=${`写一句 ${season.targetYear} 心愿或署名（选填，将印入签卡与 PNG）`}
                        onInput=${(e) => handleWishChange(e.target.value)}
                        onChange=${(e) => handleWishChange(e.target.value)}
                      />
                      ${wish
                        ? html`
                            <button
                              type="button"
                              className="nys-wish-clear"
                              onClick=${() => handleWishChange("")}
                              aria-label="清空寄语"
                            >
                              ${CloseIcon(html, 11)}
                            </button>
                          `
                        : null}
                    </div>

                    <div className="nys-slip-actions">
                      <button type="button" className="nys-btn nys-btn-primary" onClick=${handleDrawSlip}>
                        ${SlipIcon(html, 14)} ${currentSlip ? "再摇一支" : "摇一签"}
                      </button>
                      <button
                        type="button"
                        className="nys-btn"
                        disabled=${!currentSlip || exporting}
                        onClick=${() => handleExportPng("save")}
                      >
                        ${DownloadIcon(html, 13)} 保存明信片
                      </button>
                      <button
                        type="button"
                        className="nys-btn"
                        disabled=${!currentSlip || exporting}
                        onClick=${() => handleExportPng("copy")}
                      >
                        ${CopyIcon(html, 13)} 复制图片
                      </button>
                    </div>
                  </section>
                </div>
              </div>
            </div>
          `
        : null}
    <//>
  `;
}

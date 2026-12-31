// Swarmunity Standalone Plugin: AI 编程漫游手帐 (coding-journal) v1.3.0
// Zero-build native ESM · Editorial Stationery UI · 4 Distinct Themes x Day/Night · 7 Pages · Offline QR · Mask Mode · 2x Canvas & Offline HTML Exporters

const PLUGIN_ID = "coding-journal";
const TOTAL_PAGES = 7;
const MASKED_ASSISTANT_NAME = "助理";
const QR_TARGET_URL = "https://www.smucloud.com";
const QR_DISPLAY_HOST = "smucloud.com";
// Standard ISO/IEC 18004 QR Code (Version 2, ECC Level M, Mask 6, 25x25 modules)
// Payload: "https://www.smucloud.com" (packed MSB-first per row: bit 24 = col 0 .. bit 0 = col 24)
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
const QR_SVG_PATH = (() => {
  const parts = [];
  const q = QR_QUIET_MODULES;
  for (let r = 0; r < QR_MODULE_SIZE; r++) {
    const bits = QR_ROW_BITS[r];
    let c = 0;
    while (c < QR_MODULE_SIZE) {
      if ((bits >> (QR_MODULE_SIZE - 1 - c)) & 1) {
        let run = 1;
        while (c + run < QR_MODULE_SIZE && ((bits >> (QR_MODULE_SIZE - 1 - (c + run))) & 1)) {
          run += 1;
        }
        parts.push(`M${c + q} ${r + q}h${run}v1h-${run}z`);
        c += run;
      } else {
        c += 1;
      }
    }
  }
  return parts.join("");
})();

function getQrPalette(themeId) {
  if (themeId === "atlas") return { bg: "#ffffff", fg: "#14253d", radius: 4 };
  if (themeId === "gouache") return { bg: "#ffffff", fg: "#2f2116", radius: 6 };
  if (themeId === "riso") return { bg: "#ffffff", fg: "#141e2e", radius: 2 };
  return { bg: "#ffffff", fg: "#1a241f", radius: 5 };
}

function sanitizeAssistantText(text, data, mask) {
  let out = String(text || "");
  if (!mask || !out) return out;
  const maskedName = data?.identity?.masked_assistant_name || MASKED_ASSISTANT_NAME;
  const cands = [
    data?.identity?.assistant_name,
    data?.backcover?.assistant_name,
    "Swarmunity 助理",
  ]
    .map((s) => String(s || "").trim())
    .filter((s, idx, arr) => s && s !== maskedName && arr.indexOf(s) === idx)
    .sort((a, b) => b.length - a.length);
  for (const name of cands) {
    out = out.split(`${name} `).join(maskedName).split(name).join(maskedName);
  }
  return out;
}

function getDisplayBackMessage(data, mask) {
  const back = data?.backcover || {};
  if (mask) {
    return sanitizeAssistantText(back.masked_message || back.message || "", data, true);
  }
  return back.message || "";
}

function getDisplayNodeName(data, mask) {
  const ident = data?.identity || {};
  if (mask) {
    return sanitizeAssistantText(ident.masked_node_name || "本地旅人", data, true);
  }
  return ident.node_name || "本地旅人";
}

function getEngineCalloutSubtitle(data, activeCnt) {
  const codexHint = data?.sources?.codex?.hint;
  if (codexHint) return codexHint;
  const archived = Number(data?.sources?.ledger_archived_sessions || 0);
  if (archived > 0) {
    return `共 ${activeCnt} 大引擎协作 · 账本补回 ${archived} 个已删会话`;
  }
  return `共 ${activeCnt} 大引擎在本周期并肩协作`;
}

let _openJournalModal = null;

function relApiUrl(path) {
  const clean = String(path || "").replace(/^\/+/, "");
  return `./api/plugin-api/${PLUGIN_ID}/${clean}`;
}

function relAssetUrl(relPath) {
  const clean = String(relPath || "").replace(/^\/+/, "");
  return `./api/plugins/files/${PLUGIN_ID}/${clean}`;
}

async function fetchPluginJson(path, opts = {}) {
  const res = await fetch(relApiUrl(path), {
    headers: { "Content-Type": "application/json", ...(opts.headers || {}) },
    ...opts,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.detail || `HTTP ${res.status}`);
  return data;
}

// ==================== Formatters ====================
function fmtInt(n) {
  return Math.round(Number(n || 0)).toLocaleString("en-US");
}

function fmtCnTokens(n) {
  const v = Math.max(0, Number(n || 0));
  if (v >= 100_000_000) return `${(v / 100_000_000).toFixed(1)} 亿`;
  if (v >= 10_000) return `${(v / 10_000).toFixed(1)} 万`;
  return fmtInt(v);
}

function fmtCompactStat(n, isTokens = true) {
  const v = Math.max(0, Number(n || 0));
  if (v === 0) return "0";
  if (isTokens) {
    if (v >= 100_000_000) return `${(v / 100_000_000).toFixed(1)}亿`;
    if (v >= 10_000) return `${(v / 10_000).toFixed(0)}万`;
    if (v >= 1_000) return `${(v / 1_000).toFixed(1)}k`;
    return String(Math.round(v));
  }
  if (v >= 10_000) return `${(v / 10_000).toFixed(1)}w`;
  if (v >= 1_000) return `${(v / 1_000).toFixed(1)}k`;
  return String(Math.round(v));
}

function fmtShortTokens(n) {
  const v = Math.max(0, Number(n || 0));
  if (v >= 1_000_000_000) return `${(v / 1_000_000_000).toFixed(2)}B`;
  if (v >= 1_000_000) return v < 10_000_000 ? `${(v / 1_000_000).toFixed(2)}M` : `${(v / 1_000_000).toFixed(1)}M`;
  if (v >= 1_000) return `${(v / 1_000).toFixed(1)}K`;
  return String(Math.round(v));
}

function fmtUsd(n) {
  const v = Math.max(0, Number(n || 0));
  if (v >= 1000) return `$${Math.round(v).toLocaleString("en-US")}`;
  if (v >= 100) return `$${v.toFixed(1)}`;
  return `$${v.toFixed(2)}`;
}

function escHtml(s) {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function periodPrefix(data) {
  const rk = data?.range || "year";
  if (rk === "month") return "本月";
  if (rk === "30d") return "近 30 天";
  return "全年";
}

function periodHeadPrefix(data) {
  const rk = data?.range || "year";
  if (rk === "month") return data?.range_label || "本月";
  if (rk === "30d") return "近 30 天";
  return String(data?.year || new Date().getFullYear());
}

// ==================== 4 Distinct Theme Specs (Day + Night) ====================
const THEMES = {
  xuan: {
    id: "xuan",
    shortLabel: "宣纸",
    name: "宣纸水彩",
    kicker: (d) => `Swarmunity ${d?.range === "year" ? "年度" : ""}手帐`,
    coverTitle: (d) => `${periodHeadPrefix(d)} 造物漫游录`,
    pageBadge: (i) => String(i + 1).padStart(2, "0"),
    coverAsset: "assets/xuan_cover.webp",
    emblemAsset: "assets/xuan_emblem.webp",
    gridType: "grid",
    day: {
      paper: "#f6f2e8",
      paperAlt: "#faf7ef",
      ink: "#1e2722",
      inkSoft: "#5c6960",
      accent: "#476e5b",
      accent2: "#b53a2a",
      accent3: "#46617a",
      border: "#8fa38c",
      borderSoft: "rgba(143,163,140,0.45)",
      track: "rgba(71,110,91,0.13)",
      chipBg: "rgba(71,110,91,0.09)",
      tapeA: "rgba(154,178,152,0.62)",
      tapeB: "rgba(198,178,146,0.56)",
      stampInk: "#b53a2a",
      stampInner: "rgba(181,58,42,0.7)",
      stampBg: "rgba(181,58,42,0.04)",
      heat: ["rgba(120,140,124,0.11)", "#cce0d2", "#8bb59a", "#4c8267", "#24513c"],
      gridStroke: "rgba(140,158,138,0.18)",
      badgeBg: "#748c75",
      badgeInk: "#f9f7f1",
      titleFont: '700 23px "Songti SC","STSong","Noto Serif SC",Georgia,serif',
      numFont: '800 27px "Songti SC","STSong","Noto Serif SC",Georgia,serif',
    },
    night: {
      paper: "#121b18",
      paperAlt: "#182520",
      ink: "#eaece6",
      inkSoft: "#97ad9f",
      accent: "#7ab898",
      accent2: "#e06b58",
      accent3: "#7ea8cc",
      border: "#466153",
      borderSoft: "rgba(122,184,152,0.28)",
      track: "rgba(122,184,152,0.14)",
      chipBg: "rgba(122,184,152,0.12)",
      tapeA: "rgba(112,158,132,0.36)",
      tapeB: "rgba(164,146,114,0.32)",
      stampInk: "#e57968",
      stampInner: "rgba(229,121,104,0.66)",
      stampBg: "rgba(229,121,104,0.06)",
      heat: ["rgba(122,184,152,0.1)", "#234236", "#386a55", "#599b7e", "#92d4b4"],
      gridStroke: "rgba(128,170,148,0.09)",
      badgeBg: "#3d6250",
      badgeInk: "#f2f5f0",
      titleFont: '700 23px "Songti SC","STSong","Noto Serif SC",Georgia,serif',
      numFont: '800 27px "Songti SC","STSong","Noto Serif SC",Georgia,serif',
    },
  },
  atlas: {
    id: "atlas",
    shortLabel: "星海",
    name: "星海航志",
    kicker: () => "Swarmunity 星海航志",
    coverTitle: (d) => `${periodHeadPrefix(d)} 算力星海航行记`,
    pageBadge: (i) => `NO. ${String(i + 1).padStart(2, "0")}`,
    coverAsset: "assets/atlas_cover.webp",
    emblemAsset: "assets/atlas_emblem.webp",
    gridType: "arcs",
    day: {
      paper: "#f3e9d3",
      paperAlt: "#f8f0df",
      ink: "#162a45",
      inkSoft: "#5c513d",
      accent: "#1c3d66",
      accent2: "#a87a32",
      accent3: "#6e5430",
      border: "#ad8d56",
      borderSoft: "rgba(173,141,86,0.45)",
      track: "rgba(28,61,102,0.12)",
      chipBg: "rgba(173,141,86,0.14)",
      tapeA: "rgba(196,168,114,0.58)",
      tapeB: "rgba(132,152,176,0.44)",
      stampInk: "#1c3d66",
      stampInner: "#a87a32",
      stampBg: "rgba(28,61,102,0.04)",
      heat: ["rgba(152,126,82,0.12)", "#dccba2", "#b59254", "#4b6d94", "#183459"],
      gridStroke: "rgba(173,141,86,0.22)",
      badgeBg: "#cba96c",
      badgeInk: "#241b0e",
      titleFont: '700 23px "Songti SC","Baskerville",Georgia,serif',
      numFont: '800 27px "Songti SC","Baskerville",Georgia,serif',
    },
    night: {
      paper: "#0f1828",
      paperAlt: "#162236",
      ink: "#f0e5cf",
      inkSoft: "#9cb0ca",
      accent: "#d4ae64",
      accent2: "#6ea4de",
      accent3: "#c49c54",
      border: "#78623d",
      borderSoft: "rgba(212,174,100,0.3)",
      track: "rgba(212,174,100,0.14)",
      chipBg: "rgba(212,174,100,0.13)",
      tapeA: "rgba(188,152,88,0.34)",
      tapeB: "rgba(102,148,200,0.3)",
      stampInk: "#d4ae64",
      stampInner: "rgba(110,164,222,0.75)",
      stampBg: "rgba(212,174,100,0.06)",
      heat: ["rgba(212,174,100,0.1)", "#233857", "#3b5f8f", "#9d824b", "#e2c078"],
      gridStroke: "rgba(212,174,100,0.13)",
      badgeBg: "#b99658",
      badgeInk: "#151d2b",
      titleFont: '700 23px "Songti SC","Baskerville",Georgia,serif',
      numFont: '800 27px "Songti SC","Baskerville",Georgia,serif',
    },
  },
  gouache: {
    id: "gouache",
    shortLabel: "治愈",
    name: "治愈手帐",
    kicker: () => "Swarmunity 灵感手帐",
    coverTitle: (d) => `${periodHeadPrefix(d)} 我的造物日记`,
    pageBadge: (i) => String(i + 1).padStart(2, "0"),
    coverAsset: "assets/gouache_cover.webp",
    emblemAsset: "assets/gouache_emblem.webp",
    gridType: "dots",
    day: {
      paper: "#faf3e5",
      paperAlt: "#fffdf7",
      ink: "#473324",
      inkSoft: "#7f6a56",
      accent: "#638e62",
      accent2: "#d66f53",
      accent3: "#d8a344",
      border: "#d5c3a6",
      borderSoft: "rgba(184,158,124,0.38)",
      track: "rgba(99,142,98,0.14)",
      chipBg: "rgba(99,142,98,0.12)",
      tapeA: "rgba(164,200,160,0.74)",
      tapeB: "rgba(240,174,152,0.74)",
      stampInk: "#c65d43",
      stampInner: "rgba(198,93,67,0.68)",
      stampBg: "rgba(214,111,83,0.045)",
      heat: ["rgba(180,160,132,0.14)", "#dbe9d1", "#a9cc9a", "#72a36c", "#477846"],
      gridStroke: "rgba(166,144,112,0.36)",
      badgeBg: "#cca273",
      badgeInk: "#463222",
      titleFont: '700 22px "PingFang SC","Hiragino Sans GB","Microsoft YaHei",sans-serif',
      numFont: '800 26px "PingFang SC","Hiragino Sans GB","Microsoft YaHei",sans-serif',
    },
    night: {
      paper: "#1e1915",
      paperAlt: "#28211c",
      ink: "#f4eadb",
      inkSoft: "#b8a490",
      accent: "#8dc087",
      accent2: "#ec8d72",
      accent3: "#e8be68",
      border: "#59483b",
      borderSoft: "rgba(218,186,150,0.25)",
      track: "rgba(141,192,135,0.14)",
      chipBg: "rgba(141,192,135,0.14)",
      tapeA: "rgba(132,174,128,0.4)",
      tapeB: "rgba(220,146,122,0.4)",
      stampInk: "#ec8d72",
      stampInner: "rgba(236,141,114,0.68)",
      stampBg: "rgba(236,141,114,0.06)",
      heat: ["rgba(190,166,140,0.11)", "#364734", "#52734e", "#77a372", "#a8d4a0"],
      gridStroke: "rgba(220,194,162,0.17)",
      badgeBg: "#b08657",
      badgeInk: "#211913",
      titleFont: '700 22px "PingFang SC","Hiragino Sans GB","Microsoft YaHei",sans-serif',
      numFont: '800 26px "PingFang SC","Hiragino Sans GB","Microsoft YaHei",sans-serif',
    },
  },
  riso: {
    id: "riso",
    shortLabel: "Riso",
    name: "Riso 独立刊",
    kicker: (d) => `SWARMUNITY · ZINE ${d?.year || 2026}`,
    coverTitle: (d) => `${periodHeadPrefix(d)} 算力实验室报告`,
    pageBadge: (i) => `${String(i + 1).padStart(2, "0")}/07`,
    coverAsset: "assets/riso_cover.webp",
    emblemAsset: "assets/riso_emblem.webp",
    gridType: "riso",
    day: {
      paper: "#f4f1e6",
      paperAlt: "#faf8f0",
      ink: "#162236",
      inkSoft: "#4a586d",
      accent: "#1d4fd4",
      accent2: "#ef4b33",
      accent3: "#e8b318",
      border: "#1d4fd4",
      borderSoft: "rgba(29,79,212,0.34)",
      track: "rgba(29,79,212,0.12)",
      chipBg: "rgba(232,179,24,0.18)",
      tapeA: "rgba(232,179,24,0.74)",
      tapeB: "rgba(239,75,51,0.64)",
      stampInk: "#ef4b33",
      stampInner: "rgba(29,79,212,0.75)",
      stampBg: "rgba(239,75,51,0.045)",
      heat: ["rgba(22,34,54,0.09)", "#f5df8c", "#f4997a", "#5b81e2", "#1d4fd4"],
      gridStroke: "rgba(22,34,54,0.12)",
      badgeBg: "#ef4b33",
      badgeInk: "#ffffff",
      titleFont: '900 22px "PingFang SC","Helvetica Neue",Arial,sans-serif',
      numFont: '800 26px "PingFang SC","Helvetica Neue",Arial,sans-serif',
    },
    night: {
      paper: "#101726",
      paperAlt: "#172136",
      ink: "#f3f0e5",
      inkSoft: "#9aa8bf",
      accent: "#5e8eff",
      accent2: "#ff6952",
      accent3: "#f6cd44",
      border: "#5e8eff",
      borderSoft: "rgba(94,142,255,0.36)",
      track: "rgba(94,142,255,0.16)",
      chipBg: "rgba(246,205,68,0.14)",
      tapeA: "rgba(246,205,68,0.44)",
      tapeB: "rgba(255,105,82,0.44)",
      stampInk: "#ff6952",
      stampInner: "rgba(94,142,255,0.74)",
      stampBg: "rgba(255,105,82,0.07)",
      heat: ["rgba(140,165,215,0.11)", "#3b4b75", "#5278d9", "#e86b56", "#f6cd44"],
      gridStroke: "rgba(140,175,245,0.12)",
      badgeBg: "#ff6952",
      badgeInk: "#ffffff",
      titleFont: '900 22px "PingFang SC","Helvetica Neue",Arial,sans-serif',
      numFont: '800 26px "PingFang SC","Helvetica Neue",Arial,sans-serif',
    },
  },
};

const THEME_LIST = [THEMES.xuan, THEMES.atlas, THEMES.gouache, THEMES.riso];

// ==================== Custom Linear SVG Icons (Zero Emoji) ====================
function renderBookIcon(html, size = 15) {
  return html`
    <svg
      className="cj-nav-icon"
      width=${size}
      height=${size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M4 5.5A2.5 2.5 0 0 1 6.5 3H19v18H6.5A2.5 2.5 0 0 1 4 18.5v-13Z" />
      <path d="M8 3v18" />
      <path d="M12 8h4" />
      <path d="M12 12h3" />
      <path d="M15.5 3v4.5l1.5-1.2 1.5 1.2V3" />
    </svg>
  `;
}

function renderLockSvg(html) {
  return html`
    <svg
      className="cj-stamp-lock"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <rect x="3.2" y="7.2" width="9.6" height="6.8" rx="1.6" />
      <path d="M5.4 7.2V5.2a2.6 2.6 0 0 1 5.2 0v2" />
      <circle cx="8" cy="10.6" r="0.8" fill="currentColor" stroke="none" />
    </svg>
  `;
}

function renderModeIcon(html, night) {
  return night
    ? html`
        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M19 14.5A7.5 7.5 0 0 1 9.5 5a7.5 7.5 0 1 0 9.5 9.5Z" />
        </svg>
      `
    : html`
        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <circle cx="12" cy="12" r="4.2" />
          <path d="M12 2.5v2.2M12 19.3v2.2M4.9 4.9l1.6 1.6M17.5 17.5l1.6 1.6M2.5 12h2.2M19.3 12h2.2M4.9 19.1l1.6-1.6M17.5 6.5l1.6-1.6" />
        </svg>
      `;
}

function renderKickerIcon(html, themeId) {
  if (themeId === "atlas") {
    return html`
      <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" aria-hidden="true">
        <circle cx="8" cy="8" r="6" />
        <path d="M8 2v2.2M8 11.8V14M2 8h2.2M11.8 8H14" />
        <polygon points="10.4,5.6 8.8,8.8 5.6,10.4 7.2,7.2" fill="currentColor" stroke="none" />
      </svg>
    `;
  }
  if (themeId === "gouache") {
    return html`
      <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" aria-hidden="true">
        <path d="M4 13C4.5 8 7.5 4.5 13 3c-1 5.5-4.5 8.5-9 10Z" />
        <path d="M4 13l5.5-5.5" />
      </svg>
    `;
  }
  if (themeId === "riso") {
    return html`
      <svg width="11" height="11" viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <circle cx="6.2" cy="8" r="4" fill="var(--cj-accent)" fillOpacity="0.85" />
        <circle cx="10" cy="8" r="4" fill="var(--cj-accent-2)" fillOpacity="0.8" />
      </svg>
    `;
  }
  return html`
    <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" aria-hidden="true">
      <rect x="2.5" y="2.5" width="11" height="11" rx="2" />
      <path d="M5.5 6.2h5M8 4.8v6.4M5.8 9.8h4.4" />
    </svg>
  `;
}

function renderTitleOrnament(html, themeId) {
  if (themeId === "atlas") {
    return html`
      <div className="cj-title-ornament" aria-hidden="true">
        <svg viewBox="0 0 240 14" fill="none">
          <line x1="8" y1="7" x2="96" y2="7" stroke="var(--cj-border)" strokeWidth="1" strokeDasharray="3 3" />
          <line x1="144" y1="7" x2="232" y2="7" stroke="var(--cj-border)" strokeWidth="1" strokeDasharray="3 3" />
          <circle cx="104" cy="7" r="1.6" fill="var(--cj-accent-2)" />
          <circle cx="136" cy="7" r="1.6" fill="var(--cj-accent-2)" />
          <path d="M120 1.5L122 5.2L125.8 7L122 8.8L120 12.5L118 8.8L114.2 7L118 5.2Z" fill="var(--cj-accent-2)" />
        </svg>
      </div>
    `;
  }
  if (themeId === "gouache") {
    return html`
      <div className="cj-title-ornament" aria-hidden="true">
        <svg viewBox="0 0 240 14" fill="none">
          <path d="M16 7 Q58 3 98 7" stroke="var(--cj-border)" strokeWidth="1.1" strokeDasharray="2.5 3.5" strokeLinecap="round" />
          <path d="M142 7 Q182 11 224 7" stroke="var(--cj-border)" strokeWidth="1.1" strokeDasharray="2.5 3.5" strokeLinecap="round" />
          <path d="M120 10 C116 9 113 6.5 113 4 C116.5 4 119 6.2 120 9.5 C121 6.2 123.5 4 127 4 C127 6.5 124 9 120 10Z" fill="var(--cj-accent)" fillOpacity="0.82" />
          <circle cx="106" cy="7" r="1.5" fill="var(--cj-accent-2)" fillOpacity="0.7" />
          <circle cx="134" cy="7" r="1.5" fill="var(--cj-accent-3)" fillOpacity="0.85" />
        </svg>
      </div>
    `;
  }
  if (themeId === "riso") {
    return html`
      <div className="cj-title-ornament" aria-hidden="true">
        <svg viewBox="0 0 240 14" fill="none">
          <line x1="10" y1="6.5" x2="96" y2="6.5" stroke="var(--cj-accent)" strokeWidth="1.3" strokeDasharray="5 3" />
          <line x1="144" y1="7.5" x2="230" y2="7.5" stroke="var(--cj-accent-2)" strokeWidth="1.3" strokeDasharray="5 3" />
          <rect x="116" y="3" width="8" height="8" transform="rotate(45 120 7)" fill="var(--cj-accent-3)" stroke="var(--cj-ink)" strokeWidth="1" />
          <circle cx="104" cy="7" r="2" fill="var(--cj-accent)" />
          <circle cx="136" cy="7" r="2" fill="var(--cj-accent-2)" />
        </svg>
      </div>
    `;
  }
  // xuan: bamboo node + subtle ink dots
  return html`
    <div className="cj-title-ornament" aria-hidden="true">
      <svg viewBox="0 0 240 14" fill="none">
        <line x1="12" y1="7" x2="98" y2="7" stroke="var(--cj-border)" strokeWidth="1" strokeDasharray="4 3" />
        <line x1="142" y1="7" x2="228" y2="7" stroke="var(--cj-border)" strokeWidth="1" strokeDasharray="4 3" />
        <path d="M106 7h28" stroke="var(--cj-accent)" strokeWidth="1.4" strokeLinecap="round" />
        <line x1="115" y1="4.5" x2="115" y2="9.5" stroke="var(--cj-accent)" strokeWidth="1.3" />
        <line x1="125" y1="4.5" x2="125" y2="9.5" stroke="var(--cj-accent)" strokeWidth="1.3" />
        <circle cx="120" cy="7" r="1.6" fill="var(--cj-accent-2)" />
      </svg>
    </div>
  `;
}

function renderThemeOrnaments(html, themeId, pageIdx) {
  if (themeId === "xuan") {
    return html`
      <svg className="cj-theme-ornaments" viewBox="0 0 454 626" preserveAspectRatio="none" aria-hidden="true">
        <g stroke="var(--cj-accent)" strokeWidth="1.15" fill="none" opacity="0.52">
          <!-- Classical corner frets -->
          <path d="M16 32 V16 H32 M22 28 V22 H28" />
          <path d="M438 32 V16 H422 M432 28 V22 H426" />
          <path d="M16 594 V610 H32 M22 598 V604 H28" />
          <path d="M438 594 V610 H422 M432 598 V604 H426" />
        </g>
        ${pageIdx === 0
          ? html`
              <g fill="var(--cj-accent)" opacity="0.2">
                <!-- Subtle bamboo leaves top-left & mid-right (clear of bottom-right QR) -->
                <path d="M22 86 C30 78 40 76 48 80 C39 85 30 88 22 86Z" />
                <path d="M24 94 C34 90 43 92 50 98 C40 99 31 98 24 94Z" />
                <path d="M432 518 C422 512 412 512 404 518 C413 522 423 522 432 518Z" />
                <path d="M430 528 C420 526 411 529 405 536 C414 535 423 533 430 528Z" />
              </g>
            `
          : null}
      </svg>
    `;
  }

  if (themeId === "atlas") {
    return html`
      <svg className="cj-theme-ornaments" viewBox="0 0 454 626" preserveAspectRatio="none" aria-hidden="true">
        <g stroke="var(--cj-border)" strokeWidth="1.2" fill="none" opacity="0.72">
          <!-- Astrolabe corner brackets -->
          <path d="M15 36 V15 H36 M21 30 A10 10 0 0 1 30 21" />
          <path d="M439 36 V15 H418 M433 30 A10 10 0 0 0 424 21" />
          <path d="M15 590 V611 H36 M21 596 A10 10 0 0 0 30 605" />
          <path d="M439 590 V611 H418 M433 596 A10 10 0 0 1 424 605" />
        </g>
        <g fill="var(--cj-accent-2)" opacity="0.5">
          <!-- Tiny celestial coordinate crosses -->
          <path d="M36 96 L37.2 99 L40 100 L37.2 101 L36 104 L34.8 101 L32 100 L34.8 99Z" />
          <path d="M418 524 L419.2 527 L422 528 L419.2 529 L418 532 L416.8 529 L414 528 L416.8 527Z" />
        </g>
      </svg>
    `;
  }

  if (themeId === "gouache") {
    return html`
      <svg className="cj-theme-ornaments" viewBox="0 0 454 626" preserveAspectRatio="none" aria-hidden="true">
        <!-- Pressed botanical leaf stickers (top-left & bottom-left, keeping bottom-right QR crisp & clear) -->
        <g opacity="0.48">
          <g transform="translate(14, 72) rotate(16)">
            <path d="M10 34 Q12 18 16 4" stroke="var(--cj-accent)" strokeWidth="1.3" fill="none" strokeLinecap="round" />
            <ellipse cx="8" cy="20" rx="4.8" ry="2.4" transform="rotate(-35 8 20)" fill="var(--cj-accent)" fillOpacity="0.52" />
            <ellipse cx="16" cy="14" rx="4.5" ry="2.2" transform="rotate(32 16 14)" fill="var(--cj-accent-2)" fillOpacity="0.5" />
            <circle cx="16" cy="4" r="2.2" fill="var(--cj-accent-3)" fillOpacity="0.7" />
          </g>
          <g transform="translate(14, 520) rotate(-18)">
            <path d="M10 38 Q12 20 18 6" stroke="var(--cj-accent)" strokeWidth="1.3" fill="none" strokeLinecap="round" />
            <ellipse cx="9" cy="22" rx="5" ry="2.5" transform="rotate(-35 9 22)" fill="var(--cj-accent)" fillOpacity="0.52" />
            <ellipse cx="17" cy="16" rx="4.6" ry="2.3" transform="rotate(32 17 16)" fill="var(--cj-accent)" fillOpacity="0.52" />
            <ellipse cx="12" cy="10" rx="3.8" ry="2" transform="rotate(-24 12 10)" fill="var(--cj-accent-3)" fillOpacity="0.62" />
          </g>
        </g>
        ${pageIdx === 0
          ? html`
              <!-- Minimal paperclip accent on top-right of hero -->
              <g stroke="var(--cj-accent-2)" strokeWidth="1.5" fill="none" opacity="0.55" transform="translate(404, 90) rotate(12)">
                <path d="M4 18 V5 A4 4 0 0 1 12 5 V21 A2.5 2.5 0 0 1 7 21 V8" strokeLinecap="round" />
              </g>
            `
          : null}
      </svg>
    `;
  }

  // riso: registration crosshairs + print trim marks + geometric sparkles (clear of QR corner)
  return html`
    <svg className="cj-theme-ornaments" viewBox="0 0 454 626" preserveAspectRatio="none" aria-hidden="true">
      <g stroke="var(--cj-accent)" strokeWidth="1.2" opacity="0.78">
        <line x1="12" y1="18" x2="24" y2="18" /><line x1="18" y1="12" x2="18" y2="24" />
        <line x1="430" y1="18" x2="442" y2="18" /><line x1="436" y1="12" x2="436" y2="24" />
        <line x1="12" y1="608" x2="24" y2="608" /><line x1="18" y1="602" x2="18" y2="614" />
        <line x1="430" y1="608" x2="442" y2="608" /><line x1="436" y1="602" x2="436" y2="614" />
      </g>
      <g fill="var(--cj-accent-3)" opacity="0.85">
        <path d="M22 544 L24 548 L28 550 L24 552 L22 556 L20 552 L16 550 L20 548Z" />
        <path d="M432 536 L433.6 539.2 L437 540.8 L433.6 542.4 L432 545.6 L430.4 542.4 L427 540.8 L430.4 539.2Z" fill="var(--cj-accent-2)" />
      </g>
    </svg>
  `;
}

function renderPageFooter(html, themeId) {
  const qrPal = getQrPalette(themeId);
  return html`
    <footer className="cj-footer-row">
      <span className="cj-stamp">
        ${renderLockSvg(html)}
        <span>本地生成 · 隐私零上传</span>
      </span>
      <div className="cj-qr-corner" title=${QR_TARGET_URL}>
        <div className="cj-qr-meta">
          <span className="cj-qr-caption">扫码访问</span>
          <span className="cj-qr-host">${QR_DISPLAY_HOST}</span>
        </div>
        <div className="cj-qr-frame">
          <svg
            className="cj-qr-svg"
            viewBox=${`0 0 ${QR_TOTAL_MODULES} ${QR_TOTAL_MODULES}`}
            shapeRendering="crispEdges"
            role="img"
            aria-label=${`${QR_TARGET_URL} 二维码`}
          >
            <rect x="0" y="0" width=${QR_TOTAL_MODULES} height=${QR_TOTAL_MODULES} fill=${qrPal.bg} />
            <path d=${QR_SVG_PATH} fill=${qrPal.fg} />
          </svg>
        </div>
      </div>
    </footer>
  `;
}

function renderAchIcon(html, key) {
  const paths = {
    spark: html`<path d="M12 3l2.2 6.2L20.5 11.5l-6.3 2.3L12 20l-2.2-6.2-6.3-2.3 6.3-2.3L12 3Z" />`,
    flame: html`<path d="M12 3c2.5 3.2 5 5.6 5 9.2a5 5 0 1 1-10 0c0-2.1 1.1-4.1 2.4-5.7.2 1.4 1 2.2 1.8 2.4-.5-2.1.1-4.2.8-5.9Z" />`,
    fleet: html`<circle cx="12" cy="12" r="2.2" /><circle cx="5.5" cy="7.5" r="1.8" /><circle cx="18.5" cy="7.5" r="1.8" /><circle cx="5.5" cy="16.5" r="1.8" /><circle cx="18.5" cy="16.5" r="1.8" /><path d="M7.2 8.6l3 2.1M16.8 8.6l-3 2.1M7.2 15.4l3-2.1M16.8 15.4l-3-2.1" />`,
    shield: html`<path d="M12 3l7 3v5.5c0 4.2-2.9 7.8-7 9.5-4.1-1.7-7-5.3-7-9.5V6l7-3Z" /><path d="M9.5 12.2l1.8 1.8 3.6-3.8" />`,
    moon: html`<path d="M18.5 14.5A7.5 7.5 0 0 1 9.5 5.5a7.5 7.5 0 1 0 9 9Z" />`,
    branch: html`<circle cx="7" cy="6" r="2.2" /><circle cx="17" cy="6" r="2.2" /><circle cx="7" cy="18" r="2.2" /><path d="M7 8.2v7.6M17 8.2c0 4-3 4.5-10 4.5" />`,
    compass: html`<circle cx="12" cy="12" r="8.5" /><polygon points="15.4 8.6 13.4 13.4 8.6 15.4 10.6 10.6 15.4 8.6" />`,
  };
  return html`
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      ${paths[key] || paths.spark}
    </svg>
  `;
}

// ==================== Calendar Matrix Helper ====================
function buildCompactCalendarCells(data) {
  const daysMap = data?.calendar?.days || {};
  const endStr = data?.end_date || new Date().toISOString().slice(0, 10);
  const startStr = data?.start_date || endStr;
  const rk = data?.range || "year";

  const parseIso = (s) => {
    const [y, m, d] = String(s).split("-").map(Number);
    return new Date(y || 2026, (m || 1) - 1, d || 1);
  };
  const fmtIso = (dt) =>
    `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, "0")}-${String(dt.getDate()).padStart(2, "0")}`;

  const endDt = parseIso(endStr);
  const startDt = parseIso(startStr);

  if (rk === "year") {
    const first = new Date(startDt);
    const offset = (first.getDay() + 6) % 7;
    first.setDate(first.getDate() - offset);
    const cells = [];
    const monthLabels = [];
    let prevMonth = -1;
    let col = 0;
    const cur = new Date(first);
    while (cur <= endDt && col < 54) {
      for (let row = 0; row < 7; row++) {
        const iso = fmtIso(cur);
        const inRange = cur >= startDt && cur <= endDt;
        const info = inRange ? daysMap[iso] : null;
        if (row === 0 && inRange) {
          const m = cur.getMonth() + 1;
          if (m !== prevMonth && (monthLabels.length === 0 || col - monthLabels[monthLabels.length - 1].col >= 3)) {
            monthLabels.push({ col, label: `${m}月` });
            prevMonth = m;
          }
        }
        cells.push({
          col,
          row,
          iso,
          inRange,
          level: info ? Number(info.level || 0) : 0,
        });
        cur.setDate(cur.getDate() + 1);
      }
      col += 1;
    }
    return { mode: "year", cols: col, cells, monthLabels };
  }

  const cells = [];
  const first = new Date(startDt);
  const lead = (first.getDay() + 6) % 7;
  for (let i = 0; i < lead; i++) {
    cells.push({ empty: true, col: i, row: 0 });
  }
  const cur = new Date(startDt);
  let idx = lead;
  while (cur <= endDt) {
    const iso = fmtIso(cur);
    const info = daysMap[iso];
    cells.push({
      empty: false,
      col: idx % 7,
      row: Math.floor(idx / 7),
      iso,
      dayNum: cur.getDate(),
      level: info ? Number(info.level || 0) : 0,
    });
    idx += 1;
    cur.setDate(cur.getDate() + 1);
  }
  const rows = Math.max(1, Math.ceil(idx / 7));
  return { mode: "short", rows, cells };
}

// ==================== Refined 24h Polar Clock SVG Component ====================
function renderClockSvg(html, chrono) {
  const hourly = Array.isArray(chrono?.hourly) ? chrono.hourly : [];
  const maxReq = Math.max(1, ...hourly.map((h) => Number(h.requests || 0)));
  const peakH = Number(chrono?.peak_hour ?? 15);
  const cx = 114;
  const cy = 114;
  const rInner = 31;
  const rMax = 84;
  const rTickIn = 89;

  const arcSector = (aStartDeg, aEndDeg, r0, r1) => {
    const a1 = ((aStartDeg - 90) * Math.PI) / 180;
    const a2 = ((aEndDeg - 90) * Math.PI) / 180;
    const x1 = cx + r0 * Math.cos(a1);
    const y1 = cy + r0 * Math.sin(a1);
    const x2 = cx + r1 * Math.cos(a1);
    const y2 = cy + r1 * Math.sin(a1);
    const x3 = cx + r1 * Math.cos(a2);
    const y3 = cy + r1 * Math.sin(a2);
    const x4 = cx + r0 * Math.cos(a2);
    const y4 = cy + r0 * Math.sin(a2);
    return `M ${x1.toFixed(1)} ${y1.toFixed(1)} L ${x2.toFixed(1)} ${y2.toFixed(1)} A ${r1.toFixed(1)} ${r1.toFixed(1)} 0 0 1 ${x3.toFixed(1)} ${y3.toFixed(1)} L ${x4.toFixed(1)} ${y4.toFixed(1)} A ${r0.toFixed(1)} ${r0.toFixed(1)} 0 0 0 ${x1.toFixed(1)} ${y1.toFixed(1)} Z`;
  };

  // Soft 4-quadrant diurnal tint sectors
  const quadSectors = [
    { a1: 0, a2: 90, fill: "var(--cj-accent-3)", op: "0.07" },
    { a1: 90, a2: 180, fill: "var(--cj-accent)", op: "0.065" },
    { a1: 180, a2: 270, fill: "var(--cj-accent-2)", op: "0.06" },
    { a1: 270, a2: 360, fill: "var(--cj-accent)", op: "0.045" },
  ];

  // Fine 24-hour perimeter ticks
  const ticks = [];
  for (let h = 0; h < 24; h++) {
    const isMajor = h % 6 === 0;
    const ang = ((h * 15 - 90) * Math.PI) / 180;
    const rOut = isMajor ? rTickIn + 6.5 : rTickIn + 3.5;
    ticks.push(html`
      <line
        key=${`t-${h}`}
        x1=${(cx + rTickIn * Math.cos(ang)).toFixed(1)}
        y1=${(cy + rTickIn * Math.sin(ang)).toFixed(1)}
        x2=${(cx + rOut * Math.cos(ang)).toFixed(1)}
        y2=${(cy + rOut * Math.sin(ang)).toFixed(1)}
        stroke=${isMajor ? "var(--cj-ink-soft)" : "var(--cj-border)"}
        strokeWidth=${isMajor ? "1.4" : "0.9"}
        opacity=${isMajor ? "0.85" : "0.65"}
      />
    `);
  }

  const wedges = [];
  let peakDot = null;
  for (let h = 0; h < 24; h++) {
    const item = hourly[h] || { hour: h, requests: 0 };
    const req = Number(item.requests || 0);
    const ratio = req / maxReq;
    const rOut = rInner + Math.max(4, Math.sqrt(ratio) * (rMax - rInner));
    const d = arcSector(h * 15 - 5.4, h * 15 + 5.4, rInner, rOut);
    const isPeak = h === peakH && req > 0;
    const fill = isPeak
      ? "var(--cj-accent-2)"
      : ratio > 0.52
        ? "var(--cj-accent)"
        : ratio > 0.01
          ? "var(--cj-accent-3)"
          : "var(--cj-track)";
    wedges.push(html`<path key=${h} d=${d} fill=${fill} fillOpacity=${isPeak ? "0.96" : ratio > 0 ? "0.8" : "0.6"} />`);
    if (isPeak) {
      const aMid = ((h * 15 - 90) * Math.PI) / 180;
      peakDot = html`
        <circle
          cx=${(cx + (rOut + 4) * Math.cos(aMid)).toFixed(1)}
          cy=${(cy + (rOut + 4) * Math.sin(aMid)).toFixed(1)}
          r="2.6"
          fill="var(--cj-accent-2)"
        />
      `;
    }
  }

  return html`
    <svg className="cj-clock-svg" viewBox="0 0 228 228" aria-label="24 小时昼夜作息钟">
      <!-- Outer dial ring & diurnal quadrant wash -->
      ${quadSectors.map((q, idx) => html`<path key=${`q-${idx}`} d=${arcSector(q.a1, q.a2, rInner, rTickIn)} fill=${q.fill} fillOpacity=${q.op} />`)}
      <circle cx=${cx} cy=${cy} r=${rTickIn} fill="none" stroke="var(--cj-border)" strokeWidth="1" opacity="0.7" />
      <circle cx=${cx} cy=${cy} r="62" fill="none" stroke="var(--cj-border-soft)" strokeDasharray="2 3" />
      <circle cx=${cx} cy=${cy} r="46" fill="none" stroke="var(--cj-border-soft)" strokeOpacity="0.55" />
      <line x1=${cx} y1=${cy - rTickIn} x2=${cx} y2=${cy + rTickIn} stroke="var(--cj-border-soft)" strokeOpacity="0.45" />
      <line x1=${cx - rTickIn} y1=${cy} x2=${cx + rTickIn} y2=${cy} stroke="var(--cj-border-soft)" strokeOpacity="0.45" />
      ${ticks}
      ${wedges}
      ${peakDot}
      <!-- Center medallion -->
      <circle cx=${cx} cy=${cy} r="28" fill="var(--cj-paper-alt)" stroke="var(--cj-border)" strokeWidth="1.2" />
      <circle cx=${cx} cy=${cy} r="24.5" fill="none" stroke="var(--cj-border-soft)" strokeWidth="0.75" strokeDasharray="2 2" />
      <text x=${cx} y=${cy - 6} textAnchor="middle" fontSize="8.8" fill="var(--cj-ink-soft)" fontWeight="700" letterSpacing="0.06em">峰值时段</text>
      <text x=${cx} y=${cy + 11} textAnchor="middle" fontSize="14" fill="var(--cj-ink)" fontWeight="800">${String(peakH).padStart(2, "0")}:00</text>
      <!-- Cardinal hours -->
      <text x=${cx} y="15" textAnchor="middle" fontSize="10" fill="var(--cj-ink-soft)" fontWeight="700">00 · 深夜</text>
      <text x="215" y=${cy + 3.5} textAnchor="middle" fontSize="10" fill="var(--cj-ink-soft)" fontWeight="700">06</text>
      <text x=${cx} y="220" textAnchor="middle" fontSize="10" fill="var(--cj-ink-soft)" fontWeight="700">12 · 正午</text>
      <text x="13" y=${cy + 3.5} textAnchor="middle" fontSize="10" fill="var(--cj-ink-soft)" fontWeight="700">18</text>
    </svg>
  `;
}

// ==================== Calendar SVG Component ====================
function renderCalendarSvg(html, calData) {
  const heatVar = (lvl) => `var(--cj-heat-${Math.max(0, Math.min(4, Number(lvl || 0)))})`;
  if (calData.mode === "year") {
    const cols = Math.max(1, calData.cols);
    const cell = 5.8;
    const gap = 1.4;
    const step = cell + gap;
    const totalW = cols * step + 2;
    const totalH = 7 * step + 18;
    return html`
      <svg className="cj-cal-svg" viewBox=${`0 0 ${totalW.toFixed(1)} ${totalH.toFixed(1)}`} aria-label="年度活跃点阵日历">
        ${calData.monthLabels.map(
          (m) => html`
            <text
              key=${m.col}
              x=${(m.col * step + 1).toFixed(1)}
              y="10"
              fontSize="8.5"
              fill="var(--cj-ink-soft)"
              fontWeight="600"
            >
              ${m.label}
            </text>
          `
        )}
        ${calData.cells.map((c, idx) =>
          c.inRange
            ? html`
                <rect
                  key=${idx}
                  x=${(c.col * step + 1).toFixed(1)}
                  y=${(15 + c.row * step).toFixed(1)}
                  width=${cell}
                  height=${cell}
                  rx="1.8"
                  fill=${heatVar(c.level)}
                  stroke=${c.level >= 2 ? "rgba(0,0,0,0.08)" : "none"}
                  strokeWidth="0.4"
                />
              `
            : null
        )}
      </svg>
    `;
  }

  const wds = ["一", "二", "三", "四", "五", "六", "日"];
  const cw = 46;
  const ch = 22;
  const gap = 5;
  const totalW = 7 * cw + 6 * gap;
  const totalH = 18 + calData.rows * (ch + gap);
  return html`
    <svg className="cj-cal-svg" viewBox=${`0 0 ${totalW} ${totalH}`} aria-label="活跃日历">
      ${wds.map(
        (w, i) => html`
          <text
            key=${w}
            x=${i * (cw + gap) + cw / 2}
            y="12"
            textAnchor="middle"
            fontSize="9.5"
            fill="var(--cj-ink-soft)"
            fontWeight="600"
          >
            ${w}
          </text>
        `
      )}
      ${calData.cells.map((c, idx) =>
        c.empty
          ? null
          : html`
              <g key=${idx}>
                <rect
                  x=${c.col * (cw + gap)}
                  y=${18 + c.row * (ch + gap)}
                  width=${cw}
                  height=${ch}
                  rx="5"
                  fill=${heatVar(c.level)}
                />
                <text
                  x=${c.col * (cw + gap) + cw / 2}
                  y=${18 + c.row * (ch + gap) + 14.5}
                  textAnchor="middle"
                  fontSize="10"
                  fontWeight="700"
                  fill=${c.level >= 3 ? "#ffffff" : "var(--cj-ink)"}
                >
                  ${c.dayNum}
                </text>
              </g>
            `
      )}
    </svg>
  `;
}

// ==================== 2x Retina Canvas Exporter (1:1 Visual Parity) ====================
function rrect(ctx, x, y, w, h, r) {
  const rad = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.arcTo(x + w, y, x + w, y + h, rad);
  ctx.arcTo(x + w, y + h, x, y + h, rad);
  ctx.arcTo(x, y + h, x, y, rad);
  ctx.arcTo(x, y, x + w, y, rad);
  ctx.closePath();
}

function loadImg(src) {
  return new Promise((resolve) => {
    const im = new Image();
    im.crossOrigin = "anonymous";
    im.onload = () => resolve(im);
    im.onerror = () => resolve(null);
    im.src = src;
  });
}

function drawWashiTape(ctx, cx, cy, w, h, angleDeg, fillColor) {
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate((angleDeg * Math.PI) / 180);
  const hw = w / 2;
  const hh = h / 2;
  ctx.beginPath();
  ctx.moveTo(-hw + 2.5, -hh);
  ctx.lineTo(hw - 2.5, -hh);
  ctx.lineTo(hw, -hh + h * 0.25);
  ctx.lineTo(hw - 2.5, 0);
  ctx.lineTo(hw, hh - h * 0.25);
  ctx.lineTo(hw - 2.5, hh);
  ctx.lineTo(-hw + 2.5, hh);
  ctx.lineTo(-hw, hh - h * 0.25);
  ctx.lineTo(-hw + 2.5, 0);
  ctx.lineTo(-hw, -hh + h * 0.25);
  ctx.closePath();
  ctx.fillStyle = fillColor;
  ctx.fill();
  ctx.clip();
  ctx.strokeStyle = "rgba(255,255,255,0.22)";
  ctx.lineWidth = 2.2;
  for (let x = -hw - h; x < hw + h; x += 7) {
    ctx.beginPath();
    ctx.moveTo(x, -hh - 2);
    ctx.lineTo(x + h, hh + 2);
    ctx.stroke();
  }
  ctx.restore();
}

function drawBlendedIllus(ctx, img, x, y, w, h, fitMode, night) {
  if (!img) return;
  const off = document.createElement("canvas");
  const scale = 2;
  off.width = Math.max(2, Math.round(w * scale));
  off.height = Math.max(2, Math.round(h * scale));
  const octx = off.getContext("2d");
  octx.scale(scale, scale);

  const ir = img.width / Math.max(1, img.height);
  const tr = w / Math.max(1, h);
  let dw = w;
  let dh = h;
  let dx = 0;
  let dy = 0;
  if (fitMode === "cover") {
    if (ir > tr) {
      dh = h;
      dw = h * ir;
      dx = -(dw - w) / 2;
    } else {
      dw = w;
      dh = w / ir;
      dy = -(dh - h) / 2;
    }
  } else {
    if (ir > tr) {
      dw = w;
      dh = w / ir;
      dy = (h - dh) / 2;
    } else {
      dh = h;
      dw = h * ir;
      dx = (w - dw) / 2;
    }
  }

  if (night) {
    octx.filter = "brightness(0.76) contrast(1.06) saturate(1.05) sepia(0.08)";
  }
  octx.drawImage(img, dx, dy, dw, dh);
  octx.filter = "none";

  // Radial feathered edge mask (eliminates any rectangular hard edge!)
  octx.globalCompositeOperation = "destination-in";
  octx.save();
  octx.translate(w / 2, h / 2);
  octx.scale(1, h / Math.max(1, w));
  const rad = w * (night ? 0.5 : 0.54);
  const grad = octx.createRadialGradient(0, 0, rad * (night ? 0.48 : 0.68), 0, 0, rad);
  grad.addColorStop(0, "rgba(0,0,0,1)");
  grad.addColorStop(0.78, night ? "rgba(0,0,0,0.62)" : "rgba(0,0,0,0.82)");
  grad.addColorStop(1, "rgba(0,0,0,0)");
  octx.fillStyle = grad;
  octx.fillRect(-w, -w, w * 2, w * 2);
  octx.restore();

  ctx.save();
  if (!night) {
    ctx.globalCompositeOperation = "multiply";
  }
  ctx.drawImage(off, x, y, w, h);
  ctx.restore();
  off.width = 0;
  off.height = 0;
}

function drawPageFooterOnCtx(ctx, W, H, themeId, pal, sans) {
  // Footer Bar on every page: Hollow Double-Line Vintage Privacy Stamp (left) + Offline smucloud.com QR Code (right)
  const qrPal = getQrPalette(themeId);
  const qrMod = 1.5; // 3 physical px per module at 2x Retina
  const qrSize = QR_TOTAL_MODULES * qrMod; // 49.5 logical px (99px @2x, includes 4-module white quiet zone)
  const qx = W - 24 - qrSize; // 386.5
  const qy = H - 22 - qrSize; // 564.5 (bottom = 614, well inside double frame)

  // Left: Hollow Double-Line Vintage Privacy Stamp aligned with QR vertical center
  const stampText = "本地生成 · 隐私零上传";
  const sw = 160;
  const sh = 24;
  const cx = 24 + sw / 2;
  const cy = qy + qrSize / 2;
  const rad = themeId === "atlas" ? 12 : themeId === "gouache" ? 5 : 3;
  const deg = themeId === "riso" ? -2.0 : themeId === "atlas" ? -1.1 : -1.5;

  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate((deg * Math.PI) / 180);
  ctx.globalAlpha = 0.92;

  rrect(ctx, -sw / 2, -sh / 2, sw, sh, rad);
  ctx.fillStyle = pal.stampBg;
  ctx.fill();
  ctx.strokeStyle = pal.stampInk;
  ctx.lineWidth = 1.5;
  ctx.stroke();

  rrect(ctx, -sw / 2 + 2.5, -sh / 2 + 2.5, sw - 5, sh - 5, Math.max(1, rad - 1));
  ctx.strokeStyle = pal.stampInner;
  ctx.lineWidth = 0.8;
  if (themeId === "riso") ctx.setLineDash([3, 2]);
  ctx.stroke();
  ctx.setLineDash([]);

  // Minimal vector lock icon
  const lx = -sw / 2 + 20;
  ctx.strokeStyle = pal.stampInk;
  ctx.lineWidth = 1.25;
  rrect(ctx, lx - 3.2, -0.8, 6.4, 5.2, 1.2);
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(lx, -1, 2.1, Math.PI, 0);
  ctx.stroke();

  ctx.fillStyle = pal.stampInk;
  ctx.font = `700 9.8px ${themeId === "riso" ? "ui-monospace,Menlo,monospace" : sans}`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(stampText, 8, 0.5);
  ctx.restore();

  // Right: Micro-caption + crisp offline QR matrix (https://www.smucloud.com)
  ctx.save();
  ctx.textAlign = "right";
  ctx.textBaseline = "middle";
  ctx.fillStyle = pal.inkSoft;
  ctx.font = `600 9.5px ${sans}`;
  ctx.fillText("扫码访问", qx - 8, qy + qrSize / 2 - 7);
  ctx.font = `600 9px ui-monospace,SFMono-Regular,Menlo,Consolas,monospace`;
  ctx.fillText(QR_DISPLAY_HOST, qx - 8, qy + qrSize / 2 + 7);

  rrect(ctx, qx, qy, qrSize, qrSize, qrPal.radius);
  ctx.fillStyle = qrPal.bg;
  ctx.fill();
  ctx.strokeStyle = pal.border;
  ctx.lineWidth = 1;
  ctx.stroke();

  ctx.fillStyle = qrPal.fg;
  for (let r = 0; r < QR_MODULE_SIZE; r++) {
    const bits = QR_ROW_BITS[r];
    let c = 0;
    while (c < QR_MODULE_SIZE) {
      if ((bits >> (QR_MODULE_SIZE - 1 - c)) & 1) {
        let run = 1;
        while (c + run < QR_MODULE_SIZE && ((bits >> (QR_MODULE_SIZE - 1 - (c + run))) & 1)) {
          run += 1;
        }
        ctx.fillRect(
          qx + (c + QR_QUIET_MODULES) * qrMod,
          qy + (r + QR_QUIET_MODULES) * qrMod,
          run * qrMod,
          qrMod
        );
        c += run;
      } else {
        c += 1;
      }
    }
  }
  ctx.restore();
}

function drawCardPanel(ctx, x, y, w, h, themeId, pal, opts = {}) {
  const r = opts.radius ?? (themeId === "gouache" ? 13 : themeId === "riso" ? 2 : themeId === "atlas" ? 4 : 7);
  ctx.save();
  if (themeId === "riso") {
    ctx.fillStyle = opts.risoShadow || pal.accent2;
    rrect(ctx, x + (opts.shadowOffset || 3.5), y + (opts.shadowOffset || 3.5), w, h, r);
    ctx.fill();
  }
  // Always lay down opaque paperAlt first so semi-transparent tint (e.g. chipBg) never leaks the offset shadow through the card body!
  rrect(ctx, x, y, w, h, r);
  ctx.fillStyle = pal.paperAlt;
  ctx.fill();
  if (opts.bg && opts.bg !== pal.paperAlt) {
    rrect(ctx, x, y, w, h, r);
    ctx.fillStyle = opts.bg;
    ctx.fill();
  }
  ctx.strokeStyle = opts.stroke || (themeId === "riso" ? pal.accent : pal.borderSoft);
  ctx.lineWidth = themeId === "riso" ? 1.5 : 1.1;
  if (opts.dashed) ctx.setLineDash([4, 3]);
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.restore();
}

function drawWrappedText(ctx, text, cx, y, maxW, lineH, maxLines = 4) {
  const chars = Array.from(String(text || ""));
  const lines = [];
  let cur = "";
  for (const ch of chars) {
    if (ctx.measureText(cur + ch).width > maxW && cur) {
      lines.push(cur);
      cur = ch;
      if (lines.length >= maxLines - 1) break;
    } else {
      cur += ch;
    }
  }
  if (cur) lines.push(cur);
  lines.forEach((ln, idx) => {
    ctx.fillText(ln, cx, y + idx * lineH);
  });
  return y + lines.length * lineH;
}

function drawPageOnCtx(ctx, pageIdx, { data, themeId, night, mask, coverImg, emblemImg }, ox = 0, oy = 0) {
  const theme = THEMES[themeId] || THEMES.xuan;
  const pal = night ? theme.night : theme.day;
  const W = 460;
  const H = 636;
  const ov = data.overview || {};
  const engines = Array.isArray(data.engines) ? data.engines : [];
  const models = data.models || {};
  const chrono = data.chronotype || {};
  const cal = data.calendar || {};
  const proj = data.projects || {};
  const back = data.backcover || {};
  const identity = data.identity || {};
  const sans = '"PingFang SC","Hiragino Sans GB","Microsoft YaHei",-apple-system,sans-serif';

  ctx.save();
  ctx.translate(ox, oy);

  // 1. Paper card base
  const cardRadius = themeId === "gouache" ? 20 : themeId === "riso" ? 6 : themeId === "atlas" ? 10 : 15;
  rrect(ctx, 0, 0, W, H, cardRadius);
  ctx.fillStyle = pal.paper;
  ctx.fill();
  ctx.save();
  ctx.clip();

  // 2. Paper texture per theme
  if (theme.gridType === "grid") {
    ctx.strokeStyle = pal.gridStroke;
    ctx.lineWidth = 1;
    for (let x = 24; x < W; x += 24) {
      ctx.beginPath(); ctx.moveTo(x + 0.5, 0); ctx.lineTo(x + 0.5, H); ctx.stroke();
    }
    for (let y = 24; y < H; y += 24) {
      ctx.beginPath(); ctx.moveTo(0, y + 0.5); ctx.lineTo(W, y + 0.5); ctx.stroke();
    }
  } else if (theme.gridType === "arcs") {
    ctx.strokeStyle = pal.gridStroke;
    ctx.lineWidth = 1;
    [130, 224, 316].forEach((r) => {
      ctx.beginPath(); ctx.arc(W / 2, H * 0.42, r, 0, Math.PI * 2); ctx.stroke();
    });
    ctx.strokeStyle = night ? "rgba(212,174,100,0.06)" : "rgba(173,141,86,0.09)";
    for (let x = 48; x < W; x += 48) {
      ctx.beginPath(); ctx.moveTo(x + 0.5, 0); ctx.lineTo(x + 0.5, H); ctx.stroke();
    }
    for (let y = 48; y < H; y += 48) {
      ctx.beginPath(); ctx.moveTo(0, y + 0.5); ctx.lineTo(W, y + 0.5); ctx.stroke();
    }
  } else if (theme.gridType === "dots") {
    ctx.fillStyle = pal.gridStroke;
    for (let x = 14; x < W; x += 15) {
      for (let y = 14; y < H; y += 15) {
        ctx.beginPath();
        ctx.arc(x, y, 1.05, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  } else if (theme.gridType === "riso") {
    ctx.strokeStyle = night ? "rgba(94,142,255,0.08)" : "rgba(29,79,212,0.07)";
    ctx.lineWidth = 1;
    for (let x = 27; x < W; x += 27) {
      ctx.beginPath(); ctx.moveTo(x + 0.5, 0); ctx.lineTo(x + 0.5, H); ctx.stroke();
    }
    for (let y = 27; y < H; y += 27) {
      ctx.beginPath(); ctx.moveTo(0, y + 0.5); ctx.lineTo(W, y + 0.5); ctx.stroke();
    }
    ctx.fillStyle = pal.gridStroke;
    for (let x = 9; x < W; x += 9) {
      for (let y = 9; y < H; y += 9) {
        ctx.fillRect(x, y, 1, 1);
      }
    }
  }

  // 3. Outer decorative frame per theme
  if (themeId === "xuan") {
    ctx.strokeStyle = pal.border;
    ctx.lineWidth = 1.2;
    rrect(ctx, 10.5, 10.5, W - 21, H - 21, 8);
    ctx.stroke();
    ctx.strokeStyle = pal.borderSoft;
    ctx.lineWidth = 0.9;
    rrect(ctx, 14.5, 14.5, W - 29, H - 29, 6);
    ctx.stroke();
  } else if (themeId === "atlas") {
    ctx.strokeStyle = pal.border;
    ctx.lineWidth = 1.6;
    rrect(ctx, 9.5, 9.5, W - 19, H - 19, 4);
    ctx.stroke();
    ctx.strokeStyle = pal.accent;
    ctx.lineWidth = 1;
    rrect(ctx, 14.5, 14.5, W - 29, H - 29, 3);
    ctx.stroke();
  } else if (themeId === "riso") {
    ctx.strokeStyle = night ? "rgba(255,105,82,0.45)" : "rgba(239,75,51,0.42)";
    ctx.lineWidth = 1.4;
    ctx.strokeRect(14.5, 14.5, W - 23, H - 23);
    ctx.strokeStyle = pal.accent;
    ctx.lineWidth = 1.5;
    ctx.strokeRect(11.5, 11.5, W - 23, H - 23);
    [[18, 18], [W - 18, 18], [18, H - 18], [W - 18, H - 18]].forEach(([cx, cy]) => {
      ctx.beginPath(); ctx.moveTo(cx - 5, cy); ctx.lineTo(cx + 5, cy); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(cx, cy - 5); ctx.lineTo(cx, cy + 5); ctx.stroke();
    });
  }

  // 4. Header Kicker & Page Badge
  ctx.fillStyle = themeId === "riso" ? pal.accent : pal.inkSoft;
  ctx.font = themeId === "riso" ? `700 11px ui-monospace,Menlo,monospace` : `600 11px ${sans}`;
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.fillText(theme.kicker(data), 24, 29);

  const badgeTxt = theme.pageBadge(pageIdx);
  if (themeId === "xuan" || themeId === "gouache") {
    ctx.save();
    ctx.fillStyle = pal.badgeBg;
    ctx.beginPath();
    ctx.moveTo(W - 56, 0);
    ctx.lineTo(W - 24, 0);
    ctx.lineTo(W - 24, 44);
    ctx.lineTo(W - 40, 36);
    ctx.lineTo(W - 56, 44);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = pal.badgeInk;
    ctx.font = `700 12px ${sans}`;
    ctx.textAlign = "center";
    ctx.fillText(badgeTxt, W - 40, 21);
    ctx.restore();
  } else {
    ctx.save();
    const bw = themeId === "atlas" ? 60 : 50;
    const bx = W - 24 - bw;
    if (themeId === "riso") {
      ctx.fillStyle = pal.ink;
      rrect(ctx, bx + 2, 20, bw, 22, 2);
      ctx.fill();
    }
    rrect(ctx, bx, 18, bw, 22, themeId === "atlas" ? 3 : 2);
    ctx.fillStyle = pal.badgeBg;
    ctx.fill();
    if (themeId === "atlas") {
      ctx.strokeStyle = "#826431";
      ctx.lineWidth = 1;
      ctx.stroke();
    }
    ctx.fillStyle = pal.badgeInk;
    ctx.font = `800 11px ${themeId === "riso" ? "ui-monospace,Menlo,monospace" : "Georgia,serif"}`;
    ctx.textAlign = "center";
    ctx.fillText(badgeTxt, bx + bw / 2, 29);
    ctx.restore();
  }

  // 5. Title + Stationery Ornament Divider
  const pageTitles = [
    theme.coverTitle(data),
    "多引擎阵营",
    "最常点名模型榜",
    "昼夜灵感作息钟",
    "活跃足迹与峰值日",
    "项目足迹与代码战绩",
    "旅途未完 · 封底寄语",
  ];
  ctx.fillStyle = pal.ink;
  ctx.font = pal.titleFont;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(pageTitles[pageIdx] || "", W / 2, 60);

  // Title ornament dashed trajectory
  ctx.save();
  ctx.strokeStyle = themeId === "riso" ? pal.accent : pal.border;
  ctx.lineWidth = 1;
  ctx.setLineDash([4, 3]);
  ctx.beginPath();
  ctx.moveTo(116, 78); ctx.lineTo(208, 78);
  ctx.moveTo(252, 78); ctx.lineTo(344, 78);
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.fillStyle = pal.accent2;
  ctx.beginPath();
  ctx.moveTo(W / 2, 73); ctx.lineTo(W / 2 + 4.5, 78); ctx.lineTo(W / 2, 83); ctx.lineTo(W / 2 - 4.5, 78); ctx.closePath();
  ctx.fill();
  ctx.restore();

  // ==================== Per-Page Drawing ====================
  if (pageIdx === 0) {
    // Hero Box (tight balanced rhythm, zero awkward blank gap, clear of footer QR!)
    const hy = 90;
    const hh = 368;
    drawCardPanel(ctx, 24, hy, W - 48, hh, themeId, pal, {
      radius: themeId === "gouache" ? 16 : themeId === "riso" ? 2 : 8,
      shadowOffset: 4,
      stroke: themeId === "riso" ? pal.accent : pal.border,
    });

    // Torn diagonal washi tapes on hero corners
    drawWashiTape(ctx, 42, hy + 4, 58, 15, -24, pal.tapeA);
    drawWashiTape(ctx, W - 42, hy + hh - 4, 58, 15, 18, pal.tapeB);

    ctx.fillStyle = pal.ink;
    ctx.font = pal.numFont;
    ctx.textAlign = "center";
    ctx.fillText(`${periodPrefix(data)} ${fmtCnTokens(ov.total_tokens)} Token`, W / 2, hy + 34);

    ctx.fillStyle = pal.inkSoft;
    ctx.font = `500 12px ${sans}`;
    ctx.fillText(
      `${fmtInt(ov.total_requests)} 次请求 · 等价 ${fmtUsd(ov.est_usd)} · ${ov.active_engines_count || 0} 大引擎协同`,
      W / 2,
      hy + 60
    );

    // Blended cover illustration (multiply in day, soft dark vignette in night, ZERO white box)
    drawBlendedIllus(ctx, coverImg, 34, hy + 74, W - 68, 280, "cover", night);

    // Dual mini-tickets (tightly spaced 16px below hero, 14px above footer QR!)
    const tickets = [
      {
        lbl: "活跃天数",
        val: `${ov.active_days || 0} 天`,
        bg: themeId === "riso" ? "#f2c332" : themeId === "gouache" && !night ? "#f8e7a6" : pal.paperAlt,
        ink: themeId === "riso" ? "#162236" : pal.ink,
        lblInk: themeId === "riso" ? "#3d3110" : pal.inkSoft,
        risoShadow: pal.accent2,
      },
      {
        lbl: "最长连肝",
        val: `${ov.longest_streak || 0} 天`,
        bg: themeId === "riso" ? "#1d4fd4" : themeId === "gouache" && !night ? "#cfe4c4" : pal.paperAlt,
        ink: themeId === "riso" ? "#ffffff" : pal.ink,
        lblInk: themeId === "riso" ? "rgba(255,255,255,0.85)" : pal.inkSoft,
        risoShadow: pal.accent3,
      },
    ];
    tickets.forEach((tk, idx) => {
      const tx = 24 + idx * 212;
      const ty = 474;
      const tw = 200;
      const th = 76;
      drawCardPanel(ctx, tx, ty, tw, th, themeId, pal, {
        bg: tk.bg,
        dashed: themeId === "atlas",
        stroke: themeId === "riso" ? pal.ink : themeId === "atlas" ? pal.border : pal.borderSoft,
        risoShadow: tk.risoShadow,
      });
      if (themeId === "atlas" || themeId === "riso") {
        // Semicircular ticket notches
        ctx.fillStyle = pal.paper;
        ctx.beginPath(); ctx.arc(tx, ty + th / 2, 5.5, 0, Math.PI * 2); ctx.fill();
        ctx.beginPath(); ctx.arc(tx + tw, ty + th / 2, 5.5, 0, Math.PI * 2); ctx.fill();
      } else {
        drawWashiTape(ctx, tx + tw / 2, ty, 42, 11, idx === 0 ? -2 : 2, idx === 0 ? pal.tapeA : pal.tapeB);
      }
      ctx.fillStyle = tk.lblInk;
      ctx.font = `600 11.5px ${sans}`;
      ctx.textAlign = "center";
      ctx.fillText(tk.lbl, tx + tw / 2, ty + 26);
      ctx.fillStyle = tk.ink;
      ctx.font = `800 22px ${sans}`;
      ctx.fillText(tk.val, tx + tw / 2, ty + 54);
    });
  } else if (pageIdx === 1) {
    const activeCnt = ov.active_engines_count || 0;
    ctx.fillStyle = pal.inkSoft;
    ctx.font = `500 11.5px ${sans}`;
    ctx.textAlign = "center";
    ctx.fillText(`${activeCnt} 大引擎协奏 · 共 ${fmtInt(ov.sessions_count)} 个会话`, W / 2, 98);

    const colors = [pal.accent, pal.accent2, pal.accent3, pal.inkSoft, "#6b7fd7", "#3f9c88"];
    const engList = engines.slice(0, 10);
    const fmtEngVal = (e) => {
      if (e.total_tokens > 0) return `${fmtShortTokens(e.total_tokens)} · ${e.share_pct}%`;
      if (e.credits > 0) return `${e.credits} Cr`;
      if (e.requests > 0) return `${fmtInt(e.requests)} 次请求`;
      return "0";
    };

    if (engList.length <= 6) {
      const n = Math.max(1, engList.length);
      const gap = n <= 4 ? 9 : 6;
      const cardH = Math.min(78, Math.floor((378 - (n - 1) * gap) / n));
      engList.forEach((e, idx) => {
        const ry = 110 + idx * (cardH + gap);
        drawCardPanel(ctx, 24, ry, W - 48, cardH, themeId, pal);

        // Stamp index
        rrect(ctx, 34, ry + 10, 20, 18, 3);
        ctx.fillStyle = idx === 0 ? pal.accent2 : pal.chipBg;
        ctx.fill();
        ctx.fillStyle = idx === 0 ? "#ffffff" : pal.accent;
        ctx.font = `800 10px ui-monospace,Menlo,monospace`;
        ctx.textAlign = "center";
        ctx.fillText(String(idx + 1).padStart(2, "0"), 44, ry + 19);

        ctx.textAlign = "left";
        ctx.fillStyle = pal.ink;
        ctx.font = `700 ${n <= 4 ? 14 : 12.8}px ${sans}`;
        ctx.fillText(e.label, 61, ry + 19);

        ctx.textAlign = "right";
        ctx.fillStyle = pal.ink;
        ctx.font = `700 ${n <= 4 ? 13 : 12}px ${sans}`;
        ctx.fillText(fmtEngVal(e), W - 36, ry + 19);

        const barY = ry + Math.round(cardH * 0.52);
        rrect(ctx, 36, barY, W - 72, 6, 3);
        ctx.fillStyle = pal.track; ctx.fill();
        const bw = Math.max(e.available ? 8 : 0, ((W - 72) * Math.min(100, Number(e.share_pct || 0))) / 100);
        if (bw > 0) {
          rrect(ctx, 36, barY, bw, 6, 3);
          ctx.fillStyle = colors[idx % colors.length]; ctx.fill();
        }
        ctx.textAlign = "left";
        ctx.fillStyle = pal.inkSoft;
        ctx.font = `500 10px ${sans}`;
        ctx.fillText(`${fmtInt(e.requests)} 次请求 · ${e.sessions || 0} 会话`, 36, ry + cardH - 11);
        ctx.textAlign = "right";
        ctx.fillText(e.est_usd > 0 ? `等价 ${fmtUsd(e.est_usd)}` : e.credits > 0 ? `${e.credits} Cr` : "按请求记录", W - 36, ry + cardH - 11);
      });
    } else {
      const rows = Math.ceil(engList.length / 2);
      const cardW = (W - 48 - 10) / 2;
      const cardH = Math.min(68, Math.floor((378 - (rows - 1) * 7) / rows));
      engList.forEach((e, idx) => {
        const col = idx % 2;
        const row = Math.floor(idx / 2);
        const rx = 24 + col * (cardW + 10);
        const ry = 110 + row * (cardH + 7);
        drawCardPanel(ctx, rx, ry, cardW, cardH, themeId, pal);

        ctx.textAlign = "left"; ctx.fillStyle = pal.ink; ctx.font = `700 12px ${sans}`;
        ctx.fillText(e.label, rx + 10, ry + 16);
        ctx.textAlign = "right"; ctx.fillStyle = pal.ink; ctx.font = `700 11px ${sans}`;
        ctx.fillText(fmtEngVal(e), rx + cardW - 10, ry + 16);

        rrect(ctx, rx + 10, ry + 29, cardW - 20, 5.5, 3);
        ctx.fillStyle = pal.track; ctx.fill();
        const bw = Math.max(e.available ? 6 : 0, ((cardW - 20) * Math.min(100, Number(e.share_pct || 0))) / 100);
        if (bw > 0) {
          rrect(ctx, rx + 10, ry + 29, bw, 5.5, 3);
          ctx.fillStyle = colors[idx % colors.length]; ctx.fill();
        }
        ctx.textAlign = "left"; ctx.fillStyle = pal.inkSoft; ctx.font = `500 9.5px ${sans}`;
        ctx.fillText(`${fmtInt(e.requests)} 次 · ${e.sessions || 0} 会话`, rx + 10, ry + cardH - 10);
      });
    }

    drawCardPanel(ctx, 24, 500, W - 48, 52, themeId, pal, { bg: pal.chipBg, dashed: themeId !== "riso", risoShadow: pal.accent3 });
    ctx.textAlign = "left";
    ctx.fillStyle = pal.ink;
    ctx.font = `700 13px ${sans}`;
    ctx.fillText(`累计工具调用 ${fmtInt(ov.tool_calls)} 次`, 38, 518);
    ctx.fillStyle = pal.inkSoft;
    ctx.font = `500 10.6px ${sans}`;
    ctx.fillText(getEngineCalloutSubtitle(data, activeCnt), 38, 537);
  } else if (pageIdx === 2) {
    const topM = Array.isArray(models.top_models) ? models.top_models : [];
    ctx.fillStyle = pal.inkSoft;
    ctx.font = `500 11.5px ${sans}`;
    ctx.textAlign = "center";
    ctx.fillText(`共调用 ${models.total_models_count || topM.length} 款模型 · Top 5 排行`, W / 2, 96);

    topM.slice(0, 5).forEach((m, idx) => {
      const ry = 110 + idx * 72;
      drawCardPanel(ctx, 24, ry, W - 48, 62, themeId, pal);

      rrect(ctx, 36, ry + 12, 22, 19, 4);
      ctx.fillStyle = idx === 0 ? pal.accent2 : pal.chipBg;
      ctx.fill();
      ctx.fillStyle = idx === 0 ? "#ffffff" : pal.accent;
      ctx.font = `800 10.5px ui-monospace,Menlo,monospace`;
      ctx.textAlign = "center";
      ctx.fillText(String(idx + 1).padStart(2, "0"), 47, ry + 21.5);

      ctx.textAlign = "left";
      ctx.fillStyle = pal.ink;
      ctx.font = `700 13px ${sans}`;
      ctx.fillText(String(m.label || m.model || "").slice(0, 22), 65, ry + 21.5);

      ctx.textAlign = "right";
      ctx.fillStyle = pal.ink;
      ctx.font = `700 12.2px ${sans}`;
      ctx.fillText(`${fmtShortTokens(m.total_tokens)} · ${m.share_pct}%`, W - 36, ry + 21.5);

      rrect(ctx, 36, ry + 42, W - 72, 6.5, 3.2);
      ctx.fillStyle = pal.track; ctx.fill();
      const bw = Math.max(8, ((W - 72) * Math.min(100, Number(m.share_pct || 0))) / 100);
      rrect(ctx, 36, ry + 42, bw, 6.5, 3.2);
      ctx.fillStyle = idx === 0 ? pal.accent2 : pal.accent; ctx.fill();
    });

    drawCardPanel(ctx, 24, 484, W - 48, 66, themeId, pal, { bg: pal.chipBg, dashed: themeId !== "riso", risoShadow: pal.accent3 });
    ctx.textAlign = "left";
    ctx.fillStyle = pal.ink;
    ctx.font = `700 13.5px ${sans}`;
    ctx.fillText(`缓存命中率 ${models.cache_hit_pct || 0}%`, 40, 507);
    ctx.fillStyle = pal.inkSoft;
    ctx.font = `500 11px ${sans}`;
    ctx.fillText(`命中缓存 ${fmtCnTokens(models.cache_read_tokens)} Token`, 40, 530);
    ctx.textAlign = "right";
    ctx.fillStyle = pal.accent2;
    ctx.font = `800 18px ${sans}`;
    ctx.fillText(`省 ${fmtUsd(models.saved_usd)}`, W - 40, 517);
  } else if (pageIdx === 3) {
    // 24h Polar Clock (refined ticks + quadrant wash + double-ring hub)
    const hourly = Array.isArray(chrono.hourly) ? chrono.hourly : [];
    const maxReq = Math.max(1, ...hourly.map((h) => Number(h.requests || 0)));
    const peakH = Number(chrono.peak_hour ?? 15);
    const cx = W / 2;
    const cy = 196;
    const rIn = 29;
    const rMax = 81;
    const rRing = 86;

    // 4 quadrant subtle wash
    const qColors = [pal.accent3, pal.accent, pal.accent2, pal.accent];
    for (let q = 0; q < 4; q++) {
      ctx.save();
      ctx.globalAlpha = 0.065;
      ctx.fillStyle = qColors[q];
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.arc(cx, cy, rRing, ((q * 90 - 90) * Math.PI) / 180, (((q + 1) * 90 - 90) * Math.PI) / 180);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    }

    ctx.strokeStyle = pal.border;
    ctx.lineWidth = 1;
    ctx.beginPath(); ctx.arc(cx, cy, rRing, 0, Math.PI * 2); ctx.stroke();
    ctx.strokeStyle = pal.borderSoft;
    ctx.setLineDash([2, 3]);
    ctx.beginPath(); ctx.arc(cx, cy, 60, 0, Math.PI * 2); ctx.stroke();
    ctx.setLineDash([]);

    for (let h = 0; h < 24; h++) {
      const ang = ((h * 15 - 90) * Math.PI) / 180;
      const isMajor = h % 6 === 0;
      const rOut = isMajor ? rRing + 6 : rRing + 3;
      ctx.strokeStyle = isMajor ? pal.inkSoft : pal.border;
      ctx.lineWidth = isMajor ? 1.4 : 0.9;
      ctx.beginPath();
      ctx.moveTo(cx + rRing * Math.cos(ang), cy + rRing * Math.sin(ang));
      ctx.lineTo(cx + rOut * Math.cos(ang), cy + rOut * Math.sin(ang));
      ctx.stroke();

      const req = Number((hourly[h] || {}).requests || 0);
      const ratio = req / maxReq;
      const rBar = rIn + Math.max(4, Math.sqrt(ratio) * (rMax - rIn));
      const a1 = ((h * 15 - 90 - 5.4) * Math.PI) / 180;
      const a2 = ((h * 15 - 90 + 5.4) * Math.PI) / 180;
      ctx.beginPath();
      ctx.arc(cx, cy, rBar, a1, a2, false);
      ctx.arc(cx, cy, rIn, a2, a1, true);
      ctx.closePath();
      ctx.fillStyle = h === peakH && req > 0 ? pal.accent2 : ratio > 0.52 ? pal.accent : ratio > 0 ? pal.accent3 : pal.track;
      ctx.fill();
    }

    ctx.beginPath(); ctx.arc(cx, cy, 26, 0, Math.PI * 2);
    ctx.fillStyle = pal.paperAlt; ctx.fill();
    ctx.strokeStyle = pal.border; ctx.lineWidth = 1.2; ctx.stroke();
    ctx.fillStyle = pal.inkSoft; ctx.font = `700 9px ${sans}`; ctx.textAlign = "center";
    ctx.fillText("峰值时段", cx, cy - 6);
    ctx.fillStyle = pal.ink; ctx.font = `800 13.5px ${sans}`;
    ctx.fillText(`${String(peakH).padStart(2, "0")}:00`, cx, cy + 10);

    ctx.fillStyle = pal.inkSoft; ctx.font = `700 10px ${sans}`;
    ctx.fillText("00 · 深夜", cx, cy - 97);
    ctx.fillText("06", cx + 101, cy + 1);
    ctx.fillText("12 · 正午", cx, cy + 100);
    ctx.fillText("18", cx - 101, cy + 1);

    const quads = Array.isArray(chrono.quadrants) ? chrono.quadrants : [];
    quads.slice(0, 4).forEach((q, idx) => {
      const qx = 24 + idx * 105;
      drawCardPanel(ctx, qx, 314, 97, 58, themeId, pal, { risoShadow: pal.accent3, shadowOffset: 2.5 });
      ctx.textAlign = "center";
      ctx.fillStyle = pal.ink; ctx.font = `700 11.5px ${sans}`;
      ctx.fillText(q.label, qx + 48.5, 330);
      ctx.fillStyle = pal.inkSoft; ctx.font = `500 9.5px ${sans}`;
      ctx.fillText(q.hours, qx + 48.5, 344);
      ctx.fillStyle = pal.accent; ctx.font = `800 12.5px ${sans}`;
      ctx.fillText(`${q.share_pct}%`, qx + 48.5, 361);
    });

    [
      { lbl: "峰值活跃时段", val: chrono.peak_hour_label || "--" },
      { lbl: "最晚协作纪录", val: chrono.latest_record?.time || "--:--" },
    ].forEach((b, idx) => {
      const bx = 24 + idx * 212;
      drawCardPanel(ctx, bx, 384, 200, 62, themeId, pal, { dashed: themeId === "atlas" });
      ctx.textAlign = "center";
      ctx.fillStyle = pal.inkSoft; ctx.font = `600 11px ${sans}`;
      ctx.fillText(b.lbl, bx + 100, 404);
      ctx.fillStyle = pal.ink; ctx.font = `800 17px ${sans}`;
      ctx.fillText(b.val, bx + 100, 428);
    });

    // Vintage stamp persona badge card
    drawCardPanel(ctx, 24, 460, W - 48, 82, themeId, pal, { dashed: themeId !== "riso" });
    ctx.save();
    ctx.translate(92, 501);
    ctx.rotate(-0.035);
    rrect(ctx, -56, -16, 112, 32, 4);
    ctx.fillStyle = pal.stampBg; ctx.fill();
    ctx.strokeStyle = pal.accent2; ctx.lineWidth = 1.5; ctx.stroke();
    rrect(ctx, -53.5, -13.5, 107, 27, 2.5);
    ctx.setLineDash([2.5, 2]); ctx.lineWidth = 0.8; ctx.stroke(); ctx.setLineDash([]);
    ctx.fillStyle = pal.accent2; ctx.font = `800 12.5px ${sans}`; ctx.textAlign = "center";
    ctx.fillText(chrono.persona_title || "造物旅人", 0, 1);
    ctx.restore();
    ctx.fillStyle = pal.inkSoft; ctx.font = `500 11.5px ${sans}`; ctx.textAlign = "left";
    drawWrappedText(ctx, chrono.persona_desc || "", 160, 492, W - 196, 18, 2);
  } else if (pageIdx === 4) {
    // Tear-off Calendar Sticker Card (keeps 16px clear margin above footer QR)
    const calInfo = buildCompactCalendarCells(data);
    drawCardPanel(ctx, 24, 92, W - 48, 166, themeId, pal, { risoShadow: pal.accent3 });
    drawWashiTape(ctx, 44, 92, 46, 12, -20, pal.tapeA);
    drawWashiTape(ctx, W - 44, 92, 46, 12, 18, pal.tapeB);

    ctx.textAlign = "left"; ctx.fillStyle = pal.inkSoft; ctx.font = `600 10.5px ${sans}`;
    ctx.fillText(`${data.start_date || ""} ~ ${data.end_date || ""}`, 38, 112);

    if (calInfo.mode === "year") {
      const cols = Math.max(1, calInfo.cols);
      const availW = W - 76;
      const step = availW / cols;
      const cs = Math.max(4, step - 1.3);
      const sx = 38;
      const sy = 146;
      calInfo.monthLabels.forEach((m) => {
        ctx.fillStyle = pal.inkSoft; ctx.font = `600 9px ${sans}`; ctx.textAlign = "left";
        ctx.fillText(m.label, sx + m.col * step, 134);
      });
      calInfo.cells.forEach((c) => {
        if (!c.inRange) return;
        ctx.fillStyle = pal.heat[Math.max(0, Math.min(4, c.level))];
        rrect(ctx, sx + c.col * step, sy + c.row * (cs + 2.4), cs, cs + 1.1, 1.6);
        ctx.fill();
      });
    } else {
      const cw = 48; const ch = 19; const gap = 6; const sx = 38; const sy = 136;
      ["一", "二", "三", "四", "五", "六", "日"].forEach((w, i) => {
        ctx.fillStyle = pal.inkSoft; ctx.font = `600 10px ${sans}`; ctx.textAlign = "center";
        ctx.fillText(w, sx + i * (cw + gap) + cw / 2, 126);
      });
      calInfo.cells.forEach((c) => {
        if (c.empty) return;
        const x = sx + c.col * (cw + gap);
        const y = sy + c.row * (ch + 4.5);
        rrect(ctx, x, y, cw, ch, 4);
        ctx.fillStyle = pal.heat[Math.max(0, Math.min(4, c.level))]; ctx.fill();
        ctx.fillStyle = c.level >= 3 ? "#ffffff" : pal.ink;
        ctx.font = `700 10px ${sans}`; ctx.textAlign = "center";
        ctx.fillText(String(c.dayNum), x + cw / 2, y + 9.5);
      });
    }

    // Peak day ticket
    const pk = cal.peak_day || {};
    drawCardPanel(ctx, 24, 270, W - 48, 76, themeId, pal, { bg: pal.chipBg, dashed: themeId !== "riso", risoShadow: pal.accent2 });
    ctx.textAlign = "left";
    ctx.fillStyle = pal.inkSoft; ctx.font = `600 11px ${sans}`;
    ctx.fillText("单日最高算力峰值日", 40, 291);
    ctx.fillStyle = pal.ink; ctx.font = `800 17.5px ${sans}`;
    ctx.fillText(pk.date ? `${pk.date} (${pk.weekday || ""})` : "暂无记录", 40, 320);
    ctx.textAlign = "right";
    ctx.fillStyle = pal.accent2; ctx.font = `800 17px ${sans}`;
    ctx.fillText(pk.tokens ? `${fmtCnTokens(pk.tokens)} Token` : "—", W - 40, 304);
    ctx.fillStyle = pal.inkSoft; ctx.font = `500 11px ${sans}`;
    ctx.fillText(pk.requests ? `${fmtInt(pk.requests)} 次请求` : "", W - 40, 327);

    // Proportional Weekday Bar Chart (ends at y=548, leaving 16.5px clear space above QR!)
    const wds = Array.isArray(cal.weekdays) ? cal.weekdays : [];
    const useTok = wds.some((w) => Number(w.tokens || 0) > 0);
    const vals = wds.map((w) => Number(useTok ? w.tokens || 0 : w.requests || 0));
    const maxWd = Math.max(1, ...vals);
    const busiest = cal.busiest_weekday?.label || "周五";
    drawCardPanel(ctx, 24, 360, W - 48, 188, themeId, pal);
    ctx.textAlign = "left"; ctx.fillStyle = pal.ink; ctx.font = `700 12.5px ${sans}`;
    ctx.fillText(`星期活跃节奏 · 最忙 ${busiest}`, 40, 382);

    const trackTop = 424;
    const trackH = 78;
    // 50% dashed reference line
    ctx.strokeStyle = pal.borderSoft;
    ctx.setLineDash([3, 3]);
    ctx.beginPath(); ctx.moveTo(42, trackTop + trackH * 0.5); ctx.lineTo(W - 42, trackTop + trackH * 0.5); ctx.stroke();
    ctx.setLineDash([]);

    wds.forEach((w, idx) => {
      const cx = 64 + idx * 55;
      const val = vals[idx] || 0;
      const isPeak = w.label === busiest;
      const ratio = val <= 0 ? 0.14 : Math.max(0.14, val / maxWd);
      const bh = Math.round(ratio * trackH);

      // Track slot
      rrect(ctx, cx - 12, trackTop, 24, trackH, 4);
      ctx.fillStyle = pal.track; ctx.fill();

      // Bar
      rrect(ctx, cx - 10, trackTop + trackH - bh, 20, bh, 3.5);
      ctx.fillStyle = isPeak ? pal.accent2 : pal.accent;
      ctx.fill();

      // Top value + star for peak
      ctx.fillStyle = isPeak ? pal.accent2 : pal.inkSoft;
      ctx.font = `${isPeak ? 800 : 700} 9.5px ${sans}`;
      ctx.textAlign = "center";
      const valStr = fmtCompactStat(val, useTok);
      ctx.fillText(isPeak ? `★${valStr}` : valStr, cx, trackTop - 10);

      // Weekday label
      ctx.fillStyle = isPeak ? pal.accent2 : pal.inkSoft;
      ctx.font = `${isPeak ? 800 : 600} 10.5px ${sans}`;
      ctx.fillText(w.label, cx, trackTop + trackH + 17);
    });
  } else if (pageIdx === 5) {
    ctx.fillStyle = pal.inkSoft;
    ctx.font = `500 11.5px ${sans}`;
    ctx.textAlign = "center";
    ctx.fillText(mask ? "已开启脱敏 · 项目与身份信息已匿名处理" : "常驻项目协作足迹 Top 4", W / 2, 96);

    const list = Array.isArray(proj.top_projects) ? proj.top_projects : [];
    if (list.length === 0) {
      drawCardPanel(ctx, 24, 130, W - 48, 120, themeId, pal);
      ctx.fillStyle = pal.inkSoft; ctx.font = `500 13px ${sans}`; ctx.textAlign = "center";
      ctx.fillText("本周期暂无项目会话足迹记录", W / 2, 190);
    } else {
      list.slice(0, 4).forEach((p, idx) => {
        const ry = 110 + idx * 84;
        drawCardPanel(ctx, 24, ry, W - 48, 72, themeId, pal);

        rrect(ctx, 36, ry + 12, 20, 18, 3);
        ctx.fillStyle = idx === 0 ? pal.accent2 : pal.chipBg; ctx.fill();
        ctx.fillStyle = idx === 0 ? "#ffffff" : pal.accent;
        ctx.font = `800 10px ui-monospace,Menlo,monospace`; ctx.textAlign = "center";
        ctx.fillText(String(idx + 1).padStart(2, "0"), 46, ry + 21);

        const pname = mask ? p.masked_name : p.name;
        ctx.textAlign = "left";
        ctx.fillStyle = pal.ink; ctx.font = `700 13.6px ${sans}`;
        ctx.fillText(String(pname || "").slice(0, 24), 63, ry + 21);
        ctx.textAlign = "right";
        ctx.fillStyle = pal.accent; ctx.font = `700 12.2px ${sans}`;
        ctx.fillText(`${p.sessions} 会话 · ${p.commits} 提交`, W - 36, ry + 21);

        rrect(ctx, 36, ry + 39, W - 72, 6.5, 3.2);
        ctx.fillStyle = pal.track; ctx.fill();
        const bw = Math.max(10, ((W - 72) * Math.min(100, Number(p.share_pct || 0))) / 100);
        rrect(ctx, 36, ry + 39, bw, 6.5, 3.2);
        ctx.fillStyle = idx === 0 ? pal.accent2 : pal.accent; ctx.fill();

        ctx.textAlign = "left"; ctx.fillStyle = pal.inkSoft; ctx.font = `500 10.2px ${sans}`;
        const engs = (p.engines || []).length ? p.engines.join(" / ") : "本地工作区";
        ctx.fillText(`引擎：${engs}`, 36, ry + 58);
      });
    }

    [
      { lbl: "累计协作会话", val: `${fmtInt(proj.total_sessions || 0)} 个` },
      { lbl: "本地 Git 提交", val: `${fmtInt(proj.total_git_commits || 0)} 次` },
    ].forEach((b, idx) => {
      const bx = 24 + idx * 212;
      drawCardPanel(ctx, bx, 472, 200, 76, themeId, pal, { dashed: themeId === "atlas", risoShadow: idx === 0 ? pal.accent2 : pal.accent3 });
      ctx.textAlign = "center";
      ctx.fillStyle = pal.inkSoft; ctx.font = `600 11.5px ${sans}`;
      ctx.fillText(b.lbl, bx + 100, 497);
      ctx.fillStyle = pal.ink; ctx.font = `800 20px ${sans}`;
      ctx.fillText(b.val, bx + 100, 526);
    });
  } else if (pageIdx === 6) {
    // Back cover emblem (paper-blended, zero white rectangle!)
    const ew = 194;
    const eh = 142;
    drawBlendedIllus(ctx, emblemImg, (W - ew) / 2, 88, ew, eh, "contain", night);

    // Lined stationery letter message card + washi tape (respects mask -> assistant name displayed as "助理")
    const backMsg = getDisplayBackMessage(data, mask);
    drawCardPanel(ctx, 24, 242, W - 48, 102, themeId, pal, { risoShadow: pal.accent3 });
    ctx.strokeStyle = pal.borderSoft;
    ctx.lineWidth = 0.8;
    for (let ly = 270; ly <= 330; ly += 22) {
      ctx.beginPath(); ctx.moveTo(38, ly); ctx.lineTo(W - 38, ly); ctx.stroke();
    }
    drawWashiTape(ctx, W - 46, 244, 48, 13, 18, pal.tapeA);
    ctx.fillStyle = pal.accent2;
    ctx.font = `700 28px Georgia,serif`;
    ctx.textAlign = "left";
    ctx.fillText("“", 34, 258);

    ctx.fillStyle = pal.ink;
    ctx.font = `500 12.6px ${sans}`;
    ctx.textAlign = "center";
    drawWrappedText(ctx, backMsg, W / 2, 266, W - 82, 22, 4);

    // 3 Postage-stamp Achievement Cards
    const achs = Array.isArray(back.achievements) ? back.achievements : [];
    achs.slice(0, 3).forEach((a, idx) => {
      const ax = 24 + idx * 141;
      const ay = 360;
      ctx.save();
      ctx.translate(ax + 65, ay + 51);
      ctx.rotate((idx === 0 ? -1.2 : idx === 1 ? 0.8 : -0.9) * Math.PI / 180);
      drawCardPanel(ctx, -65, -51, 130, 102, themeId, pal, { dashed: themeId !== "riso" });

      ctx.beginPath(); ctx.arc(0, -19, 15, 0, Math.PI * 2);
      ctx.fillStyle = pal.chipBg; ctx.fill();
      ctx.strokeStyle = pal.accent; ctx.lineWidth = 1.4; ctx.stroke();
      ctx.fillStyle = pal.accent2;
      ctx.beginPath();
      ctx.moveTo(0, -27); ctx.lineTo(3, -21); ctx.lineTo(9, -19);
      ctx.lineTo(3, -17); ctx.lineTo(0, -11); ctx.lineTo(-3, -17);
      ctx.lineTo(-9, -19); ctx.lineTo(-3, -21); ctx.closePath();
      ctx.fill();

      ctx.textAlign = "center";
      ctx.fillStyle = pal.ink; ctx.font = `800 12.5px ${sans}`;
      ctx.fillText(a.title || "", 0, 12);
      ctx.fillStyle = pal.inkSoft; ctx.font = `500 9.6px ${sans}`;
      ctx.fillText(String(a.subtitle || "").slice(0, 16), 0, 31);
      ctx.restore();
    });

    const nodeDisp = getDisplayNodeName(data, mask);
    ctx.textAlign = "center";
    ctx.fillStyle = pal.inkSoft; ctx.font = `500 11px ${sans}`;
    ctx.fillText(`Swarmunity · ${nodeDisp} · ${data.generated_at || ""}`, W / 2, 504);
  }

  // Footer Bar on every page: Hollow Double-Line Privacy Stamp (left) + Offline smucloud.com QR Code (right)
  drawPageFooterOnCtx(ctx, W, H, themeId, pal, sans);

  ctx.restore(); // end clip
  ctx.restore(); // end translate
}

async function renderPageCanvas(pageIdx, state) {
  const theme = THEMES[state.themeId] || THEMES.xuan;
  const [coverImg, emblemImg] = await Promise.all([
    pageIdx === 0 ? loadImg(relAssetUrl(theme.coverAsset)) : Promise.resolve(null),
    pageIdx === 6 ? loadImg(relAssetUrl(theme.emblemAsset)) : Promise.resolve(null),
  ]);
  const scale = 2;
  const canvas = document.createElement("canvas");
  canvas.width = 460 * scale;
  canvas.height = 636 * scale;
  const ctx = canvas.getContext("2d");
  ctx.scale(scale, scale);
  drawPageOnCtx(ctx, pageIdx, { ...state, coverImg, emblemImg }, 0, 0);
  return canvas;
}

async function renderAllPagesLongCanvas(state) {
  const theme = THEMES[state.themeId] || THEMES.xuan;
  const [coverImg, emblemImg] = await Promise.all([
    loadImg(relAssetUrl(theme.coverAsset)),
    loadImg(relAssetUrl(theme.emblemAsset)),
  ]);
  const scale = 2;
  const pad = 22;
  const gap = 22;
  const W = 460 + pad * 2;
  const H = pad * 2 + TOTAL_PAGES * 636 + (TOTAL_PAGES - 1) * gap;
  const canvas = document.createElement("canvas");
  canvas.width = W * scale;
  canvas.height = H * scale;
  const ctx = canvas.getContext("2d");
  ctx.scale(scale, scale);
  ctx.fillStyle = state.night ? "#0b0f17" : "#dcd8ce";
  ctx.fillRect(0, 0, W, H);
  for (let i = 0; i < TOTAL_PAGES; i++) {
    drawPageOnCtx(ctx, i, { ...state, coverImg, emblemImg }, pad, pad + i * (636 + gap));
  }
  return canvas;
}

function triggerBlobDownload(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  window.setTimeout(() => URL.revokeObjectURL(url), 4000);
}

async function exportOfflineHtmlBook(state) {
  const theme = THEMES[state.themeId] || THEMES.xuan;
  const [coverImg, emblemImg] = await Promise.all([
    loadImg(relAssetUrl(theme.coverAsset)),
    loadImg(relAssetUrl(theme.emblemAsset)),
  ]);

  const pageDataUrls = [];
  const scale = 2;
  const tmpCanvas = document.createElement("canvas");
  tmpCanvas.width = 460 * scale;
  tmpCanvas.height = 636 * scale;
  const ctx = tmpCanvas.getContext("2d");
  for (let i = 0; i < TOTAL_PAGES; i++) {
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    ctx.clearRect(0, 0, 460, 636);
    drawPageOnCtx(ctx, i, { ...state, coverImg, emblemImg }, 0, 0);
    pageDataUrls.push(tmpCanvas.toDataURL("image/png"));
  }
  tmpCanvas.width = 0;
  tmpCanvas.height = 0;

  const title = `${theme.coverTitle(state.data)} · Swarmunity 漫游手帐`;
  const bg = state.night ? "#0d111a" : "#e5e0d5";
  const fg = state.night ? "#eef2f8" : "#1f2622";
  const htmlStr = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>${escHtml(title)}</title>
<style>
  *{box-sizing:border-box;margin:0;padding:0}
  body{min-height:100dvh;display:flex;flex-direction:column;align-items:center;justify-content:center;background:${bg};color:${fg};font-family:-apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei",sans-serif;padding:16px;gap:14px}
  h1{font-size:15px;font-weight:700;opacity:.85;letter-spacing:.04em}
  .stage{display:flex;align-items:center;gap:14px;max-width:100%}
  .card{width:min(460px,92vw);border-radius:16px;overflow:hidden;box-shadow:0 22px 54px rgba(0,0,0,.38);line-height:0}
  .card img{width:100%;height:auto;display:block}
  .nav{width:38px;height:38px;border-radius:50%;border:1px solid rgba(128,128,128,.35);background:rgba(20,24,34,.75);color:#fff;font-size:18px;cursor:pointer}
  .nav:disabled{opacity:.3;cursor:not-allowed}
  .dots{display:flex;align-items:center;gap:7px}
  .dot{width:8px;height:8px;border-radius:999px;border:none;background:rgba(128,128,128,.45);cursor:pointer;transition:all .18s}
  .dot.on{width:22px;background:${state.night ? "#f5f1e6" : "#1f2622"}}
  .hint{font-size:12px;opacity:.65}
  @media(max-width:600px){.nav{display:none}}
</style>
</head>
<body>
<h1>${escHtml(title)}</h1>
<div class="stage" id="stage">
  <button class="nav" id="prev" aria-label="上一页">‹</button>
  <div class="card"><img id="img" alt="手帐页面" /></div>
  <button class="nav" id="next" aria-label="下一页">›</button>
</div>
<div class="dots" id="dots"></div>
<div class="hint" id="hint">1 / 7 · 支持键盘 ←/→ 或左右滑动翻页 · 本地离线纪念册</div>
<script>
const PAGES=${JSON.stringify(pageDataUrls)};
let idx=0,tx=0;
const img=document.getElementById("img"),prev=document.getElementById("prev"),next=document.getElementById("next"),dots=document.getElementById("dots"),hint=document.getElementById("hint");
function go(n){idx=Math.max(0,Math.min(PAGES.length-1,n));img.src=PAGES[idx];prev.disabled=idx===0;next.disabled=idx===PAGES.length-1;dots.innerHTML="";PAGES.forEach((_,i)=>{const b=document.createElement("button");b.className="dot"+(i===idx?" on":"");b.onclick=()=>go(i);dots.appendChild(b);});hint.textContent=(idx+1)+" / "+PAGES.length+" · 支持键盘 ←/→ 或左右滑动翻页 · 本地离线纪念册";}
prev.onclick=()=>go(idx-1);next.onclick=()=>go(idx+1);
window.addEventListener("keydown",e=>{if(e.key==="ArrowLeft")go(idx-1);if(e.key==="ArrowRight")go(idx+1);});
const st=document.getElementById("stage");
st.addEventListener("touchstart",e=>{tx=e.changedTouches[0].clientX;},{passive:true});
st.addEventListener("touchend",e=>{const dx=e.changedTouches[0].clientX-tx;if(dx<-40)go(idx+1);if(dx>40)go(idx-1);},{passive:true});
go(0);
</script>
</body>
</html>`;
  const blob = new Blob([htmlStr], { type: "text/html;charset=utf-8" });
  triggerBlobDownload(blob, `coding-journal-${state.themeId}-${state.night ? "night" : "day"}.html`);
}

// ==================== Plugin Exports ====================
export function toolbarItems({ sdk }) {
  return [
    {
      id: "coding-journal-btn",
      icon: renderBookIcon(sdk.html, 15),
      label: "手帐",
      title: "打开 AI 编程漫游手帐（4 套画风 · 7 页纪念卡片）",
      onClick: () => _openJournalModal?.(),
    },
  ];
}

export function SettingsPanel({ sdk }) {
  const { html } = sdk;
  return html`
    <div style=${{ display: "flex", flexDirection: "column", gap: "8px" }}>
      <div className="muted-sm">
        本地零上传 AI 编程漫游手帐，全引擎聚合 agy / Codex / Claude Code / OpenCode / Kiro / Pi / Gemini CLI / Cursor / Copilot 用量、作息分布与项目足迹，内置已删会话本地增量账本、实时脱敏、全页离线二维码与 4 套手帐画风 × 昼夜双主题高清导出。
      </div>
      <div>
        <button type="button" className="btn btn-xs btn-primary" onClick=${() => _openJournalModal?.()}>
          ${renderBookIcon(html, 13)} 打开编程手帐
        </button>
      </div>
    </div>
  `;
}

export function Overlay({ sdk, toast }) {
  const { html, useState, useEffect, useCallback, useRef } = sdk;
  const [open, setOpen] = useState(false);
  const [rangeKey, setRangeKey] = useState("year");
  const [rangeMenuOpen, setRangeMenuOpen] = useState(false);
  const [themeId, setThemeId] = useState(() => {
    try {
      const saved = localStorage.getItem("cj_style");
      return saved && THEMES[saved] ? saved : "xuan";
    } catch (_) {
      return "xuan";
    }
  });
  const [night, setNight] = useState(() => {
    try {
      return localStorage.getItem("cj_mode") === "night";
    } catch (_) {
      return false;
    }
  });
  const [mask, setMask] = useState(() => {
    try {
      return localStorage.getItem("cj_mask") === "1";
    } catch (_) {
      return false;
    }
  });
  const [pageIdx, setPageIdx] = useState(0);
  const [data, setData] = useState(null);
  const [status, setStatus] = useState("idle");
  const [progress, setProgress] = useState({ done: 0, total: 9, stage: "" });
  const [errMsg, setErrMsg] = useState("");
  const [exportMenuOpen, setExportMenuOpen] = useState(false);
  const [exporting, setExporting] = useState(false);

  const pollTimerRef = useRef(null);
  const reqSeqRef = useRef(0);
  const touchStartXRef = useRef(0);

  const clearPoll = useCallback(() => {
    if (pollTimerRef.current) {
      window.clearTimeout(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    _openJournalModal = () => {
      setOpen(true);
    };
    return () => {
      _openJournalModal = null;
      clearPoll();
    };
  }, [clearPoll]);

  const loadSummary = useCallback(
    async (rk, force = false) => {
      clearPoll();
      const seq = ++reqSeqRef.current;
      const curYear = new Date().getFullYear();
      try {
        const res = await fetchPluginJson(
          `summary?range=${encodeURIComponent(rk)}&year=${curYear}&force=${force ? "true" : "false"}`
        );
        if (seq !== reqSeqRef.current) return;
        setErrMsg("");
        if (res.data) setData(res.data);
        if (res.progress) setProgress(res.progress);
        setStatus(res.status || "ready");
        if (res.status === "building") {
          pollTimerRef.current = window.setTimeout(() => {
            loadSummary(rk, false);
          }, 550);
        }
      } catch (err) {
        if (seq !== reqSeqRef.current) return;
        setStatus("error");
        setErrMsg(err?.message || "读取手帐数据失败");
      }
    },
    [clearPoll]
  );

  // Fetch only while modal is open; release memory immediately on close
  useEffect(() => {
    try {
      document.documentElement.classList.toggle("cj-modal-open", open);
    } catch (_) {}
    if (!open) {
      clearPoll();
      reqSeqRef.current += 1;
      setData(null);
      setStatus("idle");
      setExportMenuOpen(false);
      setRangeMenuOpen(false);
      return;
    }
    loadSummary(rangeKey, false);
    return () => {
      clearPoll();
      try { document.documentElement.classList.remove("cj-modal-open"); } catch (_) {}
    };
  }, [open, rangeKey, loadSummary, clearPoll]);

  // Keyboard navigation while open
  useEffect(() => {
    if (!open) return;
    const onKey = (e) => {
      if (e.key === "Escape") {
        if (exportMenuOpen) setExportMenuOpen(false);
        else if (rangeMenuOpen) setRangeMenuOpen(false);
        else setOpen(false);
      } else if (e.key === "ArrowLeft") {
        setPageIdx((p) => Math.max(0, p - 1));
      } else if (e.key === "ArrowRight") {
        setPageIdx((p) => Math.min(TOTAL_PAGES - 1, p + 1));
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, exportMenuOpen, rangeMenuOpen]);

  const selectTheme = (id) => {
    if (!THEMES[id]) return;
    setThemeId(id);
    try { localStorage.setItem("cj_style", id); } catch (_) {}
  };

  const toggleNight = () => {
    setNight((prev) => {
      const next = !prev;
      try { localStorage.setItem("cj_mode", next ? "night" : "day"); } catch (_) {}
      return next;
    });
  };

  const toggleMask = () => {
    setMask((prev) => {
      const next = !prev;
      try { localStorage.setItem("cj_mask", next ? "1" : "0"); } catch (_) {}
      return next;
    });
  };

  const handleManualRefresh = async () => {
    if (status === "building") return;
    const curYear = new Date().getFullYear();
    setStatus("building");
    setProgress({ done: 0, total: 9, stage: "正在重新扫描全部本地引擎" });
    try {
      await fetchPluginJson("refresh", {
        method: "POST",
        body: JSON.stringify({ range: rangeKey, year: curYear }),
      });
      loadSummary(rangeKey, false);
    } catch (err) {
      toast?.(err?.message || "触发刷新失败", "warn");
    }
  };

  const handleSaveCurrentPng = async () => {
    if (!data || exporting) return;
    setExporting(true);
    try {
      const canvas = await renderPageCanvas(pageIdx, { data, themeId, night, mask });
      const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
      canvas.width = 0;
      canvas.height = 0;
      if (blob) {
        triggerBlobDownload(blob, `coding-journal-${themeId}-${night ? "night" : "day"}-p${pageIdx + 1}.png`);
        toast?.(`已保存第 ${pageIdx + 1} 页高清 PNG`);
      }
    } catch (err) {
      toast?.(err?.message || "导出 PNG 失败", "warn");
    } finally {
      setExporting(false);
    }
  };

  const handleCopyCurrentPng = async () => {
    if (!data || exporting) return;
    setExporting(true);
    try {
      const canvas = await renderPageCanvas(pageIdx, { data, themeId, night, mask });
      const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
      canvas.width = 0;
      canvas.height = 0;
      if (!blob) throw new Error("生成图片失败");
      if (navigator.clipboard && typeof window.ClipboardItem === "function") {
        await navigator.clipboard.write([new window.ClipboardItem({ "image/png": blob })]);
        toast?.(`已复制第 ${pageIdx + 1} 页高清 PNG 到剪贴板`);
      } else {
        triggerBlobDownload(blob, `coding-journal-${themeId}-p${pageIdx + 1}.png`);
        toast?.("当前环境不支持图片剪贴板，已自动下载 PNG");
      }
    } catch (_) {
      toast?.("剪贴板写入受限，请直接点击「保存当前页」", "warn");
    } finally {
      setExporting(false);
    }
  };

  const handleExportLongPng = async () => {
    if (!data || exporting) return;
    setExportMenuOpen(false);
    setExporting(true);
    try {
      const canvas = await renderAllPagesLongCanvas({ data, themeId, night, mask });
      const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
      canvas.width = 0;
      canvas.height = 0;
      if (blob) {
        triggerBlobDownload(blob, `coding-journal-${themeId}-${night ? "night" : "day"}-7pages.png`);
        toast?.("已导出 7 页竖版高清长图 PNG");
      }
    } catch (err) {
      toast?.(err?.message || "导出长图失败", "warn");
    } finally {
      setExporting(false);
    }
  };

  const handleExportHtml = async () => {
    if (!data || exporting) return;
    setExportMenuOpen(false);
    setExporting(true);
    try {
      await exportOfflineHtmlBook({ data, themeId, night, mask });
      toast?.("已导出离线可翻页 HTML 纪念册");
    } catch (err) {
      toast?.(err?.message || "导出 HTML 失败", "warn");
    } finally {
      setExporting(false);
    }
  };

  if (!open) return null;

  const theme = THEMES[themeId] || THEMES.xuan;
  const curYear = new Date().getFullYear();
  const rangeOptions = [
    ["year", `${curYear} 年度`],
    ["month", "本月"],
    ["30d", "近 30 天"],
  ];
  const currentRangeLabel = (rangeOptions.find(([k]) => k === rangeKey) || rangeOptions[0])[1];

  const ov = data?.overview || {};
  const engines = Array.isArray(data?.engines) ? data.engines : [];
  const models = data?.models || {};
  const chrono = data?.chronotype || {};
  const cal = data?.calendar || {};
  const proj = data?.projects || {};
  const back = data?.backcover || {};
  const identity = data?.identity || {};

  const renderPageContent = () => {
    if (!data) {
      const pct = Math.round(((progress.done || 0) / Math.max(1, progress.total || 9)) * 100);
      return html`
        <div className="cj-loading-box">
          <div style=${{ fontWeight: 700, fontSize: "14px", color: "var(--cj-ink)" }}>
            ${errMsg || progress.stage || "正在汇总本地手帐数据…"}
          </div>
          ${!errMsg
            ? html`
                <div className="cj-loading-bar">
                  <div className="cj-loading-fill" style=${{ width: `${Math.max(12, pct)}%` }} />
                </div>
                <div style=${{ fontSize: "11.5px" }}>
                  本地只读扫描 (${progress.done || 0}/${progress.total || 9}) · 隐私零上传
                </div>
              `
            : html`
                <button type="button" className="cj-act-btn is-primary" onClick=${() => loadSummary(rangeKey, true)}>
                  重试扫描
                </button>
              `}
        </div>
      `;
    }

    if (pageIdx === 0) {
      return html`
        <div className="cj-page-title">${theme.coverTitle(data)}</div>
        ${renderTitleOrnament(html, themeId)}
        <div className="cj-page-body">
          <div className="cj-hero-box">
            <span className="cj-tape cj-tape-tl" aria-hidden="true" />
            <span className="cj-tape cj-tape-br is-b" aria-hidden="true" />
            <div className="cj-hero-top">
              <div className="cj-hero-metric">${periodPrefix(data)} ${fmtCnTokens(ov.total_tokens)} Token</div>
              <div className="cj-hero-sub">
                ${fmtInt(ov.total_requests)} 次请求 · 等价 ${fmtUsd(ov.est_usd)} · ${ov.active_engines_count || 0} 大引擎协同
              </div>
            </div>
            <div className="cj-illus-wrap">
              <img
                className="cj-illus-cover"
                src=${relAssetUrl(theme.coverAsset)}
                alt=${`${theme.name}手帐封面插画`}
                decoding="async"
              />
            </div>
          </div>

          <div className="cj-duo-grid">
            <div className="cj-mini-ticket">
              <span className="cj-ticket-lbl">活跃天数</span>
              <span className="cj-ticket-val">${ov.active_days || 0} 天</span>
            </div>
            <div className="cj-mini-ticket">
              <span className="cj-ticket-lbl">最长连肝</span>
              <span className="cj-ticket-val">${ov.longest_streak || 0} 天</span>
            </div>
          </div>

          ${renderPageFooter(html, themeId)}
        </div>
      `;
    }

    if (pageIdx === 1) {
      const engList = engines.slice(0, 10);
      const activeCnt = ov.active_engines_count || 0;
      const listCls = engList.length >= 7 ? "cj-engine-grid2" : engList.length >= 5 ? "cj-stack is-compact" : "cj-stack";
      return html`
        <div className="cj-page-title">多引擎阵营</div>
        ${renderTitleOrnament(html, themeId)}
        <div className="cj-page-body">
          <div className="cj-section-sub">${activeCnt} 大引擎协奏 · 共 ${fmtInt(ov.sessions_count)} 个会话</div>
          <div className=${listCls}>
            ${engList.map(
              (e, idx) => html`
                <div key=${e.id} className="cj-row-card">
                  <div className="cj-row-head">
                    <span className="cj-row-name">
                      <span className=${`cj-rank-num ${idx === 0 ? "is-top1" : ""}`}>${String(idx + 1).padStart(2, "0")}</span>
                      <span>${e.label}</span>
                      ${e.is_primary ? html`<span className="cj-badge is-primary">主力</span>` : null}
                    </span>
                    <span className="cj-row-val">
                      ${e.total_tokens > 0
                        ? `${fmtShortTokens(e.total_tokens)} · ${e.share_pct}%`
                        : e.credits > 0
                          ? `${e.credits} Cr`
                          : e.requests > 0
                            ? `${fmtInt(e.requests)} 次请求`
                            : "0"}
                    </span>
                  </div>
                  <div className="cj-bar-track">
                    <div
                      className=${`cj-bar-fill c${(idx % 6) + 1}`}
                      style=${{ width: `${e.available ? Math.max(4, Math.min(100, e.share_pct || 0)) : 0}%` }}
                    />
                  </div>
                  <div className="cj-row-meta">
                    <span>${fmtInt(e.requests)} 次请求 · ${e.sessions || 0} 会话</span>
                    <span>${e.est_usd > 0 ? `等价 ${fmtUsd(e.est_usd)}` : e.credits > 0 ? `${e.credits} Credits` : "按请求记录"}</span>
                  </div>
                </div>
              `
            )}
          </div>
          <div className="cj-callout">
            <div>
              <div className="cj-callout-main">累计工具调用 ${fmtInt(ov.tool_calls)} 次</div>
              <div className="cj-callout-sub">${getEngineCalloutSubtitle(data, activeCnt)}</div>
            </div>
            <span className="cj-badge">${data.range_label}</span>
          </div>
          ${renderPageFooter(html, themeId)}
        </div>
      `;
    }

    if (pageIdx === 2) {
      const topM = Array.isArray(models.top_models) ? models.top_models : [];
      return html`
        <div className="cj-page-title">最常点名模型榜</div>
        ${renderTitleOrnament(html, themeId)}
        <div className="cj-page-body">
          <div className="cj-section-sub">共调用 ${models.total_models_count || topM.length} 款模型 · Top 5 排行</div>
          <div className="cj-stack">
            ${topM.length === 0
              ? html`<div className="cj-row-card" style=${{ textAlign: "center", padding: "24px 12px" }}>本周期暂无模型调用记录</div>`
              : topM.slice(0, 5).map(
                  (m, idx) => html`
                    <div key=${`${m.engine}-${m.model}-${idx}`} className="cj-row-card">
                      <div className="cj-row-head">
                        <span className="cj-row-name" title=${m.model}>
                          <span className=${`cj-rank-num ${idx === 0 ? "is-top1" : ""}`}>${String(idx + 1).padStart(2, "0")}</span>
                          <span>${m.label}</span>
                          <span className="cj-badge">${m.engine_label}</span>
                        </span>
                        <span className="cj-row-val">${fmtShortTokens(m.total_tokens)} · ${m.share_pct}%</span>
                      </div>
                      <div className="cj-bar-track">
                        <div
                          className=${`cj-bar-fill ${idx === 0 ? "c2" : "c1"}`}
                          style=${{ width: `${Math.max(4, Math.min(100, m.share_pct || 0))}%` }}
                        />
                      </div>
                    </div>
                  `
                )}
          </div>
          <div className="cj-callout">
            <div>
              <div className="cj-callout-main">缓存命中率 ${models.cache_hit_pct || 0}%</div>
              <div className="cj-callout-sub">命中 ${fmtCnTokens(models.cache_read_tokens)} Token 缓存</div>
            </div>
            <div style=${{ fontWeight: 800, fontSize: "15px", color: "var(--cj-accent-2)" }}>
              省 ${fmtUsd(models.saved_usd)}
            </div>
          </div>
          ${renderPageFooter(html, themeId)}
        </div>
      `;
    }

    if (pageIdx === 3) {
      const quads = Array.isArray(chrono.quadrants) ? chrono.quadrants : [];
      return html`
        <div className="cj-page-title">昼夜灵感作息钟</div>
        ${renderTitleOrnament(html, themeId)}
        <div className="cj-page-body">
          <div className="cj-clock-wrap">${renderClockSvg(html, chrono)}</div>

          <div className="cj-quad-grid">
            ${quads.map(
              (q) => html`
                <div key=${q.id} className="cj-quad-chip">
                  <div className="cj-quad-lbl">${q.label}</div>
                  <div className="cj-quad-hrs">${q.hours}</div>
                  <div className="cj-quad-pct">${q.share_pct}%</div>
                </div>
              `
            )}
          </div>

          <div className="cj-duo-grid">
            <div className="cj-mini-ticket">
              <span className="cj-ticket-lbl">峰值活跃时段</span>
              <span className="cj-ticket-val" style=${{ fontSize: "15.5px" }}>${chrono.peak_hour_label || "--"}</span>
            </div>
            <div className="cj-mini-ticket">
              <span className="cj-ticket-lbl">最晚协作纪录</span>
              <span className="cj-ticket-val" style=${{ fontSize: "15.5px" }}>${chrono.latest_record?.time || "--:--"}</span>
            </div>
          </div>

          <div className="cj-persona-card">
            <span className="cj-persona-stamp">★ ${chrono.persona_title || "造物旅人"}</span>
            <span className="cj-persona-desc">${chrono.persona_desc || ""}</span>
          </div>

          ${renderPageFooter(html, themeId)}
        </div>
      `;
    }

    if (pageIdx === 4) {
      const calInfo = buildCompactCalendarCells(data);
      const pk = cal.peak_day || {};
      const wds = Array.isArray(cal.weekdays) ? cal.weekdays : [];
      const useTok = wds.some((w) => Number(w.tokens || 0) > 0);
      const vals = wds.map((w) => Number(useTok ? w.tokens || 0 : w.requests || 0));
      const maxWd = Math.max(1, ...vals);
      const busiest = cal.busiest_weekday?.label || "周五";
      return html`
        <div className="cj-page-title">活跃足迹与峰值日</div>
        ${renderTitleOrnament(html, themeId)}
        <div className="cj-page-body">
          <div className="cj-cal-box">
            <span className="cj-tape cj-tape-tl" style=${{ width: "44px", height: "12px", top: "-5px", left: "-8px" }} aria-hidden="true" />
            <span className="cj-tape cj-tape-tr is-b" style=${{ width: "44px", height: "12px", top: "-5px", right: "-8px" }} aria-hidden="true" />
            <div className="cj-cal-holes" aria-hidden="true">
              <span className="cj-cal-hole" /><span className="cj-cal-hole" /><span className="cj-cal-hole" /><span className="cj-cal-hole" /><span className="cj-cal-hole" />
            </div>
            <div className="cj-cal-head">
              <span>${data.start_date} ~ ${data.end_date}</span>
              <span className="cj-cal-legend">
                <span>少</span>
                ${[0, 1, 2, 3, 4].map(
                  (lv) => html`<span key=${lv} className="cj-cal-dot" style=${{ background: `var(--cj-heat-${lv})` }} />`
                )}
                <span>多</span>
              </span>
            </div>
            ${renderCalendarSvg(html, calInfo)}
          </div>

          <div className="cj-callout">
            <div>
              <div className="cj-callout-sub">单日最高算力峰值日</div>
              <div className="cj-callout-main" style=${{ fontSize: "14.5px", marginTop: "2px" }}>
                ${pk.date ? `${pk.date} (${pk.weekday || ""})` : "暂无峰值记录"}
              </div>
            </div>
            <div style=${{ textAlign: "right" }}>
              <div style=${{ fontWeight: 800, fontSize: "15px", color: "var(--cj-accent-2)" }}>
                ${pk.tokens ? `${fmtCnTokens(pk.tokens)} Token` : "—"}
              </div>
              <div className="cj-callout-sub">${pk.requests ? `${fmtInt(pk.requests)} 次请求` : ""}</div>
            </div>
          </div>

          <div className="cj-wd-wrap">
            <div className="cj-cal-head" style=${{ marginBottom: "6px" }}>
              <span>星期活跃节奏</span>
              <span style=${{ fontWeight: 700, color: "var(--cj-accent-2)" }}>★ 最忙：${busiest}</span>
            </div>
            <div className="cj-wd-bars">
              ${wds.map((w, idx) => {
                const v = vals[idx] || 0;
                const isPeak = w.label === busiest;
                const hPct = v <= 0 ? 14 : Math.max(14, Math.round((v / maxWd) * 100));
                const vText = fmtCompactStat(v, useTok);
                return html`
                  <div key=${w.label} className=${`cj-wd-col ${isPeak ? "is-peak" : ""}`}>
                    <span className="cj-wd-val">${isPeak ? `★${vText}` : vText}</span>
                    <div className="cj-wd-track">
                      <div
                        className=${`cj-wd-bar ${isPeak ? "is-peak" : ""}`}
                        style=${{ height: `${hPct}%` }}
                      />
                    </div>
                    <span className="cj-wd-lbl">${w.label}</span>
                  </div>
                `;
              })}
            </div>
          </div>

          ${renderPageFooter(html, themeId)}
        </div>
      `;
    }

    if (pageIdx === 5) {
      const list = Array.isArray(proj.top_projects) ? proj.top_projects : [];
      return html`
        <div className="cj-page-title">项目足迹与代码战绩</div>
        ${renderTitleOrnament(html, themeId)}
        <div className="cj-page-body">
          <div className="cj-section-sub">
            ${mask ? "已开启脱敏 · 项目与身份信息已匿名展示" : `本周期常驻项目 Top 4 · 共涉足 ${proj.total_projects || 0} 个项目`}
          </div>
          <div className="cj-stack">
            ${list.length === 0
              ? html`<div className="cj-row-card" style=${{ textAlign: "center", padding: "26px 12px" }}>本周期暂未扫描到项目会话足迹</div>`
              : list.slice(0, 4).map(
                  (p, idx) => html`
                    <div key=${`${p.masked_name}-${idx}`} className="cj-row-card">
                      <div className="cj-row-head">
                        <span className="cj-row-name">
                          <span className=${`cj-rank-num ${idx === 0 ? "is-top1" : ""}`}>${String(idx + 1).padStart(2, "0")}</span>
                          <span>${mask ? p.masked_name : p.name}</span>
                        </span>
                        <span className="cj-row-val">${p.sessions} 会话 · ${p.commits} 提交</span>
                      </div>
                      <div className="cj-bar-track">
                        <div
                          className=${`cj-bar-fill ${idx === 0 ? "c2" : "c1"}`}
                          style=${{ width: `${Math.max(8, Math.min(100, p.share_pct || 0))}%` }}
                        />
                      </div>
                      <div className="cj-row-meta">
                        <span>引擎：${(p.engines || []).length ? p.engines.join(" / ") : "本地工作区"}</span>
                        <span>占比 ${p.share_pct}%</span>
                      </div>
                    </div>
                  `
                )}
          </div>
          <div className="cj-duo-grid">
            <div className="cj-mini-ticket">
              <span className="cj-ticket-lbl">累计协作会话</span>
              <span className="cj-ticket-val">${fmtInt(proj.total_sessions || 0)} 个</span>
            </div>
            <div className="cj-mini-ticket">
              <span className="cj-ticket-lbl">本地 Git 提交</span>
              <span className="cj-ticket-val">${fmtInt(proj.total_git_commits || 0)} 次</span>
            </div>
          </div>
          ${renderPageFooter(html, themeId)}
        </div>
      `;
    }

    // Page 7: Back cover
    const achs = Array.isArray(back.achievements) ? back.achievements : [];
    const nodeDisp = getDisplayNodeName(data, mask);
    const backMsg = getDisplayBackMessage(data, mask);
    return html`
      <div className="cj-page-title">旅途未完 · 封底寄语</div>
      ${renderTitleOrnament(html, themeId)}
      <div className="cj-page-body">
        <div className="cj-back-emblem">
          <div className="cj-illus-wrap" style=${{ width: "auto", flex: "none", marginTop: 0 }}>
            <img
              className="cj-illus-emblem"
              src=${relAssetUrl(theme.emblemAsset)}
              alt=${`${theme.name}手帐封底徽章插画`}
              decoding="async"
            />
          </div>
        </div>

        <div className="cj-back-msg">
          <span className="cj-quote-mark" aria-hidden="true">“</span>
          <span className="cj-tape cj-tape-tr" style=${{ width: "48px", height: "13px", top: "-6px", right: "-8px" }} aria-hidden="true" />
          ${backMsg}
        </div>

        <div className="cj-ach-grid">
          ${achs.slice(0, 3).map(
            (a) => html`
              <div key=${a.id} className="cj-ach-stamp">
                <span className="cj-ach-icon">${renderAchIcon(html, a.icon_key)}</span>
                <div className="cj-ach-title">${a.title}</div>
                <div className="cj-ach-sub">${a.subtitle}</div>
              </div>
            `
          )}
        </div>

        <div className="cj-colophon">Swarmunity · ${nodeDisp} · ${data.generated_at || ""}</div>

        ${renderPageFooter(html, themeId)}
      </div>
    `;
  };

  return html`
    <div
      className="cj-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="AI 编程漫游手帐"
      onClick=${() => setOpen(false)}
    >
      <div
        className="cj-shell"
        onClick=${(e) => {
          e.stopPropagation();
          if (rangeMenuOpen) setRangeMenuOpen(false);
          if (exportMenuOpen) setExportMenuOpen(false);
        }}
      >
        <!-- Compact Top Control Bar -->
        <div className="cj-topbar">
          <!-- 1. Compact Range Dropdown Capsule -->
          <div className="cj-range-wrap" onClick=${(e) => e.stopPropagation()}>
            <button
              type="button"
              className="cj-pill-standalone is-active"
              aria-haspopup="listbox"
              aria-expanded=${rangeMenuOpen}
              onClick=${() => {
                setExportMenuOpen(false);
                setRangeMenuOpen((v) => !v);
              }}
            >
              <span>${currentRangeLabel}</span>
              <span className="cj-range-caret">▾</span>
            </button>
            ${rangeMenuOpen
              ? html`
                  <div className="cj-range-menu" role="listbox" aria-label="选择统计周期">
                    ${rangeOptions.map(
                      ([rk, lbl]) => html`
                        <button
                          key=${rk}
                          type="button"
                          role="option"
                          aria-selected=${rangeKey === rk}
                          className=${`cj-range-opt ${rangeKey === rk ? "is-selected" : ""}`}
                          onClick=${() => {
                            setRangeKey(rk);
                            setRangeMenuOpen(false);
                          }}
                        >
                          <span>${lbl}</span>
                          ${rangeKey === rk ? html`<span>✓</span>` : null}
                        </button>
                      `
                    )}
                  </div>
                `
              : null}
          </div>

          <!-- 2. 4-Theme Segmented Capsule -->
          <div className="cj-pill-group" role="group" aria-label="手帐画风">
            ${THEME_LIST.map(
              (t) => html`
                <button
                  key=${t.id}
                  type="button"
                  data-theme=${t.id}
                  className=${`cj-pill ${themeId === t.id ? "is-active" : ""}`}
                  onClick=${() => selectTheme(t.id)}
                >
                  ${t.shortLabel}
                </button>
              `
            )}
          </div>

          <!-- 3. Day/Night Toggle -->
          <button
            type="button"
            className="cj-pill-standalone"
            onClick=${toggleNight}
            title="切换白昼与暗夜星光模式"
          >
            ${renderModeIcon(html, night)}
            <span>${night ? "暗夜" : "白昼"}</span>
          </button>

          <!-- 4. Mask Toggle -->
          <button
            type="button"
            className=${`cj-pill-standalone ${mask ? "is-mask-on" : ""}`}
            onClick=${toggleMask}
            title="开启后匿名项目名、节点名与助理名，同步生效于导出图片与 HTML"
          >
            ${mask ? "脱敏 · 开" : "脱敏"}
          </button>

          <!-- 5. Refresh & Close -->
          <button
            type="button"
            className="cj-pill-icon-btn"
            disabled=${status === "building"}
            onClick=${handleManualRefresh}
            title="重新扫描本地日志"
            aria-label="刷新数据"
          >
            ↻
          </button>
          <button
            type="button"
            className="cj-pill-icon-btn"
            onClick=${() => setOpen(false)}
            title="关闭手帐 (Esc)"
            aria-label="关闭"
          >
            ×
          </button>
        </div>

        <!-- Subtle Progress Pill -->
        <div className=${`cj-progress-bar ${status === "building" ? "" : "is-done"}`}>
          <span className="cj-spinner" />
          <span>
            正在汇总本地手帐数据 (${progress.done || 0}/${progress.total || 9})${progress.stage ? ` · ${progress.stage}` : ""}
          </span>
        </div>

        <!-- Main Card Stage -->
        <div
          className="cj-stage"
          onTouchStart=${(e) => {
            touchStartXRef.current = e.changedTouches?.[0]?.clientX || 0;
          }}
          onTouchEnd=${(e) => {
            const dx = (e.changedTouches?.[0]?.clientX || 0) - touchStartXRef.current;
            if (dx < -40) setPageIdx((p) => Math.min(TOTAL_PAGES - 1, p + 1));
            else if (dx > 40) setPageIdx((p) => Math.max(0, p - 1));
          }}
        >
          <button
            type="button"
            className="cj-nav-arrow"
            disabled=${pageIdx === 0}
            onClick=${() => setPageIdx((p) => Math.max(0, p - 1))}
            aria-label="上一页"
          >
            ‹
          </button>

          <article className=${`cj-card theme-${themeId} ${night ? "mode-night" : "mode-day"}`}>
            <div className="cj-card-frame" aria-hidden="true" />
            ${renderThemeOrnaments(html, themeId, pageIdx)}

            <header className="cj-card-head">
              <span className="cj-kicker">
                ${renderKickerIcon(html, themeId)}
                <span>${theme.kicker(data)}</span>
              </span>
              <span className="cj-page-badge">${theme.pageBadge(pageIdx)}</span>
            </header>

            ${renderPageContent()}
          </article>

          <button
            type="button"
            className="cj-nav-arrow"
            disabled=${pageIdx === TOTAL_PAGES - 1}
            onClick=${() => setPageIdx((p) => Math.min(TOTAL_PAGES - 1, p + 1))}
            aria-label="下一页"
          >
            ›
          </button>
        </div>

        <!-- Bottom Pagination + Offline Exporters -->
        <div className="cj-bottom-bar">
          <div className="cj-dots" role="tablist" aria-label="手帐页码">
            ${Array.from({ length: TOTAL_PAGES }).map(
              (_, i) => html`
                <button
                  key=${i}
                  type="button"
                  role="tab"
                  aria-selected=${pageIdx === i}
                  aria-label=${`第 ${i + 1} 页`}
                  className=${`cj-dot ${pageIdx === i ? "is-active" : ""}`}
                  onClick=${() => setPageIdx(i)}
                />
              `
            )}
            <span className="cj-dot-label">${pageIdx + 1}/${TOTAL_PAGES}</span>
          </div>

          <div className="cj-actions" onClick=${(e) => e.stopPropagation()}>
            <button
              type="button"
              className="cj-act-btn is-primary"
              disabled=${!data || exporting}
              onClick=${handleSaveCurrentPng}
            >
              ${exporting ? "导出中…" : "保存当前页 PNG"}
            </button>
            <button
              type="button"
              className="cj-act-btn"
              disabled=${!data || exporting}
              onClick=${handleCopyCurrentPng}
            >
              复制当前页 PNG
            </button>
            <button
              type="button"
              className="cj-act-btn"
              disabled=${!data || exporting}
              onClick=${() => {
                setRangeMenuOpen(false);
                setExportMenuOpen((v) => !v);
              }}
            >
              导出整本 ▾
            </button>

            ${exportMenuOpen
              ? html`
                  <div className="cj-export-menu" role="menu">
                    <button type="button" className="cj-export-opt" role="menuitem" onClick=${handleExportLongPng}>
                      <span>7 页竖版高清长图 PNG</span>
                      <small>2x Retina 合成单张长图，适合直接分享</small>
                    </button>
                    <button type="button" className="cj-export-opt" role="menuitem" onClick=${handleExportHtml}>
                      <span>离线可翻页 HTML 纪念册</span>
                      <small>单文件零外链，支持键盘与触控翻页</small>
                    </button>
                  </div>
                `
              : null}
          </div>
        </div>
      </div>
    </div>
  `;
}

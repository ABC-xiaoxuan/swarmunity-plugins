// Swarmunity 独立插件：GitHub 经典绿格子工作热力图 (work-heatmap) v1.1.0（零构建原生 ESM）

const PLUGIN_ID = "work-heatmap";
const WEEKDAY_NAMES = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];
const SOURCE_META = {
  notion: { label: "Notion 流水", short: "Notion", icon: "📝", cls: "is-notion" },
  swarm: { label: "历史会话", short: "历史会话", icon: "💬", cls: "is-swarm" },
  git: { label: "Git 提交", short: "Git", icon: "⌥", cls: "is-git" },
};

let _sdk = null;
let _openModal = null;
let _homeHost = null;
let _dayDetailReqSeq = 0;

function renderLogoSvgStr(size = 18) {
  return `<svg class="whm-logo-svg" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" aria-hidden="true">
    <rect x="1" y="1" width="22" height="22" rx="6" fill="currentColor" fill-opacity="0.06" stroke="currentColor" stroke-opacity="0.14" stroke-width="1.2"/>
    <rect x="4.5" y="4.5" width="6.5" height="6.5" rx="1.8" fill="#9be9a8"/>
    <rect x="13" y="4.5" width="6.5" height="6.5" rx="1.8" fill="#40c463"/>
    <rect x="4.5" y="13" width="6.5" height="6.5" rx="1.8" fill="#30a14e"/>
    <rect x="13" y="13" width="6.5" height="6.5" rx="1.8" fill="#216e39"/>
  </svg>`;
}

function renderLogoNode(html, size = 16) {
  return html`
    <svg
      className="whm-logo-svg"
      width=${size}
      height=${size}
      viewBox="0 0 24 24"
      fill="none"
      style=${{ verticalAlign: "-3px", flexShrink: 0 }}
      aria-hidden="true"
    >
      <rect x="1" y="1" width="22" height="22" rx="6" fill="currentColor" fillOpacity="0.07" stroke="currentColor" strokeOpacity="0.16" strokeWidth="1.2" />
      <rect x="4.5" y="4.5" width="6.5" height="6.5" rx="1.8" fill="#9be9a8" />
      <rect x="13" y="4.5" width="6.5" height="6.5" rx="1.8" fill="#40c463" />
      <rect x="4.5" y="13" width="6.5" height="6.5" rx="1.8" fill="#30a14e" />
      <rect x="13" y="13" width="6.5" height="6.5" rx="1.8" fill="#216e39" />
    </svg>
  `;
}

function apiCall(path, opts = {}) {
  if (_sdk && typeof _sdk.pluginApi === "function") {
    return _sdk.pluginApi(path, opts);
  }
  const clean = path.startsWith("/") ? path : `/${path}`;
  const url =
    _sdk && typeof _sdk.appUrl === "function"
      ? _sdk.appUrl(`/api/plugin-api/${PLUGIN_ID}${clean}`)
      : `/api/plugin-api/${PLUGIN_ID}${clean}`;
  return fetch(url, {
    headers: { "Content-Type": "application/json", ...(opts.headers || {}) },
    ...opts,
  }).then(async (r) => {
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(data.detail || `HTTP ${r.status}`);
    return data;
  });
}

function escapeHtml(s) {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function parseLocalDate(iso) {
  const [y, m, d] = String(iso || "").split("-").map(Number);
  return new Date(y || 2026, (m || 1) - 1, d || 1);
}

function fmtLocalIso(dt) {
  const y = dt.getFullYear();
  const m = String(dt.getMonth() + 1).padStart(2, "0");
  const d = String(dt.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function weekdayLabel(iso) {
  if (!iso) return "";
  const dt = parseLocalDate(iso);
  return WEEKDAY_NAMES[dt.getDay()] || "";
}

function shiftIsoDate(iso, deltaDays) {
  const dt = parseLocalDate(iso);
  dt.setDate(dt.getDate() + deltaDays);
  return fmtLocalIso(dt);
}

function buildCalendarMatrix(startIso, endIso, weeksCount, daysMap) {
  const startDt = parseLocalDate(startIso);
  const cols = [];
  const monthMarks = [];
  let prevMonth = -1;

  for (let w = 0; w < weeksCount; w++) {
    const cells = [];
    let colMonth = -1;
    for (let d = 0; d < 7; d++) {
      const cur = new Date(startDt);
      cur.setDate(startDt.getDate() + w * 7 + d);
      const iso = fmtLocalIso(cur);
      const isFuture = iso > endIso;
      if (d === 0 || (cur.getDate() === 1 && !isFuture)) {
        if (colMonth === -1 || cur.getDate() === 1) colMonth = cur.getMonth() + 1;
      }
      const bucket = !isFuture && daysMap ? daysMap[iso] : null;
      cells.push({
        iso,
        isFuture,
        count: bucket ? Number(bucket.count || 0) : 0,
        level: bucket ? Number(bucket.level || 0) : 0,
        counts: bucket ? bucket.counts || {} : {},
        preview: bucket ? bucket.preview || [] : [],
      });
    }
    if (colMonth !== prevMonth && colMonth > 0) {
      const lastMark = monthMarks[monthMarks.length - 1];
      if (!lastMark || w - lastMark.col >= 2) {
        monthMarks.push({ col: w, label: `${colMonth}月` });
        prevMonth = colMonth;
      }
    }
    cols.push(cells);
  }
  return { cols, monthMarks };
}

function locateSwarmCard(workId, title) {
  const cards = Array.from(document.querySelectorAll(".work-card"));
  const target = cards.find((el) => {
    const ds = el.dataset || {};
    if (workId && (ds.workId === workId || ds.id === workId)) return true;
    const tEl = el.querySelector(".work-card-title, .card-title, h3, h4");
    const txt = (tEl ? tEl.textContent : el.textContent || "").trim();
    return Boolean(title && txt && txt.includes(title.slice(0, 14)));
  });
  if (target) {
    target.scrollIntoView({ behavior: "smooth", block: "center" });
    target.classList.add("whm-card-flash");
    window.setTimeout(() => target.classList.remove("whm-card-flash"), 1800);
    return true;
  }
  return false;
}

// =========================================================================
// Optional Pinned Home Card (mounted safely inside .workspace-sections, ZERO scrollbar)
// =========================================================================
function createHomeCardManager() {
  let cardEl = null;
  let tipEl = null;
  let pollTimer = 0;
  let enabled = false;
  let latestData = null;
  let lastRenderKey = "";
  let destroyed = false;

  function syncMountTimer() {
    if (enabled && !destroyed) {
      if (!pollTimer) {
        pollTimer = window.setInterval(() => {
          if (document.visibilityState === "visible" && (!cardEl || !cardEl.isConnected)) {
            ensureMounted();
          }
        }, 2500);
      }
    } else if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = 0;
    }
  }

  function hideTip() {
    if (tipEl) tipEl.style.display = "none";
  }

  function showTip(cellEl, iso) {
    if (!tipEl || !latestData) return;
    const b = (latestData.days || {})[iso];
    const cnt = b ? b.count : 0;
    const prevList = (b && b.preview) || [];
    const preview = prevList.length
      ? prevList.slice(0, 2).map((t) => `<div class="whm-tip-item">· ${escapeHtml(t)}</div>`).join("")
      : "";
    tipEl.innerHTML =
      `<div class="whm-tip-head"><strong>${escapeHtml(iso)}（${weekdayLabel(iso)}）</strong> · ${cnt ? `${cnt} 条记录` : "暂无记录"}</div>` +
      preview;
    tipEl.style.display = "block";
    const r = cellEl.getBoundingClientRect();
    const tw = tipEl.offsetWidth || 224;
    const th = tipEl.offsetHeight || 44;
    let left = r.left + r.width / 2 - tw / 2;
    left = Math.max(10, Math.min(window.innerWidth - tw - 10, left));
    let top = r.top - th - 10;
    if (top < 58) top = r.bottom + 10;
    tipEl.style.left = `${Math.round(left)}px`;
    tipEl.style.top = `${Math.round(top)}px`;
  }

  function renderCard() {
    if (!cardEl || !latestData) return;
    const { cols, monthMarks } = buildCalendarMatrix(
      latestData.start_date,
      latestData.end_date,
      latestData.weeks || 26,
      latestData.days || {}
    );
    const showCols = cols.length > 26 ? cols.slice(cols.length - 26) : cols;
    const offset = cols.length - showCols.length;
    const showMonths = monthMarks
      .filter((m) => m.col >= offset)
      .map((m) => ({ col: m.col - offset, label: m.label }));
    const s = latestData.summary || {};
    const key = `${latestData.end_date}|${s.total}|${s.active_days}|${s.current_streak}|${s.today_count}|${showCols.length}`;
    if (key === lastRenderKey) return;
    lastRenderKey = key;

    const monthRow = showMonths
      .map((m) => `<span class="whm-m-lbl" style="grid-column:${m.col + 1}">${escapeHtml(m.label)}</span>`)
      .join("");
    const gridHtml = showCols
      .map(
        (week) =>
          `<div class="whm-col">${week
            .map((c) =>
              c.isFuture
                ? `<span class="whm-cell is-future"></span>`
                : `<button type="button" class="whm-cell" data-lv="${c.level}" data-iso="${c.iso}" aria-label="${c.iso} ${c.count}条"></button>`
            )
            .join("")}</div>`
      )
      .join("");

    cardEl.innerHTML =
      `<div class="whm-home-head">` +
      `<div class="whm-home-title">${renderLogoSvgStr(18)}<span>工作热力图</span><span class="whm-home-sub">近半年 ${s.total || 0} 条 · 连续 ${s.current_streak || 0} 天 · 今日 ${s.today_count || 0} 条</span></div>` +
      `<div class="whm-home-acts"><button type="button" class="whm-mini-btn" data-act="open">展开全年详情 ↗</button></div>` +
      `</div>` +
      `<div class="whm-home-grid-wrap" style="--whm-weeks:${showCols.length}">` +
      `<div class="whm-months">${monthRow}</div>` +
      `<div class="whm-home-cols">${gridHtml}</div>` +
      `</div>`;
  }

  function ensureMounted() {
    if (destroyed) return;
    if (!enabled) {
      if (cardEl) {
        cardEl.remove();
        cardEl = null;
        lastRenderKey = "";
      }
      hideTip();
      return;
    }
    const container = document.querySelector(".workspace-sections");
    if (!container) return;
    if (!cardEl || !cardEl.isConnected) {
      cardEl = document.createElement("section");
      cardEl.className = "whm-home-card";
      cardEl.addEventListener("click", (e) => {
        const cell = e.target instanceof Element ? e.target.closest(".whm-cell[data-iso]") : null;
        if (cell) {
          hideTip();
          _openModal?.(cell.getAttribute("data-iso") || "");
          return;
        }
        const btn = e.target instanceof Element ? e.target.closest("[data-act='open']") : null;
        if (btn) {
          hideTip();
          _openModal?.("");
        }
      });
      cardEl.addEventListener("pointerover", (e) => {
        const cell = e.target instanceof Element ? e.target.closest(".whm-cell[data-iso]") : null;
        if (cell) showTip(cell, cell.getAttribute("data-iso") || "");
      });
      cardEl.addEventListener("pointerout", (e) => {
        const cell = e.target instanceof Element ? e.target.closest(".whm-cell[data-iso]") : null;
        if (cell) hideTip();
      });
      container.prepend(cardEl);
      lastRenderKey = "";
    }
    if (!tipEl) {
      tipEl = document.createElement("div");
      tipEl.className = "whm-float-tip";
      tipEl.style.display = "none";
      document.body.appendChild(tipEl);
    }
    renderCard();
  }

  async function initCheck() {
    try {
      // Zero-scan lightweight boot: only read <300B config; do NOT scan Git/sessions unless pinned!
      const cfgRes = await apiCall("/config");
      if (destroyed) return;
      enabled = Boolean(cfgRes?.config?.pin_home_card);
      if (enabled) {
        await refresh();
      } else {
        latestData = null;
        ensureMounted();
      }
      syncMountTimer();
    } catch {}
  }

  async function refresh() {
    try {
      const res = await apiCall("/heatmap?weeks=26&source=all");
      if (destroyed) return;
      latestData = res;
      enabled = Boolean(res?.config?.pin_home_card);
      ensureMounted();
      syncMountTimer();
    } catch {}
  }

  return {
    setPinned(val, dataSnapshot = null) {
      enabled = Boolean(val);
      if (!enabled) {
        latestData = null;
      } else if (dataSnapshot) {
        latestData = dataSnapshot;
      }
      lastRenderKey = "";
      ensureMounted();
      syncMountTimer();
      if (enabled && !latestData) refresh();
    },
    initCheck,
    refresh,
    destroy() {
      destroyed = true;
      if (pollTimer) {
        clearInterval(pollTimer);
        pollTimer = 0;
      }
      if (cardEl) cardEl.remove();
      if (tipEl) tipEl.remove();
      cardEl = null;
      tipEl = null;
    },
  };
}

export async function init(sdk) {
  _sdk = sdk;
  if (_homeHost) _homeHost.destroy();
  _homeHost = createHomeCardManager();
  window.setTimeout(() => _homeHost?.initCheck(), 1000);
  return () => {
    if (_homeHost) {
      _homeHost.destroy();
      _homeHost = null;
    }
    _sdk = null;
  };
}

export function toolbarItems({ sdk }) {
  return [
    {
      id: "work-heatmap-btn",
      icon: renderLogoNode(sdk.html, 15),
      label: "热力图",
      title: "打开 GitHub 风格工作热力图",
      onClick: () => _openModal?.(""),
    },
  ];
}

export function SettingsPanel({ sdk }) {
  const { html } = sdk;
  return html`
    <div style=${{ display: "flex", flexDirection: "column", gap: "8px" }}>
      <div className="muted-sm">
        GitHub 经典绿格子工作热力图，汇总 Notion 工程流水、全部本机历史会话与本地 Git 提交，支持悬停预览、点击查看当天明细与完整历史对话。
      </div>
      <div>
        <button type="button" className="btn btn-xs btn-primary" onClick=${() => _openModal?.("")}>
          ${renderLogoNode(html, 13)} 打开工作热力图
        </button>
      </div>
    </div>
  `;
}

export function Overlay({ sdk, toast }) {
  const { html, Fragment, useState, useEffect, useMemo, useRef } = sdk;
  const [open, setOpen] = useState(false);
  const [viewMode, setViewMode] = useState("heatmap"); // "heatmap" | "settings" | "session" | "commit"
  const [weeks, setWeeks] = useState(52);
  const [source, setSource] = useState("all");
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [selectedIso, setSelectedIso] = useState("");
  const [dayItems, setDayItems] = useState([]);
  const [dayLoading, setDayLoading] = useState(false);
  const [showAllDayItems, setShowAllDayItems] = useState(false);
  const tipRef = useRef(null);
  const lastTipIsoRef = useRef("");

  const hideHoverTip = () => {
    lastTipIsoRef.current = "";
    if (tipRef.current) tipRef.current.style.display = "none";
  };

  const closeModal = () => {
    setOpen(false);
    hideHoverTip();
    // Immediately release modal datasets from browser RAM when closed
    setData(null);
    setDayItems([]);
    setSessionDetail(null);
    setCommitDetail(null);
    setViewMode("heatmap");
  };

  const loadDayDetail = async (iso, src = source) => {
    const seq = ++_dayDetailReqSeq;
    if (!iso) {
      setDayItems([]);
      setDayLoading(false);
      return;
    }
    setDayLoading(true);
    try {
      const res = await apiCall(`/day-detail?date=${encodeURIComponent(iso)}&source=${encodeURIComponent(src)}`);
      if (seq !== _dayDetailReqSeq) return;
      setDayItems(Array.isArray(res?.items) ? res.items : []);
    } catch {
      if (seq !== _dayDetailReqSeq) return;
      setDayItems([]);
    } finally {
      if (seq === _dayDetailReqSeq) setDayLoading(false);
    }
  };

  // Detail inspector states (Historical Session Viewer & Git Commit Viewer)
  const [detailLoading, setDetailLoading] = useState(false);
  const [sessionDetail, setSessionDetail] = useState(null);
  const [commitDetail, setCommitDetail] = useState(null);

  // Settings drafts
  const [tokenDraft, setTokenDraft] = useState("");
  const [dbIdDraft, setDbIdDraft] = useState("");
  const [authorsDraft, setAuthorsDraft] = useState("");
  const [reposDraft, setReposDraft] = useState("");

  const loadHeatmap = async (w = weeks, s = source, force = false, preferIso = "") => {
    setLoading(true);
    try {
      const res = await apiCall(
        `/heatmap?weeks=${w}&source=${encodeURIComponent(s)}&force=${force ? "true" : "false"}`
      );
      setData(res);
      const cfg = res.config || {};
      setDbIdDraft(cfg.notion_db_id || "");
      setAuthorsDraft((cfg.git_authors || []).join(", "));
      setReposDraft((cfg.git_repos || []).join("\n"));
      _homeHost?.setPinned(Boolean(cfg.pin_home_card), w === 26 && s === "all" ? res : null);
      if (force && cfg.pin_home_card && !(w === 26 && s === "all")) {
        _homeHost?.refresh();
      }

      const days = res.days || {};
      let targetIso = preferIso || selectedIso;
      if (!targetIso || targetIso < res.start_date || targetIso > res.end_date) {
        if (days[res.end_date]) targetIso = res.end_date;
        else {
          const activeKeys = Object.keys(days).sort().reverse();
          targetIso = activeKeys[0] || res.end_date || "";
        }
      }
      setSelectedIso(targetIso);
      loadDayDetail(targetIso, s);
    } catch (err) {
      toast?.(err?.message || "加载热力图失败", "warn");
    } finally {
      setLoading(false);
    }
  };

  const openSessionViewer = async (sessionKind, sessionId) => {
    if (!sessionId) return;
    hideHoverTip();
    setViewMode("session");
    setDetailLoading(true);
    setSessionDetail(null);
    try {
      const res = await apiCall(
        `/session-detail?kind=${encodeURIComponent(sessionKind || "agy")}&id=${encodeURIComponent(sessionId)}`
      );
      setSessionDetail(res);
    } catch (err) {
      toast?.(err?.message || "读取历史会话失败", "warn");
      setViewMode("heatmap");
    } finally {
      setDetailLoading(false);
    }
  };

  const openCommitViewer = async (repo, hash) => {
    if (!repo || !hash) return;
    hideHoverTip();
    setViewMode("commit");
    setDetailLoading(true);
    setCommitDetail(null);
    try {
      const res = await apiCall(
        `/commit-detail?repo=${encodeURIComponent(repo)}&hash=${encodeURIComponent(hash)}`
      );
      setCommitDetail(res);
    } catch (err) {
      toast?.(err?.message || "读取提交详情失败", "warn");
      setViewMode("heatmap");
    } finally {
      setDetailLoading(false);
    }
  };

  useEffect(() => {
    _openModal = (focusIso = "") => {
      setViewMode("heatmap");
      setShowAllDayItems(false);
      setOpen(true);
      loadHeatmap(weeks, source, false, focusIso || "");
    };
    return () => {
      _openModal = null;
    };
  }, [weeks, source]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e) => {
      if (e.key === "Escape") {
        if (viewMode !== "heatmap") setViewMode("heatmap");
        else closeModal();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, viewMode]);

  const matrix = useMemo(() => {
    if (!data) return { cols: [], monthMarks: [] };
    return buildCalendarMatrix(data.start_date, data.end_date, data.weeks || weeks, data.days || {});
  }, [data, weeks]);

  if (!open) return null;

  const summary = data?.summary || {};
  const bySrc = summary.by_source || { notion: 0, swarm: 0, git: 0 };
  const totalAllSources = (bySrc.notion || 0) + (bySrc.swarm || 0) + (bySrc.git || 0);
  const cfg = data?.config || {};
  const visibleDayItems = showAllDayItems ? dayItems : dayItems.slice(0, 10);

  const handleSelectDay = (iso) => {
    setSelectedIso(iso);
    setShowAllDayItems(false);
    loadDayDetail(iso, source);
  };

  // Zero-React-re-render delegated hover tooltip across all 364 cells!
  const handleGridPointerOver = (e) => {
    const cellEl = e.target instanceof Element ? e.target.closest(".whm-cell[data-iso]") : null;
    if (!cellEl) return;
    const iso = cellEl.getAttribute("data-iso") || "";
    if (!iso || iso === lastTipIsoRef.current) return;
    lastTipIsoRef.current = iso;
    const tip = tipRef.current;
    if (!tip) return;
    const b = (data?.days || {})[iso];
    const count = b ? Number(b.count || 0) : 0;
    const counts = (b && b.counts) || {};
    const prev = (b && b.preview) || [];
    const subParts = [
      counts.notion ? `📝 ${counts.notion}` : "",
      counts.swarm ? `💬 ${counts.swarm}` : "",
      counts.git ? `⌥ ${counts.git}` : "",
    ].filter(Boolean);
    tip.innerHTML =
      `<div class="whm-tip-head"><strong>${escapeHtml(iso)}（${weekdayLabel(iso)}）</strong> · ${count ? `${count} 条记录` : "暂无记录"}</div>` +
      (subParts.length ? `<div class="whm-tip-sub">${subParts.join("  ")}</div>` : "") +
      prev.slice(0, 2).map((t) => `<div class="whm-tip-item">· ${escapeHtml(t)}</div>`).join("") +
      (count > 2 ? `<div class="whm-tip-more">点击格子查看全部 ${count} 条 →</div>` : "");
    tip.style.display = "block";
    const rect = cellEl.getBoundingClientRect();
    const tw = tip.offsetWidth || 244;
    const left = Math.max(12, Math.min(window.innerWidth - tw - 12, rect.left + rect.width / 2 - tw / 2));
    tip.style.left = `${Math.round(left)}px`;
    if (rect.top < 110) {
      tip.style.top = `${Math.round(rect.bottom + 10)}px`;
      tip.style.transform = "none";
    } else {
      tip.style.top = `${Math.round(rect.top - 10)}px`;
      tip.style.transform = "translateY(-100%)";
    }
  };

  const handleGridClick = (e) => {
    const cellEl = e.target instanceof Element ? e.target.closest(".whm-cell[data-iso]") : null;
    if (!cellEl) return;
    const iso = cellEl.getAttribute("data-iso") || "";
    if (iso) handleSelectDay(iso);
  };

  const handlePatchConfig = async (patch, okMsg = "") => {
    try {
      const res = await apiCall("/config", { method: "PATCH", body: JSON.stringify(patch) });
      if (okMsg) toast?.(okMsg);
      if (res?.config) {
        _homeHost?.setPinned(Boolean(res.config.pin_home_card));
      }
      await loadHeatmap(weeks, source, true);
    } catch (err) {
      toast?.(err?.message || "保存配置失败", "warn");
    }
  };

  const handlePullNotion = async () => {
    if (syncing) return;
    setSyncing(true);
    try {
      const res = await apiCall("/sync-notion", {
        method: "POST",
        body: JSON.stringify({ pull: true }),
      });
      toast?.(`✅ 已同步 ${res.count || 0} 条 Notion 工程流水`);
      await loadHeatmap(weeks, source, true);
    } catch (err) {
      toast?.(err?.message || "同步失败", "warn");
    } finally {
      setSyncing(false);
    }
  };

  return html`
    <${Fragment}>
      <div className="whm-backdrop" onClick=${closeModal}>
        <div className="whm-modal" onClick=${(e) => e.stopPropagation()} role="dialog" aria-label="GitHub 风格工作热力图">
          <div className="whm-head">
            <div className="whm-head-left">
              <div className="whm-logo-badge">${renderLogoNode(html, 22)}</div>
              <div>
                <div className="whm-title">工作热力图</div>
                <div className="whm-subtitle">
                  ${data ? `${data.start_date} ~ ${data.end_date}` : "正在汇总工作轨迹…"}
                  ${cfg.notion_last_sync ? ` · Notion 同步于 ${cfg.notion_last_sync}` : ""}
                </div>
              </div>
            </div>
            <div className="whm-head-acts">
              ${viewMode !== "heatmap"
                ? html`
                    <button type="button" className="whm-icon-btn is-active" onClick=${() => setViewMode("heatmap")}>
                      ← 返回热力图
                    </button>
                  `
                : html`
                    <button
                      type="button"
                      className="whm-icon-btn"
                      title="重新扫描历史会话与 Git 记录"
                      onClick=${() => loadHeatmap(weeks, source, true)}
                    >
                      ${loading ? "…" : "↻ 刷新"}
                    </button>
                    <button
                      type="button"
                      className="whm-icon-btn"
                      onClick=${() => setViewMode("settings")}
                    >
                      ⚙️ 设置与同步
                    </button>
                  `}
              <button type="button" className="whm-close" onClick=${closeModal} aria-label="关闭">
                ×
              </button>
            </div>
          </div>

          ${viewMode === "session"
            ? html`
                <div className="whm-body">
                  ${detailLoading || !sessionDetail
                    ? html`<div className="whm-empty">正在读取历史会话记录…</div>`
                    : html`
                        <div className="whm-viewer-head">
                          <div>
                            <div className="whm-viewer-title">${sessionDetail.title}</div>
                            <div className="whm-viewer-meta">
                              <span className="whm-badge is-swarm">💬 ${sessionDetail.project}</span>
                              ${sessionDetail.model ? html`<span className="whm-tag">${sessionDetail.model}</span>` : null}
                              ${sessionDetail.date ? html`<span className="whm-tag is-soft">${sessionDetail.date}</span>` : null}
                              <span className="whm-tag is-soft">共 ${sessionDetail.total_messages || 0} 条消息</span>
                            </div>
                          </div>
                          <div className="whm-day-nav">
                            <button
                              type="button"
                              className="whm-mini-btn"
                              onClick=${() => {
                                setOpen(false);
                                const ok = locateSwarmCard(sessionDetail.id, sessionDetail.title);
                                if (!ok) toast?.("该历史会话已归档，当前仅在此查看记录");
                              }}
                            >
                              📂 定位工作台卡片
                            </button>
                          </div>
                        </div>

                        ${sessionDetail.summary
                          ? html`
                              <div className="whm-recap-box">
                                <div className="whm-recap-lbl">📋 会话摘要</div>
                                <div className="whm-recap-txt">${sessionDetail.summary}</div>
                              </div>
                            `
                          : null}

                        ${!sessionDetail.messages || sessionDetail.messages.length === 0
                          ? html`<div className="whm-empty">该会话暂无本地对话文本记录。</div>`
                          : html`
                              <div className="whm-chat-list">
                                ${sessionDetail.messages.map(
                                  (m, idx) => html`
                                    <div key=${idx} className=${`whm-chat-msg ${m.role === "user" ? "is-user" : "is-assistant"}`}>
                                      <div className="whm-chat-role">
                                        <span>${m.role === "user" ? "我" : "AI 助手"}</span>
                                        ${m.time ? html`<span className="whm-time">${m.time}</span>` : null}
                                      </div>
                                      <div className="whm-chat-text">${m.text}</div>
                                    </div>
                                  `
                                )}
                              </div>
                            `}
                      `}
                </div>
              `
            : viewMode === "commit"
              ? html`
                  <div className="whm-body">
                    ${detailLoading || !commitDetail
                      ? html`<div className="whm-empty">正在读取提交详情与关联历史会话…</div>`
                      : html`
                          <div className="whm-viewer-head">
                            <div>
                              <div className="whm-viewer-title">${commitDetail.subject}</div>
                              <div className="whm-viewer-meta">
                                <span className="whm-badge is-git">⌥ ${commitDetail.repo}</span>
                                <span className="whm-hash">${commitDetail.short_hash}</span>
                                <span className="whm-tag is-soft">${commitDetail.author} · ${commitDetail.datetime}</span>
                              </div>
                            </div>
                          </div>

                          ${commitDetail.body
                            ? html`<div className="whm-recap-box"><div className="whm-recap-txt">${commitDetail.body}</div></div>`
                            : null}

                          <div className="whm-set-card">
                            <div className="whm-set-title">📄 文件变更统计</div>
                            <pre className="whm-diff-stat">${commitDetail.stat || "无文件统计"}</pre>
                          </div>

                          <div className="whm-set-card">
                            <div className="whm-set-title">
                              💬 当天关联历史会话（${(commitDetail.related_sessions || []).length}）
                            </div>
                            ${!commitDetail.related_sessions || commitDetail.related_sessions.length === 0
                              ? html`<div className="whm-set-desc">当天未检测到匹配的历史会话记录。</div>`
                              : html`
                                  <div className="whm-item-list">
                                    ${commitDetail.related_sessions.map(
                                      (rs) => html`
                                        <div
                                          key=${rs.session_id}
                                          className="whm-item is-clickable"
                                          onClick=${() => openSessionViewer(rs.session_kind, rs.session_id)}
                                        >
                                          <div className="whm-item-top">
                                            <div className="whm-item-badges">
                                              <span className="whm-badge is-swarm">💬 历史会话</span>
                                              ${rs.tag ? html`<span className="whm-tag">${rs.tag}</span>` : null}
                                              ${rs.time ? html`<span className="whm-time">${rs.time}</span>` : null}
                                            </div>
                                            <span className="whm-link-btn">查看完整对话 →</span>
                                          </div>
                                          <div className="whm-item-title">${rs.title}</div>
                                          ${rs.summary ? html`<div className="whm-item-summary">${rs.summary}</div>` : null}
                                        </div>
                                      `
                                    )}
                                  </div>
                                `}
                          </div>
                        `}
                  </div>
                `
              : viewMode === "settings"
                ? html`
                    <div className="whm-body">
                      <div className="whm-set-card">
                        <div className="whm-set-row">
                          <div>
                            <div className="whm-set-title">📌 首页工作区顶部常驻绿格子卡片</div>
                            <div className="whm-set-desc">开启后在首页任务卡上方展示一张紧凑的近半年 GitHub 绿格子，随时悬停预览，点击任意格子直达当天明细。</div>
                          </div>
                          <label className="whm-switch">
                            <input
                              type="checkbox"
                              checked=${Boolean(cfg.pin_home_card)}
                              onChange=${(e) =>
                                handlePatchConfig(
                                  { pin_home_card: Boolean(e.target.checked) },
                                  e.target.checked ? "📌 已置顶到首页工作区顶部" : "已取消首页常驻卡片"
                                )
                              }
                            />
                            <span className="whm-slider"></span>
                          </label>
                        </div>

                        <div className="whm-set-row">
                          <div>
                            <div className="whm-set-title">⌥ 自动全盘扫描本地 Git 代码提交</div>
                            <div className="whm-set-desc">
                              自动发现桌面、主目录与外接盘上的本地仓库（含全部分支并自动去重），点开每条提交都能看改动文件与当天历史会话。
                              ${data?.repos?.length ? ` 已统计 ${data.repos.length} 个仓库：${data.repos.join("、")}` : ""}
                            </div>
                          </div>
                          <label className="whm-switch">
                            <input
                              type="checkbox"
                              checked=${cfg.git_enabled !== false}
                              onChange=${(e) =>
                                handlePatchConfig({ git_enabled: Boolean(e.target.checked) }, "已更新 Git 扫描开关")
                              }
                            />
                            <span className="whm-slider"></span>
                          </label>
                        </div>

                        <div className="whm-set-row">
                          <div>
                            <div className="whm-set-title">👤 仅统计我本人的提交（过滤克隆开源库他人提交）</div>
                            <div className="whm-set-desc">
                              自动识别你的 Git 身份：${(cfg.detected_git_authors || []).join(" / ") || "未检测到"}；防止克隆的第三方开源项目混入他人提交记录。
                            </div>
                          </div>
                          <label className="whm-switch">
                            <input
                              type="checkbox"
                              checked=${cfg.git_only_mine !== false}
                              onChange=${(e) =>
                                handlePatchConfig(
                                  { git_only_mine: Boolean(e.target.checked) },
                                  e.target.checked ? "已开启仅统计本人提交" : "已切换为统计仓库全部提交"
                                )
                              }
                            />
                            <span className="whm-slider"></span>
                          </label>
                        </div>

                        <div className="whm-set-block">
                          <div className="whm-set-title">额外 Git 作者别名（可选，逗号分隔，如早期用过的用户名 ABC_dwx）</div>
                          <div style=${{ display: "flex", gap: "8px", alignItems: "center" }}>
                            <input
                              type="text"
                              className="whm-input"
                              placeholder="例如：ABC_dwx, mac"
                              value=${authorsDraft}
                              onInput=${(e) => setAuthorsDraft(e.target.value)}
                            />
                            <button
                              type="button"
                              className="whm-btn"
                              style=${{ flexShrink: 0 }}
                              onClick=${() =>
                                handlePatchConfig(
                                  {
                                    git_authors: authorsDraft
                                      .split(/[,，\n]/)
                                      .map((s) => s.trim())
                                      .filter(Boolean),
                                  },
                                  "已保存 Git 作者别名并重新扫描"
                                )
                              }
                            >
                              保存别名
                            </button>
                          </div>
                        </div>

                        <div className="whm-set-block">
                          <div className="whm-set-title">额外本地代码仓库路径（可选，每行一个）</div>
                          <textarea
                            className="whm-textarea"
                            rows="2"
                            placeholder="/path/to/your-project"
                            value=${reposDraft}
                            onInput=${(e) => setReposDraft(e.target.value)}
                          ></textarea>
                          <div>
                            <button
                              type="button"
                              className="whm-btn"
                              onClick=${() =>
                                handlePatchConfig(
                                  { git_repos: reposDraft.split("\n").map((s) => s.trim()).filter(Boolean) },
                                  "已保存额外仓库路径并重新扫描"
                                )
                              }
                            >
                              保存仓库路径
                            </button>
                          </div>
                        </div>
                      </div>

                      <div className="whm-set-card">
                        <div className="whm-set-title">📝 Notion「工程日报 · 问题解决流水」同步设置</div>
                        <div className="whm-set-desc">
                          当前已同步全量历史流水（上次同步：${cfg.notion_last_sync || "未同步"}）。后续既可以直接跟助理说「同步一下热力图」，也可以填入一次 Notion 集成令牌点按钮直连拉取。
                        </div>
                        <div className="whm-form-grid">
                          <div>
                            <label className="whm-lbl">Notion 集成令牌（仅存本机私有目录）</label>
                            <input
                              type="password"
                              className="whm-input"
                              placeholder=${cfg.has_notion_token ? `已保存：${cfg.notion_token_mask}（留空保持不变）` : "ntn_... 或 secret_..."}
                              value=${tokenDraft}
                              onInput=${(e) => setTokenDraft(e.target.value)}
                            />
                          </div>
                          <div>
                            <label className="whm-lbl">工程流水数据库 ID</label>
                            <input
                              type="text"
                              className="whm-input"
                              value=${dbIdDraft}
                              onInput=${(e) => setDbIdDraft(e.target.value)}
                            />
                          </div>
                        </div>
                        <div className="whm-set-acts">
                          <button
                            type="button"
                            className="whm-btn"
                            onClick=${async () => {
                              const patch = { notion_db_id: dbIdDraft.trim() };
                              if (tokenDraft.trim()) patch.notion_token = tokenDraft.trim();
                              await handlePatchConfig(patch, "✓ Notion 同步配置已保存");
                              setTokenDraft("");
                            }}
                          >
                            💾 保存配置
                          </button>
                          <button
                            type="button"
                            className="whm-btn is-primary"
                            disabled=${syncing}
                            onClick=${handlePullNotion}
                          >
                            ${syncing ? "正在拉取…" : "🔄 立即从 Notion 拉取"}
                          </button>
                        </div>
                      </div>
                    </div>
                  `
                : html`
                    <div className="whm-body">
                      <div className="whm-kpi-row">
                        <div className="whm-kpi">
                          <div className="whm-kpi-val">${summary.total ?? 0}</div>
                          <div className="whm-kpi-lbl">区间总产出</div>
                        </div>
                        <div className="whm-kpi">
                          <div className="whm-kpi-val">${summary.active_days ?? 0}<span className="whm-unit">天</span></div>
                          <div className="whm-kpi-lbl">活跃天数</div>
                        </div>
                        <div className="whm-kpi">
                          <div className="whm-kpi-val is-green">${summary.current_streak ?? 0}<span className="whm-unit">天</span></div>
                          <div className="whm-kpi-lbl">🔥 当前连续</div>
                        </div>
                        <div className="whm-kpi">
                          <div className="whm-kpi-val">${summary.today_count ?? 0}<span className="whm-unit">条</span></div>
                          <div className="whm-kpi-lbl">⚡ 今日记录</div>
                        </div>
                        <div className="whm-kpi">
                          <div className="whm-kpi-val">${summary.peak_count ?? 0}<span className="whm-unit">条</span></div>
                          <div className="whm-kpi-lbl">
                            🏆 单日峰值${summary.peak_date ? ` (${summary.peak_date.slice(5)})` : ""}
                          </div>
                        </div>
                      </div>

                      <div className="whm-toolbar">
                        <div className="whm-seg">
                          <button
                            type="button"
                            className=${source === "all" ? "is-active" : ""}
                            onClick=${() => {
                              setSource("all");
                              setShowAllDayItems(false);
                              loadHeatmap(weeks, "all");
                            }}
                          >
                            全部 (${totalAllSources})
                          </button>
                          <button
                            type="button"
                            className=${source === "notion" ? "is-active" : ""}
                            onClick=${() => {
                              setSource("notion");
                              setShowAllDayItems(false);
                              loadHeatmap(weeks, "notion");
                            }}
                          >
                            📝 Notion (${bySrc.notion || 0})
                          </button>
                          <button
                            type="button"
                            className=${source === "swarm" ? "is-active" : ""}
                            onClick=${() => {
                              setSource("swarm");
                              setShowAllDayItems(false);
                              loadHeatmap(weeks, "swarm");
                            }}
                          >
                            💬 历史会话 (${bySrc.swarm || 0})
                          </button>
                          <button
                            type="button"
                            className=${source === "git" ? "is-active" : ""}
                            onClick=${() => {
                              setSource("git");
                              setShowAllDayItems(false);
                              loadHeatmap(weeks, "git");
                            }}
                          >
                            ⌥ Git 提交 (${bySrc.git || 0})
                          </button>
                        </div>

                        <div className="whm-seg">
                          ${[
                            { w: 16, lbl: "16 周" },
                            { w: 26, lbl: "半年" },
                            { w: 52, lbl: "全年 52 周" },
                          ].map(
                            (opt) => html`
                              <button
                                key=${opt.w}
                                type="button"
                                className=${weeks === opt.w ? "is-active" : ""}
                                onClick=${() => {
                                  setWeeks(opt.w);
                                  loadHeatmap(opt.w, source);
                                }}
                              >
                                ${opt.lbl}
                              </button>
                            `
                          )}
                        </div>
                      </div>

                      <div
                        className=${`whm-graph-card is-w-${weeks}`}
                        style=${{ "--whm-weeks": matrix.cols.length || weeks }}
                        onMouseLeave=${hideHoverTip}
                      >
                        <div className="whm-graph-inner">
                          <div className="whm-graph-top">
                            <span className="whm-wd-spacer"></span>
                            <div className="whm-months">
                              ${matrix.monthMarks.map(
                                (m) => html`
                                  <span key=${`${m.col}-${m.label}`} className="whm-m-lbl" style=${{ gridColumn: m.col + 1 }}>
                                    ${m.label}
                                  </span>
                                `
                              )}
                            </div>
                          </div>

                          <div className="whm-graph-main">
                            <div className="whm-weekdays">
                              <span>一</span>
                              <span></span>
                              <span>三</span>
                              <span></span>
                              <span>五</span>
                              <span></span>
                              <span>日</span>
                            </div>
                            <div
                              className="whm-cols"
                              onMouseOver=${handleGridPointerOver}
                              onClick=${handleGridClick}
                            >
                              ${matrix.cols.map(
                                (week, wIdx) => html`
                                  <div key=${wIdx} className="whm-col">
                                    ${week.map((cell) =>
                                      cell.isFuture
                                        ? html`<span key=${cell.iso} className="whm-cell is-future"></span>`
                                        : html`
                                            <button
                                              key=${cell.iso}
                                              type="button"
                                              className=${`whm-cell ${selectedIso === cell.iso ? "is-selected" : ""}`}
                                              data-lv=${cell.level}
                                              data-iso=${cell.iso}
                                              aria-label=${`${cell.iso} ${cell.count} 条记录`}
                                            ></button>
                                          `
                                    )}
                                  </div>
                                `
                              )}
                            </div>
                          </div>
                        </div>

                        <div className="whm-legend-row">
                          <span className="whm-hint">点击任意绿格子查看当天完整明细，点会话或提交可直接阅读历史对话 · 最长连续 ${summary.longest_streak ?? 0} 天</span>
                          <div className="whm-legend">
                            <span>少</span>
                            <span className="whm-cell is-demo" data-lv="0"></span>
                            <span className="whm-cell is-demo" data-lv="1"></span>
                            <span className="whm-cell is-demo" data-lv="2"></span>
                            <span className="whm-cell is-demo" data-lv="3"></span>
                            <span className="whm-cell is-demo" data-lv="4"></span>
                            <span>多</span>
                          </div>
                        </div>
                      </div>

                      <div className="whm-detail-panel">
                        <div className="whm-detail-head">
                          <div className="whm-detail-title">
                            <span>📅 ${selectedIso || "请选择日期"}</span>
                            ${selectedIso ? html`<span className="whm-detail-wd">${weekdayLabel(selectedIso)}</span>` : null}
                            <span className="whm-detail-cnt">共 ${dayItems.length} 条记录</span>
                          </div>
                          <div className="whm-day-nav">
                            <button
                              type="button"
                              className="whm-mini-btn"
                              disabled=${!selectedIso || (data && selectedIso <= data.start_date)}
                              onClick=${() => selectedIso && handleSelectDay(shiftIsoDate(selectedIso, -1))}
                            >
                              ← 前一天
                            </button>
                            <button
                              type="button"
                              className="whm-mini-btn"
                              disabled=${!selectedIso || (data && selectedIso >= data.end_date)}
                              onClick=${() => selectedIso && handleSelectDay(shiftIsoDate(selectedIso, 1))}
                            >
                              后一天 →
                            </button>
                            ${data && selectedIso !== data.end_date
                              ? html`
                                  <button
                                    type="button"
                                    className="whm-mini-btn"
                                    onClick=${() => handleSelectDay(data.end_date)}
                                  >
                                    回到今天
                                  </button>
                                `
                              : null}
                          </div>
                        </div>

                        ${dayLoading
                          ? html`<div className="whm-empty">正在加载当天记录…</div>`
                          : dayItems.length === 0
                          ? html`
                              <div className="whm-empty">
                                这一天暂时没有符合当前筛选条件的记录，点上面其他绿色格子就能切换查看 ✨
                              </div>
                            `
                          : html`
                              <div className="whm-item-list">
                                ${visibleDayItems.map((it) => {
                                  const sm = SOURCE_META[it.source] || SOURCE_META.notion;
                                  const canOpenSession = it.source === "swarm" && it.session_id;
                                  const canOpenCommit = it.source === "git" && it.repo && it.hash;
                                  const onItemClick = () => {
                                    if (canOpenSession) openSessionViewer(it.session_kind, it.session_id);
                                    else if (canOpenCommit) openCommitViewer(it.repo, it.hash);
                                  };
                                  return html`
                                    <div
                                      key=${it.id}
                                      className=${`whm-item ${canOpenSession || canOpenCommit ? "is-clickable" : ""}`}
                                      onClick=${onItemClick}
                                    >
                                      <div className="whm-item-top">
                                        <div className="whm-item-badges">
                                          <span className=${`whm-badge ${sm.cls}`}>${sm.icon} ${sm.short}</span>
                                          ${it.tag ? html`<span className="whm-tag">${it.tag}</span>` : null}
                                          ${it.status && !["commit", "active", "archived"].includes(it.status)
                                            ? html`<span className="whm-tag is-soft">${it.status}</span>`
                                            : null}
                                          ${it.time ? html`<span className="whm-time">${it.time}</span>` : null}
                                        </div>
                                        <div className="whm-item-act" onClick=${(e) => e.stopPropagation()}>
                                          ${it.url
                                            ? html`
                                                <a
                                                  href=${it.url}
                                                  target="_blank"
                                                  rel="noreferrer"
                                                  className="whm-link-btn"
                                                >
                                                  ↗ 打开 Notion
                                                </a>
                                              `
                                            : canOpenSession
                                              ? html`
                                                  <button
                                                    type="button"
                                                    className="whm-link-btn"
                                                    onClick=${() => openSessionViewer(it.session_kind, it.session_id)}
                                                  >
                                                    💬 查看对话
                                                  </button>
                                                `
                                              : canOpenCommit
                                                ? html`
                                                    <button
                                                      type="button"
                                                      className="whm-link-btn"
                                                      onClick=${() => openCommitViewer(it.repo, it.hash)}
                                                    >
                                                      🔍 改动与会话
                                                    </button>
                                                  `
                                                : null}
                                        </div>
                                      </div>
                                      <div className="whm-item-title">${it.title}</div>
                                      ${it.summary ? html`<div className="whm-item-summary">${it.summary}</div>` : null}
                                    </div>
                                  `;
                                })}
                              </div>
                              ${dayItems.length > 10
                                ? html`
                                    <button
                                      type="button"
                                      className="whm-expand-btn"
                                      onClick=${() => setShowAllDayItems((v) => !v)}
                                    >
                                      ${showAllDayItems ? "收起部分记录 ↑" : `展开全部 ${dayItems.length} 条记录（还有 ${dayItems.length - 10} 条）↓`}
                                    </button>
                                  `
                                : null}
                            `}
                      </div>
                    </div>
                  `}
        </div>
      </div>

      <div ref=${tipRef} className="whm-float-tip" style=${{ display: "none" }}></div>
    <//>
  `;
}

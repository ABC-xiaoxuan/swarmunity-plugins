// Swarmunity Plugin: Git Branch Badge (git-branch-badge) v1.0.0
// Zero-build native ESM. Yields cleanly when data/custom_ui/ handles branch rendering
// (`window.__SW_CUSTOM_UI_GIT_BRANCH__ === true`), and operates standalone otherwise.

const PLUGIN_ID = "git-branch-badge";
const REFRESH_INTERVAL_MS = 20000;
const COPIED_RESET_MS = 1200;

const SVG_NS = "http://www.w3.org/2000/svg";

function createBranchSvg() {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "1.55");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  svg.classList.add("gbb-ico");
  svg.innerHTML =
    '<circle cx="4.5" cy="3.5" r="1.6"/>' +
    '<circle cx="11.5" cy="5" r="1.6"/>' +
    '<circle cx="4.5" cy="12.5" r="1.6"/>' +
    '<path d="M4.5 5.1v5.8"/>' +
    '<path d="M11.5 6.6c0 2.6-2 3.4-7 3.4"/>';
  return svg;
}

function createCheckSvg() {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "1.8");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  svg.classList.add("gbb-ico");
  svg.innerHTML = '<path d="M3.2 8.4l3.1 3.1 6.5-6.8"/>';
  return svg;
}

function copyTextSilently(text) {
  const s = String(text || "");
  if (!s) return;
  if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
    navigator.clipboard.writeText(s).catch(() => fallbackCopy(s));
    return;
  }
  fallbackCopy(s);
}

function fallbackCopy(s) {
  try {
    const ta = document.createElement("textarea");
    ta.value = s;
    ta.setAttribute("readonly", "readonly");
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    ta.style.pointerEvents = "none";
    document.body.appendChild(ta);
    ta.select();
    document.execCommand("copy");
    document.body.removeChild(ta);
  } catch (_) {}
}

function normalizeCwdKey(raw) {
  return String(raw || "").trim();
}

function variantForInfo(info) {
  if (!info || !info.is_git || !info.branch) return "";
  if (info.detached) return "detached";
  if (info.is_default) return "default";
  return "feature";
}

function labelForInfo(info) {
  if (!info || !info.is_git || !info.branch) return "";
  return info.detached ? `@${info.branch}` : info.branch;
}

function titleForInfo(info, copyable) {
  if (!info || !info.is_git || !info.branch) return "";
  const parts = [];
  if (info.detached) parts.push(`Detached HEAD (${info.branch})`);
  else parts.push(`Git 分支：${info.branch}`);
  if (info.is_worktree) parts.push("worktree");
  if (copyable) parts.push("点击复制分支名");
  return parts.join(" · ");
}

// Shared module runtime so Overlay can feed snapshot/selectedWorkId into the standalone renderer.
let _runtime = null;

function createStandaloneRuntime(sdk) {
  let active = true;
  let yielded = false;
  let flushRaf = 0;
  let fetchDebounce = 0;
  let pollTimer = 0;
  let lastFetchTs = 0;
  let inFlight = false;

  const branchCache = new Map(); // trimmedCwd -> info
  const pendingFetch = new Set(); // trimmedCwd
  let snapshotItems = [];
  let selectedWorkId = null;
  let lastSelectedCwd = "";

  const isTakenOver = () => Boolean(typeof window !== "undefined" && window.__SW_CUSTOM_UI_GIT_BRANCH__);

  async function postResolve(paths, force = false) {
    if (!active || yielded || isTakenOver()) return;
    const unique = [];
    const seen = new Set();
    for (const p of paths) {
      const k = normalizeCwdKey(p);
      if (!k || seen.has(k)) continue;
      seen.add(k);
      unique.push(k);
      if (unique.length >= 128) break;
    }
    if (!unique.length) return;

    try {
      let data = null;
      if (sdk && typeof sdk.pluginApi === "function") {
        data = await sdk.pluginApi("/resolve", {
          method: "POST",
          body: JSON.stringify({ paths: unique, force: Boolean(force) }),
        });
      } else {
        const res = await fetch(`./api/plugin-api/${PLUGIN_ID}/resolve`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ paths: unique, force: Boolean(force) }),
        });
        if (!res.ok) return;
        data = await res.json();
      }
      if (!active || yielded || isTakenOver()) return;
      const branches = data?.branches;
      if (!branches || typeof branches !== "object") return;
      let changed = false;
      for (const [rawKey, info] of Object.entries(branches)) {
        const key = normalizeCwdKey(rawKey);
        if (!key || !info || typeof info !== "object") continue;
        const prev = branchCache.get(key);
        if (
          !prev ||
          prev.is_git !== info.is_git ||
          prev.branch !== info.branch ||
          prev.detached !== info.detached ||
          prev.is_worktree !== info.is_worktree ||
          prev.is_default !== info.is_default
        ) {
          branchCache.set(key, info);
          changed = true;
        }
      }
      lastFetchTs = Date.now();
      if (changed) scheduleRender();
    } catch (_) {
      // Silent fail so network blips never spam console
    }
  }

  function queueCwdFetch(cwd) {
    const k = normalizeCwdKey(cwd);
    if (!k || branchCache.has(k)) return;
    pendingFetch.add(k);
    if (!fetchDebounce) {
      fetchDebounce = window.setTimeout(() => {
        fetchDebounce = 0;
        const batch = Array.from(pendingFetch);
        pendingFetch.clear();
        if (batch.length) postResolve(batch, false);
      }, 24);
    }
  }

  function collectActiveCwds() {
    const out = new Set();
    for (let i = 0; i < snapshotItems.length; i++) {
      const k = normalizeCwdKey(snapshotItems[i]?.cwd);
      if (k) out.add(k);
    }
    const chips = document.querySelectorAll(".work-card .card-meta-tags .tag-chip.mono, .drawer .drawer-badges .tag-chip.mono");
    for (let i = 0; i < chips.length; i++) {
      const k = normalizeCwdKey(chips[i].textContent);
      if (k && (k.includes("/") || k.includes("\\"))) out.add(k);
    }
    return Array.from(out);
  }

  async function refreshAllVisible(force = false) {
    if (!active || yielded || isTakenOver()) return;
    if (document.visibilityState === "hidden") return;
    if (inFlight && !force) return;
    const cwds = collectActiveCwds();
    if (!cwds.length) return;
    inFlight = true;
    try {
      await postResolve(cwds, force);
    } finally {
      inFlight = false;
    }
  }

  function upsertBadge(container, cwd, { copyable = false, mode = "card" } = {}) {
    const key = normalizeCwdKey(cwd);
    const info = key ? branchCache.get(key) : null;
    const existing = container.querySelector(":scope > .gbb-branch-badge");

    if (!info || !info.is_git || !info.branch) {
      if (existing) existing.remove();
      if (key && !branchCache.has(key)) queueCwdFetch(key);
      return;
    }

    const label = labelForInfo(info);
    const variant = variantForInfo(info);
    const wt = info.is_worktree ? "1" : "0";
    const sig = `${mode}|${label}|${variant}|${wt}|${copyable ? "1" : "0"}`;

    let badge = existing;
    if (!badge) {
      badge = document.createElement(copyable ? "button" : "span");
      if (copyable) badge.type = "button";
      badge.className = "gbb-branch-badge";
      badge.appendChild(createBranchSvg());
      const txt = document.createElement("span");
      txt.className = "gbb-branch-txt";
      badge.appendChild(txt);
      if (copyable) {
        badge.addEventListener("click", (e) => {
          e.stopPropagation();
          e.preventDefault();
          const bName = badge.dataset.gbbBranch || "";
          if (!bName) return;
          copyTextSilently(bName);
          badge.dataset.copied = "1";
          const txtEl = badge.querySelector(".gbb-branch-txt");
          const oldSvg = badge.querySelector(".gbb-ico");
          if (oldSvg) oldSvg.replaceWith(createCheckSvg());
          if (txtEl) txtEl.textContent = "已复制";
          const prevTimer = Number(badge.dataset.copyTimer || 0);
          if (prevTimer) clearTimeout(prevTimer);
          const tid = window.setTimeout(() => {
            if (!badge.isConnected) return;
            delete badge.dataset.copied;
            delete badge.dataset.copyTimer;
            const curSvg = badge.querySelector(".gbb-ico");
            if (curSvg) curSvg.replaceWith(createBranchSvg());
            const t = badge.querySelector(".gbb-branch-txt");
            if (t) t.textContent = badge.dataset.gbbLabel || "";
          }, COPIED_RESET_MS);
          badge.dataset.copyTimer = String(tid);
        });
      }
      container.appendChild(badge);
    }

    if (badge.dataset.gbbSig === sig) return;
    badge.dataset.gbbSig = sig;
    badge.dataset.gbbBranch = info.branch;
    badge.dataset.gbbLabel = label;
    badge.dataset.gbbVariant = variant;
    badge.dataset.gbbWorktree = wt;
    badge.classList.toggle("is-drawer", mode === "drawer");
    badge.classList.toggle("is-mobile-card", mode === "mobile-card");
    badge.classList.toggle("is-mobile-header", mode === "mobile-header");
    badge.setAttribute("title", titleForInfo(info, copyable));
    if (copyable) badge.setAttribute("aria-label", `复制 Git 分支 ${info.branch}`);
    if (badge.dataset.copied !== "1") {
      const txtEl = badge.querySelector(".gbb-branch-txt");
      if (txtEl) txtEl.textContent = label;
    }
  }

  function buildMobileItemLookup() {
    const map = new Map();
    for (let i = 0; i < snapshotItems.length; i++) {
      const it = snapshotItems[i];
      if (!it || !it.cwd) continue;
      const k = `${String(it.title || "").trim()}\0${String(it.project || "").trim()}`;
      if (!map.has(k)) map.set(k, it.cwd);
    }
    return map;
  }

  function renderAll() {
    flushRaf = 0;
    if (!active || yielded || isTakenOver()) {
      if (isTakenOver()) yieldToCustomUi();
      return;
    }

    // 1. Desktop work cards
    const cards = document.querySelectorAll(".work-card");
    for (let i = 0; i < cards.length; i++) {
      const tags = cards[i].querySelector(".card-meta-tags");
      if (!tags) continue;
      const chip = tags.querySelector(".tag-chip.mono");
      if (!chip) {
        const old = tags.querySelector(":scope > .gbb-branch-badge");
        if (old) old.remove();
        continue;
      }
      upsertBadge(tags, chip.textContent, { copyable: false, mode: "card" });
    }

    // 2. Desktop session drawer
    const drawerBadges = document.querySelectorAll(".drawer:not(.chat-drawer) .drawer-badges");
    for (let i = 0; i < drawerBadges.length; i++) {
      const box = drawerBadges[i];
      const chip = box.querySelector(".tag-chip.mono");
      if (!chip) {
        const old = box.querySelector(":scope > .gbb-branch-badge");
        if (old) old.remove();
        continue;
      }
      const cwd = normalizeCwdKey(chip.textContent);
      if (cwd && cwd !== lastSelectedCwd) {
        lastSelectedCwd = cwd;
        postResolve([cwd], true);
      }
      upsertBadge(box, cwd, { copyable: true, mode: "drawer" });
    }
    if (!drawerBadges.length && !selectedWorkId) {
      lastSelectedCwd = "";
    }

    // 3. Mobile inbox list rows
    const mobileRows = document.querySelectorAll(".m-inbox-row:not(.is-external-collab)");
    if (mobileRows.length && snapshotItems.length) {
      const lookup = buildMobileItemLookup();
      for (let i = 0; i < mobileRows.length; i++) {
        const row = mobileRows[i];
        const meta = row.querySelector(".m-inbox-meta");
        if (!meta) continue;
        const title = (row.querySelector(".m-inbox-title")?.textContent || "").trim();
        const proj = (row.querySelector(".m-proj-name")?.textContent || "").trim();
        const cwd = lookup.get(`${title}\0${proj}`) || "";
        upsertBadge(meta, cwd, { copyable: false, mode: "mobile-card" });
      }
    }

    // 4. Mobile session detail header
    const mSub = document.querySelector(".m-chat-header .m-chat-sub");
    if (mSub && selectedWorkId && snapshotItems.length) {
      const sel = snapshotItems.find((x) => x && x.work_id === selectedWorkId);
      const cwd = normalizeCwdKey(sel?.cwd);
      upsertBadge(mSub, cwd, { copyable: true, mode: "mobile-header" });
    }
  }

  function scheduleRender() {
    if (!active || yielded || flushRaf) return;
    flushRaf = requestAnimationFrame(renderAll);
  }

  function startPoll() {
    if (pollTimer || !active || yielded) return;
    pollTimer = window.setInterval(() => {
      if (document.visibilityState === "visible") {
        refreshAllVisible(false);
      }
    }, REFRESH_INTERVAL_MS);
  }

  function stopPoll() {
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = 0;
    }
  }

  const onVisibility = () => {
    if (!active || yielded) return;
    if (document.visibilityState === "hidden") {
      stopPoll();
    } else {
      startPoll();
      if (Date.now() - lastFetchTs >= REFRESH_INTERVAL_MS) {
        refreshAllVisible(false);
      }
    }
  };

  const rootEl = document.getElementById("root") || document.body;
  const observer = new MutationObserver((mutations) => {
    if (!active || yielded) return;
    for (let i = 0; i < mutations.length; i++) {
      const m = mutations[i];
      if (!m.addedNodes.length) continue;
      for (let j = 0; j < m.addedNodes.length; j++) {
        const node = m.addedNodes[j];
        if (node.nodeType !== Node.ELEMENT_NODE) continue;
        if (node.classList?.contains("gbb-branch-badge")) continue;
        if (
          node.classList?.contains("work-card") ||
          node.classList?.contains("drawer") ||
          node.classList?.contains("m-inbox-row") ||
          node.classList?.contains("m-screen") ||
          node.classList?.contains("work-grid") ||
          node.classList?.contains("m-inbox-list") ||
          node.querySelector?.(".work-card, .drawer-badges, .m-inbox-row, .m-chat-sub")
        ) {
          scheduleRender();
          return;
        }
      }
    }
  });

  function clearAllDomBadges() {
    document.querySelectorAll(".gbb-branch-badge").forEach((el) => el.remove());
  }

  function yieldToCustomUi() {
    if (yielded) return;
    yielded = true;
    observer.disconnect();
    stopPoll();
    if (flushRaf) {
      cancelAnimationFrame(flushRaf);
      flushRaf = 0;
    }
    if (fetchDebounce) {
      clearTimeout(fetchDebounce);
      fetchDebounce = 0;
    }
    clearAllDomBadges();
  }

  const onTakeover = () => yieldToCustomUi();
  window.addEventListener("sw-custom-ui-git-branch-takeover", onTakeover);
  document.addEventListener("visibilitychange", onVisibility);

  if (isTakenOver()) {
    yielded = true;
  } else {
    observer.observe(rootEl, { childList: true, subtree: true });
    startPoll();
    scheduleRender();
    refreshAllVisible(false);
  }

  return {
    updateFromApp(snapshot, nextSelectedWorkId) {
      if (!active || yielded) return;
      if (isTakenOver()) {
        yieldToCustomUi();
        return;
      }
      snapshotItems = Array.isArray(snapshot?.items) ? snapshot.items : [];
      const prevSel = selectedWorkId;
      selectedWorkId = nextSelectedWorkId || null;

      const missing = [];
      for (let i = 0; i < snapshotItems.length; i++) {
        const k = normalizeCwdKey(snapshotItems[i]?.cwd);
        if (k && !branchCache.has(k)) missing.push(k);
      }
      if (missing.length) postResolve(missing, false);

      if (selectedWorkId && selectedWorkId !== prevSel) {
        const sel = snapshotItems.find((x) => x && x.work_id === selectedWorkId);
        const selCwd = normalizeCwdKey(sel?.cwd);
        if (selCwd) {
          lastSelectedCwd = selCwd;
          postResolve([selCwd], true);
        }
      }
      scheduleRender();
    },
    destroy() {
      active = false;
      yieldToCustomUi();
      window.removeEventListener("sw-custom-ui-git-branch-takeover", onTakeover);
      document.removeEventListener("visibilitychange", onVisibility);
    },
  };
}

export function init(sdk) {
  if (_runtime) {
    _runtime.destroy();
    _runtime = null;
  }
  if (typeof window !== "undefined" && window.__SW_CUSTOM_UI_GIT_BRANCH__) {
    return () => {};
  }
  _runtime = createStandaloneRuntime(sdk);
  return () => {
    if (_runtime) {
      _runtime.destroy();
      _runtime = null;
    }
  };
}

export function Overlay({ sdk, snapshot, selectedWorkId }) {
  const { useEffect } = sdk;
  useEffect(() => {
    if (typeof window !== "undefined" && window.__SW_CUSTOM_UI_GIT_BRANCH__) return;
    _runtime?.updateFromApp(snapshot, selectedWorkId);
  }, [snapshot, selectedWorkId]);
  return null;
}

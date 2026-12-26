// Swarmunity 社区插件：背景壁纸工坊 (wallpaper-studio) v1.0.0（零构建原生 ESM）

const PLUGIN_ID = "wallpaper-studio";
const MAX_UPLOAD_BYTES = 16 * 1024 * 1024;
const ALLOWED_EXT_RE = /\.(png|jpe?g|webp|gif)$/i;

const FALLBACK_PRESETS = [
  {
    id: "deep-sea-stars",
    name: "深海星澜",
    subtitle: "静谧深海 · 星云微光",
    tone: "dark",
    accent: "#56b4ff",
    background:
      "radial-gradient(ellipse 68% 58% at 18% 20%, rgba(56, 189, 248, 0.34) 0%, transparent 62%)," +
      "radial-gradient(ellipse 56% 52% at 82% 18%, rgba(99, 102, 241, 0.32) 0%, transparent 60%)," +
      "radial-gradient(ellipse 64% 48% at 72% 84%, rgba(20, 184, 166, 0.24) 0%, transparent 62%)," +
      "linear-gradient(140deg, #040915 0%, #09172e 42%, #0b2240 74%, #061020 100%)",
  },
  {
    id: "warm-jade-mist",
    name: "暖玉晨雾",
    subtitle: "温润青玉 · 晨曦柔雾",
    tone: "light",
    accent: "#d99b43",
    background:
      "radial-gradient(ellipse 66% 54% at 16% 20%, rgba(247, 204, 134, 0.44) 0%, transparent 62%)," +
      "radial-gradient(ellipse 58% 54% at 84% 24%, rgba(125, 198, 178, 0.36) 0%, transparent 64%)," +
      "radial-gradient(ellipse 70% 52% at 54% 88%, rgba(226, 190, 152, 0.34) 0%, transparent 66%)," +
      "linear-gradient(135deg, #efe7d8 0%, #e4ebe5 46%, #f3ece0 78%, #dde6e0 100%)",
  },
  {
    id: "twilight-violet",
    name: "暮光紫霞",
    subtitle: "暮色紫韵 · 鎏金晚霞",
    tone: "dark",
    accent: "#e879f9",
    background:
      "radial-gradient(ellipse 62% 52% at 22% 18%, rgba(244, 114, 182, 0.34) 0%, transparent 62%)," +
      "radial-gradient(ellipse 64% 56% at 80% 24%, rgba(168, 85, 247, 0.38) 0%, transparent 62%)," +
      "radial-gradient(ellipse 68% 48% at 52% 88%, rgba(251, 146, 60, 0.28) 0%, transparent 64%)," +
      "linear-gradient(145deg, #12081f 0%, #24113a 42%, #331942 74%, #180b24 100%)",
  },
  {
    id: "bamboo-shadow",
    name: "竹林暗香",
    subtitle: "幽篁翠影 · 墨韵清风",
    tone: "dark",
    accent: "#34d399",
    background:
      "radial-gradient(ellipse 60% 56% at 20% 24%, rgba(52, 211, 153, 0.28) 0%, transparent 64%)," +
      "radial-gradient(ellipse 58% 52% at 80% 74%, rgba(16, 185, 129, 0.24) 0%, transparent 62%)," +
      "radial-gradient(ellipse 52% 46% at 72% 16%, rgba(217, 178, 102, 0.16) 0%, transparent 58%)," +
      "linear-gradient(148deg, #061310 0%, #0c241d 46%, #102e25 76%, #071612 100%)",
  },
  {
    id: "aurora-pine",
    name: "极光松影",
    subtitle: "极地翠幕 · 霜林星夜",
    tone: "dark",
    accent: "#2dd4bf",
    background:
      "radial-gradient(ellipse 84% 42% at 32% 16%, rgba(45, 212, 191, 0.38) 0%, transparent 64%)," +
      "radial-gradient(ellipse 72% 40% at 74% 28%, rgba(56, 189, 248, 0.30) 0%, transparent 62%)," +
      "radial-gradient(ellipse 58% 44% at 56% 10%, rgba(167, 139, 250, 0.26) 0%, transparent 60%)," +
      "radial-gradient(ellipse 90% 42% at 50% 94%, rgba(6, 78, 59, 0.42) 0%, transparent 68%)," +
      "linear-gradient(160deg, #040d14 0%, #071e26 48%, #0a1f24 78%, #040b10 100%)",
  },
  {
    id: "cyber-midnight",
    name: "赛博午夜",
    subtitle: "电弧霓虹 · 暗夜流光",
    tone: "dark",
    accent: "#38bdf8",
    background:
      "radial-gradient(ellipse 56% 48% at 16% 80%, rgba(236, 72, 153, 0.34) 0%, transparent 62%)," +
      "radial-gradient(ellipse 60% 52% at 86% 22%, rgba(34, 211, 238, 0.34) 0%, transparent 60%)," +
      "radial-gradient(ellipse 52% 48% at 50% 50%, rgba(99, 102, 241, 0.24) 0%, transparent 62%)," +
      "linear-gradient(135deg, #070712 0%, #101028 45%, #160c28 76%, #070812 100%)",
  },
];

const DEFAULT_CONFIG = {
  source_type: "none",
  preset_id: "deep-sea-stars",
  uploaded_file: "",
  custom_url: "",
  fit: "cover",
  scrim_opacity: 0.32,
  blur_px: 2,
  card_glass: 0.52,
  brightness: 0.92,
  hide_in_undercover: true,
};

let _sdk = null;
let _openModal = null;
let _stageEl = null;
let _mediaEl = null;
let _imgEl = null;
let _scrimEl = null;
let _observer = null;
let _saveTimer = null;
let _pendingPatch = null;
let _imgLoadError = "";

const _state = {
  config: { ...DEFAULT_CONFIG },
  presets: FALLBACK_PRESETS,
  wallpapers: [],
  loaded: false,
  saving: false,
  uploading: false,
  error: "",
};

const _listeners = new Set();

function notifyListeners() {
  const snap = {
    ..._state,
    config: { ..._state.config },
    presets: _state.presets,
    wallpapers: _state.wallpapers,
    imgLoadError: _imgLoadError,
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

function clamp(v, lo, hi) {
  const n = Number(v);
  if (Number.isNaN(n)) return lo;
  return Math.max(lo, Math.min(hi, n));
}

function fmtSize(bytes) {
  const n = Number(bytes || 0);
  if (n >= 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  if (n >= 1024) return `${Math.round(n / 1024)} KB`;
  return `${n} B`;
}

function resolveFileUrl(filename) {
  if (!filename) return "";
  const apiPath = `/api/plugin-api/${PLUGIN_ID}/file/${encodeURIComponent(filename)}`;
  return _sdk && typeof _sdk.appUrl === "function" ? _sdk.appUrl(apiPath) : apiPath;
}

function resolveApiUrl(subpath) {
  const clean = String(subpath || "").startsWith("/") ? subpath : `/${subpath}`;
  const full = `/api/plugin-api/${PLUGIN_ID}${clean}`;
  return _sdk && typeof _sdk.appUrl === "function" ? _sdk.appUrl(full) : full;
}

function findPreset(presetId) {
  const list = Array.isArray(_state.presets) && _state.presets.length ? _state.presets : FALLBACK_PRESETS;
  return list.find((p) => p.id === presetId) || list[0];
}

function ensureStageDom() {
  if (typeof document === "undefined" || !document.body) return null;
  if (_stageEl && document.body.contains(_stageEl)) return _stageEl;

  const existing = document.getElementById("wp-studio-stage");
  if (existing) existing.remove();

  const stage = document.createElement("div");
  stage.id = "wp-studio-stage";
  stage.className = "wp-studio-stage";
  stage.setAttribute("aria-hidden", "true");

  const media = document.createElement("div");
  media.className = "wp-studio-media";

  const img = document.createElement("img");
  img.className = "wp-studio-img";
  img.alt = "";
  img.decoding = "async";
  img.addEventListener("load", () => {
    if (_imgLoadError) {
      _imgLoadError = "";
      notifyListeners();
    }
  });
  img.addEventListener("error", () => {
    if (img.getAttribute("src")) {
      _imgLoadError = "图片加载失败，请检查链接是否可访问或是否允许跨站引用";
      notifyListeners();
    }
  });
  media.appendChild(img);

  const grain = document.createElement("div");
  grain.className = "wp-studio-grain";

  const scrim = document.createElement("div");
  scrim.className = "wp-studio-scrim";

  stage.appendChild(media);
  stage.appendChild(grain);
  stage.appendChild(scrim);

  document.body.insertBefore(stage, document.body.firstChild);
  _stageEl = stage;
  _mediaEl = media;
  _imgEl = img;
  _scrimEl = scrim;
  return stage;
}

function clearDomEffects() {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  root.classList.remove("wp-studio-active");
  root.removeAttribute("data-wp-hide-undercover");
  const props = [
    "--wp-blur",
    "--wp-scale",
    "--wp-brightness",
    "--wp-scrim",
    "--wp-glass",
    "--wp-card-blur",
    "--wp-card-alpha-dark",
    "--wp-card-alpha-light",
    "--wp-elev-alpha-dark",
    "--wp-elev-alpha-light",
    "--wp-subtle-alpha-dark",
    "--wp-subtle-alpha-light",
  ];
  for (const p of props) root.style.removeProperty(p);
  if (_imgEl) {
    _imgEl.removeAttribute("src");
    _imgEl.style.display = "none";
  }
  if (_stageEl) {
    _stageEl.classList.remove("is-visible", "is-preset", "is-contain");
    if (_stageEl.parentNode) _stageEl.parentNode.removeChild(_stageEl);
  }
  _stageEl = null;
  _mediaEl = null;
  _imgEl = null;
  _scrimEl = null;
}

function applyWallpaperToDom() {
  if (typeof document === "undefined") return;
  const cfg = _state.config || DEFAULT_CONFIG;
  const root = document.documentElement;
  const isUndercover = root.getAttribute("data-undercover") === "1";
  const hideInUndercover = cfg.hide_in_undercover !== false;
  root.setAttribute("data-wp-hide-undercover", hideInUndercover ? "1" : "0");

  const hasValidSource =
    cfg.source_type === "preset" ||
    (cfg.source_type === "uploaded" && Boolean(cfg.uploaded_file)) ||
    (cfg.source_type === "url" && Boolean(cfg.custom_url));

  if (!hasValidSource || (isUndercover && hideInUndercover)) {
    clearDomEffects();
    return;
  }

  ensureStageDom();
  if (!_stageEl || !_mediaEl || !_imgEl) return;

  const blurPx = Math.round(clamp(cfg.blur_px ?? 2, 0, 24));
  const brightness = clamp(cfg.brightness ?? 0.92, 0.4, 1.3);
  const scrim = clamp(cfg.scrim_opacity ?? 0.32, 0, 0.9);
  const glass = clamp(cfg.card_glass ?? 0.52, 0, 1);
  const fit = cfg.fit === "contain" ? "contain" : "cover";

  const scale = fit === "contain" && cfg.source_type !== "preset" ? 1 : 1 + blurPx * 0.0065;
  const cardBlur = Math.round(glass * 18);
  const cardAlphaDark = (0.95 - glass * 0.50).toFixed(3);
  const cardAlphaLight = (0.96 - glass * 0.44).toFixed(3);
  const elevAlphaDark = (0.96 - glass * 0.34).toFixed(3);
  const elevAlphaLight = (0.97 - glass * 0.30).toFixed(3);
  const subtleAlphaDark = (0.92 - glass * 0.44).toFixed(3);
  const subtleAlphaLight = (0.94 - glass * 0.38).toFixed(3);

  root.style.setProperty("--wp-blur", `${blurPx}px`);
  root.style.setProperty("--wp-scale", scale.toFixed(4));
  root.style.setProperty("--wp-brightness", brightness.toFixed(2));
  root.style.setProperty("--wp-scrim", scrim.toFixed(2));
  root.style.setProperty("--wp-glass", glass.toFixed(2));
  root.style.setProperty("--wp-card-blur", `${cardBlur}px`);
  root.style.setProperty("--wp-card-alpha-dark", cardAlphaDark);
  root.style.setProperty("--wp-card-alpha-light", cardAlphaLight);
  root.style.setProperty("--wp-elev-alpha-dark", elevAlphaDark);
  root.style.setProperty("--wp-elev-alpha-light", elevAlphaLight);
  root.style.setProperty("--wp-subtle-alpha-dark", subtleAlphaDark);
  root.style.setProperty("--wp-subtle-alpha-light", subtleAlphaLight);

  if (cfg.source_type === "preset") {
    const preset = findPreset(cfg.preset_id);
    _imgLoadError = "";
    _imgEl.removeAttribute("src");
    _imgEl.style.display = "none";
    _mediaEl.style.background = preset.background;
    _stageEl.classList.add("is-preset");
    _stageEl.classList.remove("is-contain");
  } else {
    const targetSrc = cfg.source_type === "uploaded" ? resolveFileUrl(cfg.uploaded_file) : cfg.custom_url;
    _mediaEl.style.background = "var(--bg)";
    _stageEl.classList.remove("is-preset");
    _stageEl.classList.toggle("is-contain", fit === "contain");
    _imgEl.style.display = "block";
    _imgEl.style.objectFit = fit;
    if (_imgEl.getAttribute("src") !== targetSrc) {
      _imgLoadError = "";
      _imgEl.setAttribute("src", targetSrc);
    }
  }

  root.classList.add("wp-studio-active");
  _stageEl.classList.add("is-visible");
}

function applyServerState(data) {
  if (!data || typeof data !== "object") return;
  if (data.config && typeof data.config === "object") {
    _state.config = { ...DEFAULT_CONFIG, ...data.config };
  }
  if (Array.isArray(data.presets) && data.presets.length) {
    _state.presets = data.presets;
  }
  if (Array.isArray(data.wallpapers)) {
    _state.wallpapers = data.wallpapers;
  }
  _state.loaded = true;
  _state.error = "";
  applyWallpaperToDom();
  notifyListeners();
}

async function fetchConfig() {
  if (!_sdk) return null;
  try {
    const data = await _sdk.pluginApi("/config");
    applyServerState(data);
    return data;
  } catch (err) {
    _state.error = err?.message || "读取壁纸配置失败";
    notifyListeners();
    return null;
  }
}

async function commitPatchNow(patch) {
  if (!_sdk || !patch) return null;
  _state.saving = true;
  notifyListeners();
  try {
    const data = await _sdk.pluginApi("/config", {
      method: "PATCH",
      body: JSON.stringify(patch),
    });
    applyServerState(data);
    return data;
  } catch (err) {
    _state.error = err?.message || "保存壁纸配置失败";
    notifyListeners();
    throw err;
  } finally {
    _state.saving = false;
    notifyListeners();
  }
}

function updateConfigLive(patch, { debounceMs = 0 } = {}) {
  _state.config = { ..._state.config, ...patch };
  applyWallpaperToDom();
  notifyListeners();

  if (debounceMs > 0) {
    _pendingPatch = { ...(_pendingPatch || {}), ...patch };
    if (_saveTimer) clearTimeout(_saveTimer);
    _saveTimer = setTimeout(() => {
      const payload = _pendingPatch;
      _pendingPatch = null;
      _saveTimer = null;
      commitPatchNow(payload).catch(() => {});
    }, debounceMs);
    return Promise.resolve(null);
  }

  if (_saveTimer) {
    clearTimeout(_saveTimer);
    _saveTimer = null;
  }
  const merged = { ...(_pendingPatch || {}), ...patch };
  _pendingPatch = null;
  return commitPatchNow(merged);
}

async function uploadWallpaperFile(file) {
  if (!file) throw new Error("请选择要上传的图片");
  if (file.size > MAX_UPLOAD_BYTES) {
    throw new Error("图片超过 16MB 上限，请压缩后再上传");
  }
  const typeOk = /^image\/(png|jpeg|webp|gif)$/i.test(file.type || "");
  const nameOk = ALLOWED_EXT_RE.test(file.name || "");
  if (!typeOk && !nameOk) {
    throw new Error("仅支持 PNG / JPG / JPEG / WEBP / GIF 格式图片");
  }

  _state.uploading = true;
  _state.error = "";
  notifyListeners();
  try {
    const url = resolveApiUrl(
      `/upload?filename=${encodeURIComponent(file.name || "wallpaper.png")}&auto_apply=1`
    );
    const resp = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": file.type || "application/octet-stream",
        "X-Filename": encodeURIComponent(file.name || "wallpaper.png"),
      },
      body: file,
    });
    if (!resp.ok) {
      let msg = `上传失败 (HTTP ${resp.status})`;
      try {
        const j = await resp.json();
        if (j?.detail) msg = j.detail;
      } catch (_) {}
      throw new Error(msg);
    }
    const data = await resp.json();
    applyServerState(data);
    return data;
  } finally {
    _state.uploading = false;
    notifyListeners();
  }
}

async function deleteWallpaperFile(filename) {
  if (!_sdk || !filename) return null;
  const data = await _sdk.pluginApi(`/file/${encodeURIComponent(filename)}`, {
    method: "DELETE",
  });
  applyServerState(data);
  return data;
}

async function resetWallpaperConfig() {
  if (!_sdk) return null;
  if (_saveTimer) {
    clearTimeout(_saveTimer);
    _saveTimer = null;
    _pendingPatch = null;
  }
  _state.saving = true;
  notifyListeners();
  try {
    const data = await _sdk.pluginApi("/reset", { method: "POST" });
    _imgLoadError = "";
    applyServerState(data);
    return data;
  } finally {
    _state.saving = false;
    notifyListeners();
  }
}

function summarizeCurrentConfig(cfg, presets) {
  if (!cfg || cfg.source_type === "none") return "官方默认背景";
  if (cfg.source_type === "preset") {
    const p = (presets || FALLBACK_PRESETS).find((x) => x.id === cfg.preset_id);
    return `氛围预设 · ${p ? p.name : cfg.preset_id}`;
  }
  if (cfg.source_type === "uploaded") {
    return `本地壁纸 · ${cfg.uploaded_file || "已选图片"}`;
  }
  if (cfg.source_type === "url") {
    return "网络图片 URL";
  }
  return "官方默认背景";
}

export async function init(sdk) {
  _sdk = sdk;

  if (typeof MutationObserver !== "undefined" && typeof document !== "undefined") {
    if (_observer) _observer.disconnect();
    _observer = new MutationObserver(() => {
      applyWallpaperToDom();
    });
    _observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-undercover", "data-theme"],
    });
  }

  // Non-blocking initial load so plugin registration never stalls UI startup
  fetchConfig();

  return () => {
    if (_saveTimer) {
      clearTimeout(_saveTimer);
      _saveTimer = null;
    }
    _pendingPatch = null;
    if (_observer) {
      _observer.disconnect();
      _observer = null;
    }
    clearDomEffects();
    if (_stageEl && _stageEl.parentNode) {
      _stageEl.parentNode.removeChild(_stageEl);
    }
    _stageEl = null;
    _mediaEl = null;
    _imgEl = null;
    _scrimEl = null;
    _sdk = null;
  };
}

export const toolbarItems = [
  {
    id: "open-wallpaper-studio",
    icon: "🖼️",
    label: "壁纸",
    title: "打开背景壁纸工坊",
    onClick: () => _openModal?.(),
  },
];

export function SettingsPanel({ sdk, toast }) {
  const { html, useState, useEffect } = sdk;
  const [snap, setSnap] = useState(() => ({
    ..._state,
    config: { ..._state.config },
    imgLoadError: _imgLoadError,
  }));

  useEffect(() => {
    const unsub = subscribe(setSnap);
    if (!_state.loaded) fetchConfig();
    return unsub;
  }, []);

  const cfg = snap.config || DEFAULT_CONFIG;
  const summary = summarizeCurrentConfig(cfg, snap.presets);

  return html`
    <div className="wps-settings-box">
      <div className="wps-settings-row">
        <div className="muted-sm">
          当前状态：<strong className="wps-settings-status">${summary}</strong>
          ${cfg.source_type !== "none"
            ? `（模糊 ${cfg.blur_px}px · 遮罩 ${Math.round(cfg.scrim_opacity * 100)}% · 透光 ${Math.round(cfg.card_glass * 100)}%）`
            : ""}
        </div>
      </div>
      <div className="wps-settings-actions">
        <button
          type="button"
          className="btn btn-xs btn-primary"
          onClick=${() => _openModal?.()}
        >
          🖼️ 打开壁纸工坊
        </button>
        ${cfg.source_type !== "none"
          ? html`
              <button
                type="button"
                className="btn btn-xs btn-ghost"
                onClick=${async () => {
                  try {
                    await resetWallpaperConfig();
                    toast?.("✓ 已恢复官方默认背景");
                  } catch (e) {
                    toast?.(e?.message || "恢复默认失败", "warn");
                  }
                }}
              >
                恢复默认
              </button>
            `
          : null}
      </div>
    </div>
  `;
}

export function Overlay({ sdk, toast }) {
  const { html, useState, useEffect, useRef, useCallback } = sdk;
  const [open, setOpen] = useState(false);
  const [peeking, setPeeking] = useState(false);
  const [tab, setTab] = useState("presets"); // "presets" | "library" | "url"
  const [dragOver, setDragOver] = useState(false);
  const [urlInput, setUrlInput] = useState("");
  const [snap, setSnap] = useState(() => ({
    ..._state,
    config: { ..._state.config },
    imgLoadError: _imgLoadError,
  }));
  const fileInputRef = useRef(null);

  useEffect(() => {
    _openModal = () => setOpen(true);
    return () => {
      _openModal = null;
    };
  }, []);

  useEffect(() => subscribe(setSnap), []);

  useEffect(() => {
    if (!open) return;
    fetchConfig().then((data) => {
      if (data?.config?.custom_url) {
        setUrlInput(data.config.custom_url);
      }
    });
  }, [open]);

  useEffect(() => {
    if (snap.config?.custom_url && !urlInput) {
      setUrlInput(snap.config.custom_url);
    }
  }, [snap.config?.custom_url]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e) => {
      if (e.key === "Escape") setOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  const handleSelectPreset = useCallback(
    async (presetId) => {
      try {
        await updateConfigLive({ source_type: "preset", preset_id: presetId });
      } catch (err) {
        toast?.(err?.message || "切换预设失败", "warn");
      }
    },
    [toast]
  );

  const handleSelectNone = useCallback(async () => {
    try {
      await updateConfigLive({ source_type: "none" });
    } catch (err) {
      toast?.(err?.message || "切换默认背景失败", "warn");
    }
  }, [toast]);

  const handleSelectUploaded = useCallback(
    async (filename) => {
      try {
        await updateConfigLive({ source_type: "uploaded", uploaded_file: filename });
      } catch (err) {
        toast?.(err?.message || "应用本地壁纸失败", "warn");
      }
    },
    [toast]
  );

  const handleFiles = useCallback(
    async (files) => {
      const file = files && files[0];
      if (!file) return;
      try {
        await uploadWallpaperFile(file);
        setTab("library");
        toast?.("✓ 壁纸已上传并启用");
      } catch (err) {
        toast?.(err?.message || "上传壁纸失败", "warn");
      }
    },
    [toast]
  );

  const handleDeleteFile = useCallback(
    async (e, filename) => {
      e.stopPropagation();
      try {
        const res = await deleteWallpaperFile(filename);
        toast?.(res?.fell_back ? "✓ 已删除壁纸并回落默认背景" : "✓ 已删除壁纸");
      } catch (err) {
        toast?.(err?.message || "删除壁纸失败", "warn");
      }
    },
    [toast]
  );

  const handleApplyUrl = useCallback(
    async (e) => {
      if (e) e.preventDefault();
      const trimmed = String(urlInput || "").trim();
      if (!/^https?:\/\/\S+/i.test(trimmed)) {
        toast?.("请输入有效的 http:// 或 https:// 图片地址", "warn");
        return;
      }
      try {
        await updateConfigLive({ source_type: "url", custom_url: trimmed });
        toast?.("✓ 已应用网络壁纸");
      } catch (err) {
        toast?.(err?.message || "应用网络图片失败", "warn");
      }
    },
    [urlInput, toast]
  );

  const handleReset = useCallback(async () => {
    try {
      await resetWallpaperConfig();
      setUrlInput("");
      toast?.("✓ 已恢复官方默认背景");
    } catch (err) {
      toast?.(err?.message || "恢复默认失败", "warn");
    }
  }, [toast]);

  if (!open) return null;

  const cfg = snap.config || DEFAULT_CONFIG;
  const presets = Array.isArray(snap.presets) && snap.presets.length ? snap.presets : FALLBACK_PRESETS;
  const wallpapers = Array.isArray(snap.wallpapers) ? snap.wallpapers : [];
  const isUndercoverNow =
    typeof document !== "undefined" && document.documentElement.getAttribute("data-undercover") === "1";

  return html`
    <div
      className=${`wps-backdrop ${peeking ? "is-peeking" : ""}`}
      onClick=${() => setOpen(false)}
      role="dialog"
      aria-modal="true"
      aria-label="背景壁纸工坊"
    >
      <div className="wps-panel" onClick=${(e) => e.stopPropagation()}>
        <div className="wps-head">
          <div className="wps-head-title">
            <span className="wps-head-ico">🖼️</span>
            <div>
              <h3>背景壁纸工坊</h3>
              <div className="wps-head-sub">
                ${summarizeCurrentConfig(cfg, presets)}
                ${snap.saving ? " · 保存中…" : ""}
              </div>
            </div>
          </div>
          <div className="wps-head-acts">
            <button
              type="button"
              className="wps-icon-btn"
              title="按住预览完整页面效果"
              onMouseDown=${() => setPeeking(true)}
              onMouseUp=${() => setPeeking(false)}
              onMouseLeave=${() => setPeeking(false)}
              onTouchStart=${() => setPeeking(true)}
              onTouchEnd=${() => setPeeking(false)}
            >
              👁️
            </button>
            <button
              type="button"
              className="wps-icon-btn"
              title="关闭"
              onClick=${() => setOpen(false)}
            >
              ✕
            </button>
          </div>
        </div>

        ${isUndercoverNow && cfg.hide_in_undercover
          ? html`
              <div className="wps-notice">
                🕵️ 当前处于卧底模式，壁纸已自动隐藏；关闭卧底模式或取消下方自动隐藏即可显示。
              </div>
            `
          : null}

        ${snap.imgLoadError
          ? html`<div className="wps-notice is-warn">⚠️ ${snap.imgLoadError}</div>`
          : null}

        <div className="wps-tabs">
          <button
            type="button"
            className=${`wps-tab ${tab === "presets" ? "is-active" : ""}`}
            onClick=${() => setTab("presets")}
          >
            ✨ 氛围预设
          </button>
          <button
            type="button"
            className=${`wps-tab ${tab === "library" ? "is-active" : ""}`}
            onClick=${() => setTab("library")}
          >
            📁 本地壁纸${wallpapers.length ? ` (${wallpapers.length})` : ""}
          </button>
          <button
            type="button"
            className=${`wps-tab ${tab === "url" ? "is-active" : ""}`}
            onClick=${() => setTab("url")}
          >
            🌐 网络图片
          </button>
        </div>

        <div className="wps-body">
          ${tab === "presets"
            ? html`
                <div className="wps-preset-grid">
                  <button
                    type="button"
                    className=${`wps-preset-card ${cfg.source_type === "none" ? "is-selected" : ""}`}
                    onClick=${handleSelectNone}
                  >
                    <div className="wps-preset-thumb wps-thumb-default">
                      <span>默认</span>
                    </div>
                    <div className="wps-preset-meta">
                      <strong>官方默认</strong>
                      <span>纯净素雅主题底色</span>
                    </div>
                  </button>
                  ${presets.map(
                    (p) => html`
                      <button
                        key=${p.id}
                        type="button"
                        className=${`wps-preset-card ${
                          cfg.source_type === "preset" && cfg.preset_id === p.id ? "is-selected" : ""
                        }`}
                        onClick=${() => handleSelectPreset(p.id)}
                      >
                        <div
                          className="wps-preset-thumb"
                          style=${{ background: p.background }}
                        >
                          ${cfg.source_type === "preset" && cfg.preset_id === p.id
                            ? html`<span className="wps-check-badge">✓</span>`
                            : null}
                        </div>
                        <div className="wps-preset-meta">
                          <strong>${p.name}</strong>
                          <span>${p.subtitle}</span>
                        </div>
                      </button>
                    `
                  )}
                </div>
              `
            : null}

          ${tab === "library"
            ? html`
                <div className="wps-library-section">
                  <div
                    className=${`wps-dropzone ${dragOver ? "is-drag" : ""} ${snap.uploading ? "is-busy" : ""}`}
                    onClick=${() => !snap.uploading && fileInputRef.current?.click()}
                    onDragOver=${(e) => {
                      e.preventDefault();
                      setDragOver(true);
                    }}
                    onDragLeave=${() => setDragOver(false)}
                    onDrop=${(e) => {
                      e.preventDefault();
                      setDragOver(false);
                      if (!snap.uploading && e.dataTransfer?.files?.length) {
                        handleFiles(e.dataTransfer.files);
                      }
                    }}
                  >
                    <input
                      ref=${fileInputRef}
                      type="file"
                      accept=".png,.jpg,.jpeg,.webp,.gif,image/png,image/jpeg,image/webp,image/gif"
                      style=${{ display: "none" }}
                      onChange=${(e) => {
                        if (e.target.files?.length) {
                          handleFiles(e.target.files);
                          e.target.value = "";
                        }
                      }}
                    />
                    <div className="wps-drop-ico">${snap.uploading ? "⏳" : "⬆️"}</div>
                    <div className="wps-drop-text">
                      <strong>${snap.uploading ? "正在上传壁纸…" : "点击选择或拖拽图片到这里"}</strong>
                      <span>支持 PNG / JPG / WEBP / GIF 动图，单张上限 16MB</span>
                    </div>
                  </div>

                  ${wallpapers.length === 0
                    ? html`<div className="wps-empty">还没有上传过壁纸，传一张喜欢的图片或动图试试吧～</div>`
                    : html`
                        <div className="wps-lib-grid">
                          ${wallpapers.map((w) => {
                            const active = cfg.source_type === "uploaded" && cfg.uploaded_file === w.filename;
                            const imgUrl = resolveFileUrl(w.filename);
                            return html`
                              <div
                                key=${w.filename}
                                className=${`wps-lib-item ${active ? "is-selected" : ""}`}
                                onClick=${() => handleSelectUploaded(w.filename)}
                                title=${w.filename}
                              >
                                <img src=${imgUrl} alt=${w.filename} loading="lazy" />
                                ${w.is_animated
                                  ? html`<span className="wps-anim-tag">${String(w.ext || "").toUpperCase()}</span>`
                                  : null}
                                ${active ? html`<span className="wps-check-badge">✓</span>` : null}
                                <button
                                  type="button"
                                  className="wps-del-btn"
                                  title="删除这张壁纸"
                                  onClick=${(e) => handleDeleteFile(e, w.filename)}
                                >
                                  ✕
                                </button>
                                <div className="wps-lib-cap">${fmtSize(w.size)}</div>
                              </div>
                            `;
                          })}
                        </div>
                      `}
                </div>
              `
            : null}

          ${tab === "url"
            ? html`
                <form className="wps-url-form" onSubmit=${handleApplyUrl}>
                  <label className="wps-field-lbl" htmlFor="wps-url-input">网络图片直链（http / https）</label>
                  <div className="wps-url-row">
                    <input
                      id="wps-url-input"
                      type="text"
                      placeholder="https://example.com/wallpaper.jpg"
                      value=${urlInput}
                      onChange=${(e) => setUrlInput(e.target.value)}
                    />
                    <button type="submit" className="btn btn-sm btn-primary">应用</button>
                  </div>
                  <div className="wps-url-hint">
                    支持静态图与动图直链；若目标站点限制防盗链导致无法显示，建议下载后通过「本地壁纸」上传。
                  </div>
                </form>
              `
            : null}

          <div className="wps-divider" />

          <div className="wps-tune-section">
            <div className="wps-tune-head">
              <strong>实时视觉微调</strong>
              <span>拖动即刻生效</span>
            </div>

            <div className="wps-sliders">
              <label className="wps-slider-row">
                <div className="wps-slider-meta">
                  <span>背景模糊</span>
                  <strong>${cfg.blur_px} px</strong>
                </div>
                <input
                  type="range"
                  min="0"
                  max="24"
                  step="1"
                  value=${cfg.blur_px}
                  onChange=${(e) =>
                    updateConfigLive({ blur_px: Number(e.target.value) }, { debounceMs: 180 })
                  }
                />
              </label>

              <label className="wps-slider-row">
                <div className="wps-slider-meta">
                  <span>压暗 / 柔雾遮罩</span>
                  <strong>${Math.round(cfg.scrim_opacity * 100)}%</strong>
                </div>
                <input
                  type="range"
                  min="0"
                  max="0.9"
                  step="0.02"
                  value=${cfg.scrim_opacity}
                  onChange=${(e) =>
                    updateConfigLive({ scrim_opacity: Number(e.target.value) }, { debounceMs: 180 })
                  }
                />
              </label>

              <label className="wps-slider-row">
                <div className="wps-slider-meta">
                  <span>卡片毛玻璃透光度</span>
                  <strong>${Math.round(cfg.card_glass * 100)}%</strong>
                </div>
                <input
                  type="range"
                  min="0"
                  max="1"
                  step="0.02"
                  value=${cfg.card_glass}
                  onChange=${(e) =>
                    updateConfigLive({ card_glass: Number(e.target.value) }, { debounceMs: 180 })
                  }
                />
              </label>

              <label className="wps-slider-row">
                <div className="wps-slider-meta">
                  <span>背景亮度</span>
                  <strong>${Math.round(cfg.brightness * 100)}%</strong>
                </div>
                <input
                  type="range"
                  min="0.4"
                  max="1.3"
                  step="0.02"
                  value=${cfg.brightness}
                  onChange=${(e) =>
                    updateConfigLive({ brightness: Number(e.target.value) }, { debounceMs: 180 })
                  }
                />
              </label>
            </div>

            <div className="wps-opts-row">
              <div className="wps-fit-group">
                <span className="wps-opt-lbl">填充方式</span>
                <div className="wps-seg">
                  <button
                    type="button"
                    className=${cfg.fit === "cover" ? "is-active" : ""}
                    onClick=${() => updateConfigLive({ fit: "cover" })}
                  >
                    铺满裁切
                  </button>
                  <button
                    type="button"
                    className=${cfg.fit === "contain" ? "is-active" : ""}
                    onClick=${() => updateConfigLive({ fit: "contain" })}
                  >
                    完整适应
                  </button>
                </div>
              </div>

              <label className="wps-switch-row">
                <input
                  type="checkbox"
                  checked=${cfg.hide_in_undercover !== false}
                  onChange=${(e) =>
                    updateConfigLive({ hide_in_undercover: Boolean(e.target.checked) })
                  }
                />
                <span>卧底模式自动隐藏壁纸</span>
              </label>
            </div>
          </div>
        </div>

        <div className="wps-foot">
          <button
            type="button"
            className="btn btn-sm btn-ghost"
            onClick=${handleReset}
            disabled=${snap.saving}
          >
            ↺ 恢复官方默认
          </button>
          <button
            type="button"
            className="btn btn-sm btn-primary"
            onClick=${() => setOpen(false)}
          >
            完成
          </button>
        </div>
      </div>
    </div>
  `;
}

// Swarmunity 社区插件：Token 小票与多引擎额度监控 v1.3.0（零构建原生 ESM）

let _openPluginModal = null;

function fmtTokens(n) {
  const v = Number(n || 0);
  if (v >= 1_000_000_000) return `${(v / 1_000_000_000).toFixed(2)}B`;
  if (v >= 1_000_000) return v < 10_000_000 ? `${(v / 1_000_000).toFixed(2)}M` : `${(v / 1_000_000).toFixed(1)}M`;
  if (v >= 1_000) return `${(v / 1_000).toFixed(1)}K`;
  return String(Math.round(v));
}

function fmtUsd(v) {
  if (v === null || v === undefined || Number.isNaN(Number(v))) return "—";
  const n = Number(v);
  if (n >= 100) return `$${n.toFixed(1)}`;
  return `$${n.toFixed(2)}`;
}

function fmtCredits(v) {
  if (v === null || v === undefined || Number.isNaN(Number(v))) return "—";
  const n = Number(v);
  if (Math.abs(n) >= 1000) return n.toLocaleString("en-US", { maximumFractionDigits: 1 });
  if (Math.abs(n - Math.round(n)) < 0.005) return String(Math.round(n));
  if (Math.abs(n) < 1) return n.toFixed(2);
  return n.toFixed(2).replace(/\.?0+$/, "");
}

function pctLevelClass(pct) {
  if (pct < 20) return "low";
  if (pct < 45) return "mid";
  return "ok";
}

function engineBadge(eng) {
  if (eng === "codex") return "Codex";
  if (eng === "opencode") return "OpenCode";
  if (eng === "kiro") return "Kiro";
  return "agy";
}

function formatItemDetail(m) {
  const cr = Number(m.credits || 0);
  const tot = Number(m.total_tokens || 0);
  if (m.engine === "kiro" && tot === 0 && cr > 0) {
    return `消耗 ${fmtCredits(cr)} Credits`;
  }
  const base = `输入 ${fmtTokens(m.input_tokens)} · 缓存 ${fmtTokens(m.cache_read_tokens)} · 输出 ${fmtTokens(m.output_tokens)}`;
  return cr > 0 ? `${base} · ${fmtCredits(cr)} Cr` : base;
}

function buildBarcodeBars(code) {
  const str = String(code || "SWARMUNITY").trim() || "SWARMUNITY";
  const bars = [];
  let x = 0;
  bars.push({ x, w: 2 });
  x += 4;
  bars.push({ x, w: 1 });
  x += 3;
  for (let i = 0; i < str.length; i += 1) {
    const c = str.charCodeAt(i);
    const bits = [
      (c >> 0) & 1 ? 2.5 : 1.1,
      (c >> 1) & 1 ? 2.0 : 1.0,
      (c >> 2) & 1 ? 2.6 : 1.1,
      (c >> 3) & 1 ? 1.8 : 1.0,
      (c >> 4) & 1 ? 2.2 : 1.1,
      (c >> 5) & 1 ? 1.6 : 1.0,
    ];
    for (let j = 0; j < bits.length; j += 2) {
      bars.push({ x, w: bits[j] });
      x += bits[j] + bits[j + 1];
    }
  }
  bars.push({ x, w: 1 });
  x += 3;
  bars.push({ x, w: 2 });
  x += 2;
  return { bars, totalWidth: Math.max(120, x) };
}

function renderSerratedEdge(html, flip, darkMode) {
  const teeth = 26;
  const w = 360;
  const h = 10;
  const step = w / teeth;
  const pts = [];
  if (!flip) {
    pts.push(`0,${h}`);
    for (let i = 0; i < teeth; i += 1) {
      pts.push(
        `${(i * step).toFixed(2)},${h}`,
        `${((i + 0.5) * step).toFixed(2)},0`,
        `${((i + 1) * step).toFixed(2)},${h}`
      );
    }
  } else {
    pts.push("0,0");
    for (let i = 0; i < teeth; i += 1) {
      pts.push(
        `${(i * step).toFixed(2)},0`,
        `${((i + 0.5) * step).toFixed(2)},${h}`,
        `${((i + 1) * step).toFixed(2)},0`
      );
    }
  }
  return html`
    <svg
      className=${`trp-zig ${flip ? "bottom" : "top"}`}
      viewBox=${`0 0 ${w} ${h}`}
      preserveAspectRatio="none"
      aria-hidden="true"
    >
      <polygon points=${pts.join(" ")} fill=${darkMode ? "#161822" : "#fbf8f1"} />
    </svg>
  `;
}

function renderBarcode(html, text, darkMode) {
  const { bars, totalWidth } = buildBarcodeBars(text);
  const fill = darkMode ? "#e4e4e7" : "#18181b";
  return html`
    <div className="trp-barcode-wrap">
      <svg
        className="trp-barcode-svg"
        viewBox=${`0 0 ${totalWidth} 36`}
        preserveAspectRatio="none"
        aria-label=${text}
      >
        ${bars.map(
          (b, idx) => html`<rect key=${idx} x=${b.x} y=${0} width=${b.w} height=${36} fill=${fill} />`
        )}
      </svg>
      <div className="trp-barcode-caption">* ${text} *</div>
    </div>
  `;
}

function drawRoundedRect(ctx, x, y, w, h, r) {
  const rad = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.arcTo(x + w, y, x + w, y + h, rad);
  ctx.arcTo(x + w, y + h, x, y + h, rad);
  ctx.arcTo(x, y + h, x, y, rad);
  ctx.arcTo(x, y, x + w, y, rad);
  ctx.closePath();
}

function exportReceiptPng(receipt, quotaSummary, darkMode = false) {
  if (!receipt) return false;
  const models = Array.isArray(receipt.models) ? receipt.models.slice(0, 8) : [];
  const hasAgyQuota = Boolean(
    quotaSummary &&
      (quotaSummary.gemini_5h_pct != null ||
        quotaSummary.gemini_weekly_pct != null ||
        quotaSummary.claude_5h_pct != null ||
        quotaSummary.claude_weekly_pct != null)
  );
  const hasKiroQuota = Boolean(quotaSummary && quotaSummary.kiro_available && quotaSummary.kiro_credits_remaining != null);
  const hasQuota = hasAgyQuota || hasKiroQuota;
  const quotaRowsCount =
    (quotaSummary?.gemini_5h_pct != null || quotaSummary?.gemini_weekly_pct != null ? 1 : 0) +
    (quotaSummary?.claude_5h_pct != null || quotaSummary?.claude_weekly_pct != null ? 1 : 0) +
    (hasKiroQuota ? 1 : 0);

  const padX = 26;
  const cardW = 400;
  const outerPad = 20;
  const zigH = 10;

  let innerH = 110 + 34 + Math.max(1, models.length) * 46 + 56 + 96 + 122;
  if (hasQuota) innerH += 44 + quotaRowsCount * 28;

  const canvasW = cardW + outerPad * 2;
  const canvasH = innerH + zigH * 2 + outerPad * 2;
  const dpr = 2;

  const canvas = document.createElement("canvas");
  canvas.width = canvasW * dpr;
  canvas.height = canvasH * dpr;
  const ctx = canvas.getContext("2d");
  if (!ctx) return false;
  ctx.scale(dpr, dpr);

  const monoFont = '"JetBrains Mono", "Cascadia Code", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
  const uiFont = '"PingFang SC", "Microsoft YaHei", system-ui, -apple-system, sans-serif';

  const outerBg = darkMode ? "#0b0d14" : "#e8e3d9";
  const bg = darkMode ? "#161822" : "#fbf8f1";
  const fg = darkMode ? "#f4f4f5" : "#18181b";
  const muted = darkMode ? "#9ca3af" : "#6b7280";
  const rule = darkMode ? "#30354a" : "#d6d0c4";
  const chipBg = darkMode ? "#23273a" : "#ede8dc";
  const chipBorder = darkMode ? "#3a405c" : "#c9c1b2";
  const cacheBg = darkMode ? "rgba(16, 185, 129, 0.14)" : "#e8f8ef";
  const cacheBorder = darkMode ? "#10b981" : "#34d399";
  const cacheFg = darkMode ? "#34d399" : "#047857";
  const trackBg = darkMode ? "#2a2f45" : "#e5dfd3";

  ctx.fillStyle = outerBg;
  ctx.fillRect(0, 0, canvasW, canvasH);

  const cx = outerPad;
  const cy = outerPad;
  const teeth = 24;
  const step = cardW / teeth;
  ctx.save();
  ctx.shadowColor = darkMode ? "rgba(0,0,0,0.45)" : "rgba(0,0,0,0.18)";
  ctx.shadowBlur = 18;
  ctx.shadowOffsetY = 6;
  ctx.fillStyle = bg;
  ctx.beginPath();
  ctx.moveTo(cx, cy + zigH);
  for (let i = 0; i < teeth; i += 1) {
    ctx.lineTo(cx + (i + 0.5) * step, cy);
    ctx.lineTo(cx + (i + 1) * step, cy + zigH);
  }
  ctx.lineTo(cx + cardW, cy + zigH + innerH);
  for (let i = teeth - 1; i >= 0; i -= 1) {
    ctx.lineTo(cx + (i + 0.5) * step, cy + zigH * 2 + innerH);
    ctx.lineTo(cx + i * step, cy + zigH + innerH);
  }
  ctx.closePath();
  ctx.fill();
  ctx.restore();

  const left = cx + padX;
  const right = cx + cardW - padX;
  const innerW = right - left;
  let y = cy + zigH + 30;

  const drawDashed = (yy) => {
    ctx.save();
    ctx.strokeStyle = rule;
    ctx.lineWidth = 1;
    ctx.setLineDash([4, 3]);
    ctx.beginPath();
    ctx.moveTo(left, yy);
    ctx.lineTo(right, yy);
    ctx.stroke();
    ctx.restore();
  };

  const drawDoubleRule = (yy) => {
    ctx.save();
    ctx.strokeStyle = fg;
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.moveTo(left, yy);
    ctx.lineTo(right, yy);
    ctx.moveTo(left, yy + 3.5);
    ctx.lineTo(right, yy + 3.5);
    ctx.stroke();
    ctx.restore();
  };

  ctx.fillStyle = fg;
  ctx.font = `700 19px ${monoFont}`;
  ctx.textAlign = "center";
  ctx.fillText("S W A R M U N I T Y", cx + cardW / 2, y);
  y += 18;
  ctx.fillStyle = muted;
  ctx.font = `500 11px ${uiFont}`;
  ctx.fillText(darkMode ? "本地 AI 用量暗夜小票" : "本地 AI 用量热敏小票", cx + cardW / 2, y);
  y += 22;

  ctx.font = `500 11px ${uiFont}`;
  ctx.fillStyle = muted;
  ctx.textAlign = "left";
  ctx.fillText(`节点：${receipt.node || "本机"}`, left, y);
  ctx.textAlign = "right";
  ctx.fillText(`${receipt.date_label || ""} · ${receipt.range_label || "今日"}`, right, y);
  y += 16;
  ctx.textAlign = "left";
  ctx.fillText(`单号：${receipt.receipt_no || ""}`, left, y);
  ctx.textAlign = "right";
  ctx.fillText(`会话：${receipt.sessions_count || 0} 个`, right, y);
  y += 14;

  drawDashed(y);
  y += 20;

  ctx.textAlign = "left";
  ctx.fillStyle = muted;
  ctx.font = `600 10.5px ${uiFont}`;
  ctx.fillText("引擎 / 模型", left, y);
  ctx.textAlign = "right";
  ctx.fillText("列表估算", right, y);
  y += 20;

  if (models.length === 0) {
    ctx.textAlign = "center";
    ctx.fillStyle = muted;
    ctx.font = `500 12px ${uiFont}`;
    ctx.fillText("当前周期暂无本地 Token / Credits 记录", cx + cardW / 2, y + 10);
    y += 40;
  } else {
    for (const m of models) {
      const tag = engineBadge(m.engine);
      const tagW = Math.max(30, tag.length * 7 + 10);
      ctx.save();
      ctx.fillStyle = chipBg;
      ctx.strokeStyle = chipBorder;
      ctx.lineWidth = 1;
      drawRoundedRect(ctx, left, y - 11, tagW, 15, 3);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = fg;
      ctx.font = `700 9.5px ${monoFont}`;
      ctx.textAlign = "center";
      ctx.fillText(tag, left + tagW / 2, y);
      ctx.restore();

      ctx.textAlign = "left";
      ctx.fillStyle = fg;
      ctx.font = `700 12px ${monoFont}`;
      ctx.fillText(String(m.label || m.model).slice(0, 22), left + tagW + 6, y);

      ctx.textAlign = "right";
      ctx.fillText(fmtUsd(m.estimated_api_value_usd), right, y);
      y += 16;

      ctx.textAlign = "left";
      ctx.fillStyle = muted;
      ctx.font = `500 10.5px ${uiFont}`;
      ctx.fillText(formatItemDetail(m), left, y);
      ctx.textAlign = "right";
      ctx.fillText(`${m.turns_count || 0} 轮`, right, y);
      y += 28;
    }
  }

  y += 4;
  ctx.save();
  ctx.fillStyle = cacheBg;
  ctx.strokeStyle = cacheBorder;
  ctx.lineWidth = 1.2;
  ctx.setLineDash([4, 3]);
  drawRoundedRect(ctx, left, y, innerW, 34, 7);
  ctx.fill();
  ctx.stroke();
  ctx.restore();

  ctx.textAlign = "left";
  ctx.fillStyle = cacheFg;
  ctx.font = `700 11.5px ${uiFont}`;
  ctx.fillText(`⚡ 缓存命中率 ${Number(receipt.cache_hit_rate || 0).toFixed(1)}%`, left + 12, y + 21);
  ctx.textAlign = "right";
  ctx.font = `700 12.5px ${monoFont}`;
  ctx.fillText(`已省 ${fmtUsd(receipt.cache_saved_usd)}`, right - 12, y + 21);
  y += 48;

  if (hasQuota) {
    drawDashed(y);
    y += 18;
    ctx.textAlign = "left";
    ctx.fillStyle = muted;
    ctx.font = `600 10.5px ${uiFont}`;
    ctx.fillText("当前剩余配额", left, y);
    ctx.textAlign = "right";
    ctx.fillText("剩余进度", right, y);
    y += 18;

    const qRows = [
      {
        show: quotaSummary.gemini_5h_pct != null || quotaSummary.gemini_weekly_pct != null,
        label: "agy · Gemini",
        val: `${quotaSummary.gemini_5h_pct ?? "—"}% / ${quotaSummary.gemini_weekly_pct ?? "—"}%`,
        pct: Number(quotaSummary.gemini_5h_pct ?? quotaSummary.gemini_weekly_pct ?? 0),
        color: null,
      },
      {
        show: quotaSummary.claude_5h_pct != null || quotaSummary.claude_weekly_pct != null,
        label: "agy · Claude/GPT",
        val: `${quotaSummary.claude_5h_pct ?? "—"}% / ${quotaSummary.claude_weekly_pct ?? "—"}%`,
        pct: Number(quotaSummary.claude_5h_pct ?? quotaSummary.claude_weekly_pct ?? 0),
        color: null,
      },
      {
        show: hasKiroQuota,
        label: `Kiro${quotaSummary.kiro_plan ? ` · ${quotaSummary.kiro_plan}` : ""}`,
        val: `${fmtCredits(quotaSummary.kiro_credits_remaining)}/${fmtCredits(quotaSummary.kiro_credits_limit)} Cr`,
        pct: Number(quotaSummary.kiro_credits_remaining_pct ?? 100),
        color: "#8b5cf6",
      },
    ];
    for (const r of qRows) {
      if (!r.show) continue;
      ctx.textAlign = "left";
      ctx.fillStyle = fg;
      ctx.font = `500 11px ${monoFont}`;
      ctx.fillText(r.label, left, y);
      ctx.textAlign = "right";
      ctx.font = `700 11px ${monoFont}`;
      ctx.fillText(r.val, right, y);
      y += 8;
      const pctBar = Math.max(0, Math.min(100, r.pct));
      ctx.fillStyle = trackBg;
      drawRoundedRect(ctx, left, y, innerW, 5, 3);
      ctx.fill();
      ctx.fillStyle = r.color || (pctBar < 20 ? "#ef4444" : pctBar < 45 ? "#f59e0b" : "#10b981");
      drawRoundedRect(ctx, left, y, Math.max(4, (innerW * pctBar) / 100), 5, 3);
      ctx.fill();
      y += 18;
    }
    y += 4;
  }

  drawDoubleRule(y);
  y += 24;
  ctx.textAlign = "left";
  ctx.fillStyle = fg;
  ctx.font = `700 13.5px ${uiFont}`;
  ctx.fillText("总计用量", left, y);
  ctx.textAlign = "right";
  ctx.font = `700 16px ${monoFont}`;
  const totalTokStr =
    Number(receipt.total_tokens || 0) === 0 && Number(receipt.kiro_credits || 0) > 0
      ? `${fmtCredits(receipt.kiro_credits)} Cr`
      : fmtTokens(receipt.total_tokens);
  ctx.fillText(totalTokStr, right, y);
  y += 22;

  ctx.textAlign = "left";
  ctx.font = `700 13px ${uiFont}`;
  ctx.fillText("官方列表等价", left, y);
  ctx.textAlign = "right";
  ctx.font = `700 15px ${monoFont}`;
  ctx.fillText(fmtUsd(receipt.estimated_api_value_usd), right, y);
  y += 18;

  ctx.textAlign = "left";
  ctx.fillStyle = muted;
  ctx.font = `500 10.5px ${uiFont}`;
  ctx.fillText(`工具调用 ${receipt.tool_calls_count || 0} 次 · 共 ${receipt.turns_count || 0} 轮`, left, y);
  ctx.textAlign = "right";
  ctx.fillText("非实付 · 仅本地日志", right, y);
  y += 16;

  drawDashed(y);
  y += 20;

  ctx.textAlign = "center";
  ctx.fillStyle = muted;
  ctx.font = `500 11px ${uiFont}`;
  ctx.fillText(`☕ ${receipt.fun_comparison || ""}`, cx + cardW / 2, y);
  y += 17;
  ctx.font = `600 10.5px ${uiFont}`;
  ctx.fillText("感谢使用 SWARMUNITY · 祝开发顺利", cx + cardW / 2, y);
  y += 13;

  const { bars, totalWidth } = buildBarcodeBars(receipt.barcode_text || receipt.receipt_no);
  const bcW = innerW * 0.72;
  const bcX = cx + (cardW - bcW) / 2;
  const scaleX = bcW / totalWidth;
  ctx.fillStyle = fg;
  for (const b of bars) {
    ctx.fillRect(bcX + b.x * scaleX, y, Math.max(1, b.w * scaleX), 34);
  }
  y += 48;
  ctx.fillStyle = muted;
  ctx.font = `500 9.5px ${monoFont}`;
  ctx.fillText(`* ${receipt.barcode_text || receipt.receipt_no || "SWARMUNITY"} *`, cx + cardW / 2, y);

  const link = document.createElement("a");
  link.download = `swarmunity-小票-${receipt.date_label || "today"}-${receipt.range || "today"}${darkMode ? "-dark" : ""}.png`;
  link.href = canvas.toDataURL("image/png");
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  return true;
}

export const toolbarItems = [
  {
    id: "open-token-receipt",
    icon: "🧾",
    label: "小票",
    title: "打开 Token 用量小票与多引擎额度监控",
    onClick: () => _openPluginModal?.("receipt"),
  },
];

export function SettingsPanel({ sdk }) {
  const { html } = sdk;
  return html`
    <div className="trp-settings-box">
      <div className="muted-sm">
        本地零耗聚合 agy / Codex / OpenCode / Kiro 日志，内置热敏/暗夜小票与多引擎额度监控（含 Codex 404 本地统计降级与 Kiro Credits 配额）。
      </div>
      <div style=${{ display: "flex", gap: 6, marginTop: 8 }}>
        <button
          type="button"
          className="btn btn-xs btn-primary"
          onClick=${() => _openPluginModal?.("receipt")}
        >
          🧾 用量小票
        </button>
        <button
          type="button"
          className="btn btn-xs btn-ghost"
          onClick=${() => _openPluginModal?.("quota")}
        >
          📊 额度监控
        </button>
      </div>
    </div>
  `;
}

function renderQuotaDashboard(html, { quotaData, quotaLoading, quotaErr, activeContexts }) {
  if (!quotaData && quotaLoading) {
    return html`<div className="trp-q-panel"><div className="trp-empty">正在读取 agy / Codex / Kiro 额度与本地用量…</div></div>`;
  }
  if (quotaErr && !quotaData) {
    return html`<div className="trp-q-panel"><div className="trp-q-err">${quotaErr}</div></div>`;
  }
  if (!quotaData) {
    return html`<div className="trp-q-panel"><div className="trp-empty">暂无额度数据</div></div>`;
  }

  const agy = quotaData.agy;
  const codex = quotaData.codex;
  const kiro = quotaData.kiro;
  const isCodexLocal = codex?.ok && codex?.mode === "local_sessions";
  const daily = codex?.daily || [];
  const maxDailyCost = Math.max(0.01, ...daily.map((d) => Number(d.actual_cost || 0)));
  const maxDailyTokens = Math.max(1, ...daily.map((d) => Number(d.total_tokens || 0)));
  const kiroLocal = kiro?.local_sessions;
  const hasKiroLocal = Boolean(
    kiroLocal &&
      (Number(kiroLocal.total?.turns || 0) > 0 ||
        Number(kiroLocal.total?.credits || 0) > 0 ||
        Number(kiroLocal.total?.total_tokens || 0) > 0)
  );

  return html`
    <div className="trp-q-panel">
      <div className="trp-q-stamp">
        <span>
          ${quotaData.fetched_local
            ? `最近更新：${quotaData.fetched_local}（10 分钟缓存，零 Token 消耗）`
            : "按需查询，低频缓存"}
        </span>
        ${quotaData.cooldown_remaining_sec
          ? html`<span className="trp-q-muted">冷却中（${quotaData.cooldown_remaining_sec}s）</span>`
          : null}
      </div>

      <!-- 1. agy 配额 -->
      <section className="trp-q-sec">
        <div className="trp-q-head">
          <span className="trp-q-title">🐝 agy 账号配额</span>
          <span className="trp-q-muted">5 小时 + 周窗口</span>
        </div>
        ${agy?.ok
          ? html`
              <div className="trp-q-grid2">
                ${(agy.groups || []).map(
                  (g) => html`
                    <div key=${g.name} className="trp-q-card">
                      <div className="trp-q-card-title">${g.short_name || g.name}</div>
                      <div className="trp-q-bars">
                        ${(g.buckets || []).map((b) => {
                          const pct = Number(b.remaining_pct ?? 0);
                          return html`
                            <div key=${b.id} className="trp-q-bar-row">
                              <div className="trp-q-bar-meta">
                                <span>${b.label}</span>
                                <span>
                                  <strong>${pct.toFixed(0)}%</strong>
                                  ${b.reset_in ? html`<span className="trp-q-muted"> · ${b.reset_in}重置</span>` : null}
                                </span>
                              </div>
                              <div className="trp-q-track">
                                <div
                                  className=${`trp-q-fill ${pctLevelClass(pct)}`}
                                  style=${{ width: `${Math.max(2, Math.min(100, pct))}%` }}
                                />
                              </div>
                            </div>
                          `;
                        })}
                      </div>
                    </div>
                  `
                )}
              </div>
            `
          : html`<div className="trp-q-err">${agy?.error || "暂未获取到 agy 配额"}</div>`}
      </section>

      <!-- 2. Codex 余额或本地会话降级 -->
      <section className="trp-q-sec">
        <div className="trp-q-head">
          <span className="trp-q-title">${isCodexLocal ? "⚡ Codex 本地用量统计" : "⚡ Codex 账单余额"}</span>
          ${codex?.ok
            ? html`
                <span className="trp-q-muted">
                  ${codex.provider}
                  ${isCodexLocal
                    ? ` · 本地日志（近 ${codex.window_days || 14} 天）`
                    : `${codex.group_name ? ` · ${codex.group_name}` : ""}${
                        codex.rate_multiplier ? ` (${codex.rate_multiplier}×)` : ""
                      }`}
                </span>
              `
            : null}
        </div>
        ${isCodexLocal
          ? html`
              <div className="trp-q-info">
                <span>ℹ️ ${codex.note || "网关无余额接口，已切换本地会话统计"}</span>
                <span className="trp-q-muted">列表价估算，非中转实扣</span>
              </div>
              <div className="trp-q-kpis">
                <div className="trp-q-kpi">
                  <span className="trp-q-kpi-lbl">今日 Token</span>
                  <strong className="trp-q-kpi-num">${fmtTokens(codex.today?.total_tokens)}</strong>
                  <span className="trp-q-muted">${codex.today?.requests || 0} 轮 · ${codex.today?.sessions || 0} 会话</span>
                </div>
                <div className="trp-q-kpi">
                  <span className="trp-q-kpi-lbl">近 7 天 Token</span>
                  <strong className="trp-q-kpi-num">${fmtTokens(codex.last_7d?.total_tokens)}</strong>
                  <span className="trp-q-muted">
                    ${codex.last_7d?.requests || 0} 轮 · 估 ${fmtUsd(codex.last_7d?.estimated_cost)}
                  </span>
                </div>
                <div className="trp-q-kpi">
                  <span className="trp-q-kpi-lbl">近 ${codex.window_days || 14} 天累计</span>
                  <strong className="trp-q-kpi-num">${fmtTokens(codex.total?.total_tokens)}</strong>
                  <span className="trp-q-muted">
                    ${codex.sessions_count || 0} 会话 · 估 ${fmtUsd(codex.total?.estimated_cost)}
                  </span>
                </div>
                <div className="trp-q-kpi">
                  <span className="trp-q-kpi-lbl">缓存命中率</span>
                  <strong className="trp-q-kpi-num">${Number(codex.total?.cache_hit_pct || 0).toFixed(1)}%</strong>
                  <span className="trp-q-muted">今日 ${Number(codex.today?.cache_hit_pct || 0).toFixed(1)}%</span>
                </div>
              </div>
              ${daily.length > 0
                ? html`
                    <div className="trp-q-card">
                      <div className="trp-q-card-title">每日本地 Token 用量（活跃日）</div>
                      <div className="trp-q-list">
                        ${[...daily].reverse().slice(0, 14).map((d) => {
                          const wPct = Math.max(2, Math.round((Number(d.total_tokens || 0) / maxDailyTokens) * 100));
                          return html`
                            <div key=${d.date} className="trp-q-daily-row">
                              <span className="trp-q-mono trp-q-muted">${d.date.slice(5)}</span>
                              <div className="trp-q-track">
                                <div className="trp-q-fill ok" style=${{ width: `${wPct}%` }} />
                              </div>
                              <span className="trp-q-mono trp-q-daily-val">
                                <strong>${fmtTokens(d.total_tokens)}</strong>
                                <span className="trp-q-muted"> · ${d.requests}轮 · 估${fmtUsd(d.estimated_cost)}</span>
                              </span>
                            </div>
                          `;
                        })}
                      </div>
                    </div>
                  `
                : null}
              ${(codex.models || []).length > 0
                ? html`
                    <div className="trp-q-card">
                      <div className="trp-q-card-title">按模型统计（列表价估算）</div>
                      <div className="trp-q-list">
                        ${codex.models.slice(0, 6).map(
                          (m) => html`
                            <div key=${m.model} className="trp-q-model-row">
                              <span className="trp-q-mono">${m.model}</span>
                              <span className="trp-q-muted">
                                ${m.requests}轮 · ${fmtTokens(m.total_tokens)} · 命中 ${m.cache_hit_pct}%
                              </span>
                              <strong>估 ${fmtUsd(m.estimated_cost)}</strong>
                            </div>
                          `
                        )}
                      </div>
                    </div>
                  `
                : null}
            `
          : codex?.ok
          ? html`
              <div className="trp-q-kpis">
                <div className=${`trp-q-kpi ${Number(codex.balance || 0) < 5 ? "warn" : ""}`}>
                  <span className="trp-q-kpi-lbl">${codex.plan_name || "剩余余额"}</span>
                  <strong className="trp-q-kpi-num">${fmtUsd(codex.balance)}</strong>
                  <span className="trp-q-muted">${codex.unit || "USD"}</span>
                </div>
                <div className="trp-q-kpi">
                  <span className="trp-q-kpi-lbl">今日实付</span>
                  <strong className="trp-q-kpi-num">${fmtUsd(codex.today?.actual_cost)}</strong>
                  <span className="trp-q-muted">${codex.today?.requests || 0} 次请求</span>
                </div>
                <div className="trp-q-kpi">
                  <span className="trp-q-kpi-lbl">累计实付</span>
                  <strong className="trp-q-kpi-num">${fmtUsd(codex.total?.actual_cost)}</strong>
                  <span className="trp-q-muted">${fmtTokens(codex.total?.total_tokens)} tok</span>
                </div>
                <div className="trp-q-kpi">
                  <span className="trp-q-kpi-lbl">缓存命中率</span>
                  <strong className="trp-q-kpi-num">${Number(codex.total?.cache_hit_pct || 0).toFixed(1)}%</strong>
                  <span className="trp-q-muted">今日 ${Number(codex.today?.cache_hit_pct || 0).toFixed(1)}%</span>
                </div>
              </div>
              ${daily.length > 0
                ? html`
                    <div className="trp-q-card">
                      <div className="trp-q-card-title">每日实际消费</div>
                      <div className="trp-q-list">
                        ${[...daily].reverse().slice(0, 7).map((d) => {
                          const wPct = Math.max(2, Math.round((Number(d.actual_cost || 0) / maxDailyCost) * 100));
                          return html`
                            <div key=${d.date} className="trp-q-daily-row">
                              <span className="trp-q-mono trp-q-muted">${d.date.slice(5)}</span>
                              <div className="trp-q-track">
                                <div className="trp-q-fill indigo" style=${{ width: `${wPct}%` }} />
                              </div>
                              <span className="trp-q-mono trp-q-daily-val">
                                <strong>${fmtUsd(d.actual_cost)}</strong>
                                <span className="trp-q-muted"> · ${d.requests}次</span>
                              </span>
                            </div>
                          `;
                        })}
                      </div>
                    </div>
                  `
                : null}
            `
          : html`<div className="trp-q-err">${codex?.error || "暂未获取到 Codex 余额"}</div>`}
      </section>

      <!-- 3. Kiro 配额（仅已安装 kiro-cli 时渲染） -->
      ${kiro?.available
        ? html`
            <section className="trp-q-sec">
              <div className="trp-q-head">
                <span className="trp-q-title">👻 Kiro 账号配额与用量</span>
                <span className="trp-q-muted">
                  ${[kiro.plan_name, kiro.account?.display].filter(Boolean).join(" · ") || "已安装 kiro-cli"}
                </span>
              </div>
              ${kiro.quota_ok
                ? html`
                    <div className="trp-q-grid2">
                      ${(kiro.breakdowns || []).map((b, idx) => {
                        const remPct = Number(b.remaining_pct ?? 100);
                        return html`
                          <div key=${`${b.resource_type}-${idx}`} className="trp-q-card">
                            <div className="trp-q-card-title">
                              ${b.display_name || "Credits"}
                              ${kiro.billing_cycle_reset
                                ? html`<span className="trp-q-muted" style=${{ fontWeight: 400, marginLeft: 6 }}>
                                    ${kiro.billing_cycle_reset} 重置${kiro.reset_in ? `（${kiro.reset_in}）` : ""}
                                  </span>`
                                : null}
                            </div>
                            <div className="trp-q-bar-meta">
                              <span>已用 ${fmtCredits(b.used)} / ${fmtCredits(b.limit)}</span>
                              <span>
                                <strong>剩 ${fmtCredits(b.remaining)}</strong>
                                ${b.remaining_pct != null
                                  ? html`<span className="trp-q-muted"> · ${remPct.toFixed(1)}%</span>`
                                  : null}
                              </span>
                            </div>
                            <div className="trp-q-track" style=${{ marginTop: 5 }}>
                              <div
                                className=${`trp-q-fill ${pctLevelClass(remPct)}`}
                                style=${{ width: `${Math.max(2, Math.min(100, remPct))}%` }}
                              />
                            </div>
                          </div>
                        `;
                      })}
                      ${(kiro.bonus_credits || []).map((bc, idx) => {
                        const remPct = Number(bc.remaining_pct ?? 100);
                        return html`
                          <div key=${`bonus-${idx}`} className="trp-q-card">
                            <div className="trp-q-card-title">
                              🎁 ${bc.name || "奖励 Credits"}
                              ${bc.days_until_expiry != null
                                ? html`<span className="trp-q-muted" style=${{ fontWeight: 400, marginLeft: 6 }}>
                                    ${bc.days_until_expiry} 天后到期
                                  </span>`
                                : null}
                            </div>
                            <div className="trp-q-bar-meta">
                              <span>已用 ${fmtCredits(bc.used)} / ${fmtCredits(bc.total)}</span>
                              <span>
                                <strong>剩 ${fmtCredits(bc.remaining)}</strong>
                                <span className="trp-q-muted"> · ${remPct.toFixed(0)}%</span>
                              </span>
                            </div>
                            <div className="trp-q-track" style=${{ marginTop: 5 }}>
                              <div
                                className="trp-q-fill kiro"
                                style=${{ width: `${Math.max(2, Math.min(100, remPct))}%` }}
                              />
                            </div>
                          </div>
                        `;
                      })}
                    </div>
                  `
                : html`<div className="trp-q-err">${kiro.error || "暂未获取到 Kiro 实时积分"}</div>`}

              ${kiroLocal?.available
                ? html`
                    <div className="trp-q-card">
                      <div className="trp-q-card-title">
                        本地会话统计（~/.kiro/sessions · 近 ${kiroLocal.window_days || 14} 天）
                      </div>
                      ${hasKiroLocal
                        ? html`
                            <div className="trp-q-kpis">
                              <div className="trp-q-kpi sub">
                                <span className="trp-q-kpi-lbl">本地会话</span>
                                <strong className="trp-q-kpi-num">${kiroLocal.sessions_count || 0}</strong>
                                <span className="trp-q-muted">今日 ${kiroLocal.today?.sessions || 0} 个</span>
                              </div>
                              <div className="trp-q-kpi sub">
                                <span className="trp-q-kpi-lbl">本地轮次</span>
                                <strong className="trp-q-kpi-num">${kiroLocal.total?.turns || 0}</strong>
                                <span className="trp-q-muted">工具 ${kiroLocal.total?.tool_calls || 0} 次</span>
                              </div>
                              <div className="trp-q-kpi sub">
                                <span className="trp-q-kpi-lbl">本地 Credits</span>
                                <strong className="trp-q-kpi-num">${fmtCredits(kiroLocal.total?.credits || 0)}</strong>
                                <span className="trp-q-muted">今日 ${fmtCredits(kiroLocal.today?.credits || 0)}</span>
                              </div>
                              <div className="trp-q-kpi sub">
                                <span className="trp-q-kpi-lbl">本地 Token</span>
                                <strong className="trp-q-kpi-num">
                                  ${kiroLocal.total?.total_tokens ? fmtTokens(kiroLocal.total.total_tokens) : "—"}
                                </strong>
                                <span className="trp-q-muted">
                                  ${kiroLocal.total?.total_tokens ? "含本地明细" : "按 Credits 计量"}
                                </span>
                              </div>
                            </div>
                          `
                        : html`<div className="trp-q-muted">共 ${kiroLocal.sessions_count || 0} 个本地会话（近期暂无已完成轮次记录）</div>`}
                    </div>
                  `
                : null}
            </section>
          `
        : null}

      <!-- 4. 活跃会话上下文水位（四引擎兼容） -->
      ${activeContexts.length > 0
        ? html`
            <section className="trp-q-sec">
              <div className="trp-q-head">
                <span className="trp-q-title">🧠 活跃会话上下文水位</span>
                <span className="trp-q-muted">来自当前快照，零额外请求</span>
              </div>
              <div className="trp-q-card">
                <div className="trp-q-list">
                  ${activeContexts.map(
                    (c) => html`
                      <div key=${c.work_id} className="trp-q-ctx-row">
                        <span className="trp-q-ctx-name" title=${c.title}>
                          <span className=${`trp-q-dot ${c.engine}`} />
                          <span className=${`trp-q-etag ${c.engine}`}>${engineBadge(c.engine)}</span>
                          <span className="trp-q-ctx-title">${c.title}</span>
                        </span>
                        <div className="trp-q-track">
                          <div
                            className=${`trp-q-fill ${c.pct >= 80 ? "low" : c.pct >= 55 ? "mid" : "ok"}`}
                            style=${{ width: `${Math.max(3, c.pct || 8)}%` }}
                          />
                        </div>
                        <span className="trp-q-mono trp-q-muted">
                          ${fmtTokens(c.used)}${c.ctx ? `/${fmtTokens(c.ctx)}` : ""}
                        </span>
                      </div>
                    `
                  )}
                </div>
              </div>
            </section>
          `
        : null}
    </div>
  `;
}

export function Overlay({ sdk, usageData, snapshot, toast }) {
  const { html, useState, useEffect, useMemo, useCallback, useRef } = sdk;
  const [open, setOpen] = useState(false);
  const [viewMode, setViewMode] = useState("receipt"); // "receipt" | "quota"
  const [rangeKey, setRangeKey] = useState("today");
  const [engineKey, setEngineKey] = useState("all");
  const [showAllModels, setShowAllModels] = useState(false);
  const [darkMode, setDarkMode] = useState(() => {
    try {
      return localStorage.getItem("trp_ticket_theme") === "dark";
    } catch (_) {
      return false;
    }
  });
  const [receipt, setReceipt] = useState(null);
  const [loading, setLoading] = useState(false);
  const [errMsg, setErrMsg] = useState("");
  const [quotaData, setQuotaData] = useState(null);
  const [quotaLoading, setQuotaLoading] = useState(false);
  const [quotaErr, setQuotaErr] = useState("");
  const receiptCacheRef = useRef({});
  const reqSeqRef = useRef(0);

  useEffect(() => {
    _openPluginModal = (initialView = "receipt") => {
      setViewMode(initialView === "quota" ? "quota" : "receipt");
      setOpen(true);
    };
    return () => {
      _openPluginModal = null;
    };
  }, []);

  useEffect(() => {
    if (!open) return;
    const onKey = (e) => {
      if (e.key === "Escape") setOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  const toggleTheme = useCallback(() => {
    setDarkMode((prev) => {
      const next = !prev;
      try {
        localStorage.setItem("trp_ticket_theme", next ? "dark" : "light");
      } catch (_) {}
      return next;
    });
  }, []);

  const queryReceiptApi = useCallback(
    async (rk, ek, force = false) => {
      const qs = new URLSearchParams();
      qs.set("range", rk);
      qs.set("engine", ek);
      if (force) qs.set("force", "1");
      const data = await sdk.pluginApi(`/receipt?${qs.toString()}`);
      receiptCacheRef.current[`${rk}:${ek}`] = { ts: Date.now(), data };
      return data;
    },
    [sdk]
  );

  const fetchReceipt = useCallback(
    async (force = false) => {
      const cacheKey = `${rangeKey}:${engineKey}`;
      const hit = receiptCacheRef.current[cacheKey];
      const seq = ++reqSeqRef.current;

      // Instant render from client cache when not forcing refresh
      if (!force && hit && Date.now() - hit.ts < 55_000) {
        setReceipt(hit.data);
        setErrMsg("");
        setLoading(false);
        return;
      }
      if (hit) {
        setReceipt(hit.data);
      }

      setLoading(true);
      setErrMsg("");
      try {
        const data = await queryReceiptApi(rangeKey, engineKey, force);
        if (seq === reqSeqRef.current) {
          setReceipt(data);
        }
      } catch (err) {
        if (seq === reqSeqRef.current) {
          setErrMsg(err?.message || "读取本地用量失败");
        }
      } finally {
        if (seq === reqSeqRef.current) {
          setLoading(false);
        }
      }
    },
    [rangeKey, engineKey, queryReceiptApi]
  );

  // Release cached receipt/quota snapshots from browser RAM immediately when modal closes
  useEffect(() => {
    if (open) return;
    receiptCacheRef.current = {};
    setReceipt(null);
    setQuotaData(null);
  }, [open]);

  const fetchQuota = useCallback(
    async (force = false) => {
      setQuotaLoading(true);
      setQuotaErr("");
      try {
        const data = force
          ? await sdk.pluginApi("/quota/refresh", { method: "POST" })
          : await sdk.pluginApi("/quota");
        setQuotaData(data);
      } catch (err) {
        setQuotaErr(err?.message || "读取额度信息失败");
      } finally {
        setQuotaLoading(false);
      }
    },
    [sdk]
  );

  useEffect(() => {
    if (!open) return;
    setShowAllModels(false);
    fetchReceipt(false);
  }, [open, fetchReceipt]);

  useEffect(() => {
    if (!open) return;
    if (!quotaData) {
      fetchQuota(false);
    }
  }, [open, quotaData, fetchQuota]);

  const quotaSummary = useMemo(() => {
    const s = quotaData?.summary || usageData?.summary;
    if (!s) return null;
    const hasAgy =
      s.gemini_5h_pct != null ||
      s.gemini_weekly_pct != null ||
      s.claude_5h_pct != null ||
      s.claude_weekly_pct != null;
    const hasKiro = Boolean(s.kiro_available && s.kiro_credits_remaining != null);
    if (!hasAgy && !hasKiro) return null;
    return {
      gemini_5h_pct: s.gemini_5h_pct,
      gemini_weekly_pct: s.gemini_weekly_pct,
      claude_5h_pct: s.claude_5h_pct,
      claude_weekly_pct: s.claude_weekly_pct,
      kiro_available: s.kiro_available,
      kiro_plan: s.kiro_plan,
      kiro_credits_remaining: s.kiro_credits_remaining,
      kiro_credits_limit: s.kiro_credits_limit,
      kiro_credits_remaining_pct: s.kiro_credits_remaining_pct,
    };
  }, [quotaData, usageData]);

  const activeContexts = useMemo(() => {
    const items = snapshot?.items || [];
    return items
      .filter((it) => {
        if (!["agy", "codex", "opencode", "kiro"].includes(it.source_type)) return false;
        if ((it.memory?.user_stage || "active") !== "active") return false;
        const used = Number(it.worker?.used_tokens || 0);
        const ctx = Number(it.worker?.context_size || 0);
        return used > 0 || ctx > 0;
      })
      .map((it) => {
        const used = Number(it.worker?.used_tokens || 0);
        const ctx = Number(it.worker?.context_size || 0);
        const pct = ctx > 0 ? Math.min(100, Math.round((used / ctx) * 100)) : 0;
        return {
          work_id: it.work_id,
          title: it.title || it.work_id.slice(0, 8),
          engine: it.source_type,
          used,
          ctx,
          pct,
        };
      })
      .sort((a, b) => b.pct - a.pct || b.used - a.used)
      .slice(0, 10);
  }, [snapshot]);

  const handleCopyAscii = useCallback(async () => {
    const txt = receipt?.ascii_receipt || "";
    if (!txt) return;
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(txt);
      } else {
        const ta = document.createElement("textarea");
        ta.value = txt;
        ta.style.position = "fixed";
        ta.style.opacity = "0";
        document.body.appendChild(ta);
        ta.select();
        document.execCommand("copy");
        document.body.removeChild(ta);
      }
      toast?.("✓ 已复制文字小票");
    } catch (_) {
      toast?.("复制失败", "warn");
    }
  }, [receipt, toast]);

  const handleExportPng = useCallback(() => {
    if (!receipt) return;
    try {
      if (exportReceiptPng(receipt, quotaSummary, darkMode)) {
        toast?.("✓ 已保存小票图片");
      }
    } catch (err) {
      toast?.(`保存图片失败: ${err?.message || "未知错误"}`, "warn");
    }
  }, [receipt, quotaSummary, darkMode, toast]);

  if (!open) return null;

  const ranges = [
    ["today", "今日"],
    ["7d", "7 天"],
    ["30d", "30 天"],
  ];
  const engines = [
    ["all", "全部"],
    ["agy", "agy"],
    ["codex", "Codex"],
    ["opencode", "OpenCode"],
    ["kiro", "Kiro"],
  ];

  const allModels = receipt?.models || [];
  const visibleModels = showAllModels ? allModels.slice(0, 10) : allModels.slice(0, 5);
  const hiddenCount = Math.max(0, Math.min(allModels.length, 10) - visibleModels.length);

  const totalDisplay =
    receipt && Number(receipt.total_tokens || 0) === 0 && Number(receipt.kiro_credits || 0) > 0
      ? `${fmtCredits(receipt.kiro_credits)} Cr`
      : fmtTokens(receipt?.total_tokens);

  return html`
    <div className="trp-backdrop" onClick=${() => setOpen(false)}>
      <div className="trp-shell" onClick=${(e) => e.stopPropagation()}>
        <div className="trp-paper-scroll">
          <div key=${viewMode} className="trp-view-stage">
            ${viewMode === "quota"
              ? renderQuotaDashboard(html, { quotaData, quotaLoading, quotaErr, activeContexts })
              : html`
                  <div className=${`trp-ticket ${darkMode ? "is-dark" : ""} ${loading ? "is-syncing" : ""}`}>
                  ${renderSerratedEdge(html, false, darkMode)}
                  <div className="trp-ticket-inner">
                    <div className="trp-brand-head">
                      <div className="trp-brand-title">SWARMUNITY</div>
                      <div className="trp-brand-sub">${darkMode ? "本地 AI 用量暗夜小票" : "本地 AI 用量热敏小票"}</div>
                    </div>

                    ${errMsg
                      ? html`<div className="trp-empty">${errMsg}</div>`
                      : loading && !receipt
                      ? html`<div className="trp-empty">正在统计本地日志…</div>`
                      : !receipt
                      ? html`<div className="trp-empty">暂无数据</div>`
                      : html`
                          <div className="trp-meta">
                            <div className="trp-meta-row">
                              <span>节点：${receipt.node}</span>
                              <span>${receipt.date_label} · ${receipt.range_label}</span>
                            </div>
                            <div className="trp-meta-row">
                              <span>单号：${receipt.receipt_no}</span>
                              <span>会话：${receipt.sessions_count} 个</span>
                            </div>
                          </div>

                          <div className="trp-divider dashed" />

                          <div className="trp-items">
                            <div className="trp-col-head">
                              <span>引擎 / 模型</span>
                              <span>列表估算</span>
                            </div>
                            ${allModels.length === 0
                              ? html`<div className="trp-empty">当前周期暂无本地 Token / Credits 记录</div>`
                              : html`
                                  ${visibleModels.map(
                                    (m) => html`
                                      <div key=${`${m.engine}:${m.model}`} className="trp-item">
                                        <div className="trp-item-top">
                                          <span className="trp-item-name">
                                            <span className=${`trp-eng-chip ${m.engine}`}>${engineBadge(m.engine)}</span>
                                            <span className="trp-model-txt" title=${m.model}>${m.label || m.model}</span>
                                          </span>
                                          <strong className="trp-item-price">${fmtUsd(m.estimated_api_value_usd)}</strong>
                                        </div>
                                        <div className="trp-item-sub">
                                          <span>${formatItemDetail(m)}</span>
                                          <span>${m.turns_count || 0} 轮</span>
                                        </div>
                                      </div>
                                    `
                                  )}
                                  ${hiddenCount > 0 || (showAllModels && allModels.length > 5)
                                    ? html`
                                        <button
                                          type="button"
                                          className="trp-more-btn"
                                          onClick=${() => setShowAllModels((v) => !v)}
                                        >
                                          ${showAllModels ? "收起明细 ▴" : `展开其余 ${hiddenCount} 项 ▾`}
                                        </button>
                                      `
                                    : null}
                                `}
                          </div>

                          <div className="trp-cache-box">
                            <span>⚡ 缓存命中率 ${Number(receipt.cache_hit_rate || 0).toFixed(1)}%</span>
                            <strong>已省 ${fmtUsd(receipt.cache_saved_usd)}</strong>
                          </div>

                          ${quotaSummary
                            ? html`
                                <div className="trp-divider dashed" />
                                <div className="trp-quota">
                                  <div className="trp-col-head">
                                    <span>当前剩余配额</span>
                                    <span>剩余进度</span>
                                  </div>
                                  ${quotaSummary.gemini_5h_pct != null || quotaSummary.gemini_weekly_pct != null
                                    ? html`
                                        <div className="trp-quota-item">
                                          <div className="trp-quota-row">
                                            <span>agy · Gemini</span>
                                            <strong>
                                              ${quotaSummary.gemini_5h_pct ?? "—"}% / ${quotaSummary.gemini_weekly_pct ?? "—"}%
                                            </strong>
                                          </div>
                                          <div className="trp-quota-track">
                                            <div
                                              className=${`trp-quota-fill ${pctLevelClass(
                                                Number(quotaSummary.gemini_5h_pct ?? quotaSummary.gemini_weekly_pct ?? 0)
                                              )}`}
                                              style=${{
                                                width: `${Math.max(
                                                  2,
                                                  Math.min(
                                                    100,
                                                    Number(quotaSummary.gemini_5h_pct ?? quotaSummary.gemini_weekly_pct ?? 0)
                                                  )
                                                )}%`,
                                              }}
                                            />
                                          </div>
                                        </div>
                                      `
                                    : null}
                                  ${quotaSummary.claude_5h_pct != null || quotaSummary.claude_weekly_pct != null
                                    ? html`
                                        <div className="trp-quota-item">
                                          <div className="trp-quota-row">
                                            <span>agy · Claude/GPT</span>
                                            <strong>
                                              ${quotaSummary.claude_5h_pct ?? "—"}% / ${quotaSummary.claude_weekly_pct ?? "—"}%
                                            </strong>
                                          </div>
                                          <div className="trp-quota-track">
                                            <div
                                              className=${`trp-quota-fill ${pctLevelClass(
                                                Number(quotaSummary.claude_5h_pct ?? quotaSummary.claude_weekly_pct ?? 0)
                                              )}`}
                                              style=${{
                                                width: `${Math.max(
                                                  2,
                                                  Math.min(
                                                    100,
                                                    Number(quotaSummary.claude_5h_pct ?? quotaSummary.claude_weekly_pct ?? 0)
                                                  )
                                                )}%`,
                                              }}
                                            />
                                          </div>
                                        </div>
                                      `
                                    : null}
                                  ${quotaSummary.kiro_available && quotaSummary.kiro_credits_remaining != null
                                    ? html`
                                        <div className="trp-quota-item">
                                          <div className="trp-quota-row">
                                            <span>Kiro${quotaSummary.kiro_plan ? ` · ${quotaSummary.kiro_plan}` : ""}</span>
                                            <strong>
                                              ${fmtCredits(quotaSummary.kiro_credits_remaining)}/${fmtCredits(
                                                quotaSummary.kiro_credits_limit
                                              )} Cr
                                            </strong>
                                          </div>
                                          <div className="trp-quota-track">
                                            <div
                                              className="trp-quota-fill kiro"
                                              style=${{
                                                width: `${Math.max(
                                                  2,
                                                  Math.min(100, Number(quotaSummary.kiro_credits_remaining_pct ?? 100))
                                                )}%`,
                                              }}
                                            />
                                          </div>
                                        </div>
                                      `
                                    : null}
                                </div>
                              `
                            : null}

                          <div className="trp-divider double" />

                          <div className="trp-totals">
                            <div className="trp-total-row main">
                              <span>总计用量</span>
                              <strong>${totalDisplay}</strong>
                            </div>
                            <div className="trp-total-row value">
                              <span>官方列表等价</span>
                              <strong>${fmtUsd(receipt.estimated_api_value_usd)}</strong>
                            </div>
                            <div className="trp-total-sub">
                              <span>工具调用 ${receipt.tool_calls_count || 0} 次 · 共 ${receipt.turns_count || 0} 轮</span>
                              <span>非实付 · 仅本地日志</span>
                            </div>
                          </div>

                          <div className="trp-divider dashed" />

                          <div className="trp-footer">
                            <div className="trp-fun">☕ ${receipt.fun_comparison || ""}</div>
                            <div className="trp-thanks">感谢使用 SWARMUNITY · 祝开发顺利</div>
                            ${renderBarcode(html, receipt.barcode_text || receipt.receipt_no || "SWARMUNITY", darkMode)}
                          </div>
                        `}
                  </div>
                    ${renderSerratedEdge(html, true, darkMode)}
                  </div>
                `}
          </div>
        </div>

        <aside className="trp-side-dock" aria-label="小票控制栏">
          <div className="trp-dock-sec">
            <div className="trp-dock-lbl">视图</div>
            <div className="trp-dock-grid2">
              <button
                type="button"
                className=${`trp-mini-btn ${viewMode === "receipt" ? "active" : ""}`}
                onClick=${() => setViewMode("receipt")}
              >
                🧾 小票
              </button>
              <button
                type="button"
                className=${`trp-mini-btn ${viewMode === "quota" ? "active" : ""}`}
                onClick=${() => setViewMode("quota")}
              >
                📊 额度
              </button>
            </div>
          </div>

          ${viewMode === "receipt"
            ? html`
                <div className="trp-dock-sec">
                  <div className="trp-dock-lbl">统计周期</div>
                  <div className="trp-dock-grid3">
                    ${ranges.map(
                      ([k, lbl]) => html`
                        <button
                          key=${k}
                          type="button"
                          className=${`trp-eng-tab ${rangeKey === k ? "active" : ""}`}
                          onClick=${() => setRangeKey(k)}
                        >
                          ${lbl}
                        </button>
                      `
                    )}
                  </div>
                </div>

                <div className="trp-dock-sec">
                  <div className="trp-dock-lbl">引擎筛选</div>
                  <div className="trp-dock-wrap">
                    ${engines.map(
                      ([ek, elbl]) => html`
                        <button
                          key=${ek}
                          type="button"
                          className=${`trp-eng-tab ${engineKey === ek ? "active" : ""}`}
                          onClick=${() => setEngineKey(ek)}
                        >
                          ${elbl}
                        </button>
                      `
                    )}
                  </div>
                </div>

                <div className="trp-dock-sec">
                  <div className="trp-dock-lbl">样式与导出</div>
                  <div className="trp-dock-col">
                    <button
                      type="button"
                      className="trp-mini-btn"
                      onClick=${toggleTheme}
                    >
                      ${darkMode ? "☀ 切换热敏纸" : "🌙 切换暗夜票"}
                    </button>
                    <button
                      type="button"
                      className="trp-mini-btn"
                      disabled=${!receipt}
                      onClick=${handleCopyAscii}
                    >
                      📋 复制纯文本
                    </button>
                    <button
                      type="button"
                      className="trp-mini-btn primary"
                      disabled=${!receipt}
                      onClick=${handleExportPng}
                    >
                      🖼 保存高清 PNG
                    </button>
                    <button
                      type="button"
                      className="trp-mini-btn"
                      disabled=${loading}
                      onClick=${() => fetchReceipt(true)}
                    >
                      ${loading ? "刷新中…" : "↻ 刷新日志"}
                    </button>
                  </div>
                </div>
              `
            : html`
                <div className="trp-dock-sec">
                  <div className="trp-dock-lbl">操作</div>
                  <div className="trp-dock-col">
                    <button
                      type="button"
                      className="trp-mini-btn primary"
                      disabled=${quotaLoading}
                      onClick=${() => fetchQuota(true)}
                    >
                      ${quotaLoading ? "刷新中…" : "↻ 刷新额度"}
                    </button>
                  </div>
                </div>
              `}

          <button
            type="button"
            className="trp-mini-btn trp-dock-close"
            onClick=${() => setOpen(false)}
          >
            ✕ 关闭
          </button>
        </aside>
      </div>
    </div>
  `;
}

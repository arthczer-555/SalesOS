"use client";

import { Fragment, useMemo, useState } from "react";
import Link from "next/link";
import { catalogEntries } from "@/lib/usage/catalog";
import type { FeatureUser, UsageReport } from "@/lib/usage/report";

export type RecentLog = {
  id: string;
  userId: string;
  userName: string;
  featureKey: string;
  featureLabel: string;
  group: string;
  model: string;
  /** Input total, cache compris. */
  inputTokens: number;
  cacheReadTokens: number;
  outputTokens: number;
  costUsd: number;
  createdAt: string;
};

function fmtCost(usd: number) {
  if (usd === 0) return "$0";
  if (usd < 0.001) return "< $0.001";
  if (usd < 10) return `$${usd.toFixed(3)}`;
  return `$${usd.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}
function fmtTokens(n: number) {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(0)}k`;
  return String(n);
}
function fmtPct(part: number, total: number) {
  if (total <= 0) return "0%";
  const v = (part / total) * 100;
  return v > 0 && v < 1 ? "<1%" : `${Math.round(v)}%`;
}
function fmtDateShort(iso: string) {
  return new Date(iso).toLocaleDateString("en-GB", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
}
function initials(name: string) {
  return name.split(/[\s@.()]+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join("");
}
function sinceLabel(iso: string) {
  const h = (Date.now() - new Date(iso).getTime()) / 3_600_000;
  if (h < 1) return "< 1h ago";
  if (h < 24) return `${Math.round(h)}h ago`;
  const d = Math.floor(h / 24);
  if (d < 7) return `${d}d ago`;
  return new Date(iso).toLocaleDateString("en-GB", { day: "2-digit", month: "short" });
}
function whoLine(users: FeatureUser[], max = 3) {
  const shown = users.slice(0, max).map((u) => `${u.name} ${fmtCost(u.costUsd)}`);
  const rest = users.length - max;
  return shown.join(", ") + (rest > 0 ? `, +${rest}` : "");
}

const MODEL_COLORS: Record<string, { bg: string; text: string }> = {
  "haiku-4-5":   { bg: "#f0fdf4", text: "#166534" },
  "sonnet-4-6":  { bg: "#eff6ff", text: "#1d4ed8" },
  "sonnet-5-5":  { bg: "#eff6ff", text: "#1d4ed8" },
  "opus-4-6":    { bg: "#fdf4ff", text: "#7e22ce" },
  "opus-4-8":    { bg: "#fdf4ff", text: "#7e22ce" },
};

function shortModel(model: string) {
  return model.replace("claude-", "").replace(/-\d{8}$/, "");
}

// Clé de log feature -> clé de préférence modèle de l'admin (absent = modèle en dur).
const FEATURE_TO_PREF: Record<string, string> = {
  chat:                    "chat",
  conversations:           "chat",
  briefing:                "briefing",
  deals_score:             "deals_score",
  deals_score_batch:       "deals_score",
  deals_analyze:           "deals_analyze",
  deals_loss_analyze:      "deals_analyze",
  deals_email:             "deals_email",
  prospection_generate:    "prospection",
  sales_coach_analyze:        "sales_coach",
  sales_coach_analyze_client: "sales_coach",
  sales_coach_email_draft:    "sales_coach",
  sales_coach_recap:          "meeting_recap",
  sales_coach_call_facts:     "call_facts",
  clients_enrich_fields:      "clients",
  clients_refresh_fields:     "clients",
  clients_health_summary:     "clients",
  clients_health_tone:        "clients",
  clients_coach_brief:        "clients",
  clients_deal_recap:         "clients",
  marketing_content_analyze:  "marketing",
  marketing_content_theme:    "marketing",
  marketing_linkedin_analyze: "marketing",
  rag_insights:               "rag_insights",
  rag_gaps:                   "rag_gaps",
  prospecting_research:       "prospecting_research",
  prospecting_write:          "prospecting_write",
  prospecting_step:           "prospecting_write",
  prospecting_propose:        "prospecting_write",
  prospecting_distill:        "prospecting_write",
  agents:                     "agents",
  agents_design:              "agents",
  orgchart_classify:          "orgchart",
};

// Modèle par défaut par clé de préférence (aligné sur model-preferences-admin.tsx).
const PREF_DEFAULTS: Record<string, string> = {
  chat:           "claude-haiku-4-5-20251001",
  briefing:       "claude-haiku-4-5-20251001",
  deals_score:    "claude-haiku-4-5-20251001",
  deals_analyze:  "claude-sonnet-5-5",
  deals_email:    "claude-haiku-4-5-20251001",
  prospection:    "claude-haiku-4-5-20251001",
  sales_coach:    "claude-haiku-4-5-20251001",
  meeting_recap:  "claude-haiku-4-5-20251001",
  call_facts:     "claude-sonnet-5-5",
  clients:        "claude-sonnet-5-5",
  marketing:      "claude-sonnet-5-5",
  rag_insights:   "claude-haiku-4-5-20251001",
  rag_gaps:       "claude-sonnet-5-5",
  prospecting_write:    "claude-sonnet-5-5",
  prospecting_research: "claude-haiku-4-5-20251001",
  agents:         "claude-sonnet-5-5",
  orgchart:       "claude-sonnet-5-5",
};

const TH = "text-left px-4 py-3 text-xs font-semibold";

export function UsageTabs({
  report,
  recentLogs,
  globalModelPrefs = {},
  ranges,
  activeRange,
  pricingNote,
}: {
  report: UsageReport;
  recentLogs: RecentLog[];
  globalModelPrefs?: Record<string, string>;
  ranges: { key: string; label: string }[];
  activeRange: string;
  pricingNote: string;
}) {
  const [tab, setTab] = useState<"features" | "users" | "grid" | "activity" | "catalog">("features");
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [filterUser, setFilterUser] = useState("");
  const [filterGroup, setFilterGroup] = useState("");

  const t = report.totals;
  const statsByKey = useMemo(() => {
    const m = new Map<string, { calls: number; costUsd: number; models: string[] }>();
    for (const g of report.groups) for (const f of g.features) m.set(f.key, f);
    return m;
  }, [report]);
  const groupNames = report.groups.map((g) => g.group);

  const toggle = (group: string) =>
    setOpen((prev) => {
      const next = new Set(prev);
      if (next.has(group)) next.delete(group);
      else next.add(group);
      return next;
    });

  const TABS = [
    { id: "features", label: "By feature" },
    { id: "users",    label: "By user" },
    { id: "grid",     label: "User × Feature" },
    { id: "activity", label: "Activity" },
    { id: "catalog",  label: "Features & Models" },
  ] as const;

  return (
    <div>
      {/* Périodes */}
      <div className="flex flex-wrap items-center gap-2 mb-5">
        {ranges.map((r) => (
          <Link
            key={r.key}
            href={`/admin/logs?range=${r.key}`}
            className="text-xs px-3 py-1.5 rounded-lg font-medium transition-colors"
            style={{
              background: activeRange === r.key ? "#f01563" : "#f5f5f5",
              color: activeRange === r.key ? "#fff" : "#555",
            }}
          >
            {r.label}
          </Link>
        ))}
      </div>

      {/* Totaux */}
      <div className="grid gap-3 mb-6" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(180px, 1fr))" }}>
        {[
          { label: "Estimated cost", value: fmtCost(t.costUsd), accent: true },
          { label: "Claude calls", value: t.calls.toLocaleString("en-GB") },
          { label: "Tokens in", value: fmtTokens(t.inputTokens + t.cacheReadTokens + t.cacheWriteTokens), sub: t.cacheReadTokens > 0 ? `${fmtTokens(t.cacheReadTokens)} from cache` : undefined },
          { label: "Tokens out", value: fmtTokens(t.outputTokens) },
        ].map((c) => (
          <div key={c.label} className="rounded-xl border px-4 py-3" style={{ borderColor: "#eee", background: "#fff" }}>
            <p className="text-[11px] font-medium" style={{ color: "#888" }}>{c.label}</p>
            <p className="text-xl font-bold mt-0.5" style={{ color: c.accent ? "#f01563" : "#111" }}>{c.value}</p>
            {c.sub && <p className="text-[11px]" style={{ color: "#aaa" }}>{c.sub}</p>}
          </div>
        ))}
      </div>

      {report.unpricedModels.length > 0 && (
        <p className="text-xs mb-4 px-3 py-2 rounded-lg" style={{ background: "#fffbeb", color: "#92400e" }}>
          Model with no price in lib/usage/pricing.ts, counted at Sonnet 4.6 rates: {report.unpricedModels.join(", ")}
        </p>
      )}

      {/* Onglets */}
      <div className="flex gap-1 mb-6 border-b" style={{ borderColor: "#eee" }}>
        {TABS.map((tb) => (
          <button
            key={tb.id}
            onClick={() => setTab(tb.id)}
            className="text-sm px-4 py-2.5 font-medium transition-colors"
            style={{
              color: tab === tb.id ? "#f01563" : "#888",
              borderBottom: tab === tb.id ? "2px solid #f01563" : "2px solid transparent",
              marginBottom: -1,
            }}
          >
            {tb.label}
          </button>
        ))}
      </div>

      {/* ── Par feature (groupe produit -> appels) ─────────────────────────── */}
      {tab === "features" && (
        <div className="rounded-xl border overflow-hidden" style={{ borderColor: "#eee" }}>
          <table className="w-full text-sm">
            <thead>
              <tr style={{ background: "#f9f9f9", borderBottom: "1px solid #eee" }}>
                {["Feature / call", "Calls", "Tokens in", "Tokens out", "Cost", "Share", "Who"].map((h) => (
                  <th key={h} className={TH} style={{ color: "#555" }}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {report.groups.map((g) => {
                const isOpen = open.has(g.group);
                return (
                  <Fragment key={g.group}>
                    <tr
                      onClick={() => toggle(g.group)}
                      className="cursor-pointer"
                      style={{ borderBottom: "1px solid #f0f0f0", background: isOpen ? "#fff7fa" : "#fff" }}
                    >
                      <td className="px-4 py-3 text-xs font-semibold" style={{ color: "#111" }}>
                        <span className="inline-block w-4" style={{ color: "#bbb" }}>{isOpen ? "▾" : "▸"}</span>
                        {g.group}
                        <span className="ml-2 font-normal" style={{ color: "#aaa" }}>{g.features.length} call type{g.features.length > 1 ? "s" : ""}</span>
                      </td>
                      <td className="px-4 py-3 text-xs font-semibold" style={{ color: "#111" }}>{g.calls.toLocaleString("en-GB")}</td>
                      <td className="px-4 py-3 text-xs" style={{ color: "#555" }}>{fmtTokens(g.inputTokens + g.cacheReadTokens + g.cacheWriteTokens)}</td>
                      <td className="px-4 py-3 text-xs" style={{ color: "#555" }}>{fmtTokens(g.outputTokens)}</td>
                      <td className="px-4 py-3">
                        <span className="text-xs font-semibold px-2 py-0.5 rounded-full" style={{ background: "#fff0f5", color: "#f01563" }}>{fmtCost(g.costUsd)}</span>
                      </td>
                      <td className="px-4 py-3 text-xs" style={{ color: "#555" }}>{fmtPct(g.costUsd, t.costUsd)}</td>
                      <td className="px-4 py-3 text-[11px]" style={{ color: "#888" }}>{whoLine(g.users)}</td>
                    </tr>
                    {isOpen && g.features.map((f) => (
                      <tr key={f.key} style={{ borderBottom: "1px solid #f7f7f7", background: "#fcfcfc" }}>
                        <td className="pl-10 pr-4 py-2.5 text-xs" style={{ color: "#111" }}>
                          <div className="font-medium">{f.label}</div>
                          <div className="text-[11px]" style={{ color: "#aaa" }}>
                            {f.description} · <code>{f.key}</code> · {f.models.map(shortModel).join(", ")}
                          </div>
                        </td>
                        <td className="px-4 py-2.5 text-xs" style={{ color: "#111" }}>{f.calls.toLocaleString("en-GB")}</td>
                        <td className="px-4 py-2.5 text-xs" style={{ color: "#555" }}>{fmtTokens(f.inputTokens + f.cacheReadTokens + f.cacheWriteTokens)}</td>
                        <td className="px-4 py-2.5 text-xs" style={{ color: "#555" }}>{fmtTokens(f.outputTokens)}</td>
                        <td className="px-4 py-2.5 text-xs font-medium" style={{ color: "#f01563" }}>
                          {fmtCost(f.costUsd)}
                          <div className="text-[10px] font-normal" style={{ color: "#aaa" }}>{fmtCost(f.costUsd / Math.max(f.calls, 1))} / call</div>
                        </td>
                        <td className="px-4 py-2.5 text-xs" style={{ color: "#888" }}>{fmtPct(f.costUsd, t.costUsd)}</td>
                        <td className="px-4 py-2.5 text-[11px]" style={{ color: "#888" }}>{whoLine(f.users)}</td>
                      </tr>
                    ))}
                  </Fragment>
                );
              })}
              {report.groups.length === 0 && (
                <tr><td colSpan={7} className="px-4 py-8 text-center text-xs" style={{ color: "#aaa" }}>No calls in this period</td></tr>
              )}
            </tbody>
          </table>
        </div>
      )}

      {/* ── Par utilisateur ─────────────────────────────────────────────── */}
      {tab === "users" && (
        <div className="rounded-xl border overflow-hidden" style={{ borderColor: "#eee" }}>
          <table className="w-full text-sm">
            <thead>
              <tr style={{ background: "#f9f9f9", borderBottom: "1px solid #eee" }}>
                {["User", "Calls", "Tokens in", "Tokens out", "Cost", "Top calls", "Last activity"].map((h) => (
                  <th key={h} className={TH} style={{ color: "#555" }}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {report.users.map((u, i) => (
                <tr key={u.id} style={{ borderBottom: i < report.users.length - 1 ? "1px solid #f5f5f5" : undefined }}>
                  <td className="px-4 py-3">
                    <div className="flex items-center gap-2.5">
                      <div className="w-7 h-7 rounded-full flex items-center justify-center text-xs font-semibold shrink-0" style={{ background: "#f01563", color: "#fff" }}>
                        {initials(u.name)}
                      </div>
                      <span className="font-medium text-xs" style={{ color: "#111" }}>{u.name}</span>
                    </div>
                  </td>
                  <td className="px-4 py-3 text-xs font-semibold" style={{ color: "#111" }}>{u.calls.toLocaleString("en-GB")}</td>
                  <td className="px-4 py-3 text-xs" style={{ color: "#555" }}>{fmtTokens(u.inputTokens + u.cacheReadTokens + u.cacheWriteTokens)}</td>
                  <td className="px-4 py-3 text-xs" style={{ color: "#555" }}>{fmtTokens(u.outputTokens)}</td>
                  <td className="px-4 py-3">
                    <span className="text-xs font-semibold px-2 py-0.5 rounded-full" style={{ background: "#fff0f5", color: "#f01563" }}>{fmtCost(u.costUsd)}</span>
                  </td>
                  <td className="px-4 py-3 text-[11px]" style={{ color: "#888" }}>
                    {u.features.slice(0, 3).map((f) => `${f.label} ${fmtCost(f.costUsd)}`).join(", ")}
                  </td>
                  <td className="px-4 py-3 text-xs" style={{ color: "#888" }}>{sinceLabel(u.lastSeen)}</td>
                </tr>
              ))}
              {report.users.length === 0 && (
                <tr><td colSpan={7} className="px-4 py-8 text-center text-xs" style={{ color: "#aaa" }}>No calls in this period</td></tr>
              )}
            </tbody>
          </table>
        </div>
      )}

      {/* ── User × Feature (coût) ──────────────────────────────────────── */}
      {tab === "grid" && (
        <div className="overflow-x-auto rounded-xl border" style={{ borderColor: "#eee" }}>
          <table className="text-xs" style={{ borderCollapse: "collapse" }}>
            <thead>
              <tr style={{ background: "#f9f9f9" }}>
                <th className="px-4 py-3 text-left font-semibold sticky left-0" style={{ color: "#555", background: "#f9f9f9", minWidth: 160, borderBottom: "1px solid #eee", borderRight: "1px solid #eee" }}>
                  User
                </th>
                {groupNames.map((g) => (
                  <th key={g} className="px-3 py-3 font-semibold whitespace-nowrap" style={{ color: "#555", borderBottom: "1px solid #eee", borderLeft: "1px solid #f0f0f0" }}>
                    {g}
                  </th>
                ))}
                <th className="px-3 py-3 font-semibold" style={{ color: "#555", borderBottom: "1px solid #eee", borderLeft: "1px solid #eee" }}>Total</th>
              </tr>
            </thead>
            <tbody>
              {report.users.map((u, ri) => {
                const byGroup = new Map(u.groups.map((g) => [g.group, g]));
                return (
                  <tr key={u.id} style={{ borderBottom: ri < report.users.length - 1 ? "1px solid #f5f5f5" : undefined }}>
                    <td className="px-4 py-2.5 font-medium sticky left-0" style={{ color: "#111", background: "#fff", borderRight: "1px solid #eee" }}>
                      {u.name}
                    </td>
                    {groupNames.map((g) => {
                      const cell = byGroup.get(g);
                      return (
                        <td key={g} className="px-3 py-2.5 text-center whitespace-nowrap" style={{ borderLeft: "1px solid #f0f0f0", background: cell ? "#fff0f5" : undefined }} title={cell ? `${cell.calls} calls` : undefined}>
                          {cell ? <span className="font-semibold" style={{ color: "#f01563" }}>{fmtCost(cell.costUsd)}</span> : <span style={{ color: "#ddd" }}>-</span>}
                        </td>
                      );
                    })}
                    <td className="px-3 py-2.5 text-center font-semibold whitespace-nowrap" style={{ color: "#111", borderLeft: "1px solid #eee" }}>{fmtCost(u.costUsd)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {/* ── Activité ─────────────────────────────────────────────────────── */}
      {tab === "activity" && (
        <div>
          <div className="flex items-center justify-between mb-3">
            <h3 className="text-sm font-semibold" style={{ color: "#111" }}>Latest calls of the period</h3>
            <div className="flex gap-2">
              <select
                value={filterUser}
                onChange={(e) => setFilterUser(e.target.value)}
                className="text-xs px-2 py-1.5 rounded-lg border outline-none"
                style={{ borderColor: "#e5e5e5", color: "#555" }}
              >
                <option value="">All users</option>
                {report.users.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
              </select>
              <select
                value={filterGroup}
                onChange={(e) => setFilterGroup(e.target.value)}
                className="text-xs px-2 py-1.5 rounded-lg border outline-none"
                style={{ borderColor: "#e5e5e5", color: "#555" }}
              >
                <option value="">All features</option>
                {groupNames.map((g) => <option key={g} value={g}>{g}</option>)}
              </select>
            </div>
          </div>
          <div className="rounded-xl border overflow-hidden" style={{ borderColor: "#eee" }}>
            <table className="w-full text-xs">
              <thead>
                <tr style={{ background: "#f9f9f9", borderBottom: "1px solid #eee" }}>
                  {["Date", "User", "Feature", "Call", "Tokens in", "Tokens out", "Cost", "Model"].map((h) => (
                    <th key={h} className="text-left px-3 py-2.5 font-semibold" style={{ color: "#555" }}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {recentLogs
                  .filter((l) => (!filterUser || l.userId === filterUser) && (!filterGroup || l.group === filterGroup))
                  .slice(0, 200)
                  .map((l) => (
                    <tr key={l.id} style={{ borderBottom: "1px solid #f5f5f5" }}>
                      <td className="px-3 py-2" style={{ color: "#888", whiteSpace: "nowrap" }}>{fmtDateShort(l.createdAt)}</td>
                      <td className="px-3 py-2 font-medium" style={{ color: "#111" }}>{l.userName}</td>
                      <td className="px-3 py-2" style={{ color: "#555" }}>{l.group}</td>
                      <td className="px-3 py-2">
                        <span className="px-1.5 py-0.5 rounded text-[10px]" style={{ background: "#f0f4ff", color: "#3730a3" }}>{l.featureLabel}</span>
                      </td>
                      <td className="px-3 py-2" style={{ color: "#555" }}>
                        {fmtTokens(l.inputTokens)}
                        {l.cacheReadTokens > 0 && <span style={{ color: "#aaa" }}> ({fmtTokens(l.cacheReadTokens)} cache)</span>}
                      </td>
                      <td className="px-3 py-2" style={{ color: "#555" }}>{fmtTokens(l.outputTokens)}</td>
                      <td className="px-3 py-2 font-medium" style={{ color: "#f01563" }}>{fmtCost(l.costUsd)}</td>
                      <td className="px-3 py-2" style={{ color: "#aaa" }}>{shortModel(l.model)}</td>
                    </tr>
                  ))}
                {recentLogs.length === 0 && (
                  <tr><td colSpan={8} className="px-4 py-8 text-center text-xs" style={{ color: "#aaa" }}>No calls in this period</td></tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* ── Catalogue features & modèles ────────────────────────────────── */}
      {tab === "catalog" && (
        <div className="space-y-2">
          <div className="flex items-center gap-4 mb-4">
            <div className="flex items-center gap-1.5">
              <span style={{ width: 8, height: 8, borderRadius: "50%", background: "#16a34a", display: "inline-block" }} />
              <span className="text-xs" style={{ color: "#888" }}>Model configurable in Admin</span>
            </div>
            <div className="flex items-center gap-1.5">
              <span style={{ width: 8, height: 8, borderRadius: "50%", background: "#d1d5db", display: "inline-block" }} />
              <span className="text-xs" style={{ color: "#888" }}>Fixed model (not configurable)</span>
            </div>
          </div>
          {catalogEntries().map((entry) => {
            const stat = statsByKey.get(entry.key);
            const prefKey = FEATURE_TO_PREF[entry.key];
            const configurable = !!prefKey;
            const modelFull = prefKey ? (globalModelPrefs[prefKey] ?? PREF_DEFAULTS[prefKey]) : stat?.models[0];
            const model = modelFull ? shortModel(modelFull) : null;
            const color = (model && MODEL_COLORS[model]) || { bg: "#f5f5f5", text: "#888" };
            return (
              <div
                key={entry.key}
                className="flex items-center gap-4 rounded-xl border px-4 py-3"
                style={{ borderColor: "#eee", background: configurable ? "#fff" : "#fafafa" }}
              >
                <span style={{ width: 8, height: 8, borderRadius: "50%", flexShrink: 0, background: configurable ? "#16a34a" : "#d1d5db" }} />
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-semibold" style={{ color: "#111" }}>{entry.group} · {entry.label}</span>
                    {!stat && (
                      <span className="text-[10px] px-1.5 py-0.5 rounded" style={{ background: "#f5f5f5", color: "#bbb" }}>
                        not called in this period
                      </span>
                    )}
                  </div>
                  <p className="text-[11px] mt-0.5" style={{ color: "#aaa" }}>{entry.description} · <code>{entry.key}</code></p>
                </div>
                <div className="flex items-center gap-3 shrink-0">
                  {stat && <span className="text-[11px]" style={{ color: "#888" }}>{stat.calls} calls · {fmtCost(stat.costUsd)}</span>}
                  {model && (
                    <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full" style={{ background: configurable ? color.bg : "#f3f4f6", color: configurable ? color.text : "#9ca3af" }}>
                      {model}{!configurable && " - fixed"}
                    </span>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      <p className="text-[11px] mt-6" style={{ color: "#aaa" }}>{pricingNote}</p>
    </div>
  );
}

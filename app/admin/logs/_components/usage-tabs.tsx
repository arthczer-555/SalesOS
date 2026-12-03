"use client";

import { useState, useMemo } from "react";

type UserStat = {
  id: string; name: string; calls: number;
  inputTokens: number; outputTokens: number; costUsd: number;
  lastSeen: string; features: string[];
};
type FeatureStat = {
  feature: string; label: string; calls: number;
  inputTokens: number; outputTokens: number; costUsd: number;
};
type RawLog = {
  id: string; user_id: string; userName: string; model: string;
  feature: string | null; featureLabel: string;
  input_tokens: number; output_tokens: number; costUsd: number; created_at: string;
};

// days: 0 = tout, -1 = journée en cours (depuis minuit local), n > 0 = fenêtre glissante de n jours
const DATE_RANGES = [
  { label: "Today", days: -1 },
  { label: "7d",    days: 7 },
  { label: "30d",   days: 30 },
  { label: "3 months", days: 90 },
  { label: "All",  days: 0 },
];

function fmtCost(usd: number) {
  if (usd < 0.001) return "< $0.001";
  return `$${usd.toFixed(3)}`;
}
function fmtTokens(n: number) {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(0)}k`;
  return String(n);
}
function fmtDate(iso: string) {
  return new Date(iso).toLocaleDateString("en-GB", { day: "2-digit", month: "2-digit", year: "2-digit", hour: "2-digit", minute: "2-digit" });
}
function fmtDateShort(iso: string) {
  return new Date(iso).toLocaleDateString("en-GB", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
}
function initials(name: string) {
  return name.split(/[\s@.]+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join("");
}
function sinceLabel(iso: string) {
  const diff = Date.now() - new Date(iso).getTime();
  const h = diff / 3_600_000;
  if (h < 1) return "< 1h ago";
  if (h < 24) return `${Math.round(h)}h ago`;
  const d = Math.floor(h / 24);
  if (d < 7) return `${d}d ago`;
  return new Date(iso).toLocaleDateString("en-GB", { day: "2-digit", month: "short" });
}

function startOfTodayMs() {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

function filterByDays<T extends { created_at: string }>(items: T[], days: number): T[] {
  if (days === 0) return items;
  const cutoff = days === -1 ? startOfTodayMs() : Date.now() - days * 86_400_000;
  return items.filter((i) => new Date(i.created_at).getTime() >= cutoff);
}

const FEATURE_DESCRIPTIONS: Record<string, string> = {
  chat:                    "CoachelloAI tab - every message sent to the bot",
  conversations:           "CoachelloAI tab - automatic conversation title generation (first message only)",
  briefing:                "Briefing tab - pre-meeting summary (HubSpot context + calendar)",
  prospection_search:      "Prospecting tab - AI prospect search (natural language)",
  prospection_generate:    "Prospecting tab - prospecting email generation",
  prospection_details:     "Prospecting tab - inferring context fields from HubSpot",
  deals_analyze:           "Deals tab - opportunity analysis",
  deals_loss_analyze:      "Deals tab - closed lost analysis",
  deals_email:             "Deals tab - deal follow-up email generation",
  deals_score:             "Deals tab - automatic deal scoring",
  deals_score_batch:       "Deals - bi-monthly scoring batch (Batch API, half price)",
  prospecting_research:    "Prospecting - research brief per prospect (LinkedIn, news, jobs, CRM)",
  prospecting_write:       "Prospecting - full sequence writing per prospect",
  prospecting_step:        "Prospecting - single step regeneration and quick email",
  prospecting_propose:     "Prospecting - Build with AI sequence proposal",
  prospecting_distill:     "Prospecting - persona messaging distilled from Notion",
};

const MODEL_COLORS: Record<string, { bg: string; text: string }> = {
  "haiku-4-5":   { bg: "#f0fdf4", text: "#166534" },
  "sonnet-4-6":  { bg: "#eff6ff", text: "#1d4ed8" },
  "sonnet-5-5":  { bg: "#eff6ff", text: "#1d4ed8" },
  "opus-4-6":    { bg: "#fdf4ff", text: "#7e22ce" },
};

function shortModel(model: string) {
  return model.replace("claude-", "").replace("-20251001", "");
}

// Re-aggregate byUser from raw logs given a date range
function reAggregate(rawLogs: RawLog[], days: number) {
  const filtered = filterByDays(rawLogs, days);
  const byUser = new Map<string, UserStat>();
  const byFeature = new Map<string, { feature: string; label: string; calls: number; inputTokens: number; outputTokens: number; costUsd: number }>();
  const byUserFeature: Record<string, Record<string, number>> = {};
  const featureModels: Record<string, Set<string>> = {};

  for (const log of filtered) {
    // user
    const cur = byUser.get(log.user_id) ?? { id: log.user_id, name: log.userName, calls: 0, inputTokens: 0, outputTokens: 0, costUsd: 0, lastSeen: log.created_at, features: [] as string[] };
    cur.calls++;
    cur.inputTokens += log.input_tokens;
    cur.outputTokens += log.output_tokens;
    cur.costUsd += log.costUsd;
    if (log.created_at > cur.lastSeen) cur.lastSeen = log.created_at;
    if (log.feature && !cur.features.includes(log.feature)) cur.features.push(log.feature);
    byUser.set(log.user_id, cur);

    // feature
    const fk = log.feature ?? "unknown";
    const fc = byFeature.get(fk) ?? { feature: fk, label: log.featureLabel, calls: 0, inputTokens: 0, outputTokens: 0, costUsd: 0 };
    fc.calls++; fc.inputTokens += log.input_tokens; fc.outputTokens += log.output_tokens; fc.costUsd += log.costUsd;
    byFeature.set(fk, fc);

    // feature → models
    if (!featureModels[fk]) featureModels[fk] = new Set();
    featureModels[fk].add(shortModel(log.model));

    // user × feature
    if (!byUserFeature[log.user_id]) byUserFeature[log.user_id] = {};
    byUserFeature[log.user_id][fk] = (byUserFeature[log.user_id][fk] ?? 0) + 1;
  }

  // Serialise Sets
  const featureModelsArr: Record<string, string[]> = {};
  for (const [k, v] of Object.entries(featureModels)) featureModelsArr[k] = Array.from(v);

  return {
    byUser: Array.from(byUser.values()).sort((a, b) => b.costUsd - a.costUsd),
    byFeature: Array.from(byFeature.values()).sort((a, b) => b.costUsd - a.costUsd),
    byUserFeature,
    filteredLogs: filtered,
    allFeatures: Array.from(byFeature.keys()),
    featureModels: featureModelsArr,
  };
}

// Maps feature log key → admin model preference key (undefined = hardcoded, not configurable)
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
};

// Default model per admin pref key (matches model-preferences-admin.tsx)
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
};

export function UsageTabs({
  byUser: initialByUser,
  byFeature: initialByFeature,
  allFeatures: initialFeatures,
  byUserFeature: initialUxF,
  rawLogs,
  featureLabels,
  globalModelPrefs = {},
}: {
  byUser: UserStat[];
  byFeature: FeatureStat[];
  allFeatures: string[];
  byUserFeature: Record<string, Record<string, number>>;
  rawLogs: RawLog[];
  featureLabels: Record<string, string>;
  globalModelPrefs?: Record<string, string>;
}) {
  const [tab, setTab] = useState<"users" | "features" | "grid" | "activity" | "catalog">("users");
  const [days, setDays] = useState(30);
  const [filterUser, setFilterUser] = useState("");
  const [filterFeature, setFilterFeature] = useState("");

  const { byUser, byFeature, byUserFeature, filteredLogs, allFeatures, featureModels } = useMemo(
    () => reAggregate(rawLogs, days),
    [rawLogs, days]
  );

  const TABS = [
    { id: "users",    label: "By user" },
    { id: "features", label: "By feature" },
    { id: "grid",     label: "User × Feature" },
    { id: "activity", label: "Activity" },
    { id: "catalog",  label: "Features & Models" },
  ] as const;

  return (
    <div>
      {/* Date filter */}
      <div className="flex items-center gap-2 mb-5">
        {DATE_RANGES.map((r) => (
          <button
            key={r.label}
            onClick={() => setDays(r.days)}
            className="text-xs px-3 py-1.5 rounded-lg font-medium transition-colors"
            style={{
              background: days === r.days ? "#f01563" : "#f5f5f5",
              color: days === r.days ? "#fff" : "#555",
            }}
          >
            {r.label}
          </button>
        ))}
        <span className="text-xs ml-2" style={{ color: "#aaa" }}>
          {filteredLogs.length} calls
        </span>
      </div>

      {/* Tabs */}
      <div className="flex gap-1 mb-6 border-b" style={{ borderColor: "#eee" }}>
        {TABS.map((t) => (
          <button
            key={t.id}
            onClick={() => setTab(t.id)}
            className="text-sm px-4 py-2.5 font-medium transition-colors"
            style={{
              color: tab === t.id ? "#f01563" : "#888",
              borderBottom: tab === t.id ? "2px solid #f01563" : "2px solid transparent",
              marginBottom: -1,
            }}
          >
            {t.label}
          </button>
        ))}
      </div>

      {/* ── TAB 1: Par utilisateur ─────────────────────────────────────────── */}
      {tab === "users" && (
        <div className="rounded-xl border overflow-hidden" style={{ borderColor: "#eee" }}>
          <table className="w-full text-sm">
            <thead>
              <tr style={{ background: "#f9f9f9", borderBottom: "1px solid #eee" }}>
                {["User", "Calls", "Tokens in", "Tokens out", "Total cost", "Last activity"].map((h) => (
                  <th key={h} className="text-left px-4 py-3 text-xs font-semibold" style={{ color: "#555" }}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {byUser.map((u, i) => (
                <tr key={u.id} style={{ borderBottom: i < byUser.length - 1 ? "1px solid #f5f5f5" : undefined }}>
                  <td className="px-4 py-3">
                    <div className="flex items-center gap-2.5">
                      <div className="w-7 h-7 rounded-full flex items-center justify-center text-xs font-semibold shrink-0" style={{ background: "#f01563", color: "#fff" }}>
                        {initials(u.name)}
                      </div>
                      <span className="font-medium text-xs" style={{ color: "#111" }}>{u.name}</span>
                    </div>
                  </td>
                  <td className="px-4 py-3 text-xs font-semibold" style={{ color: "#111" }}>{u.calls.toLocaleString("en-GB")}</td>
                  <td className="px-4 py-3 text-xs" style={{ color: "#555" }}>{fmtTokens(u.inputTokens)}</td>
                  <td className="px-4 py-3 text-xs" style={{ color: "#555" }}>{fmtTokens(u.outputTokens)}</td>
                  <td className="px-4 py-3">
                    <span className="text-xs font-semibold px-2 py-0.5 rounded-full" style={{ background: u.costUsd > 0.1 ? "#fee2e2" : "#f0fdf4", color: u.costUsd > 0.1 ? "#991b1b" : "#166534" }}>
                      {fmtCost(u.costUsd)}
                    </span>
                  </td>
                  <td className="px-4 py-3 text-xs" style={{ color: "#888" }}>{sinceLabel(u.lastSeen)}</td>
                </tr>
              ))}
              {byUser.length === 0 && (
                <tr><td colSpan={6} className="px-4 py-8 text-center text-xs" style={{ color: "#aaa" }}>No calls in this period</td></tr>
              )}
            </tbody>
          </table>
        </div>
      )}

      {/* ── TAB 2: Par feature ────────────────────────────────────────────── */}
      {tab === "features" && (
        <div className="rounded-xl border overflow-hidden" style={{ borderColor: "#eee" }}>
          <table className="w-full text-sm">
            <thead>
              <tr style={{ background: "#f9f9f9", borderBottom: "1px solid #eee" }}>
                {["Feature", "Calls", "Tokens in", "Tokens out", "Total cost", "Cost / call"].map((h) => (
                  <th key={h} className="text-left px-4 py-3 text-xs font-semibold" style={{ color: "#555" }}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {byFeature.map((f, i) => (
                <tr key={f.feature} style={{ borderBottom: i < byFeature.length - 1 ? "1px solid #f5f5f5" : undefined }}>
                  <td className="px-4 py-3">
                    <span className="text-xs font-medium px-2 py-1 rounded-lg" style={{ background: "#f5f5f5", color: "#111" }}>
                      {f.label}
                    </span>
                  </td>
                  <td className="px-4 py-3 text-xs font-semibold" style={{ color: "#111" }}>{f.calls.toLocaleString("en-GB")}</td>
                  <td className="px-4 py-3 text-xs" style={{ color: "#555" }}>{fmtTokens(f.inputTokens)}</td>
                  <td className="px-4 py-3 text-xs" style={{ color: "#555" }}>{fmtTokens(f.outputTokens)}</td>
                  <td className="px-4 py-3">
                    <span className="text-xs font-semibold px-2 py-0.5 rounded-full" style={{ background: f.costUsd > 0.05 ? "#fee2e2" : "#f0fdf4", color: f.costUsd > 0.05 ? "#991b1b" : "#166534" }}>
                      {fmtCost(f.costUsd)}
                    </span>
                  </td>
                  <td className="px-4 py-3 text-xs" style={{ color: "#888" }}>{fmtCost(f.costUsd / Math.max(f.calls, 1))}</td>
                </tr>
              ))}
              {byFeature.length === 0 && (
                <tr><td colSpan={6} className="px-4 py-8 text-center text-xs" style={{ color: "#aaa" }}>No calls in this period</td></tr>
              )}
            </tbody>
          </table>
        </div>
      )}

      {/* ── TAB 3: User × Feature (nb appels) ───────────────────────────── */}
      {tab === "grid" && (
        <div className="overflow-x-auto rounded-xl border" style={{ borderColor: "#eee" }}>
          <table className="text-xs" style={{ borderCollapse: "collapse" }}>
            <thead>
              <tr style={{ background: "#f9f9f9" }}>
                <th className="px-4 py-3 text-left font-semibold sticky left-0" style={{ color: "#555", background: "#f9f9f9", minWidth: 140, borderBottom: "1px solid #eee", borderRight: "1px solid #eee" }}>
                  User
                </th>
                {allFeatures.map((f) => (
                  <th key={f} className="px-3 py-3 font-semibold whitespace-nowrap" style={{ color: "#555", borderBottom: "1px solid #eee", borderLeft: "1px solid #f0f0f0" }}>
                    {featureLabels[f] ?? f}
                  </th>
                ))}
                <th className="px-3 py-3 font-semibold" style={{ color: "#555", borderBottom: "1px solid #eee", borderLeft: "1px solid #eee" }}>Total</th>
              </tr>
            </thead>
            <tbody>
              {byUser.map((u, ri) => {
                const uxf = byUserFeature[u.id] ?? {};
                const total = Object.values(uxf).reduce((s, n) => s + n, 0);
                return (
                  <tr key={u.id} style={{ borderBottom: ri < byUser.length - 1 ? "1px solid #f5f5f5" : undefined }}>
                    <td className="px-4 py-2.5 font-medium sticky left-0" style={{ color: "#111", background: "#fff", borderRight: "1px solid #eee" }}>
                      <div className="flex items-center gap-2">
                        <div className="w-6 h-6 rounded-full flex items-center justify-center text-[10px] font-semibold shrink-0" style={{ background: "#f01563", color: "#fff" }}>
                          {initials(u.name)}
                        </div>
                        {u.name}
                      </div>
                    </td>
                    {allFeatures.map((f) => {
                      const n = uxf[f] ?? 0;
                      return (
                        <td key={f} className="px-3 py-2.5 text-center" style={{ borderLeft: "1px solid #f0f0f0", background: n > 0 ? "#fff0f5" : undefined }}>
                          {n > 0 ? <span className="font-semibold" style={{ color: "#f01563" }}>{n}</span> : <span style={{ color: "#ddd" }}>—</span>}
                        </td>
                      );
                    })}
                    <td className="px-3 py-2.5 text-center font-semibold" style={{ color: "#111", borderLeft: "1px solid #eee" }}>{total}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {/* ── TAB 5: Features & Modèles ────────────────────────────────────── */}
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
          {Object.entries(FEATURE_DESCRIPTIONS).map(([key, desc]) => {
            const stat = byFeature.find((f) => f.feature === key);
            const prefKey = FEATURE_TO_PREF[key];
            const configurable = !!prefKey;
            const currentModelFull = prefKey
              ? (globalModelPrefs[prefKey] ?? PREF_DEFAULTS[prefKey] ?? "claude-haiku-4-5-20251001")
              : "claude-haiku-4-5-20251001";
            const currentModel = shortModel(currentModelFull);
            const currentColor = MODEL_COLORS[currentModel] ?? { bg: "#f5f5f5", text: "#888" };
            return (
              <div
                key={key}
                className="flex items-center gap-4 rounded-xl border px-4 py-3"
                style={{ borderColor: "#eee", background: configurable ? "#fff" : "#fafafa" }}
              >
                {/* Status dot */}
                <span style={{
                  width: 8, height: 8, borderRadius: "50%", flexShrink: 0,
                  background: configurable ? "#16a34a" : "#d1d5db",
                }} />

                {/* Label + description */}
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-semibold" style={{ color: configurable ? "#111" : "#888" }}>
                      {featureLabels[key] ?? key}
                    </span>
                    {!stat && (
                      <span className="text-[10px] px-1.5 py-0.5 rounded" style={{ background: "#f5f5f5", color: "#bbb" }}>
                        never called
                      </span>
                    )}
                  </div>
                  <p className="text-[11px] mt-0.5" style={{ color: "#aaa" }}>{desc}</p>
                </div>

                {/* Right side: model badge + call count */}
                <div className="flex items-center gap-3 shrink-0">
                  <span
                    className="text-[10px] font-semibold px-2 py-0.5 rounded-full"
                    style={{
                      background: configurable ? currentColor.bg : "#f3f4f6",
                      color: configurable ? currentColor.text : "#9ca3af",
                    }}
                  >
                    {currentModel}{!configurable && " - fixed"}
                  </span>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* ── TAB 4: Activité ──────────────────────────────────────────────── */}
      {tab === "activity" && (
        <div className="space-y-6">
          {/* Summary per user */}
          <div>
            <h3 className="text-sm font-semibold mb-3" style={{ color: "#111" }}>Summary by user</h3>
            <div className="grid gap-3" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(280px, 1fr))" }}>
              {byUser.map((u) => (
                <div key={u.id} className="rounded-xl border p-4" style={{ borderColor: "#eee", background: "#fff" }}>
                  <div className="flex items-center gap-3 mb-3">
                    <div className="w-9 h-9 rounded-full flex items-center justify-center text-sm font-semibold shrink-0" style={{ background: "#f01563", color: "#fff" }}>
                      {initials(u.name)}
                    </div>
                    <div className="min-w-0">
                      <p className="text-sm font-semibold truncate" style={{ color: "#111" }}>{u.name}</p>
                      <p className="text-xs" style={{ color: "#888" }}>Last activity {sinceLabel(u.lastSeen)}</p>
                    </div>
                  </div>
                  <div className="grid grid-cols-2 gap-2 mb-3">
                    <div className="rounded-lg px-3 py-2" style={{ background: "#f9f9f9" }}>
                      <p className="text-[10px] font-medium mb-0.5" style={{ color: "#888" }}>Calls</p>
                      <p className="text-lg font-bold" style={{ color: "#111" }}>{u.calls}</p>
                    </div>
                    <div className="rounded-lg px-3 py-2" style={{ background: "#f9f9f9" }}>
                      <p className="text-[10px] font-medium mb-0.5" style={{ color: "#888" }}>Cost</p>
                      <p className="text-lg font-bold" style={{ color: "#f01563" }}>{fmtCost(u.costUsd)}</p>
                    </div>
                  </div>
                  <div className="flex flex-wrap gap-1">
                    {u.features.slice(0, 6).map((f) => (
                      <span key={f} className="text-[10px] px-1.5 py-0.5 rounded" style={{ background: "#f0f4ff", color: "#3730a3" }}>
                        {featureLabels[f] ?? f}
                      </span>
                    ))}
                    {u.features.length > 6 && (
                      <span className="text-[10px] px-1.5 py-0.5 rounded" style={{ background: "#f5f5f5", color: "#888" }}>
                        +{u.features.length - 6}
                      </span>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* Detailed log */}
          <div>
            <div className="flex items-center justify-between mb-3">
              <h3 className="text-sm font-semibold" style={{ color: "#111" }}>Detailed log</h3>
              <div className="flex gap-2">
                <select
                  value={filterUser}
                  onChange={(e) => setFilterUser(e.target.value)}
                  className="text-xs px-2 py-1.5 rounded-lg border outline-none"
                  style={{ borderColor: "#e5e5e5", color: "#555" }}
                >
                  <option value="">All users</option>
                  {byUser.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
                </select>
                <select
                  value={filterFeature}
                  onChange={(e) => setFilterFeature(e.target.value)}
                  className="text-xs px-2 py-1.5 rounded-lg border outline-none"
                  style={{ borderColor: "#e5e5e5", color: "#555" }}
                >
                  <option value="">All features</option>
                  {allFeatures.map((f) => <option key={f} value={f}>{featureLabels[f] ?? f}</option>)}
                </select>
              </div>
            </div>
            <div className="rounded-xl border overflow-hidden" style={{ borderColor: "#eee" }}>
              <table className="w-full text-xs">
                <thead>
                  <tr style={{ background: "#f9f9f9", borderBottom: "1px solid #eee" }}>
                    {["Date", "User", "Feature", "Tokens in", "Tokens out", "Cost", "Model"].map((h) => (
                      <th key={h} className="text-left px-3 py-2.5 font-semibold" style={{ color: "#555" }}>{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {filteredLogs
                    .filter((l) => (!filterUser || l.user_id === filterUser) && (!filterFeature || l.feature === filterFeature))
                    .slice(0, 200)
                    .map((l, i) => (
                      <tr key={l.id ?? i} style={{ borderBottom: "1px solid #f5f5f5" }}>
                        <td className="px-3 py-2" style={{ color: "#888", whiteSpace: "nowrap" }}>{fmtDateShort(l.created_at)}</td>
                        <td className="px-3 py-2 font-medium" style={{ color: "#111" }}>{l.userName}</td>
                        <td className="px-3 py-2">
                          <span className="px-1.5 py-0.5 rounded text-[10px]" style={{ background: "#f0f4ff", color: "#3730a3" }}>
                            {l.featureLabel}
                          </span>
                        </td>
                        <td className="px-3 py-2" style={{ color: "#555" }}>{fmtTokens(l.input_tokens)}</td>
                        <td className="px-3 py-2" style={{ color: "#555" }}>{fmtTokens(l.output_tokens)}</td>
                        <td className="px-3 py-2 font-medium" style={{ color: "#f01563" }}>{fmtCost(l.costUsd)}</td>
                        <td className="px-3 py-2" style={{ color: "#aaa" }}>{l.model.replace("claude-", "").replace("-20251001", "")}</td>
                      </tr>
                    ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

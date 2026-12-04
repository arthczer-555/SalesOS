import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getAuthenticatedUser } from "@/lib/auth";
import { isAdmin } from "@/lib/admin";
import { db } from "@/lib/db";
import { describeFeature } from "@/lib/usage/catalog";
import { estimateCostUsd, normalizeModel, PRICING_NOTE } from "@/lib/usage/pricing";
import {
  isMonthKey,
  loadUsageReport,
  loadUserNames,
  monthKey,
  monthLabel,
  monthRange,
  previousMonthKey,
  SYSTEM_USER_KEY,
  SYSTEM_USER_LABEL,
} from "@/lib/usage/report";
import { UsageTabs, type RecentLog } from "./_components/usage-tabs";
import { MonthlyReportButton } from "./_components/monthly-report-button";

export const metadata: Metadata = { title: "Logs & Usage" };

export const dynamic = "force-dynamic";

// Périodes : agrégées côté serveur sur TOUTES les lignes (lecture paginée de
// lib/usage/report.ts). L'ancienne page chargeait les 1000 derniers appels et
// filtrait côté client : ~10 jours d'historique, des features absentes.
const FIXED_RANGES = [
  { key: "today", label: "Today" },
  { key: "7d", label: "7d" },
  { key: "30d", label: "30d" },
  { key: "90d", label: "3 months" },
  { key: "all", label: "All" },
] as const;

function resolveRange(range: string | undefined): { key: string; from: Date; to: Date; label: string } {
  const now = new Date();
  if (isMonthKey(range)) {
    const r = monthRange(range);
    return { key: range, from: r.from, to: r.to < now ? r.to : now, label: monthLabel(range) };
  }
  switch (range) {
    case "today": {
      const d = new Date(now);
      d.setUTCHours(0, 0, 0, 0);
      return { key: "today", from: d, to: now, label: "Today (UTC)" };
    }
    case "7d":
      return { key: "7d", from: new Date(now.getTime() - 7 * 86_400_000), to: now, label: "Last 7 days" };
    case "90d":
      return { key: "90d", from: new Date(now.getTime() - 90 * 86_400_000), to: now, label: "Last 3 months" };
    case "all":
      return { key: "all", from: new Date(Date.UTC(2020, 0, 1)), to: now, label: "All time" };
    default:
      return { key: "30d", from: new Date(now.getTime() - 30 * 86_400_000), to: now, label: "Last 30 days" };
  }
}

export default async function AdminLogsPage({ searchParams }: { searchParams: Promise<{ range?: string }> }) {
  const user = await getAuthenticatedUser();
  if (!user || !isAdmin(user)) redirect("/");

  const { range: rangeParam } = await searchParams;
  const range = resolveRange(rangeParam);
  const thisMonth = monthKey(new Date());
  const monthRanges = [
    { key: thisMonth, label: "This month" },
    { key: previousMonthKey(thisMonth), label: monthLabel(previousMonthKey(thisMonth)).split(" ")[0] },
  ];

  const [loaded, names, { data: globalModelEntry }] = await Promise.all([
    loadUsageReport({ from: range.from, to: range.to }),
    loadUserNames(),
    db.from("guide_defaults").select("content").eq("key", "model_preferences").single(),
  ]);

  let globalModelPrefs: Record<string, string> = {};
  try { if (globalModelEntry?.content) globalModelPrefs = JSON.parse(globalModelEntry.content); } catch { /* ignore */ }

  const recentLogs: RecentLog[] = loaded.ok
    ? loaded.rows.slice(-300).reverse().map((l) => {
        const info = describeFeature(l.feature);
        return {
          id: l.id,
          userId: l.user_id ?? SYSTEM_USER_KEY,
          userName: l.user_id ? names.get(l.user_id) ?? l.user_id : SYSTEM_USER_LABEL,
          featureKey: info.key,
          featureLabel: info.label,
          group: info.group,
          model: normalizeModel(l.model),
          inputTokens: l.input_tokens + l.cache_read_tokens + l.cache_write_tokens,
          cacheReadTokens: l.cache_read_tokens,
          outputTokens: l.output_tokens,
          costUsd: estimateCostUsd(l),
          createdAt: l.created_at,
        };
      })
    : [];

  return (
    <div className="p-8 max-w-6xl mx-auto">
      <div className="flex items-start justify-between gap-4 mb-8">
        <div className="flex items-center gap-4">
          <a href="/admin" className="text-sm" style={{ color: "#aaa" }}>← Admin</a>
          <div>
            <h1 className="text-xl font-semibold" style={{ color: "#111" }}>Logs & Usage</h1>
            <p className="text-sm mt-0.5" style={{ color: "#888" }}>
              {range.label}: {loaded.ok ? `${loaded.report.totals.calls.toLocaleString("en-GB")} Claude calls` : "usage logs unreadable"}
            </p>
          </div>
        </div>
        <MonthlyReportButton />
      </div>

      {loaded.ok ? (
        <UsageTabs
          report={loaded.report}
          recentLogs={recentLogs}
          globalModelPrefs={globalModelPrefs}
          ranges={[...FIXED_RANGES, ...monthRanges]}
          activeRange={range.key}
          pricingNote={PRICING_NOTE}
        />
      ) : (
        <div className="rounded-xl border px-4 py-6 text-sm" style={{ borderColor: "#fecaca", background: "#fef2f2", color: "#991b1b" }}>
          Could not read usage_logs: {loaded.error}. No figure is shown rather than a wrong one.
        </div>
      )}
    </div>
  );
}

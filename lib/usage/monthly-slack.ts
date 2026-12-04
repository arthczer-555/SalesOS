/**
 * Bilan mensuel de la consommation Claude, en DM Slack à Arthur, le 1er de
 * chaque mois pour le mois précédent (cron netlify/functions/
 * usage-report-scheduled.mts -> POST /api/usage/monthly-report).
 *
 * Contenu : total du mois et écart avec le mois d'avant, coût par feature
 * produit avec le détail de chaque appel (une feature fait souvent plusieurs
 * appels) et qui l'a déclenché, puis coût par personne. Mêmes chiffres que
 * /admin/logs (lib/usage/report.ts). Texte en anglais (produit), une info par
 * ligne.
 *
 * Une source en échec (usage_logs illisible) envoie un message d'erreur
 * explicite plutôt qu'un bilan à 0 $.
 */

import { dmRecipient, findArthurFallbackRecipient } from "@/lib/slack/lookup";
import { PRICING_NOTE } from "./pricing";
import {
  loadUsageReport,
  monthKey,
  monthLabel,
  monthRange,
  previousMonthKey,
  type FeatureUser,
  type UsageReport,
} from "./report";

const MIN_LINE_USD = 0.01;
const WHO_PER_GROUP = 3;
const TOP_FEATURES_PER_USER = 3;

export function fmtUsd(v: number): string {
  if (v > 0 && v < MIN_LINE_USD) return "<$0.01";
  return `$${v.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function fmtInt(n: number): string {
  return n.toLocaleString("en-US");
}

function calls(n: number): string {
  return `${fmtInt(n)} call${n === 1 ? "" : "s"}`;
}

function fmtTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${Math.round(n / 1_000)}k`;
  return String(n);
}

function pct(part: number, total: number): string {
  if (total <= 0) return "0%";
  const v = (part / total) * 100;
  return v > 0 && v < 1 ? "<1%" : `${Math.round(v)}%`;
}

function delta(cur: number, prev: number): string | null {
  if (prev < 1) return null;
  const d = Math.round(((cur - prev) / prev) * 100);
  return `${d >= 0 ? "+" : ""}${d}%`;
}

function who(users: FeatureUser[]): string {
  const shown = users.filter((u) => u.costUsd >= MIN_LINE_USD).slice(0, WHO_PER_GROUP);
  if (shown.length === 0) return "";
  const rest = users.length - shown.length;
  return `_Who: ${shown.map((u) => `${u.name} ${fmtUsd(u.costUsd)}`).join(", ")}${rest > 0 ? `, +${rest} more` : ""}_`;
}

function appUrl(): string | null {
  const url = process.env.NEXT_PUBLIC_APP_URL || process.env.URL || process.env.SITE_URL;
  return url ? url.replace(/\/$/, "") : null;
}

export function renderMonthlyUsageMessage(month: string, report: UsageReport, previous: UsageReport | null): string {
  const label = monthLabel(month);
  const prevLabel = monthLabel(previousMonthKey(month)).split(" ")[0];
  const t = report.totals;
  const lines: string[] = [`:bar_chart: *Claude API usage, ${label}*`];

  if (t.calls === 0) {
    lines.push("No Claude call was logged this month.");
    return lines.join("\n");
  }

  lines.push(`*Total:* ${fmtUsd(t.costUsd)}`);
  if (previous) {
    const d = delta(t.costUsd, previous.totals.costUsd);
    lines.push(`*vs ${prevLabel}:* ${d ?? "n/a"} (${fmtUsd(previous.totals.costUsd)})`);
  }
  lines.push(`*Calls:* ${fmtInt(t.calls)}`);
  lines.push(
    `*Tokens:* ${fmtTokens(t.inputTokens + t.cacheReadTokens + t.cacheWriteTokens)} in${
      t.cacheReadTokens > 0 ? ` (${fmtTokens(t.cacheReadTokens)} from cache)` : ""
    }, ${fmtTokens(t.outputTokens)} out`,
  );

  const prevGroups = new Map((previous?.groups ?? []).map((g) => [g.group, g.costUsd]));
  lines.push("", "*Cost by feature*");
  for (const g of report.groups) {
    const d = delta(g.costUsd, prevGroups.get(g.group) ?? 0);
    lines.push(
      "",
      `*${g.group}: ${fmtUsd(g.costUsd)}* (${pct(g.costUsd, t.costUsd)}, ${calls(g.calls)}${d ? `, ${d} vs ${prevLabel}` : ""})`,
    );
    const shown = g.features.filter((f) => f.costUsd >= MIN_LINE_USD);
    for (const f of shown) {
      lines.push(`• ${f.label}: ${fmtUsd(f.costUsd)}, ${calls(f.calls)}`);
    }
    const hidden = g.features.filter((f) => f.costUsd < MIN_LINE_USD);
    if (hidden.length > 0) {
      const cost = hidden.reduce((s, f) => s + f.costUsd, 0);
      const n = hidden.reduce((s, f) => s + f.calls, 0);
      lines.push(`• ${hidden.length} other call type${hidden.length > 1 ? "s" : ""} under $0.01: ${fmtUsd(cost)}, ${calls(n)}`);
    }
    const w = who(g.users);
    if (w) lines.push(w);
  }

  lines.push("", "*Cost by person*");
  for (const u of report.users) {
    const top = u.features
      .filter((f) => f.costUsd >= MIN_LINE_USD)
      .slice(0, TOP_FEATURES_PER_USER)
      .map((f) => `${f.label} ${fmtUsd(f.costUsd)}`)
      .join(", ");
    lines.push(`• *${u.name}:* ${fmtUsd(u.costUsd)}, ${calls(u.calls)}${top ? `. Top: ${top}` : ""}`);
  }

  if (report.unpricedModels.length > 0) {
    lines.push("", `:warning: Model with no price in lib/usage/pricing.ts, counted at Sonnet 4.6 rates: ${report.unpricedModels.join(", ")}`);
  }

  const url = appUrl();
  lines.push("", `_${PRICING_NOTE} UTC month.${url ? ` Full detail: <${url}/admin/logs?range=${month}|Admin, Logs & Usage>` : ""}_`);
  return lines.join("\n");
}

export type MonthlyReportResult =
  | { ok: true; month: string; text: string; sent: boolean; costUsd: number }
  | { ok: false; month: string; error: string; sent: boolean };

/**
 * Construit (et envoie sauf `dryRun`) le bilan de `month` (défaut : mois
 * précédent, en UTC). Si usage_logs est illisible, Arthur reçoit un message
 * d'erreur au lieu d'un bilan faux.
 */
export async function sendMonthlyUsageReport(opts: { month?: string; dryRun?: boolean } = {}): Promise<MonthlyReportResult> {
  const now = new Date();
  const month = opts.month ?? previousMonthKey(monthKey(now));
  const prevMonth = previousMonthKey(month);

  const [cur, prev] = await Promise.all([loadUsageReport(monthRange(month)), loadUsageReport(monthRange(prevMonth))]);

  let text: string;
  let result: MonthlyReportResult;
  if (!cur.ok) {
    text = `:warning: *Claude API usage, ${monthLabel(month)}*\nThe monthly report could not be built: usage_logs is unreadable (${cur.error}). No figure is sent rather than a wrong one.`;
    result = { ok: false, month, error: cur.error, sent: false };
  } else {
    text = renderMonthlyUsageMessage(month, cur.report, prev.ok ? prev.report : null);
    result = { ok: true, month, text, sent: false, costUsd: cur.report.totals.costUsd };
  }

  if (opts.dryRun) return result.ok ? result : { ...result, error: `${result.error}\n\n${text}` };

  if (!process.env.SLACK_BOT_TOKEN) {
    return { ok: false, month, error: "SLACK_BOT_TOKEN missing", sent: false };
  }
  const arthur = await findArthurFallbackRecipient();
  if (!arthur) return { ok: false, month, error: "Arthur not found on Slack", sent: false };
  try {
    await dmRecipient(arthur.memberId, text);
  } catch (e) {
    return { ok: false, month, error: `Slack DM failed: ${e instanceof Error ? e.message : String(e)}`, sent: false };
  }
  return { ...result, sent: true };
}

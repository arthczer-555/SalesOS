// Couverture meetings Claap <-> cartes HubSpot (04/12/2026, demande d'Arthur :
// "je veux être sûr que tous les deals ont bien leur meeting Claap associé, et
// que les analyses soient pertinentes"). Une seule lecture, servie au récap
// Slack du lundi (DM à Arthur, meeting-coverage-background) et à l'outil
// get_meeting_coverage (CoachelloAI, agents, MCP). Lecture seule : rien n'est
// rattaché ni écrit ici.
//
// Quatre listes :
//  1. meetings sans carte (30 jours), avec la décision de la vérification
//     "sans carte" (lib/sales-coach/no-deal.ts) ;
//  2. meetings rattachés à une carte perdue AVANT le meeting (30 jours), avec
//     la carte ouverte de la même société s'il y en a une (doublon probable) ;
//  3. R1 passés (7 jours) sans meeting Claap rattaché à la carte depuis ;
//  4. analyses à relancer (7 jours) : en erreur, bloquées, incomplètes, ou
//     meeting de vente sans transcription.

import { db } from "@/lib/db";
import { hubspotBatchAssociations, hubspotFetch } from "@/lib/hubspot";
import { readDealsLite, isOpenSalesMotion } from "@/lib/hubspot/cards";
import { PIPELINE_IDS, STAGES, stageRole } from "@/lib/hubspot/pipeline-model";
import { hubspotDealUrl } from "@/lib/hubspot/urls";
import { stripEmDashes } from "@/lib/no-em-dash";
import { dmRecipient, findArthurFallbackRecipient } from "@/lib/slack/lookup";
import { canEditAnalysis } from "./access";
import { isTestRecording } from "./deal-match";
import { NO_DEAL_VERDICT_LABELS, type NoDealCheck } from "./no-deal-labels";

export const COVERAGE_CARD_WINDOW_DAYS = 30;
export const COVERAGE_RECENT_WINDOW_DAYS = 7;
const DAY = 86_400_000;

export interface CoverageViewer {
  id: string;
  email: string;
  is_admin: boolean;
  hubspotOwnerId: string | null;
}

export interface NoCardMeeting {
  analysis_id: string;
  title: string | null;
  date: string | null;
  recorder: string | null;
  externals: string[];
  company: string | null;
  /** Décision de la vérification "sans carte", ou pourquoi il n'y en a pas. */
  check: "prospect_sales" | "client" | "partner" | "recruitment" | "other" | "not_certain" | "pending" | "not_judged";
  check_label: string;
  reps_messaged: string[];
  app_url: string | null;
}

export interface ClosedCardMeeting {
  analysis_id: string;
  title: string | null;
  date: string | null;
  recorder: string | null;
  deal_id: string;
  deal_name: string;
  stage: string;
  closed_on: string | null;
  open_card: { id: string; name: string; url: string | null } | null;
  app_url: string | null;
}

export interface R1WithoutRecording {
  deal_id: string;
  deal_name: string;
  owner: string | null;
  r1_date: string;
  stage: string;
  deal_url: string | null;
}

export interface AnalysisProblem {
  analysis_id: string;
  title: string | null;
  date: string | null;
  recorder: string | null;
  deal_name: string | null;
  problem: "error" | "stuck" | "incomplete" | "no_transcript";
  detail: string;
  app_url: string | null;
}

export interface CoverageReport {
  generated_at: string;
  windows: { cards_days: number; recent_days: number };
  no_card: NoCardMeeting[];
  closed_card: ClosedCardMeeting[];
  r1_without_recording: R1WithoutRecording[];
  analysis_problems: AnalysisProblem[];
  /** Source illisible : la liste correspondante est vide par erreur, pas par absence. */
  errors: string[];
}

const appUrl = () => process.env.NEXT_PUBLIC_APP_URL || process.env.URL || "";
const analysisUrl = (id: string) => (appUrl() ? `${appUrl()}/sales-coach?id=${id}` : null);
const stageLabel = (id: string | null | undefined) => STAGES.find((s) => s.id === id)?.label ?? id ?? "?";
const firstName = (email: string | null | undefined) => {
  const local = (email ?? "").split("@")[0] ?? "";
  return local ? local.charAt(0).toUpperCase() + local.slice(1) : null;
};

type Row = {
  id: string;
  claap_recording_id: string | null;
  user_id: string | null;
  recorder_email: string | null;
  internal_emails: string[] | null;
  hubspot_deal_id: string | null;
  meeting_title: string | null;
  meeting_started_at: string | null;
  status: string;
  error_message: string | null;
  updated_at: string | null;
  audience: string | null;
  participants: { name?: string | null; email?: string | null }[] | null;
  company_snapshot: { name?: string | null } | null;
  deal_snapshot: { name?: string | null; company?: { id?: string | null } | null } | null;
  no_deal_check: NoDealCheck | null;
  weaknesses: unknown;
  key_moments: unknown;
};

const ROW_COLUMNS =
  "id, claap_recording_id, user_id, recorder_email, internal_emails, hubspot_deal_id, meeting_title, meeting_started_at, status, error_message, updated_at, audience, participants, company_snapshot, deal_snapshot, no_deal_check, weaknesses:analysis->weaknesses, key_moments:analysis->key_moments";

function noCardCheck(c: NoDealCheck | null): Pick<NoCardMeeting, "check" | "check_label" | "reps_messaged"> {
  if (!c) return { check: "not_judged", check_label: "Not judged (meeting before 30 Nov 2026 or check not scheduled)", reps_messaged: [] };
  if (c.status === "pending" || c.status === "processing") return { check: "pending", check_label: "Check in progress (30 min after the meeting)", reps_messaged: [] };
  if (c.verdict === "prospect_sales" && c.certain && c.reason === "judged_later") {
    return { check: "prospect_sales", check_label: "Prospect sales meeting (checked after the fact, the reps were told at the time by the old alert)", reps_messaged: [] };
  }
  if (c.verdict === "prospect_sales" && c.certain) {
    const reps = c.recipients ?? [];
    return { check: "prospect_sales", check_label: reps.length ? `Prospect sales meeting, reps asked to create the card` : "Prospect sales meeting, no rep could be reached", reps_messaged: reps };
  }
  if (c.verdict === "prospect_sales") return { check: "not_certain", check_label: "Probably a sales meeting (AI not certain), nobody was messaged", reps_messaged: [] };
  if (c.verdict) return { check: c.verdict, check_label: NO_DEAL_VERDICT_LABELS[c.verdict], reps_messaged: [] };
  return { check: "not_judged", check_label: c.reason === "no_transcript" ? "No usable transcript" : "Not judged", reps_messaged: [] };
}

const CHECK_ORDER: Record<NoCardMeeting["check"], number> = { prospect_sales: 0, not_certain: 1, not_judged: 2, pending: 3, client: 4, partner: 5, recruitment: 6, other: 7 };

type DealProps = { dealname?: string; dealstage?: string; pipeline?: string; closedate?: string; hs_is_closed?: string; hs_is_closed_won?: string };

async function readDeals(ids: string[]): Promise<Map<string, DealProps>> {
  const out = new Map<string, DealProps>();
  const unique = [...new Set(ids)];
  for (let i = 0; i < unique.length; i += 100) {
    const res = await hubspotFetch<{ results?: { id: string; properties: DealProps }[] }>("/crm/v3/objects/deals/batch/read", "POST", {
      inputs: unique.slice(i, i + 100).map((id) => ({ id })),
      properties: ["dealname", "dealstage", "pipeline", "closedate", "hs_is_closed", "hs_is_closed_won"],
    });
    for (const d of res.results ?? []) out.set(String(d.id), d.properties);
  }
  return out;
}

/** Une carte ouverte (Prospection ou Sales) de la même société, s'il y en a une. */
async function openCardOfCompany(companyId: string | null | undefined, exclude: string): Promise<ClosedCardMeeting["open_card"]> {
  if (!companyId) return null;
  const assoc = await hubspotBatchAssociations("companies", "deals", [companyId]);
  const ids = (assoc.get(companyId) ?? []).filter((id) => id !== exclude);
  if (!ids.length) return null;
  const open = (await readDealsLite(ids)).filter(isOpenSalesMotion);
  const card = open[0];
  return card ? { id: card.id, name: card.dealname, url: hubspotDealUrl(card.id) } : null;
}

/** Lit la couverture. Ne lève jamais : une source illisible est signalée dans `errors`. */
export async function buildCoverageReport(viewerUser?: CoverageViewer | null): Promise<CoverageReport> {
  const now = Date.now();
  const errors: string[] = [];
  const report: CoverageReport = {
    generated_at: new Date(now).toISOString(),
    windows: { cards_days: COVERAGE_CARD_WINDOW_DAYS, recent_days: COVERAGE_RECENT_WINDOW_DAYS },
    no_card: [],
    closed_card: [],
    r1_without_recording: [],
    analysis_problems: [],
    errors,
  };
  const visible = (r: Row) => !viewerUser || canEditAnalysis(viewerUser, r);

  const { data, error } = await db
    .from("sales_coach_analyses")
    .select(ROW_COLUMNS)
    .gte("meeting_started_at", new Date(now - COVERAGE_CARD_WINDOW_DAYS * DAY).toISOString())
    .order("meeting_started_at", { ascending: false })
    .limit(2000);
  if (error) {
    errors.push(`Sales Coach meetings unreadable: ${error.message}`);
    return report;
  }
  const rows = ((data ?? []) as unknown as Row[]).filter((r) => !isTestRecording(r.claap_recording_id)).filter(visible);

  // 1. Meetings sans carte.
  report.no_card = rows
    .filter((r) => r.status === "awaiting_manual_deal" && !r.hubspot_deal_id)
    .map((r) => ({
      analysis_id: r.id,
      title: r.meeting_title,
      date: r.meeting_started_at,
      recorder: r.recorder_email,
      externals: (r.participants ?? []).map((p) => p.email ?? p.name ?? "").filter(Boolean).slice(0, 4),
      company: r.no_deal_check?.company ?? r.company_snapshot?.name ?? null,
      ...noCardCheck(r.no_deal_check),
      app_url: analysisUrl(r.id),
    }))
    .sort((a, b) => CHECK_ORDER[a.check] - CHECK_ORDER[b.check] || (b.date ?? "").localeCompare(a.date ?? ""));

  // 2. Meetings sur une carte perdue avant le meeting (état HubSpot actuel).
  const linked = rows.filter((r) => r.hubspot_deal_id && r.status === "done");
  try {
    const deals = await readDeals(linked.map((r) => r.hubspot_deal_id as string));
    for (const r of linked) {
      const d = deals.get(r.hubspot_deal_id as string);
      if (!d) continue;
      const role = stageRole(d.dealstage);
      const lost = role ? role === "lost" : d.hs_is_closed === "true" && d.hs_is_closed_won !== "true";
      if (!lost || !r.meeting_started_at) continue;
      // Une journée de marge : une carte perdue le jour du meeting n'est pas un oubli.
      // Sans date de clôture (vieille carte, ex. CMA CGM 2023) : signalée.
      if (d.closedate && Date.parse(d.closedate) >= Date.parse(r.meeting_started_at) - DAY) continue;
      report.closed_card.push({
        analysis_id: r.id,
        title: r.meeting_title,
        date: r.meeting_started_at,
        recorder: r.recorder_email,
        deal_id: r.hubspot_deal_id as string,
        deal_name: d.dealname ?? r.deal_snapshot?.name ?? "?",
        stage: stageLabel(d.dealstage),
        closed_on: d.closedate || null,
        open_card: await openCardOfCompany(r.deal_snapshot?.company?.id, r.hubspot_deal_id as string).catch(() => null),
        app_url: analysisUrl(r.id),
      });
    }
  } catch (e) {
    errors.push(`HubSpot deals unreadable (meetings on a closed card): ${e instanceof Error ? e.message : String(e)}`);
  }

  // 3. R1 passés sans meeting Claap rattaché à la carte depuis.
  try {
    const res = await hubspotFetch<{ results?: { id: string; properties: { dealname?: string; dealstage?: string; r1_date?: string; hubspot_owner_id?: string } }[] }>(
      "/crm/v3/objects/deals/search",
      "POST",
      {
        filterGroups: [
          {
            filters: [
              { propertyName: "pipeline", operator: "EQ", value: PIPELINE_IDS.prospection },
              { propertyName: "r1_date", operator: "BETWEEN", value: new Date(now - COVERAGE_RECENT_WINDOW_DAYS * DAY).toISOString(), highValue: new Date(now - 2 * 3600_000).toISOString() },
            ],
          },
        ],
        properties: ["dealname", "dealstage", "r1_date", "hubspot_owner_id"],
        limit: 100,
      },
    );
    const cards = (res.results ?? []).filter((c) => !/^test\b/i.test(c.properties.dealname ?? ""));
    if (cards.length) {
      const { data: recs, error: recErr } = await db
        .from("sales_coach_analyses")
        .select("hubspot_deal_id, meeting_started_at")
        .in("hubspot_deal_id", cards.map((c) => c.id));
      if (recErr) throw new Error(recErr.message);
      const owners = await hubspotFetch<{ results?: { id: string; firstName?: string; lastName?: string; email?: string }[] }>("/crm/v3/owners?limit=200").catch(() => ({ results: [] }));
      const ownerName = new Map((owners.results ?? []).map((o) => [String(o.id), [o.firstName, o.lastName].filter(Boolean).join(" ") || o.email || null]));
      for (const c of cards) {
        const r1 = c.properties.r1_date ?? "";
        const since = Date.parse(r1) - 36 * 3600_000;
        const recorded = ((recs ?? []) as { hubspot_deal_id: string; meeting_started_at: string | null }[]).some(
          (m) => m.hubspot_deal_id === c.id && !!m.meeting_started_at && Date.parse(m.meeting_started_at) >= since,
        );
        if (recorded) continue;
        if (viewerUser && !viewerUser.is_admin && c.properties.hubspot_owner_id !== viewerUser.hubspotOwnerId) continue;
        report.r1_without_recording.push({
          deal_id: c.id,
          deal_name: c.properties.dealname ?? "?",
          owner: ownerName.get(c.properties.hubspot_owner_id ?? "") ?? null,
          r1_date: r1,
          stage: stageLabel(c.properties.dealstage),
          deal_url: hubspotDealUrl(c.id),
        });
      }
      report.r1_without_recording.sort((a, b) => a.r1_date.localeCompare(b.r1_date));
    }
  } catch (e) {
    errors.push(`HubSpot R1 dates unreadable: ${e instanceof Error ? e.message : String(e)}`);
  }

  // 4. Analyses à relancer (7 jours).
  const recent = rows.filter((r) => r.meeting_started_at && Date.parse(r.meeting_started_at) >= now - COVERAGE_RECENT_WINDOW_DAYS * DAY);
  const filled = (v: unknown) => Array.isArray(v) && v.length > 0;
  for (const r of recent) {
    const base = { analysis_id: r.id, title: r.meeting_title, date: r.meeting_started_at, recorder: r.recorder_email, deal_name: r.deal_snapshot?.name ?? null, app_url: analysisUrl(r.id) };
    const age = r.updated_at ? now - Date.parse(r.updated_at) : 0;
    if (r.status === "error") report.analysis_problems.push({ ...base, problem: "error", detail: (r.error_message ?? "error").slice(0, 200) });
    else if ((r.status === "pending" || r.status === "analyzing") && age > 3600_000) report.analysis_problems.push({ ...base, problem: "stuck", detail: `${r.status} for ${Math.round(age / 3600_000)} h` });
    else if (r.status === "done" && (!filled(r.weaknesses) || !filled(r.key_moments))) report.analysis_problems.push({ ...base, problem: "incomplete", detail: !filled(r.weaknesses) ? "no weaknesses" : "no key moments" });
    else if (r.status === "skipped" && r.hubspot_deal_id && /no_transcript/.test(r.error_message ?? "")) report.analysis_problems.push({ ...base, problem: "no_transcript", detail: "Claap gave no transcript for this sales meeting" });
  }
  return report;
}

// ── Slack (DM du lundi à Arthur) ────────────────────────────────────────────

const day = (iso: string | null | undefined) =>
  iso && !Number.isNaN(Date.parse(iso)) ? new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Paris", weekday: "short", day: "numeric", month: "short" }).format(new Date(iso)) : "?";
const dayTime = (iso: string) =>
  Number.isNaN(Date.parse(iso)) ? iso : new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Paris", weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(iso));
const link = (url: string | null | undefined, text: string) => (url ? `<${url}|${text.replace(/[<>|]/g, "")}>` : text);
const MAX_ITEMS = 8;

function section(title: string, items: string[][], extra?: string): string[] {
  const out = [`*${title}*: ${items.length || "none :white_check_mark:"}`];
  for (const lines of items.slice(0, MAX_ITEMS)) out.push(...lines.map((l, i) => (i === 0 ? `• ${l}` : `      ${l}`)));
  if (items.length > MAX_ITEMS) out.push(`      + ${items.length - MAX_ITEMS} more in CoachelloHQ`);
  if (extra) out.push(extra);
  return out;
}

/** Message Slack du récap (anglais : texte produit). */
export function formatCoverageSlack(report: CoverageReport): string {
  const actionable = report.no_card.filter((m) => ["prospect_sales", "not_certain", "not_judged", "pending"].includes(m.check));
  const silentCount = report.no_card.length - actionable.length;
  const lines: string[] = [`:mag: *Weekly meeting coverage* (Claap meetings vs HubSpot cards)`, ""];

  lines.push(
    ...section(
      `Meetings with no HubSpot card (last ${report.windows.cards_days} days)`,
      actionable.map((m) => [
        `*${link(m.app_url, m.title ?? "Untitled")}*`,
        `*Date:* ${day(m.date)}`,
        `*Recorded by:* ${firstName(m.recorder) ?? "?"}`,
        `*Status:* ${m.check_label}${m.reps_messaged.length ? ` (${m.reps_messaged.map(firstName).join(", ")})` : ""}`,
      ]),
      silentCount ? `      ${silentCount} partner, client, supplier or internal meeting${silentCount > 1 ? "s" : ""} without a card (no card needed)` : undefined,
    ),
    "",
    ...section(
      "Meetings on a card already lost before the meeting",
      report.closed_card.map((m) => [
        `*${link(m.app_url, m.title ?? "Untitled")}*`,
        `*Date:* ${day(m.date)}`,
        `*Card:* ${link(hubspotDealUrl(m.deal_id), m.deal_name)} (${m.stage}${m.closed_on ? ` on ${day(m.closed_on)}` : ", no close date"})`,
        m.open_card ? `*Open card of the same company:* ${link(m.open_card.url, m.open_card.name)} (move the meeting there)` : `*Action:* create the new card, then link the meeting`,
      ]),
    ),
    "",
    ...section(
      `R1 passed with no Claap meeting on the card (last ${report.windows.recent_days} days)`,
      report.r1_without_recording.map((c) => [
        `*${link(c.deal_url, c.deal_name)}*`,
        `*R1:* ${dayTime(c.r1_date)}`,
        `*Owner:* ${c.owner ?? "?"}`,
        `*Stage:* ${c.stage}`,
      ]),
    ),
    "",
    ...section(
      `Analyses to re-run (last ${report.windows.recent_days} days)`,
      report.analysis_problems.map((p) => [
        `*${link(p.app_url, p.title ?? "Untitled")}*`,
        `*Date:* ${day(p.date)}`,
        `*Problem:* ${p.problem === "error" ? `error, ${p.detail}` : p.problem === "stuck" ? `stuck, ${p.detail}` : p.problem === "incomplete" ? `incomplete analysis, ${p.detail}` : p.detail}`,
      ]),
    ),
  );
  if (report.errors.length) lines.push("", `:warning: *Some sources could not be read, the lists above may be incomplete:*`, ...report.errors.map((e) => `• ${e}`));
  return stripEmDashes(lines.join("\n"));
}

/** Récap du lundi en DM à Arthur (meeting-coverage-background). dryRun : texte seul, rien n'est envoyé. */
export async function sendCoverageReport(opts: { dryRun?: boolean } = {}): Promise<{ ok: boolean; text: string; error?: string }> {
  const report = await buildCoverageReport(null);
  const text = formatCoverageSlack(report);
  if (opts.dryRun) return { ok: true, text };
  const arthur = await findArthurFallbackRecipient().catch(() => null);
  if (!arthur) return { ok: false, text, error: "Arthur's Slack account not found" };
  try {
    await dmRecipient(arthur.memberId, text);
    return { ok: true, text };
  } catch (e) {
    return { ok: false, text, error: e instanceof Error ? e.message : String(e) };
  }
}

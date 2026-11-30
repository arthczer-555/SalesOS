// Tous les meetings Claap analysés sur un compte (société HubSpot) : ceux de
// toutes ses cartes, plus ceux rattachés à la société sans carte. Pour chacun :
// type de meeting, note de coaching /10, ce que le meeting a changé au score du
// deal (avant -> après, bande) et comment il a été rattaché.
// Partagé par la fiche deal (vue "Meetings on this account", route
// /api/deals/account-meetings) et l'outil CoachelloAI get_account_meetings :
// mêmes chiffres partout.
//
// Source du changement de score :
//  - sales_coach_analyses.deal_score_change, écrit à chaque analyse depuis le
//    30/11 (lib/sales-coach/run-analysis.ts) ;
//  - avant : deal_score_history (lignes avec analysis_id, depuis le 25/11,
//    seulement quand le score a été écrit par le parcours de la carte), qui ne
//    donne que le score après ;
//  - sinon : inconnu (affiché "-", jamais 0).

import { db } from "@/lib/db";
import { hubspotBatchAssociations, hubspotFetch } from "@/lib/hubspot";
import { readDealsLite, type DealLite } from "@/lib/hubspot/cards";
import { isCustomerSuccessPipelineId, isProspectionPipeline, isSalesPipeline, isClosedStage } from "@/lib/hubspot/pipeline-model";
import { SCORE_BAND_DISPLAY, scoreBand, type ScoreBand } from "@/lib/deals/bant";
import { getMeetingKindLabel } from "@/lib/guides/sales-coach";
import { MATCH_METHOD_LABELS, type MatchMethod } from "@/lib/sales-coach/deal-match";

export type ScoreChangeStatus = "applied" | "pending" | "rejected";

export interface AccountMeeting {
  id: string;
  title: string | null;
  startedAt: string | null;
  status: "done" | "awaiting_manual_deal";
  dealId: string | null;
  dealName: string | null;
  dealPipeline: "prospection" | "sales" | "customer_success" | "other" | null;
  dealClosed: boolean;
  audience: "prospect" | "client" | null;
  kind: string | null;
  kindLabel: string | null;
  /** Note de coaching du meeting, sur 10. */
  coachingScore: number | null;
  scoreChange: {
    before: number | null;
    after: number;
    /** Delta seulement si avant et après sont du même modèle (BANT). */
    delta: number | null;
    band: ScoreBand;
    bandLabel: string;
    bandBefore: ScoreBand | null;
    bandChanged: boolean;
    status: ScoreChangeStatus;
    source: "meeting" | "history";
  } | null;
  matchMethod: string | null;
  matchLabel: string | null;
  recapSummary: string | null;
  externalParticipants: string[];
  recorderEmail: string | null;
}

export interface AccountMeetingsResult {
  companyIds: string[];
  companyName: string | null;
  dealIds: string[];
  meetings: AccountMeeting[];
  /** Ce que la vue ne couvre pas, à dire tel quel. */
  coverage: string;
}

type Row = {
  id: string;
  meeting_title: string | null;
  meeting_started_at: string | null;
  status: string;
  hubspot_deal_id: string | null;
  hubspot_company_id: string | null;
  audience: string | null;
  meeting_kind: string | null;
  score_global: number | null;
  meeting_recap: { summary?: string | null } | null;
  participants: { name?: string | null; email?: string | null }[] | null;
  recorder_email: string | null;
  company_snapshot: { name?: string | null } | null;
  deal_match_method?: string | null;
  stage_move_result?: string | null;
  deal_score_change?: {
    before?: number | null;
    after?: number | null;
    model_before?: string | null;
    model?: string | null;
    pending?: boolean | null;
  } | null;
};

const BASE_COLUMNS =
  "id, meeting_title, meeting_started_at, status, hubspot_deal_id, hubspot_company_id, audience, meeting_kind, score_global, meeting_recap, participants, recorder_email, company_snapshot";
const NEW_COLUMNS = "deal_match_method, stage_move_result, deal_score_change";

const COVERAGE =
  "Meetings recorded with Claap and analyzed by the Sales Coach only (no HubSpot calls, emails or meetings without a Claap recording). Score change per meeting is recorded since 30 Nov 2026; earlier meetings show the score after the meeting only when it was written by the card flow (since 25 Nov), otherwise nothing.";

function pipelineKey(d: DealLite | undefined): AccountMeeting["dealPipeline"] {
  if (!d) return null;
  if (isProspectionPipeline(d.pipeline)) return "prospection";
  if (isSalesPipeline(d.pipeline)) return "sales";
  if (isCustomerSuccessPipelineId(d.pipeline)) return "customer_success";
  return "other";
}

async function companyName(companyId: string): Promise<string | null> {
  try {
    const res = await hubspotFetch<{ properties?: { name?: string | null } }>(`/crm/v3/objects/companies/${encodeURIComponent(companyId)}?properties=name`);
    return res.properties?.name ?? null;
  } catch {
    return null;
  }
}

async function selectRows(filter: string): Promise<Row[]> {
  const run = (columns: string) =>
    db
      .from("sales_coach_analyses")
      .select(columns)
      .or(filter)
      .in("status", ["done", "awaiting_manual_deal"])
      .neq("meeting_type", "internal")
      .order("meeting_started_at", { ascending: false, nullsFirst: false })
      .limit(200);
  const full = await run(`${BASE_COLUMNS}, ${NEW_COLUMNS}`);
  if (!full.error) return (full.data ?? []) as unknown as Row[];
  // Colonnes des migrations du 30/11 absentes : lecture sans elles.
  const plain = await run(BASE_COLUMNS);
  if (plain.error) throw new Error(plain.error.message);
  return (plain.data ?? []) as unknown as Row[];
}

/**
 * Meetings d'un compte. dealId : la société primaire de la carte et toutes les
 * cartes de cette société. companyId : directement la société.
 */
export async function loadAccountMeetings(args: {
  dealId?: string | null;
  companyId?: string | null;
  /** Plusieurs fiches société (doublons HubSpot d'un même compte, recherche par nom). */
  companyIds?: string[];
}): Promise<AccountMeetingsResult> {
  const dealId = args.dealId && /^\d+$/.test(args.dealId) ? args.dealId : null;
  let companyIds: string[] = [...new Set([args.companyId ?? "", ...(args.companyIds ?? [])])].filter((id) => /^\d+$/.test(id)).slice(0, 5);
  if (!companyIds.length && dealId) {
    const assoc = await hubspotBatchAssociations("deals", "companies", [dealId]);
    companyIds = (assoc.get(dealId) ?? []).slice(0, 3);
  }
  const dealIds = new Set<string>(dealId ? [dealId] : []);
  if (companyIds.length) {
    const byCompany = await hubspotBatchAssociations("companies", "deals", companyIds);
    for (const ids of byCompany.values()) for (const id of ids) dealIds.add(id);
  }
  const ids = [...dealIds].filter((id) => /^\d+$/.test(id));
  const filters = [
    ids.length ? `hubspot_deal_id.in.(${ids.join(",")})` : null,
    companyIds.length ? `hubspot_company_id.in.(${companyIds.join(",")})` : null,
  ].filter(Boolean) as string[];
  if (!filters.length) return { companyIds, companyName: null, dealIds: ids, meetings: [], coverage: COVERAGE };

  const rows = await selectRows(filters.join(","));
  const [deals, history, name] = await Promise.all([
    readDealsLite([...new Set(rows.map((r) => r.hubspot_deal_id).filter((x): x is string => !!x))]).catch(() => [] as DealLite[]),
    rows.length
      ? db
          .from("deal_score_history")
          .select("analysis_id, score, scored_at")
          .in("analysis_id", rows.map((r) => r.id))
          .order("scored_at", { ascending: false })
          .then((r) => (r.error ? [] : ((r.data ?? []) as { analysis_id: string; score: number }[])))
      : Promise.resolve([] as { analysis_id: string; score: number }[]),
    companyIds[0] ? companyName(companyIds[0]) : Promise.resolve(null),
  ]);
  const dealById = new Map(deals.map((d) => [d.id, d]));
  const historyByAnalysis = new Map<string, number>();
  for (const h of history) if (!historyByAnalysis.has(h.analysis_id)) historyByAnalysis.set(h.analysis_id, h.score);

  const meetings: AccountMeeting[] = rows.map((r) => {
    const deal = r.hubspot_deal_id ? dealById.get(r.hubspot_deal_id) : undefined;
    const status: ScoreChangeStatus =
      r.stage_move_result === "rejected_by_user"
        ? "rejected"
        : r.stage_move_result === "awaiting_confirmation" || (r.deal_score_change?.pending && !r.stage_move_result)
          ? "pending"
          : "applied";
    let scoreChange: AccountMeeting["scoreChange"] = null;
    const change = r.deal_score_change;
    if (change && typeof change.after === "number") {
      const before = typeof change.before === "number" ? change.before : null;
      const sameModel = before !== null && !!change.model && change.model_before === change.model;
      const band = scoreBand(change.after);
      const bandBefore = before !== null ? scoreBand(before) : null;
      scoreChange = {
        before,
        after: change.after,
        delta: sameModel && before !== null ? change.after - before : null,
        band,
        bandLabel: SCORE_BAND_DISPLAY[band],
        bandBefore,
        bandChanged: bandBefore !== null && bandBefore !== band,
        status,
        source: "meeting",
      };
    } else if (historyByAnalysis.has(r.id)) {
      const after = historyByAnalysis.get(r.id) as number;
      const band = scoreBand(after);
      scoreChange = { before: null, after, delta: null, band, bandLabel: SCORE_BAND_DISPLAY[band], bandBefore: null, bandChanged: false, status, source: "history" };
    }
    const method = r.deal_match_method ?? null;
    return {
      id: r.id,
      title: r.meeting_title,
      startedAt: r.meeting_started_at,
      status: r.status === "awaiting_manual_deal" ? "awaiting_manual_deal" : "done",
      dealId: r.hubspot_deal_id,
      dealName: deal?.dealname ?? null,
      dealPipeline: pipelineKey(deal),
      dealClosed: deal ? isClosedStage(deal.dealstage) : false,
      audience: r.audience === "prospect" || r.audience === "client" ? r.audience : null,
      kind: r.meeting_kind,
      kindLabel: getMeetingKindLabel(r.meeting_kind),
      coachingScore: typeof r.score_global === "number" ? r.score_global : null,
      scoreChange,
      matchMethod: method,
      matchLabel: method && method in MATCH_METHOD_LABELS ? MATCH_METHOD_LABELS[method as MatchMethod] : null,
      recapSummary: r.meeting_recap?.summary ? r.meeting_recap.summary.slice(0, 400) : null,
      externalParticipants: (r.participants ?? []).map((p) => p.name?.trim() || p.email || "").filter(Boolean),
      recorderEmail: r.recorder_email,
    };
  });

  const fallbackName = rows.find((r) => r.company_snapshot?.name)?.company_snapshot?.name ?? null;
  return { companyIds, companyName: name ?? fallbackName, dealIds: ids, meetings, coverage: COVERAGE };
}

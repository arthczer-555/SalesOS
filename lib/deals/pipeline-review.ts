// Pipeline review : la revue de ses deals qu'un AE reçoit en DM Slack deux fois
// par mois, après le scoring de masse (refonte du 03/12/2026, remplace l'ancien
// "deal review" Hot / At risk / Going cold, limité au pipeline Sales, et le récap
// public de #11-everything-prospects, supprimé).
//
// Ce module lit et choisit, sans IA ni envoi : il sert le message Slack
// (pipeline-review-send.ts) ET l'outil get_pipeline_review de CoachelloAI, qui
// donnent donc les mêmes deals.
//
// Périmètre : cartes ouvertes des deux pipelines de la vente (Prospection et
// Sales), par identifiants (pipeline-model.ts), hors To nurture, TEST et DEMO.
// Trois rubriques, 3 deals au plus chacune, un deal n'apparaît qu'une fois :
//   1. quiet : aucun contact depuis 30 jours et rien de planifié (avant la tâche
//      "Close or justify" que le workflow de Gaëlle crée à 60 jours) ;
//   2. fragile : carte du pipeline Sales avec un score sous 60 ;
//   3. close : carte de Prospection à 10 points ou moins de la colonne suivante.
// L'ordre ci-dessus est celui des priorités (un deal muet à 2 points du seuil est
// d'abord un deal muet), pas celui de l'affichage.
//
// Tri par score, jamais par montant : beaucoup de montants HubSpot sont la
// valeur par défaut (20 000 €). "Rien de planifié" seul n'est pas une rubrique :
// plusieurs AE ne saisissent aucune activité dans HubSpot, tout ressortirait.

import { db } from "@/lib/db";
import { hubspotSearchAll } from "@/lib/hubspot";
import {
  getStageLabels,
  isNurtureStage,
  isProspectionPipeline,
  isTestDealName,
  SALES_MOTION_PIPELINE_IDS,
  stageDef,
  type StageRole,
} from "@/lib/hubspot/pipeline-model";
import {
  BANT_LOCK_MIN,
  BANT_PILLARS,
  computeBantScore,
  nextBandGap,
  scoreBand,
  SCORE_BAND_DISPLAY,
  SCORE_THRESHOLDS,
  type ScoreBand,
} from "./bant";
import { sanitizeKuna, sanitizeNextMove, type KunaEntry, type KunaKey, type NextMove } from "./kuna";
import { SCORE_MODEL } from "@/lib/deal-scoring";

// ─── Seuils ─────────────────────────────────────────────────────────────────

/** Aucun contact depuis N jours : la carte est "quiet". */
export const QUIET_DAYS = 30;
/** Prospection : points au plus jusqu'à la colonne suivante. */
export const CLOSE_POINTS = 10;
/** Sales : score sous lequel la carte n'est pas solide (seuil Opportunity high). */
export const FRAGILE_BELOW = SCORE_THRESHOLDS.high;
export const SECTION_MAX = 3;
/** "Biggest gap" : affiché si au moins la moitié des deals passés le R1 sont concernés. */
const GAP_MIN_SHARE = 0.5;

const DAY_MS = 864e5;

// ─── Types ──────────────────────────────────────────────────────────────────

export interface ReviewDeal {
  id: string;
  /** Nom sans le suffixe HubSpot " - New Deal". */
  name: string;
  ownerId: string;
  pipeline: "prospection" | "sales";
  role: StageRole | null;
  stageLabel: string;
  amount: number | null;
  /** Score BANT en service, null si la carte n'en a pas. */
  score: number | null;
  band: ScoreBand | null;
  kuna: KunaEntry[] | null;
  nextMove: NextMove | null;
  /** Jours depuis le dernier contact HubSpot, null si aucun contact enregistré. */
  daysSilent: number | null;
  hasPlannedActivity: boolean;
  /** Le workflow de score ne déplace pas cette carte (RFP ou Forced move). */
  notMovedByScore: boolean;
  /** Colonne Opportunity de HubSpot (low / medium / high), null ailleurs. Peut différer de la bande du score (Forced move, RFP, workflow en retard). */
  columnBand: ScoreBand | null;
}

export interface FragileItem { deal: ReviewDeal; missing: string[] }
export interface CloseItem {
  deal: ReviewDeal;
  pointsMissing: number;
  target: string;
  /** Plafonnée à 79 par le verrou BANT : lettre qui bloque ("Timeline 10/25"). */
  blockedBy: string | null;
  /** Critère qui rapporte le plus ("budget"), et combien. */
  step: { label: string; gain: number } | null;
}
export interface QuietItem { deal: ReviewDeal; days: number }

export interface Section<T> { items: T[]; more: number }

export interface PipelineReview {
  ownerId: string;
  prospection: { total: number; r1: number; scoping: number; high: number; medium: number; low: number };
  sales: { total: number; amount: number; withoutAmount: number };
  /** Cartes passées le R1 et sans score BANT (pas assez d'informations). */
  notScored: string[];
  /** Niveaux (low / medium / high / qualified) changés depuis le scoring précédent ; null sans historique. */
  changes: { since: string; up: number; down: number } | null;
  biggestGap: { label: string; missing: number; total: number } | null;
  fragile: Section<FragileItem>;
  close: Section<CloseItem>;
  quiet: Section<QuietItem>;
}

export const reviewItemCount = (r: PipelineReview): number => r.fragile.items.length + r.close.items.length + r.quiet.items.length;

// ─── Lecture ────────────────────────────────────────────────────────────────

type HsDeal = { id: string; properties: Record<string, string | null> };

const DEAL_PROPS = [
  "dealname",
  "pipeline",
  "dealstage",
  "amount",
  "hubspot_owner_id",
  "notes_last_contacted",
  "notes_next_activity_date",
  "sale_type",
  "forced_move",
];

function toMs(v: string | null | undefined): number | null {
  if (!v || !v.trim()) return null;
  const n = Number(v);
  if (Number.isFinite(n)) return n;
  const p = Date.parse(v);
  return Number.isNaN(p) ? null : p;
}

const cleanName = (name: string | null | undefined): string => (name ?? "Untitled deal").replace(/\s*-\s*New Deal\s*$/i, "").trim() || "Untitled deal";

/**
 * Cartes ouvertes et scorées des deux pipelines, pour un owner ou pour tous.
 * HubSpot ou Supabase illisible : l'erreur remonte (jamais une revue vide qui se
 * lirait comme "rien à traiter").
 */
export async function loadReviewDeals(opts: { ownerId?: string; now?: Date } = {}): Promise<ReviewDeal[]> {
  const now = (opts.now ?? new Date()).getTime();
  const filters: { propertyName: string; operator: string; value?: string; values?: string[] }[] = [
    { propertyName: "pipeline", operator: "IN", values: [...SALES_MOTION_PIPELINE_IDS] },
    { propertyName: "hs_is_closed", operator: "EQ", value: "false" },
  ];
  if (opts.ownerId) filters.push({ propertyName: "hubspot_owner_id", operator: "EQ", value: opts.ownerId });
  const [raw, labels] = await Promise.all([
    hubspotSearchAll<HsDeal>("deals", { filterGroups: [{ filters }], properties: DEAL_PROPS }, 5000),
    getStageLabels(),
  ]);
  const deals = raw.filter((d) => {
    const p = d.properties;
    return p.hubspot_owner_id && !isNurtureStage(p.dealstage) && !isTestDealName(p.dealname) && !/^DEMO\b/.test(p.dealname ?? "");
  });

  type ScoreRow = { deal_id: string; score: { total?: number } | null; score_model: string | null; kuna: unknown; next_move: unknown };
  const scores = new Map<string, ScoreRow>();
  const ids = deals.map((d) => d.id);
  for (let i = 0; i < ids.length; i += 150) {
    const { data, error } = await db.from("deal_scores").select("deal_id, score, score_model, kuna, next_move").in("deal_id", ids.slice(i, i + 150));
    if (error) throw new Error(`deal_scores: ${error.message}`);
    for (const r of (data ?? []) as ScoreRow[]) scores.set(r.deal_id, r);
  }

  return deals.map((d) => {
    const p = d.properties;
    const row = scores.get(d.id);
    // Un score d'avant le BANT (échelle différente) compte comme "pas de score".
    const isBant = row?.score_model === SCORE_MODEL && typeof row.score?.total === "number";
    const score = isBant ? Math.round(row!.score!.total!) : null;
    const last = toMs(p.notes_last_contacted);
    const next = toMs(p.notes_next_activity_date);
    const amount = Number(p.amount);
    return {
      id: d.id,
      name: cleanName(p.dealname),
      ownerId: p.hubspot_owner_id as string,
      pipeline: isProspectionPipeline(p.pipeline) ? "prospection" : "sales",
      role: stageDef(p.dealstage)?.role ?? null,
      stageLabel: labels.stages[p.dealstage ?? ""] ?? "Unknown stage",
      amount: p.amount && Number.isFinite(amount) && amount > 0 ? amount : null,
      score,
      band: score === null ? null : scoreBand(score),
      kuna: isBant ? sanitizeKuna(row!.kuna) : null,
      nextMove: row ? sanitizeNextMove(row.next_move) : null,
      daysSilent: last === null ? null : Math.max(0, Math.floor((now - last) / DAY_MS)),
      hasPlannedActivity: next !== null && next > now,
      notMovedByScore: p.sale_type === "rfp" || p.forced_move === "true",
      columnBand: stageDef(p.dealstage)?.band ?? null,
    } satisfies ReviewDeal;
  });
}

/** Date (YYYY-MM-DD) du scoring de masse précédent : le 1er ou le 15 d'avant. */
export function previousScoringDate(runDate: string): string {
  const [y, m, d] = runDate.split("-").map(Number);
  if (d >= 15) return `${y}-${String(m).padStart(2, "0")}-01`;
  const prev = new Date(Date.UTC(y, m - 2, 15));
  return prev.toISOString().slice(0, 10);
}

/**
 * Niveau de chaque deal au scoring précédent, lu dans deal_score_history (premier
 * lot historisé : 01/12/2026). On prend la dernière ligne à J+1 de ce scoring :
 * ses résultats peuvent arriver après minuit.
 */
export async function loadBaselineBands(dealIds: string[], since: string): Promise<Map<string, ScoreBand>> {
  const limit = new Date(Date.parse(`${since}T00:00:00Z`) + 2 * DAY_MS).toISOString();
  const out = new Map<string, ScoreBand>();
  for (let i = 0; i < dealIds.length; i += 150) {
    const { data, error } = await db
      .from("deal_score_history")
      .select("deal_id, score, score_model, scored_at")
      .in("deal_id", dealIds.slice(i, i + 150))
      .eq("score_model", SCORE_MODEL)
      .lt("scored_at", limit)
      .order("scored_at", { ascending: true })
      .limit(1000);
    if (error) throw new Error(`deal_score_history: ${error.message}`);
    // Ordre croissant : la dernière ligne lue d'un deal est la plus récente.
    for (const r of (data ?? []) as { deal_id: string; score: number }[]) out.set(r.deal_id, scoreBand(Number(r.score)));
  }
  return out;
}

// ─── Choix (pur) ────────────────────────────────────────────────────────────

const CRITERION_LABELS: Partial<Record<KunaKey, string>> = {
  budget: "budget",
  decision_date: "decision date",
  economic_buyer: "economic buyer",
  champion: "champion",
  approval_process: "approval process",
  urgency: "urgency",
  target_population: "target population",
  org_context: "org context",
};
const criterionLabel = (key: KunaKey): string => CRITERION_LABELS[key] ?? key.replace(/_/g, " ");

const CRITERIA_BY_WEIGHT = BANT_PILLARS.flatMap((p) => p.criteria.map((c) => ({ ...c }))).sort((a, b) => b.weight - a.weight);

/** Critères sans aucun crédit (inconnus, ou supposés par nous), du plus lourd au plus léger. */
function missingCriteria(kuna: KunaEntry[] | null): KunaKey[] {
  if (!kuna) return [];
  const credit = new Map(computeBantScore(kuna).pillars.flatMap((p) => p.criteria.map((c) => [c.key, c.credit] as const)));
  return CRITERIA_BY_WEIGHT.filter((c) => (credit.get(c.key) ?? 0) === 0).map((c) => c.key);
}

const isPastR1 = (d: ReviewDeal): boolean => d.role !== "r1_scheduled";
// Avant la migration des cartes, l'ancien pipeline Sales contient encore Discovery
// et Scoping : le rôle de l'étape décide, pas le pipeline.
const isSalesStage = (d: ReviewDeal): boolean =>
  d.pipeline === "sales" && (d.role === "qualified" || d.role === "business_case" || d.role === "proposal" || d.role === "negotiation" || d.role === "contracting");

function section<T>(all: T[]): Section<T> {
  return { items: all.slice(0, SECTION_MAX), more: Math.max(0, all.length - SECTION_MAX) };
}

function closeItem(d: ReviewDeal): CloseItem | null {
  if (d.score === null || !d.kuna) return null;
  const gap = nextBandGap(d.kuna);
  if (!gap.target || gap.threshold === null) return null;
  const pointsMissing = gap.threshold - d.score;
  if (pointsMissing <= 0 || pointsMissing > CLOSE_POINTS) return null;
  const bant = computeBantScore(d.kuna);
  const weak = bant.capped ? bant.pillars.filter((p) => p.earned < BANT_LOCK_MIN).sort((a, b) => a.earned - b.earned)[0] : undefined;
  const first = gap.steps[0];
  return {
    deal: d,
    pointsMissing,
    target: gap.target === "qualified" ? "the Sales pipeline" : SCORE_BAND_DISPLAY[gap.target],
    blockedBy: weak ? `${weak.label} ${weak.earned}/${weak.max}` : null,
    step: first ? { label: criterionLabel(first.key), gain: first.gain } : null,
  };
}

export function buildPipelineReview(
  ownerId: string,
  deals: ReviewDeal[],
  baseline: { since: string; bands: Map<string, ScoreBand> } | null,
): PipelineReview {
  const mine = deals.filter((d) => d.ownerId === ownerId);
  const sales = mine.filter(isSalesStage);
  const prospection = mine.filter((d) => !isSalesStage(d));
  const pastR1 = mine.filter(isPastR1);

  const isQuiet = (d: ReviewDeal) => isPastR1(d) && d.daysSilent !== null && d.daysSilent >= QUIET_DAYS && !d.hasPlannedActivity;
  const quiet = pastR1.filter(isQuiet).sort((a, b) => (b.daysSilent ?? 0) - (a.daysSilent ?? 0));
  const fragile = sales
    .filter((d) => !isQuiet(d) && d.score !== null && d.score < FRAGILE_BELOW)
    .sort((a, b) => (a.score ?? 0) - (b.score ?? 0));
  const close = prospection
    .filter((d) => isPastR1(d) && !isQuiet(d) && !d.notMovedByScore)
    .map(closeItem)
    .filter((c): c is CloseItem => c !== null)
    .sort((a, b) => a.pointsMissing - b.pointsMissing || (b.deal.score ?? 0) - (a.deal.score ?? 0));

  const scoredPastR1 = pastR1.filter((d) => d.kuna);
  let biggestGap: PipelineReview["biggestGap"] = null;
  for (const c of CRITERIA_BY_WEIGHT) {
    const missing = scoredPastR1.filter((d) => missingCriteria(d.kuna).includes(c.key)).length;
    if (missing >= 2 && missing >= scoredPastR1.length * GAP_MIN_SHARE && missing > (biggestGap?.missing ?? 0)) {
      biggestGap = { label: criterionLabel(c.key), missing, total: scoredPastR1.length };
    }
  }

  let changes: PipelineReview["changes"] = null;
  if (baseline) {
    const order: ScoreBand[] = ["low", "medium", "high", "qualified"];
    const pairs = pastR1.flatMap((d) => {
      const before = baseline.bands.get(d.id);
      return before && d.band ? [order.indexOf(d.band) - order.indexOf(before)] : [];
    });
    if (pairs.length) changes = { since: baseline.since, up: pairs.filter((n) => n > 0).length, down: pairs.filter((n) => n < 0).length };
  }

  // Colonne HubSpot, pas bande du score : le résumé dit ce que l'AE voit dans HubSpot.
  const opp = (band: ScoreBand) => prospection.filter((d) => d.columnBand === band).length;
  return {
    ownerId,
    prospection: {
      total: prospection.length,
      r1: prospection.filter((d) => d.role === "r1_scheduled").length,
      scoping: prospection.filter((d) => d.role === "scoping").length,
      high: opp("high"),
      medium: opp("medium"),
      low: opp("low"),
    },
    sales: {
      total: sales.length,
      amount: sales.reduce((s, d) => s + (d.amount ?? 0), 0),
      withoutAmount: sales.filter((d) => d.amount === null).length,
    },
    notScored: pastR1.filter((d) => d.score === null).map((d) => d.name),
    changes,
    biggestGap,
    fragile: section(fragile.map((deal) => ({ deal, missing: missingCriteria(deal.kuna).slice(0, 2).map(criterionLabel) }))),
    close: section(close),
    quiet: section(quiet.map((deal) => ({ deal, days: deal.daysSilent as number }))),
  };
}

/** Revues de plusieurs owners, en une lecture HubSpot et une lecture d'historique. */
export async function loadPipelineReviews(opts: { ownerIds: string[]; runDate: string; now?: Date }): Promise<Map<string, PipelineReview>> {
  const single = opts.ownerIds.length === 1 ? opts.ownerIds[0] : undefined;
  const wanted = new Set(opts.ownerIds);
  const deals = (await loadReviewDeals({ ownerId: single, now: opts.now })).filter((d) => wanted.has(d.ownerId));
  const since = previousScoringDate(opts.runDate);
  const bands = await loadBaselineBands(deals.map((d) => d.id), since);
  return new Map(opts.ownerIds.map((id) => [id, buildPipelineReview(id, deals, { since, bands })]));
}

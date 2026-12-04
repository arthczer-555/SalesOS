// Scoring de masse des deals par la Batch API d'Anthropic (décision du
// 30/11/2026) : -50 % sur le prix des tokens, résultats en asynchrone.
//
// Avant : le cron du 1er et du 15 rescorait TOUS les deals ouverts en appels
// directs, dépassait la limite de 15 min d'une background function, et Netlify
// le relançait deux fois : chaque deal était scoré trois fois (450 appels pour
// ~155 deals en novembre) et le digest AE chaîné en fin de run ne partait plus.
//
// Maintenant :
//   1. score-deals-background (1er et 15, 22h UTC) : choisit les deals qui ont
//      bougé depuis leur dernier score (selectDealsToRescore), construit les
//      requêtes avec le même code que le Rescore (buildDealScoringRequest) et
//      envoie un seul lot (submitScoringBatch). Quelques minutes, pas d'IA.
//   2. score-deals-results-scheduled (toutes les 15 min) : s'il y a un lot en
//      attente, réveille score-deals-results-background, qui lit les résultats
//      quand le lot est terminé (processScoringBatch) et les persiste comme
//      "Score all" (persistAndSyncDealScore, trigger batch : le score est
//      rangé puis écrit dans HubSpot selon hubspot_score_write).
//
// L'état du lot vit dans guide_defaults (clé deals_scoring_batch) : un seul lot
// à la fois, pas de migration.

import { db } from "@/lib/db";
import { hubspotFetch } from "@/lib/hubspot";
import { listWrites } from "@/lib/hubspot/write-log";
import { logUsage } from "@/lib/log-usage";
import { anthropicClient } from "@/lib/anthropic-client";
import { getModelPreference } from "@/lib/models/get-model-preference";
import { mapLimit } from "@/lib/prospecting/store/util";
import { fetchNurtureStageIds } from "@/lib/deals/stages";
import { sanitizeKuna } from "@/lib/deals/kuna";
import {
  buildDealScoringRequest,
  DEFAULT_SCORE_MODEL,
  parseDealScoringMessage,
  SCORE_MODEL,
  type DealScoringRequest,
} from "@/lib/deal-scoring";
import { persistAndSyncDealScore } from "@/lib/deals/score-sync";

const STORE_KEY = "deals_scoring_batch";
/** Date du dernier scoring de masse, affichée en tête de /deals. */
export const LAST_RUN_KEY = "deals_last_scoring_run";

/** Un deal sans activité ni changement d'étape est quand même rescoré au bout de 30 jours. */
const STALE_DAYS = 30;
/** Construction des requêtes : HubSpot et la recherche Slack (20 req/min) limitent la cadence. */
const BUILD_CONCURRENCY = 4;
/** Lecture des résultats interrompue (fonction coupée) : reprise par un passage suivant après ce délai. */
const PROCESSING_LEASE_MS = 20 * 60 * 1000;
/** Un lot reste lisible 29 jours chez Anthropic ; au-delà de 3 jours sans lecture, il est abandonné. */
const ABANDON_AFTER_MS = 3 * 864e5;

export type RescoreReason = "forced" | "never_scored" | "model_upgrade" | "new_activity" | "stage_changed" | "stale" | "unchanged";

export interface ScoringBatchState {
  batchId: string;
  model: string;
  submittedAt: string;
  /** pending : envoyé, résultats pas encore lus ; processing : lecture en cours ; done : lu. */
  status: "pending" | "processing" | "done";
  processingStartedAt?: string | null;
  processedAt?: string | null;
  /** Deals du lot et contexte disponible (reliability), nécessaire pour lire les réponses. */
  items: { id: string; reliability: DealScoringRequest["reliability"] }[];
  selection: {
    open: number;
    reasons: Partial<Record<RescoreReason, number>>;
    buildErrors: string[];
    slackUnavailable: number;
  };
  /** hubspotWritten : scores écrits dans HubSpot (refus attendus en mode test, valeur inchangée, R1 scheduled). */
  summary?: { scored: number; hubspotWritten: number; failed: number; errors: string[] } | null;
}

export type SubmitResult =
  | { status: "submitted"; batchId: string; requests: number; open: number; reasons: Partial<Record<RescoreReason, number>>; buildErrors: number; slackUnavailable: number }
  | { status: "nothing_to_score"; open: number; reasons: Partial<Record<RescoreReason, number>> }
  | { status: "previous_batch_pending"; batchId: string };

export type ProcessResult =
  | { status: "none" }
  | { status: "busy"; batchId: string }
  | { status: "in_progress"; batchId: string; counts: { processing: number; succeeded: number; errored: number } }
  | { status: "processed"; batchId: string; scored: number; hubspotWritten: number; failed: number; errors: string[] };

export async function loadScoringBatch(): Promise<ScoringBatchState | null> {
  const { data, error } = await db.from("guide_defaults").select("content").eq("key", STORE_KEY).maybeSingle();
  if (error) throw new Error(`guide_defaults (${STORE_KEY}): ${error.message}`);
  if (!data?.content) return null;
  return JSON.parse(data.content as string) as ScoringBatchState;
}

async function saveScoringBatch(state: ScoringBatchState): Promise<void> {
  const { error } = await db.from("guide_defaults").upsert({ key: STORE_KEY, content: JSON.stringify(state) }, { onConflict: "key" });
  if (error) throw new Error(`guide_defaults (${STORE_KEY}): ${error.message}`);
}

/** Un lot envoyé dont les résultats n'ont pas encore été lus (lecture DB seule). */
export async function hasPendingScoringBatch(): Promise<boolean> {
  const state = await loadScoringBatch();
  return !!state && state.status !== "done";
}

type OpenDeal = { id: string; properties: Record<string, string | null> };

async function fetchOpenDeals(): Promise<OpenDeal[]> {
  const nurture = await fetchNurtureStageIds();
  const filters: { propertyName: string; operator: string; value?: string; values?: string[] }[] = [
    { propertyName: "hs_is_closed", operator: "EQ", value: "false" },
  ];
  // Exclut les stages "to nurture" (cf /deals + digest) : pas de scoring dessus.
  if (nurture.length) filters.push({ propertyName: "dealstage", operator: "NOT_IN", values: nurture });
  const deals: OpenDeal[] = [];
  let after: string | undefined;
  do {
    const res = await hubspotFetch<{ results: OpenDeal[]; paging?: { next?: { after?: string } } }>("/crm/v3/objects/deals/search", "POST", {
      filterGroups: [{ filters }],
      properties: ["notes_last_updated", "hs_v2_date_entered_current_stage"],
      sorts: [{ propertyName: "amount", direction: "DESCENDING" }],
      limit: 200,
      ...(after ? { after } : {}),
    });
    deals.push(...res.results);
    after = res.paging?.next?.after;
  } while (after);
  return deals;
}

function ts(value: string | null | undefined): number {
  const t = value ? Date.parse(value) : NaN;
  return Number.isFinite(t) ? t : NaN;
}

const OWN_NOTE_TOLERANCE_MS = 2 * 60_000;

/** Instants des récaps de call publiés par CoachelloHQ, par deal (date de la note et date d'écriture). */
async function ownNoteTimes(): Promise<Map<string, number[]>> {
  const out = new Map<string, number[]>();
  try {
    const rows = await listWrites({ action: "call_note", sinceIso: new Date(Date.now() - 60 * 864e5).toISOString(), limit: 1000 });
    for (const r of rows) {
      const after = (r.after_value ?? {}) as { dealId?: string; at?: string };
      if (r.status !== "done" || !after.dealId) continue;
      out.set(after.dealId, [...(out.get(after.dealId) ?? []), ts(after.at), ts(r.created_at)].filter(Number.isFinite));
    }
  } catch (e) {
    // Journal illisible : on rescore plutôt trop que pas assez.
    console.warn("[score-batch] own notes unreadable:", e instanceof Error ? e.message : e);
  }
  return out;
}

/**
 * Deals à rescorer : ceux qui ont bougé depuis leur dernier score. Un call
 * Claap rescore déjà son deal ; le scoring de masse rattrape le reste (emails,
 * notes, changement d'étape) et met les anciens scores au modèle BANT.
 *   - never_scored : pas de score ou pas de KUNA ;
 *   - model_upgrade : score d'avant BANT sur une carte non synchronisée (une
 *     carte synchronisée garde son score jusqu'au prochain call) ;
 *   - new_activity : activité HubSpot (email, call, meeting, note) après le score,
 *     hors récap publié par CoachelloHQ après un call (il vient de ce score) ;
 *   - stage_changed : étape changée après le score ;
 *   - stale : dernier score de plus de 30 jours.
 * Lecture de deal_scores en échec : on lève (sinon tout serait rescoré).
 */
export async function selectDealsToRescore(opts: { forceAll?: boolean } = {}): Promise<{ open: number; ids: string[]; reasons: Partial<Record<RescoreReason, number>> }> {
  const deals = await fetchOpenDeals();
  const rows = new Map<string, { scored_at: string | null; kuna: unknown; hubspot_score: number | null; score_model: string | null }>();
  const ids = deals.map((d) => d.id);
  for (let i = 0; i < ids.length; i += 150) {
    const { data, error } = await db.from("deal_scores").select("deal_id, scored_at, kuna, hubspot_score, score_model").in("deal_id", ids.slice(i, i + 150));
    if (error) throw new Error(`deal_scores: ${error.message}`);
    for (const r of data ?? []) rows.set(r.deal_id as string, r as never);
  }

  const ownNotes = await ownNoteTimes();
  const isOwnNote = (dealId: string, at: number) => (ownNotes.get(dealId) ?? []).some((t) => Math.abs(t - at) <= OWN_NOTE_TOLERANCE_MS);
  const reasons: Partial<Record<RescoreReason, number>> = {};
  const selected: string[] = [];
  const staleBefore = Date.now() - STALE_DAYS * 864e5;
  for (const d of deals) {
    const row = rows.get(d.id);
    const scoredAt = ts(row?.scored_at);
    let reason: RescoreReason;
    if (opts.forceAll) reason = "forced";
    else if (!row || !Number.isFinite(scoredAt) || !sanitizeKuna(row.kuna)) reason = "never_scored";
    else if (typeof row.hubspot_score !== "number" && row.score_model !== SCORE_MODEL) reason = "model_upgrade";
    else if (ts(d.properties.notes_last_updated) > scoredAt && !isOwnNote(d.id, ts(d.properties.notes_last_updated))) reason = "new_activity";
    else if (ts(d.properties.hs_v2_date_entered_current_stage) > scoredAt) reason = "stage_changed";
    else if (scoredAt < staleBefore) reason = "stale";
    else reason = "unchanged";
    reasons[reason] = (reasons[reason] ?? 0) + 1;
    if (reason !== "unchanged") selected.push(d.id);
  }
  return { open: deals.length, ids: selected, reasons };
}

/**
 * Envoie un lot de scoring. Un lot précédent pas encore lu est d'abord lu ; s'il
 * tourne encore, rien n'est envoyé (jamais deux lots à la fois). `dealIds` :
 * liste imposée (tests), sans sélection.
 */
export async function submitScoringBatch(opts: { forceAll?: boolean; dealIds?: string[] } = {}): Promise<SubmitResult> {
  const current = await loadScoringBatch();
  if (current && current.status !== "done") {
    if (Date.now() - ts(current.submittedAt) > ABANDON_AFTER_MS) {
      // Lot jamais lu depuis des jours (résultats purgés, lecture en échec
      // répétée) : on le referme pour ne pas bloquer les runs suivants.
      console.error(`[score-batch] batch ${current.batchId} abandoned (submitted ${current.submittedAt}, never processed)`);
      await saveScoringBatch({ ...current, status: "done", processedAt: new Date().toISOString(), summary: { scored: 0, hubspotWritten: 0, failed: current.items.length, errors: ["abandoned: results never processed"] } });
    } else {
      const previous = await processScoringBatch();
      if (previous.status !== "processed") return { status: "previous_batch_pending", batchId: current.batchId };
    }
  }

  const sel = opts.dealIds?.length
    ? { open: opts.dealIds.length, ids: opts.dealIds, reasons: { forced: opts.dealIds.length } }
    : await selectDealsToRescore({ forceAll: opts.forceAll });
  if (!sel.ids.length) return { status: "nothing_to_score", open: sel.open, reasons: sel.reasons };

  // Même préférence admin que le Rescore et le score après un call.
  const model = await getModelPreference("deals_score", DEFAULT_SCORE_MODEL);
  const built = await mapLimit(sel.ids, BUILD_CONCURRENCY, async (id) => {
    try {
      return { id, req: await buildDealScoringRequest(id, model, true), error: null };
    } catch (e) {
      return { id, req: null, error: e instanceof Error ? e.message : String(e) };
    }
  });
  const ok = built.filter((b): b is { id: string; req: DealScoringRequest; error: null } => b.req !== null);
  const buildErrors = built.filter((b) => b.error).map((b) => `${b.id}: ${b.error}`);
  if (!ok.length) throw new Error(`no scoring request built (${buildErrors.slice(0, 3).join(" | ")})`);

  const batch = await anthropicClient().messages.batches.create({
    requests: ok.map((b) => ({ custom_id: b.id, params: b.req.params })),
  });

  const state: ScoringBatchState = {
    batchId: batch.id,
    model,
    submittedAt: new Date().toISOString(),
    status: "pending",
    items: ok.map((b) => ({ id: b.id, reliability: b.req.reliability })),
    selection: {
      open: sel.open,
      reasons: sel.reasons,
      buildErrors: buildErrors.slice(0, 20),
      slackUnavailable: ok.filter((b) => b.req.slackError).length,
    },
    summary: null,
  };
  try {
    await saveScoringBatch(state);
  } catch (e) {
    // Le lot tourne mais personne ne lira ses résultats : on le dit fort.
    throw new Error(`batch ${batch.id} submitted but its state was not saved, results will not be read: ${e instanceof Error ? e.message : e}`);
  }
  return {
    status: "submitted",
    batchId: batch.id,
    requests: ok.length,
    open: sel.open,
    reasons: sel.reasons,
    buildErrors: buildErrors.length,
    slackUnavailable: state.selection.slackUnavailable,
  };
}

/**
 * Lit les résultats du lot en attente s'il est terminé et les persiste. Sans
 * effet si aucun lot n'attend, si le lot tourne encore ou si un autre passage
 * est déjà en train de le lire.
 */
export async function processScoringBatch(): Promise<ProcessResult> {
  const state = await loadScoringBatch();
  if (!state || state.status === "done") return { status: "none" };
  if (state.status === "processing" && state.processingStartedAt && Date.now() - ts(state.processingStartedAt) < PROCESSING_LEASE_MS) {
    return { status: "busy", batchId: state.batchId };
  }

  const client = anthropicClient();
  const batch = await client.messages.batches.retrieve(state.batchId);
  if (batch.processing_status !== "ended") {
    const c = batch.request_counts;
    return { status: "in_progress", batchId: state.batchId, counts: { processing: c.processing, succeeded: c.succeeded, errored: c.errored } };
  }

  await saveScoringBatch({ ...state, status: "processing", processingStartedAt: new Date().toISOString() });

  const reliabilityOf = new Map(state.items.map((i) => [i.id, i.reliability]));
  let scored = 0;
  let hubspotWritten = 0;
  let failed = 0;
  const errors: string[] = [];
  for await (const r of await client.messages.batches.results(state.batchId)) {
    const dealId = r.custom_id;
    try {
      if (r.result.type !== "succeeded") {
        throw new Error(r.result.type === "errored" ? `API error: ${r.result.error.error.message}` : `request ${r.result.type}`);
      }
      const message = r.result.message;
      // Tarif Batch (-50 %) : feature à part pour que /admin/logs compte juste.
      logUsage(null, state.model, message.usage.input_tokens, message.usage.output_tokens, "deals_score_batch", {
        read: message.usage.cache_read_input_tokens,
        write: message.usage.cache_creation_input_tokens,
      });
      const result = parseDealScoringMessage(message, reliabilityOf.get(dealId) ?? 0);
      const sync = await persistAndSyncDealScore(dealId, result, { trigger: "batch", actor: "score_batch" });
      scored++;
      if (sync?.written) hubspotWritten++;
    } catch (e) {
      failed++;
      if (errors.length < 10) errors.push(`${dealId}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  const processedAt = new Date().toISOString();
  const summary = { scored, hubspotWritten, failed, errors };
  await saveScoringBatch({ ...state, status: "done", processedAt, summary });
  if (scored > 0) {
    await db.from("guide_defaults").upsert({ key: LAST_RUN_KEY, content: processedAt }, { onConflict: "key" });
  }
  return { status: "processed", batchId: state.batchId, ...summary };
}

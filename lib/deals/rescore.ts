// Rescore d'un deal depuis la fiche (bouton Rescore). Le scoring dépasse la
// limite synchrone de Netlify (~26 s) : en prod, POST /api/deals/score crée un
// job (table deal_rescore_jobs), la Background Function
// deals-rescore-background appelle runRescoreJob, la fiche poll le job.
// En dev, ou si la table manque, la route appelle rescoreDeal directement.

import { db } from "../db";
import { scoreOneDeal, persistDealScore, DEFAULT_SCORE_MODEL, type ScoreOneDealResult } from "../deal-scoring";

/** Réponse du Rescore : le résultat du scoring, avec le score gardé si la carte est synchronisée avec HubSpot. */
export type RescoreResult = ScoreOneDealResult & { scoreKept?: true; recomputedTotal?: number };

export type RescoreJobStatus = "running" | "done" | "error";

export interface RescoreJob {
  id: string;
  deal_id: string;
  status: RescoreJobStatus;
  result: RescoreResult | null;
  error: string | null;
  updated_at: string;
}

/**
 * Au-delà, un job encore "running" est perdu (fonction de fond jamais lancée ou
 * tuée) : la fiche affiche une erreur et un nouveau Rescore en recrée un.
 */
export const RESCORE_STALE_MS = 5 * 60 * 1000;

async function loadScoreModel(): Promise<string> {
  const { data } = await db.from("guide_defaults").select("content").eq("key", "model_preferences").maybeSingle();
  try {
    if (data?.content) return (JSON.parse(data.content) as Record<string, string>).deals_score ?? DEFAULT_SCORE_MODEL;
  } catch { /* modèle par défaut */ }
  return DEFAULT_SCORE_MODEL;
}

/** Score le deal et persiste le résultat (trigger manuel). */
export async function rescoreDeal(dealId: string, userId: string | null): Promise<RescoreResult> {
  const result = await scoreOneDeal(dealId, userId, await loadScoreModel());
  const { kept } = await persistDealScore(dealId, result, { trigger: "manual" });
  // Carte synchronisée avec HubSpot : le score affiché reste celui de HubSpot,
  // le recalcul n'a rafraîchi que le reste (cf. persistDealScore).
  if (kept) {
    return { ...result, total: kept.total, components: kept.components, reliability: kept.reliability, scoreKept: true, recomputedTotal: result.total };
  }
  return result;
}

/**
 * Crée un job de Rescore, ou reprend celui qui tourne déjà pour ce deal (double
 * clic, deux onglets). Lève une erreur si la table est absente.
 */
export async function createRescoreJob(dealId: string, userId: string): Promise<{ id: string; reused: boolean }> {
  const since = new Date(Date.now() - RESCORE_STALE_MS).toISOString();
  const { data: running, error: readErr } = await db
    .from("deal_rescore_jobs")
    .select("id")
    .eq("deal_id", dealId)
    .eq("status", "running")
    .gte("updated_at", since)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (readErr) throw new Error(`deal_rescore_jobs: ${readErr.message}`);
  if (running) return { id: (running as { id: string }).id, reused: true };

  const { data, error } = await db
    .from("deal_rescore_jobs")
    .insert({ deal_id: dealId, user_id: userId, status: "running" })
    .select("id")
    .single();
  if (error || !data) throw new Error(`deal_rescore_jobs: ${error?.message ?? "insert failed"}`);
  return { id: (data as { id: string }).id, reused: false };
}

/** Clôt un job en erreur (déclenchement de la fonction de fond raté, etc.). */
export async function failRescoreJob(jobId: string, message: string): Promise<void> {
  const { error } = await db
    .from("deal_rescore_jobs")
    .update({ status: "error", error: message, updated_at: new Date().toISOString() })
    .eq("id", jobId);
  if (error) console.error(`[deals/rescore] job ${jobId} not closed:`, error.message);
}

/** Exécute un job (Background Function). */
export async function runRescoreJob(jobId: string): Promise<void> {
  const { data, error } = await db
    .from("deal_rescore_jobs")
    .select("id, deal_id, user_id, status")
    .eq("id", jobId)
    .maybeSingle();
  if (error || !data) {
    console.error(`[deals/rescore] job ${jobId} unreadable:`, error?.message ?? "not found");
    return;
  }
  const job = data as { id: string; deal_id: string; user_id: string | null; status: RescoreJobStatus };
  // Job déjà clos (relance de la fonction de fond par Netlify) : pas de second appel IA.
  if (job.status !== "running") return;

  try {
    const result = await rescoreDeal(job.deal_id, job.user_id);
    const { error: upErr } = await db
      .from("deal_rescore_jobs")
      .update({ status: "done", result, error: null, updated_at: new Date().toISOString() })
      .eq("id", jobId);
    if (upErr) console.error(`[deals/rescore] job ${jobId} result not saved:`, upErr.message);
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    console.error(`[deals/rescore] job ${jobId} (deal ${job.deal_id}) failed:`, message);
    await failRescoreJob(jobId, message);
  }
}

/** Lit un job ; un job "running" trop vieux est rendu en erreur. */
export async function readRescoreJob(jobId: string): Promise<RescoreJob | null> {
  const { data, error } = await db
    .from("deal_rescore_jobs")
    .select("id, deal_id, status, result, error, updated_at")
    .eq("id", jobId)
    .maybeSingle();
  if (error) throw new Error(`deal_rescore_jobs: ${error.message}`);
  if (!data) return null;
  const job = data as RescoreJob;
  if (job.status === "running" && Date.now() - new Date(job.updated_at).getTime() > RESCORE_STALE_MS) {
    return { ...job, status: "error", error: "The rescore did not finish (background job lost)" };
  }
  return job;
}

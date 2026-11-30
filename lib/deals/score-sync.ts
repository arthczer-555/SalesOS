// Écriture du score dans HubSpot après chaque rescoring (décision d'Arthur du
// 30/11/2026, question 6(a) du plan de bascule tranchée : "à chaque recalcul").
//
// Avant : seul un call scoré écrivait score_medic_kuna, et un Rescore ou le lot
// bimensuel gardait le score d'une carte synchronisée. Un deal qui avance par
// email ne changeait donc jamais de colonne. Maintenant le Rescore de la fiche,
// "Score all" et le lot de la Batch API rangent le nouveau score dans
// CoachelloHQ PUIS l'écrivent dans HubSpot, par le même point d'écriture gardé
// que le call (writeQualificationScore : réglage hubspot_score_write, journal
// hubspot_write_log, carte ouverte du pipeline Prospection ou Sales, jamais en
// R1 scheduled, rien si la valeur est inchangée). Le workflow [PIPE] 01 de
// Gaëlle range ensuite la carte.
//
// Le call scoré garde son propre chemin (lib/sales-coach/card-flow.ts), qui
// attend une confirmation quand le rapprochement du meeting est incertain.
//
// Module serveur à part : lib/deal-scoring.ts est importé par des composants
// client (scoreBadge), il ne doit pas tirer le module d'écriture HubSpot.

import { persistDealScore, SCORE_MODEL, type ScoreOneDealResult } from "@/lib/deal-scoring";
import { recordScoreHistory, REFUSAL_LABELS, writeQualificationScore, type RefusalReason } from "@/lib/hubspot/deal-writes";

/** manual = Rescore de la fiche ; batch = "Score all" et le lot bimensuel. */
export type RescoreTrigger = "manual" | "batch";

/** Issue de l'écriture HubSpot, renvoyée à la fiche après un Rescore. */
export interface HubspotScoreSync {
  written: boolean;
  score: number;
  reason?: RefusalReason;
  /** Libellé anglais du refus (affiché dans la fiche). */
  label?: string;
}

const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));

/**
 * Range le résultat du scoring dans deal_scores puis écrit le score dans
 * HubSpot. Lève seulement si le rangement en base échoue (comme
 * persistDealScore) ; l'écriture HubSpot ne lève jamais, son issue est
 * renvoyée (null si le score n'est pas un nombre).
 */
export async function persistAndSyncDealScore(
  dealId: string,
  result: ScoreOneDealResult,
  opts: { trigger: RescoreTrigger; actor: string | null },
): Promise<HubspotScoreSync | null> {
  await persistDealScore(dealId, result, { trigger: opts.trigger });

  if (typeof result.total !== "number" || !Number.isFinite(result.total)) return null;
  const score = Math.round(result.total);
  try {
    const res = await writeQualificationScore({
      dealId,
      score,
      via: opts.trigger === "manual" ? "rescore" : "score_batch",
      actor: opts.actor,
      matchSure: true, // le deal scoré est le sujet du calcul, aucun meeting à rapprocher
    });
    if (!res.ok && (res.reason === "hubspot_error" || res.reason === "journal_unavailable")) {
      console.error(`[score-sync] score ${dealId} not written:`, res.detail ?? res.reason);
    }
    await recordScoreHistory({
      dealId,
      score,
      scoreModel: SCORE_MODEL,
      triggeredBy: opts.trigger === "manual" ? "manual" : "cron",
      hubspotWritten: res.ok,
      detail: res.ok ? null : { refused: res.reason },
    });
    return res.ok ? { written: true, score } : { written: false, score, reason: res.reason, label: REFUSAL_LABELS[res.reason] };
  } catch (e) {
    console.error(`[score-sync] score ${dealId} sync failed:`, errMsg(e));
    return { written: false, score, reason: "hubspot_error", label: REFUSAL_LABELS.hubspot_error };
  }
}

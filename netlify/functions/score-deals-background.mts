import type { Config } from "@netlify/functions";
import { loadCutoverState } from "../../lib/hubspot/cutover";
import { submitScoringBatch } from "../../lib/deals/score-batch";

/**
 * Scoring de masse des deals, 1er et 15 du mois (lib/deals/score-batch.ts) :
 * choisit les deals qui ont bougé depuis leur dernier score et envoie un lot à
 * la Batch API (-50 %). Pas d'appel IA ici, seulement la construction des
 * requêtes : quelques minutes, loin de la limite de 15 min (avant le 30/11, les
 * appels directs la dépassaient et Netlify relançait tout deux fois).
 * Les résultats sont lus par score-deals-results-scheduled / -background ; la
 * pipeline review des AE part le jour ouvré suivant (pipeline-review-scheduled).
 */
export default async () => {
  // Bascule HubSpot du 30/11 : le réglage scoring_cron = skip suspend le cron
  // pendant la migration des pipelines. Réglage illisible = on suspend aussi
  // (rien ne doit écrire en masse sans contrôle).
  try {
    const cutover = await loadCutoverState();
    if (cutover.values.scoring_cron === "skip") {
      console.log("[score-deals-bg] skipped: scoring_cron = skip");
      return;
    }
  } catch (e) {
    console.error("[score-deals-bg] skipped: cutover settings unreadable:", e instanceof Error ? e.message : e);
    return;
  }

  try {
    const res = await submitScoringBatch();
    console.log("[score-deals-bg]", JSON.stringify(res));
  } catch (e) {
    console.error("[score-deals-bg] fatal:", e instanceof Error ? e.message : e);
  }
};

export const config: Config = {
  schedule: "0 22 1,15 * *", // 1er et 15 de chaque mois, 22h UTC (~toutes les 2 semaines)
};

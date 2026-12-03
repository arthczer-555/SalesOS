// Lecture des résultats du lot de scoring (lib/deals/score-batch.ts), réveillée
// par score-deals-results-scheduled tant qu'un lot attend. Lot terminé : chaque
// score est persisté comme "Score all". La pipeline review des AE part ensuite,
// le jour ouvré suivant à 9h (pipeline-review-scheduled), pas d'ici.
import { processScoringBatch } from "../../lib/deals/score-batch";
import { loadCutoverState } from "../../lib/hubspot/cutover";

export const config = { type: "background" };

export default async (req: Request) => {
  const internalSecret = process.env.INTERNAL_SECRET;
  if (!internalSecret || req.headers.get("x-internal-secret") !== internalSecret) {
    console.error("[score-deals-results-bg] unauthorized");
    return;
  }

  try {
    const cutover = await loadCutoverState();
    if (cutover.values.scoring_cron === "skip") {
      console.log("[score-deals-results-bg] skipped: scoring_cron = skip");
      return;
    }
  } catch (e) {
    console.error("[score-deals-results-bg] skipped: cutover settings unreadable:", e instanceof Error ? e.message : e);
    return;
  }

  try {
    const res = await processScoringBatch();
    console.log("[score-deals-results-bg]", JSON.stringify(res));
  } catch (e) {
    console.error("[score-deals-results-bg] failed:", e instanceof Error ? e.message : e);
  }
};

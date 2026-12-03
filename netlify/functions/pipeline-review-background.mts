// Envoi de la pipeline review aux AE, réveillé par pipeline-review-scheduled.
// Réglage et échéance relus ici : la fonction n'envoie rien hors créneau, même
// appelée à la main.
import { loadCutoverState } from "../../lib/hubspot/cutover";
import { pendingReviewRunDate, sendPipelineReviews } from "../../lib/deals/pipeline-review-send";

export const config = { type: "background" };

export default async (req: Request) => {
  const internalSecret = process.env.INTERNAL_SECRET;
  if (!internalSecret || req.headers.get("x-internal-secret") !== internalSecret) {
    console.error("[pipeline-review-bg] unauthorized");
    return;
  }
  try {
    const mode = (await loadCutoverState()).values.pipeline_review;
    if (mode === "off") return;
    const runDate = await pendingReviewRunDate();
    if (!runDate) return;
    const res = await sendPipelineReviews({ mode, runDate });
    console.log("[pipeline-review-bg]", JSON.stringify(res));
  } catch (e) {
    console.error("[pipeline-review-bg] failed:", e instanceof Error ? e.message : e);
  }
};

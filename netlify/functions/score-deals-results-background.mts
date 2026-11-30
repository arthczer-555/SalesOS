// Lecture des résultats du lot de scoring (lib/deals/score-batch.ts), réveillée
// par score-deals-results-scheduled tant qu'un lot attend. Lot terminé : chaque
// score est persisté comme "Score all", puis le digest AE et le récap #11
// partent si le réglage scoring_digest est sur on (off par défaut : le digest
// ne partait plus depuis le 01/11 et doit être refondu).
import { processScoringBatch } from "../../lib/deals/score-batch";
import { loadCutoverState } from "../../lib/hubspot/cutover";

export const config = { type: "background" };

export default async (req: Request) => {
  const internalSecret = process.env.INTERNAL_SECRET;
  if (!internalSecret || req.headers.get("x-internal-secret") !== internalSecret) {
    console.error("[score-deals-results-bg] unauthorized");
    return;
  }

  let digest = false;
  try {
    const cutover = await loadCutoverState();
    if (cutover.values.scoring_cron === "skip") {
      console.log("[score-deals-results-bg] skipped: scoring_cron = skip");
      return;
    }
    digest = cutover.values.scoring_digest === "on";
  } catch (e) {
    console.error("[score-deals-results-bg] skipped: cutover settings unreadable:", e instanceof Error ? e.message : e);
    return;
  }

  let processed = false;
  try {
    const res = await processScoringBatch();
    console.log("[score-deals-results-bg]", JSON.stringify(res));
    processed = res.status === "processed";
  } catch (e) {
    console.error("[score-deals-results-bg] failed:", e instanceof Error ? e.message : e);
    return;
  }
  if (!processed) return;
  if (!digest) {
    console.log("[score-deals-results-bg] digest not sent: scoring_digest = off");
    return;
  }

  const siteUrl = process.env.URL || process.env.SITE_URL;
  const cronSecret = process.env.CRON_SECRET;
  if (!siteUrl || !cronSecret) {
    console.error("[score-deals-results-bg] digest not sent: missing URL or CRON_SECRET");
    return;
  }
  // Blocs séparés : un échec du digest n'empêche pas le récap, et inversement.
  for (const path of ["/api/deals/ae-digest", "/api/deals/scoring-recap"]) {
    try {
      const r = await fetch(`${siteUrl}${path}`, {
        method: "POST",
        headers: { "X-Cron-Secret": cronSecret, "Content-Type": "application/json" },
        body: "{}",
      });
      const data = await r.json().catch(() => null);
      console.log(`[score-deals-results-bg] ${path}:`, r.status, data);
    } catch (e) {
      console.error(`[score-deals-results-bg] ${path} failed:`, e);
    }
  }
};

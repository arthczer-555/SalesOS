import type { Config } from "@netlify/functions";
import { hasPendingScoringBatch } from "../../lib/deals/score-batch";

/**
 * Toutes les 15 min : si un lot de scoring attend ses résultats (envoyé par
 * score-deals-background), réveille score-deals-results-background, qui les lit
 * quand le lot est terminé. Sinon, une lecture en base et rien d'autre.
 */
export default async () => {
  const siteUrl = process.env.URL || process.env.SITE_URL;
  const secret = process.env.INTERNAL_SECRET;
  if (!siteUrl || !secret) {
    console.error("[score-deals-results] missing URL or INTERNAL_SECRET");
    return;
  }
  try {
    if (!(await hasPendingScoringBatch())) return;
    await fetch(`${siteUrl}/.netlify/functions/score-deals-results-background`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-internal-secret": secret },
      body: "{}",
      signal: AbortSignal.timeout(3000),
    }).catch(() => null);
    console.log("[score-deals-results] pending batch: results reader dispatched");
  } catch (e) {
    console.error("[score-deals-results] failed:", e instanceof Error ? e.message : e);
  }
};

export const config: Config = {
  schedule: "*/15 * * * *",
};

import type { Config } from "@netlify/functions";
import { loadCutoverState } from "../../lib/hubspot/cutover";
import { pendingReviewRunDate } from "../../lib/deals/pipeline-review-send";

/**
 * Pipeline review des AE (lib/deals/pipeline-review-send.ts) : part le premier
 * jour ouvré après le scoring de masse, à 9h Paris. Le cron tourne de 7h à 9h30
 * UTC pour couvrir l'heure d'été et d'hiver et réessayer ; la fenêtre 9h-11h
 * Paris est vérifiée en code, et chaque envoi est réservé avant de partir (un
 * commercial n'est jamais écrit deux fois). Réglage pipeline_review : off = rien.
 */
export default async () => {
  const siteUrl = process.env.URL || process.env.SITE_URL;
  const secret = process.env.INTERNAL_SECRET;
  if (!siteUrl || !secret) {
    console.error("[pipeline-review] missing URL or INTERNAL_SECRET");
    return;
  }
  try {
    if ((await loadCutoverState()).values.pipeline_review === "off") return;
    if (!(await pendingReviewRunDate())) return;
    await fetch(`${siteUrl}/.netlify/functions/pipeline-review-background`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-internal-secret": secret },
      body: "{}",
      signal: AbortSignal.timeout(8000),
    });
  } catch (e) {
    console.error("[pipeline-review] failed:", e instanceof Error ? e.message : e);
  }
};

export const config: Config = {
  schedule: "0,30 7-9 * * 1-5",
};

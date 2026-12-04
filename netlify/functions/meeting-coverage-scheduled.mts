import type { Config } from "@netlify/functions";

/**
 * Chaque lundi à 07:00 UTC (8h Paris l'hiver) : récap "couverture meetings
 * Claap <-> cartes HubSpot" en DM à Arthur (lib/sales-coach/coverage.ts) :
 * meetings sans carte, meetings sur une carte déjà perdue, R1 passés sans
 * meeting Claap, analyses à relancer. Le travail tourne dans
 * meeting-coverage-background.
 */
export default async () => {
  const siteUrl = process.env.URL || process.env.SITE_URL;
  const secret = process.env.INTERNAL_SECRET;
  if (!siteUrl || !secret) {
    console.error("[meeting-coverage] missing URL or INTERNAL_SECRET");
    return;
  }
  try {
    await fetch(`${siteUrl}/.netlify/functions/meeting-coverage-background`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-internal-secret": secret },
      body: "{}",
      signal: AbortSignal.timeout(5000),
    });
    console.log("[meeting-coverage] report dispatched");
  } catch (e) {
    console.error("[meeting-coverage] dispatch failed:", e instanceof Error ? e.message : e);
  }
};

export const config: Config = {
  schedule: "0 7 * * 1",
};

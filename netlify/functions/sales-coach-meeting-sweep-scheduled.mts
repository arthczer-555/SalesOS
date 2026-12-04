import type { Config } from "@netlify/functions";

/**
 * Chaque matin à 05:00 UTC : les meetings Claap restés sans carte HubSpot
 * (30 derniers jours) sont revérifiés en exact, sans IA ni message
 * (lib/sales-coach/no-deal.ts, sweepAwaitingMeetings). Rattrape les cartes
 * créées après le meeting. Le travail tourne dans
 * sales-coach-no-deal-background (kind "sweep", 15 min max).
 */
export default async () => {
  const siteUrl = process.env.URL || process.env.SITE_URL;
  const secret = process.env.INTERNAL_SECRET;
  if (!siteUrl || !secret) {
    console.error("[sales-coach-meeting-sweep] missing URL or INTERNAL_SECRET");
    return;
  }
  try {
    await fetch(`${siteUrl}/.netlify/functions/sales-coach-no-deal-background`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-internal-secret": secret },
      body: JSON.stringify({ kind: "sweep" }),
      signal: AbortSignal.timeout(5000),
    });
    console.log("[sales-coach-meeting-sweep] sweep dispatched");
  } catch (e) {
    console.error("[sales-coach-meeting-sweep] dispatch failed:", e instanceof Error ? e.message : e);
  }
};

export const config: Config = {
  schedule: "0 5 * * *",
};

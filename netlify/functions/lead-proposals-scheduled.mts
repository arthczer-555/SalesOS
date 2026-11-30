import type { Config } from "@netlify/functions";
import { runLeadMaintenance } from "../../lib/leads/slack-flow/maintenance";

/**
 * Validation des leads dans le fil, toutes les 15 min : relance de ce qui est
 * bloqué, rattrapage des posts de #1a manqués, lecture de secours des fils
 * ouverts, rappel à Quentin après 24 h sans owner. Travail léger : le
 * traitement lui-même part dans lead-proposal-background. Réglage
 * lead_slack_validation à off : rien.
 */
export default async () => {
  const siteUrl = process.env.URL || process.env.SITE_URL;
  const secret = process.env.INTERNAL_SECRET;
  if (!siteUrl || !secret) {
    console.error("[lead-proposals] missing URL or INTERNAL_SECRET");
    return;
  }
  const dispatch = async (id: string) => {
    await fetch(`${siteUrl}/.netlify/functions/lead-proposal-background`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-internal-secret": secret },
      body: JSON.stringify({ id }),
      signal: AbortSignal.timeout(3000),
    }).catch(() => null);
  };
  try {
    const res = await runLeadMaintenance(dispatch);
    if (Object.values(res).some((n) => n > 0)) console.log("[lead-proposals]", JSON.stringify(res));
  } catch (e) {
    console.error("[lead-proposals] failed:", e instanceof Error ? e.message : e);
  }
};

export const config: Config = {
  schedule: "*/15 * * * *",
};

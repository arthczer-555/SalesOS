import type { Config } from "@netlify/functions";
import { runLostAlerts } from "../../lib/deals/lost-alert";

/**
 * Alerte #15-closed-lost (lib/deals/lost-alert.ts), toutes les 10 min : une lecture
 * HubSpot et quelques messages Slack. L'analyse IA tourne à part, dans la
 * fonction de fond du bouton "Analyze the loss". Réglage deal_lost_post à off : rien.
 */
export default async () => {
  const siteUrl = process.env.URL || process.env.SITE_URL;
  const secret = process.env.INTERNAL_SECRET;
  const startAnalysis = siteUrl && secret
    ? async (dealId: string) => {
        const res = await fetch(`${siteUrl}/.netlify/functions/deals-loss-analyze-background`, {
          method: "POST",
          headers: { "Content-Type": "application/json", "x-internal-secret": secret },
          body: JSON.stringify({ dealId, userId: null }),
          signal: AbortSignal.timeout(8000),
        });
        if (!res.ok && res.status !== 202) throw new Error(`loss analysis not started (HTTP ${res.status})`);
      }
    : undefined;
  try {
    const res = await runLostAlerts({ startAnalysis });
    if (res.posted || res.grouped || res.testCards || res.analysesStarted || res.errors.length) console.log("[lost-alert]", JSON.stringify(res));
  } catch (e) {
    console.error("[lost-alert] failed:", e instanceof Error ? e.message : e);
  }
};

export const config: Config = {
  schedule: "*/10 * * * *",
};

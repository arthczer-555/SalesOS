import type { Config } from "@netlify/functions";

/**
 * Bilan mensuel de la consommation Claude, le 1er de chaque mois à 07:00 UTC
 * (8h Paris l'hiver) : DM Slack à Arthur avec le coût du mois précédent par
 * feature, par appel et par personne (lib/usage/monthly-slack.ts).
 *
 * Quelques secondes de travail (lecture paginée de usage_logs) : pas de
 * background function.
 */
export default async () => {
  const siteUrl = process.env.URL || process.env.SITE_URL;
  const cronSecret = process.env.CRON_SECRET;
  if (!siteUrl || !cronSecret) {
    console.error("[usage-report] missing URL/SITE_URL or CRON_SECRET");
    return;
  }

  const t0 = Date.now();
  try {
    const res = await fetch(`${siteUrl}/api/usage/monthly-report`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${cronSecret}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({}),
    });
    const text = await res.text();
    if (!res.ok) {
      console.error(`[usage-report] HTTP ${res.status}:`, text.slice(0, 500));
      return;
    }
    console.log(`[usage-report] done in ${Date.now() - t0}ms: ${text.slice(0, 200)}`);
  } catch (e) {
    console.error("[usage-report] fatal:", e instanceof Error ? e.message : e);
  }
};

export const config: Config = {
  schedule: "0 7 1 * *", // le 1er de chaque mois à 07:00 UTC
};

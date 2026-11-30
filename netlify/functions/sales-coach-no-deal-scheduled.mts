import type { Config } from "@netlify/functions";
import { listAlertedToRecheck, listDueNoDealChecks } from "../../lib/sales-coach/no-deal";

/**
 * Meetings Claap sans carte HubSpot, toutes les 15 min : décisions dues
 * (webhook + 30 min) et revérification horaire des meetings déjà signalés.
 * Travail léger : chaque ligne part dans sales-coach-no-deal-background.
 */
export default async () => {
  const siteUrl = process.env.URL || process.env.SITE_URL;
  const secret = process.env.INTERNAL_SECRET;
  if (!siteUrl || !secret) {
    console.error("[sales-coach-no-deal] missing URL or INTERNAL_SECRET");
    return;
  }
  const dispatch = async (id: string, kind: "decide" | "recheck") => {
    await fetch(`${siteUrl}/.netlify/functions/sales-coach-no-deal-background`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-internal-secret": secret },
      body: JSON.stringify({ id, kind }),
      signal: AbortSignal.timeout(3000),
    }).catch(() => null);
  };
  try {
    const [due, recheck] = await Promise.all([listDueNoDealChecks(), listAlertedToRecheck()]);
    for (const id of due) await dispatch(id, "decide");
    for (const id of recheck) await dispatch(id, "recheck");
    if (due.length || recheck.length) console.log(`[sales-coach-no-deal] dispatched ${due.length} decision(s), ${recheck.length} recheck(s)`);
  } catch (e) {
    console.error("[sales-coach-no-deal] failed:", e instanceof Error ? e.message : e);
  }
};

export const config: Config = {
  schedule: "*/15 * * * *",
};

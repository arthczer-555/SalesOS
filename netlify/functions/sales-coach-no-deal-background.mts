// Meeting Claap sans carte HubSpot (lib/sales-coach/no-deal.ts) : décision à
// l'échéance (kind "decide") ou revérification après un DM (kind "recheck").
// Déclenchée par sales-coach-no-deal-scheduled.
import { processNoDealCheck, recheckAlertedNoDeal } from "../../lib/sales-coach/no-deal";

export const config = { type: "background" };

export default async (req: Request) => {
  const internalSecret = process.env.INTERNAL_SECRET;
  if (!internalSecret || req.headers.get("x-internal-secret") !== internalSecret) {
    console.error("[sales-coach-no-deal-bg] unauthorized");
    return;
  }
  let body: { id?: string; kind?: "decide" | "recheck" };
  try {
    body = (await req.json()) as { id?: string; kind?: "decide" | "recheck" };
  } catch {
    console.error("[sales-coach-no-deal-bg] invalid JSON body");
    return;
  }
  if (!body.id) {
    console.error("[sales-coach-no-deal-bg] missing id");
    return;
  }
  const origin = process.env.URL || process.env.SITE_URL || null;
  try {
    const res = body.kind === "recheck" ? await recheckAlertedNoDeal(body.id, origin) : await processNoDealCheck(body.id, origin);
    console.log(`[sales-coach-no-deal-bg] ${body.kind ?? "decide"} ${body.id}: ${res.status}${res.reason ? ` (${res.reason})` : ""}`);
  } catch (e) {
    console.error(`[sales-coach-no-deal-bg] ${body.id} failed:`, e instanceof Error ? e.message : e);
  }
};

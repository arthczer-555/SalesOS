// Meeting Claap sans carte HubSpot (lib/sales-coach/no-deal.ts) : décision à
// l'échéance (kind "decide"), revérification après un DM (kind "recheck"),
// ou balayage quotidien de tous les meetings en attente (kind "sweep", sans id).
// Déclenchée par sales-coach-no-deal-scheduled et sales-coach-meeting-sweep-scheduled.
import { processNoDealCheck, recheckAlertedNoDeal, sweepAwaitingMeetings } from "../../lib/sales-coach/no-deal";

export const config = { type: "background" };

type Kind = "decide" | "recheck" | "sweep";

export default async (req: Request) => {
  const internalSecret = process.env.INTERNAL_SECRET;
  if (!internalSecret || req.headers.get("x-internal-secret") !== internalSecret) {
    console.error("[sales-coach-no-deal-bg] unauthorized");
    return;
  }
  let body: { id?: string; kind?: Kind };
  try {
    body = (await req.json()) as { id?: string; kind?: Kind };
  } catch {
    console.error("[sales-coach-no-deal-bg] invalid JSON body");
    return;
  }
  const origin = process.env.URL || process.env.SITE_URL || null;
  if (body.kind === "sweep") {
    try {
      const res = await sweepAwaitingMeetings(origin);
      console.log(`[sales-coach-no-deal-bg] sweep: ${res.checked} awaiting meeting(s) checked, ${res.linked.length} linked${res.errors ? `, ${res.errors} error(s)` : ""}`);
    } catch (e) {
      console.error("[sales-coach-no-deal-bg] sweep failed:", e instanceof Error ? e.message : e);
    }
    return;
  }
  if (!body.id) {
    console.error("[sales-coach-no-deal-bg] missing id");
    return;
  }
  try {
    const res = body.kind === "recheck" ? await recheckAlertedNoDeal(body.id, origin) : await processNoDealCheck(body.id, origin);
    console.log(`[sales-coach-no-deal-bg] ${body.kind ?? "decide"} ${body.id}: ${res.status}${res.reason ? ` (${res.reason})` : ""}`);
  } catch (e) {
    console.error(`[sales-coach-no-deal-bg] ${body.id} failed:`, e instanceof Error ? e.message : e);
  }
};

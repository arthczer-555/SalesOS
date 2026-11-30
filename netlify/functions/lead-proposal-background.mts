// Traitement de fond d'une proposition de lead (#1a-new-incoming-leads) :
// analyse, proposition dans le fil, réponses de Quentin, ❌. Déclenchée par
// app/api/slack/events/route.ts (qui répond à Slack en moins de 3 s) et par
// lead-proposals-scheduled.
import { processLeadProposal } from "../../lib/leads/slack-flow/process";

export const config = { type: "background" };

export default async (req: Request) => {
  const internalSecret = process.env.INTERNAL_SECRET;
  if (!internalSecret || req.headers.get("x-internal-secret") !== internalSecret) {
    console.error("[lead-proposal-bg] unauthorized");
    return;
  }
  let body: { id?: string };
  try {
    body = (await req.json()) as { id?: string };
  } catch {
    console.error("[lead-proposal-bg] invalid JSON body");
    return;
  }
  if (!body.id) {
    console.error("[lead-proposal-bg] missing id");
    return;
  }
  try {
    await processLeadProposal(body.id);
  } catch (e) {
    console.error(`[lead-proposal-bg] ${body.id} failed:`, e instanceof Error ? e.message : e);
  }
};

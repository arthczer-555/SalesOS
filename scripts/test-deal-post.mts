/**
 * Banc de test des cartes créées à la main dans HubSpot (webhook deal.creation,
 * bonne pratique du 30/11). Lecture seule par défaut : lit la carte, dit si elle
 * serait annoncée (ou pourquoi pas) et affiche le message Slack. Rien n'est
 * écrit en base ni dans HubSpot.
 *
 *   <dealId> [--mode on|test] [--post]   une carte ; --post envoie le message dans
 *                                        le DM de la personne qui teste
 *   recent [--limit 10] [--mode on|test] les dernières cartes Prospection créées
 *
 * Lancement : node --env-file=.env.local --no-warnings --import ./scripts/ts-hooks/register.mjs scripts/test-deal-post.mts recent
 */
import { hubspotFetch } from "@/lib/hubspot";
import { PIPELINE_IDS } from "@/lib/hubspot/pipeline-model";
import { testUserSlackId } from "@/lib/meetings/config";
import { previewDealPost, type DealPostMode } from "@/lib/meetings/new-cards/process";
import { openDmChannel } from "@/lib/meetings/slack-io";
import { postMessage } from "@/lib/slack/api";

const args = process.argv.slice(2);
const cmd = args[0];
const opt = (name: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};
const mode: DealPostMode = opt("mode") === "test" ? "test" : "on";

async function show(dealId: string, post: boolean) {
  const { skipReason, text, deal } = await previewDealPost(dealId, mode);
  console.log(`\n=== ${dealId} · ${deal?.name ?? "(not found)"} · source ${deal?.objectSource ?? "-"} · created by user ${deal?.createdByUserId ?? "-"}`);
  console.log(skipReason ? `NOT POSTED: ${skipReason}` : `POSTED (${mode === "on" ? "#1y-new-meetings, or your DM for a TEST/DEMO card" : "your DM, preview"})`);
  if (text) console.log(`--- message ---\n${text}`);
  if (post && text) {
    const tester = await testUserSlackId();
    const dm = tester ? await openDmChannel(tester) : null;
    if (!dm) throw new Error("DM of the test user unavailable");
    await postMessage({ channel: dm, text: `:test_tube: Test script · ${skipReason ? `would NOT be posted (${skipReason})` : "message preview"}\n${text}` });
    console.log("-> sent to your DM");
  }
}

if (cmd === "recent") {
  const limit = Math.min(50, Number(opt("limit") ?? 10));
  const res = await hubspotFetch<{ results?: { id: string }[] }>("/crm/v3/objects/deals/search", "POST", {
    filterGroups: [{ filters: [{ propertyName: "pipeline", operator: "EQ", value: PIPELINE_IDS.prospection }] }],
    sorts: [{ propertyName: "createdate", direction: "DESCENDING" }],
    properties: ["dealname"],
    limit,
  });
  for (const d of res.results ?? []) await show(String(d.id), false);
} else if (cmd && /^\d+$/.test(cmd)) {
  await show(cmd, args.includes("--post"));
} else {
  console.log("Usage: <dealId> [--mode on|test] [--post] | recent [--limit 10] [--mode on|test]");
}

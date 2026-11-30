// Aperçu de la décision "meeting Claap sans carte" (lib/sales-coach/no-deal.ts),
// SANS effet : aucune écriture, aucun rattachement, aucun message Slack.
//
// Usage :
//   node --env-file=.env.local --no-warnings --import ./scripts/ts-hooks/register.mjs scripts/test-no-deal.mts <analysisId> [...]
//   ... scripts/test-no-deal.mts --recent [jours=60] [--skip-resolve]
// --recent rejoue les meetings en awaiting_manual_deal des N derniers jours.
// --skip-resolve saute le rapprochement HubSpot (juge seul).

import { db } from "@/lib/db";
import { previewNoDealDecision } from "@/lib/sales-coach/no-deal";

const args = process.argv.slice(2);
const skipResolve = args.includes("--skip-resolve");
let ids = args.filter((a) => !a.startsWith("--") && !/^\d+$/.test(a));
if (args.includes("--recent")) {
  const days = Number(args.find((a) => /^\d+$/.test(a)) ?? 60);
  const { data, error } = await db
    .from("sales_coach_analyses")
    .select("id")
    .eq("status", "awaiting_manual_deal")
    .gte("created_at", new Date(Date.now() - days * 86_400_000).toISOString())
    .order("created_at", { ascending: false });
  if (error) throw new Error(error.message);
  ids = (data ?? []).map((r) => r.id as string);
}
if (!ids.length) {
  console.log("Usage: scripts/test-no-deal.mts <analysisId> [...] | --recent [days] [--skip-resolve]");
  process.exit(1);
}

const tally: Record<string, number> = {};
for (const id of ids) {
  try {
    const p = await previewNoDealDecision(id, { skipResolve });
    tally[p.decision] = (tally[p.decision] ?? 0) + 1;
    const ai = p.judged ? ` | AI: ${p.judged.verdict}${p.judged.certain ? "" : " (unsure)"}${p.judged.company ? ` · ${p.judged.company}` : ""} · ${p.judged.reasoning}` : "";
    console.log(`${p.decision.toUpperCase().padEnd(10)} ${(p.title ?? "?").slice(0, 60).padEnd(60)} | ${p.reason}${ai}`);
    if (p.decision === "alert") console.log(`           -> ${p.recipients?.join(", ")}\n${p.text?.split("\n").map((l) => `           ${l}`).join("\n")}`);
  } catch (e) {
    tally.error = (tally.error ?? 0) + 1;
    console.log(`ERROR      ${id}: ${e instanceof Error ? e.message : e}`);
  }
}
console.log("\n", tally);

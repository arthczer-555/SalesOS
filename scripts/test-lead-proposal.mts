/**
 * Banc de test de la validation des leads dans le fil (#1a-new-incoming-leads).
 *
 *   replay [--days 45]          LECTURE SEULE : rejoue les posts récents de #1a, affiche
 *                               le tri (formulaire avec email seul = ignoré, vraie demande,
 *                               texte libre) et le message que le bot posterait, à partir
 *                               de l'analyse déjà en base (aucun appel IA, rien d'écrit).
 *   simulate --text "..."       LECTURE SEULE : tri d'un texte de post.
 *   mirror --ts <slack_ts>      ÉCRIT : crée une proposition de TEST pour un lead existant
 *                               et la traite sur place (analyse IA si besoin, message dans
 *                               le DM d'Arthur). Réglage lead_slack_validation = test et
 *                               migration lead_slack_proposals.sql appliquée. Taguer un owner
 *                               dans ce DM crée une tâche de TEST sur le contact de test.
 *
 * Lancement : node --env-file=.env.local --no-warnings --import ./scripts/ts-hooks/register.mjs scripts/test-lead-proposal.mts replay
 */
import { db } from "@/lib/db";
import { classifyLeadPost } from "@/lib/leads/slack-flow/classify";
import { LEADS_CHANNEL_ID, findValidator, flowMode } from "@/lib/leads/slack-flow/config";
import { createProposalForPost } from "@/lib/leads/slack-flow/ingest";
import { processLeadProposal } from "@/lib/leads/slack-flow/process";
import { buildProposal, renderProposal } from "@/lib/leads/slack-flow/proposal";
import { findByMessage } from "@/lib/leads/slack-flow/store";
import type { LeadAnalysis } from "@/lib/marketing-types";
import { loadRoster } from "@/lib/meetings/roster";
import { fetchLeadMessagesPage, resolveLeadsChannelId, type SlackUser } from "@/lib/slack-leads";

const args = process.argv.slice(2);
const cmd = args[0];
const opt = (name: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};

async function replay(days: number) {
  const channel = (await resolveLeadsChannelId()) ?? LEADS_CHANNEL_ID;
  const roster = await loadRoster();
  const validator = findValidator(roster);
  console.log(`Validator: ${validator ? `${validator.name} (${validator.slackUserId})` : "NOT FOUND (check LEAD_VALIDATOR_EMAIL / users)"}\n`);
  const oldest = String(Math.floor((Date.now() - days * 86_400_000) / 1000));
  const cache = new Map<string, SlackUser | null>();
  const posts = [];
  let cursor: string | null = null;
  do {
    const page: Awaited<ReturnType<typeof fetchLeadMessagesPage>> = await fetchLeadMessagesPage(channel, oldest, cursor, cache);
    posts.push(...page.messages);
    cursor = page.nextCursor;
  } while (cursor);
  posts.sort((a, b) => Number(a.slack_ts) - Number(b.slack_ts));

  const counts: Record<string, number> = {};
  for (const post of posts) {
    const shape = classifyLeadPost(post.text);
    counts[shape.kind] = (counts[shape.kind] ?? 0) + 1;
    const when = new Date(Number(post.slack_ts) * 1000).toLocaleString("en-GB", { timeZone: "Europe/Paris" });
    console.log(`── ${when} · ${post.author_name ?? "form"} · ${shape.kind}${shape.formTitle ? ` · ${shape.formTitle}` : ""}`);
    if (shape.kind === "email_gate") {
      console.log("   (no proposal: email-only form)\n");
      continue;
    }
    const { data: lead } = await db.from("leads").select("last_analysis_id, validation_status").eq("slack_ts", post.slack_ts).maybeSingle();
    const l = lead as { last_analysis_id: string | null; validation_status: string } | null;
    let analysis: LeadAnalysis | null = null;
    if (l?.last_analysis_id) {
      const { data } = await db.from("lead_analyses").select("*").eq("id", l.last_analysis_id).maybeSingle();
      analysis = (data as LeadAnalysis | null) ?? null;
    }
    if (shape.kind === "free_text" && analysis && !analysis.extracted_email && !analysis.extracted_name && !analysis.extracted_company) {
      console.log("   (no proposal: not a lead according to the analysis)\n");
      continue;
    }
    const p = buildProposal(analysis, {}, shape.formTitle);
    const text = renderProposal(p, { mode: "live", deciderSlackId: validator?.slackUserId ?? null, leadPermalink: post.slack_permalink });
    console.log(`   lead: ${l ? l.validation_status : "not synced"} · analysis: ${analysis ? analysis.status : "none (the bot would run it)"}`);
    console.log(text.split("\n").map((x) => `   │ ${x}`).join("\n"));
    console.log("");
  }
  console.log(`Posts: ${posts.length} · ${Object.entries(counts).map(([k, v]) => `${k}: ${v}`).join(" · ")}`);
}

async function mirror(ts: string) {
  if ((await flowMode()) !== "test") throw new Error("lead_slack_validation must be 'test' (scripts/test-switch.mts set lead_slack_validation test)");
  const existing = await findByMessage(LEADS_CHANNEL_ID, ts);
  if (existing) throw new Error(`A proposal already exists for this post (${existing.id}, ${existing.mode}, ${existing.status})`);
  const row = await createProposalForPost(LEADS_CHANNEL_ID, ts, "test");
  if (!row) throw new Error("Proposal not created (tester DM not found?)");
  console.log(`Proposal ${row.id} created, processing...`);
  await processLeadProposal(row.id);
  const { data } = await db.from("lead_slack_proposals").select("status, skip_reason, error, bot_message_ts").eq("id", row.id).single();
  console.log(JSON.stringify(data, null, 1));
}

if (cmd === "replay") await replay(Number(opt("days") ?? 45));
else if (cmd === "simulate") {
  const text = opt("text") ?? "";
  console.log(JSON.stringify(classifyLeadPost(text.replace(/\\n/g, "\n")), null, 1));
} else if (cmd === "mirror") {
  const ts = opt("ts");
  if (!ts) throw new Error("--ts <slack_ts> required");
  await mirror(ts);
} else {
  console.log("Usage: replay [--days 45] | simulate --text \"...\" | mirror --ts <slack_ts>");
}

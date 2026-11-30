// Traitement de fond d'une proposition (fonction lead-proposal-background).
//
// Sous un bail exclusif (une seule exécution à la fois par proposition) :
// 1. analyse si le lead vient d'arriver : ligne `leads`, tri (formulaire avec
//    email seul = ignoré), analyse IA, proposition postée dans le fil (ou dans
//    le DM de test) en taguant Quentin ;
// 2. événements en file, dans l'ordre des ts Slack (réactions, messages du fil) ;
// 3. bail rendu, puis nouvelle vérification de la file.

import { db } from "@/lib/db";
import { runLeadAnalysis } from "@/lib/lead-analysis";
import { humanizeMentions, mentionsIn, quickAnswer } from "@/lib/meetings/message";
import { loadRoster, memberBySlackId, type TeamMember } from "@/lib/meetings/roster";
import { botReplyInThread, botUserId, replyInThread, updateBotMessage } from "@/lib/meetings/slack-io";
import { postMessage } from "@/lib/slack/api";
import { fetchLeadMessage } from "@/lib/slack-leads";
import { classifyLeadPost } from "./classify";
import { deciderOf, flowMode } from "./config";
import { leadBySlackTs, loadAnalysis, loadLead, refreshProposal, rejectLead, renderContext, validateWithOwner, type FlowContext, type LeadRow } from "./decide";
import { buildProposal, missingText, renderProposal } from "./proposal";
import {
  acquireLease,
  appendLog,
  getProposal,
  markEventProcessed,
  patchProposal,
  pendingEvents,
  releaseLease,
  type ProposalEvent,
} from "./store";
import { interpretThreadMessage } from "./thread";
import type { LeadOverrides, ProposalRow, SkipReason } from "./types";

const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Le message (mentions retirées) n'est qu'une adresse email (Slack l'écrit <mailto:x|x>). */
function soleEmail(text: string): string | null {
  const plain = text.replace(/<mailto:([^|>]+)(?:\|[^>]*)?>/gi, "$1").trim();
  return /^[^\s@<>]+@[^\s@<>]+\.[a-z]{2,}$/i.test(plain) ? plain.toLowerCase() : null;
}

const stripMentions = (text: string) => text.replace(/<@[UW][A-Z0-9]+(?:\|[^>]*)?>/g, " ").replace(/\s+/g, " ").trim();

function namesMap(roster: TeamMember[]): Map<string, string> {
  return new Map(roster.filter((m) => m.slackUserId).map((m) => [m.slackUserId as string, m.name]));
}

async function context(row: Pick<ProposalRow, "mode">): Promise<FlowContext> {
  const roster = await loadRoster();
  const decider = await deciderOf(row, roster);
  if (!decider?.slackUserId) console.warn(`[lead-slack] no decider found for mode ${row.mode} (validator email or tester missing in users)`);
  return { roster, decider };
}

// ── 1. Analyse ─────────────────────────────────────────────────────────────

/** Ligne `leads` du post : celle de la sync si elle existe, sinon recopiée depuis Slack. */
async function ensureLead(row: ProposalRow): Promise<LeadRow | null> {
  if (row.lead_id) return loadLead(row.lead_id);
  let lead = await leadBySlackTs(row.slack_ts);
  if (!lead) {
    const msg = await fetchLeadMessage(row.slack_channel_id, row.slack_ts);
    if (!msg) return null; // post supprimé, ou réponse dans un fil
    const { error } = await db.from("leads").upsert([msg], { onConflict: "slack_ts", ignoreDuplicates: true });
    if (error) throw new Error(`leads upsert failed: ${error.message}`);
    lead = await leadBySlackTs(row.slack_ts);
  }
  if (!lead) return null;
  await patchProposal(row.id, { lead_id: lead.id });
  return lead;
}

async function skip(row: ProposalRow, reason: SkipReason): Promise<ProposalRow> {
  await patchProposal(row.id, { status: "skipped", skip_reason: reason });
  return { ...row, status: "skipped", skip_reason: reason };
}

async function postProposal(row: ProposalRow, text: string): Promise<{ ts: string; threadTs: string }> {
  if (row.bot_message_ts) {
    await updateBotMessage(row, text);
    return { ts: row.bot_message_ts, threadTs: row.thread_ts };
  }
  if (row.source_kind === "mirror") {
    // Copie dans le DM de test : le message du bot est la racine de la conversation.
    const posted = await postMessage({ channel: row.thread_channel, text });
    return { ts: posted.ts, threadTs: posted.ts };
  }
  // Un essai précédent a pu poster puis planter avant d'enregistrer le ts.
  const existing = await botReplyInThread(row.thread_channel, row.thread_ts, await botUserId());
  if (existing) {
    await updateBotMessage({ ...row, bot_message_ts: existing }, text);
    return { ts: existing, threadTs: row.thread_ts };
  }
  const posted = await postMessage({ channel: row.thread_channel, thread_ts: row.thread_ts, text });
  return { ts: posted.ts, threadTs: row.thread_ts };
}

async function analyze(row: ProposalRow, ctx: FlowContext): Promise<ProposalRow> {
  await patchProposal(row.id, { status: "analyzing", attempts: (row.attempts ?? 0) + 1 });
  const lead = await ensureLead(row);
  if (!lead) return skip(row, "not_a_lead");
  const withLead = { ...row, lead_id: lead.id, status: "analyzing" as const };
  // Déjà validé ou rejeté dans le Lead Manager avant que le bot ne passe.
  if (lead.validation_status !== "pending") return skip(withLead, "already_handled");

  const shape = classifyLeadPost(lead.text ?? "");
  if (shape.kind === "email_gate") return skip(withLead, "email_gate");

  // Analyse déjà faite (modal ouvert entre-temps) : reprise, sinon nouvelle analyse IA.
  const existing = lead.analysis_status === "done" || lead.analysis_status === "no_match" ? await loadAnalysis(lead.last_analysis_id) : null;
  const analysis = existing ?? (await runLeadAnalysis(lead.id));
  if (shape.kind === "free_text" && !analysis.extracted_email && !analysis.extracted_name && !analysis.extracted_company) {
    return skip(withLead, "not_a_lead");
  }

  const proposal = buildProposal(analysis, row.overrides ?? {}, shape.formTitle);
  const draft: ProposalRow = { ...withLead, proposal, status: "proposed" };
  const posted = await postProposal(draft, renderProposal(proposal, renderContext(draft, ctx, lead.slack_permalink)));
  const patch: Partial<ProposalRow> = { status: "proposed", proposal, bot_message_ts: posted.ts, thread_ts: posted.threadTs, error: null };
  await patchProposal(row.id, patch);
  return { ...draft, ...patch } as ProposalRow;
}

// ── 2. Événements ──────────────────────────────────────────────────────────

/** Owner retenu lors d'un tag alors qu'il manquait une info. */
function pendingOwner(row: ProposalRow, roster: TeamMember[]): TeamMember | null {
  if (row.status !== "awaiting_info" || !row.pending_owner_user_id) return null;
  return roster.find((m) => m.userId === row.pending_owner_user_id) ?? null;
}

async function saveOverrides(row: ProposalRow, next: LeadOverrides): Promise<ProposalRow> {
  const overrides = { ...(row.overrides ?? {}), ...next };
  await patchProposal(row.id, { overrides });
  return { ...row, overrides };
}

async function handleThreadMessage(row: ProposalRow, ev: ProposalEvent, ctx: FlowContext): Promise<string> {
  const user = ev.slack_user_id;
  const text = String((ev.payload?.text as string | undefined) ?? "").trim();
  if (!user || !text) return "ignored: empty";
  if (!row.bot_message_ts) return "ignored: no proposal posted";

  const author = memberBySlackId(ctx.roster, user);
  const allowed = !!ctx.decider?.slackUserId && user === ctx.decider.slackUserId;
  const entry = { ts: ev.slack_ts ?? "", user: author?.name ?? user, text: text.slice(0, 1000), allowed };
  if (!allowed) {
    await appendLog(row, { ...entry, action: "note (only the validator decides)" });
    return "noted: not allowed";
  }
  if (row.status === "received" || row.status === "analyzing" || row.status === "skipped" || row.status === "creating") {
    await appendLog(row, { ...entry, action: `note (proposal ${row.status})` });
    return `ignored: ${row.status}`;
  }

  // Tag de l'owner : lu en code, jamais par l'IA.
  const bot = await botUserId();
  const mentioned = mentionsIn(text).filter((id) => id !== bot);
  const owners = mentioned.map((id) => memberBySlackId(ctx.roster, id)).filter((m): m is TeamMember => !!m?.hubspotOwnerId);
  const others = mentioned.filter((id) => !owners.some((o) => o.slackUserId === id));
  const rest = stripMentions(text);

  if (owners.length > 1) {
    await appendLog(row, { ...entry, action: "refused: several owners tagged" });
    await replyInThread(row, `Tag a single owner (${owners.map((o) => o.name).join(", ")}?).`);
    return "refused: several owners";
  }
  const owner = owners[0] ?? null;

  // Après validation : seul un tag SEUL réassigne la tâche ("@Mehdi FYI" ne réassigne rien).
  if (row.status === "validated") {
    if (owner && !rest) {
      const next = await appendLog(row, { ...entry, action: `reassign: ${owner.name}` });
      return validateWithOwner(next, owner, user, ctx);
    }
    await appendLog(row, { ...entry, action: "note (already validated)" });
    if (owner && owner.userId !== row.owner_user_id) {
      await replyInThread(row, "Already validated. To reassign the call task, tag the new owner alone in a message.");
    } else if (!owner && rest && quickAnswer(rest) === null && !/^(?:thanks?|merci|top|ok|👍)/i.test(rest)) {
      await replyInThread(row, "Already validated: change it in HubSpot, or tag another owner here to reassign the call task.");
    }
    return "noted: already validated";
  }

  if (!owner && others.length && !rest) {
    const names = others.map((id) => memberBySlackId(ctx.roster, id)?.name ?? `<@${id}>`).join(", ");
    await appendLog(row, { ...entry, action: "refused: tagged person is not a HubSpot owner" });
    await replyInThread(row, `${names}: no HubSpot owner in CoachelloHQ, tag someone who has one.`);
    return "refused: not an owner";
  }

  // Tag seul : validation directe.
  if (owner && !rest) {
    const next = await appendLog(row, { ...entry, action: `validate: ${owner.name}` });
    return validateWithOwner(next, owner, user, ctx);
  }

  // Email seul (avec ou sans tag) : sans IA.
  const email = soleEmail(rest);
  if (email) {
    let next = await appendLog(row, { ...entry, action: `update: contactEmail${owner ? `, validate: ${owner.name}` : ""}` });
    next = await saveOverrides(next, { contactEmail: email });
    const target = owner ?? pendingOwner(next, ctx.roster);
    if (target) return validateWithOwner(next, target, user, ctx);
    const { proposal } = await refreshProposal(next, ctx);
    await replyInThread(next, proposal.missing.length ? `Email saved. Missing: ${missingText(proposal.missing)}.` : "Email saved. Tag the owner here to validate.");
    return "updated: email";
  }

  if (!owner) {
    const quick = quickAnswer(rest);
    if (quick === "no") {
      const next = await appendLog(row, { ...entry, action: "reject" });
      return rejectLead(next, user, ctx);
    }
    if (quick === "yes") {
      const next = await appendLog(row, { ...entry, action: "confirm" });
      const target = pendingOwner(next, ctx.roster);
      if (target) return validateWithOwner(next, target, user, ctx);
      await replyInThread(next, "Tag the owner here to validate (for example @Julie).");
      return "hint: tag the owner";
    }
  }

  // Langage libre : couche IA (corrections, rejet, question).
  const decision = await interpretThreadMessage({
    text: humanizeMentions(text, namesMap(ctx.roster)),
    authorName: author?.name ?? "Quentin",
    leadText: (row.lead_id ? (await loadLead(row.lead_id))?.text : null) ?? "",
    proposal: row.proposal,
    history: row.thread_log ?? [],
  });
  const changed = Object.keys(decision.overrides);
  let next = await appendLog(row, { ...entry, action: `${decision.intent}${changed.length ? `: ${changed.join(", ")}` : ""}${owner ? `, validate: ${owner.name}` : ""}` });

  if (decision.intent === "reject" && !owner) return rejectLead(next, user, ctx);
  if (changed.length) next = await saveOverrides(next, decision.overrides);

  const target = owner ?? (changed.length ? pendingOwner(next, ctx.roster) : null);
  if (target) return validateWithOwner(next, target, user, ctx);

  if (changed.length) {
    const { proposal } = await refreshProposal(next, ctx);
    const still = proposal.missing.length ? ` Missing: ${missingText(proposal.missing)}.` : " Tag the owner here to validate.";
    await replyInThread(next, `${decision.reply || "Updated."}${still}`);
    return `updated: ${changed.join(", ")}`;
  }
  if (decision.intent === "question" && decision.reply) await replyInThread(next, decision.reply);
  return `thread: ${decision.intent}`;
}

async function handleReaction(row: ProposalRow, ev: ProposalEvent, ctx: FlowContext): Promise<string> {
  const answer = ev.payload?.answer === "yes" ? "yes" : ev.payload?.answer === "no" ? "no" : null;
  const user = ev.slack_user_id;
  if (!answer || !user) return "ignored: bad reaction";
  if (!ctx.decider?.slackUserId || user !== ctx.decider.slackUserId) return "ignored: not the validator";
  if (answer === "no") return rejectLead(row, user, ctx);
  // ✅ sans owner : rien à créer tant que personne n'est tagué.
  const target = pendingOwner(row, ctx.roster);
  if (target) return validateWithOwner(row, target, user, ctx);
  if (row.status === "proposed" || row.status === "failed") await replyInThread(row, "Tag the owner here to validate (for example @Julie).");
  return "hint: tag the owner";
}

async function handleEvent(row: ProposalRow, ev: ProposalEvent, ctx: FlowContext): Promise<string> {
  return ev.kind === "reaction" ? handleReaction(row, ev, ctx) : handleThreadMessage(row, ev, ctx);
}

// ── Point d'entrée ─────────────────────────────────────────────────────────

export async function processLeadProposal(id: string): Promise<void> {
  for (let round = 0; round < 3; round++) {
    let row = await acquireLease(id);
    if (!row) return; // une autre exécution travaille déjà sur cette proposition
    try {
      if ((await flowMode()) === "off") {
        console.log(`[lead-slack/${id}] flow off: nothing done`);
        return;
      }
      const ctx = await context(row);
      if (row.status === "received" || row.status === "analyzing") {
        try {
          row = await analyze(row, ctx);
        } catch (e) {
          console.error(`[lead-slack/${id}] analysis failed:`, errMsg(e));
          await patchProposal(id, { status: "received", error: errMsg(e).slice(0, 500) });
          return; // la maintenance relancera
        }
      }
      for (const ev of await pendingEvents(id)) {
        const fresh = (await getProposal(id)) as ProposalRow;
        let result: string;
        try {
          result = await handleEvent(fresh, ev, ctx);
        } catch (e) {
          result = `error: ${errMsg(e)}`;
          console.error(`[lead-slack/${id}] event ${ev.event_key} (${ev.kind}) failed:`, errMsg(e));
        }
        await markEventProcessed(ev.event_key, result);
        console.log(`[lead-slack/${id}] ${ev.kind}: ${result}`);
      }
    } finally {
      await releaseLease(id);
    }
    if (!(await pendingEvents(id)).length) return;
  }
}

// Décisions de Quentin sur un lead : validation (tag de l'owner), rejet, et
// rafraîchissement de la proposition après une correction. La validation passe
// par le même chemin que le modal du Lead Manager (finalizeLeadContactTask) :
// contact + société, tâche d'appel pour l'owner, message qui le tague dans le
// fil, réassignation si le lead était déjà validé.

import { db } from "@/lib/db";
import {
  finalizeLeadContactTask,
  finalizeLeadContactTaskAsTest,
  formatDueParis,
  type FinalizeInput,
  type FinalizeResult,
} from "@/lib/leads/finalize";
import { loadLeadOwner } from "@/lib/leads/owner";
import type { LeadAnalysis } from "@/lib/marketing-types";
import { memberBySlackId, type TeamMember } from "@/lib/meetings/roster";
import { replyInThread, updateBotMessage } from "@/lib/meetings/slack-io";
import { stripEmDashes } from "@/lib/no-em-dash";
import { buildProposal, missingText, renderOutcome, renderProposal, type RenderContext } from "./proposal";
import { patchProposal, transitionStatus } from "./store";
import { OPEN_STATUSES, TAGGABLE_STATUSES, type LeadProposal, type ProposalRow } from "./types";

const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));

export interface FlowContext {
  roster: TeamMember[];
  /** La seule personne qui décide : Quentin, ou Arthur en mode test. null = personne (validateur introuvable). */
  decider: TeamMember | null;
}

export interface LeadRow {
  id: string;
  slack_ts: string;
  slack_channel_id: string | null;
  slack_permalink: string | null;
  last_analysis_id: string | null;
  analysis_status: string | null;
  validation_status: string;
  text: string | null;
}

const LEAD_COLUMNS = "id, slack_ts, slack_channel_id, slack_permalink, last_analysis_id, analysis_status, validation_status, text";

export async function loadLead(leadId: string): Promise<LeadRow | null> {
  const { data, error } = await db.from("leads").select(LEAD_COLUMNS).eq("id", leadId).maybeSingle();
  if (error) throw new Error(`leads read failed: ${error.message}`);
  return (data as LeadRow | null) ?? null;
}

export async function leadBySlackTs(slackTs: string): Promise<LeadRow | null> {
  const { data, error } = await db.from("leads").select(LEAD_COLUMNS).eq("slack_ts", slackTs).maybeSingle();
  if (error) throw new Error(`leads read failed: ${error.message}`);
  return (data as LeadRow | null) ?? null;
}

export async function loadAnalysis(analysisId: string | null): Promise<LeadAnalysis | null> {
  if (!analysisId) return null;
  const { data, error } = await db.from("lead_analyses").select("*").eq("id", analysisId).maybeSingle();
  if (error) throw new Error(`lead_analyses read failed: ${error.message}`);
  return (data as LeadAnalysis | null) ?? null;
}

export function renderContext(row: Pick<ProposalRow, "mode">, ctx: FlowContext, leadPermalink: string | null): RenderContext {
  return { mode: row.mode, deciderSlackId: ctx.decider?.slackUserId ?? null, leadPermalink };
}

/** Proposition recalculée (analyse + corrections du fil), enregistrée, et message du bot mis à jour s'il attend encore une décision. */
export async function refreshProposal(row: ProposalRow, ctx: FlowContext): Promise<{ row: ProposalRow; proposal: LeadProposal; lead: LeadRow }> {
  if (!row.lead_id) throw new Error("proposal without lead");
  const lead = await loadLead(row.lead_id);
  if (!lead) throw new Error(`lead ${row.lead_id} not found`);
  const analysis = await loadAnalysis(lead.last_analysis_id);
  const proposal = buildProposal(analysis, row.overrides ?? {}, row.proposal?.formTitle ?? null);
  await patchProposal(row.id, { proposal });
  const next = { ...row, proposal };
  if (next.bot_message_ts && OPEN_STATUSES.includes(next.status)) {
    await updateBotMessage(next, renderProposal(proposal, renderContext(next, ctx, lead.slack_permalink), next.status === "failed" ? next.error : null));
  }
  return { row: next, proposal, lead };
}

function ownerDisplay(m: TeamMember): string {
  return m.name.split(" ")[0] || m.name;
}

/**
 * Tag d'un owner par Quentin. Info manquante : l'owner est retenu et le bot
 * demande ce qui manque (la réponse qui comble crée aussitôt). Sinon :
 * finalize (vrai lead ou tâche TEST), puis la proposition devient l'issue.
 */
export async function validateWithOwner(row: ProposalRow, owner: TeamMember, actorSlackId: string, ctx: FlowContext): Promise<string> {
  if (!TAGGABLE_STATUSES.includes(row.status)) return `ignored: tag while ${row.status}`;
  if (!owner.hubspotOwnerId) {
    await replyInThread(row, `${owner.name} has no HubSpot owner in CoachelloHQ: tag someone who does.`);
    return "refused: owner without hubspot_owner_id";
  }
  const actor = memberBySlackId(ctx.roster, actorSlackId);
  if (!actor) return "refused: unknown actor";

  const { row: fresh, proposal, lead } = await refreshProposal(row, ctx);
  const rctx = renderContext(fresh, ctx, lead.slack_permalink);

  if (proposal.missing.length && row.status !== "validated") {
    await transitionStatus(row.id, ["proposed", "awaiting_info", "failed", "rejected"], "awaiting_info", { pending_owner_user_id: owner.userId });
    await updateBotMessage(fresh, renderProposal(proposal, rctx));
    await replyInThread(fresh, stripEmDashes(`Got it for ${ownerDisplay(owner)}. Missing: ${missingText(proposal.missing)}. Reply here with it and it's created.`));
    return `awaiting info: ${proposal.missing.join(", ")}`;
  }
  if (!proposal.analysisId || !proposal.contactEmail || !proposal.companyName) {
    await replyInThread(fresh, "This lead is not analyzed yet: try again in a minute, or validate it in CoachelloHQ (Marketing › Leads).");
    return "refused: no analysis";
  }

  const claimed = await transitionStatus(row.id, TAGGABLE_STATUSES, "creating", { error: null });
  if (!claimed) return "ignored: already being processed";

  const ownerLookup = await loadLeadOwner(owner.userId);
  if (!ownerLookup.ok) {
    await patchProposal(row.id, { status: row.status });
    await replyInThread(fresh, stripEmDashes(`${owner.name}: ${ownerLookup.error}`));
    return `refused: ${ownerLookup.error}`;
  }

  const input: FinalizeInput = {
    leadId: lead.id,
    analysisId: proposal.analysisId,
    validatedBy: { id: actor.userId, email: actor.email, slackUserId: actor.slackUserId, name: actor.name, hubspotOwnerId: actor.hubspotOwnerId },
    owner: ownerLookup.owner,
    companyName: proposal.companyName,
    contactName: proposal.contactName ?? "",
    contactEmail: proposal.contactEmail,
    dealName: proposal.companyName,
    origin: proposal.origin,
    offerTypes: proposal.offerTypes,
    referringPartner: proposal.referringPartner,
    saleType: proposal.saleType,
    marketingChannel: proposal.marketingChannel,
    linkDealId: null,
    slackChannelId: lead.slack_channel_id,
    slackTs: lead.slack_ts,
    slackPermalink: lead.slack_permalink,
    leadText: lead.text,
  };

  let result: FinalizeResult;
  try {
    result = await (fresh.mode === "test" ? finalizeLeadContactTaskAsTest(input) : finalizeLeadContactTask(input));
  } catch (e) {
    result = { ok: false, status: 500, error: errMsg(e) };
  }

  if (!result.ok) {
    const error = result.error.slice(0, 300);
    console.error(`[lead-slack/${row.id}] finalize failed:`, result.error);
    // Réassignation ratée : le lead reste validé avec sa tâche, seul l'échec est dit.
    if (row.status === "validated") {
      await patchProposal(row.id, { status: "validated" });
      await replyInThread(fresh, stripEmDashes(`Not reassigned to ${ownerDisplay(owner)}: ${error}.`));
      return `failed reassignment: ${error}`;
    }
    await patchProposal(row.id, { status: "failed", error });
    await updateBotMessage(fresh, renderProposal(proposal, rctx, error));
    return `failed: ${error}`;
  }
  if (result.warnings.length) console.warn(`[lead-slack/${row.id}] finalize warnings:`, result.warnings.join(" | "));

  await patchProposal(row.id, {
    status: "validated",
    owner_user_id: owner.userId,
    hubspot_task_id: result.taskId,
    hubspot_contact_id: result.contactId,
    decided_by_slack_id: actorSlackId,
    decided_at: new Date().toISOString(),
    pending_owner_user_id: null,
    error: null,
  });
  const due = result.taskDueAt ? formatDueParis(new Date(result.taskDueAt)) : null;
  await updateBotMessage(fresh, renderOutcome(proposal, { kind: "validated", actorSlackId, ownerName: ownerDisplay(owner), due, contactId: result.contactId, test: result.test, reassigned: !!result.reassigned }));
  if (result.reused) await replyInThread(fresh, stripEmDashes(`Already validated: the call task stays with ${ownerDisplay(owner)}.`));
  return result.test ? "validated: TEST task" : result.reassigned ? "validated: task reassigned" : result.reused ? "validated: task kept" : "validated";
}

/** ❌ ou "reject" de Quentin : le lead est rejeté (comme Reject dans le Lead Manager). */
export async function rejectLead(row: ProposalRow, actorSlackId: string, ctx: FlowContext): Promise<string> {
  if (row.status === "validated") {
    await replyInThread(row, "Already validated: the contact and the call task exist in HubSpot. Close the task there if needed.");
    return "refused: reject after validation";
  }
  const done = await transitionStatus(row.id, ["proposed", "awaiting_info", "failed"], "rejected", {
    decided_by_slack_id: actorSlackId,
    decided_at: new Date().toISOString(),
    pending_owner_user_id: null,
  });
  if (!done) return `ignored: reject while ${row.status}`;
  // Mode test : le vrai lead n'est jamais touché.
  if (done.mode === "live" && done.lead_id) {
    const actor = memberBySlackId(ctx.roster, actorSlackId);
    const { error } = await db
      .from("leads")
      .update({ validation_status: "rejected", validated_by: actor?.userId ?? null, validated_at: new Date().toISOString() })
      .eq("id", done.lead_id)
      .neq("validation_status", "validated");
    if (error) console.warn(`[lead-slack/${row.id}] lead not marked rejected:`, error.message);
  }
  await updateBotMessage(done, renderOutcome(done.proposal, { kind: "rejected", actorSlackId }));
  return "rejected";
}

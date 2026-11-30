// Décision prise dans le Lead Manager (modal Validate, bouton Reject) alors
// qu'une proposition du bot existe dans le fil du lead : la proposition est
// close et son message dit ce qui a été fait, pour que Quentin ne valide pas
// une seconde fois. Jamais bloquant pour la route qui appelle.

import { updateBotMessage } from "@/lib/meetings/slack-io";
import { renderOutcome } from "./proposal";
import { findByLead, transitionStatus } from "./store";
import type { ProposalStatus } from "./types";

export type WebDecision =
  | { kind: "validated"; actorName: string | null; ownerName: string | null; ownerUserId: string | null; taskId: string | null; contactId: string | null }
  | { kind: "rejected"; actorName: string | null };

/** Tout sauf "creating" (une validation Slack est en cours : elle écrira sa propre issue). */
const CLOSABLE: readonly ProposalStatus[] = ["received", "analyzing", "skipped", "proposed", "awaiting_info", "failed", "rejected", "validated"];

export async function syncProposalAfterWebDecision(leadId: string, d: WebDecision): Promise<void> {
  const row = await findByLead(leadId);
  if (!row) return;
  const now = new Date().toISOString();
  if (d.kind === "validated") {
    const done = await transitionStatus(row.id, CLOSABLE, "validated", {
      owner_user_id: d.ownerUserId,
      hubspot_task_id: d.taskId,
      hubspot_contact_id: d.contactId,
      decided_by_slack_id: null,
      decided_at: now,
      pending_owner_user_id: null,
      error: null,
    });
    if (done?.bot_message_ts) await updateBotMessage(done, renderOutcome(done.proposal, { kind: "web_validated", actorName: d.actorName, ownerName: d.ownerName }));
    return;
  }
  // Un lead déjà validé (tâche créée) puis rejeté à la main : la proposition suit.
  const done = await transitionStatus(row.id, CLOSABLE, "rejected", { decided_by_slack_id: null, decided_at: now, pending_owner_user_id: null });
  if (done?.bot_message_ts) await updateBotMessage(done, renderOutcome(done.proposal, { kind: "web_rejected", actorName: d.actorName }));
}

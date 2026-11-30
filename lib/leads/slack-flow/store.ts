// Accès à la base de la validation des leads dans le fil (tables
// lead_slack_proposals et lead_slack_events, migration
// supabase/migrations/lead_slack_proposals.sql). Même mécanique que
// lib/meetings/store.ts : insertion idempotente, passages d'état
// conditionnels, bail exclusif, file d'événements.

import { db } from "@/lib/db";
import type { ProposalRow, ProposalStatus, ThreadLogEntry } from "./types";

const TABLE = "lead_slack_proposals";
const EVENTS = "lead_slack_events";

export async function getProposal(id: string): Promise<ProposalRow | null> {
  const { data, error } = await db.from(TABLE).select("*").eq("id", id).maybeSingle();
  if (error) throw new Error(`lead_slack_proposals read failed: ${error.message}`);
  return (data as ProposalRow | null) ?? null;
}

export async function findByMessage(channel: string, ts: string): Promise<ProposalRow | null> {
  const { data, error } = await db.from(TABLE).select("*").eq("slack_channel_id", channel).eq("slack_ts", ts).maybeSingle();
  if (error) throw new Error(`lead_slack_proposals read failed: ${error.message}`);
  return (data as ProposalRow | null) ?? null;
}

export async function findByLead(leadId: string): Promise<ProposalRow | null> {
  const { data, error } = await db.from(TABLE).select("*").eq("lead_id", leadId).maybeSingle();
  if (error) throw new Error(`lead_slack_proposals read failed: ${error.message}`);
  return (data as ProposalRow | null) ?? null;
}

/** Proposition dont la conversation vit dans ce fil (fil du lead, ou fil du DM de test). */
export async function findByThread(channel: string, threadTs: string): Promise<ProposalRow | null> {
  const { data, error } = await db.from(TABLE).select("*").eq("thread_channel", channel).eq("thread_ts", threadTs).order("created_at", { ascending: false }).limit(1);
  if (error) throw new Error(`lead_slack_proposals read failed: ${error.message}`);
  return ((data ?? [])[0] as ProposalRow | undefined) ?? null;
}

export async function findByBotMessage(channel: string, ts: string): Promise<ProposalRow | null> {
  const { data, error } = await db.from(TABLE).select("*").eq("thread_channel", channel).eq("bot_message_ts", ts).maybeSingle();
  if (error) throw new Error(`lead_slack_proposals read failed: ${error.message}`);
  return (data as ProposalRow | null) ?? null;
}

/** Insère la proposition, ou renvoie celle qui existe déjà pour ce post (rejeu Slack, maintenance). */
export async function insertProposal(row: Partial<ProposalRow> & { slack_channel_id: string; slack_ts: string; thread_channel: string; thread_ts: string }): Promise<{ row: ProposalRow; created: boolean }> {
  const { data, error } = await db.from(TABLE).insert(row).select("*").single();
  if (!error) return { row: data as ProposalRow, created: true };
  if (error.code === "23505") {
    const existing = await findByMessage(row.slack_channel_id, row.slack_ts);
    if (existing) return { row: existing, created: false };
  }
  throw new Error(`lead_slack_proposals insert failed: ${error.message}`);
}

export async function patchProposal(id: string, patch: Partial<ProposalRow>): Promise<void> {
  const { error } = await db.from(TABLE).update({ ...patch, updated_at: new Date().toISOString() }).eq("id", id);
  if (error) throw new Error(`lead_slack_proposals update failed: ${error.message}`);
}

/** Passage d'état conditionnel : renvoie la ligne si elle était dans un des états `from`. */
export async function transitionStatus(
  id: string,
  from: readonly ProposalStatus[],
  to: ProposalStatus,
  patch: Partial<ProposalRow> = {},
): Promise<ProposalRow | null> {
  const { data, error } = await db
    .from(TABLE)
    .update({ ...patch, status: to, updated_at: new Date().toISOString() })
    .eq("id", id)
    .in("status", from as ProposalStatus[])
    .select("*")
    .maybeSingle();
  if (error) throw new Error(`lead_slack_proposals transition failed: ${error.message}`);
  return (data as ProposalRow | null) ?? null;
}

/** Bail exclusif : une seule exécution de fond à la fois par proposition. */
export async function acquireLease(id: string, ms = 180_000): Promise<ProposalRow | null> {
  const now = new Date();
  const { data, error } = await db
    .from(TABLE)
    .update({ lease_until: new Date(now.getTime() + ms).toISOString(), updated_at: now.toISOString() })
    .eq("id", id)
    .or(`lease_until.is.null,lease_until.lt."${now.toISOString()}"`)
    .select("*")
    .maybeSingle();
  if (error) throw new Error(`lead_slack_proposals lease failed: ${error.message}`);
  return (data as ProposalRow | null) ?? null;
}

export async function releaseLease(id: string): Promise<void> {
  await db.from(TABLE).update({ lease_until: null }).eq("id", id);
}

export async function appendLog(row: ProposalRow, entry: ThreadLogEntry): Promise<ProposalRow> {
  const thread_log = [...(row.thread_log ?? []), entry].slice(-50);
  await patchProposal(row.id, { thread_log });
  return { ...row, thread_log };
}

// ── File des événements Slack d'une proposition ─────────────────────────────

export type ProposalEventKind = "reaction" | "thread_message";

export interface ProposalEvent {
  event_key: string;
  proposal_id: string;
  created_at: string;
  kind: ProposalEventKind;
  slack_ts: string | null;
  slack_user_id: string | null;
  payload: Record<string, unknown> | null;
  processed_at: string | null;
  result: string | null;
}

/** Clé d'un message du fil : la même par l'événement Slack et par la lecture de secours. */
export const messageEventKey = (channel: string, ts: string) => `msg:${channel}:${ts}`;

/** Ajoute un événement à la file. false si déjà là (rejeu Slack, message déjà lu). */
export async function enqueueEvent(e: {
  eventKey: string;
  proposalId: string;
  kind: ProposalEventKind;
  slackTs: string | null;
  slackUserId: string | null;
  payload: Record<string, unknown>;
}): Promise<boolean> {
  const { error } = await db.from(EVENTS).insert({
    event_key: e.eventKey,
    proposal_id: e.proposalId,
    kind: e.kind,
    slack_ts: e.slackTs,
    slack_user_id: e.slackUserId,
    payload: e.payload,
  });
  if (!error) return true;
  if (error.code === "23505") return false;
  throw new Error(`lead_slack_events insert failed: ${error.message}`);
}

export async function pendingEvents(proposalId: string): Promise<ProposalEvent[]> {
  const { data, error } = await db.from(EVENTS).select("*").eq("proposal_id", proposalId).is("processed_at", null).order("slack_ts", { ascending: true }).limit(50);
  if (error) throw new Error(`lead_slack_events read failed: ${error.message}`);
  return (data ?? []) as ProposalEvent[];
}

export async function markEventProcessed(eventKey: string, result: string): Promise<void> {
  await db.from(EVENTS).update({ processed_at: new Date().toISOString(), result: result.slice(0, 500) }).eq("event_key", eventKey);
}

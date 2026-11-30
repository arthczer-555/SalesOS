// Réception des événements Slack de la validation des leads (appelée par
// app/api/slack/events/route.ts, qui doit répondre à Slack en moins de 3 s) :
// tri bon marché, enregistrement idempotent, envoi au traitement de fond.
// Renvoie true si l'événement concerne le flux (il ne part alors pas chez
// CoachelloAI). #1a est un canal privé : ses messages arrivent en
// message.groups (événement à souscrire dans l'app Slack).

import type { MeetingSlackEvent } from "@/lib/meetings/ingest";
import { botUserId, openDmChannel } from "@/lib/meetings/slack-io";
import { parseConfirmationAnswer } from "@/lib/slack/confirmations";
import { isLeadPost } from "@/lib/slack-leads";
import { LEADS_CHANNEL_ID, flowMode, testUserSlackId } from "./config";
import { enqueueEvent, findByBotMessage, findByThread, insertProposal, messageEventKey, type ProposalEventKind } from "./store";
import type { ProposalRow } from "./types";

export type Dispatch = (proposalId: string) => Promise<void>;

async function queue(eventKey: string, proposalId: string, kind: ProposalEventKind, slackTs: string | null, user: string | null, payload: Record<string, unknown>, dispatch: Dispatch): Promise<true> {
  await enqueueEvent({ eventKey, proposalId, kind, slackTs, slackUserId: user, payload });
  // Rejeu Slack : l'événement est déjà en file, relancer le traitement ne coûte rien (bail exclusif).
  await dispatch(proposalId);
  return true;
}

/**
 * Proposition pour un post de #1a (événement Slack ou rattrapage de la
 * maintenance). Mode test : la conversation part dans le DM de la personne qui
 * teste, rien n'est posté dans #1a. null si rien à traiter (déjà analysée).
 */
export async function createProposalForPost(channel: string, ts: string, mode: "test" | "on"): Promise<ProposalRow | null> {
  let threadChannel = channel;
  let threadTs = ts;
  if (mode === "test") {
    const tester = await testUserSlackId();
    const dm = tester ? await openDmChannel(tester) : null;
    if (!dm) return null;
    threadChannel = dm;
    threadTs = `pending:${ts}`;
  }
  const { row, created } = await insertProposal({
    slack_channel_id: channel,
    slack_ts: ts,
    source_kind: mode === "test" ? "mirror" : "channel",
    mode: mode === "test" ? "test" : "live",
    status: "received",
    thread_channel: threadChannel,
    thread_ts: threadTs,
  });
  return created || row.status === "received" ? row : null;
}

export async function ingestLeadEvent(eventIdRaw: string | undefined, ev: MeetingSlackEvent, dispatch: Dispatch): Promise<boolean> {
  // ── Réaction ✅ / ❌ sur la proposition du bot ──────────────────────────
  if (ev.type === "reaction_added") {
    const answer = parseConfirmationAnswer(ev.reaction);
    if (!answer || !ev.item?.channel || !ev.item.ts || !ev.user) return false;
    const bot = await botUserId();
    if (!bot || ev.item_user !== bot) return false;
    const row = await findByBotMessage(ev.item.channel, ev.item.ts);
    if (!row) return false;
    const key = eventIdRaw || `reaction:${ev.item.channel}:${ev.item.ts}:${ev.user}:${ev.reaction ?? ""}:${ev.event_ts ?? ""}`;
    return queue(key, row.id, "reaction", ev.event_ts ?? ev.item.ts, ev.user, { answer }, dispatch);
  }

  if (ev.type !== "message" || !ev.channel || !ev.ts) return false;
  const inLeads = ev.channel === LEADS_CHANNEL_ID;
  if (!inLeads && ev.channel_type !== "im") return false;
  if (ev.subtype === "message_changed" || ev.subtype === "message_deleted") return false;

  // ── Message dans le fil d'une proposition (fil du lead, ou DM de test) ──
  const isReply = !!ev.thread_ts && ev.thread_ts !== ev.ts;
  if (isReply) {
    if (ev.bot_id || ev.subtype === "bot_message" || !ev.user) return false; // réponses du bot lui-même
    if (ev.subtype && ev.subtype !== "file_share" && ev.subtype !== "thread_broadcast") return false;
    const row = await findByThread(ev.channel, ev.thread_ts as string);
    if (!row) return false;
    return queue(messageEventKey(ev.channel, ev.ts), row.id, "thread_message", ev.ts, ev.user, { text: ev.text ?? "" }, dispatch);
  }

  // ── Nouveau post dans #1a ─────────────────────────────────────────────
  if (!inLeads || !isLeadPost({ subtype: ev.subtype, thread_ts: ev.thread_ts, ts: ev.ts })) return false;
  // Message de premier niveau posté par le bot lui-même (jamais un lead). Les
  // formulaires du site arrivent en bot_message : ils passent.
  if (!ev.subtype && ev.user && ev.user === (await botUserId())) return false;
  const mode = await flowMode();
  if (mode === "off") return false;
  const row = await createProposalForPost(ev.channel, ev.ts, mode);
  if (row) await dispatch(row.id);
  return true;
}

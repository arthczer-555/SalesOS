// Tâches planifiées de la validation des leads dans le fil (toutes les 15 min,
// fonction lead-proposals-scheduled). Appelé directement, pas par une route
// (deux crons sont déjà morts sur le middleware) :
// 1. propositions bloquées (analyse plantée) relancées, abandonnées après 3 essais ;
// 2. événements en file dont l'envoi au traitement s'est perdu ;
// 3. rattrapage des posts de #1a manqués (événement Slack perdu ou non souscrit),
//    seulement ceux postés depuis l'allumage du réglage ;
// 4. lecture de secours des fils ouverts (même clé que l'événement : jamais traité deux fois) ;
// 5. un rappel en DM au validateur, 24 h après une proposition restée sans owner ;
// 6. Contact owner des leads validés dans l'heure reposé sur l'AE choisi.

import { db } from "@/lib/db";
import { setContactOwner } from "@/lib/hubspot/contact-writes";
import { syncLeadsFromSlack } from "@/lib/leads/sync";
import { loadRoster } from "@/lib/meetings/roster";
import { permalinkOf } from "@/lib/meetings/slack-io";
import { dmRecipient } from "@/lib/slack/lookup";
import { slackBotGet } from "@/lib/slack/search";
import { LEADS_CHANNEL_ID, LEADS_CHANNEL_NAME, REMINDER_AFTER_MS, THREAD_POLL_MAX_AGE_MS, deciderOf, flowEnabledSince, flowMode, parisBusinessHours } from "./config";
import { createProposalForPost } from "./ingest";
import { leadLabel, missingText } from "./proposal";
import { enqueueEvent, findByMessage, messageEventKey, patchProposal } from "./store";
import { OPEN_STATUSES, type ProposalRow } from "./types";

const MAX_ANALYSIS_ATTEMPTS = 3;
const MAX_THREAD_POLLS = 15;
const CATCH_UP_WINDOW_MS = 24 * 3_600_000;
const OWNER_RECHECK_WINDOW_MS = 3_600_000;

export interface LeadMaintenanceResult {
  redispatched: number;
  gaveUp: number;
  caughtUp: number;
  polled: number;
  reminded: number;
  ownersFixed: number;
}

export async function runLeadMaintenance(dispatch: (id: string) => Promise<void>, now = new Date()): Promise<LeadMaintenanceResult> {
  const out: LeadMaintenanceResult = { redispatched: 0, gaveUp: 0, caughtUp: 0, polled: 0, reminded: 0, ownersFixed: 0 };
  const mode = await flowMode();
  if (mode === "off") return out;
  const nowIso = now.toISOString();

  // 1. Analyses bloquées.
  const { data: stuck } = await db
    .from("lead_slack_proposals")
    .select("*")
    .in("status", ["received", "analyzing"])
    .lt("updated_at", new Date(now.getTime() - 5 * 60_000).toISOString())
    .or(`lease_until.is.null,lease_until.lt."${nowIso}"`)
    .limit(20);
  for (const row of (stuck ?? []) as ProposalRow[]) {
    if ((row.attempts ?? 0) >= MAX_ANALYSIS_ATTEMPTS) {
      await patchProposal(row.id, { status: "failed", error: row.error ?? "analysis failed 3 times" });
      console.error(`[lead-slack/${row.id}] analysis gave up: ${row.error ?? "?"}`);
      out.gaveUp++;
    } else {
      await dispatch(row.id);
      out.redispatched++;
    }
  }

  // 2. Événements en file depuis plus de 2 min.
  const { data: pending } = await db
    .from("lead_slack_events")
    .select("proposal_id")
    .is("processed_at", null)
    .lt("created_at", new Date(now.getTime() - 2 * 60_000).toISOString())
    .limit(50);
  for (const id of new Set(((pending ?? []) as { proposal_id: string }[]).map((p) => p.proposal_id))) {
    await dispatch(id);
    out.redispatched++;
  }

  // 3. Posts manqués : sync de #1a, puis proposition pour chaque lead récent qui n'en a pas.
  const since = await flowEnabledSince();
  if (since) {
    const sync = await syncLeadsFromSlack({ deadlineMs: 10_000 }).catch((e) => ({ ok: false as const, error: e instanceof Error ? e.message : String(e) }));
    if (!sync.ok) console.warn("[lead-slack] catch-up sync failed:", sync.error);
    const floor = new Date(Math.max(Date.parse(since), now.getTime() - CATCH_UP_WINDOW_MS)).toISOString();
    const { data: recent } = await db.from("leads").select("slack_ts, slack_channel_id").gte("posted_at", floor).limit(50);
    for (const lead of (recent ?? []) as { slack_ts: string; slack_channel_id: string | null }[]) {
      const channel = lead.slack_channel_id || LEADS_CHANNEL_ID;
      if (await findByMessage(channel, lead.slack_ts)) continue;
      const row = await createProposalForPost(channel, lead.slack_ts, mode);
      if (row) {
        await dispatch(row.id);
        out.caughtUp++;
      }
    }
  }

  // 4. Fils ouverts relus (réponses de Quentin dont l'événement s'est perdu).
  const { data: open } = await db
    .from("lead_slack_proposals")
    .select("*")
    .in("status", OPEN_STATUSES as string[])
    .not("bot_message_ts", "is", null)
    .gte("created_at", new Date(now.getTime() - THREAD_POLL_MAX_AGE_MS).toISOString())
    .order("created_at", { ascending: false })
    .limit(100);
  const openRows = (open ?? []) as ProposalRow[];
  for (const row of openRows.slice(0, MAX_THREAD_POLLS)) {
    const res = await slackBotGet<{ messages?: { ts: string; user?: string; bot_id?: string; subtype?: string; text?: string }[] }>("/conversations.replies", {
      channel: row.thread_channel,
      ts: row.thread_ts,
      oldest: row.bot_message_ts as string,
      limit: "50",
    });
    if (!res.ok) continue;
    let added = false;
    for (const m of res.messages ?? []) {
      if (m.ts === row.thread_ts || Number(m.ts) <= Number(row.bot_message_ts)) continue;
      if (m.bot_id || !m.user || (m.subtype && m.subtype !== "file_share" && m.subtype !== "thread_broadcast")) continue;
      const fresh = await enqueueEvent({ eventKey: messageEventKey(row.thread_channel, m.ts), proposalId: row.id, kind: "thread_message", slackTs: m.ts, slackUserId: m.user, payload: { text: m.text ?? "", via: "poll" } });
      added = added || fresh;
    }
    if (added) {
      await dispatch(row.id);
      out.polled++;
    }
  }

  // 5. Rappel au validateur après 24 h sans owner, une fois, en heures ouvrées (Paris).
  if (parisBusinessHours(now)) {
    const roster = await loadRoster();
    for (const row of openRows) {
      if (row.reminder_sent_at || !row.bot_message_ts) continue;
      if (now.getTime() - Date.parse(row.created_at) < REMINDER_AFTER_MS) continue;
      const decider = await deciderOf(row, roster);
      if (!decider?.slackUserId) continue;
      // Réservation conditionnelle : jamais deux rappels.
      const { data: claimed } = await db.from("lead_slack_proposals").update({ reminder_sent_at: nowIso }).eq("id", row.id).is("reminder_sent_at", null).select("id").maybeSingle();
      if (!claimed) continue;
      const link = await permalinkOf(row.thread_channel, row.bot_message_ts);
      const p = row.proposal;
      const how = row.status === "awaiting_info" && p?.missing.length ? `reply with ${missingText(p.missing)}` : "tag the owner (or ❌ to reject)";
      await dmRecipient(
        decider.slackUserId,
        `${row.mode === "test" ? ":test_tube: Test · " : ""}:alarm_clock: Reminder: the lead ${leadLabel(p)} has no owner yet. Open my message and ${how}${link ? `: ${link}` : ` in #${LEADS_CHANNEL_NAME}`}.`,
      ).catch(() => null);
      out.reminded++;
    }
  }

  // 6. Contact owner des leads validés dans l'heure (fenêtre modale et fil Slack).
  //    Un nouveau rattachement contact -> société déclenche le réglage HubSpot
  //    "Assign company owner to contact by default", qui remplace l'owner par
  //    celui de la société quelques secondes APRÈS l'écriture de la validation
  //    (vu le 07/12 sur le lead gsm). L'AE choisi est reposé pendant une heure
  //    seulement : au-delà, un changement d'owner dans HubSpot est un choix humain.
  const { data: validated, error: validatedErr } = await db
    .from("leads")
    .select("id, hubspot_contact_id, owner_hubspot_id")
    .eq("validation_status", "validated")
    .gte("validated_at", new Date(now.getTime() - OWNER_RECHECK_WINDOW_MS).toISOString())
    .not("hubspot_contact_id", "is", null)
    .not("owner_hubspot_id", "is", null)
    .limit(50);
  if (validatedErr) console.warn("[lead-slack] contact owner check skipped:", validatedErr.message);
  for (const lead of (validated ?? []) as { id: string; hubspot_contact_id: string; owner_hubspot_id: string }[]) {
    const res = await setContactOwner(lead.hubspot_contact_id, lead.owner_hubspot_id, { triggeredBy: "lead_validation", actor: "lead-maintenance", leadId: lead.id });
    if (!res.ok) console.warn(`[lead-slack] contact owner of lead ${lead.id} not fixed: ${res.error}`);
    else if (res.changed) out.ownersFixed++;
  }
  return out;
}

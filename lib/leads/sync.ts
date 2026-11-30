// Recopie de #1a-new-incoming-leads dans la table `leads` : appelée par le
// bouton Sync du Lead Manager (/api/marketing/leads/sync) et par la maintenance
// de la validation dans le fil (lib/leads/slack-flow/maintenance.ts).

import { db } from "@/lib/db";
import { fetchLeadMessagesPage, resolveLeadsChannelId, type SlackUser } from "@/lib/slack-leads";

export type LeadSyncResult =
  | { ok: true; inserted: number; complete: boolean }
  | { ok: false; status: number; error: string; inserted: number };

/**
 * Ajoute les posts plus récents que le dernier lead connu. Chaque page est
 * enregistrée avant la suivante (un délai dépassé garde ce qui est fait) ;
 * arrêt avant `deadlineMs` pour laisser le temps au dernier enregistrement.
 */
export async function syncLeadsFromSlack(opts: { deadlineMs: number }): Promise<LeadSyncResult> {
  if (!process.env.SLACK_BOT_TOKEN) return { ok: false, status: 500, error: "SLACK_BOT_TOKEN not configured", inserted: 0 };

  const channelId = await resolveLeadsChannelId();
  if (!channelId) return { ok: false, status: 404, error: "Slack channel #1a-new-incoming-leads not found", inserted: 0 };

  const { data: latest, error: latestErr } = await db.from("leads").select("slack_ts").order("slack_ts", { ascending: false }).limit(1);
  if (latestErr) return { ok: false, status: 500, error: latestErr.message, inserted: 0 };
  const latestTs = (latest?.[0] as { slack_ts: string } | undefined)?.slack_ts ?? null;

  const startedAt = Date.now();
  const userCache = new Map<string, SlackUser | null>();
  let cursor: string | null = null;
  let inserted = 0;
  let complete = false;

  // conversations.history rend les pages de la plus récente à la plus ancienne.
  do {
    if (Date.now() - startedAt > opts.deadlineMs) break;
    const { messages, nextCursor }: Awaited<ReturnType<typeof fetchLeadMessagesPage>> = await fetchLeadMessagesPage(channelId, latestTs, cursor, userCache);
    if (messages.length > 0) {
      const { error } = await db.from("leads").upsert(messages, { onConflict: "slack_ts", ignoreDuplicates: true });
      if (error) return { ok: false, status: 500, error: error.message, inserted };
      inserted += messages.length;
    }
    cursor = nextCursor;
    if (!cursor) complete = true;
  } while (cursor);

  return { ok: true, inserted, complete };
}

// Table hubspot_deal_posts (migration supabase/migrations/hubspot_deal_posts.sql) :
// une ligne par carte créée dans HubSpot (webhook deal.creation), de l'arrivée
// de l'événement jusqu'au message Slack. La clé deal_id rend les rejeux HubSpot
// sans effet.

import { db } from "@/lib/db";

const TABLE = "hubspot_deal_posts";

export type DealPostStatus = "pending" | "processing" | "posted" | "skipped" | "failed";
export type DealPostSkipReason = "deleted" | "not_prospection" | "not_r1_scheduled" | "created_by_coachellohq" | "not_created_by_a_person" | "bulk" | "setting_off";

export interface DealPostRow {
  deal_id: string;
  created_at: string;
  updated_at: string;
  event_occurred_at: string | null;
  status: DealPostStatus;
  skip_reason: DealPostSkipReason | null;
  attempts: number;
  lease_until: string | null;
  mode: string | null;
  is_test: boolean;
  posted_channel: string | null;
  posted_ts: string | null;
  deal_name: string | null;
  pipeline: string | null;
  stage: string | null;
  created_by_user_id: string | null;
  created_by_owner_id: string | null;
  created_by_name: string | null;
  owner_id: string | null;
  booked_by: string | null;
  contact_ids: string[];
  contact_emails: string[];
  company_id: string | null;
  r1_date: string | null;
  origin: string | null;
  sale_type: string | null;
  missing: string[];
  announcement_id: string | null;
  lead_id: string | null;
  task_completed: boolean;
  error: string | null;
}

/** Met en file les cartes reçues par le webhook. Renvoie le nombre de nouvelles lignes (un rejeu n'en ajoute pas). */
export async function enqueueDealCreations(items: { dealId: string; occurredAt: number | null }[]): Promise<number> {
  const rows = items.map((i) => ({
    deal_id: i.dealId,
    event_occurred_at: i.occurredAt ? new Date(i.occurredAt).toISOString() : null,
    status: "pending" as DealPostStatus,
  }));
  if (!rows.length) return 0;
  const { data, error } = await db.from(TABLE).upsert(rows, { onConflict: "deal_id", ignoreDuplicates: true }).select("deal_id");
  if (error) throw new Error(`hubspot_deal_posts insert failed: ${error.message}`);
  return (data ?? []).length;
}

const claimable = (nowIso: string) => `status.eq.pending,and(status.eq.processing,lease_until.lt."${nowIso}")`;

/** Réserve les lignes à traiter (en attente, ou bail expiré) par une mise à jour conditionnelle. */
export async function claimDealPosts(limit = 50, leaseMs = 300_000): Promise<DealPostRow[]> {
  const nowIso = new Date().toISOString();
  const { data: candidates, error } = await db.from(TABLE).select("deal_id").or(claimable(nowIso)).order("created_at", { ascending: true }).limit(limit);
  if (error) throw new Error(`hubspot_deal_posts read failed: ${error.message}`);
  const ids = ((candidates ?? []) as { deal_id: string }[]).map((r) => r.deal_id);
  if (!ids.length) return [];
  const { data, error: claimErr } = await db
    .from(TABLE)
    .update({ status: "processing", lease_until: new Date(Date.now() + leaseMs).toISOString(), updated_at: nowIso })
    .in("deal_id", ids)
    .or(claimable(nowIso))
    .select("*");
  if (claimErr) throw new Error(`hubspot_deal_posts claim failed: ${claimErr.message}`);
  return (data ?? []) as DealPostRow[];
}

export async function patchDealPost(dealId: string, patch: Partial<DealPostRow>): Promise<void> {
  const { error } = await db.from(TABLE).update({ ...patch, updated_at: new Date().toISOString() }).eq("deal_id", dealId);
  if (error) console.error(`[new-cards] hubspot_deal_posts update ${dealId} failed:`, error.message);
}

/** Des lignes attendent-elles depuis trop longtemps (envoi au traitement perdu, plantage) ? Table absente = non. */
export async function hasStaleDealPosts(olderThanMs: number): Promise<boolean> {
  const before = new Date(Date.now() - olderThanMs).toISOString();
  const nowIso = new Date().toISOString();
  const { data, error } = await db
    .from(TABLE)
    .select("deal_id")
    .or(`and(status.eq.pending,created_at.lt."${before}"),and(status.eq.processing,lease_until.lt."${nowIso}")`)
    .limit(1);
  if (error) return false;
  return (data ?? []).length > 0;
}

/** Cartes reçues depuis une date (outil CoachelloAI get_meeting_announcements). */
export async function listDealPosts(sinceIso: string, limit = 150): Promise<DealPostRow[]> {
  const { data, error } = await db.from(TABLE).select("*").gte("created_at", sinceIso).order("created_at", { ascending: false }).limit(limit);
  if (error) throw new Error(`hubspot_deal_posts read failed: ${error.message}`);
  return (data ?? []) as DealPostRow[];
}

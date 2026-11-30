// Owner d'un lead validé, lu dans la table users : même lecture pour le modal
// (route finalize) et pour la validation dans le fil Slack (lib/leads/slack-flow).

import { db } from "@/lib/db";
import type { LeadOwner } from "./finalize";

export type LeadOwnerLookup = { ok: true; owner: LeadOwner } | { ok: false; error: string };

export async function loadLeadOwner(userId: string): Promise<LeadOwnerLookup> {
  const { data, error } = await db
    .from("users")
    .select("name, email, hubspot_owner_id, slack_display_name, slack_user_id")
    .eq("id", userId)
    .maybeSingle();
  if (error) return { ok: false, error: `users read failed: ${error.message}` };
  const row = data as {
    name: string | null;
    email: string | null;
    hubspot_owner_id: string | null;
    slack_display_name: string | null;
    slack_user_id: string | null;
  } | null;
  if (!row) return { ok: false, error: "The selected sales rep was not found." };
  if (!row.hubspot_owner_id) return { ok: false, error: "The selected sales rep has no hubspot_owner_id configured." };
  return {
    ok: true,
    owner: {
      userId,
      hubspotOwnerId: row.hubspot_owner_id,
      name: row.name?.trim() || null,
      slackUserId: row.slack_user_id?.trim() || null,
      slackDisplayName: row.slack_display_name?.trim() || null,
      email: row.email?.trim() || null,
    },
  };
}

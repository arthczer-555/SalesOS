// Types de la validation des leads dans le fil Slack (décision du 2026-11-30).
// État complet dans la table lead_slack_proposals (migration
// supabase/migrations/lead_slack_proposals.sql).

import type { DealOrigin, OfferType, SaleType } from "@/lib/leads/origin";

export type ProposalStatus =
  | "received"
  | "analyzing"
  | "skipped"
  | "proposed"
  | "awaiting_info"
  | "creating"
  | "validated"
  | "rejected"
  | "failed";

/** Propositions qui attendent Quentin (rappel, lecture de secours du fil). */
export const OPEN_STATUSES: readonly ProposalStatus[] = ["proposed", "awaiting_info", "failed"];
/** États depuis lesquels un tag d'owner déclenche la création (rejeté = changement d'avis, validé = réassignation). */
export const TAGGABLE_STATUSES: readonly ProposalStatus[] = ["proposed", "awaiting_info", "failed", "rejected", "validated"];

export type SkipReason = "email_gate" | "not_a_lead" | "already_handled";
export type MissingField = "email" | "company" | "partner";

/** Corrections écrites dans le fil : priment sur l'analyse IA du lead. */
export interface LeadOverrides {
  origin?: DealOrigin;
  referringPartner?: string;
  offerTypes?: OfferType[];
  saleType?: SaleType;
  contactEmail?: string;
  contactName?: string;
  companyName?: string;
}

/** Ce que le bot propose (et affiche), recalculé à chaque correction. */
export interface LeadProposal {
  analysisId: string | null;
  formTitle: string | null;
  contactName: string | null;
  contactEmail: string | null;
  companyName: string | null;
  origin: DealOrigin;
  referringPartner: string | null;
  offerTypes: OfferType[];
  saleType: SaleType;
  /** Canal marketing ("How did you hear about us"), lead_analyses.extracted_source. */
  marketingChannel: string | null;
  /** Contact déjà connu de HubSpot (rapprochement de l'analyse) et son owner. */
  hubspotContactId: string | null;
  hubspotOwnerName: string | null;
  openCard: { id: string; name: string | null } | null;
  missing: MissingField[];
}

export interface ThreadLogEntry {
  ts: string;
  user: string;
  text: string;
  allowed: boolean;
  action: string;
}

export interface ProposalRow {
  id: string;
  created_at: string;
  updated_at: string;
  slack_channel_id: string;
  slack_ts: string;
  lead_id: string | null;
  source_kind: "channel" | "mirror";
  mode: "test" | "live";
  status: ProposalStatus;
  skip_reason: SkipReason | null;
  thread_channel: string;
  thread_ts: string;
  bot_message_ts: string | null;
  lease_until: string | null;
  attempts: number;
  proposal: LeadProposal | null;
  overrides: LeadOverrides;
  thread_log: ThreadLogEntry[];
  pending_owner_user_id: string | null;
  owner_user_id: string | null;
  hubspot_task_id: string | null;
  hubspot_contact_id: string | null;
  reminder_sent_at: string | null;
  decided_by_slack_id: string | null;
  decided_at: string | null;
  error: string | null;
}

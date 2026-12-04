// Types et libellés de la vérification "meeting sans carte" (lib/sales-coach/no-deal.ts),
// sans dépendance serveur : importables par la fiche Sales Coach.

export type NoDealStatus = "pending" | "processing" | "linked" | "silent" | "alerted" | "error";
export type NoDealVerdict = "prospect_sales" | "client" | "partner" | "recruitment" | "other";

export interface NoDealCheck {
  status: NoDealStatus;
  due_at: string;
  attempts?: number;
  lease_until?: string | null;
  decided_at?: string | null;
  /** Pourquoi ce statut (silence, rattachement, erreur). */
  reason?: string | null;
  verdict?: NoDealVerdict | null;
  certain?: boolean | null;
  company?: string | null;
  reasoning?: string | null;
  recipients?: string[];
  test?: boolean;
  last_recheck_at?: string | null;
  linked_deal_id?: string | null;
  linked_method?: string | null;
  linked_after_alert?: boolean;
  /** Balayage quotidien (04/12/2026) : dernier passage, et rattachement sans DM pour un meeting de plus de 7 jours. */
  swept_at?: string | null;
  silent_attach?: boolean;
}

export const NO_DEAL_REASON_LABELS: Record<string, string> = {
  card_found: "a HubSpot card was found when re-checking",
  card_found_by_sweep: "the card was created after the meeting and found by the daily check",
  judged_later: "meeting from before 30 Nov 2026, classified afterwards (the old alert had already messaged the reps)",
  linked_elsewhere: "the meeting was linked to a card in the meantime",
  reminded_in_1y: "the #1y-new-meetings bot already reminded the rep",
  not_a_prospect_meeting: "not a sales meeting with a prospect",
  not_certain: "the AI was not certain it is a sales meeting",
  no_transcript: "no usable transcript",
  classification_failed: "the meeting could not be classified",
  no_recipient: "no sales rep of the meeting could be reached on Slack",
  alerted: "the sales reps of the meeting were asked to create the card",
};

export const NO_DEAL_VERDICT_LABELS: Record<NoDealVerdict, string> = {
  prospect_sales: "Prospect sales meeting",
  client: "Client meeting",
  partner: "Partner meeting",
  recruitment: "Coach or candidate",
  other: "Other (supplier, investor, internal...)",
};

/** Une phrase pour la fiche du meeting : ce que CoachelloHQ a fait (ou pas) sur Slack. */
export function noDealCheckSummary(check: NoDealCheck | null | undefined): string | null {
  if (!check) return null;
  const when = (iso: string | null | undefined) =>
    iso && !Number.isNaN(Date.parse(iso))
      ? new Date(iso).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Europe/Paris" })
      : null;
  const verdict = check.verdict ? ` AI: ${NO_DEAL_VERDICT_LABELS[check.verdict]}${check.certain ? "" : " (not certain)"}.` : "";
  const test = check.test ? " (test mode: only Arthur was messaged)" : "";
  switch (check.status) {
    case "pending":
    case "processing":
      return `No message sent. HubSpot will be checked again around ${when(check.due_at) ?? "soon"}; the sales reps are messaged only if it is a prospect sales meeting with no card.`;
    case "silent":
      return `No message sent: ${NO_DEAL_REASON_LABELS[check.reason ?? ""] ?? check.reason ?? "silent"}.${verdict}`;
    case "alerted":
      return `Slack message sent${check.recipients?.length ? ` to ${check.recipients.join(", ")}` : ""}${test} on ${when(check.decided_at) ?? "?"}: create the card in HubSpot. HubSpot is re-checked every hour for 7 days.${verdict}`;
    case "linked":
      return `Card found${check.linked_deal_id ? ` (${check.linked_deal_id})` : ""}${check.reason === "card_found_by_sweep" ? " by the daily check" : ""}: the analysis was started${check.silent_attach ? " without a Slack recap (meeting older than 7 days)" : ""}.`;
    case "error":
      return `No message sent: the check failed (${check.reason ?? "error"}).`;
  }
}

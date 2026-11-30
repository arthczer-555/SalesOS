// Ce que le bot fait d'une annonce analysée. Bonne pratique du 2026-11-30 : le
// commercial crée la carte lui-même dans HubSpot, #1y-new-meetings n'est qu'un
// filet de sécurité. Le bot ne parle que s'il n'y a pas de carte (rappel +
// proposition de la créer) ou s'il doute ; sinon il se tait. Fonction pure.

import type { AnnouncementStatus, Extraction, Proposal } from "./types";

export type SilentReason = "not_announcement" | "partner" | "client" | "other" | "duplicate" | "open_card";

export type ReplyDecision =
  | { kind: "silent"; reason: SilentReason; status: AnnouncementStatus }
  /** Carte trouvée par une identification incertaine : une question dans le fil. */
  | { kind: "doubt"; status: "existing_card" }
  /** Meeting prospect sans carte ouverte : rappel de la créer dans HubSpot + proposition (✅). */
  | { kind: "no_card"; status: "proposed" };

export function replyDecision(extraction: Extraction | null, proposal: Proposal | null): ReplyDecision {
  if (!extraction?.is_announcement || !proposal) return { kind: "silent", reason: "not_announcement", status: "ignored" };
  if (proposal.duplicateOf) return { kind: "silent", reason: "duplicate", status: "duplicate" };
  if (proposal.action === "none") {
    const reason: SilentReason = proposal.kind === "partner" ? "partner" : proposal.kind === "client" ? "client" : "other";
    return { kind: "silent", reason, status: "ignored" };
  }
  if (proposal.action === "link" && proposal.existingCard) {
    if (proposal.uncertain.length) return { kind: "doubt", status: "existing_card" };
    // Carte du contact : lien sûr, noté pour le Sales Coach (méthode meeting_announcement).
    // Carte de la société seulement : silence, mais pas de lien sûr (autre projet possible).
    return { kind: "silent", reason: "open_card", status: proposal.existingCard.on === "contact" ? "linked" : "existing_card" };
  }
  return { kind: "no_card", status: "proposed" };
}

export const SILENT_REASON_LABELS: Record<SilentReason, string> = {
  not_announcement: "not a meeting announcement",
  partner: "partner meeting",
  client: "client meeting",
  other: "not a sales meeting",
  duplicate: "already announced",
  open_card: "open card",
};

// Message Slack d'une carte créée à la main dans HubSpot (anglais : c'est le
// produit). Les six champs que la bonne pratique rend obligatoires (plus le
// canal quand Source = Outbound), puis "created by" ; un champ vide est signalé au créateur.

import { isR1ScheduledStage } from "@/lib/hubspot/pipeline-model";
import { hubspotDealUrl } from "@/lib/hubspot/urls";
import { dealOriginLabel, type DealOrigin } from "@/lib/leads/origin";
import { stripEmDashes } from "@/lib/no-em-dash";
import { MEETINGS_CHANNEL_NAME } from "../config";
import type { NewDeal } from "./read";

export type MissingDealField = "contact" | "company" | "meeting date" | "owner" | "Source" | "Outbound channel" | "Sale type";

/**
 * Champs vides à signaler. HubSpot ne sait pas rendre le contact ni la société
 * obligatoires à la création d'un deal : le message est le seul garde-fou. La
 * date du R1 n'est exigée que pour une carte créée en R1 scheduled (règle de la
 * propriété r1_date) : une carte créée dans une étape plus loin ne la réclame pas.
 */
export function missingDealFields(deal: NewDeal): MissingDealField[] {
  const out: MissingDealField[] = [];
  if (!deal.contacts.length) out.push("contact");
  if (!deal.company) out.push("company");
  if (!deal.r1Date && isR1ScheduledStage(deal.stage)) out.push("meeting date");
  if (!deal.ownerId) out.push("owner");
  if (!deal.origin) out.push("Source");
  if (deal.origin === OUTBOUND_ORIGIN && !deal.outboundChannel) out.push("Outbound channel");
  if (!deal.saleType) out.push("Sale type");
  return out;
}

/** Date du R1 à l'heure de Paris ; la date seule si l'heure vaut 00:00 (heure non saisie). */
export function formatR1Date(iso: string | null): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  const day = d.toLocaleDateString("en-GB", { timeZone: "Europe/Paris", weekday: "short", day: "numeric", month: "short", year: "numeric" });
  const time = d.toLocaleTimeString("en-GB", { timeZone: "Europe/Paris", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  return time === "00:00" ? day : `${day}, ${time}`;
}

// Propriété HubSpot `outbound_channel` (créée par Gaëlle le 16/12) : affichée et
// exigée par HubSpot seulement quand Source = Outbound.
const OUTBOUND_CHANNEL_LABELS: Record<string, string> = { email: "Email", linkedin: "LinkedIn", cold_call: "Cold call", multichannel: "Multichannel" };
const OUTBOUND_ORIGIN: DealOrigin = "Outbound";

const SALE_TYPE_LABELS: Record<string, string> = { direct: "Direct", rfp: "RFP" };

export interface DealPostView {
  deal: NewDeal;
  creatorName: string | null;
  /** Mentionné seulement s'il manque un champ, et jamais dans un aperçu de test. */
  creatorSlackId: string | null;
  ownerName: string | null;
  bookedByName: string | null;
  pipelineLabel: string | null;
  stageLabel: string | null;
  missing: MissingDealField[];
  /** preview : vraie carte montrée en mode test ; test_card : carte TEST ou DEMO. */
  banner: "preview" | "test_card" | null;
}

export function renderDealPost(v: DealPostView): string {
  const d = v.deal;
  const url = hubspotDealUrl(d.id);
  const name = d.name || "New deal";
  const lines: string[] = [];
  if (v.banner === "preview") lines.push(`:test_tube: Test · would be posted in #${MEETINGS_CHANNEL_NAME}`);
  if (v.banner === "test_card") lines.push(":test_tube: TEST card · only sent to you");
  lines.push(`:calendar: *New meeting and card created* by ${v.creatorName ?? "a HubSpot user"}: ${url ? `<${url}|${name}>` : name} (${v.pipelineLabel ?? "Prospection"} › ${v.stageLabel ?? "unknown stage"})`);

  const c = d.contacts[0];
  const more = d.contactCount > 1 ? ` (+${d.contactCount - 1} more)` : "";
  const contact = c
    ? `${c.name ?? c.email ?? "unnamed contact"}${c.title ? `, ${c.title}` : ""}${c.name && c.email ? ` · ${c.email}` : ""}${more}`
    : ":warning: none";
  lines.push(`*Contact:* ${contact}`);
  lines.push(`*Company:* ${d.company ? d.company.name ?? "unnamed company" : ":warning: none"}`);
  lines.push(`*Meeting date:* ${formatR1Date(d.r1Date) ?? (isR1ScheduledStage(d.stage) ? ":warning: not set" : "not set")}`);
  lines.push(`*Owner:* ${v.ownerName ?? (d.ownerId ? "unknown owner" : ":warning: not set")}`);
  if (v.bookedByName && v.bookedByName !== v.creatorName) lines.push(`*Booked by:* ${v.bookedByName}`);
  lines.push(`*Source:* ${d.origin ? dealOriginLabel(d.origin) : ":warning: not set"}`);
  if (d.origin === OUTBOUND_ORIGIN) {
    lines.push(`*Outbound channel:* ${d.outboundChannel ? OUTBOUND_CHANNEL_LABELS[d.outboundChannel] ?? d.outboundChannel : ":warning: not set"}`);
  }
  lines.push(`*Sale type:* ${d.saleType ? SALE_TYPE_LABELS[d.saleType] ?? d.saleType : ":warning: not set"}`);
  if (v.missing.length) {
    const ask = v.creatorSlackId ? `<@${v.creatorSlackId}> please complete the card.` : "Please complete the card.";
    lines.push(`:warning: Missing in HubSpot: ${v.missing.join(", ")}. ${ask}`);
  }
  return stripEmDashes(lines.join("\n"));
}

/** Création en masse (import, migration) : rien dans #1y, une seule alerte à la personne qui teste. */
export function renderBulkAlert(items: { deal: NewDeal; creatorName: string | null }[]): string {
  const head = `:warning: ${items.length} cards were created at once in HubSpot: none was posted in #${MEETINGS_CHANNEL_NAME} (import or migration?).`;
  const list = items.slice(0, 15).map(({ deal, creatorName }) => {
    const url = hubspotDealUrl(deal.id);
    const label = deal.name || deal.id;
    return `• ${url ? `<${url}|${label}>` : label}${creatorName ? ` (by ${creatorName})` : ""}`;
  });
  if (items.length > 15) list.push(`• ... and ${items.length - 15} more`);
  return stripEmDashes([head, ...list].join("\n"));
}
